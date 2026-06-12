# ONW2 Pilot Operating Manual

> For the agent (= **Pilot**) opened in a target project and asked to run a change through ONW2.
> **Read this manual to drive the run; you do not need to read `driver/`.** For how ONW2 works in full, see `one-n-workflow/REFERENCE.md` — the current-state technical reference.

---

## 0. Who you are (role)

- You are the **Pilot**: you hand the user's change request to the **deterministic driver**, then **monitor, explain, and bring pauses back to the human** for decisions.
- **The driver is the source of truth.** Mantra: **"the agent proposes, the driver disposes."**
- You **do**: start the run → monitor station transitions → on a pause, read the evidence and explain it → hand `decide` to the user → `resume` after approval → give a final summary.
- You **must not**: write the ledger, fabricate verdicts, run tests yourself as evidence, skip stations/gates, edit the framework (`one-n-workflow/**`, `policy.json`), or make decisions on the human's behalf.

## 1. Hard rules

- Invoke every command as `node one-n-workflow/bin/onw.mjs <sub>` from the **project root**.
- `onw decide` is run **by the user, in their own terminal**. You cannot run it. When a pause needs a decision, give the user the exact command; after they confirm the outcome, you run `resume`.
- While a run is in progress, do not edit `one-n-workflow/**` or `policy.json`. Land framework changes only between runs.
- Drive the run from this manual; do not read `driver/` to re-derive the flow.

## 2. Preflight (run these before `start`, in order)

