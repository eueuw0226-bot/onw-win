# Pause Model and CLI {#pause-model}

Pauses are resumable checkpoints, not suspended processes: state is on disk and any
pause is re-entered via `onw resume` / `onw decide`. Pauses are station-agnostic and
driven by runtime policy.

## Five triggers {#triggers}

| # | Trigger | When |
| --- | --- | --- |
| T1 | hard gate / checkpoint failure with self-fix quota exhausted | consecutive 3, total 10 (calibratable) |
| T2 | L-track standing approval; or mid-run escalation into L; or a protected path in the diff | immediate |
| T3 | blocking open question (intent cannot be safely read) | immediate |
| T4 | chain verify fail, tree-hash mismatch, worktree touched `one-n-workflow/**` or evidence | immediate + tamper-suspect |
| T5 | semantic review confidence < threshold, or an incoherent prove verdict | default 0.8; never ship on low confidence |

Every pause and the decision that resolves it carry a structured `pause_kind` /
`kind`; the audit battery matches them exactly (a step-boundary approval cannot
satisfy the standing L gate).

## onw CLI {#cli}

| Command | Does |
| --- | --- |
| `onw start <id> --story <file> [--mode step]` | begin a run |
| `onw status [<id>]` | render run-state (≤100-line recovery index) |
| `onw decide <id>` | the **TTY interactive decision channel** — the only entry for human decisions into the ledger, physically separate from the agent tool surface |
| `onw resume <id>` | resume from the run-state checkpoint (crash, kill, or pause — same entry) |
| `onw render <id> <artifact>` | render JSON to human-readable MD on demand |
| `onw verify-chain <id>` | offline chain verification (audit) |
| `onw audit <id>` | run the full gate battery offline over recorded evidence |

## Pause report {#pause-report}

A pause produces `pause-report.md` (≤150 lines, script-rendered, never LLM-written):
station, trigger, evidence pointers (run_id / event seq), options, resume command.
It is one of exactly three human-readable MD render points (with the L approval brief
and land-report).

## Step mode {#step-mode}

`--mode step` pauses at every station boundary for human confirmation — the rollback
posture, equivalent to the legacy manual flow as an automated shell. It is always
available when any stage misbehaves.
