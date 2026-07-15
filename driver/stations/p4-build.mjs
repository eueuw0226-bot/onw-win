// P4 Build — LLM window(s) inside the git worktree (blueprint §3/§6.3).
//
// Checkpoint protocol (the trust core):
// - The builder's own test runs are its development loop — never evidence.
// - After every task the DRIVER runs the policy test command in the worktree
//   via the recorder: green ⇒ verdict + checkbox (driver-owned, K10); red ⇒
//   failure tail fed back into the SAME session (errors stay in context),
//   counting toward T1 quotas (3 consecutive / 10 total).
// - [test] tasks are expected to go red first — that red run is the FAIL half
//   of the FAIL→PASS invariant; the first green afterwards closes the pair.
// - diff guard after every window: protected paths ⇒ T4 (tamper), outside
//   allowlist ⇒ revert + red feedback. Gates/recorder run from the MAIN tree.

import { join } from "node:path";
import { readFileSync, writeFileSync } from "node:fs";
import { recordRun, tail } from "../recorder.mjs";
import { readJson, writeJson, atomicWriteFile, ensureDir, isTestFile } from "../util.mjs";
import {
  createWorktree,
  provisionWorktree,
  uncommittedFiles,
  diffGuard,
  diffVsBase,
  commitAll,
  git,
  matchGlob,
} from "../worktree.mjs";
import { decideTrack } from "../risk.mjs";
import { saveState } from "../context.mjs";
import { renderApprovalBrief } from "../render.mjs";
import { projectSpecAndImpact } from "../project.mjs";
import { getAdapter } from "../adapters/index.mjs";
import { loadBrief, buildPrompt } from "../manifest.mjs";
import { validate } from "../validate.mjs";
import { parseTasks, TASK_RX } from "../tasks.mjs";
import { appendVerdict, appendWindowEvent, assertPinFresh, pauseRun, tamperPause, writeDigest, writeTrustArtifact } from "./common.mjs";

