// B3 D1: lean projection of the framing artifacts for downstream stations.
//
// Blueprint §7: "下游收 digest 不收全文" — downstream receives a digest, not the
// full text. P3/P4 used to inject JSON.stringify(systemSpec) + JSON.stringify(
// impactMap) verbatim, which left the per-station digest mechanism vestigial
// (grill D1). This generalizes the P5 prover's praised rqDossier discipline to
// the plan/build windows: a deterministic, human-readable per-RQ view that
// joins each RQ to its impact entry, dropping JSON wrapper noise and the
// per-file `reason` narration while keeping every fact the planner/builder
// needs (statement, acceptance, story quote, files+actions, contracts,
// features, tests).
//
// It is a pointer, not a wall: the full artifacts stay on disk in the
// workspace (one-n-workflow/evidence/<change-id>/artifacts/), so a station that
// needs more can still read them. The projection just makes the COMMON path
// lean — the real token lever (the agent's own autonomous file reads) is D7's
// manifest rationing, measured separately in the B3 pilot.

const list = (xs, f = (x) => x) => (xs ?? []).map(f).filter(Boolean);

function testRef(t) {
  if (typeof t === "string") return t;
  return t?.path ?? t?.name ?? null;
}

// Returns a compact markdown-ish string. Deterministic: stable RQ order, no
// wall-clock, no Math.random — safe to inject and to fingerprint.
export function projectSpecAndImpact(systemSpec, impactMap) {
  const entryFor = (rqId) => (impactMap?.entries ?? []).find((e) => e.rq_id === rqId);

  const header = [
    `change: ${systemSpec?.change_id ?? "?"} — ${systemSpec?.title ?? ""}`.trimEnd(),
    ...(systemSpec?.non_goals?.length ? [`non-goals: ${systemSpec.non_goals.join("; ")}`] : []),
  ];
  const assumed = list(systemSpec?.open_questions, (q) =>
    q.severity === "assumable" ? `${q.id}→${q.assumption}` : null,
  );
  if (assumed.length) header.push(`assumptions: ${assumed.join("; ")}`);
  const open = list(systemSpec?.open_questions, (q) =>
    q.severity !== "assumable" ? `${q.id}: ${q.question}` : null,
  );
  if (open.length) header.push(`open questions: ${open.join(" | ")}`);
  if (impactMap?.test_infra) {
    const ti = impactMap.test_infra;
    header.push(`test-infra: ${ti.runner} — \`${ti.command}\`${ti.notes ? ` (${ti.notes})` : ""}`);
  }

  const rqBlocks = list(systemSpec?.rqs, (rq) => {
    const e = entryFor(rq.rq_id);
    const files = list(e?.files, (f) => `${f.path} (${f.action})`).join(", ") || "(none mapped)";
    return [
      `${rq.rq_id} [${rq.kind}] "${rq.user_story_quote}"`,
      `  statement: ${rq.statement}`,
      `  acceptance: ${list(rq.acceptance).join(" | ")}`,
      `  files: ${files}`,
      ...(e?.contracts?.length ? [`  contracts: ${e.contracts.join(", ")}`] : []),
      ...(e?.features?.length ? [`  features: ${e.features.join(", ")}`] : []),
      ...(list(e?.tests, testRef).length ? [`  tests: ${list(e?.tests, testRef).join(", ")}`] : []),
    ].join("\n");
  });

  return [...header, "", "## RQs (spec ⋈ impact)", "", ...rqBlocks].join("\n");
}
