---
description: Apply an approved OpenSpec change with 1-N workflow gates
argument-hint: <change-id>
---

# /opsx:apply

Implement tasks from an approved OpenSpec change while honoring the local
one-n-workflow gates.

## Input

Usage: `/opsx:apply <change-id>`

If `<change-id>` is omitted, infer it only when exactly one active OpenSpec
change is relevant in the current conversation. If ambiguous, ask the user.

## Mandatory Preflight

Before editing target source files:

1. Read root `AGENTS.md` and follow the one-n-workflow instructions.
2. Confirm local OpenSpec CLI compatibility and record the output:
   - `openspec --version`
   - `openspec validate --help`
   - Confirm `openspec validate` supports `--no-interactive` before using that
     flag.
3. Confirm these files exist:
   - `openspec/changes/<change-id>/proposal.md`
   - `openspec/changes/<change-id>/design.md`
   - `openspec/changes/<change-id>/tasks.md`
   - `openspec/changes/<change-id>/specs/**/spec.md`
   - `one-n-workflow/changes/<change-id>/system-spec.md`
   - `one-n-workflow/evidence/<change-id>/phase4-rq-traceability-matrix.json`
   - `one-n-workflow/evidence/<change-id>/phase4-openspec-validation-report.md`
4. Run and require PASS before implementation:
   - `openspec validate <change-id> --type change --strict --no-interactive`
   - `node one-n-workflow/scripts/check-rq-traceability.mjs --change-id <change-id> --target-root <target-root>`
   - `node one-n-workflow/scripts/check-openspec-change.mjs --change-id <change-id> --target-root <target-root>`
   - `node one-n-workflow/scripts/check-opsx-readiness.mjs --change-id <change-id> --target-root <target-root>`
5. Verify Phase 4 approval is present in
   `one-n-workflow/evidence/<change-id>/approval-events.jsonl`.

If any check fails, stop and report the blocker. Do not implement around a
failed gate.

## Apply Flow

1. Announce the selected change id.
2. Run `openspec status --change "<change-id>" --json`.
3. Run `openspec instructions apply --change "<change-id>" --json`.
4. Read all context files returned by the OpenSpec instructions output.
5. Read the Phase 4 RQ matrix and keep one completion obligation for every row.
6. Before implementation, decide whether bounded Phase 5 overlay delegation is
   justified. Delegation is optional and may be enabled only when at least one
   of these sources supports it:
   - Phase 3 impact map initial classification or approved `impact-map.json`;
   - Phase 4 `openspec/changes/<change-id>/design.md`;
   - Phase 4 `openspec/changes/<change-id>/tasks.md`;
   - explicit user request.
7. If using `backend-implementer`, `frontend-implementer`, or
   `e2e-test-updater`, keep `/opsx:apply` as the Phase 5 owner. The main agent
   must first complete Mandatory Preflight, confirm Phase 4 approval, pass
   strict OpenSpec validation, pass the RQ matrix gate, and pass OPSX readiness.
8. Each overlay assignment must include:
   - assignment id;
   - agent name;
   - `change-id`;
   - assigned RQ subset from the Phase 4 RQ matrix;
   - assigned `openspec/changes/<change-id>/tasks.md` task ids;
   - explicit allowed paths;
   - source-of-truth paths to `design.md`, `tasks.md`, and Phase 4 RQ matrix
     `.md/.json`;
   - validation commands for the slice;
   - expected `phase5_overlay_handoff` format for task status,
     requirement completion row drafts, validation results, modified files,
     risks, assumptions, and blockers.
9. Overlay subagents may return draft evidence only. The main agent must review
   that draft evidence before merging it into the Phase 5 implementation
   report, task completion report, and requirement completion table.
   Require every overlay response to include a structured
   `phase5_overlay_handoff` packet with:
   - `assignment_id`;
   - `agent_name`;
   - `change_id`;
   - `assigned_rq_ids`;
   - `assigned_task_ids`;
   - `allowed_paths_used`;
   - `files_modified`;
   - `task_status_drafts`;
   - `requirement_completion_row_drafts`;
   - `validation_results`;
   - `blockers`;
   - `risks`;
   - `assumptions`;
   - `scope_or_contract_change_required`;
   - `final_evidence_update_attempted: false`.
   Do not copy a draft row into
   `phase5-requirement-completion-table.json` until the main agent verifies the
   row against the Phase 4 matrix, actual file evidence, and validation output.
10. Overlay subagents must not:
    - decide Phase 5 `PASS` or `BLOCKED`;
    - change approved OpenSpec contracts or baseline specs;
    - update final Phase 5 evidence files;
    - invoke `/opsx:*`, `openspec archive`, installer scripts, or sync scripts;
    - expand beyond the assigned RQ subset, task ids, and allowed paths.
11. Implement tasks in `openspec/changes/<change-id>/tasks.md` in dependency
   order. Keep changes minimal and scoped to the approved OpenSpec package.
12. Mark each task complete only after implementation and validation evidence
   exists.
13. Create or update Phase 5 evidence:
   - `one-n-workflow/evidence/<change-id>/phase5-implementation-report.md`
   - `one-n-workflow/evidence/<change-id>/phase5-task-completion-report.md`
   - `one-n-workflow/evidence/<change-id>/phase5-requirement-completion-table.md`
   - `one-n-workflow/evidence/<change-id>/phase5-requirement-completion-table.json`
14. Each Phase 5 completion row must map the Phase 4 RQ row to concrete files,
   implementation evidence, test evidence, and status.
15. If `one-n-workflow/changes/<change-id>/system-spec.md` defines
    `copy_contract` or hard-contract UI terms, implement exact text matches or
    stop for an approved spec amendment. Add exact-match evidence for locale
    keys, rendered UI, or generated output as applicable. A neutral-language or
    forbidden-word scan is not enough to close hard-contract copy requirements.
16. Run:
    - `node one-n-workflow/scripts/check-phase5-requirement-completion.mjs --change-id <change-id> --target-root <target-root>`

## Guardrails

- Do not expand beyond the approved Phase 4 scope.
- Do not promote optional source items unless a later approval event exists.
- Do not change BRD workflow behavior unless the approved OpenSpec package is
  amended first.
- Do not use ranking, scoring, KPI, performance, poor-performance, or
  low-contribution language for participant status.
- Preserve user changes in the worktree. Never revert unrelated edits.
- If implementation reveals a design/spec mismatch, stop and request a Phase 4
  amendment instead of silently drifting.

## Completion

When implementation is complete, report:

- tasks completed;
- files modified;
- validation commands and results;
- Phase 5 completion table paths;
- whether Phase 5 gate passed.

Stop for the next one-n-workflow checkpoint unless the user has explicitly
approved continuing to verification.
