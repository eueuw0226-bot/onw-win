# Seven Stations {#stations}

The pipeline is exactly seven stations, run in order by the driver. P0 and P6 are
pure driver (no LLM window). The rest open one short-lived window each (P2 may
also open read-only explorer windows; P4 may resume its session).

## Contract shape {#contract-shape}

Each station below states: **In** (what it consumes), **Out** (artifacts it
produces), **Invariants** (what MUST hold on success), **Fail** (failure paths and
their trigger). A station that cannot satisfy an invariant either bounces within
quota or pauses on a trigger (`03-pause-cli`); it never lands on a broken invariant.

## P0 Ground {#p0}

- **In**: change-id, story file. **Out**: integrity pins (framework tree-hash +
  specs baseline), preflight probes, frozen green baseline run, window-plan.
- **Invariants**: the framework tree-hash MUST be the ledger's opening event; the
  baseline full suite MUST be green (PASS half of every later PASS→PASS); openspec
  workspace MUST exist (driver bootstraps it).
- **Fail**: red baseline → T1; missing story / openspec init failure → T3.

## P1 Frame {#p1}

- **In**: story, optional brownfield baseline (`specs/spec-index.md`, freeze-scope).
  **Out**: `system-spec.json` (RQs with verbatim `user_story_quote`, acceptance,
  non-goals, open questions).
- **Invariants**: every RQ's `user_story_quote` MUST be a verbatim substring of the
  story; the artifact MUST validate against its schema.
- **Fail**: blocking open question → T3. On the merged (S) topology P1 returns both
  `system_spec` and `impact_map` in one window.

## P2 Map {#p2}

- **In**: system-spec, baseline. **Out**: `impact-map.json` (per-RQ files, contracts,
  features, tests, test-infra, risk inputs, scoped baseline trust); `risk.json`;
  the locked track; optional `explorer-reports.json`.
- **Invariants**: this is where the track first locks (from the impact map);
  read-only explorer windows obey the K6 contract (≤2K return, evidence metadata).
- **Fail**: blocking trust/explorer gap raises risk; a protected path in the impact
  forces at least L.

## P3 Plan {#p3}

- **In**: lean projection of system-spec ⋈ impact-map (`05-context-artifacts`).
  **Out**: the OpenSpec change package (proposal, tasks, spec deltas; design.md on
  M/L only); plan-handoff with RQ→task→test mapping; rq-ledger rows.
- **Invariants**: `openspec validate --strict` MUST pass; tasks MUST parse the task
  grammar, test-first; the track is re-judged from package size (second decision
  point) and only escalates.
- **Fail**: an RQ left unplanned and undeferred fails the station. On L (or an
  escalation into L), P3 renders a ≤200-line approval brief and pauses on T2 — the
  single standing human gate.

## P4 Build {#p4}

- **In**: lean projection, tasks recitation. **Out**: the implemented diff in a
  `change/<id>` git worktree; per-task driver commits; FAIL→PASS run pairs.
- **Invariants**: gates and the recorder run from the MAIN tree; the driver computes
  the diff (never a self-reported dirty list); every task's done-ness is backed by a
  green checkpoint run_id; a `[chore]` task MAY be a no-op, impl/test/spec MUST change
  files; risk is re-judged on the actual diff plus self-fix churn (third decision
  point, only escalates).
- **Fail**: a protected path appearing in the worktree → immediate T2; checkpoint quota
  exhausted → T1; repeated `blocked` → T3; a touch of `one-n-workflow/**` / evidence
  / ledger → T4.

## P5 Prove {#p5}

- **In**: a budgeted blind dossier (story quotes, spec deltas, driver-computed diff,
  run index) — deliberately **no builder narrative**. **Out**: `prove-report.json`
  (per-RQ binary sub-checks, verdict, confidence, code-vs-story grill).
- **Invariants**: the deterministic half (full-suite re-run, FAIL→PASS completeness,
  `openspec validate`, chain) is the driver's; the prover only judges semantics; each
  RQ MUST carry ≥1 objective `binary_checks`; a `pass` verdict with any failing
  sub-check is incoherent and is forced to T5; on M/L a missing FAIL→PASS pair fails
  the station.
- **Fail**: confidence below threshold or an incoherent pass → T5 (never ship on low
  confidence); a verified failing RQ → bounce to P4 within quota.

## P6 Land {#p6}

- **In**: the proven diff. **Out**: merge commit, final main-tree full suite, openspec
  archive, regenerated `specs/spec-index.md` + freeze record, `metrics.json`,
  `land-report.md`, sealed ledger.
- **Invariants**: a full self-audit battery MUST pass before the irreversible merge;
  the worktree MUST be fully committed; the landing diff MUST be byte-identical to the
  diff P5 judged (prove-what-you-land); the baseline truth rolls forward (spec-index +
  freeze regenerated).
- **Fail**: self-audit failure / post-prove diff drift → T4; merge conflict or final red
  suite → T1.

## Cross-station invariants {#cross-station-invariants}

1. Every PASS claim cites a driver-recorded run_id, or it FAILs.
2. The framework pin is re-verified before every spawn and every gate execution; drift
   → T4.
3. Tracks only escalate (S→M→L), never downgrade, across all three decision points.
4. State is on disk after every station; `onw resume` reconstructs from ≤100 lines of
   run-state plus the ledger.
