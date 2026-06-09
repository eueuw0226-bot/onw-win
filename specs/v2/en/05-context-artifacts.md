# Context Architecture and Artifact Economy {#context-economy}

Lean context is a quality lever, not only a cost saving: relevant context past ~50K
tokens degrades model quality. The driver rations what each window sees.

## Windows {#windows}

Each station spawns a fresh agent session. There is no discovery-loading (no scanning
`.agents/`). The driver injects, in a fixed order: the station brief (≤120 lines:
role, output schema, Forbidden, done-criteria), the rationed manifest, and a run-state
summary.

## Injection and manifest {#injection-manifest}

The manifest is the driver-injected allow-list — what the window was rationed. Each
window event records its manifest, making the allow-list auditable. The aggregate
over-read signal is `budget_exceeded` (total input beyond budget); per-file over-read
attribution requires adapter file-access events the codex CLI does not surface and is
honestly deferred, not silently dropped.

## Digest hand-off {#digest-handoff}

Each station ends with a ≤150-line JSON digest (decisions, metrics, open items, risk
flags). Downstream receives the digest, not full transcripts. The land-report renders
the per-station digest trail for human audit (the digests have a reader).

## Lean projection {#lean-projection}

P3 and a fresh P4 session are injected a deterministic **projection** of system-spec ⋈
impact-map (each RQ joined to its impact entry: statement, acceptance, story quote,
files+actions, contracts, tests) — not the raw full JSON. It drops wrapper noise and
per-file rationale; measured ~80% fewer lines. It is a pointer, not a wall: the full
artifacts remain readable on disk.

## Blind window {#blind-window}

P5's input deliberately excludes all builder narrative (scorer/scored separation). Its
injection is deterministically budgeted to ≤400 lines: a dossier of story quotes and
plan/implemented summaries replaces full artifacts, deltas next, the diff absorbs the
remainder with truncation pointers.

## KV-cache discipline {#kv-cache}

Injection order is fixed (brief → manifest → state), append-only, deterministically
serialized — preserving the prompt cache. tasks.md recitation stays at the builder
window's tail; failed-checkpoint summaries are retained, not cleared.

## Artifact economy {#artifact-economy}

Machine state is JSON single-source with schema validation; the OpenSpec layer stays
MD (no parallel bridge artifacts); human-readable MD is rendered on demand at exactly
three points. MD/JSON twin pairs are zero in the live tree. Agent-authored artifacts
per change ≈ 12 (down from ~24).

## JSON single source {#json-single-source}

All machine state validates against schemas in `schemas/`. Embedded YAML-in-MD with
regex parsing does not exist by construction (compliance 99.7–99.9% vs 8–15% parse
failure unconstrained).

## rq-ledger {#rq-ledger}

A single `rq-ledger.json` carries each RQ's lifecycle `{rq_id, user_story_quote,
openspec_refs, plan{delta, task_ids, test_refs}, implemented{checkpoint_run_ids,
files}, verified{verdict, run_ids, confidence}, grill{alignment, evidence},
deferral|null}`. It replaces four legacy tables; the gate checks single-file internal
consistency plus run_id spot-checks.

## Render on demand {#render-on-demand}

Human MD exists only at: the pause-report, the L approval brief, and the land-report —
all script-rendered, never LLM-written, generated from the authoritative JSON.
