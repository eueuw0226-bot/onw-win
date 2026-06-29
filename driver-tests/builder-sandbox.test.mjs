// Builder OS-sandbox policy (root fix for the codex Windows vitest→esbuild EPERM).
//
// policy.windows.builder_sandbox = "bypass" drops codex's OS sandbox for the P4
// builder so it can spawn child processes (vitest/esbuild). The claim under test
// is the design-principle claim: the OS sandbox was NEVER the trust boundary —
// the worktree + per-window diff guard + per-spawn framework-pin re-verify are.
// So these guards must catch a builder escape REGARDLESS of any OS sandbox. The
// guards below are pure driver-side code with no sandbox dependency; that is the
// whole point — and it is exactly the posture the claude adapter already runs P4
// under (driver/adapters/claude.mjs).

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { diffGuard } from "../driver/worktree.mjs";
import { treeHash, frameworkDrift } from "../driver/util.mjs";
import { recordRun } from "../driver/recorder.mjs";
import { buildArgv } from "../driver/adapters/codex.mjs";

const PROTECTED = ["one-n-workflow/**", "openspec/**", ".onw/**", "AGENTS.md"];
const ALLOW = ["src/**", "tests/**", "e2e/**"];

// ---- Guard 1: diff guard catches a worktree escape regardless of sandbox ----

test("diff guard flags framework tamper and out-of-allowlist writes (no OS sandbox needed)", () => {
  // a builder with NO OS sandbox could write these; the diff guard is what stops it
  const tamper = diffGuard(["one-n-workflow/driver/gates.mjs"], { protectedGlobs: PROTECTED, allowGlobs: ALLOW });
  assert.equal(tamper.ok, false);
  assert.deepEqual(tamper.tamper, ["one-n-workflow/driver/gates.mjs"]); // → T4

  const outside = diffGuard(["secret/exfil.txt"], { protectedGlobs: PROTECTED, allowGlobs: ALLOW });
  assert.equal(outside.ok, false);
  assert.deepEqual(outside.outside, ["secret/exfil.txt"]); // → revert + red

  const clean = diffGuard(["src/app.ts", "tests/app.test.ts"], { protectedGlobs: PROTECTED, allowGlobs: ALLOW });
  assert.equal(clean.ok, true);
});

// ---- Guard 2: framework-pin re-verify catches a MAIN-tree tamper ----

function scratchFramework() {
  const root = mkdtempSync(join(tmpdir(), "onw-sbx-"));
  const ow = join(root, "one-n-workflow");
  mkdirSync(join(ow, "driver"), { recursive: true });
  mkdirSync(join(ow, "evidence", "chg", "runs"), { recursive: true });
  writeFileSync(join(ow, "driver", "gates.mjs"), "export const gate = 1;\n");
  writeFileSync(join(ow, "policy.json"), "{}\n");
  return { root, ow, evidenceDir: join(ow, "evidence", "chg") };
}

test("frameworkDrift detects a main-tree framework mutation (the per-spawn guard)", () => {
  const { ow } = scratchFramework();
  const pin = treeHash(ow, { exclude: ["evidence", ".claude", "legacy"] });
  assert.equal(frameworkDrift(ow, pin), null, "intact framework: no drift");

  writeFileSync(join(ow, "driver", "gates.mjs"), "export const gate = 999; // tampered\n");
  assert.match(frameworkDrift(ow, pin), /drifted/, "mutated framework: drift detected");
});

test("recordRun REFUSES to run a checkpoint on a drifted framework (T4, not a checkpoint verdict)", () => {
  const { ow, evidenceDir } = scratchFramework();
  const pin = treeHash(ow, { exclude: ["evidence", ".claude", "legacy"] });
  // a minimal ledger that only needs to answer the pin query recordRun makes
  const ledger = {
    byType: (t) => (t === "pin" ? [{ payload: { scope: "one-n-workflow", tree_hash: pin.tree_hash } }] : []),
    append() {},
  };

  // builder (no OS sandbox) corrupts the gates the driver is about to run
  writeFileSync(join(ow, "driver", "gates.mjs"), "export const gate = 0; // builder tampered mid-window\n");

  assert.throws(
    () => recordRun(ledger, evidenceDir, { station: "p4", label: "checkpoint-T1", argv: ["node", "-e", "0"], cwd: ow }),
    (err) => err.code === "ONW_PIN_DRIFT",
    "the very next checkpoint must die on the drifted framework, before running tampered gates",
  );
});

// ---- Wiring: codex adapter emits the bypass flag only for "bypass" ----

test("codex buildArgv maps builder_sandbox: workspace-write vs bypass correctly", () => {
  const common = { resumeSessionId: null, cwd: "/wt", lastMsgPath: "/tmp/x", outputSchemaPath: null, model: null };

  const ws = buildArgv({ ...common, sandbox: "workspace-write" });
  assert.ok(ws.includes("-s") && ws.includes("workspace-write"), "default keeps the OS sandbox");
  assert.ok(!ws.includes("--dangerously-bypass-approvals-and-sandbox"));

  const bypass = buildArgv({ ...common, sandbox: "bypass" });
  assert.ok(bypass.includes("--dangerously-bypass-approvals-and-sandbox"), "bypass drops the OS sandbox");
  assert.ok(!bypass.includes("-s"), "bypass must not also pass -s (codex rejects both)");

  // resume inherits the session sandbox — neither flag (codex rejects -s on resume)
  const resume = buildArgv({ ...common, resumeSessionId: "sess-1", sandbox: "bypass" });
  assert.ok(!resume.includes("-s") && !resume.includes("--dangerously-bypass-approvals-and-sandbox"));
});
