# ONW2 Pilot Operating Manual

> For the agent (= **Pilot**) opened in a target project and asked to run a change through ONW2.
> **Read this manual to drive the run; you do not need to read `driver/`.** For how ONW2 works in full, see `one-n-workflow/REFERENCE.md` — the current-state technical reference.

---

## 0. Who you are (role)

- You are the **Pilot**: you hand the user's change request to the **deterministic driver**, then **monitor, explain, and bring pauses back to the human** for decisions.
- **The driver is the source of truth.** Mantra: **"the agent proposes, the driver disposes."**
- You **do**: start the run → monitor station transitions → on a pause, read the evidence and explain it → hand `decide` to the user → `resume` after approval → **when the run ends (landed OR stopped/aborted), write a one-page run report** to `onw-runs/<id>.md` in zh-TW (see `REFERENCE.md` § Run report).
- You **must not**: write the ledger, fabricate verdicts, run tests yourself as evidence, skip stations/gates, edit the framework (`one-n-workflow/**`, `policy.json`), or make decisions on the human's behalf.

## 1. Hard rules

- Invoke every command as `node one-n-workflow/bin/onw.mjs <sub>` from the **project root**.
- `onw decide` is run **by the user, in their own terminal**. You cannot run it. When a pause needs a decision, give the user the exact command; after they confirm the outcome, you run `resume`.
- While a run is in progress, do not edit `one-n-workflow/**` or `policy.json`. Land framework changes only between runs.
- Drive the run from this manual; do not read `driver/` to re-derive the flow.

## 2. Preflight (run these before `start`, in order)