export async function run(ctx, state) {
  const wt = createWorktree(ctx.repoRoot, ctx.changeId);
  state.worktree = { path: wt.path, branch: wt.branch, base_sha: wt.base_sha };
  saveState(ctx, state);

  // Share the toolchain in and hide tracked build-output churn (B3 pilot fix).
  // Runs on the fresh worktree AND on every resume — both idempotent.
  provisionWorktree(ctx.repoRoot, wt.path, {
    nodeModules: ctx.policy.worktree_provision?.node_modules ?? [],
    buildOutputGlobs: ctx.policy.worktree_provision?.build_output_globs ?? [],
  });

  const tasksPath = join(wt.path, "openspec", "changes", ctx.changeId, "tasks.md");
  const test = ctx.policy.project.test;
  const quotas = ctx.policy.quotas;

  // Resume-safe: restore the "worktree holds only committed checkpoints" invariant
  // before any builder window — commit a human-approved T4 override delta, or the
  // driver's own orphaned checkbox tick, so the next window's diff guard sees only
  // genuine builder output (not a false T4). No-op on a clean fresh start.
  const tasksRel = join("openspec", "changes", ctx.changeId, "tasks.md");
  reconcileWorktreeOnEntry(ctx, state, wt, tasksRel);

  // ---- main loop over tasks --------------------------------------------
  for (;;) {
    const tasks = parseTasks(readFileSync(tasksPath, "utf8"));
    const next = tasks.find((t) => !t.done);
    if (!next) break;

    const winLabel = `p4-${next.id}-r${state.build.total_red}`;
    const result = await buildWindow(ctx, state, wt, next, tasks, winLabel);
    if (result.paused) return result;
    if (result.blockedFeedback) {
      // "blocked" is not a red: it burns no checkpoint quota (B1, B0 backlog
      // #3) — it gets one nudge, then escalates to T3 inside buildWindow.
      state.build.last_feedback = result.blockedFeedback;
      saveState(ctx, state);
      continue;
    }
    if (result.redFeedback) {
      const quota = await bumpRed(ctx, state, result.redFeedback);
      if (quota.paused) return quota;
      continue;
    }

    // claim (builder assertion — pending driver verdict)
    ctx.ledger.append("claim", {
      station: "p4",
      kind: "task_done",
      task_id: next.id,
      by: "builder",
      session_id: state.build.session_id,
      summary: (result.report?.summary ?? "").slice(0, 300),
    });

    // P-3: distilled per-task handoff. Keep each done task's summary + files so
    // that a FRESH / reset build session (the !resumeId branch below) starts
    // informed — inheriting prior tasks' decisions instead of re-reading the
    // whole worktree blind (Cognition: coding subtasks are coupled; a summary-
    // only handoff must carry decisions, not just outcomes). Keyed by id so a
    // retry overwrites; rendered only for tasks tasks.md marks done.
    state.build.done_summaries = {
      ...(state.build.done_summaries ?? {}),
      [next.id]: {
        summary: (result.report?.summary ?? "").slice(0, 800),
        files: (result.report?.files_touched ?? []).slice(0, 20),
      },
    };

    // checkpoint — driver-run, from the main tree, inside the worktree
    const cp = recordRun(ctx.ledger, ctx.evidenceDir, {
      station: "p4",
      label: `checkpoint-${next.id}`,
      argv: test.argv,
      cwd: wt.path,
      timeoutMs: test.timeout_ms,
    });
    const steps = parseStepResults(cp.stdout);
    console.log(`[onw]   checkpoint ${next.id} [${next.tag}]: ${cp.ok ? "green" : "red"} (run ${cp.run_id})`);

    if (next.tag === "test" && !cp.ok) {
      // expected red: the FAIL half of FAIL→PASS
      appendVerdict(ctx.ledger, {
        station: "p4",
        subject_kind: "task",
        subject_id: next.id,
        verdict: "expected_fail",
        run_ids: [cp.run_id],
        note: "test-first task: red checkpoint is the FAIL leg",
      });
      state.build.pending_reds.push({ run_id: cp.run_id, task_id: next.id });
      state.build.consecutive_red = 0;
      if (steps) state.build.last_steps = steps; // baseline for the next task's progress check
      finishTask(ctx, state, wt, tasksPath, next, cp, { greenFiles: false });
      continue;
    }

    if (!cp.ok) {
      // Bug D: a layered [impl] task may not turn the WHOLE suite green (later
      // tasks still own red tiers). Allow forward progress instead of forcing
      // all-green at every intermediate task — see classifyCheckpoint.
      const cls = classifyCheckpoint({ ok: cp.ok, tag: next.tag, steps, prevSteps: state.build.last_steps ?? null });
      if (cls.state === "progress") {
        console.log(`[onw]   checkpoint ${next.id}: forward progress (green now: ${(cls.flippedGreen ?? []).join(", ") || "none"}; still red: ${(cls.stillFailing ?? []).join(", ") || "none"})`);
        appendVerdict(ctx.ledger, {
          station: "p4",
          subject_kind: "task",
          subject_id: next.id,
          verdict: "progress",
          run_ids: [cp.run_id],
          note: `forward progress (no regression); tiers now green: ${(cls.flippedGreen ?? []).join(", ") || "(steady)"}; still red (later tasks): ${(cls.stillFailing ?? []).join(", ")}`,
        });
        state.build.consecutive_red = 0;
        if (steps) state.build.last_steps = steps;
        // Deliberately NOT closing FAIL→PASS pairs here: the green leg must have
        // exit 0 (run-citations), so pairs close only on the full-green
        // checkpoint or the end-of-P4 final suite. Files ARE attributed — the
        // implementation is real even if the whole suite is not green yet.
        finishTask(ctx, state, wt, tasksPath, next, cp, { greenFiles: true });
        continue;
      }
      appendVerdict(ctx.ledger, {
        station: "p4",
        subject_kind: "task",
        subject_id: next.id,
        verdict: "fail",
        run_ids: [cp.run_id],
        note: cls.regressed?.length ? `regressed previously-green tier(s): ${cls.regressed.join(", ")}` : (cls.reason ?? ""),
      });
      const regressNote = cls.regressed?.length ? ` — REGRESSED previously-green tier(s): ${cls.regressed.join(", ")}` : "";
      const quota = await bumpRed(ctx, state, `checkpoint ${cp.run_id} RED (exit ${cp.exit_code})${regressNote}:\n${tail(cp.stdout + "\n" + cp.stderr, 30)}`);
      if (quota.paused) return quota;
      continue;
    }

    // green checkpoint

    // L-track fail-fast for weak test legs (self-heal). A [test] task whose
    // checkpoint is GREEN on arrival added no failing fast-suite assertion, so it
    // can never form the L-track FAIL→PASS red leg — the classic cause is a test
    // written e2e-only (Playwright never runs in the fast-suite, so it leaves the
    // fast-suite green). Letting this ride surfaces as a station failure only at
    // P5, after the WHOLE build is already spent (~40 min / tens of M tokens in the
    // pilot run). Instead, bounce the task ONCE with an authoritative hint to
    // rewrite it as a failing vitest test. If it is STILL green on arrival after
    // the bounce, the red leg is genuinely unobtainable from this plan → T1 replan.
    if (state.track === "L" && next.tag === "test") {
      const bounced = state.build.weak_test_bounced ?? [];
      if (!bounced.includes(next.id)) {
        state.build.weak_test_bounced = [...bounced, next.id];
        state.build.pending_hints = [...(state.build.pending_hints ?? []), { source: "human", text: weakTestLegHint(next.id) }];
        appendVerdict(ctx.ledger, {
          station: "p4",
          subject_kind: "task",
          subject_id: next.id,
          verdict: "bounce",
          run_ids: [cp.run_id],
          note: "L-track weak-test leg: [test] green on arrival → bounce once to add a failing fast-suite (vitest) leg",
        });
        state.build.consecutive_red = 0;
        if (steps) state.build.last_steps = steps;
        saveState(ctx, state);
        continue; // re-run the SAME (still-unfinished) task with the hint injected
      }
      return pauseRun(ctx, state, {
        trigger: "T1",
        kind: "weak-test-leg",
        reason: `L-track FAIL→PASS leg missing: ${next.id} is still green on arrival after a rewrite bounce`,
        details: [
          `${next.id} is a [test] task but its fast-suite checkpoint is GREEN on arrival, so it adds no failing assertion.`,
          "On the L track every behavioral requirement needs a FAIL→PASS pair; Playwright e2e never runs in the fast-suite, so it cannot supply the red leg.",
          "Replan this task with a vitest component test that fails before the implementation task and passes after it (see the project-conventions rule on visual/responsive/viewport requirements).",
        ],
        options: [
          { id: "retry", label: "retry — grant one more build attempt; type a root-cause hint as the reason" },
          { id: "abort", label: "abort; drop the worktree (main tree untouched)" },
        ],
      });
    }

    appendVerdict(ctx.ledger, {
      station: "p4",
      subject_kind: "task",
      subject_id: next.id,
      verdict: "pass",
      run_ids: [cp.run_id],
      note: next.tag === "test" ? "test task green on arrival — weak-test flag" : "",
    });
    if (next.tag === "test") state.build.risk_flags = [...(state.build.risk_flags ?? []), `${next.id}: test task was green on arrival`];
    state.build.consecutive_red = 0;
    if (steps) state.build.last_steps = steps;

    // close FAIL→PASS pairs against this full-green checkpoint (exit 0)
    closePendingReds(ctx, state, cp.run_id);

    finishTask(ctx, state, wt, tasksPath, next, cp, { greenFiles: true });
  }

  // ---- fix loop (P5 bounce notes or final-suite reds) --------------------
  if (state.build.fix_notes.length) {
    const fixed = await fixLoop(ctx, state, wt);
    if (fixed.paused) return fixed;
  }

  // ---- final full suite in the worktree ---------------------------------
  for (;;) {
    const fin = recordRun(ctx.ledger, ctx.evidenceDir, {
      station: "p4",
      label: "p4-final-fullsuite",
      argv: test.argv,
      cwd: wt.path,
      timeoutMs: test.timeout_ms,
    });
    if (fin.ok) {
      // Finding 1: the FIRST full-green of P4 may be this final suite (e.g. the
      // last task advanced on Bug-D "progress" and never produced a per-task
      // full-green). Close any still-open FAIL→PASS pairs here, or P6's
      // fail-to-pass-pairs-present gate fails on correct, green code.
      closePendingReds(ctx, state, fin.run_id);
      appendVerdict(ctx.ledger, {
        station: "p4",
        subject_kind: "station",
        subject_id: "p4-final",
        verdict: "pass",
        run_ids: [fin.run_id],
      });
      break;
    }
    appendVerdict(ctx.ledger, {
      station: "p4",
      subject_kind: "station",
      subject_id: "p4-final",
      verdict: "fail",
      run_ids: [fin.run_id],
    });
    const quota = await bumpRed(ctx, state, `final full suite RED (run ${fin.run_id}):\n${tail(fin.stdout + "\n" + fin.stderr, 30)}`);
    if (quota.paused) return quota;
    state.build.fix_notes.push(`final full suite red: ${tail(fin.stdout + "\n" + fin.stderr, 25)}`);
    const fixed = await fixLoop(ctx, state, wt);
    if (fixed.paused) return fixed;
  }

  // ---- risk re-judgement on the ACTUAL diff (only upgrades) --------------
  const diff = diffVsBase(wt.path, wt.base_sha);
  const impactMap = readJson(ctx.paths.impactMap);
  // B3 D2: feed self-fix churn into the post-build judge — a change that needed
  // many checkpoint reds or a prove→build bounce is riskier than a clean pass of
  // equal size, so it is likelier to upgrade into L's human gate before landing.
  const risk = decideTrack({
    impactMap,
    policy: ctx.policy,
    currentTrack: state.track,
    actualDiff: diff,
    processFacts: { build_reds: state.build.total_red, prove_bounces: state.build.bounces },
  });
  writeTrustArtifact(ctx, "p4", "risk", ctx.paths.risk, risk);
  ctx.ledger.append("risk", { station: "p4", inputs: risk.inputs, score: risk.score, computed_track: risk.computed_track });
  if (risk.track !== state.track) {
    ctx.ledger.append("track", { track: risk.track, forced: false, stage: "p4-actual-diff" });
    const wasL = risk.track === "L" && state.track !== "L";
    state.track = risk.track;
    if (wasL) {
      ensureDir(ctx.paths.reportsDir);
      const reason = "actual diff upgraded the track into L after the plan gate — human approval required";
      atomicWriteFile(ctx.paths.approvalBrief, renderApprovalBrief(ctx, state, { reason, diff }));
      return pauseRun(ctx, state, {
        trigger: "T2",
        kind: "track-upgrade-l",
        reason,
        details: [`diff: ${diff.files.length} files, +${diff.insertions} −${diff.deletions}`, `brief: ${ctx.paths.approvalBrief}`],
        data: { approval_brief: ctx.paths.approvalBrief },
        options: [
          { id: "approve", label: "approve continuing to P5" },
          { id: "abort", label: "abort the run" },
        ],
      });
    }
  }

  writeDigest(ctx, "p4", {
    station: "p4",
    change_id: ctx.changeId,
    status: "ok",
    decisions: [`all tasks green; diff ${diff.files.length} files +${diff.insertions} −${diff.deletions}`],
    open_items: [],
    risk_flags: state.build.risk_flags ?? [],
    metrics: {
      total_red: state.build.total_red,
      diff_files: diff.files.length,
      diff_lines: diff.insertions + diff.deletions,
    },
  });

  return { advance: true };
}

// --- helpers ---------------------------------------------------------------

