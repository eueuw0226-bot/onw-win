// Evidence pack: the single read surface for every gate (B1, gap-analysis
// "架構決定"). Gates are pure functions over this pack — the same battery runs
// inline at P6 (pre-land self-audit) and offline via `onw audit`, so a human
// can reproduce the driver's own final judgement after the fact.
//
// Trust posture: NOTHING in the pack trusts paths recorded inside events
// (artifact_accept.path / run.log_path are absolute paths from the recording
// machine). Files are always resolved from ctx-derived locations.

import { join } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { readEvents, verifyChain } from "../ledger.mjs";
import { readJson } from "../util.mjs";

// Ledger protocol: 1 = B0 (no window events; rq-ledger/risk mutated after
// accept without re-accept; no proven-diff pin). 2 = B1 (window events;
// all-times accept invariant; proven_diff claim). 3 = B2+ (per-spawn pin
// re-verification; FAIL→PASS mandatory on M/L; structured pause_kind; real
// tracks). Gates skip checks the evidence's protocol cannot satisfy — with an
// explicit "skipped" mark, never silently: a run landed under an older era's
// rules must not fail a newer era's audit retroactively.
export const CURRENT_PROTOCOL = 3;

const ARTIFACT_FILES = {
  systemSpec: ["system-spec", "system-spec.json"],
  impactMap: ["impact-map", "impact-map.json"],
  risk: ["risk", "risk.json"],
  rqLedger: ["rq-ledger", "rq-ledger.json"],
  proveReport: ["prove-report", "prove-report.json"],
  explorerReports: ["explorer-reports", "explorer-reports.json"], // B2: conditional
};

export function loadPack(ctx, { mode = "audit", station = null } = {}) {
  const chain = verifyChain(ctx.paths.ledger, ctx.key);
  const events = readEvents(ctx.paths.ledger);

  const fwPin = events.find((e) => e.type === "pin" && e.payload?.scope === "one-n-workflow");
  const protocol = fwPin?.payload?.protocol ?? 1;

  const runMap = new Map(
    events.filter((e) => e.type === "run").map((e) => [e.payload.run_id, { ...e.payload, seq: e.seq }]),
  );

  const artifacts = {};
  for (const [key, [name, file]] of Object.entries(ARTIFACT_FILES)) {
    const path = join(ctx.paths.artifactsDir, file);
    if (!existsSync(path)) {
      artifacts[key] = { name, path, exists: false, raw: null, value: null, parseError: null };
      continue;
    }
    const raw = readFileSync(path, "utf8");
    let value = null;
    let parseError = null;
    try {
      // strict whole-file parse — extractJson tolerance is for CLI stdout,
      // never for stored trust artifacts (schema-bypass fixture).
      value = JSON.parse(raw);
    } catch (err) {
      parseError = String(err);
    }
    artifacts[key] = { name, path, exists: true, raw, value, parseError };
  }

  const state = existsSync(ctx.paths.runState) ? readJson(ctx.paths.runState) : null;
  let story = null;
  if (state?.story_path) {
    const sp = join(ctx.repoRoot, state.story_path);
    if (existsSync(sp)) story = readFileSync(sp, "utf8");
  }

  return {
    ctx,
    mode,
    station,
    chain,
    events,
    protocol,
    runMap,
    artifacts,
    state,
    story,
    runsDir: join(ctx.evidenceDir, "runs"),
    landed: events.some((e) => e.type === "land"),
    policy: ctx.policy,
    changeId: ctx.changeId,
    repoRoot: ctx.repoRoot,
  };
}

// Did the run ever enter this station? (bounces make station order non-linear,
// so "reached" is membership, not position.)
export function reached(pack, station) {
  return pack.events.some((e) => e.type === "station_start" && e.payload?.station === station);
}

// A human explicitly accepted residual risk at T5 (affects verified/grill
// expectations downstream).
export function t5Accepted(pack) {
  return pack.events.some(
    (e) => e.type === "decision" && e.payload?.trigger === "T5" && e.payload?.choice === "accept",
  );
}

// The chain's last word on the track (tracks only upgrade, so the last event
// is the final track). null when the evidence has no track events yet.
export function lastTrack(pack) {
  const t = pack.events.filter((e) => e.type === "track");
  return t.length ? t[t.length - 1].payload?.track ?? null : null;
}

export function latestAccepts(pack) {
  const map = new Map();
  for (const e of pack.events) {
    if (e.type === "artifact_accept") map.set(e.payload.artifact, e);
  }
  return map;
}

// --- check helpers (shared shape for every gate) ---------------------------

export function check(checks, id, pass, detail = "") {
  checks.push({ id, pass: Boolean(pass), detail });
  return Boolean(pass);
}

export function skip(checks, id, why) {
  checks.push({ id, pass: true, skipped: true, detail: why });
}

export function gateResult(gateId, checks) {
  return { gate: gateId, ok: checks.every((c) => c.pass), checks };
}
