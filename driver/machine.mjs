// ONW2 state machine: the deterministic conductor. Station order, integrity
// re-verification at every boundary, station retry quota, per-station main-tree
// commits, step-mode boundary stops. 100% program — no prose persuasion.

import { existsSync } from "node:fs";
import { verifyChain } from "./ledger.mjs";
import { saveState, STATIONS } from "./context.mjs";
import { git } from "./worktree.mjs";
import { pauseRun, tamperPause, verifyFrameworkPin } from "./stations/common.mjs";

import * as p0 from "./stations/p0-ground.mjs";
import * as p1 from "./stations/p1-frame.mjs";
import * as p2 from "./stations/p2-map.mjs";
import * as p3 from "./stations/p3-plan.mjs";
import * as p4 from "./stations/p4-build.mjs";
import * as p5 from "./stations/p5-prove.mjs";
import * as p6 from "./stations/p6-land.mjs";

const IMPL = { p0, p1, p2, p3, p4, p5, p6 };

export async function runLoop(ctx, state) {
  while (state.run_status === "running") {
    const station = state.station;

    // Boundary integrity: chain + framework pin (gates must not drift mid-run).
    // A not-yet-created ledger (very first boundary) is fine; a broken one is not.
    if (existsSync(ctx.paths.ledger)) {
      const chain = verifyChain(ctx.paths.ledger, ctx.key);
      if (!chain.ok) {
        tamperPause(ctx, state, `ledger chain invalid at ${station} boundary`, chain.problems.slice(0, 10));
        return state;
      }
    }
    const pin = verifyFrameworkPin(ctx);
    if (!pin.ok) {
      tamperPause(ctx, state, pin.reason);
      return state;
    }

    state.station_attempt += 1;
    ctx.ledger.append("station_start", { station, attempt: state.station_attempt });
    saveState(ctx, state);
    console.log(`[onw] ▶ ${station} (attempt ${state.station_attempt})`);

    let outcome;
    try {
      outcome = await IMPL[station].run(ctx, state);
    } catch (err) {
      // B2 (grill #2): a per-spawn pin drift is tamper evidence, not a station
      // bug — route to T4, never to the retry path (a retry would happily
      // re-spawn against the drifted framework).
      if (err?.code === "ONW_PIN_DRIFT") {
        tamperPause(ctx, state, err.message);
        return state;
      }
      outcome = { stationFail: `unhandled station error: ${err?.stack ?? err}` };
    }

    if (outcome.paused) return state;

    if (outcome.landed) {
      commitStation(ctx, `onw(p6): land ${ctx.changeId}`);
      return state;
    }

    if (outcome.goto) {
      commitStation(ctx, `onw(${station}): bounce → ${outcome.goto} — ${outcome.reason}`);
      state.station = outcome.goto;
      state.station_attempt = 0;
      saveState(ctx, state);
      continue;
    }

    if (outcome.advance) {
      console.log(`[onw] ✓ ${station} done`);
      commitStation(ctx, `onw(${station}): done ${ctx.changeId}`);
      const next = STATIONS[STATIONS.indexOf(station) + 1];
      state.station = next;
      state.station_attempt = 0;
      saveState(ctx, state);
      if (state.mode === "step" && next) {
        pauseRun(ctx, state, {
          trigger: "T2",
          kind: "step-boundary",
          reason: `step mode: boundary ${station} → ${next}`,
          options: [
            { id: "approve", label: `continue into ${next}` },
            { id: "abort", label: "abort the run" },
          ],
        });
        return state;
      }
      continue;
    }

    if (outcome.stationFail) {
      const retries = ctx.policy.quotas?.station_retry ?? 1;
      if (state.station_attempt <= retries) {
        ctx.ledger.append("claim", {
          station,
          kind: "station_retry",
          by: "driver",
          summary: String(outcome.stationFail).slice(0, 400),
        });
        saveState(ctx, state);
        continue; // re-run the station (fresh window, attempt+1)
      }
      pauseRun(ctx, state, {
        trigger: "T1",
        kind: "station-retry-exhausted",
        reason: `station ${station} failed and retry quota is exhausted`,
        details: String(outcome.stationFail).split("\n").slice(0, 20),
        options: [
          { id: "retry", label: "grant one more station attempt" },
          { id: "abort", label: "abort the run" },
        ],
      });
      return state;
    }

    throw new Error(`station ${station} returned an unknown outcome: ${JSON.stringify(outcome)}`);
  }
  return state;
}

// Per-station commit in the MAIN tree (blueprint §6.5: git history is the
// second audit surface). The tree was clean at start and the worktree lives
// under excluded .onw/, so add -A only picks up evidence/ + openspec/ writes.
function commitStation(ctx, message) {
  try {
    git(ctx.repoRoot, "add", "-A");
    const staged = git(ctx.repoRoot, "diff", "--cached", "--name-only").trim();
    if (!staged) return null;
    git(
      ctx.repoRoot,
      "-c", "user.name=onw-driver",
      "-c", "user.email=onw-driver@local",
      "commit", "-m", message, "--no-verify",
    );
    return git(ctx.repoRoot, "rev-parse", "HEAD").trim();
  } catch (err) {
    // Committing is audit-layer, not correctness-layer: never kill a run over it.
    console.error(`[onw] station commit failed: ${err}`);
    return null;
  }
}
