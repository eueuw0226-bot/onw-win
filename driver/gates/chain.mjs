// Gate: ledger chain & event discipline.
// Old-check ancestry: the approval-log integrity intents (G3 made the forgery
// surface structural); plus ONW2-only invariants: ts monotonicity, pin-first,
// closed station names. Chain hash/HMAC/seq continuity itself is verifyChain's
// job — this gate re-states its result inside the battery and layers the
// event-discipline checks on top.

import { STATIONS } from "../context.mjs";
import { check, gateResult } from "./pack.mjs";

export const GATE = { id: "chain", title: "帳本鏈與事件紀律" };

export function when() {
  return true;
}

export function run(pack) {
  const checks = [];

  check(
    checks,
    "chain-verifies",
    pack.chain.ok,
    pack.chain.ok
      ? `${pack.chain.events} events${pack.chain.hmac_checked ? ", hmac verified" : ", DEGRADED chain-only (no key)"}`
      : pack.chain.problems.slice(0, 5).join("; "),
  );

  let monotonic = true;
  let prevTs = null;
  for (const e of pack.events) {
    if (prevTs && typeof e.ts === "string" && e.ts < prevTs) {
      monotonic = false;
      break;
    }
    if (typeof e.ts === "string") prevTs = e.ts;
  }
  check(checks, "ts-monotonic", monotonic, monotonic ? "" : "event timestamps go backwards (history reordered?)");

  // The framework pin must exist and precede any recorded run: gates/policy
  // were fingerprinted BEFORE any evidence was taken. (machine.mjs appends
  // station_start before the station body runs, so "pin is literally first"
  // would be wrong — measured on B0 evidence.)
  const fwPin = pack.events.find((e) => e.type === "pin" && e.payload?.scope === "one-n-workflow");
  const firstRun = pack.events.find((e) => e.type === "run");
  check(
    checks,
    "framework-pinned-before-first-run",
    Boolean(fwPin) && (!firstRun || fwPin.seq < firstRun.seq),
    fwPin ? `pin seq ${fwPin.seq}${firstRun ? `, first run seq ${firstRun.seq}` : ""}` : "no framework pin event",
  );

  // protocol 2: window-level outcomes are chain-visible (B0 backlog #1) — a
  // landed run that opened LLM stations must carry window events
  if (pack.protocol >= 2 && pack.landed) {
    const windows = pack.events.filter((e) => e.type === "window").length;
    check(checks, "windows-recorded", windows > 0, `${windows} window event(s)`);
  }

  const starts = pack.events.filter((e) => e.type === "station_start");
  const unknown = starts.filter((e) => !STATIONS.includes(e.payload?.station));
  check(
    checks,
    "stations-known",
    unknown.length === 0,
    unknown.length ? `unknown stations: ${unknown.map((e) => e.payload?.station).join(", ")}` : `${starts.length} station_start events`,
  );
  check(
    checks,
    "first-station-p0",
    starts.length === 0 || starts[0].payload?.station === "p0",
    starts.length ? `first station: ${starts[0].payload?.station}` : "no stations yet",
  );

  return gateResult(GATE.id, checks);
}
