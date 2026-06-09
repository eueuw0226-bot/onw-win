# ONW2 — Formal Specification v2 {#overview}

This is the normative, as-built specification of one-n-workflow 2.0 (ONW2): a
deterministic, brownfield, spec-driven development workflow that runs LLM agents
under a trust architecture. It supersedes the legacy `phase0-7` draft (now under
`specs/legacy/`). The blueprint `docs/onw2-blueprint.zh-TW.md` remains the design
rationale; this document states what MUST hold.

## Status {#status}

- As-built through B3 stage 1 (framework hardening) + blueprint conformance audit.
- Numbers marked *provisional* are calibrated from a single real run (B0) and are
  not yet authoritative; see `07-targets`.
- One acceptance criterion remains open by design: a pilot on a real (non-sample)
  repository. Everything else is built and test-covered.

## Positioning {#positioning}

ONW2 turns a change story into a landed, audited change through seven stations. A
deterministic Node driver owns all control flow, scheduling, retries, risk
decisions, and the evidence ledger. LLM windows are short-lived and do only what
needs judgement: framing, impact reasoning, planning, building, and blind
semantic review. The conversation is never authoritative — files are.

## Design creeds {#creeds}

1. **Self-report is untrusted; only re-runs are trusted.** Every PASS claim is
   backed by a driver-recorded run_id, or it FAILs.
2. **Scoring and execution are separated.** Gates, ledger, and policy live inside
   the driver process; the executing agent's writable surface cannot reach them.
3. **Determinism to the driver, judgement to the LLM.** Scheduling, retry quotas,
   risk adjudication, and the ledger are code; the LLM only specifies, reasons,
   writes code, and reviews.
4. **Windows are short-lived; files are long-lived.** Each station is a fresh
   window; state is always on disk; hand-off is a ≤150-line digest.
5. **Risk sets the track, and tracks only escalate.** Risk scoring drives an
   S/M/L track that never downgrades.
6. **Continue by default, pause by exception.** Pauses are triggered only by
   T1–T5 and are resumable checkpoints, not suspended processes.
7. **Delta-spec, never spec the whole legacy system.** Each change touches only
   its own spec slice; the full baseline accretes via spec-freeze.

## Station map {#map}

```
P0 Ground → P1 Frame → P2 Map → P3 Plan → P4 Build → P5 Prove → P6 Land
(driver)    (window)   (window   (window)  (window,   (fresh     (driver)
                        +explore)           worktree)  blind win)
```

Human touch points: **0 standing gates on S/M**, **1 on L** (after P3, before P4).
A post-land report exists for asynchronous human audit.

## Spec conventions {#conventions}

- MUST / MUST NOT / SHALL are normative requirements; SHOULD is a strong default.
- Every heading carries a stable `{#anchor}`. The zh mirror under `specs/v2/zh/`
  uses the identical anchor sequence; `scripts/check-spec-parity.mjs` enforces it
  (G11). Prose is translated; structure cannot drift.
