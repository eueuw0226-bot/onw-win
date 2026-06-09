// B2 探勘 tests: condition-gated read-only explorer windows after the map
// accept — reports become a hash-pinned trust artifact, blocking gaps feed
// the risk score and the trust-gap stop, failures degrade without killing.

import { test } from "node:test";
import assert from "node:assert/strict";

import { makeScratchRepo, writeQueue, setupStubEnv, happyResponses, CHANGE_ID } from "./helpers/scratch.mjs";
import { loadCtx, newRunState, saveState } from "../driver/context.mjs";
import { runLoop } from "../driver/machine.mjs";
import { loadPack, runBattery, renderBattery } from "../driver/gates/index.mjs";
import { readJson, writeJson } from "../driver/util.mjs";

const EXPLORER_POLICY = { explorers: { enable_when: { min_predicted_files: 1 } } };

function explorerResponse(role, trustGaps = []) {
  return {
    lastMessage: {
      role,
      inputs_read: role === "backend" ? ["src/calc.mjs"] : ["tests/calc.test.mjs", "package.json"],
      findings: [`${role}: impacted area matches the map`],
      trust_gaps: trustGaps,
      confidence: 0.9,
    },
  };
}

test("explorers spawn on conditions, report becomes a pinned artifact, run lands", { timeout: 180000 }, async () => {
  const root = makeScratchRepo({ policy: EXPLORER_POLICY });
  const { queue } = setupStubEnv(root);
  const happy = happyResponses();
  // map lists src/** and tests/** paths ⇒ backend + testenv spawn, frontend has no territory
  writeQueue(queue, [happy[0], happy[1], explorerResponse("backend"), explorerResponse("testenv"), happy[2], happy[3], happy[4], happy[5]]);

  const ctx = loadCtx(root, CHANGE_ID);
  const state = newRunState(ctx, "change-requests/story.md");
  saveState(ctx, state);
  await runLoop(ctx, state);
  assert.equal(state.run_status, "landed", JSON.stringify(state.pause ?? state, null, 2).slice(0, 2000));

  const events = ctx.ledger.readAll();
  const labels = events.filter((e) => e.type === "window").map((e) => e.payload.label);
  assert.ok(labels.some((l) => /^p2-explorer-backend/.test(l)));
  assert.ok(labels.some((l) => /^p2-explorer-testenv/.test(l)));
  assert.ok(!labels.some((l) => /^p2-explorer-frontend/.test(l)), "frontend has no territory in this change");

  // stored artifact + accept event (hash-pinned like every trust artifact)
  const stored = readJson(ctx.paths.explorerReports);
  assert.equal(stored.change_id, CHANGE_ID);
  assert.deepEqual(stored.reports.map((r) => r.role), ["backend", "testenv"]);
  assert.ok(events.some((e) => e.type === "artifact_accept" && e.payload.artifact === "explorer-reports"));

  // clean explorers ⇒ explorer_gaps_blocking recorded as 0 (ran, found nothing)
  const p2risk = events.find((e) => e.type === "risk" && e.payload.station === "p2");
  assert.equal(p2risk.payload.inputs.explorer_gaps_blocking, 0);

  // the battery covers the new artifact (schema + hash-vs-accept)
  const battery = runBattery(loadPack(ctx, { mode: "audit" }));
  assert.equal(battery.ok, true, renderBattery(battery));

  const metrics = readJson(ctx.paths.metrics);
  assert.equal(metrics.stations.find((s) => s.station === "p2").llm_windows, 3); // map + 2 explorers
});

test("a blocking explorer gap stops the run at the trust-gap gate and scores the risk", { timeout: 120000 }, async () => {
  const root = makeScratchRepo({ policy: EXPLORER_POLICY });
  const { queue } = setupStubEnv(root);
  const happy = happyResponses();
  writeQueue(queue, [
    happy[0],
    happy[1],
    explorerResponse("backend"),
    explorerResponse("testenv", [{ severity: "block", area: "coverage", detail: "touched behavior has no meaningful coverage" }]),
  ]);

  const ctx = loadCtx(root, CHANGE_ID);
  const state = newRunState(ctx, "change-requests/story.md");
  saveState(ctx, state);
  await runLoop(ctx, state);

  assert.equal(state.run_status, "paused");
  assert.equal(state.pause.trigger, "T1");
  assert.equal(state.pause.kind, "trust-gap");
  assert.ok(state.pause.details.some((d) => d.includes("[explorer-testenv] coverage")), state.pause.details.join("\n"));

  const p2risk = ctx.ledger.byType("risk").find((e) => e.payload.station === "p2");
  assert.equal(p2risk.payload.inputs.explorer_gaps_blocking, 1);
});

