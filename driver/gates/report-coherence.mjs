// Gate: prove-report coherence.
// Old-check ancestry: family 3 — "result_status matches row states" across
// the old verification/grill tables. The prover's report must cover exactly
// the active RQ set, agree with what the driver wrote into rq-ledger, and a
// landed run must carry no unaccepted fails or misalignment.

import { check, gateResult, t5Accepted } from "./pack.mjs";

export const GATE = { id: "report-coherence", title: "prove-report 內部一致性" };

export function when(pack) {
  return pack.artifacts.proveReport.exists;
}

export function run(pack) {
  const checks = [];
  const report = pack.artifacts.proveReport.value;
  const rq = pack.artifacts.rqLedger.value;
  if (!report) {
    check(checks, "report-readable", false, pack.artifacts.proveReport.parseError ?? "unreadable");
    return gateResult(GATE.id, checks);
  }

  if (rq?.rows) {
    const active = rq.rows.filter((r) => !r.deferral).map((r) => r.rq_id);
    const judged = (report.rq_verdicts ?? []).map((v) => v.rq_id);
    const missing = active.filter((id) => !judged.includes(id));
    const extra = judged.filter((id) => !active.includes(id));
    check(checks, "covers-active-rqs", missing.length === 0, missing.length ? `unjudged: ${missing.join(", ")}` : `${active.length} RQs judged`);
    check(checks, "no-phantom-rqs", extra.length === 0, extra.length ? `judged but not active: ${extra.join(", ")}` : "");

    // rq-ledger verified rows must carry the prover's numbers, not invented ones
    const drift = [];
    for (const row of rq.rows) {
      if (!row.verified || row.verified.verdict === "pending") continue;
      const v = (report.rq_verdicts ?? []).find((x) => x.rq_id === row.rq_id);
      if (!v) continue;
      if (typeof row.verified.confidence === "number" && row.verified.confidence !== v.confidence) {
        drift.push(`${row.rq_id}: ledger ${row.verified.confidence} vs report ${v.confidence}`);
      }
    }
    check(checks, "ledger-confidence-matches-report", drift.length === 0, drift.slice(0, 5).join("; "));
  }

  const conf = report.overall_confidence;
  check(checks, "overall-confidence-sane", typeof conf === "number" && conf >= 0 && conf <= 1, `overall ${conf}`);

  if (pack.landed) {
    const t5 = t5Accepted(pack);
    const nonPass = (report.rq_verdicts ?? []).filter((v) => v.verdict !== "pass");
    check(
      checks,
      "landed-run-clean-or-t5",
      nonPass.length === 0 || t5,
      nonPass.length ? `${t5 ? "accepted via T5: " : ""}${nonPass.map((v) => `${v.rq_id}=${v.verdict}`).join(", ")}` : "all pass",
    );
    check(
      checks,
      "alignment-clean-or-t5",
      report.code_vs_story?.alignment === "aligned" || t5,
      `alignment: ${report.code_vs_story?.alignment}`,
    );
  }

  return gateResult(GATE.id, checks);
}
