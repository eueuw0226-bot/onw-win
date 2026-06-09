---
description: Archive an OpenSpec change after 1-N workflow verification gates
argument-hint: <change-id>
---

# /opsx:archive

Archive or finalize an implemented OpenSpec change only after one-n-workflow
verification gates pass.

## Input

Usage: `/opsx:archive <change-id>`

If `<change-id>` is omitted, infer it only when unambiguous. Otherwise ask the
user to select an active change.

## Mandatory Preflight

Before archive:

1. Read root `AGENTS.md`.
2. Confirm local OpenSpec CLI compatibility and record the output:
   - `openspec --version`
   - `openspec archive --help`
   - Confirm `openspec archive` supports `--yes`; do not use
     `--no-interactive` for archive because this local CLI does not support it.
3. Confirm Phase 6 verification evidence exists and is approved or ready for
   finalization.
4. Run and require PASS unless an explicit approved deferral exists:
   - `openspec validate <change-id> --type change --strict --no-interactive`
   - `node one-n-workflow/scripts/check-phase5-requirement-completion.mjs --change-id <change-id> --target-root <target-root>`
   - `node one-n-workflow/scripts/check-phase6-requirement-verification.mjs --change-id <change-id> --target-root <target-root>`
   - `node one-n-workflow/scripts/check-code-vs-user-spec-grill.mjs --change-id <change-id> --target-root <target-root>`
   - `node one-n-workflow/scripts/check-phase6-final-reviewer.mjs --change-id <change-id> --target-root <target-root>`
   - `node one-n-workflow/scripts/check-finalization-readiness.mjs --change-id <change-id> --target-root <target-root>`
5. Confirm Phase 6 evidence has no unresolved hard-contract copy mismatch. If
   exact-match UI copy verification was unavailable or manual-only, require an
   explicit approved deferral before archive.

If any required gate fails, stop and report the blocker.

## Archive Flow

1. Announce the selected change id.
2. Run `openspec status --change "<change-id>" --json`.
3. Check `openspec/changes/<change-id>/tasks.md` for incomplete tasks.
4. Check whether delta specs need to be synced to `openspec/specs/`.
5. If syncing specs or moving archive directories would discard information or
   conflicts with one-n-workflow evidence, stop and ask the user.
6. When approved and ready, run the OpenSpec archive operation:
   - `openspec archive <change-id> --yes`
7. Preserve Phase evidence under `one-n-workflow/evidence/<change-id>/`.
8. Record finalization evidence and run:
   - `node one-n-workflow/scripts/check-phase7-closeout.mjs --change-id <change-id> --target-root <target-root>`

## Guardrails

- Do not archive incomplete work without explicit user approval and recorded
  deferrals.
- Do not hide failed tests or missing E2E evidence.
- Do not remove workflow evidence.
- Do not rewrite unrelated OpenSpec history.
- Preserve user changes in the worktree.

## Completion

Report:

- archive path or reason archive was skipped;
- spec sync status;
- final validation commands and results;
- remaining risks or deferrals;
- final closeout status.
