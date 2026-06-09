# Three-Track Risk Model {#risk-model}

The differentiating asset of ONW2: risk scoring drives an S/M/L track across the
whole pipeline, not just a phase-6 gate. The track determines ceremony (artifact
graph, window count, human gate).

## Scoring {#scoring}

`risk.json = f(machine-derived inputs)` — a pure function whose load-bearing inputs
are machine-derived, not agent self-assessment: the change-file count and the
feature/contract blast radius are counted by the driver from the existence-verified
impact-map `entries[]`, protected-path hits are paths × policy globs, and the actual
size is the P4 git diff. Only `predicted_diff_lines`, `tests_planned`, and the scoped
baseline-trust judgement remain agent estimates — deliberately backstopped by the P4
actual-diff re-judge + monotonic upgrade, never trusted to talk a run down a track
(B3 grill R1). Every fired weight produces an auditable reason. Weights and thresholds
live in `policy.json` (pinned, calibratable). The score maps to a track by threshold
(default M≥3, L≥7).

## Scoring inputs {#scoring-inputs}

- Change-file count and feature/contract surface counts — driver-counted from the
  impact-map `entries[]`, not the agent's `risk_inputs` summary; predicted (P2) and
  actual (P4 git) diff lines/files; tests planned; scoped baseline trust and blocking
  trust gaps; blocking explorer gaps; package task/delta counts.
- **Process signals (self-fix churn)**: P4 checkpoint reds and P5→P4 bounces feed
  the post-build judge — a change that churned to green is riskier than a clean
  pass of equal size. `openspec validate` and chain verification are NOT soft
  inputs here; ONW2 makes them hard gates (validate failure aborts at P3; a broken
  chain is T4), which is strictly stronger than a risk weight.

## Tracks {#tracks}

- **S** (small): slim artifact graph (no design.md), merged P1+P2 window, 4 windows,
  grill-lite prove, 0 human gates.
- **M** (medium): full package, 5 windows, full prove, 0 human gates.
- **L** (large): full package + the single standing human approval gate (after P3),
  5 windows. Any protected-path hit forces at least L.

## Three decision points {#three-point}

The track is judged exactly three times and only escalates:
1. **P2 initial** — from the impact map (first lock).
2. **P3 package re-judge** — from task/delta counts (scale the P2 estimate could not
   see).
3. **P4 actual-diff judge** — from the real diff plus self-fix churn.

## Monotonicity {#monotonic}

A track transition MUST be an upgrade or a no-op; a downgrade is a tamper signal and
is rejected by the audit battery (`track-only-upgrades`). An escalation into L at any
point triggers the L approval gate before landing.

## OpenSpec profiles {#profiles}

The track selects an OpenSpec artifact profile: S uses the slim profile (proposal +
tasks + spec deltas, no design.md; the driver rejects a fat package on S); M/L use
the standard profile (adds design.md). Profile enforcement is a station gate, not a
suggestion.

## Protected paths {#protected-paths}

Paths matched by `policy.risk_protected_paths` force the track to at least L and, the
moment one appears in the worktree, stop the run immediately (T2) — before any
checkpoint runs, not at the end-of-P4 re-judge.