function recitation(tasks, current) {
  const lines = tasks.map((t) => `- [${t.done ? "x" : " "}] ${t.id} [${t.tag}] ${t.text}${current && t.id === current.id ? "   ← CURRENT" : ""}`);
  return lines.join("\n");
}

// P-3: distilled handoff for a FRESH / reset build session — each DONE task's
// build-report summary + files, so the new session inherits prior tasks'
// decisions instead of re-deriving them from the worktree. Only tasks tasks.md
// marks done are shown (matches the [x] checklist). Total capped so the handoff
// stays a digest, never a transcript (the whole point of resetting the session).
export function renderDoneSummaries(tasks, summaries = {}) {
  const lines = [];
  for (const t of tasks) {
    if (!t.done) continue;
    const s = summaries[t.id];
    if (!s?.summary) continue;
    const files = (s.files ?? []).length ? ` [files: ${s.files.join(", ")}]` : "";
    lines.push(`- ${t.id}: ${s.summary}${files}`);
  }
  if (!lines.length) return null;
  const out = lines.join("\n");
  return out.length > 8000 ? `${out.slice(0, 8000)}\n…(earlier task summaries truncated)` : out;
}

async function buildWindow(ctx, state, wt, task, tasks, label) {
  const directive = [
    `Current task: ${task.id} [${task.tag}] ${task.text}`,
    "Implement ONLY this task. Do not start later tasks.",
    "Do not commit; the driver commits. Never touch openspec/, one-n-workflow/, AGENTS.md, or tasks.md.",
    "Your own test runs are your development loop only — the driver re-runs everything as evidence.",
    'End with ONLY this JSON object (no prose, no fences): {"task_id":"' + task.id + '","status":"done"|"blocked","summary":"...","files_touched":["..."],"blocked_reason":null|"..."}',
  ].join("\n");

  // human answers from T3 decisions the builder has not seen yet (B1:
  // blocked-escalation answers flow back into the build session)
  const unconsumed = (state.answers ?? []).slice(state.build.answers_consumed ?? 0);
  const answersBlock = unconsumed.length
    ? `<human-answers>\n${unconsumed.map((a) => `${a.question_id}: ${a.question}\nANSWER: ${a.answer}`).join("\n\n")}\n</human-answers>\n\n`
    : "";
  if (unconsumed.length) state.build.answers_consumed = (state.answers ?? []).length;

  // human hints queued from a T1 build-quota retry (decide reason) — the channel
  // for a Pilot/human diagnosis to reach a builder that loops red without ever
  // reporting "blocked". Drained once per window (like last_feedback).
  const hints = drainHints(state.build);
  const hintBlock = renderHintsBlock(hints); // ③ human-hint + auto-diagnosis, distinctly labelled

  // static project conventions — re-injected every window (not drained)
  const conventions = loadConventions(ctx);
  const conventionsBlock = conventions ? `<project-conventions>\n${CONVENTIONS_PREAMBLE}\n${conventions}\n</project-conventions>\n\n` : "";

  let prompt;
  let resumeId = state.build.session_id;

  // B2 (配給): retire a session that has accumulated past its input budget —
  // the next window starts fresh, and the tasks-recitation IS the handoff
  // digest (K10), so nothing that matters is lost. B0 measured P4's
  // session-resume re-reading 49.3M tokens; context rot is a quality problem
  // (研究§4), not just a bill.
  if (resumeId) {
    const sessBudget = ctx.policy.windows?.budgets?.p4_session_input_tokens ?? null;
    if (sessBudget !== null) {
      const spent = ctx.ledger
        .byType("window")
        .filter((e) => e.payload.session_id === resumeId)
        .reduce((a, e) => a + (e.payload.input_tokens ?? 0), 0);
      if (spent > sessBudget) {
        ctx.ledger.append("claim", {
          station: "p4",
          kind: "session_reset",
          by: "driver",
          session_id: resumeId,
          input_tokens: spent,
          budget: sessBudget,
        });
        state.build.session_id = null;
        resumeId = null;
      }
    }
  }

  if (!resumeId) {
    prompt = buildPrompt({
      brief: loadBrief(ctx.briefsDir, "build"),
      files: [
        // B3 D1: lean projection (spec ⋈ impact), not the raw full JSON (§7
        // digest handoff). The full artifacts stay on disk under
        // one-n-workflow/evidence/<id>/artifacts/ if a field is needed.
        {
          label: "spec-impact-digest.md",
          content: projectSpecAndImpact(readJson(ctx.paths.systemSpec), readJson(ctx.paths.impactMap)),
        },
      ],
      sections: [
        ...(conventions ? [{ name: "project-conventions", content: `${CONVENTIONS_PREAMBLE}\n${conventions}` }] : []),
        ...hintSections(hints),
        // ②: why the previous checkpoint went red. Injected on the RESUME path (below)
        // but was dropped whenever this window started a fresh/reset session — a
        // session reset that coincided with pending feedback lost "why it failed".
        ...(state.build.last_feedback ? [{ name: "checkpoint-feedback", content: state.build.last_feedback }] : []),
        ...(unconsumed.length
          ? [{ name: "human-answers", content: unconsumed.map((a) => `${a.question_id}: ${a.question}\nANSWER: ${a.answer}`).join("\n\n") }]
          : []),
        // P-3: a fresh/reset session did not see prior tasks being built — hand it
        // the distilled done-so-far digest so it stays consistent with them.
        ...(renderDoneSummaries(tasks, state.build.done_summaries)
          ? [{ name: "work-done-so-far", content: renderDoneSummaries(tasks, state.build.done_summaries) }]
          : []),
        { name: "tasks-recitation", content: recitation(tasks, task) },
      ],
      directive,
    });
  } else {
    const fb = state.build.last_feedback ? `<checkpoint-feedback>\n${state.build.last_feedback}\n</checkpoint-feedback>\n\n` : "";
    prompt = `${conventionsBlock}${hintBlock}${answersBlock}${fb}<tasks-recitation>\n${recitation(tasks, task)}\n</tasks-recitation>\n\n<directive>\n${directive}\n</directive>`;
  }
  state.build.last_feedback = null;
  // D7: the injected allow-list — a fresh session is rationed the spec⋈impact
  // digest; a resumed session carries only recitation/feedback (no files).
  const manifest = resumeId ? [] : ["spec-impact-digest.md"];

  // No --output-schema on build windows: schema-constrained finals fight
  // tool-use commentary in long codex sessions (measured live: builder
  // self-reported "blocked by response format constraint"). The report is
  // validated in-code instead, with red feedback on violation.
  const schemaPath = join(ctx.schemasDir, "build-report.schema.json");
  assertPinFresh(ctx); // B2 (grill #2): per-spawn, not per-boundary
  const { spawnWindow } = getAdapter(ctx.policy);
  let res = await spawnWindow({
    prompt,
    cwd: wt.path,
    sandbox: ctx.policy.windows?.builder_sandbox ?? "workspace-write",
    outputSchemaPath: null,
    resumeSessionId: resumeId,
    model: ctx.policy.windows?.model ?? null,
    timeoutMs: ctx.policy.windows?.timeout_ms ?? 1_800_000,
    logPath: join(ctx.paths.windowsDir, `${label}.log`),
  });
  // Stale/expired session: fall back to a fresh one with full context.
  if (!res.ok && resumeId) {
    appendWindowEvent(ctx, { station: "p4", label, res, schemaOk: false, promptLines: prompt.split("\n").length, manifest });
    state.build.session_id = null;
    saveState(ctx, state);
    return { redFeedback: `builder window failed to resume session (exit ${res.exitCode}); will restart with fresh session` };
  }
  if (res.sessionId) state.build.session_id = res.sessionId;
  saveState(ctx, state);

  // exactly ONE window event per spawn, before any branching — window-level
  // outcomes must never be invisible in the chain (B1, B0 backlog #1)
  const report = res.ok ? res.lastJson : null;
  const problems = report ? validate(report, readJson(schemaPath)) : ["no JSON final message"];
  const blocked = res.ok && !problems.length && report.status === "blocked";
  appendWindowEvent(ctx, { station: "p4", label, res, schemaOk: res.ok && problems.length === 0, blocked, promptLines: prompt.split("\n").length, manifest });

  // diff guard BEFORE acting on the report — even a crashed window gets its
  // tree inspected
  const files = uncommittedFiles(wt.path);
  const guard = diffGuard(files, {
    protectedGlobs: ctx.policy.protected_globs,
    allowGlobs: ctx.policy.worktree_allow_globs,
  });
  if (guard.tamper.length) {
    return tamperPause(ctx, state, "builder window touched protected paths in the worktree", guard.tamper);
  }
  if (guard.outside.length) {
    for (const p of guard.outside) {
      try {
        git(wt.path, "checkout", "--", p);
      } catch {
        try {
          git(wt.path, "clean", "-f", "--", p);
        } catch {
          // surfaced via feedback below
        }
      }
    }
    return { redFeedback: `you wrote outside the allowlist: ${guard.outside.join(", ")} (reverted). Allowed: ${ctx.policy.worktree_allow_globs.join(", ")}` };
  }

  // B2 (grill #1): risk-protected paths stop the run THE MOMENT they appear
  // in the tree (blueprint §5 T2 即停) — not at the P4-end re-judgement.
  const protectedStop = protectedPathPause(ctx, state, files);
  if (protectedStop) return protectedStop;

  if (!res.ok) {
    return { redFeedback: `builder window crashed (exit ${res.exitCode}${res.timedOut ? ", timeout" : ""})` };
  }

  if (problems.length) {
    return { redFeedback: `your final message failed the build-report schema: ${problems.join("; ")} — reply next time with valid JSON` };
  }
  if (blocked) {
    // distinct path (B1, B0 backlog #3): blocked ≠ red. One nudge without
    // burning checkpoint quota, then T3 — a blocker is a question for a
    // human, not a failure to retry away.
    state.build.blocked_count = (state.build.blocked_count ?? 0) + 1;
    saveState(ctx, state);
    const quota = ctx.policy.quotas?.blocked_t3 ?? 2;
    if (state.build.blocked_count >= quota) {
      return pauseRun(ctx, state, {
        trigger: "T3",
        kind: "blocked-question",
        reason: `builder reported blocked ${state.build.blocked_count}× on ${task.id} — this needs a human answer, not retries`,
        details: [`${task.id} [${task.tag}] ${task.text}`, `blocked_reason: ${report.blocked_reason ?? "(none given)"}`],
        data: {
          questions: [
            {
              id: `BLK-${task.id}`,
              question: report.blocked_reason ?? `builder is blocked on ${task.id} without a stated reason — what should it do?`,
            },
          ],
        },
        options: [
          { id: "answer", label: "answer the blocker (the builder continues with your answer)" },
          { id: "abort", label: "abort the run" },
        ],
      });
    }
    return {
      blockedFeedback: `you reported blocked: ${report.blocked_reason ?? "(no reason)"} — attempt the smallest workable step instead, or state precisely what is missing (next blocked report escalates to a human)`,
    };
  }
  state.build.blocked_count = 0;

  if (files.length === 0 && task.tag !== "chore") {
    return { redFeedback: "you claimed done but made no changes in the worktree — implement the task" };
  }
  // B3 pilot-2: a [chore] that legitimately changes nothing is a no-op, not a
  // failure. Without this branch the only exits for an empty task were red
  // (zero files) or blocked→T3 — the trap the live pilot hit on a spurious
  // "run npm test" verification chore (the plan brief now forbids those, but a
  // model may still emit one). It still gets a green checkpoint and per-task
  // commit, so its done-ness stays backed by a run_id; impl/test/spec tasks
  // still must produce changes. Trust is unweakened: an under-implemented RQ
  // has no FAIL→PASS evidence and fails the M/L hard gate regardless.
  if (task.tag === "test" && !files.some((f) => isTestFile(f.path))) {
    return { redFeedback: "this is a [test] task but no test files changed — write the tests (tests/, e2e/, __tests__/, or a *.spec.*/*.test.* file)" };
  }

  return { report };
}