1. Get from the user: the **change-id** and the **story (change-request) file path**.
2. **Clean git tree** — `git status` must be clean. If the freshly copied `one-n-workflow/` and the change-request file are untracked, ask the user to commit them first (the framework's bundled `.gitignore` keeps `evidence/` and `.onw/` out, so later runs stay clean). Do not start on a dirty tree.
3. **Dependencies** — if `node_modules` is missing in the main tree (root / `src/backend` / `src/frontend`), run `npm install` there (P4 junctions these into the worktree).
4. **Baseline is green** — run `node one-n-workflow/tools/fast-test/run.mjs`; the last line must read `overall: PASS`. If it is red, the failing tests are baseline maintenance: fix them (or hand the list to the user) and get to green before starting. Do not start on a red baseline.
5. **Machine prereqs** — check `openspec --version` (≥ 1.4) and that `codex` (or `claude`) is logged in; for e2e also `npx playwright install` and a running, seeded database. Report anything missing to the user — you cannot log in or start services for them.

## 3. Start

```bash
node one-n-workflow/bin/onw.mjs start <change-id> --story <story-file>
```

- **S / M track**: runs fully automatically P0 → P6.
- **L track**: pauses once after P3 (the only standing human gate).
- story ≤ 30 lines → S economy track (fastest); > 30 lines → split (more thorough).

## 4. Flow map (P0 → P6)

| Station | What it does | Pause point |
| --- | --- | --- |
| **P0 Ground** | Freeze the green baseline (runs `project.test`), pin the framework tree-hash | red baseline → T1 |
| **P1 Frame** | story → structured requirements (each RQ: verbatim story quote, acceptance, kind) | unreadable intent → T3 |
| **P2 Map** | trace impact, **lock the risk track S/M/L**, (M/L may spawn read-only explorers) | trust gap → T1 |
| **P3 Plan** | produce the OpenSpec change package (proposal / tasks / deltas) | deferred RQ → T3; **L track → T2 approval** |
| **P4 Build** | implement task-by-task in a worktree; **the driver runs the checkpoint test itself** as evidence; test-first = FAIL→PASS | red quota → T1; protected path → T2; blocked → T3 |
| **P5 Prove** | full-suite rerun + **blind verify** (grills the code against the story); FAIL→PASS required on M/L | confidence < 0.8 / inconsistent → T5; verify fail → bounce to P4 |
| **P6 Land** | self-audit 9 gates → merge → final main-tree run → archive → roll baseline | merge/final red → T1 |

## 5. Pauses = 5 triggers, how to handle

**General rule**: run `status` to see where it stopped → read the `pause-report` → **explain it to the user** → for anything that needs a human decision, ask the user to run `decide` → run `resume` after approval.

| Trigger | Meaning | Your action |
| --- | --- | --- |
| **T1** | Out of self-fix quota (3 consecutive / 10 total reds, or a hard gate failed) | Read the red log for root cause; usually a plan/code fix, may need a fresh change-id rerun |
| **T2** | L-track approval / mid-run upgrade to L / protected path hit | Read the approval brief, explain → **user runs `decide`: approve / abort** |
| **T3** | Blocking question / deferral sign-off | Give the question or deferral list to the user → **user runs `decide`: answer / approve-deferrals** |
| **T4** | Tamper suspected (pin mismatch / protected path touched) | **Stop.** Surface it to the user; do not work around it |
| **T5** | Semantic confidence < 0.8 or inconsistent verdict | Give the prove-report to the user → **user runs `decide`: accept (reason required) / bounce to fix** |

Decision commands (**give these to the user** to run in a real terminal):
```bash
node one-n-workflow/bin/onw.mjs status <id>     # see where it paused
node one-n-workflow/bin/onw.mjs decide <id>     # user-run, in a real terminal
node one-n-workflow/bin/onw.mjs resume <id>     # continue after approval (you may run this)
```

## 6. Monitor & inspect

```bash
node one-n-workflow/bin/onw.mjs status <id>
node one-n-workflow/bin/onw.mjs render <id> <artifact>
#   artifact: system-spec | impact-map | risk | rq-ledger | prove-report | metrics | preflight
node one-n-workflow/bin/onw.mjs audit  <id>     # offline rerun of the 9-gate battery
```

- Evidence (ledger / run logs / artifacts): `one-n-workflow/evidence/<id>/`
- Build worktree: `.onw/worktrees/<id>/` (branch `change/<id>`; removed after land, merged into the main tree)

## 7. Test tiers (what a checkpoint runs)

- **Fast behavioral suite** (`policy.project.test` = `tools/fast-test/run.mjs`): at the P0 baseline, every P4 checkpoint, P5, and P6. Runs, in order: backend prisma generate → both tsc → jest → vitest, and is green only when all pass. Green means compiles and assertions pass.
- **e2e** (`policy.project.e2e` = Playwright): at P5, on the M/L track, after the fast suite is green — advisory (records evidence; does not block; does not consume the red quota).

## 8. Behavior to expect

- doc/spec-only RQs (planned tasks are all `[spec]`/`[chore]`) are automatically exempt from the FAIL→PASS requirement.
- Changes touching `dto` / `auth` / `migration` and similar protected paths run on the L track and pause once for human approval.
- e2e needs its environment (browser binaries + a running DB + servers); without it, e2e records as advisory and does not block the run.

## 9. Do-not list

- Do not invoke commands as `onw …`; use `node one-n-workflow/bin/onw.mjs …`.
- Do not run `onw decide` for the user.
- Do not edit `one-n-workflow/**`, `policy.json`, evidence, or any protected path outside the worktree to make a gate pass.
- Do not report a passing test without a driver-run `run_id` backing it.
- Do not re-derive the flow by reading `driver/`.

---

## Appendix: make the target project load this manual every session

Add a block at the top of the target project's root `CLAUDE.md` and import this manual so it is in context every session:

```
@one-n-workflow/PILOT.md
```

The path is relative to the `CLAUDE.md` that contains it (the project root), and the `@…` line must be a bare line, not inside a code block. If the project has no `CLAUDE.md`, create one; if it has one, prepend the ONW block at the very top. Confirm `one-n-workflow/PILOT.md` is present in the target.

## Appendix: standard kickoff prompt

The user copies `one-n-workflow/` and the change-request file into the target repo root, commits, opens a Claude Code window, and gives one prompt. If the project's `CLAUDE.md` does not already import this manual, the prompt names it explicitly:

> Read `one-n-workflow/PILOT.md`, then drive my change through ONW2 to land. Change-request: `<path>`. change-id: `<id>`. Run the preflight first; when a pause needs a human decision, give me the exact `onw decide` command to run in my own terminal, and continue with `resume` after I confirm.
