// ONW2 render-on-demand (blueprint §5/§8). Human-readable MD exists at exactly
// three places: pause-report, L-track approval brief (B2), land-report — all
// script-rendered, never LLM-written. `onw render` adds ad-hoc artifact views.

import { join } from "node:path";
import { readJsonOr } from "./util.mjs";
import { readEvents } from "./ledger.mjs";

const STATIONS = ["p0", "p1", "p2", "p3", "p4", "p5", "p6"];

// Window facts come from the ledger (B2: run-state windows[] retired); no key
// needed — reading the chain requires no secret.
function windowEvents(ctx) {
  return readEvents(ctx.paths.ledger).filter((e) => e.type === "window");
}

export function renderPauseReport(ctx, state, pause) {
  const lines = [];
  lines.push(`# Pause report — ${ctx.changeId}`);
  lines.push("");
  lines.push(`- trigger: **${pause.trigger}** (${triggerName(pause.trigger)})`);
  if (pause.kind) lines.push(`- kind: ${pause.kind}`);
  lines.push(`- station: ${pause.station}`);
  lines.push(`- time: ${new Date().toISOString()}`);
  lines.push(`- reason: ${pause.reason}`);
  if (pause.evidence?.length) {
    lines.push("");
    lines.push("## Evidence");
    for (const e of pause.evidence) lines.push(`- ${e}`);
  }
  if (pause.details?.length) {
    lines.push("");
    lines.push("## Details");
    for (const d of pause.details.slice(0, 60)) lines.push(`- ${d}`);
  }
  if (pause.data?.diff) {
    lines.push("");
    lines.push("## Diff — what changed in the flagged paths (review before `continue`)");
    lines.push("```diff");
    lines.push(String(pause.data.diff));
    lines.push("```");
  }
  lines.push("");
  lines.push("## Options");
  for (const opt of pause.options) lines.push(`- \`${opt.id}\` — ${opt.label}`);
  lines.push("");
  lines.push("## How to act");
  lines.push("```");
  lines.push(`node one-n-workflow/bin/onw.mjs decide ${ctx.changeId}`);
  lines.push(`node one-n-workflow/bin/onw.mjs resume ${ctx.changeId}`);
  lines.push("```");
  lines.push("");
  lines.push("Paused state is a checkpoint, not a hung process — safe to act hours later.");
  return lines.join("\n");
}

function triggerName(t) {
  return {
    T1: "hard gate / checkpoint quota exhausted",
    T2: "L-track approval / protected path",
    T3: "blocking open question",
    T4: "integrity violation — tamper suspect",
    T5: "semantic confidence below threshold",
  }[t] ?? t;
}

export function renderLandReport(ctx, state, data) {
  const lines = [];
  lines.push(`# Land report — ${ctx.changeId}`);
  lines.push("");
  lines.push(`- story: ${state.story_path}`);
  lines.push(`- track: ${state.track}${state.window_plan ? ` | window plan: ${state.window_plan}` : ""} | windows: ${windowEvents(ctx).length} | bounces: ${state.build.bounces}`);
  lines.push(`- merge commit: ${data.merge_commit}`);
  lines.push(`- final full-suite run: ${data.final_run_id} (PASS)`);
  lines.push(`- baseline run: ${state.baseline.run_id} (PASS→PASS held)`);
  lines.push(`- openspec archive: ${data.archived ? "done" : "SKIPPED"}`);
  lines.push("");
  lines.push("## RQ outcomes");
  const rq = readJsonOr(ctx.paths.rqLedger, { rows: [] });
  lines.push("");
  lines.push("| RQ | verdict | confidence | checkpoints | fail→pass |");
  lines.push("| --- | --- | --- | --- | --- |");
  for (const row of rq.rows) {
    lines.push(
      `| ${row.rq_id} | ${row.verified.verdict} | ${row.verified.confidence ?? "—"} | ${row.implemented.checkpoint_run_ids.length} | ${row.implemented.fail_to_pass.length ? "yes" : "—"} |`,
    );
  }
  lines.push("");
  lines.push("## Diff");
  lines.push(`- files: ${data.diff.files.length}, +${data.diff.insertions} −${data.diff.deletions}`);
  for (const f of data.diff.files.slice(0, 40)) {
    lines.push(`  - ${f.path} (+${f.insertions} −${f.deletions})`);
  }
  lines.push("");
  // B3 D1: the per-station digests were write-only telemetry (grill: 17 writes,
  // 0 reads). Surface them here so the human async-audit (blueprint §3 P6) sees
  // the decision trail without parsing the ledger — giving digests a real reader.
  lines.push("## Station decision trail (digests)");
  lines.push("");
  for (const st of STATIONS) {
    const d = readJsonOr(join(ctx.paths.digestsDir, `${st}.json`), null);
    if (!d) continue;
    lines.push(`- **${st}** — ${(d.decisions ?? []).join("; ") || "(no decisions)"}`);
    for (const f of d.risk_flags ?? []) lines.push(`    ⚠ ${f}`);
    for (const o of d.open_items ?? []) lines.push(`    ◌ ${o}`);
  }
  lines.push("");
  lines.push("## Async audit pointers");
  lines.push(`- ledger: one-n-workflow/evidence/${ctx.changeId}/ledger.jsonl (verify: onw verify-chain ${ctx.changeId})`);
  lines.push(`- runs: one-n-workflow/evidence/${ctx.changeId}/runs/`);
  lines.push(`- metrics: one-n-workflow/evidence/${ctx.changeId}/metrics.json`);
  lines.push("");
  lines.push("~45% of accepted agent PRs still need follow-up fixes (research §3.3) — full auto ≠ no audit.");
  return lines.join("\n");
}

