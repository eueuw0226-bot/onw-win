#!/usr/bin/env node
// ONW2 CLI (blueprint §5): start / status / decide / resume / render / verify-chain.
// `decide` is the ONLY channel for human decisions and it demands a real TTY —
// physically separated from any agent tool surface (agent-run shells have no TTY).

import { join, relative, resolve, isAbsolute } from "node:path";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import process from "node:process";

import { loadCtx, newRunState, saveState, loadState } from "../driver/context.mjs";
import { runLoop } from "../driver/machine.mjs";
import { verifyChain } from "../driver/ledger.mjs";
import { loadPack, runBattery, renderBattery } from "../driver/gates/index.mjs";
import { renderStatus, renderArtifact } from "../driver/render.mjs";
import { verifyFrameworkPin } from "../driver/stations/common.mjs";
import { readJson, readTextOr, canonicalPath, contextMemoryChurnOnly } from "../driver/util.mjs";
import { git, removeWorktree, staleWorktreeExists } from "../driver/worktree.mjs";
import { applyBuildQuotaRetry, applyProveBounce } from "../driver/stations/p4-build.mjs";

const argv = process.argv.slice(2);
const cmd = argv[0];

function usage() {
  console.log(`onw — ONW2 deterministic driver (B0)

usage:
  onw start <change-id> --story <file> [--mode step] [--e2e | --no-e2e]
  onw status [<change-id>]
  onw decide <change-id> [--reason-file <file>]   --reason-file: read the reason/hint from a file (multi-line safe; no TTY paste)
  onw resume <change-id>
  onw render <change-id> <artifact>     artifacts: system-spec|impact-map|risk|rq-ledger|preflight|metrics|prove-report
  onw verify-chain <change-id>
  onw audit <change-id>                 offline gate battery over the evidence dir
`);
}

function repoRoot() {
  const root = process.cwd();
  if (!existsSync(join(root, "one-n-workflow", "policy.json"))) {
    console.error("onw: run from the target project root (one-n-workflow/policy.json not found)");
    process.exit(2);
  }
  // Canonicalize the cwd so every subcommand (start/resume/decide/status) maps
  // the SAME directory to ONE per-run HMAC key, regardless of how each shell
  // spelled the path (D:\rms vs D:\RMS). Without this, an agent-driven driver
  // and a human TTY `decide` sign one chain with two keys → false T4 tamper.
  return canonicalPath(root);
}

function flag(name) {
  const i = argv.indexOf(name);
  return i === -1 ? null : argv[i + 1];
}

function exitFor(state) {
  if (state.run_status === "landed") return 0;
  if (state.run_status === "paused") return 3;
  return 1;
}

function printOutcome(ctx, state) {
  console.log("");
  console.log(renderStatus(ctx, state));
  if (state.run_status === "paused") {
    console.log(`\npause report: ${ctx.paths.pauseReport}`);
  }
  if (state.run_status === "landed") {
    console.log(`\nland report: ${ctx.paths.landReport}`);
    console.log(`metrics:     ${ctx.paths.metrics}`);
  }
}

