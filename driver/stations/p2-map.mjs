// P2 Map — LLM window (read-only). Traces RQs onto the existing codebase,
// carries the SCOPED baseline-trust assessment (old Phase 1's judgement half),
// and is where risk scoring locks the track (B2: real S/M/L). Driver verifies
// every referenced path exists (anti-hallucination).
//
// B2 merged topology: when P1 already ran the merged frame+map window, this
// station opens NO window — the deterministic half (risk scoring, track lock,
// trust-gap stop, digest) still runs here, so "the track locks at P2" stays
// literally true in the chain for every topology.

import { join } from "node:path";
import { readJson, writeJson, readTextOr } from "../util.mjs";
import { lsFilesCapped, matchGlob } from "../worktree.mjs";
import { decideTrack, impactSurface } from "../risk.mjs";
import { codeMapSection, codegraphMcpDirective, codegraphMcpServers } from "../codegraph.mjs";
import { acceptArtifact, fileExistsInRepo, pauseRun, runWindow, runWindowsParallel, writeDigest, writeTrustArtifact } from "./common.mjs";

export async function run(ctx, state) {
  const systemSpec = readJson(ctx.paths.systemSpec);

  if (state.window_plan === "merged") {
    // impact-map was produced and accepted by P1's merged window; the S
    // economy never opens explorers (blueprint §4: S = 無探勘)
    const json = readJson(ctx.paths.impactMap);
    return finishMap(ctx, state, json, { merged: true, explorers: null });
  }

  const files = [
    { label: "artifacts/system-spec.json", content: JSON.stringify(systemSpec, null, 2) },
  ];
  for (const optional of ["specs/onw-baseline/spec-index.md", "pipeline-config.json"]) {
    const content = readTextOr(join(ctx.repoRoot, optional), "");
    if (content) files.push({ label: optional, content });
  }

  // P0's compiler-derived graph, rendered as a code-map the mapper traces RQs
  // against instead of opening files (advisory: null when no graph ⇒ today's
  // behavior). The A/B consumption lever — policy.codegraph.map_inject.enable.
  const codeMap = codeMapSection(ctx);
  const codegraphMcp = codegraphMcpDirective(ctx);
  const mcpServers = codegraphMcpServers(ctx, "p2");
  const sections = [{ name: "tracked-files", content: lsFilesCapped(ctx.repoRoot) }];
  if (codeMap) sections.push(codeMap);

  const { res, json, problems } = await runWindow(ctx, state, {
    station: "p2",
    label: `p2-map-a${state.station_attempt}`,
    briefName: "map",
    files,
    sections,
    directive: [
      `change_id: ${ctx.changeId}`,
      "Trace every RQ onto this codebase: files to modify/create/read, features, contract surfaces, tests.",
      ...(codegraphMcp ? [codegraphMcp] : []),
      ...(codeMap
        ? ["A compiler-derived code-map section is provided -- use it to trace RQs to code (definitions + who references them) before opening files; fall back to reading files only where it is silent (e.g. non-TypeScript code)."]
        : []),
      "Assess baseline trust ONLY for the regions this change touches.",
      "Estimate risk inputs honestly; they feed a deterministic risk score.",
    ].join("\n"),
    schemaFile: "impact-map.schema.json",
    sandbox: "read-only",
    cwd: ctx.repoRoot,
    mcpServers,
  });

  if (!json) {
    return { stationFail: `map window produced no schema-valid impact-map: ${problems.join("; ")}` };
  }

  const issues = checkImpactMap(ctx, systemSpec, json);
  if (issues.length) {
    return { stationFail: `impact-map rejected by driver checks: ${issues.join("; ")}` };
  }

  writeJson(ctx.paths.impactMap, json);
  acceptArtifact(ctx, {
    station: "p2",
    artifact: "impact-map",
    path: ctx.paths.impactMap,
    value: json,
    usage: res.usage,
    windowLog: join(ctx.paths.windowsDir, `p2-map-a${state.station_attempt}.log`),
  });

  // B2 探勘 (blueprint §3 P2/§10): condition-gated read-only explorers deepen
  // the trust assessment AFTER the map is accepted — they read what the map
  // says will be touched, so the marginal cost is minimal.
  const explorers = await runExplorers(ctx, state, systemSpec, json);

  return finishMap(ctx, state, json, { merged: false, explorers });
}

// --- explorers (B2) ---------------------------------------------------------

function impactedPaths(impactMap) {
  const paths = new Set();
  for (const e of impactMap.entries ?? []) {
    for (const f of e.files ?? []) paths.add(f.path);
    for (const t of e.tests ?? []) paths.add(t.path);
  }
  return [...paths];
}