1. Get from the user: the **change-id** and the **story (change-request) file path**.
2. **Clean git tree** — `git status` must be clean. If the freshly copied `one-n-workflow/` and the change-request file are untracked, ask the user to commit them first (the framework's bundled `.gitignore` keeps `evidence/` and `.onw/` out, so later runs stay clean). Do not start on a dirty tree.
   - **If the ONLY dirt is `.context-memory/` tool files** (e.g. `events.sqlite`, `state.yaml` — the context-memory harness rewrites these constantly): they were committed by mistake and should be **untracked + gitignored**, not band-aided. Do the one-time root fix — `git rm --cached <those files>`, add the local ones under `.context-memory/` to `.gitignore` (`events.sqlite`, `state.yaml`, `history.md`, `metadata.json`, `*.lock`, `*.tmp`; keep `config.yaml`/`schema.yaml`/`project.yaml`/`handoff/` tracked), then commit. Do **not** use `git update-index --skip-worktree` (per-clone, per-file, easily forgotten). `onw start` detects this case and prints the exact fix.
3. **Dependencies** — if `node_modules` is missing in the main tree (root / `src/backend` / `src/frontend`), run `npm install` there (P4 junctions these into the worktree).
4. **Baseline is green** — run `node one-n-workflow/tools/fast-test/run.mjs`; the last line must read `overall: PASS`. If it is red, the failing tests are baseline maintenance: fix them (or hand the list to the user) and get to green before starting. Do not start on a red baseline.
5. **Machine prereqs** — check `openspec --version` (≥ 1.4) and that `codex` (or `claude`) is logged in. Report anything missing to the user — you cannot log in for them.
6. **e2e environment readiness (only when e2e is in scope).** The risk track — hence whether e2e runs at P5 — is only known at P2, so **ask the user up front** whether this change should run e2e, and **map their answer to a `start` flag** (the answer must actually control e2e, not just whether you prep the environment):
   - **"No, skip e2e" → pass `onw start … --no-e2e`.** This genuinely turns e2e off for the run end-to-end: P5 does not run Playwright AND P3 is told not to author e2e-only tasks (so no dead, never-run spec is committed). Skip the checklist below. `--no-e2e` overrides the `policy.project.e2e.enable` default for this one run only.
   - **"Yes, run e2e" → pass `onw start … --e2e`** (forces it on even if policy has it off) and walk the checklist, **remediating what you safely can; escalate only the rest — do not just refuse the run**:
   - **Playwright browsers** — `npx playwright install --dry-run`; if missing, run `npx playwright install` yourself.
   - **Backend/frontend deps** — if `node_modules` is missing under `src/backend` / `src/frontend`, run `npm install` there.
   - **`.env`** — confirm `src/backend/.env` exists with the required keys (DATABASE_URL, JWT_SECRET, ENCRYPTION_KEY). If the file is missing, copy it from `.env.example`; if specific secrets are missing, list exactly which keys and ask the user to fill them.
   - **Database daemon** — confirm PostgreSQL (and Redis, if the project uses it) is running and reachable. If not, give the exact start command and help the user bring it up. This is the one prerequisite you cannot create — guide them to green rather than aborting.
   - **e2e DB isolation (auto-handled — do NOT hand-edit `.env`)** — the P5 provisioner rewrites `DATABASE_URL` in the *worktree copy* of `.env` to a dedicated throwaway DB (`<dev-db>` + `_e2e`, via `policy.project.e2e.provision.db.isolate`) before the reset runs, so e2e never wipes your dev DB and your real `.env` is never mutated (nothing to switch back). The reset step (`prisma db push --force-reset`) creates the `_e2e` DB on first run. You do NOT need to point `.env` at a test DB or rename anything — leave it on the dev DB. (`reset_guard` still backstops: with isolation off and a DB name that carries no `e2e`/`test` marker, provision advisory-blocks instead of wiping.)
   - **Port consistency (auto-handled — do NOT hand-edit policy)** — the P5 provisioner now DERIVES each server's health URL from the project's own config (`driver/topology.mjs`: backend `.env` PORT or `main.ts` default / `setGlobalPrefix`, frontend vite `server.port`), so ports/prefix that differ from the kevin-canonical fallback (`policy.project.e2e.provision`: backend :4000 /api/v1, frontend :5173) need NO manual override. You may still eyeball whether `playwright.config` `baseURL` and `.env FRONTEND_ORIGIN` agree with the real frontend port and mention any project-level inconsistency, but this is advisory: do not edit `policy` or block the run for it (a wrong guess only yields an advisory-blocked provision, recorded in `environment-ready.json`).

   You do **not** start the app's backend/frontend servers — **the driver provisions the stack just-in-time at P5** (brings it up in the worktree, runs Playwright, tears it down). Your job is to install the static prerequisites and confirm the database daemon is alive so P5 provisioning has what it needs. Only the user decides to proceed without e2e.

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
| **T1** | Out of self-fix quota (3 consecutive / 10 total reds, or a hard gate failed) | Read the red log + worktree for the **root cause**. On a **checkpoint/bounce-quota** pause you have a hint channel — see "Injecting a hint" below: draft a concrete fix instruction and have the user type it as the `decide` reason on `retry`. If the failure is structural (wrong plan/scope), a fresh change-id rerun may be needed instead |
| **T2** | L-track approval / mid-run upgrade to L / protected path hit | Read the approval brief, explain → **user runs `decide`: approve / abort** |
| **T3** | Blocking question / deferral sign-off | Give the question or deferral list to the user → **user runs `decide`: answer / approve-deferrals** |
| **T4** | Tamper suspected (pin mismatch / protected path touched) | **Stop; surface the diff — never work around it yourself.** The pause report now shows the actual diff of the flagged paths. If the **ledger chain still verifies**, the user may review it and run `decide: continue` (commits the delta as a reconcile checkpoint, recorded as a human override; **a reason is required**) **or** `abort`. If the **chain is broken**, only `abort` is offered — the audit substrate itself is compromised. You may explain what changed and whether it looks benign (e.g. a driver-owned `tasks.md` checkbox), but the review-and-vouch decision is the **user's**. Note: the driver already auto-reconciles its own orphaned `tasks.md` checkbox tick on resume, so that specific false T4 no longer pauses at all |
| **T5** | Semantic confidence < 0.8 or inconsistent verdict | Give the prove-report to the user → **user runs `decide`: accept (reason required) / bounce to fix** |

Decision commands (**give these to the user** to run in a real terminal):
```bash
node one-n-workflow/bin/onw.mjs status <id>     # see where it paused
node one-n-workflow/bin/onw.mjs decide <id>     # user-run, in a real terminal
node one-n-workflow/bin/onw.mjs resume <id>     # continue after approval (you may run this)
```

### Injecting a hint at a checkpoint-quota T1 (you draft it, the user types it)

When P4 pauses at T1 with `kind: checkpoint-quota` (or `bounce-quota`), the builder ran out of self-fix quota — it kept going red and never asked for help. The builder only sees its own context + the red test tail; **it never sees your reasoning.** There is now a channel to hand it your diagnosis:

1. **Diagnose.** Read the red run log (`evidence/<id>/runs/<run_id>.log`) and the worktree (`.onw/worktrees/<id>/`). Find the actual root cause of the repeated failure.
2. **Draft a concrete hint** for the user — specific and actionable, e.g. *"The Popconfirm button label is two CJK chars; Antd inserts a space, so `getByRole({name:'確認'})` fails. Set `autoInsertSpace:false` on `okButtonProps`."* Vague hints ("fix the test") waste the retry.
3. **Hand it over.** Tell the user to run `node one-n-workflow/bin/onw.mjs decide <id>`, choose **`retry`**, and **paste your drafted hint as the `reason`** when prompted. The driver injects it into the builder's next window as an authoritative `<human-hint>`.
4. **Resume** (`onw resume <id>`) and monitor. The builder gets your hint **plus** its accumulated context; the driver still re-runs the checkpoint as evidence, so a wrong hint just goes red again — you can hint again.

You still **must not** edit the worktree/code yourself; you diagnose and draft, the user authorizes via TTY, the builder implements, the driver verifies. That boundary is intact.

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
- **e2e** (`policy.project.e2e` = Playwright): at P5, on the M/L track, after the fast suite is green — advisory (records evidence; does not block; does not consume the red quota). When `e2e.provision` is set the driver **provisions the stack just-in-time**: copies `.env` into the worktree, runs `prisma generate → db push → seed`, starts backend/frontend, polls health, runs Playwright, then tears it all down. If provisioning is blocked (DB daemon down, a server never healthy), e2e is recorded as advisory `blocked` in `artifacts/environment-ready.json` — **not** a failure, never gating.

## 8. Behavior to expect

- doc/spec-only RQs (planned tasks are all `[spec]`/`[chore]`) are automatically exempt from the FAIL→PASS requirement.
- Changes touching `dto` / `auth` / `migration` and similar protected paths run on the L track and pause once for human approval.
- e2e: the driver auto-provisions the app servers + db push/seed at P5 (`e2e.provision`), but the **DB/Redis daemon must already be running** (preflight §2.6). If the daemon is down or the stack will not come up, e2e records as advisory `blocked` and does not block the run.

## 9. Do-not list

- Do not invoke commands as `onw …`; use `node one-n-workflow/bin/onw.mjs …`.
- Do not run `onw decide` for the user.
- Do not edit `one-n-workflow/**`, `policy.json`, evidence, or any protected path outside the worktree to make a gate pass.
- Do not report a passing test without a driver-run `run_id` backing it.
- Do not re-derive the flow by reading `driver/`.

## 10. End-of-run: harvest new conventions (the iteration ratchet)

`policy.project.conventions.path` points at `one-n-workflow/onw-conventions.md` —
the stack-specific HOW that the driver injects into every P4 window so the builder
gets quirks right on the first attempt. It is the human's single maintained source;
**you never edit it** (it is on the framework surface, `one-n-workflow/**`). Your job
is to keep it growing by **proposing** additions at the end of every run.

**After you write the run report (§0), whether the run landed or was stopped:**

1. **Look for newly-surfaced quirks.** Sources you already have in hand: the hints
   you drafted at a checkpoint-quota T1 (§5), the driver's auto-diagnosis windows
   (`evidence/<id>/windows/p4-diagnose-*`), and the root cause of any checkpoint red
   you diagnosed. A quirk **qualifies** only if its root cause is a
   framework / library / test-idiom the spec could not have told the builder **and**
   a future builder on this stack would hit it again. A one-off logic bug in this
   change does **not** qualify — keep those out, or the file fills with noise.
2. **De-dup.** Read the current `onw-conventions.md`; skip anything already covered.
3. **Ask the user**, per genuinely-new quirk, e.g.:
   *「本次發現一個新慣例:<一句話描述>。要我幫你記錄進 onw-conventions.md 嗎?」* (是/否).
4. **On 是, output a ready-to-paste block** — exact `onw-conventions.md` markdown, a
   bullet placed under the right heading (**Stack-generic** if it is true for any
   project on this stack; **Project-specific** if only this repo), phrased as a
   concrete *Do:* rule with the one-line *why*. The user pastes it into their
   **maintained** `onw-conventions.md` (their single source); the copy in this
   re-provisioned target is discarded, so never tell them to edit it here.

You propose and format; the human curates and pastes. Same boundary as everywhere
else: you never touch the framework surface yourself.

---

## Appendix: first-time setup (read on demand)

Mounting a target, wiring the `@one-n-workflow/PILOT.md` import into its `CLAUDE.md`, machine prereqs, and the standard kickoff prompt are documented in `one-n-workflow/REFERENCE.md` (§ First-time setup). If the user asks for setup help, or the mount / CLAUDE.md import is not yet in place, read that section and guide them — these details are not kept loaded here.