// L-track standing approval brief (blueprint §3 P3): the ONE human decision
// input the blueprint promises — RQs + quotes, impact, risk score + reasons,
// package summary, protected-path hits. ≤200 lines by construction (capped
// sections); script-rendered, never LLM-written.
export function renderApprovalBrief(ctx, state, { reason, diff = null } = {}) {
  const spec = readJsonOr(ctx.paths.systemSpec, { rqs: [] });
  const impact = readJsonOr(ctx.paths.impactMap, { entries: [], baseline_trust: { gaps: [] } });
  const risk = readJsonOr(ctx.paths.risk, { score: null, reasons: [], inputs: {} });
  const rq = readJsonOr(ctx.paths.rqLedger, { rows: [] });
  const explorers = readJsonOr(ctx.paths.explorerReports, null);
  const lines = [];

  lines.push(`# L-track approval brief — ${ctx.changeId}`);
  lines.push("");
  lines.push(`- track: **L** | reason: ${reason}`);
  lines.push(`- risk score: **${risk.score}** → ${risk.inputs?.protected_path_hits?.length ? "protected-path ⇒ L" : "threshold ⇒ L"}`);
  if (diff) lines.push(`- actual diff: ${diff.files.length} files, +${diff.insertions} −${diff.deletions}`);
  lines.push("");

  lines.push("## Requirements (verbatim story quotes)");
  for (const r of (spec.rqs ?? []).slice(0, 30)) {
    lines.push(`- **${r.rq_id}** ${r.statement}`);
    lines.push(`  > ${r.user_story_quote}`);
  }
  lines.push("");

  lines.push("## Why L (risk reasons)");
  for (const why of (risk.reasons ?? []).slice(0, 20)) lines.push(`- ${why}`);
  const hits = risk.inputs?.protected_path_hits ?? [];
  if (hits.length) {
    lines.push("");
    lines.push("## ⚠ Protected paths in scope");
    for (const p of hits.slice(0, 20)) lines.push(`- \`${p}\``);
  }
  lines.push("");

  lines.push("## Impact surface");
  const features = new Set();
  const contracts = new Set();
  for (const e of impact.entries ?? []) {
    for (const f of e.features ?? []) features.add(f);
    for (const c of e.contracts ?? []) contracts.add(c);
  }
  lines.push(`- features: ${[...features].slice(0, 20).join(", ") || "—"}`);
  lines.push(`- contract surfaces: ${[...contracts].slice(0, 20).join(", ") || "—"}`);
  const blockGaps = (impact.baseline_trust?.gaps ?? []).filter((g) => g.severity !== "info");
  if (blockGaps.length) {
    lines.push(`- trust gaps: ${blockGaps.slice(0, 10).map((g) => `[${g.severity}] ${g.area}`).join(", ")}`);
  }
  if (explorers?.reports?.length) {
    lines.push(`- explorers: ${explorers.reports.map((r) => r.role).join(", ")}`);
  }
  lines.push("");

  lines.push("## Package summary");
  const planned = (rq.rows ?? []).filter((r) => !r.deferral);
  const deferred = (rq.rows ?? []).filter((r) => r.deferral);
  const taskIds = new Set(planned.flatMap((r) => r.plan?.task_ids ?? []));
  const deltaFiles = new Set(planned.flatMap((r) => r.plan?.delta_files ?? []));
  lines.push(`- RQs planned: ${planned.length}${deferred.length ? `, deferred: ${deferred.length}` : ""}`);
  lines.push(`- tasks: ${taskIds.size} | spec deltas: ${deltaFiles.size}`);
  for (const r of planned.slice(0, 20)) {
    lines.push(`  - ${r.rq_id}: tasks [${(r.plan?.task_ids ?? []).join(", ")}]`);
  }
  if (deferred.length) {
    lines.push("- deferred:");
    for (const r of deferred.slice(0, 10)) lines.push(`  - ${r.rq_id}: ${r.deferral?.reason ?? "(no reason)"}`);
  }
  lines.push("");
  lines.push("Approve only if the scope, risk, and protected-path exposure above are acceptable.");
  return lines.join("\n");
}

export function renderStatus(ctx, state) {
  const lines = [];
  lines.push(`change: ${state.change_id}`);
  lines.push(`status: ${state.run_status}  station: ${state.station}  track: ${state.track ?? "—"}`);
  lines.push(`updated: ${state.updated_at}`);
  if (state.pause) {
    lines.push(`PAUSED [${state.pause.trigger}] ${state.pause.reason}`);
    lines.push(`→ decide: node one-n-workflow/bin/onw.mjs decide ${state.change_id}`);
  }
  if (state.worktree) lines.push(`worktree: ${state.worktree.path} (${state.worktree.branch})`);
  const wins = windowEvents(ctx);
  const tok = wins.reduce((a, w) => a + (w.payload.input_tokens ?? 0) + (w.payload.output_tokens ?? 0), 0);
  lines.push(`windows: ${wins.length}  tokens(in+out): ${tok}`);
  if (state.build?.total_red) lines.push(`checkpoint reds: total ${state.build.total_red}, consecutive ${state.build.consecutive_red}`);
  return lines.join("\n");
}

export function renderArtifact(name, value) {
  const lines = [`# ${name}`, "", "```json", JSON.stringify(value, null, 2), "```"];
  return lines.join("\n");
}
