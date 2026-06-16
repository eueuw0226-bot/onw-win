// Gate: rq-ledger single-file lifecycle consistency — the forged-ID
// adversarial surface. Old-check ancestry: family 4 (RQ coverage / no unknown
// / no duplicates, formerly spread over 4 cross-walked tables) and family 6
// (deferral closure). The single file made cross-table drift impossible by
// construction; what remains checkable is the file's own lifecycle integrity,
// stage-aware (plan → implemented → verified/grill).

import { check, gateResult, lastTrack, reached, skip, t5Accepted } from "./pack.mjs";

export const GATE = { id: "rq-ledger", title: "rq-ledger 生命週期一致性（湊 ID 防線）" };

const SAFE_REL_PATH = /^(?!\/)(?!.*\.\.)(?!.*:\/\/).+/;

export function when(pack) {
  return pack.artifacts.rqLedger.exists;
}

export function run(pack) {
  const checks = [];
  const rq = pack.artifacts.rqLedger.value;
  const spec = pack.artifacts.systemSpec.value;
  if (!rq || !Array.isArray(rq.rows)) {
    check(checks, "rows-readable", false, "rq-ledger unreadable or rows missing");
    return gateResult(GATE.id, checks);
  }

  check(checks, "rows-nonempty", rq.rows.length > 0, `${rq.rows.length} rows`);

  // exact-string duplicate detection (RQ-01 ≠ RQ-1 ≠ rq-01; the schema's
  // ^RQ-[0-9]{2}$ pattern rejects the lookalikes, this rejects the repeats)
  const ids = rq.rows.map((r) => r.rq_id);
  const dup = ids.filter((id, i) => ids.indexOf(id) !== i);
  check(checks, "no-duplicate-rq-ids", dup.length === 0, dup.length ? `duplicates: ${[...new Set(dup)].join(", ")}` : "");

  if (spec?.rqs) {
    const specIds = new Set(spec.rqs.map((r) => r.rq_id));
    const rowIds = new Set(ids);
    const missing = [...specIds].filter((id) => !rowIds.has(id));
    const unknown = [...rowIds].filter((id) => !specIds.has(id));
    check(checks, "covers-every-spec-rq", missing.length === 0, missing.length ? `unplanned: ${missing.join(", ")}` : "");
    check(checks, "no-unknown-rq-rows", unknown.length === 0, unknown.length ? `not in system-spec: ${unknown.join(", ")}` : "");
  }

  const planAccepted = pack.events.some((e) => e.type === "artifact_accept" && e.payload.artifact === "plan-handoff");
  const active = rq.rows.filter((r) => !r.deferral);

  if (planAccepted) {
    // spec_only rows (driver-flagged at P3: all [spec]/[chore] tasks) carry no
    // tests by construction — exempt them from the test_refs requirement, the
    // same exemption the fail-to-pass check already applies below. delta_files
    // and task_ids stay mandatory for every active row.
    const planGaps = active.filter(
      (r) => !(r.plan?.delta_files?.length && r.plan?.task_ids?.length && (r.spec_only || r.plan?.test_refs?.length)),
    );
    check(
      checks,
      "plan-stage-complete",
      planGaps.length === 0,
      planGaps.length ? `plan gaps: ${planGaps.map((r) => r.rq_id).join(", ")}` : `${active.length} active rows planned`,
    );
  } else {
    skip(checks, "plan-stage-complete", "pre-P3 evidence");
  }

  if (reached(pack, "p5")) {
    const implGaps = active.filter((r) => !(r.implemented?.checkpoint_run_ids?.length && r.implemented?.files?.length));
    check(
      checks,
      "implemented-stage-complete",
      implGaps.length === 0,
      implGaps.length ? `implementation gaps: ${implGaps.map((r) => r.rq_id).join(", ")}` : "",
    );
    const unsafe = active.flatMap((r) => (r.implemented?.files ?? []).filter((f) => !SAFE_REL_PATH.test(f)));
    check(
      checks,
      "implemented-paths-safe",
      unsafe.length === 0,
      unsafe.length ? `absolute/escaping/URL paths: ${unsafe.slice(0, 5).join(", ")}` : "",
    );

    // B2 (grill #3): the FAIL→PASS half of the double invariant is MANDATORY
    // on M/L — protocol 3 is when p5 started enforcing it, so older evidence
    // is era-skipped (it landed legally under its own rules), and S stays
    // best-effort by design (blueprint §3 P4).
    if (pack.protocol >= 3) {
      const track = lastTrack(pack);
      if (track === "M" || track === "L") {
        // spec/doc-only RQs (driver-flagged at P3: all [spec]/[chore] tasks, no
        // [test]/[impl]) are non-behavioral and exempt — they cannot carry a
        // FAIL→PASS pair by construction. The flag is driver-written into the
        // hash-verified artifact (not agent-gameable post-hoc); absent ⇒
        // behavioral ⇒ pair required. The exemption is narrow: spec-only rows
        // still face implemented-stage-complete, verified-stage, and grill.
        const noPairs = active.filter((r) => !r.spec_only && !(r.implemented?.fail_to_pass?.length));
        const exempt = active.filter((r) => r.spec_only && !(r.implemented?.fail_to_pass?.length));
        check(
          checks,
          "fail-to-pass-pairs-present",
          noPairs.length === 0,
          noPairs.length
            ? `${track}-track rows without a FAIL→PASS pair: ${noPairs.map((r) => r.rq_id).join(", ")}`
            : `every behavioral row carries a pair${exempt.length ? ` (${exempt.length} spec-only exempt: ${exempt.map((r) => r.rq_id).join(", ")})` : ""}`,
        );
      } else {
        skip(checks, "fail-to-pass-pairs-present", `track ${track ?? "unknown"} — FAIL→PASS is best-effort off M/L`);
      }
    } else {
      skip(checks, "fail-to-pass-pairs-present", `protocol ${pack.protocol} evidence (pre-B2 era)`);
    }
  } else {
    skip(checks, "implemented-stage-complete", "pre-P5 evidence");
  }

  if (pack.landed || reached(pack, "p6")) {
    const t5 = t5Accepted(pack);
    const threshold = pack.policy.thresholds?.prove_confidence_min ?? 0.8;
    const unverified = active.filter((r) => r.verified?.verdict !== "pass");
    check(
      checks,
      "verified-stage-pass",
      unverified.length === 0 || t5,
      unverified.length
        ? `${t5 ? "non-pass accepted via T5: " : "non-pass rows: "}${unverified.map((r) => `${r.rq_id}=${r.verified?.verdict}`).join(", ")}`
        : "all rows verified pass",
    );
    const lowConf = active.filter(
      (r) => r.verified?.verdict === "pass" && typeof r.verified?.confidence === "number" && r.verified.confidence < threshold,
    );
    check(
      checks,
      "verified-confidence-honest",
      lowConf.length === 0 || t5,
      lowConf.length ? `below ${threshold} without T5: ${lowConf.map((r) => r.rq_id).join(", ")}` : "",
    );
    const misaligned = active.filter((r) => r.grill?.alignment !== "aligned");
    check(
      checks,
      "grill-aligned",
      misaligned.length === 0 || t5,
      misaligned.length ? `${misaligned.map((r) => `${r.rq_id}=${r.grill?.alignment}`).join(", ")}` : "",
    );
  } else {
    skip(checks, "verified-stage-pass", "pre-P6 evidence");
  }

  // deferral closure: G5's structured field, now with a real decision behind it
  const deferred = rq.rows.filter((r) => r.deferral);
  if (deferred.length) {
    const bad = [];
    for (const row of deferred) {
      const seq = row.deferral.decision_event_seq;
      const ev = pack.events.find((e) => e.seq === seq);
      if (!ev || ev.type !== "decision") {
        bad.push(`${row.rq_id}: seq ${seq} is not a decision event`);
      } else if (ev.payload.choice !== "approve-deferrals") {
        bad.push(`${row.rq_id}: decision seq ${seq} is "${ev.payload.choice}", not approve-deferrals`);
      }
    }
    check(checks, "deferrals-cite-real-decisions", bad.length === 0, bad.join("; "));
  }

  return gateResult(GATE.id, checks);
}
