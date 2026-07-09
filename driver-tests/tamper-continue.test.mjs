// Phase 1 — human T4 override + resume-safe checkbox reconcile.
//   1. tasksCheckboxOnlyDiff: recognises the driver's OWN orphaned tasks.md
//      checkbox tick ([ ]<->[x] only) vs any other edit.
//   2. tamperPause: offers `continue` ONLY while the ledger chain verifies; a
//      broken chain stays abort-only. Real tamper (broken chain) never gets a
//      continue option — the regression guard for the trust boundary.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { makeScratchRepo } from "./helpers/scratch.mjs";
import { loadCtx, newRunState, saveState } from "../driver/context.mjs";
import { tamperPause } from "../driver/stations/common.mjs";
import { tasksCheckboxOnlyDiff } from "../driver/stations/p4-build.mjs";
import { canonicalJson, sha256Hex } from "../driver/util.mjs";

// --- 1. tasksCheckboxOnlyDiff -----------------------------------------------

function gitRepoWithTasks(body) {
  const dir = mkdtempSync(join(tmpdir(), "onw-cbx-"));
  const g = (...args) => execFileSync("git", ["-C", dir, ...args], { stdio: "pipe" });
  g("init", "-q");
  g("config", "user.email", "t@t");
  g("config", "user.name", "t");
  g("config", "commit.gpgsign", "false");
  writeFileSync(join(dir, "tasks.md"), body, "utf8");
  g("add", "-A");
  g("-c", "core.autocrlf=false", "commit", "-q", "-m", "init");
  return dir;
}

const TASKS = ["- [ ] T1 [test] add calc tests", "- [ ] T2 [impl] add calc", "- [ ] T3 [test] add e2e"].join("\n") + "\n";

test("tasksCheckboxOnlyDiff: a pure [ ]->[x] toggle is recognised as the driver's own tick", () => {
  const dir = gitRepoWithTasks(TASKS);
  writeFileSync(join(dir, "tasks.md"), TASKS.replace("- [ ] T1", "- [x] T1"), "utf8");
  assert.equal(tasksCheckboxOnlyDiff(dir, "tasks.md"), true);
});

test("tasksCheckboxOnlyDiff: no change → false", () => {
  const dir = gitRepoWithTasks(TASKS);
  assert.equal(tasksCheckboxOnlyDiff(dir, "tasks.md"), false);
});

test("tasksCheckboxOnlyDiff: adding a line is NOT checkbox-only", () => {
  const dir = gitRepoWithTasks(TASKS);
  writeFileSync(join(dir, "tasks.md"), TASKS + "- [ ] T4 [impl] sneaky\n", "utf8");
  assert.equal(tasksCheckboxOnlyDiff(dir, "tasks.md"), false);
});

test("tasksCheckboxOnlyDiff: changing task TEXT (not just the checkbox) is NOT checkbox-only", () => {
  const dir = gitRepoWithTasks(TASKS);
  writeFileSync(join(dir, "tasks.md"), TASKS.replace("add calc tests", "DROP TABLE"), "utf8");
  assert.equal(tasksCheckboxOnlyDiff(dir, "tasks.md"), false);
});

// --- 2. tamperPause option gating -------------------------------------------

function freshCtx() {
  process.env.ONW_KEY_DIR = mkdtempSync(join(tmpdir(), "onw-keys-"));
  const root = makeScratchRepo();
  const ctx = loadCtx(root, "tamper-continue-demo");
  ctx.ledger.append("pin", { scope: "demo", tree_hash: "x" });
  ctx.ledger.append("station_start", { station: "p4", attempt: 1 });
  ctx.ledger.append("run", { run_id: "run-base", station: "p4", label: "checkpoint-T1", exit_code: 0 });
  const state = newRunState(ctx, "change-requests/story.md");
  state.station = "p4";
  saveState(ctx, state);
  return { ctx, state };
}

// forge a decision the attacker cannot HMAC → chain verifies as broken
function breakChain(ledgerPath) {
  const lines = readFileSync(ledgerPath, "utf8").trim().split("\n");
  const last = JSON.parse(lines[lines.length - 1]);
  const core = {
    seq: last.seq + 1,
    ts: new Date().toISOString(),
    type: "decision",
    payload: { trigger: "T2", station: "p4", choice: "approve", reason: "forged", answers: [], decided_via: "tty" },
  };
  const event = {
    ...core,
    payload_sha256: sha256Hex(canonicalJson(core.payload)),
    prev_hash: last.hash,
    hash: sha256Hex(last.hash + canonicalJson(core)),
    hmac: "0".repeat(64),
  };
  appendFileSync(ledgerPath, `${JSON.stringify(event)}\n`);
}

test("tamperPause: ledger chain intact → human `continue` is offered alongside abort", () => {
  const { ctx, state } = freshCtx();
  const res = tamperPause(ctx, state, "builder window touched protected paths", ["openspec/changes/x/tasks.md"]);
  assert.equal(res.paused, true);
  const ids = state.pause.options.map((o) => o.id);
  assert.deepEqual(ids, ["continue", "abort"]);
  assert.equal(state.pause.data.chain_ok, true);
});

test("tamperPause: broken ledger chain → abort ONLY (no continue; substrate compromised)", () => {
  const { ctx, state } = freshCtx();
  breakChain(ctx.paths.ledger);
  const res = tamperPause(ctx, state, "builder window touched protected paths", ["specs/api/spec.md"]);
  assert.equal(res.paused, true);
  const ids = state.pause.options.map((o) => o.id);
  assert.deepEqual(ids, ["abort"]);
  assert.equal(state.pause.data.chain_ok, false);
  assert.match(state.pause.reason, /CHAIN BROKEN/);
});
