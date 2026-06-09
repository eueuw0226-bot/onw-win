// Gate: run-citation validity — the fake-run_id adversarial surface.
// Old-check ancestry: "evidence references existing files" (family 5),
// hardened far beyond it: a cited run_id must resolve to a ledger run event,
// its log must exist on disk, the log content must re-hash to the ledger's
// output_sha256 (post-hoc log edits), and verdict polarity must be honest
// (a PASS may only stand on green runs — the trust-critical direction; a
// semantic FAIL may legitimately cite a green suite).

import { join } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { sha256Hex } from "../util.mjs";
import { check, gateResult } from "./pack.mjs";

export const GATE = { id: "run-citations", title: "run_id 引用有效性（假 run_id 防線）" };

export function when() {
  return true;
}

export function run(pack) {
  const checks = [];
  const verdicts = pack.events.filter((e) => e.type === "verdict");

  // every verdict cites ≥1 run_id (offline re-statement of appendVerdict's throw)
  const uncited = verdicts.filter((e) => !Array.isArray(e.payload.run_ids) || e.payload.run_ids.length === 0);
  check(
    checks,
    "every-verdict-cites-runs",
    uncited.length === 0,
    uncited.length
      ? `verdicts without run_ids: ${uncited.map((e) => `seq${e.seq}`).join(", ")}`
      : `${verdicts.length} verdicts`,
  );

  // every citation resolves to a recorded run event
  const unresolved = [];
  for (const e of verdicts) {
    for (const id of new Set(e.payload.run_ids ?? [])) {
      if (!pack.runMap.has(id)) unresolved.push(`seq${e.seq}→${id}`);
    }
  }
  check(
    checks,
    "citations-resolve",
    unresolved.length === 0,
    unresolved.length ? `dangling: ${unresolved.slice(0, 8).join(", ")}` : "",
  );

  // polarity: PASS ⇒ all cited runs exited 0; expected_fail ⇒ ≥1 red run
  const dishonestPass = [];
  const fakeExpectedFail = [];
  for (const e of verdicts) {
    const runs = [...new Set(e.payload.run_ids ?? [])].map((id) => pack.runMap.get(id)).filter(Boolean);
    if (!runs.length) continue;
    if (e.payload.verdict === "pass" && runs.some((r) => r.exit_code !== 0)) {
      dishonestPass.push(`seq${e.seq} ${e.payload.subject_kind}:${e.payload.subject_id}`);
    }
    if (e.payload.verdict === "expected_fail" && !runs.some((r) => r.exit_code !== 0)) {
      fakeExpectedFail.push(`seq${e.seq} ${e.payload.subject_kind}:${e.payload.subject_id}`);
    }
  }
  check(checks, "pass-polarity", dishonestPass.length === 0, dishonestPass.slice(0, 5).join(", "));
  check(checks, "expected-fail-polarity", fakeExpectedFail.length === 0, fakeExpectedFail.slice(0, 5).join(", "));

  // run logs: exist on disk (resolved from runsDir, NOT the recorded absolute
  // path) and re-hash to the ledger's output_sha256
  const missingLogs = [];
  const hashMismatch = [];
  for (const [id, payload] of pack.runMap) {
    const logPath = join(pack.runsDir, `${id}.log`);
    if (!existsSync(logPath)) {
      missingLogs.push(id);
      continue;
    }
    const content = readFileSync(logPath, "utf8");
    if (sha256Hex(content) !== payload.output_sha256) hashMismatch.push(id);
  }
  check(
    checks,
    "run-logs-exist",
    missingLogs.length === 0,
    missingLogs.length ? `missing: ${missingLogs.slice(0, 5).join(", ")}` : `${pack.runMap.size} logs`,
  );
  check(
    checks,
    "run-logs-hash-match",
    hashMismatch.length === 0,
    hashMismatch.length ? `edited after recording? ${hashMismatch.slice(0, 5).join(", ")}` : "",
  );

  // rq-ledger citations: checkpoint/verified run_ids resolve; FAIL→PASS pairs
  // are temporally ordered (red strictly before green in the chain) with
  // honest exit codes on both legs.
  const rq = pack.artifacts.rqLedger.value;
  if (rq?.rows) {
    const dangling = [];
    const badPairs = [];
    for (const row of rq.rows) {
      for (const id of [...(row.implemented?.checkpoint_run_ids ?? []), ...(row.verified?.run_ids ?? [])]) {
        if (!pack.runMap.has(id)) dangling.push(`${row.rq_id}→${id}`);
      }
      for (const pair of row.implemented?.fail_to_pass ?? []) {
        const red = pack.runMap.get(pair.red_run_id);
        const green = pack.runMap.get(pair.green_run_id);
        if (!red || !green) {
          badPairs.push(`${row.rq_id}: pair cites unknown run`);
          continue;
        }
        if (red.exit_code === 0) badPairs.push(`${row.rq_id}: red leg ${pair.red_run_id} exited 0`);
        if (green.exit_code !== 0) badPairs.push(`${row.rq_id}: green leg ${pair.green_run_id} exited ${green.exit_code}`);
        if (red.seq >= green.seq) badPairs.push(`${row.rq_id}: red seq${red.seq} not before green seq${green.seq}`);
      }
    }
    check(
      checks,
      "rq-ledger-citations-resolve",
      dangling.length === 0,
      dangling.length ? dangling.slice(0, 5).join(", ") : "",
    );
    check(checks, "fail-to-pass-pairs-honest", badPairs.length === 0, badPairs.slice(0, 5).join("; "));
  }

  return gateResult(GATE.id, checks);
}