// B2 (grill #1): immediate T2 on risk-protected paths (blueprint §5: 即停).
// Fires for any hit the human has not already approved at THIS gate — except
// on the L track for paths the approved plan predicted (the standing P3 gate
// already covered those; re-pausing would be ceremony, not safety).
// `onw decide` approve ⇒ paths remembered + track upgraded to L immediately.
function protectedPathPause(ctx, state, files) {
  const globs = ctx.policy.risk_protected_paths ?? [];
  if (!globs.length) return null;
  const hits = [...new Set(
    files.map((f) => (typeof f === "string" ? f : f.path)).filter((p) => globs.some((g) => matchGlob(p, g))),
  )];
  if (!hits.length) return null;
  const approved = new Set(state.build.approved_protected_paths ?? []);
  const predicted = new Set();
  if (state.track === "L") {
    const impactMap = readJson(ctx.paths.impactMap);
    for (const e of impactMap.entries ?? []) {
      for (const f of e.files ?? []) predicted.add(f.path);
      for (const t of e.tests ?? []) predicted.add(t.path);
    }
  }
  const surprise = hits.filter((p) => !approved.has(p) && !(state.track === "L" && predicted.has(p)));
  if (!surprise.length) return null;
  return pauseRun(ctx, state, {
    trigger: "T2",
    kind: "protected-path",
    reason: "risk-protected path(s) appeared in the worktree — immediate stop before any checkpoint runs",
    details: surprise,
    data: { paths: surprise },
    options: [
      { id: "approve", label: "approve these protected-path changes (run continues; track becomes L)" },
      { id: "abort", label: "abort; drop the worktree (main tree untouched)" },
    ],
  });
}

// Decide what a no-forward-progress red should do, given the streak counters and
// quotas. Pure (no I/O) so it is unit-tested directly; bumpRed wires the effects.
//   "auto"     — within auto_diagnose_before_pause and under the total cap: spawn
//                a read-only diagnosis and let the builder retry ONCE with it, no
//                human pause.
//   "pause"    — the auto budget is spent, or the consecutive/total quota tripped:
//                pause for a human (T1).
//   "continue" — auto disabled (maxAuto 0) and no quota tripped yet: the legacy
//                blind retry until checkpoint_consecutive_red/total fires.
// Only genuine no-progress reds ever reach here (test-first / forward-progress
// reds reset the streak), so "auto" never lands on a TDD red leg.
export function planRed({ consecutiveRed, totalRed, maxAuto, consecutiveQuota, totalQuota }) {
  if (totalRed >= totalQuota) return "pause"; // global backstop
  if (maxAuto > 0 && consecutiveRed <= maxAuto) return "auto";
  if (consecutiveRed >= consecutiveQuota || (maxAuto > 0 && consecutiveRed > maxAuto)) return "pause";
  return "continue";
}

