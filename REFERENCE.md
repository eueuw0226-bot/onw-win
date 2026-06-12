# ONW2 Reference

> Complete, current-state technical reference for ONW2 (one-n-workflow), written for an agent.
> Factual, current-state only. To *drive* a run, use the operating manual `one-n-workflow/PILOT.md`;
> this document is the "how it works" companion it points to.

---

## What ONW2 is

A deterministic driver that carries one brownfield change from a user story to archive, using up to five short-lived LLM windows. The driver owns all orchestration, retries, risk decisions, and the ledger; the LLM windows only specify, map, plan, write code, and judge. It runs hands-off by default and pauses only on five triggers.

## Core principles

1. **Self-report is untrusted; only reruns count.** Every PASS verdict cites a driver-run `run_id`; no run_id ⇒ FAIL.
2. **Determinism to the driver, judgment to the LLM.** Scheduling, retries, risk scoring, and the ledger are code; the LLM only does specification, impact reasoning, coding, and semantic review.
3. **Risk sets the track; tracks only upgrade.** Each change is scored S/M/L from machine facts; the score sets ceremony and human involvement and never downgrades.

## Roles & trust boundary

- **driver** (`driver/`): the only ledger writer. Runs commands, hashes files, queries git, computes diffs, decides gates and tracks, commits. The source of truth.
- **LLM windows**: ephemeral. They return JSON as their final message and the driver persists it; they cannot touch the ledger, evidence, or gates.
- **Sandbox levels**: read-only (P1, P2, P5) · workspace-write on the main tree limited to `openspec/**` (P3) · workspace-write inside the isolated worktree allowlist (P4).
- The framework integrity pin (a tree-hash of `one-n-workflow/`) is re-verified before **every** spawn — recorder runs and LLM windows alike.

## Topologies

- **merged (S economy)**: story ≤ `tracks.prejudge.s_max_story_lines` (30) lines → P1 does frame + map in one window; P2 runs driver-only.
- **split**: otherwise → P1 and P2 are separate windows.

## The seven stations

| Station | Runner | Reads | Writes / produces | Pause |
| --- | --- | --- | --- | --- |
| **P0 Ground** | driver only | story (line count), framework + specs tree-hash, existence probes | freeze green baseline (runs `project.test`), pin tree-hash, `preflight.json`, optional code-graph index | red baseline → T1; missing story / openspec init fail → T3 |
| **P1 Frame** | LLM read-only | full story, optional brownfield baseline | `system-spec.json` (per RQ: statement, verbatim story quote, `acceptance[]`, `kind`); seeds `rq-ledger.json` | blocking question → T3 |
| **P2 Map** | LLM read-only + driver tail | system-spec, `git ls-files`; (M/L) read-only explorers | `impact-map.json`, `risk.json`, **locks the track** (1st judgement) | trust-block gap → T1 |
| **P3 Plan** | LLM workspace-write (`openspec/**` only) | refined spec⋈impact digest | OpenSpec package (`proposal.md`, `tasks.md`, deltas; `design.md` on M/L), `plan-handoff`, fills rq-ledger plan rows + `spec_only` flag; package re-judge (2nd judgement) | deferral → T3; **L track → T2 (standing approval)** |
| **P4 Build** | LLM workspace-write (worktree) | digest + task recitation | implementation in the worktree; **driver runs the checkpoint test per task** as evidence; FAIL→PASS pairs; actual-diff re-judge (3rd judgement) | red quota (3 consecutive / 10 total) → T1; risk protected path in worktree → T2; blocked ×2 → T3; protected-path edit → T4 |
| **P5 Prove** | driver + blind LLM read-only | budgeted dossier ≤400 lines (story quotes, deltas, driver-computed diff, run index; **no builder narrative**) | `prove-report.json` (per RQ: objective `binary_checks`, verdict, confidence, code-vs-story grill) | verify fail → bounce to P4; confidence < 0.8 / inconsistent → T5 |
| **P6 Land** | driver only (only irreversible station) | full evidence chain | 9-gate self-audit → `merge --no-ff` → final main-tree run → `openspec archive` → roll baseline → seal land event, `metrics.json`, `land-report.md` | gate/merge/final-run failure → T1 / T4 |

