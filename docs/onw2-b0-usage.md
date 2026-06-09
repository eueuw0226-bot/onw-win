# ONW2 — usage notes (B0 skeleton + B1 trust + B2 tracks & rationing)

Status: B0+B1+B2 per `onw2-blueprint.zh-TW.md` §14. Adapters: `codex exec`
(default, decision point 4) and `claude -p` (B1; select via
policy.json `windows.adapter`). Tracks are **real** S/M/L (B2;
`tracks.forced: null`). Ledger protocol: **3** (B0=protocol 1, B1=protocol 2;
gates skip era-impossible checks explicitly, never silently).

**下一步 / 接手點**：B0–B3 離線部分全完成；唯一掛起 = 一條真實 repo pilot。可攜的待辦＋
端到端 pilot 步驟在 **`docs/onw2-pilot-runbook.zh-TW.md`**（不依賴本機記憶，clone 到就能接）。

## Run a change

```bash
# from the TARGET PROJECT root (the repo that contains one-n-workflow/)
node one-n-workflow/bin/onw.mjs start <change-id> --story <story.md>
node one-n-workflow/bin/onw.mjs status
node one-n-workflow/bin/onw.mjs resume <change-id>        # after pause/crash — same entry
node one-n-workflow/bin/onw.mjs decide <change-id>        # TTY-only decision channel
node one-n-workflow/bin/onw.mjs verify-chain <change-id>  # offline chain+pin check
node one-n-workflow/bin/onw.mjs audit <change-id>         # offline FULL gate battery (B1)
node one-n-workflow/bin/onw.mjs render <change-id> rq-ledger
node one-n-workflow/bin/onw.mjs start <id> --story <f> --mode step   # stop at every boundary
```

Preconditions enforced at start: clean git tree; `one-n-workflow/policy.json`
present; story file exists. P0 bootstraps `openspec/` (`openspec init --tools
none --force`) when missing and freezes the baseline (red baseline ⇒ T1 pause).

## What runs where

| Station | Window | Sandbox | Writes |
| --- | --- | --- | --- |
| P0 ground | none (driver) | — | evidence, openspec init |
| P1 frame | codex | read-only | driver writes system-spec.json from final msg (merged S: also impact-map.json) |
| P2 map | codex (none if merged) | read-only | driver writes impact-map.json + risk.json; conditional explorer sub-windows (M/L) |
| P3 plan | codex | workspace-write (main) | `openspec/**` only — driver diffs & reverts strays |
| P4 build | codex ×N (one session, resumed per task) | workspace-write (worktree) | src/tests/specs in `.onw/worktrees/<id>` |
| P5 prove | codex (blind) | read-only (worktree) | driver writes prove-report.json |
| P6 land | none (driver) | — | merge, archive, metrics, land-report |

P1/P2/P5 agents have a **zero write surface** — artifacts come back as
schema-forced final messages (`--output-schema`) and the driver writes them.

## Trust quick-reference

- Every PASS verdict cites a recorder `run_id` (`appendVerdict` throws without
  one). Builder-run tests are dev-loop only, never evidence.
- `ledger.jsonl`: closed event enum, hash chain, per-event HMAC keyed from
  `~/.onw/keys/<repo-fp>/<change-id>.key` (outside the repo). `verify-chain`
  without the key degrades to chain-only and says so.
- Worktree diff guard: protected globs (`one-n-workflow/**`, `openspec/**`,
  `AGENTS.md`, `.onw/**`) ⇒ **T4 tamper pause**; outside the allowlist
  (src/tests/specs/design) ⇒ auto-revert + red feedback to the builder.
- Framework tree-hash (minus evidence/) pinned at P0, re-verified at every
  station boundary — mid-run framework edits stop the run.
- Recorder children get a scrubbed env (`NODE_TEST*` removed): a leaked
  NODE_TEST_CONTEXT makes a failing `node --test` exit 0 (measured).

## Pauses (T1–T5)

