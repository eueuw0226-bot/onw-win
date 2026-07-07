// Cost/time levers (Tier 0): P-1 parallel explorers (runWindowsParallel), P-2
// metrics cache view, P-3 handoff digest (renderDoneSummaries). The natural
// integration path (the dry suites) is pre-existing-red at P1 in this env
// (windows-test-baseline), so these verify the new units directly.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ledger, verifyChain } from "../driver/ledger.mjs";
import { newKeyHex } from "../driver/util.mjs";
import { runWindowsParallel } from "../driver/stations/common.mjs";
import { assembleMetrics } from "../driver/metrics.mjs";
import { renderDoneSummaries } from "../driver/stations/p4-build.mjs";
import { setupStubEnv, writeQueue } from "./helpers/scratch.mjs";

// ---- P-1: runWindowsParallel ------------------------------------------------
test("P-1 runWindowsParallel: N results in order, ledger events in SPEC order, chain intact", async () => {
  const dir = mkdtempSync(join(tmpdir(), "onw-rwp-"));
  const briefsDir = join(dir, "briefs");
  mkdirSync(briefsDir, { recursive: true });
  writeFileSync(join(briefsDir, "stub.md"), "stub brief", "utf8");
  const key = newKeyHex();
  const ledgerPath = join(dir, "ledger.jsonl");
  const ctx = {
    policy: { windows: { adapter: "codex" } },
    paths: { windowsDir: join(dir, "windows"), runState: join(dir, "run-state.json") },
    briefsDir,
    schemasDir: join(dir, "schemas"),
    owRoot: dir,
    evidenceDir: dir,
    ledger: new Ledger(ledgerPath, key),
  };
  const { queue, stub } = setupStubEnv(dir);
  // win32SpawnArgs runs ONW_CODEX_BIN via cmd.exe (shell:true) with no `node`
  // prefix, so a bare .mjs stub never executes on Windows (the same reason the
  // dry suites are red at P1 here). Wrap it in a .cmd that invokes node.
  if (process.platform === "win32") {
    const cmd = join(dir, "codex-stub.cmd");
    writeFileSync(cmd, `@node "${stub}" %*\r\n`, "utf8");
    process.env.ONW_CODEX_BIN = cmd;
  }
  // identical responses: the queue-stub cursor is not parallel-safe, but with
  // identical payloads every racing spawn gets the same valid JSON — which is
  // exactly what a real adapter gives each concurrent window (its own response).
  const resp = { lastMessage: { ok: true }, usage: { input_tokens: 1000, cached_input_tokens: 900, output_tokens: 100 } };
  writeQueue(queue, [resp, resp, resp]);

  const specs = ["a", "b", "c"].map((n) => ({
    station: "p2", label: `w-${n}`, briefName: "stub",
    directive: `run ${n}`, sandbox: "read-only", cwd: dir,
  }));
  const results = await runWindowsParallel(ctx, {}, specs);

  assert.equal(results.length, 3);
  for (const r of results) assert.deepEqual(r.json, { ok: true });
  // the concurrency-safety property: ledger window events land in SPEC order
  // (the serial bookkeeping phase), never spawn-completion order.
  assert.deepEqual(ctx.ledger.byType("window").map((e) => e.payload.label), ["w-a", "w-b", "w-c"]);
  // and the hash chain is intact — no concurrent-append corruption.
  assert.ok(verifyChain(ledgerPath, key).ok, "ledger chain verifies");
});

// ---- P-2: metrics cache view ------------------------------------------------
test("P-2 assembleMetrics: effective (cache-weighted) input, hit rate, low-cache resumed flag", () => {
  const dir = mkdtempSync(join(tmpdir(), "onw-metrics-"));
  const ledger = new Ledger(join(dir, "ledger.jsonl"), newKeyHex());
  const w = (label, session_id, input, cached) =>
    ledger.append("window", { station: "p4", label, session_id, input_tokens: input, cached_input_tokens: cached, output_tokens: 1000, duration_ms: 1000, budget_exceeded: false });
  w("p4-T1-r0", "s1", 1_000_000, 900_000); // fresh (s1 first seen)
  w("p4-T2-r0", "s1", 2_000_000, 1_900_000); // resumed, high cache → fine
  w("p4-T3-r0", "s1", 3_000_000, 300_000); // resumed, hit 0.1 < 0.5 → FLAGGED

  const ctx = { changeId: "x", policy: { windows: { adapter: "codex" } }, ledger };
  const state = { track: "L", run_status: "landed", created_at: "t", updated_at: "t", build: { bounces: 0 } };
  const m = assembleMetrics(ctx, state);

  assert.equal(m.cache.multiplier, 0.1);
  assert.ok(m.cache.hit_rate > 0 && m.cache.hit_rate < 1, "overall hit rate in (0,1)");
  assert.ok(m.totals.effective_input_tokens < m.totals.input_tokens, "effective < raw input");
  // only the resumed low-cache window is flagged (fresh + high-cache are not)
  assert.deepEqual(m.cache.low_cache_resumed_windows.map((x) => x.label), ["p4-T3-r0"]);
  const p4 = m.stations.find((s) => s.station === "p4");
  assert.ok(p4.effective_input_tokens > 0 && p4.cache_hit_rate > 0, "per-station cache fields present");
});

// ---- P-3: renderDoneSummaries ----------------------------------------------
test("P-3 renderDoneSummaries: only DONE tasks, with files; excludes not-done", () => {
  const tasks = [{ id: "T1", done: true }, { id: "T2", done: false }, { id: "T3", done: true }];
  const summaries = {
    T1: { summary: "built dashboard service", files: ["dashboard.service.ts", "dashboard.response.ts"] },
    T2: { summary: "not done yet", files: ["x.ts"] },
    T3: { summary: "wired OverviewPage", files: [] },
  };
  const out = renderDoneSummaries(tasks, summaries);
  assert.match(out, /T1: built dashboard service \[files: dashboard\.service\.ts, dashboard\.response\.ts\]/);
  assert.match(out, /^- T3: wired OverviewPage$/m); // no files → no [files:] suffix
  assert.doesNotMatch(out, /T2/); // not done → excluded, matches the [x] checklist
});

test("P-3 renderDoneSummaries: nothing done → null (inert, no block injected)", () => {
  assert.equal(renderDoneSummaries([{ id: "T1", done: false }], {}), null);
  assert.equal(renderDoneSummaries([], {}), null);
  assert.equal(renderDoneSummaries([{ id: "T1", done: true }], {}), null); // done but no summary yet
});
