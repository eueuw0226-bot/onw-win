// ONW2 native instrumentation (G13: zero-measurement is over).
// metrics.json is assembled by the driver entirely from the LEDGER (B2:
// run-state windows[] retired — window events are the single source) —
// produced automatically on every change, no manual bookkeeping.

import { STATIONS } from "./context.mjs";
import { getAdapter } from "./adapters/index.mjs";

// Codex GPT-5.x cached input reads bill at ~0.1x (verified vs OpenAI pricing:
// gpt-5.3-codex $1.75 input / $0.175 cached). "Effective" input weights the
// cached portion by this so metrics reflect real cost, not the raw prefix a
// resumed session re-sends each turn (93% of which is a cache hit). Adjust if
// the run's model differs.
const CACHED_INPUT_MULTIPLIER = 0.1;
const effInput = (input, cached) => (input - cached) + Math.round(cached * CACHED_INPUT_MULTIPLIER);
const hitRate = (input, cached) => (input > 0 ? Number((cached / input).toFixed(3)) : 0);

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
  const seenSessions = new Set();
  const lowCacheResumed = [];
  for (const e of events) {
    if (e.type !== "window") continue;
    const s = byStation[e.payload?.station];
    if (!s) continue;
    s.llm_windows += 1;
    const inp = e.payload.input_tokens ?? 0;
    const cch = e.payload.cached_input_tokens ?? 0;
    s.input_tokens += inp;
    s.cached_input_tokens += cch;
    s.output_tokens += e.payload.output_tokens ?? 0;
    s.window_ms += e.payload.duration_ms ?? 0;
    if (e.payload.budget_exceeded) budgetBreaches += 1;
    // R5 diagnostic: a RESUMED turn (its session_id already appeared) should
    // re-hit its cached prefix. A low hit rate on a large resumed turn means the
    // prompt prefix mutated turn-to-turn → we paid full price for context that
    // should have been cached. Surface it, don't let it hide in the aggregate.
    const sid = e.payload.session_id ?? null;
    const resumed = sid && seenSessions.has(sid);
    if (sid) seenSessions.add(sid);
    if (resumed && inp >= 500000 && hitRate(inp, cch) < 0.5) {
      lowCacheResumed.push({ label: e.payload.label, station: e.payload.station, input_tokens: inp, cache_hit_rate: hitRate(inp, cch) });
    }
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
    // per-station effective (cache-weighted) input + cache hit rate
    s.effective_input_tokens = effInput(s.input_tokens, s.cached_input_tokens);
    s.cache_hit_rate = hitRate(s.input_tokens, s.cached_input_tokens);
  }
  totals.effective_input_tokens = effInput(totals.input_tokens, totals.cached_input_tokens);
  totals.cache_hit_rate = hitRate(totals.input_tokens, totals.cached_input_tokens);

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
    cache: {
      multiplier: CACHED_INPUT_MULTIPLIER,
      hit_rate: totals.cache_hit_rate,
      effective_input_tokens: totals.effective_input_tokens,
      low_cache_resumed_windows: lowCacheResumed,
    },
    human: {
      pauses,
      decisions,
      constant_gates: 0,
    },
    ledger_events: events.length,
    bounces: state.build?.bounces ?? 0,
  };
}