`pause-report.md` is script-rendered under `evidence/<id>/reports/`. `decide`
requires a real TTY (agent shells can't drive it), records a `decision` event,
then `resume` continues. T1 retry resets checkpoint quotas; T5 accept demands a
reason and finalizes from the accepted prove-report without a new window.

## Evidence layout

```
one-n-workflow/evidence/<change-id>/
  run-state.json     # ≤100-line recovery index (onw resume reads this)
  ledger.jsonl       # the chain
  preflight.json     # P0 probes
  artifacts/         # system-spec / impact-map / risk / rq-ledger / prove-report
  runs/<run_id>.log  # full output of every recorder run
  windows/*.log      # adapter transcripts (events + last message)
  digests/p*.json    # ≤150-line station handoffs
  reports/           # pause-report.md / land-report.md
  metrics.json       # per-station windows/tokens/runs — auto, every change
```

## Remaining limitations (deliberate)

- ~~Track forced M~~ → real S/M/L in B2. ~~Window budgets measured not
  enforced~~ → enforced in B2 (breaches recorded; P4 session retired). ~~Explorer
  cards unused~~ → enabled in B2 on M/L.
- T3 deferral approval and station-fail retries re-run the whole station
  window (no partial replay) — unchanged by design.
- `openspec/specs/**` stays protected from the builder; spec-delta merging is
  exclusively `openspec archive`'s job at P6.
- Deferred to **B3**: per-window manifest over-read telemetry (needs adapter
  file-read reporting); spec-index ownership validation on a real repo.

## B0 acceptance run (2026-06-07, measured)

CR-001 `add-task-priority` landed end-to-end on taskbox, **zero human touches**
(pauses: none, decisions: 0). 97 ledger events, chain+HMAC+pin verified.
27/27 tests on main (baseline 17 + 10 new), archive done, 11 files +228 −56.

- Windows 23 (p1:1, p2:1, p3:1, p4:19, p5:1). Verdicts 32, all citing run_ids.
  8 RQs verified pass (conf 0.86–0.96), every RQ with FAIL→PASS pairs, grill
  aligned. Reds 10 = 8 planned [test] FAIL legs + 2 real T9 impl failures
  (feedback loop recovered without pausing).
- **Token economics (B2's #1 input)**: input 50.0M / cached 47.7M / output
  371K → uncached real input ≈ 2.35M. P4's session-resume re-reads a growing
  context every task (49.3M of the input, 95% cached); P3 was the biggest
  single window (468K in, multi-turn self-validation). Per-window budgets and
  digest-fed fresh windows are the obvious levers.
- Live-caught and fixed during bring-up: `codex exec resume` rejects
  `--color/-C/-s` (narrower flag set; argv now mode-split + regression-tested);
  `--output-schema` on long build sessions conflicts with tool commentary
  (P4 windows now validate in-code instead); framework pin drift via
  `.claude/settings.local.json` (pin now excludes session-local files) — the
  pin caught a real mid-run edit exactly as designed.

### B1 backlog from the run — ALL RESOLVED in B1

- ~~Window-level failures leave no ledger event~~ → `window` event type
  (closed enum grew by one): every spawn, success or failure, with adapter,
  schema_ok, blocked, usage. Chain gate requires them on landed protocol-2 runs.
- ~~P6 merge commit and post-archive commit share a message~~ → merge is now
  `onw(p6): merge change/<id> — proven <sha12>`; the station commit stays
  `onw(p6): land <id>`.
- ~~Builder "blocked" burns quota like reds~~ → distinct path: one nudge with
  zero quota burn, second consecutive blocked ⇒ **T3** carrying blocked_reason
  as the question; the human's answer flows back into the build session.

## B1 信任完備 (2026-06-07)

**driver/gates/** — the old 11 check-* scripts' intents, reborn as a gate
battery (gap analysis: `docs/b1-gates-gap-analysis.zh-TW.md`; the scripts
themselves are now retired): chain, artifacts (schema + **hash-vs-accept** +
placeholders + quote anchoring), run-citations (fake-run_id defense:
resolution, polarity, **log re-hash**, FAIL→PASS pair honesty), rq-ledger
(forged-ID defense + lifecycle), plan-package, decisions (pause/decision
closure, TTY-only), risk, report-coherence, land (archive closure +
**prove-what-you-land**: P5's judged diff sha must equal P6's merged diff sha).

One battery, two callers: **P6 runs it before the irreversible merge** (fail ⇒
T4), and `onw audit <id>` replays it offline — the driver's last gate and the
human's post-hoc audit are the same code. B0's preserved CR-001 evidence
passes 9/9 gates (replay acceptance: battery agrees with the B0 human
spot-check; protocol-1 skips are marked, never silent).

**Protocol 2** — every driver rewrite of a trust artifact re-records
`artifact_accept` (disk-hash == latest-accept holds at ALL times, so a mid-run
audit never false-alarms); P5 records a `proven_diff` claim; P0 pins carry the
protocol number.

**Risk scorer (B1-4)** — weights/thresholds externalized to `policy.json`
`risk.{weights,thresholds}`; every fired weight becomes a human-readable
reason in risk.json. B0 reference: CR-001 = 5 (mid-M). Track stays forced M
until B2.

**claude -p adapter (B1-7)** — `driver/adapters/claude.mjs`, selected via
policy `windows.adapter: "claude"`. Live-probed (CLI 2.1.168): stream-json
event shapes, resume keeps the full flag set (no codex-style narrowing),
`--json-schema` is inline → `result.structured_output`, prompt via stdin,
`--setting-sources ""` keeps windows hermetic. Sandbox mapping: read-only ⇒
`--tools Read,Glob,Grep` (no shell — claude has no OS sandbox);
workspace-write ⇒ tools + bypassPermissions, isolation owed to the worktree +
diff guard (same trust posture as codex).

**R9 spike (B1-8)** — concluded NOT adopted; see
`docs/r9-spike-openspec-custom-artifacts.zh-TW.md` (capability exists but is
experimental, file-existence-only, and would split readiness authority).

## B2 三軌與配給 (2026-06-08)

Tracks are now **real** (`policy.json` `tracks.forced: null`); the deterministic
risk score (§4) picks S/M/L and tracks only ever upgrade, judged at **three**
points — P2 initial, **P3 package size** (task/delta counts), P4 actual diff.
Ledger protocol is **3** (per-spawn pin re-verification; FAIL→PASS mandatory on
M/L; structured `pause_kind`). B0/B1 evidence audits clean with the new checks
explicitly era-skipped (◌).

- **Window-plan prejudge (S economy)** — P0 reads one machine fact (story line
  count ≤ `tracks.prejudge.s_max_story_lines`, default 30) and records a
  `window_plan` claim. `merged` ⇒ P1 runs **one** window carrying both the
  frame and map briefs and returns `{system_spec, impact_map}` (driver
  composes a wrapper schema under `evidence/`, validates each part against its
  pinned component schema); P2 opens **no** window — it still locks the track
  deterministically. S thus lands in **4 windows** (merged P1P2, P3, one P4
  build session, P5). The 5-brief roster is untouched; composition is runtime.
- **S slim profile** — P3 ships `proposal.md` + `tasks.md` + deltas, **no
  design.md**; the plan-package gate is track-aware (judges by the track in
  force *at P3*). P5 may run a targeted suite (`project.test_targeted`) with
  grill-lite; **P6 always reruns the full suite on main** — the final
  PASS→PASS net is never slimmed.
- **Protected-path immediate stop (T2)** — the moment a `risk_protected_paths`
  file appears in the worktree, the run pauses (`pause_kind: protected-path`)
  *before* any checkpoint; `onw decide` approve remembers the paths and
  upgrades the track to L on the spot. On L, paths the approved plan already
  predicted don't re-pause.
- **Explorers (M/L)** — after the map is accepted, P2 conditionally spawns the
  read-only backend/frontend/testenv cards (`policy.explorers.enable_when`,
  OR semantics; a role spawns only where it has territory). Returns are clipped
  to the K6 size contract, stored as the hash-pinned `explorer-reports`
  artifact; blocking explorer gaps feed the risk score and the trust-gap stop.
  Never on the merged (S) topology.
- **L-track approval brief** — the one standing human gate (P3, or a mid-run
  upgrade into L) renders `reports/approval-brief.md` (≤200 lines by
  construction: RQs + verbatim quotes, risk score + reasons, protected-path
  hits, impact surface, package summary). `onw decide` prints it inline.
- **Rationing** — P5 blind-window injection is budgeted to ≤400 lines
  (`prover.max_inject_lines`): a compact RQ dossier replaces the raw
  system-spec/rq-ledger, the driver trims deterministically (diff first, then
  deltas) and records a `prove_inject` claim. Every window event now carries
  `prompt_lines` + a `budget_*` verdict (`windows.budgets`); a P4 build session
  past `p4_session_input_tokens` is retired and the next window starts fresh
  (the tasks-recitation IS the handoff). `run-state` schema 2 dropped
  `windows[]` (the 272-line bloat) — metrics/status derive from ledger window
  events; run-state is back under 100 lines.

Acceptance: the dry-run suite proves every mechanic deterministically (S merged
4-window topology, three-point track, protected-path T2 + approval memory,
explorers + trust-gap, P5 ≤400, budget breaches, session reset, L-gate brief).

### B2 live pilot (codex, 2026-06-08)

A real `codex` pilot on taskbox (`add-task-count`, a deliberately tiny
`GET /tasks/count` story, 21 lines) validated the B2 + B1 + B0 surface live —
and surfaced two findings. The merged prejudge fired (`window_plan: merged`),
the P1 merged window returned a valid `{system_spec, impact_map}`, P2 locked
the track with **no window**, and the **P3 package re-judge escalated the track
M→L** (`M@p2-initial → L@p3-package`) because the model **over-estimated** the
change (9 files / 6 contracts / 12 tasks → score 7). The **L-gate rendered a
41-line approval brief** with verbatim story quotes + risk reasons; a human
`onw decide → approve` (TTY) and resume **short-circuited past the gate**. P4
built 11/12 tasks with **FAIL→PASS pairs** (3 expected_fail test legs → green)
and **one real red that self-recovered** without pausing. It then **blocked→T3**
on T12 — a spurious `[chore] run npm test` the model added (verification is the
*driver's* job; the builder's sandbox can't even bind a port). 17 windows,
20.4M tokens (18.3M cached), `onw audit` 7/7 on the partial evidence. Aborted
there (the spurious task was not worth landing).

Two findings for **B3 calibration** (not B2 regressions):
- **Model over-decomposition.** codex inflated a ~15-line endpoint into a
  12-task / score-7 package, *including a verification chore that duplicates
  the driver*. The plan brief should forbid verification-only tasks (the
  recorder owns verification) and the risk weights/thresholds want calibration
  against real diffs (the scorer was correct on the inputs it was given).
- **No no-op-chore path in P4.** The build loop's "no file change ⇒ red" rule
  has no branch for a legitimately empty task; combined with the model's habit
  of adding verification chores, that is a latent trap. Cleanest fix is the
  brief forbidding such tasks; alternatively P4 could accept a no-op `[chore]`.

The clean zero-touch **S** landing (4-window economy through P6) and a live
**P5/P6** pass are deferred to the B3 real-repo trial, where policy calibration
will also tamp down the over-estimation.

## Self-tests

```bash
cd one-n-workflow && node --test "driver-tests/*.test.mjs"
```

~65 tests: core libs (incl. the per-spawn pin refusal), both adapters
(stubbed), worktree, full dry-run (stub adapter, real openspec CLI) asserting
the offline battery + window events + proven-diff pin, blocked→T3 escalation,
SIGKILL→resume via the real CLI, the three B0 adversarial fixtures (forged
decision / history rewrite incl. full re-chain / worktree touching gate paths),
the B1 adversarial set against a synthetic landed-evidence factory (fake
run_id, pass-on-red polarity, log edits, edit-after-accept schema bypass,
duplicate/unknown RQ ids, duplicate task ids, fake deferral seq, proven-diff
drift, missing window events, inverted FAIL→PASS pairs), and the B2 set:
mid-P4 main-tree framework edit dying at the next spawn (T4), M-track plan with
no FAIL→PASS refused at P5, step-boundary T2 not satisfying the L gate,
decision-kind mismatch, track downgrade, FAIL→PASS strip on M (tolerated on S),
explorer report edit-after-accept, and the track/rationing/explorer/L-gate
end-to-end suites — all must stay green.