// K6 size contract: the driver clips oversized returns deterministically and
// marks them truncated — an explorer cannot flood downstream context.
function clipReport(report, maxChars) {
  let truncated = false;
  const clip = (s, n) => {
    if (typeof s !== "string") return s;
    if (s.length <= n) return s;
    truncated = true;
    return `${s.slice(0, n)}…`;
  };
  const out = {
    role: report.role,
    inputs_read: report.inputs_read.slice(0, 20).map((s) => clip(s, 200)),
    findings: report.findings.slice(0, 12).map((s) => clip(s, 300)),
    trust_gaps: report.trust_gaps.slice(0, 12).map((g) => ({
      severity: g.severity,
      area: clip(g.area, 80),
      detail: clip(g.detail, 300),
    })),
    confidence: report.confidence,
  };
  if (report.inputs_read.length > 20 || report.findings.length > 12 || report.trust_gaps.length > 12) truncated = true;
  while (JSON.stringify(out).length > maxChars && out.findings.length) {
    out.findings.pop();
    truncated = true;
  }
  return { report: out, truncated };
}

async function runExplorers(ctx, state, systemSpec, impactMap) {
  const cfg = ctx.policy.explorers;
  if (!cfg?.roles) return null;
  const en = cfg.enable_when ?? {};
  const gaps = impactMap.baseline_trust?.gaps ?? [];
  const allPaths = impactedPaths(impactMap);
  const protectedHit = allPaths.some((p) => (ctx.policy.risk_protected_paths ?? []).some((g) => matchGlob(p, g)));
  // G1 (B3 grill R1): the spawn condition counts the machine-derived surface
  // (entries[]), NOT the agent's risk_inputs summary — an under-reported summary
  // must not suppress the explorers any more than it can lower the track.
  const surface = impactSurface(impactMap);
  const enabled =
    (en.min_predicted_files != null && surface.changeFiles.size >= en.min_predicted_files) ||
    (en.min_contract_count != null && surface.contracts.size >= en.min_contract_count) ||
    (en.any_trust_gap === true && gaps.length > 0) ||
    (en.any_protected_hit === true && protectedHit);
  if (!enabled) return null;

  const rqLines = systemSpec.rqs.map((r) => `${r.rq_id}: ${r.statement}`).join("\n");
  const reports = [];
  const failedRoles = [];
  // The explorers are independent, read-only, advisory windows over the same
  // workspace — nothing they do depends on another's result — so they run
  // concurrently (runWindowsParallel: spawns in parallel, ledger writes stay
  // serial). Build one spec per role that has territory in this change.
  const specs = [];
  for (const [role, globs] of Object.entries(cfg.roles)) {
    const domain = allPaths.filter((p) => globs.some((g) => matchGlob(p, g)));
    if (!domain.length) continue; // role has no territory in this change

    const slice = impactMap.entries
      .map((e) => {
        const own = [...(e.files ?? []), ...(e.tests ?? [])].filter((f) => domain.includes(f.path));
        if (!own.length) return null;
        return `${e.rq_id}: ${own.map((f) => `${f.path} (${f.action ?? "touch"})`).join(", ")}`;
      })
      .filter(Boolean)
      .join("\n");

    specs.push({
      role,
      station: "p2",
      label: `p2-explorer-${role}-a${state.station_attempt}`,
      briefName: `explorer-${role}`,
      briefsDir: ctx.rolesDir,
      sections: [
        { name: "requirements", content: rqLines },
        { name: "your-slice-of-the-impact-map", content: slice },
        { name: "trust-gaps-so-far", content: gaps.length ? gaps.map((g) => `[${g.severity}] ${g.area}: ${g.detail}`).join("\n") : "(none reported by the mapper)" },
      ],
      directive: [
        `change_id: ${ctx.changeId}`,
        `Role: ${role}. Investigate ONLY your slice (listed above) in this workspace.`,
        "Verify the impact map's claims for your slice and judge trust for those regions.",
        "Keep the whole report ≈2K tokens. Reply with the explorer-report JSON (your output schema).",
      ].join("\n"),
      schemaFile: "explorer-report.schema.json",
      sandbox: "read-only",
      cwd: ctx.repoRoot,
    });
  }

  const results = await runWindowsParallel(ctx, state, specs);
  for (let i = 0; i < specs.length; i++) {
    const { role, label } = specs[i];
    const json = results[i]?.json ?? null;
    if (!json || json.role !== role) {
      failedRoles.push(role); // advisory window: a failed explorer degrades, never kills
      continue;
    }
    const { report, truncated } = clipReport(json, cfg.max_return_chars ?? 8000);
    reports.push({ role, window_label: label, truncated, report });
  }

  if (!reports.length && !failedRoles.length) return null;
  if (reports.length) {
    writeTrustArtifact(ctx, "p2", "explorer-reports", ctx.paths.explorerReports, {
      change_id: ctx.changeId,
      reports,
    });
  }
  return { reports, failedRoles };
}