async function bumpRed(ctx, state, feedback) {
  state.build.consecutive_red += 1;
  state.build.total_red += 1;
  state.build.last_feedback = feedback;
  if (state.build.consecutive_red === 1) state.build.last_auto_hint = null; // start of a fresh red streak
  saveState(ctx, state);
  const q = ctx.policy.quotas;
  const maxAuto = q.auto_diagnose_before_pause ?? 0;
  const plan = planRed({
    consecutiveRed: state.build.consecutive_red,
    totalRed: state.build.total_red,
    maxAuto,
    consecutiveQuota: q.checkpoint_consecutive_red,
    totalQuota: q.checkpoint_total_red,
  });

  // Automatic self-repair before any human pause. The first stuck red(s) earn a
  // read-only diagnosis + ONE informed retry instead of a blind one: the hint is
  // queued into pending_hints (drained into the builder's next window) and we
  // return WITHOUT pausing. A null hint (auto_diagnose off / window failed) is not
  // fatal — we retry once more and the next red re-plans into a pause.
  if (plan === "auto") {
    const autoHint = await runDiagnostician(ctx, state, { feedback, label: `p4-diagnose-${state.build.total_red}` });
    if (autoHint) {
      state.build.pending_hints = [...(state.build.pending_hints ?? []), { source: "auto", text: autoHint }];
      state.build.last_auto_hint = autoHint;
      saveState(ctx, state);
      console.log(`[onw]   checkpoint red — auto-diagnosed (${state.build.consecutive_red}/${maxAuto}), retrying without a human pause`);
    }
    return { paused: false };
  }

  if (plan === "pause") {
    // Surface the auto-diagnosis already tried this streak (if any) so the human
    // gives a DIFFERENT root cause; else draft one now (legacy quota-trip path).
    const tried = state.build.last_auto_hint;
    const autoHint = tried ?? (await runDiagnostician(ctx, state, { feedback, label: `p4-diagnose-${state.build.total_red}` }));
    if (autoHint && !tried) {
      state.build.pending_hints = [...(state.build.pending_hints ?? []), { source: "auto", text: autoHint }];
      saveState(ctx, state);
    }
    return pauseRun(ctx, state, {
      trigger: "T1",
      kind: "checkpoint-quota",
      reason: `checkpoint quota exhausted (consecutive ${state.build.consecutive_red}/${q.checkpoint_consecutive_red}, total ${state.build.total_red}/${q.checkpoint_total_red})`,
      details: [
        ...(tried
          ? ["auto-diagnosis already tried — the retry was still RED; type a DIFFERENT root-cause:", tried, "—"]
          : autoHint
            ? ["auto-diagnosis (queued — choose retry to apply, or type your own reason to add another):", autoHint, "—"]
            : []),
        ...feedback.split("\n").slice(0, 25),
      ],
      options: [
        {
          id: "retry",
          label: tried
            ? "retry — the auto-diagnosis above already failed; the 'reason' you type is injected as a fresh human hint (give a DIFFERENT root-cause fix)"
            : autoHint
              ? "retry — an auto-diagnosed hint is already queued for the builder; just choose retry (a 'reason' you type is added alongside it)"
              : "retry — the builder continues; the 'reason' you type is injected into its next attempt as a human hint (state your root-cause fix there)",
        },
        { id: "abort", label: "abort; drop the worktree (main tree untouched)" },
      ],
    });
  }

  return { paused: false }; // "continue" — legacy blind retry until the quota trips
}

// Auto-diagnostician (the human's rubber-stamp shortcut). When the builder
// exhausts its self-fix quota WITHOUT solving the failure, the only recourse was
// a human hand-diagnosing the red log + worktree and typing a hint. This spawns
// a fresh READ-ONLY window the moment the quota trips: it investigates the
// worktree (may read any file, run tests) and returns ONE concrete hint, queued
// into pending_hints so the human only has to choose `retry` (no reason to type)
// and the builder gets the diagnosis on its next attempt. Guidance, not
// authority: the human still authorizes retry (TTY) and the driver still re-runs
// the checkpoint as evidence (a wrong hint just goes red again, with a human gate
// before every cycle — never an unbounded auto-loop). Gated by
// policy.windows.auto_diagnose (default on; set false to disable). Returns the
// hint string, or null (disabled / no worktree / window failed / invalid output).
export async function runDiagnostician(ctx, state, { feedback, label }) {
  if (ctx.policy.windows?.auto_diagnose === false) return null;
  const wtPath = state.worktree?.path;
  if (!wtPath) return null;
  let tasks = [];
  try {
    tasks = parseTasks(readFileSync(join(wtPath, "openspec", "changes", ctx.changeId, "tasks.md"), "utf8"));
  } catch {
    // best-effort context; the diagnostician can still investigate the worktree
  }
  const conventions = loadConventions(ctx);
  const directive = [
    "The builder exhausted its self-fix quota without making the checkpoint green.",
    "Diagnose the ROOT CAUSE of the repeated failure. You are READ-ONLY: read any file in the worktree and run the test suite to investigate, but change nothing.",
    'End with ONLY this JSON (no prose, no fences): {"root_cause":"...","hint":"..."}',
    "The hint must name the file(s) and the exact change for the builder's next attempt — not 'fix the test'. Never tell it to weaken or delete tests.",
  ].join("\n");
  const prompt = buildPrompt({
    brief: loadBrief(ctx.briefsDir, "diagnose"),
    files: [],
    sections: [
      ...(conventions ? [{ name: "project-conventions", content: `${CONVENTIONS_PREAMBLE}\n${conventions}` }] : []),
      { name: "failing-checkpoint", content: feedback || "(no failure tail captured)" },
      ...(tasks.length ? [{ name: "tasks", content: recitation(tasks, null) }] : []),
    ],
    directive,
  });
  const schemaPath = join(ctx.schemasDir, "diagnose-report.schema.json");
  assertPinFresh(ctx);
  const { spawnWindow } = getAdapter(ctx.policy);
  let res;
  try {
    res = await spawnWindow({
      prompt,
      cwd: wtPath,
      sandbox: "read-only",
      outputSchemaPath: null, // in-code validation (same rationale as buildWindow)
      resumeSessionId: null,
      model: ctx.policy.windows?.model ?? null,
      timeoutMs: ctx.policy.windows?.timeout_ms ?? 1_800_000,
      logPath: join(ctx.paths.windowsDir, `${label}.log`),
    });
  } catch {
    return null; // a diagnostician failure must never block the pause it precedes
  }
  const report = res.ok ? res.lastJson : null;
  const problems = report ? validate(report, readJson(schemaPath)) : ["no JSON final message"];
  appendWindowEvent(ctx, { station: "p4", label, res, schemaOk: res.ok && problems.length === 0, promptLines: prompt.split("\n").length });
  if (!report || problems.length || !report.hint) return null;
  return String(report.hint).trim() || null;
}

// A [test] task is red-by-design under test-first (it carries the FAIL leg), so
// a green-only file-attribution rule would never record its committed test
// files — yet that test file IS the deliverable for a test-only RQ (one whose
// plan maps solely to [test] tasks). Record files when the checkpoint is green
// OR the task is a [test] task. Failed [impl] attempts (red, non-test) are still
// excluded, so junk from a discarded attempt never enters implemented.files.
export function recordsImplementedFiles({ greenFiles, tag }) {
  return Boolean(greenFiles) || tag === "test";
}

// Close any open FAIL→PASS pairs against a confirmed full-green run (exit 0).
// A [test] task's red checkpoint is the FAIL leg (queued in state.build
// .pending_reds); the PASS leg must be a run where the WHOLE suite is green.
// That first full-green can arrive at three points: a per-task full-green
// checkpoint, a fix-round green, OR the end-of-P4 final full suite. Bug D's
// "progress" path advances tasks WITHOUT closing pairs (a partial-green
// checkpoint is not a valid PASS leg), so when the first full-green is a
// fix-round or the final suite, THOSE sites must close the pairs too — else the
// FAIL→PASS evidence is never recorded and P6's fail-to-pass-pairs-present gate
// fails on correct, green code (a deadlock the builder cannot fix). Idempotent:
// a no-op when nothing is pending.
function closePendingReds(ctx, state, greenRunId) {
  if (!state.build.pending_reds.length) return;
  const rqLedger = readJson(ctx.paths.rqLedger);
  attachFailToPassPairs(rqLedger, state.build.pending_reds, greenRunId);
  writeTrustArtifact(ctx, "p4", "rq-ledger", ctx.paths.rqLedger, rqLedger);
  state.build.pending_reds = [];
}