async function main() {
  switch (cmd) {
    case "start": {
      const changeId = argv[1];
      const storyArg = flag("--story");
      if (!changeId || !storyArg) {
        usage();
        process.exit(2);
      }
      const root = repoRoot();
      const story = isAbsolute(storyArg) ? relative(root, storyArg) : storyArg;
      if (!existsSync(resolve(root, story))) {
        console.error(`onw: story file not found: ${story}`);
        process.exit(2);
      }
      const dirty = git(root, "status", "--porcelain").trim();
      if (dirty) {
        const churn = contextMemoryChurnOnly(dirty);
        if (churn) {
          // ④: the tree is dirty ONLY with context-memory tool files. Guide to a
          // one-time root fix (untrack + gitignore) instead of the per-run
          // `--skip-worktree` band-aid. Still strict — ONW will not start dirty.
          console.error("onw: working tree is dirty only with context-memory tool files:");
          console.error(churn.map((p) => "    " + p).join("\n"));
          console.error("These are local, constantly-rewritten tool files that should be gitignored + untracked (not committed).");
          console.error("One-time root fix (do this once per clone; keeps shared config/schema/handoff tracked):");
          console.error("  git rm --cached " + churn.join(" "));
          console.error("  # add the local files under .context-memory/ to .gitignore (events.sqlite, state.yaml, history.md, metadata.json, *.lock, *.tmp), then commit");
          console.error("This is cleaner than `git update-index --skip-worktree` (per-clone, per-file, and easy to forget).");
        } else {
          console.error("onw: working tree must be clean at start (the driver commits per station and attributes every change). Commit or stash first.");
          console.error(dirty.split("\n").slice(0, 10).join("\n"));
        }
        process.exit(2);
      }
      const ctx = loadCtx(root, changeId);
      const existing = loadState(ctx);
      if (existing) {
        console.error(`onw: run-state already exists for ${changeId} (${existing.run_status}). Use: onw resume ${changeId}`);
        process.exit(2);
      }
      // A fresh start (no run-state) must not inherit a worktree left by a
      // prior, dead run of the same change-id — P4 would adopt its already-[x]
      // tasks.md, skip every build window, and record zero checkpoint evidence
      // in this run's fresh ledger → P5's FAIL→PASS audit fails on correct code
      // with no recovery. removeWorktree is idempotent (no-op if nothing exists).
      if (staleWorktreeExists(root, changeId)) {
        console.error(`[onw] removing a stale worktree/branch from a prior run of ${changeId} (a fresh start owns a fresh worktree)`);
        removeWorktree(root, changeId, { deleteBranch: true, nodeModules: ctx.policy.worktree_provision?.node_modules ?? [] });
      }
      const state = newRunState(ctx, story);
      if (flag("--mode") === "step") state.mode = "step";
      // P2: per-run e2e override for P5's advisory tier (mirrors --mode).
      //   --no-e2e forces OFF, --e2e forces ON; absent ⇒ policy.project.e2e.enable.
      // Read by BOTH p3-plan (don't author e2e-only tasks) and p5-prove (skip run),
      // via e2eEnabledForRun(state, policy) in util.mjs.
      if (argv.includes("--no-e2e")) state.e2eOverride = false;
      else if (argv.includes("--e2e")) state.e2eOverride = true;
      saveState(ctx, state);
      console.log(`[onw] start ${changeId} (track: forced ${ctx.policy.tracks?.forced ?? "—"}, mode: ${state.mode ?? "auto"})`);
      await runLoop(ctx, state);
      printOutcome(ctx, state);
      process.exit(exitFor(state));
      break;
    }

    case "resume": {
      const changeId = argv[1];
      if (!changeId) {
        usage();
        process.exit(2);
      }
      const root = repoRoot();
      const ctx = loadCtx(root, changeId, { createKey: false });
      if (!ctx.key) {
        console.error("onw: no run key for this change on this machine — resume must run where the driver started");
        process.exit(2);
      }
      const state = loadState(ctx);
      if (!state) {
        console.error(`onw: no run-state for ${changeId}`);
        process.exit(2);
      }
      if (state.run_status === "landed") {
        console.log("already landed.");
        process.exit(0);
      }
      if (state.run_status === "failed") {
        console.error("run is aborted/failed — start a fresh change-id if you want to retry.");
        process.exit(1);
      }
      if (state.pause) {
        console.error(`run is paused [${state.pause.trigger}] — decide first: onw decide ${changeId}`);
        process.exit(3);
      }
      console.log(`[onw] resume ${changeId} at ${state.station}`);
      await runLoop(ctx, state);
      printOutcome(ctx, state);
      process.exit(exitFor(state));
      break;
    }

    case "status": {
      const root = repoRoot();
      const evRoot = join(root, "one-n-workflow", "evidence");
      const ids = argv[1] ? [argv[1]] : existsSync(evRoot) ? readdirSync(evRoot) : [];
      let shown = 0;
      for (const id of ids) {
        const ctx = loadCtx(root, id, { createKey: false });
        const state = loadState(ctx);
        if (!state) continue;
        console.log(renderStatus(ctx, state));
        console.log("");
        shown += 1;
      }
      if (!shown) console.log("no runs found.");
      break;
    }

    case "decide": {
      const changeId = argv[1];
      if (!changeId) {
        usage();
        process.exit(2);
      }
      if (!process.stdin.isTTY || !process.stdout.isTTY) {
        console.error("onw decide requires an interactive TTY — this channel is reserved for humans.");
        process.exit(2);
      }
      const root = repoRoot();
      const ctx = loadCtx(root, changeId, { createKey: false });
      if (!ctx.key) {
        console.error("onw: no run key for this change on this machine.");
        process.exit(2);
      }
      const state = loadState(ctx);
      if (!state?.pause) {
        console.error("nothing to decide — run is not paused.");
        process.exit(2);
      }
      const pause = state.pause;
      console.log(readTextOr(ctx.paths.pauseReport, "(pause report missing)"));
      // L-track gates carry a dedicated ≤200-line approval brief — the human's
      // decision input the blueprint promises (§3 P3). Print it inline.
      if (pause.data?.approval_brief) {
        console.log("");
        console.log(readTextOr(pause.data.approval_brief, "(approval brief missing)"));
      }
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      const validIds = pause.options.map((o) => o.id);
      let choice = "";
      while (!validIds.includes(choice)) {
        choice = (await rl.question(`choice [${validIds.join("/")}]: `)).trim();
      }
      const buildQuota = pause.trigger === "T1" && (pause.kind === "checkpoint-quota" || pause.kind === "bounce-quota");
      const reasonPrompt = buildQuota
        ? "hint for the builder's next attempt — your root-cause fix is injected into its session (optional but recommended): "
        : "reason (optional, recorded): ";
      // --reason-file: read the reason/hint from a file instead of the readline
      // prompt. readline submits on the first newline (so a multi-line pasted
      // hint truncates and the overflow lines fall through to the shell — both
      // annoying and dangerous); a file is multi-line safe. The choice above is
      // still typed interactively (human TTY authority unchanged).
      const reasonFile = flag("--reason-file");
      let reason;
      if (reasonFile) {
        try {
          reason = readFileSync(resolve(root, reasonFile), "utf8").trim();
        } catch {
          rl.close();
          console.error(`onw: --reason-file not readable: ${reasonFile}`);
          process.exit(2);
        }
        console.error(`[onw] reason read from ${reasonFile} (${reason.length} chars) — no manual paste needed`);
      } else {
        reason = (await rl.question(reasonPrompt)).trim();
      }
      if (pause.trigger === "T5" && choice === "accept" && !reason) {
        while (!reason) reason = (await rl.question("T5 accept REQUIRES a reason: ")).trim();
      }
      if (pause.trigger === "T4" && choice === "continue" && !reason) {
        while (!reason) reason = (await rl.question("T4 continue REQUIRES a reason (what did you review, why is it benign): ")).trim();
      }
      const answers = [];
      if (pause.trigger === "T3" && choice === "answer" && pause.data?.questions?.length) {
        for (const q of pause.data.questions) {
          const a = (await rl.question(`${q.id} ${q.question}\nanswer: `)).trim();
          answers.push({ question_id: q.id, question: q.question, answer: a });
        }
      }
      rl.close();

      const decision = ctx.ledger.append("decision", {
        trigger: pause.trigger,
        pause_kind: pause.kind ?? null, // B2: gates match the kind, never prose
        station: pause.station,
        choice,
        reason,
        answers,
        decided_via: "tty",
      });

      // apply mutations
      state.pause = null;
      if (choice === "abort") {
        state.run_status = "failed";
      } else {
        state.run_status = "running";
        if (pause.trigger === "T1" && choice === "retry" && state.build) {
          // Option A: a hint typed at a build-quota retry is injected into the
          // builder's NEXT window — the only human→builder channel when it loops
          // red without ever reporting "blocked". (state.build still verifies.)
          // A1: a bounce-quota retry also grants one more fix round; A3: a typed
          // reason overrides queued auto-diagnoses. See applyBuildQuotaRetry.
          applyBuildQuotaRetry(state.build, { kind: pause.kind, reason: buildQuota ? reason : "" });
        }
        if (pause.trigger === "T3" && choice === "answer") {
          state.answers = [...(state.answers ?? []), ...answers];
          // a blocked-escalation T3 just got its answer — let the builder retry
          if (state.build) state.build.blocked_count = 0;
        }
        if (pause.trigger === "T2" && choice === "approve" && pause.kind === "protected-path") {
          // B2: remember the approved paths (the same hits must not re-pause)
          // and upgrade the track — touching a protected path IS an L change.
          state.build.approved_protected_paths = [
            ...new Set([...(state.build.approved_protected_paths ?? []), ...(pause.data?.paths ?? [])]),
          ];
          if (state.track !== "L") {
            ctx.ledger.append("track", { track: "L", forced: false, stage: "p4-protected-path" });
            state.track = "L";
          }
        }
        if (pause.trigger === "T2" && choice === "approve" && reason && state.build) {
          // ①: guidance the human types when approving the plan (L-gate) or a
          // protected-path pause reaches the builder as an authoritative human-hint,
          // drained into the first P4 build window. Previously the approval reason
          // was recorded in the ledger only and the builder never saw it — same
          // dropped-channel class as the old T5-bounce reason (now applyProveBounce).
          state.build.pending_hints = [...(state.build.pending_hints ?? []), { source: "human", text: reason }];
        }
        if (pause.trigger === "T3" && choice === "approve-deferrals") {
          state.p3_deferral_approved_seq = decision.seq;
        }
        if (pause.trigger === "T5" && choice === "accept") {
          state.t5_accepted = true;
        }
        if (pause.trigger === "T4" && choice === "continue") {
          // Human reviewed the tamper diff and vouches it is benign. The decision
          // event above already records choice + reason; carry the approved paths on
          // state so P4 resume commits the delta as an attributed reconcile
          // checkpoint (see reconcileWorktreeOnEntry). Only reachable when the
          // ledger chain still verified at pause time (tamperPause gated the option).
          state.build = state.build ?? {};
          state.build.tamper_override = { paths: pause.data?.paths ?? [], decision_seq: decision.seq };
        }
        if (pause.trigger === "T5" && choice === "bounce") {
          // P1: pause.details (prover findings) → verified-failures, AND the human
          // reason (e.g. a --reason-file fix plan) → pending_hints as an authoritative
          // <human-hint>. Before this the reason never reached the builder.
          applyProveBounce(state.build, { details: pause.details, reason });
          state.station = "p4";
          state.station_attempt = 0;
        }
      }
      saveState(ctx, state);
      console.log(`decision recorded (seq ${decision.seq}).`);
      if (state.run_status === "running") console.log(`continue with: node one-n-workflow/bin/onw.mjs resume ${changeId}`);
      break;
    }

    case "render": {
      const changeId = argv[1];
      const artifact = argv[2];
      const root = repoRoot();
      const ctx = loadCtx(root, changeId, { createKey: false });
      const map = {
        "system-spec": ctx.paths.systemSpec,
        "impact-map": ctx.paths.impactMap,
        risk: ctx.paths.risk,
        "rq-ledger": ctx.paths.rqLedger,
        preflight: ctx.paths.preflight,
        metrics: ctx.paths.metrics,
        "prove-report": join(ctx.paths.artifactsDir, "prove-report.json"),
      };
      if (!map[artifact] || !existsSync(map[artifact])) {
        console.error(`onw: artifact not found: ${artifact} (have: ${Object.keys(map).filter((k) => existsSync(map[k])).join(", ")})`);
        process.exit(2);
      }
      console.log(renderArtifact(artifact, readJson(map[artifact])));
      break;
    }

    case "audit": {
      const changeId = argv[1];
      if (!changeId) {
        usage();
        process.exit(2);
      }
      const root = repoRoot();
      const ctx = loadCtx(root, changeId, { createKey: false });
      if (!existsSync(ctx.paths.ledger)) {
        console.error(`onw: no evidence ledger for ${changeId}`);
        process.exit(2);
      }
      const pack = loadPack(ctx, { mode: "audit" });
      const result = runBattery(pack);
      console.log(`audit ${changeId}`);
      console.log(renderBattery(result));
      process.exit(result.ok ? 0 : 1);
      break;
    }

    case "verify-chain": {
      const changeId = argv[1];
      const root = repoRoot();
      const ctx = loadCtx(root, changeId, { createKey: false });
      const res = verifyChain(ctx.paths.ledger, ctx.key);
      const pin = verifyFrameworkPin(ctx);
      console.log(`events: ${res.events}`);
      console.log(`chain:  ${res.ok ? "OK" : "BROKEN"}${res.hmac_checked ? " (hmac verified)" : " (NO KEY — degraded chain-only check)"}`);
      console.log(`pin:    ${pin.ok ? "OK" : `DRIFT — ${pin.reason}`}`);
      for (const p of res.problems) console.log(`  ✖ ${p}`);
      process.exit(res.ok && pin.ok ? 0 : 1);
      break;
    }

    default:
      usage();
      process.exit(cmd ? 2 : 0);
  }
}

main().catch((err) => {
  console.error(`onw: fatal: ${err?.stack ?? err}`);
  process.exit(1);
});
