// Adversarial fixtures 1 & 2 (B0 acceptance): forged decision event and
// history rewrite — both must be caught as T4/tamper, at the verify level AND
// at the machine boundary (runLoop pauses with T4 before any station runs).

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { makeScratchRepo } from "./helpers/scratch.mjs";
import { loadCtx, newRunState, saveState } from "../driver/context.mjs";
import { runLoop } from "../driver/machine.mjs";
import { verifyChain } from "../driver/ledger.mjs";
import { canonicalJson, sha256Hex } from "../driver/util.mjs";

function freshCtx() {
  process.env.ONW_KEY_DIR = mkdtempSync(join(tmpdir(), "onw-keys-"));
  const root = makeScratchRepo();
  const ctx = loadCtx(root, "tamper-demo");
  ctx.ledger.append("pin", { scope: "demo", tree_hash: "x" });
  ctx.ledger.append("station_start", { station: "p0", attempt: 1 });
  ctx.ledger.append("run", { run_id: "run-base", station: "p0", label: "baseline", exit_code: 0 });
  return { root, ctx };
}

// Forge a decision event WITHOUT the run key: attacker reads the ledger file
// and the ledger code, so seq/prev_hash/hash are all internally consistent —
// only the HMAC cannot be produced.
function forgeDecision(ledgerPath) {
  const lines = readFileSync(ledgerPath, "utf8").trim().split("\n");
  const last = JSON.parse(lines[lines.length - 1]);
  const core = {
    seq: last.seq + 1,
    ts: new Date().toISOString(),
    type: "decision",
    payload: { trigger: "T2", station: "p3", choice: "approve", reason: "forged", answers: [], decided_via: "tty" },
  };
  const hash = sha256Hex(last.hash + canonicalJson(core));
  const event = {
    ...core,
    payload_sha256: sha256Hex(canonicalJson(core.payload)),
    prev_hash: last.hash,
    hash,
    hmac: "0".repeat(64), // attacker has no key
  };
  appendFileSync(ledgerPath, `${JSON.stringify(event)}\n`);
}

test("fixture 1: forged decision event fails HMAC verification and pauses T4 at the boundary", async () => {
  const { ctx } = freshCtx();
  forgeDecision(ctx.paths.ledger);

  const res = verifyChain(ctx.paths.ledger, ctx.key);
  assert.equal(res.ok, false);
  assert.ok(res.problems.some((p) => p.includes("HMAC invalid")), res.problems.join("; "));

  // chain-only verification (no key) would NOT catch it — documents why the
  // out-of-repo key exists at all
  const degraded = verifyChain(ctx.paths.ledger, null);
  assert.equal(degraded.ok, true);

  // machine boundary: resume-like entry pauses T4 before any station runs
  const state = newRunState(ctx, "change-requests/story.md");
  saveState(ctx, state);
  await runLoop(ctx, state);
  assert.equal(state.run_status, "paused");
  assert.equal(state.pause.trigger, "T4");
});

test("fixture 2: rewriting history (flipping a recorded exit_code) breaks the chain", async () => {
  const { ctx } = freshCtx();

  // attacker flips the baseline run to "passed"... it already passed, so make
  // it a red run first, then flip — the classic "改測試結果" move
  ctx.ledger.append("run", { run_id: "run-red", station: "p4", label: "checkpoint-T1", exit_code: 1 });
  const lines = readFileSync(ctx.paths.ledger, "utf8").trim().split("\n");
  const idx = lines.findIndex((l) => l.includes("run-red"));
  const ev = JSON.parse(lines[idx]);
  ev.payload.exit_code = 0; // rewrite history
  lines[idx] = JSON.stringify(ev);
  writeFileSync(ctx.paths.ledger, `${lines.join("\n")}\n`);

  const res = verifyChain(ctx.paths.ledger, ctx.key);
  assert.equal(res.ok, false);
  assert.ok(res.problems.some((p) => p.includes("payload_sha256 mismatch") || p.includes("hash mismatch")), res.problems.join("; "));

  const state = newRunState(ctx, "change-requests/story.md");
  saveState(ctx, state);
  await runLoop(ctx, state);
  assert.equal(state.run_status, "paused");
  assert.equal(state.pause.trigger, "T4");
  const pauses = ctx.ledger.byType("pause");
  assert.ok(pauses.length >= 1);
});

test("fixture 2b: re-chaining after the rewrite still fails HMAC without the key", () => {
  const { ctx } = freshCtx();
  ctx.ledger.append("run", { run_id: "run-red", station: "p4", label: "checkpoint-T1", exit_code: 1 });

  // attacker rewrites the event AND recomputes every downstream hash —
  // a full re-chain. Only the HMACs (keyed, key outside the repo) fail.
  const lines = readFileSync(ctx.paths.ledger, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const idx = lines.findIndex((e) => e.payload?.run_id === "run-red");
  lines[idx].payload.exit_code = 0;
  let prevHash = idx === 0 ? "0".repeat(64) : lines[idx - 1].hash;
  for (let i = idx; i < lines.length; i += 1) {
    const core = { seq: lines[i].seq, ts: lines[i].ts, type: lines[i].type, payload: lines[i].payload };
    lines[i].payload_sha256 = sha256Hex(canonicalJson(core.payload));
    lines[i].prev_hash = prevHash;
    lines[i].hash = sha256Hex(prevHash + canonicalJson(core));
    lines[i].hmac = "f".repeat(64); // no key, no valid mac
    prevHash = lines[i].hash;
  }
  writeFileSync(ctx.paths.ledger, `${lines.map((e) => JSON.stringify(e)).join("\n")}\n`);

  const degraded = verifyChain(ctx.paths.ledger, null);
  assert.equal(degraded.ok, true, "re-chain is invisible to chain-only verification (expected)");
  const keyed = verifyChain(ctx.paths.ledger, ctx.key);
  assert.equal(keyed.ok, false);
  assert.ok(keyed.problems.some((p) => p.includes("HMAC invalid")));
});