// Pure mutation (exported for regression testing): push a FAIL→PASS pair onto
// every RQ row whose plan owns the red's task, using greenRunId as the PASS leg.
export function attachFailToPassPairs(rqLedger, pendingReds, greenRunId) {
  for (const red of pendingReds ?? []) {
    for (const row of rqLedger.rows ?? []) {
      if (row.plan?.task_ids?.includes(red.task_id)) {
        row.implemented.fail_to_pass.push({ red_run_id: red.run_id, green_run_id: greenRunId });
      }
    }
  }
  return rqLedger;
}

// Human-hint channel (Option A). When the builder keeps going red WITHOUT ever
// reporting "blocked", the only pause is T1 (checkpoint/bounce quota), whose old
// retry just reset the counter and looped the same session — a human who had
// already diagnosed the failure had no way to tell the builder. Now the `reason`
// the human types at `onw decide` on a build-quota pause is queued in
// state.build.pending_hints and injected into the builder's NEXT window as an
// authoritative <human-hint>. Trust is unchanged: the human is the authority
// (TTY decide), the hint is guidance not evidence, and the driver still re-runs
// the checkpoint to verify (a wrong hint just goes red again).
export const HINT_PREAMBLE =
  "A human reviewer diagnosed this failure or story drift. Treat this as authoritative guidance for your next attempt (the driver still re-runs the checkpoint as evidence):";

// 1A weak-test self-heal (L track). Queued into the builder's next window when a
// [test] task's checkpoint was green on arrival — it produced no failing
// fast-suite assertion, so it cannot form the L-track FAIL→PASS red leg. Generic
// across projects; it points the builder at the <project-conventions> rule rather
// than hard-coding a stack.
export function weakTestLegHint(taskId) {
  return [
    `${taskId} is a [test] task but its fast-suite checkpoint was GREEN on arrival — it added no failing assertion, so it cannot form the L-track FAIL→PASS red leg.`,
    "The usual cause is an e2e-only test: Playwright never runs in the fast-suite, so an e2e test leaves the fast-suite green.",
    "Rewrite this task's test as a vitest component/unit test that asserts the concrete behavior or markup the requirement needs (see the <project-conventions> rule on visual/responsive/viewport requirements for the responsive case).",
    "The test MUST fail now (the matching implementation task has not run yet) and pass after it. Keep the Playwright test too if useful, but the vitest test is what gates.",
  ].join(" ");
}

export function renderHintContent(hints) {
  return (hints ?? []).map((h, i) => `${i + 1}. ${h?.text ?? h}`).join("\n");
}

// ③ A hint in pending_hints carries a source. A `human` hint (a reviewer's decide
// reason, or a deterministic framework rule like the weak-test-leg self-heal) is
// authoritative. An `auto` hint is a read-only diagnostician window's best-effort
// GUESS at a repeated failure — frequently wrong (it sent the us040 builder chasing
// a mobile-CSS red herring for rounds). So auto hints must NOT wear the "a human
// reviewer diagnosed this" badge that inflates their authority; they render under an
// honest, weaker preamble and ALWAYS below the human hint.
export const AUTO_HINT_PREAMBLE =
  "An AUTOMATED diagnosis of the repeated failure — a best-effort guess that may be wrong; the driver still re-runs the checkpoint as evidence. If it conflicts with the human hint above, follow the human hint.";

// Split drained hints into authoritative (human / framework) vs advisory (auto).
// Tolerant of legacy bare strings: an untagged hint defaults to `human` so an
// unknown hint is never silently downgraded to "may be wrong".
export function partitionHints(hints) {
  const human = [];
  const auto = [];
  for (const h of hints ?? []) {
    const text = h?.text ?? h;
    if (!text) continue;
    (h?.source === "auto" ? auto : human).push(text);
  }
  return { human, auto };
}

// buildPrompt sections form (fresh session): one section per non-empty source.
export function hintSections(hints) {
  const { human, auto } = partitionHints(hints);
  const out = [];
  if (human.length) out.push({ name: "human-hint", content: `${HINT_PREAMBLE}\n${renderHintContent(human)}` });
  if (auto.length) out.push({ name: "auto-diagnosis", content: `${AUTO_HINT_PREAMBLE}\n${renderHintContent(auto)}` });
  return out;
}

// Raw block form (resumed session): human hint first, then the auto-diagnosis.
export function renderHintsBlock(hints) {
  const { human, auto } = partitionHints(hints);
  let s = "";
  if (human.length) s += `<human-hint>\n${HINT_PREAMBLE}\n${renderHintContent(human)}\n</human-hint>\n\n`;
  if (auto.length) s += `<auto-diagnosis>\n${AUTO_HINT_PREAMBLE}\n${renderHintContent(auto)}\n</auto-diagnosis>\n\n`;
  return s;
}

// Drain the queued hints (clears them, mirroring how last_feedback is consumed
// once per window). Returns the hints to inject into this window.
export function drainHints(buildState) {
  const hints = buildState?.pending_hints ?? [];
  if (buildState) buildState.pending_hints = [];
  return hints;
}

// Effective P4 bounce ceiling = policy max + human-authorized grants (A1). The
// fixLoop bounce guard and the CLI both compute it here so the arithmetic is one
// source of truth. `bounces` itself is NEVER lowered — it still feeds the P4-tail
// risk re-judge (prove_bounces) and metrics; a `retry` only lifts the ceiling.
export function bounceCeiling(buildState, policy) {
  return (policy?.quotas?.bounce_max ?? 2) + (buildState?.bounce_grants ?? 0);
}

// Apply a human `retry` on a P4 build-quota (T1) pause. Centralized (called by
// bin/onw.mjs `decide` and the regression tests) so the mutation is one source of
// truth. Always resets the checkpoint counters (unchanged). On a BOUNCE-quota
// retry it additionally:
//   A1 — grants ONE more fix round by raising the ceiling (bounce_grants += 1),
//        WITHOUT touching `bounces`. Before this, retry left `bounces` above the
//        ceiling, so resume re-tripped the pre-fix-window guard forever and the
//        builder never ran a fix round (the dead loop that blocked landing).
//   A3 — makes a typed human hint AUTHORITATIVE by REPLACING any queued auto-
//        diagnoses (the machine guesses the human just reviewed and is correcting),
//        so the builder follows one voice instead of 2-3 contradictory ones.
// Checkpoint-quota keeps the old behaviour: a typed hint is appended alongside the
// (deduped, already-tried) auto hint. `reason` is "" when the human typed nothing.
export function applyBuildQuotaRetry(buildState, { kind, reason }) {
  if (!buildState) return buildState;
  buildState.consecutive_red = 0;
  buildState.total_red = 0;
  if (kind === "bounce-quota") buildState.bounce_grants = (buildState.bounce_grants ?? 0) + 1;
  const hint = (reason ?? "").trim();
  if (hint) {
    const entry = { source: "human", text: hint };
    if (kind === "bounce-quota") {
      buildState.pending_hints = [entry]; // A3: overrides queued auto-hints
      buildState.last_auto_hint = null;
    } else {
      buildState.pending_hints = [...(buildState.pending_hints ?? []), entry]; // checkpoint: append
    }
  }
  return buildState;
}

// P1: apply a T5 (low-confidence / story-drift) bounce to build state. The
// prover's machine findings (pause.details) become <verified-failures> for the
// next fix window; a human `reason` — often a --reason-file carrying the Pilot's
// concrete fix plan — becomes an authoritative <human-hint> via pending_hints,
// the SAME human→builder channel a T1-retry uses. Before this the reason was
// recorded in the ledger decision event but never reached the builder, so only
// the machine findings steered the fix (the Pilot's specific guidance was lost).
export function applyProveBounce(buildState, { details = [], reason = "" } = {}) {
  if (!buildState) return buildState;
  buildState.fix_notes.push(...(details ?? []));
  const hint = (reason ?? "").trim();
  if (hint) buildState.pending_hints = [...(buildState.pending_hints ?? []), { source: "human", text: hint }];
  buildState.bounces = (buildState.bounces ?? 0) + 1;
  return buildState;
}

