# specs/v2 — ONW2 formal specification (正式規格)

The normative, as-built specification of ONW2. Supersedes the legacy `phase0-7`
draft (now `specs/legacy/`). The blueprint `docs/onw2-blueprint.zh-TW.md` remains the
design rationale; this is what MUST hold.

## Layout

- `en/` — the **canonical, machine-checked source**.
- `zh/` — a **full human mirror** with the identical heading skeleton.
- `scripts/check-spec-parity.mjs` — enforces structural parity (G11). Run it in CI /
  pre-commit; it is also a driver test.

## The G11 contract (zh/en drift = hard failure)

Every heading carries a stable, language-independent `{#anchor}`. The ordered
sequence of `(level, anchor)` pairs in `en/X.md` MUST equal `zh/X.md`. Heading text
and body prose are freely translated; **structure cannot drift** without turning the
parity check red. To add or move a section, change both files; to translate, change
only the prose.

## Sections

| # | en / zh | Covers |
| --- | --- | --- |
| 00 | `00-overview.md` | positioning, design creeds, station map, conventions |
| 01 | `01-stations.md` | the seven station contracts + cross-station invariants |
| 02 | `02-risk-tracks.md` | three-track risk model, scoring, three decision points |
| 03 | `03-pause-cli.md` | T1–T5 triggers, the onw CLI, pause report |
| 04 | `04-trust.md` | recorder, ledger, worktree isolation, pin, honest boundary |
| 05 | `05-context-artifacts.md` | context architecture + artifact economy |
| 06 | `06-runtime-openspec.md` | adapters, runtime files, entry chain, OpenSpec |
| 07 | `07-targets.md` | §15 targets + provisional calibration + the open acceptance |
