// Gate: risk/track discipline.
// Old-check ancestry: family 12 — "medium/high risk ⇒ human final reviewer"
// became the track model: L ⇒ T2 standing gate, P5 blind prover for everyone.
// Checks here: risk was scored where the blueprint says (P2 initial, P4
// actual-diff re-judge), tracks only ever upgrade, L never proceeds without
// a T2 decision, and the risk artifact matches the chain's last word.

import { canonicalJson } from "../util.mjs";
import { check, gateResult, lastTrack, reached, skip } from "./pack.mjs";

export const GATE = { id: "risk", title: "風險評分與軌道紀律" };

const ORDER = { S: 0, M: 1, L: 2 };

export function when(pack) {
  return pack.artifacts.risk.exists || pack.events.some((e) => e.type === "risk");
}

export function run(pack) {
  const checks = [];
  const riskEvents = pack.events.filter((e) => e.type === "risk");
  const trackEvents = pack.events.filter((e) => e.type === "track");

  check(
    checks,
    "risk-scored-at-p2",
    riskEvents.some((e) => e.payload.station === "p2"),
    `${riskEvents.length} risk event(s)`,
  );

  // B2 (grill #5): three judgement points. P3's package re-judge exists only
  // from protocol 3 — older evidence is era-skipped.
  const planAccepted = pack.events.some((e) => e.type === "artifact_accept" && e.payload.artifact === "plan-handoff");
  if (pack.protocol >= 3) {
    if (planAccepted) {
      check(
        checks,
        "risk-rejudged-at-p3",
        riskEvents.some((e) => e.payload.station === "p3"),
        "package-size re-judgement (blueprint §4: P3 規模復判)",
      );
    } else {
      skip(checks, "risk-rejudged-at-p3", "pre-P3 evidence");
    }
  } else {
    skip(checks, "risk-rejudged-at-p3", `protocol ${pack.protocol} evidence (pre-B2 era)`);
  }

  if (reached(pack, "p5")) {
    check(
      checks,
      "risk-rejudged-at-p4",
      riskEvents.some((e) => e.payload.station === "p4"),
      "actual-diff re-judgement (blueprint §4: P4 終判)",
    );
  } else {
    skip(checks, "risk-rejudged-at-p4", "pre-P5 evidence");
  }

  // monotonic: only upgrades, never downgrades (agents must not talk the
  // run down a track)
  let monotonic = true;
  let prev = null;
  for (const e of trackEvents) {
    if (prev && ORDER[e.payload.track] < ORDER[prev]) {
      monotonic = false;
      break;
    }
    prev = e.payload.track;
  }
  check(
    checks,
    "track-only-upgrades",
    monotonic,
    trackEvents.map((e) => e.payload.track).join("→") || "no track events",
  );

  // L track demands a human T2 approval somewhere in the chain.
  // Protocol 3 (B2): match the structured pause_kind exactly — a step-mode
  // boundary T2 or a forged kind must not satisfy the standing L gate.
  // Older evidence: legacy trigger+choice matching (era rules).
  const L_GATE_KINDS = new Set(["l-gate", "track-upgrade-l", "protected-path"]);
  const finalTrack = lastTrack(pack);
  if (finalTrack === "L") {
    const t2 = pack.events.some((e) => {
      if (e.type !== "decision" || e.payload.trigger !== "T2" || e.payload.choice !== "approve") return false;
      return pack.protocol >= 3 ? L_GATE_KINDS.has(e.payload.pause_kind) : true;
    });
    check(
      checks,
      "l-track-has-t2-approval",
      t2,
      t2 ? "" : `track is L but no T2 approval decision${pack.protocol >= 3 ? " with an L-gate pause_kind" : ""} in the chain`,
    );
  }

  // the risk artifact is the chain's last word, not a stale or edited copy
  const file = pack.artifacts.risk.value;
  const last = riskEvents[riskEvents.length - 1];
  if (file && last) {
    const scoreMatch = file.score === last.payload.score;
    const inputsMatch = canonicalJson(file.inputs ?? null) === canonicalJson(last.payload.inputs ?? null);
    check(
      checks,
      "risk-file-matches-last-event",
      scoreMatch && inputsMatch,
      scoreMatch && inputsMatch ? `score ${file.score}` : `file score ${file.score} vs event ${last.payload.score}; inputs ${inputsMatch ? "match" : "DIFFER"}`,
    );

    const hits = last.payload.inputs?.protected_path_hits ?? [];
    if (hits.length) {
      check(
        checks,
        "protected-hits-imply-L",
        last.payload.computed_track === "L",
        `${hits.length} protected hit(s) ⇒ computed must be L, got ${last.payload.computed_track}`,
      );
    }
  }

  return gateResult(GATE.id, checks);
}