test("adversarial: editing the explorer-reports artifact after acceptance is caught by the hash", async () => {
  const root = makeScratchRepo({ policy: EXPLORER_POLICY });
  const { queue } = setupStubEnv(root);
  const happy = happyResponses();
  writeQueue(queue, [happy[0], happy[1], explorerResponse("backend"), explorerResponse("testenv"), happy[2], happy[3], happy[4], happy[5]]);

  const ctx = loadCtx(root, CHANGE_ID);
  const state = newRunState(ctx, "change-requests/story.md");
  saveState(ctx, state);
  await runLoop(ctx, state);
  assert.equal(state.run_status, "landed");

  // clean audit first, then a schema-valid edit with NO re-accept
  assert.equal(runBattery(loadPack(ctx, { mode: "audit" })).ok, true);
  const stored = readJson(ctx.paths.explorerReports);
  stored.reports[0].report.confidence = 0.01; // still schema-valid
  writeJson(ctx.paths.explorerReports, stored);

  const result = runBattery(loadPack(ctx, { mode: "audit" }));
  assert.equal(result.ok, false);
  const failed = result.gates.find((g) => g.gate === "artifacts").checks.filter((c) => !c.pass).map((c) => c.id);
  assert.ok(failed.includes("explorer-reports-hash-vs-accept"), renderBattery(result));
});

test("the stored-artifact schema's inner report shape is pinned to the window schema (no drift)", () => {
  const standalone = readJson(new URL("../schemas/explorer-report.schema.json", import.meta.url).pathname);
  const wrapper = readJson(new URL("../schemas/explorer-reports.schema.json", import.meta.url).pathname);
  const stripMeta = (node) => {
    if (Array.isArray(node)) return node.map(stripMeta);
    if (node && typeof node === "object") {
      const out = {};
      for (const [k, v] of Object.entries(node)) {
        if (k === "$schema" || k === "title" || k === "description") continue;
        out[k] = stripMeta(v);
      }
      return out;
    }
    return node;
  };
  assert.deepEqual(
    stripMeta(wrapper.properties.reports.items.properties.report),
    stripMeta(standalone),
    "explorer-reports.schema.json's inline report diverged from explorer-report.schema.json",
  );
});

test("R1/G1: explorer trigger counts entries[], not the agent's risk_inputs summary", { timeout: 180000 }, async () => {
  const root = makeScratchRepo({ policy: EXPLORER_POLICY }); // min_predicted_files: 1
  const { queue } = setupStubEnv(root);
  const happy = happyResponses();
  // the agent under-reports its summary to 0 — but entries[] still declare a
  // changed file (src/calc.mjs modify). Pre-G1 the trigger read risk_inputs and
  // would suppress the explorers; post-G1 it counts entries[] and spawns them.
  const map = JSON.parse(JSON.stringify(happy[1]));
  map.lastMessage.risk_inputs.predicted_files = 0;
  map.lastMessage.risk_inputs.contract_count = 0;
  writeQueue(queue, [happy[0], map, explorerResponse("backend"), explorerResponse("testenv"), happy[2], happy[3], happy[4], happy[5]]);

  const ctx = loadCtx(root, CHANGE_ID);
  const state = newRunState(ctx, "change-requests/story.md");
  saveState(ctx, state);
  await runLoop(ctx, state);

  assert.equal(state.run_status, "landed", JSON.stringify(state.pause ?? state, null, 2).slice(0, 1500));
  const labels = ctx.ledger.readAll().filter((e) => e.type === "window").map((e) => e.payload.label);
  assert.ok(
    labels.some((l) => /^p2-explorer-backend/.test(l)),
    "explorers must spawn from the entries[] surface despite risk_inputs.predicted_files=0",
  );
});
