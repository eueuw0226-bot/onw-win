// Gate: pause/decision closure.
// Old-check ancestry: family 6 — every skip/deferral/exception needed an
// approval row in a forgeable JSONL (G3). Here the channel itself is the
// control (TTY-only `onw decide`, HMAC chain); this gate audits the protocol:
// pauses get decisions, triggers match, T5-accepts carry reasons, blocking
// questions and red baselines never slide through undecided.

import { check, gateResult, skip } from "./pack.mjs";

export const GATE = { id: "decisions", title: "暫停/決策閉合" };

export function when() {
  return true;
}

export function run(pack) {
  const checks = [];
  const pauses = pack.events.filter((e) => e.type === "pause");
  const decisions = pack.events.filter((e) => e.type === "decision");

  // every pause is followed by a decision (the currently-open pause of a
  // paused-but-alive run is the one legitimate exception)
  const unresolved = pauses.filter((p) => !decisions.some((d) => d.seq > p.seq));
  const pausedNow = !pack.landed && pack.state?.run_status === "paused";
  check(
    checks,
    "pauses-resolved",
    unresolved.length === 0 || (pausedNow && unresolved.length === 1),
    unresolved.length
      ? pausedNow
        ? `1 open pause (run is paused — legitimate)`
        : `undecided pauses at seq: ${unresolved.map((p) => p.seq).join(", ")}`
      : `${pauses.length} pauses, all decided`,
  );

  // the first decision after a pause must answer that pause's trigger
  const mismatched = [];
  for (const p of pauses) {
    const d = decisions.find((x) => x.seq > p.seq);
    if (d && d.payload.trigger !== p.payload.trigger) {
      mismatched.push(`pause seq${p.seq} (${p.payload.trigger}) answered by ${d.payload.trigger}`);
    }
  }
  check(checks, "decision-trigger-matches-pause", mismatched.length === 0, mismatched.join("; "));

  // B2 (protocol 3): the decision must also carry the pause's structured kind
  // — a decision claiming a different kind than the pause it answers is how a
  // forged "approval" would smuggle past kind-matching gates.
  if (pack.protocol >= 3) {
    const kindMismatch = [];
    for (const p of pauses) {
      const d = decisions.find((x) => x.seq > p.seq);
      if (d && (d.payload.pause_kind ?? null) !== (p.payload.pause_kind ?? null)) {
        kindMismatch.push(`pause seq${p.seq} (${p.payload.pause_kind}) answered as "${d.payload.pause_kind}"`);
      }
    }
    check(checks, "decision-kind-matches-pause", kindMismatch.length === 0, kindMismatch.join("; "));
  } else {
    skip(checks, "decision-kind-matches-pause", `protocol ${pack.protocol} evidence (pre-B2 era)`);
  }

  const nonTty = decisions.filter((d) => d.payload.decided_via !== "tty");
  check(
    checks,
    "decisions-via-tty",
    nonTty.length === 0,
    nonTty.length ? `non-TTY decisions at seq: ${nonTty.map((d) => d.seq).join(", ")}` : `${decisions.length} decisions`,
  );

  const t5NoReason = decisions.filter(
    (d) => d.payload.trigger === "T5" && d.payload.choice === "accept" && !String(d.payload.reason ?? "").trim(),
  );
  check(checks, "t5-accept-has-reason", t5NoReason.length === 0, t5NoReason.length ? `seq: ${t5NoReason.map((d) => d.seq).join(", ")}` : "");

  // blocking open questions must have produced a T3 decision
  const spec = pack.artifacts.systemSpec.value;
  const blocking = (spec?.open_questions ?? []).filter((q) => q.severity === "blocking");
  if (blocking.length) {
    const t3 = decisions.filter((d) => d.payload.trigger === "T3");
    check(
      checks,
      "blocking-questions-decided",
      t3.length > 0,
      t3.length ? `${blocking.length} blocking OQs, ${t3.length} T3 decision(s)` : `${blocking.length} blocking OQs but no T3 decision`,
    );
  }

  // a red baseline must never slide through without a human T1 decision
  const baseline = [...pack.runMap.values()].find((r) => r.label === "baseline-fullsuite");
  if (baseline && baseline.exit_code !== 0) {
    const t1After = decisions.some((d) => d.payload.trigger === "T1" && d.seq > baseline.seq);
    check(checks, "red-baseline-explicitly-accepted", t1After, "baseline was red and no T1 decision followed");
  }

  return gateResult(GATE.id, checks);
}
