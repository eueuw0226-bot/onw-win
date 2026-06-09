# Trust Architecture {#trust}

The trust model is tamper-evident, not tamper-proof (`honest-boundary`). It rests on
a single-writer hash chain, a process/worktree boundary the agent cannot cross, and
integrity pins re-verified continuously.

## Recorder {#recorder}

Built into the driver (not a script the agent calls): it spawns a command, persists
the full output to `evidence/<id>/runs/<run_id>.log`, and appends a ledger `run`
event `{run_id, station, label, argv, cwd, exit_code, duration_ms, output_sha256,
ts}`. The rule is inverted: **any PASS claim without a run_id is a FAIL.** Tests the
agent ran itself are development loop, never evidence.

## Single-chain ledger {#ledger}

- Closed event-type enum: `pin / station_start / artifact_accept / run / window /
  claim / verdict / risk / track / pause / decision / land`. Each event is
  `{seq, prev_hash, payload_sha256}`; the chain is `sha256(prev_hash ‖
  canonical_json)`. Editing any past event invalidates every later link.
- The driver is the **only** writer; human decisions enter only via `onw decide`
  (TTY). The HMAC key lives **outside the repository** (key store, env-overridable) —
  stronger than the blueprint's bare hash-chain requirement.
- References are exact-match IDs against the schema enum; substring matching and
  prose regex do not exist by construction.

## Worktree isolation {#worktree}

- P4 builds in a `change/<id>` worktree; **gate and recorder code always load and run
  from the MAIN tree** — worktree contents are only inspected data, so editing a gate
  script inside the worktree has no effect.
- The driver computes the diff itself (`git diff`); there is no self-reported dirty
  list.
- A diff touching `one-n-workflow/**`, evidence, or the ledger → T4; a protected path
  → T2. Landing merges; abandoning drops the whole worktree (atomic rollback, zero
  main-tree pollution). The driver commits once per task, so git history is a second
  audit surface.

## Integrity pinning {#pin}

P0 records a tree-hash of `one-n-workflow/` (gates, policy.json, schemas, briefs;
excluding evidence/, .claude/, legacy/) as the ledger's opening event. It is
re-verified **before every spawn and every gate execution** (per-spawn discipline,
stronger than the blueprint's per-gate requirement); a mismatch is `ONW_PIN_DRIFT` →
T4. This is the precondition for running P4 under an adapter without an OS sandbox.

## Honest boundary {#honest-boundary}

A single-machine filesystem cannot be tamper-PROOF. The above is tamper-EVIDENT plus
a process/worktree boundary. The upgrade path for cryptographic-grade guarantees is
Sigstore / in-toto triple-attestation, explicitly out of ONW2 scope. Protocol
versioning on the opening pin lets the audit battery skip checks an older evidence
era cannot satisfy — explicitly (◌), never silently.
