# one-n-workflow/ — framework internals (ONW2)

Guardrails for anyone (human or agent) editing the framework itself. The
workflow that RUNS changes is documented in `docs/onw2-blueprint.zh-TW.md`;
target-project usage lives in the root `AGENTS.md` thin shell.

## Layout

- `bin/onw.mjs` — CLI (start/status/decide/resume/render/verify-chain/audit)
- `driver/` — deterministic machine: stations, ledger (hash chain + HMAC),
  recorder, worktree isolation, risk, adapters, **gates/** (the audit battery:
  runs inline at P6 pre-land AND offline via `onw audit` — same code). No
  LLM-facing code paths here may depend on agent-supplied data without
  validation.
- `schemas/` — JSON Schemas; also passed verbatim to `codex exec
  --output-schema`. Keep strict-mode friendly (all properties required,
  `additionalProperties: false`).
- `runtime/briefs/` — the five station briefs (≤120 lines each). The roster is
  fixed; do not add per-change briefs.
- `runtime/roles/` — the three explorer cards (≤80 lines each: backend /
  frontend / testenv). Read-only K6 sub-agents P2 spawns on M/L when impact
  warrants (policy `explorers`). The roster is fixed; do not add per-change
  roles.
- `policy.json` — quotas/thresholds/globs. Pinned by tree-hash at P0.
- `evidence/<change-id>/` — driver-written run artifacts. NEVER edit by hand:
  the ledger is hash-chained and the framework tree (minus evidence/) is
  pinned; manual edits trip T4 for the active run.
- `driver-tests/` — `node --test "driver-tests/*.test.mjs"` must stay green,
  including the tamper fixtures.

## Invariants (do not negotiate these in PRs)

1. The driver is the only ledger writer; human decisions enter only via
   `onw decide` on a TTY.
2. Every PASS verdict cites at least one recorder run_id (`appendVerdict`
   throws otherwise) — keep it that way.
3. Gates and the recorder execute from the MAIN tree; worktree content is data.
4. Event types are a closed enum; extend the enum consciously, never bypass it.
5. Agent windows get artifacts via injection and return JSON via schema —
   no discovery loading, no MD/JSON twin artifacts.
6. The framework integrity pin is re-verified before EVERY spawn (recorder
   runs and LLM windows alike), not just at station boundaries — a drifted
   framework mid-station dies at the next piece of evidence (T4), which is
   what makes the no-OS-sandbox `claude` adapter safe for P4.
7. Tracks only ever upgrade (S→M→L), judged at three points (P2 initial,
   P3 package size, P4 actual diff). Never add a downgrade path.

## Editing rules

- Mid-run framework edits break the integrity pin by design. Land framework
  changes between runs.
- New deterministic checks belong in `driver/` (stations or gates), not in
  agent-callable scripts.
- The legacy `scripts/check-*.mjs` gate generation was retired in B1: intents
  live in `driver/gates/` (mapping: `docs/b1-gates-gap-analysis.zh-TW.md`).
  Do not resurrect agent-callable gate scripts.