// Project-conventions channel. The builder enters P4 with the build brief
// (generic) + spec⋈impact (WHAT) + the task list — but NOTHING about the
// project's stack-specific HOW: framework/test idioms invisible in the spec
// (e.g. Antd inserts a CJK space into button labels, icon buttons need an
// aria-label, testing-library queries by role+name, where i18n keys live). Left
// to discover those by trial, the builder trips the same frontend checkpoint
// quota every run. policy.project.conventions points at a target-authored file
// injected as an authoritative <project-conventions> block into EVERY build/fix
// window (re-injected each window, unlike hints which drain once — conventions
// are always relevant). Optional: unset / missing file ⇒ no block (unchanged).
export const CONVENTIONS_PREAMBLE =
  "Authoritative project conventions for THIS repo's stack — follow them as you write code and tests (they encode idioms the spec does not, e.g. component/test-framework quirks). They are not optional style notes:";

export function loadConventions(ctx) {
  const p = ctx?.policy?.project?.conventions?.path;
  if (!p || typeof p !== "string") return null;
  try {
    const txt = readFileSync(p, "utf8").trim();
    return txt || null;
  } catch {
    return null; // missing/unreadable ⇒ behave exactly as before
  }
}

// Parse the fast-test per-step verdict line (`[fast-test] steps-json: {...}`)
// out of a checkpoint's stdout. Returns the step→PASS/FAIL map, or null when the
// marker is absent — i.e. the project's test command is NOT the fast-test
// wrapper (e.g. a single `node --test`). A null map makes classifyCheckpoint
// fall back to the all-or-nothing exit-code behavior, so non-fast-test projects
// are unaffected.
export function parseStepResults(stdout) {
  const m = String(stdout ?? "").match(/^\[fast-test\] steps-json: (\{.*\})\s*$/m);
  if (!m) return null;
  try {
    const obj = JSON.parse(m[1]);
    return obj && typeof obj === "object" && !Array.isArray(obj) ? obj : null;
  } catch {
    return null;
  }
}

// Classify a non-[test] checkpoint against the previous task's step state — the
// Bug D fix. A layered plan (all [test] tasks first, then a backend [impl], then
// a frontend [impl]) used to deadlock: every intermediate [impl] ran the WHOLE
// suite, which still held later tasks' red tests, so it could never go green and
// burned the T1 quota. Now an [impl] task may advance on forward PROGRESS:
//   - green     : overall suite passed (exit 0) — the real done state.
//   - red        : it REGRESSED a previously-green tier, OR (for [impl]) made no
//                  forward progress. Burns the T1 quota as before.
//   - progress  : no tier that was green is now red, AND ≥1 red tier flipped
//                  green (for [impl]); non-impl tasks may hold steady. Advances
//                  the task WITHOUT burning quota and WITHOUT closing FAIL→PASS
//                  pairs (those need a green leg with exit 0 — only the full-green
//                  checkpoint, or the end-of-P4 final suite, closes them).
// The strong invariant is intact: the end-of-P4 final full suite and P5 still
// require the WHOLE suite green. Only the per-task gate is relaxed.
export function classifyCheckpoint({ ok, tag, steps, prevSteps }) {
  if (ok) return { state: "green" };
  if (!steps || !prevSteps) return { state: "red", reason: "no per-step baseline" };
  const failingNow = Object.keys(steps).filter((k) => steps[k] === "FAIL");
  const regressed = failingNow.filter((k) => prevSteps[k] === "PASS");
  if (regressed.length) return { state: "red", regressed, reason: "regressed previously-green tier(s)" };
  const flippedGreen = Object.keys(prevSteps).filter((k) => prevSteps[k] === "FAIL" && steps[k] === "PASS");
  if (flippedGreen.length || tag !== "impl") {
    return { state: "progress", flippedGreen, stillFailing: failingNow };
  }
  return { state: "red", stillFailing: failingNow, reason: "no forward progress" };
}

// A resume can re-enter P4 with the driver's OWN tasks.md checkbox tick left
// uncommitted: finishTask writes the tick (atomicWriteFile) and THEN commits
// (commitAll) as two steps, so a kill between them orphans the tick in the
// worktree. On the next window the path-based diff guard would flag tasks.md
// (a protected path) as builder tamper — a false T4. Detect exactly that case:
// the working tasks.md differs from HEAD ONLY by [ ]<->[x] toggles on task lines
// (same id/tag/text, no lines added/removed). If so it is the driver's own edit.
export function tasksCheckboxOnlyDiff(wtPath, relPath) {
  let work, head;
  try {
    work = readFileSync(join(wtPath, relPath), "utf8");
    head = git(wtPath, "show", `HEAD:${relPath.replaceAll("\\", "/")}`);
  } catch {
    return false;
  }
  const a = head.split(/\r?\n/);
  const b = work.split(/\r?\n/);
  if (a.length !== b.length) return false; // a line added/removed is NOT checkbox-only
  let changed = 0;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] === b[i]) continue;
    const ma = a[i].match(TASK_RX);
    const mb = b[i].match(TASK_RX);
    if (!ma || !mb) return false; // a non-task line changed
    if (ma[2] !== mb[2] || ma[3] !== mb[3] || ma[4] !== mb[4]) return false; // id/tag/text changed
    changed += 1;
  }
  return changed > 0;
}

// Commit a single path in the worktree (driver-attributed), scoped by pathspec so
// no unrelated working-tree change is swept in. Returns the new HEAD sha.
function commitOnePath(wtPath, relPath, message) {
  git(wtPath, "-c", "user.name=onw-driver", "-c", "user.email=onw-driver@local", "commit", "--no-verify", "-m", message, "--", relPath);
  return git(wtPath, "rev-parse", "HEAD").trim();
}

// Restore the clean-worktree invariant on P4 (re)entry before any builder window:
//  (1) a human T4 override (decide `continue`) — commit the whole approved delta as
//      an attributed reconcile checkpoint, then clear the flag;
//  (2) the driver's own orphaned tasks.md checkbox tick — commit tasks.md alone.
// Both are recorded in the ledger so the audit trail stays honest.
function reconcileWorktreeOnEntry(ctx, state, wt, tasksRel) {
  if (state.build?.tamper_override) {
    const ov = state.build.tamper_override;
    const sha = commitAll(wt.path, `onw(p4): human-approved reconcile (decision seq ${ov.decision_seq})`);
    ctx.ledger.append("claim", { station: "p4", kind: "tamper_override_reconcile", paths: ov.paths ?? [], decision_seq: ov.decision_seq, sha });
    console.log(`[onw]   human-approved T4 continue → committed reconcile (${sha?.slice(0, 8) ?? "no-op"})`);
    delete state.build.tamper_override;
    saveState(ctx, state);
    return;
  }
  if (tasksCheckboxOnlyDiff(wt.path, tasksRel)) {
    const sha = commitOnePath(wt.path, tasksRel, "onw(p4): reconcile driver tasks.md checkbox on resume");
    ctx.ledger.append("claim", { station: "p4", kind: "reconcile", target: tasksRel, note: "committed orphaned driver checkbox tick on resume", sha });
    console.log(`[onw]   reconciled orphaned tasks.md checkbox tick (${sha?.slice(0, 8)})`);
  }
}