## Risk tracks

- The score comes from machine facts (file/line counts, contract & feature surfaces, baseline trust, process facts like build reds and prove bounces). Weights and thresholds are in `policy.risk` — **M ≥ 3, L ≥ 7**.
- Any `risk_protected_paths` hit ⇒ **at least L**.
- Judged at three points: P2 (impact map) → P3 (package size) → P4 (actual diff + self-fix churn). **Upgrade-only.**
- An L track produces exactly one standing human approval (T2) after P3.

## The five triggers (pauses are resumable; state is persisted, re-entered via `resume`/`decide`)

| Trigger | Fires when |
| --- | --- |
| **T1** | A hard gate or checkpoint fails and the self-fix quota is exhausted (3 consecutive / 10 total reds) |
| **T2** | L-track standing approval, a mid-run upgrade into L, or a risk-protected path appears in the worktree |
| **T3** | A blocking question (intent cannot be safely read) or a deferral sign-off |
| **T4** | Tamper signal: ledger chain / tree-hash mismatch, or an edit to `one-n-workflow/**`, evidence, or a protected path |
| **T5** | Semantic confidence below `thresholds.prove_confidence_min` (0.8) or an inconsistent verdict |

## Test tiers & invariants

- **Fast behavioral suite** — `policy.project.test` = `node {ow}/tools/fast-test/run.mjs` ( `{ow}` resolves to the absolute framework root). Runs, in order: backend `prisma generate` → backend `tsc` → frontend `tsc` → backend `jest` → frontend `vitest`. Green only when all pass; a step whose package/config is absent is skipped. Run at the P0 baseline, every P4 checkpoint, the P5 rerun, and the P6 final main-tree run.
- **e2e** — `policy.project.e2e` = Playwright. Run at P5, on the M/L track, after the fast suite is green. **Advisory**: records a run as evidence; does not bounce, consume the red quota, or block land.
- **Double invariant**: PASS→PASS (baseline green, still green after the change) + FAIL→PASS (a `[test]` task's checkpoint goes red, then an `[impl]` task turns it green). FAIL→PASS is required on M/L.
- **spec_only exemption**: an RQ whose planned tasks are all `[spec]`/`[chore]` (no `[test]`/`[impl]`) is non-behavioral; the driver sets `row.spec_only` at P3 from the real `tasks.md` tags, and such an RQ is exempt from the FAIL→PASS requirement. It still must satisfy implemented-stage, verified-stage, and grill checks.

## Trust architecture

- **Ledger**: a hash-chained, HMAC-signed event stream at `evidence/<id>/ledger.jsonl`; the key lives outside the repo. Altering any event invalidates the rest of the chain.
- **Framework pin**: a tree-hash of `one-n-workflow/`, re-verified before every spawn.
- **Worktree isolation**: P4 builds in `.onw/worktrees/<id>` on branch `change/<id>`. Gates and the recorder always execute from the main tree; the diff is computed by the driver via git.
- **prove-what-you-land**: the diff sha judged at P5 must byte-equal the diff merged at P6.

## The nine-gate battery

Runs as the P6 pre-land self-audit and offline via `audit` (same code). Each is a pure function over the evidence pack; a crash counts as fail; checks an era's protocol cannot satisfy are explicitly skipped, never silently passed.

`chain` · `artifacts` · `run-citations` · `rq-ledger` · `plan-package` · `decisions` · `risk` · `report-coherence` · `land`.

## Evidence & artifact layout

- `one-n-workflow/evidence/<id>/`: `ledger.jsonl`, `runs/*.log`, `artifacts/*.json` (`system-spec`, `impact-map`, `risk`, `rq-ledger`, `prove-report`, `code-graph`), `reports/*` (`pause-report.md`, `approval-brief.md`, `land-report.md`), `metrics.json`.
- Worktree: `.onw/worktrees/<id>/` (branch `change/<id>`; removed after land).

## CLI surface

All commands: `node one-n-workflow/bin/onw.mjs <sub>` from the project root.

| Sub | Purpose |
| --- | --- |
| `start <id> --story <file>` | begin a run (hands-off) |
| `status [<id>]` | ≤100-line recovery index |
| `decide <id>` | human decision — interactive TTY only |
| `resume <id>` | continue after a pause/crash |
| `render <id> <artifact>` | print an artifact (`system-spec`/`impact-map`/`risk`/`rq-ledger`/`prove-report`/`metrics`/`preflight`) |
| `audit <id>` | offline rerun of the 9-gate battery |
| `verify-chain <id>` | verify the ledger hash chain |

## Policy knobs (`policy.json`)

| Key | Current value | Meaning |
| --- | --- | --- |
| `project.test` | `node {ow}/tools/fast-test/run.mjs`, 300000 ms | the per-checkpoint fast behavioral suite |
| `project.e2e` | `npx playwright test --retries=1`, 600000 ms, `enable: true` | the P5 advisory e2e tier (M/L) |
| `project.codegraph` | `enable: true` | P0 SCIP real-graph index (advisory; injected as a code-map at P2/merged-P1) |
| `quotas` | reds 3 consecutive / 10 total; station_retry 1; bounce_max 2; blocked_t3 2 | self-fix and pause budgets |
| `thresholds.prove_confidence_min` | 0.8 | below ⇒ T5 |
| `tracks` | `forced: null`; `prejudge.s_max_story_lines: 30` | real S/M/L; merged-topology cutoff |
| `risk.thresholds` | `M: 3, L: 7` | track score cutoffs (weights in `risk.weights`) |
| `windows` | adapter `codex`; per-spawn 500K input; p4 session 16M input | LLM window budgets |
| `protected_globs` | `one-n-workflow/**`, `.onw/**`, `openspec/specs/**`, `openspec/changes/**`, `AGENTS.md`, `policy.json` | edits here ⇒ T4 |
| `worktree_allow_globs` | `src/**`, `tests/**`, `e2e/**`, `specs/**`, `design/**` | what P4 may write |
| `worktree_provision` | junction `node_modules` (root, src/backend, src/frontend, e2e); skip-worktree `*/dist` | toolchain share + hide tracked build-output churn |
| `risk_protected_paths` | auth, authz, migration, payment, secrets, openapi, swagger, proto, graphql, dto, `*.pem`, `*.key` | a hit forces L and pauses on appearance in the worktree |
| `prover.max_inject_lines` | 400 | P5 blind dossier budget |
| `explorers` | M/L, read-only; roles backend/frontend/testenv; ≤8000 chars each | conditional deepening after the map |

## Target-project assumptions (mount)

- `one-n-workflow/` sits at the target repo root (exact name).
- The main tree has run `npm install` (P4 junctions `node_modules` into the worktree).
- The baseline is green on `project.test`.
- `openspec` ≥ 1.4; `codex` (or `claude`) is logged in.
- For e2e: Playwright browser binaries installed, and a database running and seeded.

## First-time setup (per target, once)

The Pilot can perform or guide these; read this section on demand when setting up a target or answering a setup question.

1. **Mount** — copy `one-n-workflow/` (with its bundled `.gitignore`, without its `.git/`) and the change-request file into the target repo root, then `git commit`. `onw start` requires a clean tree; the bundled `.gitignore` keeps `evidence/` and `.onw/` out, so later runs stay clean.
2. **Prereqs** — `npm install` in the main tree (root / `src/backend` / `src/frontend`); `openspec` ≥ 1.4; `codex` (or `claude`) logged in; for e2e, `npx playwright install` and a running, seeded database.
3. **Wire CLAUDE.md (recommended)** — so the Pilot auto-loads `PILOT.md` every session. Add this block at the top of the target's root `CLAUDE.md`; the `@…` line must be a bare line (not inside a code block); create the file if absent, prepend if present:

   ~~~
   # Change workflow: ONW2 (read first on any change request)

   All code changes to this project go through the ONW2 workflow.
   (Content below describing how this project was originally built is historical
   context, not the change process.)

   On a change request, follow `one-n-workflow/PILOT.md` (imported below).

   Rules:
   - Invoke commands as `node one-n-workflow/bin/onw.mjs <sub>` (project root).
   - `onw decide` is run by the user in their own terminal; hand them the command.
   - Do not edit `one-n-workflow/**` or `policy.json` while a run is in progress.

   @one-n-workflow/PILOT.md
   ~~~

   Without this, the per-run kickoff prompt must name the manual explicitly.

### Standard kickoff prompt

The user opens a Claude Code window and gives one prompt (name the manual if `CLAUDE.md` does not yet import it):

> Read `one-n-workflow/PILOT.md`, then drive my change through ONW2 to land. Change-request: `<path>`. change-id: `<id>`. Run the preflight first; when a pause needs a human decision, give me the exact `onw decide` command to run in my own terminal, and continue with `resume` after I confirm.

## Run report

After every run ends — whether it **landed** or **stopped/aborted** — write a one-page run report to `onw-runs/<change-id>.md` (version-controlled, target repo root) in **Traditional Chinese (zh-TW)**. Source every field from evidence (`status`, ledger, `metrics.json`, `rq-ledger`, `prove-report`, `land-report.md` if present, git) — do not fabricate. Always produce one (this is the only record when a run does not land).

**Landed — concise.** The driver's `land-report.md` already holds the full RQ table / diff / decision trail; point to it, do not re-copy:

```md
# ONW 執行報告 — <id>

- 結果：✅ 已落地（merge <sha>）
- 軌道：<S/M/L> ｜ story：<標題或路徑> ｜ 日期：<date>
- 一句話：<這次交付了什麼>

## 關鍵交付
- <每條 RQ／功能一句話>

## 驗證
- RQ <n> 全 pass（信心 <範圍>）｜ FAIL→PASS <n> 對 ｜ 9 道 gate 全綠 ｜ e2e：<綠／未跑／blocked>

## 詳情與證據
- 完整報告：one-n-workflow/evidence/<id>/reports/land-report.md
- 重稽：node one-n-workflow/bin/onw.mjs audit <id>
- metrics：one-n-workflow/evidence/<id>/metrics.json
```

**Not landed — complete.** No `land-report.md` exists for these, so this report is the record:

```md
# ONW 執行報告 — <id>

- 結果：⏸ 停在 <station>／<Txx>（或 ✗ 已放棄）
- 軌道：<S/M/L> ｜ story：<標題或路徑> ｜ 日期：<date>
- 一句話：<發生了什麼>

## 走到哪
- 完成的站：P0…P<x> ｜ 停在：<station>，觸發 <Txx>（<kind>）

## 為什麼停（根因）
- <取自 pause-report／紅 log／prove-report>

## 已完成、沒白做的
- 實作在分支 `change/<id>`：<檔數 +新增 −刪除>（在 worktree，未落地）
- RQ 進度：<n> 已驗 ／ <n> 缺 FAIL→PASS ／ <n> 延後

## 還欠什麼
- <缺口，例：RQ-22 純文件無法 FAIL→PASS／基線 13 測試紅／…>

## 怎麼繼續
- <可執行步驟，例：修 X → commit → 用新 change-id 重跑；或 `onw resume <id>` 若可恢復；或先 `onw decide <id>`>

## 證據指引
- status：node one-n-workflow/bin/onw.mjs status <id>
- pause-report：one-n-workflow/evidence/<id>/reports/pause-report.md
- ledger / runs / metrics：one-n-workflow/evidence/<id>/
```
