---
description: Verify an OpenSpec implementation with 1-N workflow evidence gates
argument-hint: <change-id>
---

# /opsx:verify

Verify that an implementation matches an approved OpenSpec change and the
one-n-workflow requirement trace.

## Input

Usage: `/opsx:verify <change-id>`

If `<change-id>` is omitted, infer it only when unambiguous. Otherwise ask the
user to select an active change.

## Mandatory Preflight

Before verification:

1. Read root `AGENTS.md`.
2. Confirm local OpenSpec CLI compatibility and record the output:
   - `openspec --version`
   - `openspec validate --help`
   - Confirm `openspec validate` supports `--no-interactive` before using that
     flag.
3. Confirm Phase 5 evidence exists:
   - `one-n-workflow/evidence/<change-id>/phase5-requirement-completion-table.md`
   - `one-n-workflow/evidence/<change-id>/phase5-requirement-completion-table.json`
4. Run and require PASS:
   - `openspec validate <change-id> --type change --strict --no-interactive`
   - `node one-n-workflow/scripts/check-rq-traceability.mjs --change-id <change-id> --target-root <target-root>`
   - `node one-n-workflow/scripts/check-phase5-requirement-completion.mjs --change-id <change-id> --target-root <target-root>`

If Phase 5 is incomplete, stop and report the missing requirement rows.

## Verify Flow

1. Announce the selected change id.
2. Read:
   - `one-n-workflow/changes/<change-id>/system-spec.md`
   - `one-n-workflow/changes/<change-id>/impact-map.md`
   - `openspec/changes/<change-id>/proposal.md`
   - `openspec/changes/<change-id>/design.md`
   - `openspec/changes/<change-id>/tasks.md`
   - `openspec/changes/<change-id>/specs/**/spec.md`
   - Phase 4 RQ traceability matrix
   - Phase 5 completion table
3. Verify each RQ row for:
   - implemented behavior;
   - matching OpenSpec requirement;
   - authorization and error states where applicable;
   - UI copy and neutral presentation constraints;
   - test evidence;
   - no approved-scope drift.
4. For hard-contract UI copy terms, verify exact matches against
   `copy_contract.hard_contract_terms` in
   `one-n-workflow/changes/<change-id>/system-spec.md`. Use concrete evidence
   from locale/source files and rendered UI or generated output where
   applicable. Do not mark the related RQ accepted from neutral-language scans,
   forbidden-word scans, or `check-code-vs-user-spec-grill` alone unless those
   checks explicitly include exact-match evidence.
5. If no mechanical exact-match copy gate exists, record that as a Phase 6
   verification gap and either provide manual exact-match evidence or leave the
   affected copy-related RQ unaccepted until the gap is approved.
6. Run the tests and scans required by Phase 4 design and Phase 5 evidence.
7. Record E2E disposition. If E2E is required but cannot run, record the exact
   blocker and do not mark the RQ fully verified unless a deferral is approved.
8. Determine Phase 6 risk level and create Phase 6 evidence:
   - `one-n-workflow/evidence/<change-id>/phase6-requirement-verification-table.md`
   - `one-n-workflow/evidence/<change-id>/phase6-requirement-verification-table.json`
   - `one-n-workflow/evidence/<change-id>/phase6-code-vs-user-spec-grill.md`
   - `one-n-workflow/evidence/<change-id>/phase6-code-vs-user-spec-grill.json`
   - `one-n-workflow/evidence/<change-id>/phase6-review-brief.md`
   - `one-n-workflow/evidence/<change-id>/phase6-quality-gates-report.md`
   The review brief is a compact handoff for `final-reviewer`. It must include
   the change id, risk level, actual modified files, RQ verification summary,
   code-vs-user-spec grill summary, failed or blocked rows, drift, deferrals,
   E2E disposition, and the small set of file refs the reviewer must inspect.
9. Run prereview mechanical gates:
   - `node one-n-workflow/scripts/check-phase6-requirement-verification.mjs --change-id <change-id> --target-root <target-root>`
   - `node one-n-workflow/scripts/check-code-vs-user-spec-grill.mjs --change-id <change-id> --target-root <target-root>`
   If either prereview gate is `BLOCKED`, stop and do not spend
   `final-reviewer` context until the blocking evidence or implementation gap
   is repaired.
10. Resolve the final-reviewer gate:
   - For `low` risk, record `final_reviewer_required: "no"`,
     `final_reviewer_status: "NOT_REQUIRED"`, and a concrete
     `final_reviewer_not_required_rationale` in the quality gates report.
   - For `medium` or `high` risk, run `final-reviewer` only after the prereview
     gates pass. Pass it the review brief first, then the compact Phase 6 JSON
     artifacts and only the raw file refs flagged by the brief.
   - Write
     `one-n-workflow/evidence/<change-id>/phase6-final-reviewer-report.md`
     when the reviewer is required.
   - If the required reviewer is skipped, record a Phase 6
     `exception_approval` event with `applies_to: "final-reviewer"` in
     `approval-events.jsonl`.
11. Run the final Phase 6 reviewer gate:
   - `node one-n-workflow/scripts/check-phase6-final-reviewer.mjs --change-id <change-id> --target-root <target-root>`

## Guardrails

- Verification is not a place to expand scope.
- If implementation diverges from source requirements or OpenSpec, report the
  gap and fix only when the fix is within approved scope.
- If a fix requires an OpenSpec amendment, stop and request approval.
- Keep evidence concrete: file paths, tests, commands, and results.

## Completion

Report:

- Phase 6 verification status;
- tests and commands run;
- unresolved gaps or approved deferrals;
- whether the change is ready for archive/finalization.
