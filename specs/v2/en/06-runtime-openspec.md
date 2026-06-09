# Runtime Layer and OpenSpec Integration {#runtime}

## Adapters {#adapters}

The adapter interface is `spawn(brief, manifest, schema) → {artifacts, usage}`. Two
adapters ship: `codex exec` (the reference) and `claude -p`. Adapter selection is a
`policy.json` setting with no environment bypass. Usage reporting feeds `metrics.json`
natively, so every change has measurements from B0 on. Sandbox maps: read-only →
read-only tools (no shell); workspace-write → write tools, the trust boundary being
the worktree + diff guard.

## Runtime files {#runtime-files}

Exactly **5 station briefs + 3 explorer cards = 8 runtime files** (`runtime/briefs/`,
`runtime/roles/`). The roster is fixed; adding a card for a single change is
forbidden. Briefs are ≤120 lines; explorer cards ≤80 lines and carry the K6 evidence
contract.

## Entry chain {#entry-chain}

`templates/runtime/AGENTS.md` is a thin shell pointing only at `node
one-n-workflow/bin/onw.mjs`; `one-n-workflow/AGENTS.md` is the ≤60-line internal
guardrail. Skill and `.agents/` discovery loading are retired entirely — gone, not
fixed. The OPSX interactive prompts remain under `templates/codex-prompts/`
(distributed by `scripts/sync-opsx-prompts.mjs`) as an interactive fallback.

## OpenSpec integration {#openspec-integration}

- Always call the CLI directly (`--yes`, `--json`, `--no-interactive`, `--strict`,
  nonzero exit codes); never depend on skill-internal behavior (the #863 lesson).
- The recorder does defensive JSON extraction (first-run stdout banner pollution is
  real and handled).
- Track ↔ profile: S slim, M/L standard. `openspec archive --yes` at P6 folds the
  delta into the baseline; the driver then regenerates `specs/spec-index.md` from the
  capability surface and writes the freeze record.
- Retired components (legacy 8-phase templates, the standalone `check-*.mjs` scripts,
  dirty-manifest self-reporting) do not exist in the live tree; their intent is
  absorbed into `driver/gates/` and the worktree model.