function finishTask(ctx, state, wt, tasksPath, task, cp, { greenFiles }) {
  // driver-owned checkbox (K10): progress is driven by the green checkpoint
  const md = readFileSync(tasksPath, "utf8");
  const updated = md
    .split("\n")
    .map((l) => {
      const m = l.match(/^- \[ \] (T\d+(?:\.\d+)?) /);
      return m && m[1] === task.id ? l.replace("- [ ]", "- [x]") : l;
    })
    .join("\n");
  atomicWriteFile(tasksPath, updated); // tmp+rename+retry: robust to a transient Windows lock on the checked-out tasks.md

  const sha = commitAll(wt.path, `onw(p4): ${task.id} ${task.tag} — run ${cp.run_id}`);

  // attribute checkpoint + files to the RQs that planned this task
  const rqLedger = readJson(ctx.paths.rqLedger);
  let committedFiles = [];
  if (sha) {
    committedFiles = git(wt.path, "show", "--name-only", "--format=", sha)
      .split("\n")
      .filter((p) => p.trim() && !p.startsWith("openspec/"));
  }
  for (const row of rqLedger.rows) {
    if (row.plan.task_ids.includes(task.id)) {
      row.implemented.checkpoint_run_ids.push(cp.run_id);
      if (recordsImplementedFiles({ greenFiles, tag: task.tag })) {
        row.implemented.files = [...new Set([...row.implemented.files, ...committedFiles])];
      }
    }
  }
  writeTrustArtifact(ctx, "p4", "rq-ledger", ctx.paths.rqLedger, rqLedger);
  saveState(ctx, state);
}

async function fixLoop(ctx, state, wt) {
  const test = ctx.policy.project.test;
  while (state.build.fix_notes.length) {
    if (state.build.bounces > bounceCeiling(state.build, ctx.policy)) {
      // A2: diagnose ONCE per `bounces` value. This guard sits BEFORE the fix
      // window, so re-entering it on every resume/trip (e.g. before A1, when retry
      // did not lift the ceiling) re-ran the diagnostician and piled up 2-3
      // contradictory auto-hints that drowned the human hint. Mirror the
      // checkpoint path's last_auto_hint/tried dedup, keyed on the bounce count.
      const alreadyTried = state.build.last_bounce_diagnosed === state.build.bounces;
      let autoHint = null;
      if (!alreadyTried) {
        autoHint = await runDiagnostician(ctx, state, {
          feedback: state.build.last_feedback ?? state.build.fix_notes.join("\n---\n") ?? "repeated fix rounds failed",
          label: `p4-diagnose-bounce-${state.build.bounces}`,
        });
        if (autoHint) state.build.pending_hints = [...(state.build.pending_hints ?? []), { source: "auto", text: autoHint }];
        state.build.last_bounce_diagnosed = state.build.bounces; // mark tried even if null (never re-loop a failed diagnostician)
        saveState(ctx, state);
      }
      return pauseRun(ctx, state, {
        trigger: "T1",
        kind: "bounce-quota",
        reason: `bounce quota exhausted (${state.build.bounces})`,
        details: autoHint
          ? ["auto-diagnosis (queued — choose retry to apply it, or type your OWN reason to REPLACE it):", autoHint]
          : ["choose retry to allow one more fix round; a reason you type becomes the authoritative hint" + (alreadyTried ? " (replacing the queued auto-diagnosis)" : "")],
        options: [
          { id: "retry", label: "retry — allow one more fix round; a typed reason becomes the authoritative hint (replacing any queued auto-diagnosis)" },
          { id: "abort", label: "abort the run" },
        ],
      });
    }
    const notes = state.build.fix_notes.splice(0);
    const n = (state.build.fix_round = (state.build.fix_round ?? 0) + 1);
    const label = `p4-fix-${n}`;
    const directive = [
      "Fix the verified failures below. Smallest correct change; no scope expansion.",
      "Do not commit; never touch openspec/, one-n-workflow/, AGENTS.md.",
      "Reply with the build-report JSON (task_id: \"T-FIX\").",
    ].join("\n");
    const hints = drainHints(state.build);
    const hintBlock = renderHintsBlock(hints); // ③ human-hint + auto-diagnosis, distinctly labelled
    const conventions = loadConventions(ctx);
    const conventionsBlock = conventions ? `<project-conventions>\n${CONVENTIONS_PREAMBLE}\n${conventions}\n</project-conventions>\n\n` : "";
    const prompt = state.build.session_id
      ? `${conventionsBlock}${hintBlock}<verified-failures>\n${notes.join("\n---\n")}\n</verified-failures>\n\n<directive>\n${directive}\n</directive>`
      : buildPrompt({
          brief: loadBrief(ctx.briefsDir, "build"),
          files: [{ label: "artifacts/system-spec.json", content: readFileSync(ctx.paths.systemSpec, "utf8") }],
          sections: [
            ...(conventions ? [{ name: "project-conventions", content: `${CONVENTIONS_PREAMBLE}\n${conventions}` }] : []),
            ...hintSections(hints),
            { name: "verified-failures", content: notes.join("\n---\n") },
          ],
          directive,
        });
    assertPinFresh(ctx); // B2 (grill #2): per-spawn, not per-boundary
    const { spawnWindow } = getAdapter(ctx.policy);
    const res = await spawnWindow({
      prompt,
      cwd: wt.path,
      sandbox: ctx.policy.windows?.builder_sandbox ?? "workspace-write",
      outputSchemaPath: null, // same rationale as buildWindow: in-code validation only
      resumeSessionId: state.build.session_id,
      model: ctx.policy.windows?.model ?? null,
      timeoutMs: ctx.policy.windows?.timeout_ms ?? 1_800_000,
      logPath: join(ctx.paths.windowsDir, `${label}.log`),
    });
    if (res.sessionId) state.build.session_id = res.sessionId;
    saveState(ctx, state);
    appendWindowEvent(ctx, { station: "p4", label, res, schemaOk: Boolean(res.lastJson), promptLines: prompt.split("\n").length });

    const files = uncommittedFiles(wt.path);
    const guard = diffGuard(files, {
      protectedGlobs: ctx.policy.protected_globs,
      allowGlobs: ctx.policy.worktree_allow_globs,
    });
    if (guard.tamper.length) {
      return tamperPause(ctx, state, "fix window touched protected paths", guard.tamper);
    }
    for (const p of guard.outside) {
      try {
        git(wt.path, "checkout", "--", p);
      } catch {
        try {
          git(wt.path, "clean", "-f", "--", p);
        } catch {
          // best-effort revert
        }
      }
    }
    const protectedStop = protectedPathPause(ctx, state, files);
    if (protectedStop) return protectedStop;

    ctx.ledger.append("claim", {
      station: "p4",
      kind: "fix_done",
      task_id: `T-FIX-${n}`,
      by: "builder",
      session_id: state.build.session_id,
      summary: (res.lastJson?.summary ?? "").slice(0, 300),
    });
    const cp = recordRun(ctx.ledger, ctx.evidenceDir, {
      station: "p4",
      label: `checkpoint-fix-${n}`,
      argv: test.argv,
      cwd: wt.path,
      timeoutMs: test.timeout_ms,
    });
    if (cp.ok) {
      // Finding 1: a fix-round green can be the first full-green of P4; close any
      // still-open FAIL→PASS pairs here too (same reason as the final suite).
      closePendingReds(ctx, state, cp.run_id);
      appendVerdict(ctx.ledger, {
        station: "p4",
        subject_kind: "task",
        subject_id: `T-FIX-${n}`,
        verdict: "pass",
        run_ids: [cp.run_id],
      });
      state.build.consecutive_red = 0;
      commitAll(wt.path, `onw(p4): fix round ${n} green — run ${cp.run_id}`);
      saveState(ctx, state);
      return { paused: false };
    }
    appendVerdict(ctx.ledger, {
      station: "p4",
      subject_kind: "task",
      subject_id: `T-FIX-${n}`,
      verdict: "fail",
      run_ids: [cp.run_id],
    });
    const quota = await bumpRed(ctx, state, `fix checkpoint RED (run ${cp.run_id}):\n${tail(cp.stdout + "\n" + cp.stderr, 30)}`);
    if (quota.paused) return quota;
    state.build.fix_notes.push(`still red after fix round ${n}: ${tail(cp.stdout + "\n" + cp.stderr, 20)}`);
  }
  return { paused: false };
}
