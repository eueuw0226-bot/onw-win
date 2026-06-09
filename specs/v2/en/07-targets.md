# Targets and Calibration {#targets}

Targets become real measurements from B0 on (driver-native metrics). Numbers marked
*provisional* derive from a single real run (B0) and are not yet authoritative.

## Target table {#target-table}

| Metric | Target | Status |
| --- | --- | --- |
| Standing human gates | 0 (S/M) / 1 (L) | met |
| LLM windows per change | 4 (S) / 5 (M/L) | met (station windows; P4 session resumes are a separate quota axis) |
| Agent-authored artifacts per change | ≤12 | near line; recheck at pilot |
| Prove-station injection | ≤400 lines | met (budgeted, test-locked) |
| Driver-injected context per window | ≤~15K tokens *(provisional)* | controllable; B0 P1 = 13K pure injection |
| Total observed window input | reported, not hard-capped | adapter + agent-read dominated; B0 P3 = 468K @ 92% cached (~37K uncached) |
| "passed" evidence form | 100% run_id-backed | met |
| Ledger protection | adversarial fixtures all caught | met |
| Recovery cost | ≤100-line run-state | met |
| Metric acquisition | driver-native, automatic | met |

## Calibration status {#calibration-status}

The blueprint's single "≤50K tokens / window" target is re-defined (D3): the 50K
context-rot intent maps to *relevant uncached context*, kept small by the lean
projection. The raw single-window input is adapter-dominated (high cache ratios) and
is reported, not hard-capped. The `policy.json` `default_input_tokens` value is a soft
over-read alarm (`budget_exceeded`), not a hard ceiling.

What canNOT be calibrated offline (genuinely needs the real pilot's multiple varied
changes):
- Risk thresholds (M≥3 / L≥7) — B0 is a single forced-M point.
- Process-signal (churn) weights — B0 had zero bounces.
- The exact driver-injection ceiling — needs an injection-size distribution.

These remain *provisional* until the pilot; the driver records the data to set them.

## Open acceptance {#open-acceptance}

One B3 acceptance criterion is open by design: a pilot landing on a real (non-sample)
repository, with the target numbers revised against its metrics. Everything else is
built, conformance-audited against the blueprint, and test-covered (69 driver tests
green; B0 evidence audits 9/9 with explicit era-skips). The framework is committed
clean; the pilot is runnable hands-off when a real repository and change story are
provided.