// Anti-hallucination + coverage checks — shared with the merged P1 window so
// both topologies reject exactly the same maps.
export function checkImpactMap(ctx, systemSpec, json) {
  const issues = [];
  if (json.change_id !== ctx.changeId) issues.push(`change_id mismatch: ${json.change_id}`);
  const specRqs = new Set(systemSpec.rqs.map((r) => r.rq_id));
  const mapped = new Set();
  for (const entry of json.entries) {
    mapped.add(entry.rq_id);
    if (!specRqs.has(entry.rq_id)) issues.push(`${entry.rq_id} not in system-spec`);
    for (const f of entry.files) {
      if (f.action !== "create" && !fileExistsInRepo(ctx.repoRoot, f.path)) {
        issues.push(`${entry.rq_id}: file does not exist: ${f.path}`);
      }
    }
    for (const t of entry.tests) {
      if (t.action === "modify" && !fileExistsInRepo(ctx.repoRoot, t.path)) {
        issues.push(`${entry.rq_id}: test file does not exist: ${t.path}`);
      }
    }
  }
  for (const rq of specRqs) {
    if (!mapped.has(rq)) issues.push(`RQ not mapped: ${rq}`);
  }
  return issues;
}

// Deterministic tail of the station: risk → track lock (blueprint §4, first
// of the three judgement points), trust-gap stop, digest.
function finishMap(ctx, state, json, { merged, explorers }) {
  const explorerGapList = (explorers?.reports ?? []).flatMap((r) =>
    r.report.trust_gaps.map((g) => ({ ...g, source: `explorer-${r.role}` })),
  );
  const explorerGaps = explorers ? explorerGapList.filter((g) => g.severity === "block").length : null;

  const risk = decideTrack({ impactMap: json, policy: ctx.policy, currentTrack: state.track, explorerGaps });
  writeTrustArtifact(ctx, "p2", "risk", ctx.paths.risk, risk);
  ctx.ledger.append("risk", { station: "p2", inputs: risk.inputs, score: risk.score, computed_track: risk.computed_track });
  ctx.ledger.append("track", { track: risk.track, forced: risk.forced_track !== null, stage: "p2-initial" });
  state.track = risk.track;

  // trust-gap stop: the mapper's block gaps AND the explorers' block gaps
  // both count — the explorers exist exactly to find what the mapper missed
  const blockGaps = [
    ...json.baseline_trust.gaps.filter((g) => g.severity === "block").map((g) => `${g.area}: ${g.detail}`),
    ...explorerGapList.filter((g) => g.severity === "block").map((g) => `[${g.source}] ${g.area}: ${g.detail}`),
  ];
  if (blockGaps.length) {
    return pauseRun(ctx, state, {
      trigger: "T1",
      kind: "trust-gap",
      reason: "scoped baseline trust has blocking gaps — the ground under this change is not trustworthy",
      details: blockGaps,
      options: [
        { id: "retry", label: "re-run P2 after fixing the baseline manually" },
        { id: "abort", label: "abort the run" },
      ],
    });
  }

  writeDigest(ctx, "p2", {
    station: "p2",
    change_id: ctx.changeId,
    status: "ok",
    decisions: [
      `track locked: ${risk.track} (computed ${risk.computed_track}, score ${risk.score}${risk.forced_track ? `, forced ${risk.forced_track}` : ""})`,
      merged ? "no window: impact-map came from P1's merged frame+map window" : `${json.entries.length} RQ impact entries`,
      ...(explorers
        ? [`explorers: ${explorers.reports.map((r) => r.role).join(", ") || "(none matched)"}${explorers.failedRoles.length ? `; failed: ${explorers.failedRoles.join(", ")}` : ""}`]
        : []),
    ],
    open_items: [],
    risk_flags: [
      ...risk.inputs.protected_path_hits.map((p) => `protected path in impact: ${p}`),
      ...json.baseline_trust.gaps.filter((g) => g.severity === "warn").map((g) => `trust gap: ${g.area} — ${g.detail}`),
      ...explorerGapList.filter((g) => g.severity === "warn").map((g) => `[${g.source}] ${g.area}: ${g.detail}`),
      ...(explorers?.failedRoles ?? []).map((r) => `explorer-${r} window failed (advisory; run continued)`),
    ],
    metrics: { risk_score: risk.score, predicted_diff_lines: risk.inputs.predicted_diff_lines },
  });

  return { advance: true };
}
