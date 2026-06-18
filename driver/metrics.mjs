// ONW2 native instrumentation (G13: zero-measurement is over).
// metrics.json is assembled by the driver entirely from the LEDGER (B2:
// run-state windows[] retired — window events are the single source) —
// produced automatically on every change, no manual bookkeeping.

import { STATIONS } from "./context.mjs";
import { getAdapter } from "./adapters/index.mjs";

export function assembleMetrics(ctx, state) {
  const events = ctx.ledger.readAll();
  const byStation = {};
  for (const s of STATIONS) {
    byStation[s] = {
      station: s,
      llm_windows: 0,
      input_tokens: 0,
      cached_input_tokens: 0,
      output_tokens: 0,
      window_ms: 0,
      runs: 0,
      red_runs: 0,
      verdicts: { pass: 0, fail: 0, expected_fail: 0, progress: 0, uncertain: 0 },
    };
  }
  let budgetBreaches = 0;
  for (const e of events) {
    if (e.type !== "window") continue;
    const s = byStation[e.payload?.station];
    if (!s) continue;
    s.llm_windows += 1;
    s.input_tokens += e.payload.input_tokens ?? 0;
    s.cached_input_tokens += e.payload.cached_input_tokens ?? 0;
    s.output_tokens += e.payload.output_tokens ?? 0;
    s.window_ms += e.payload.duration_ms ?? 0;
    if (e.payload.budget_exceeded) budgetBreaches += 1;
  }
  for (const e of events) {
    if (e.type === "run" && byStation[e.payload?.station]) {
      byStation[e.payload.station].runs += 1;
      if (e.payload.exit_code !== 0) byStation[e.payload.station].red_runs += 1;
    }
    if (e.type === "verdict" && byStation[e.payload?.station]) {
      const v = e.payload.verdict;
      if (v in byStation[e.payload.station].verdicts) byStation[e.payload.station].verdicts[v] += 1;
    }
  }

  const pauses = events.filter((e) => e.type === "pause").map((e) => ({
    trigger: e.payload.trigger,
    station: e.payload.station,
    seq: e.seq,
  }));
  const decisions = events.filter((e) => e.type === "decision").length;

  const totals = {
    llm_windows: 0,
    input_tokens: 0,
    cached_input_tokens: 0,
    output_tokens: 0,
    window_ms: 0,
    runs: 0,
    red_runs: 0,
    budget_breaches: budgetBreaches,
  };
  for (const s of Object.values(byStation)) {
    totals.llm_windows += s.llm_windows;
    totals.input_tokens += s.input_tokens;
    totals.cached_input_tokens += s.cached_input_tokens;
    totals.output_tokens += s.output_tokens;
    totals.window_ms += s.window_ms;
    totals.runs += s.runs;
    totals.red_runs += s.red_runs;
  }

  return {
    schema: 2,
    change_id: ctx.changeId,
    adapter: getAdapter(ctx.policy).ADAPTER_NAME,
    track: state.track,
    window_plan: state.window_plan ?? null,
    started_at: state.created_at,
    finished_at: state.updated_at,
    run_status: state.run_status,
    stations: Object.values(byStation),
    totals,
    human: {
      pauses,
      decisions,
      constant_gates: 0,
    },
    ledger_events: events.length,
    bounces: state.build?.bounces ?? 0,
  };
}
