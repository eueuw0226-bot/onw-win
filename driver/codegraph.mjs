// ONW2 code-graph builder (A+B+C) — blueprint P0 extension.
//
// A deterministic, RECORDED real-graph index of the target codebase, built at
// P0 alongside the baseline freeze. Both steps are external recorded runs
// (recordRun) — exactly like openspec-init and the baseline suite — so the
// driver core stays zero-dependency and P0 stays a pure-driver station (no LLM
// window).
//
//   A: official indexer (scip-typescript) -> index.scip (official SCIP format)
//   B: decode the official SCIP via the vendored protobufjs decoder
//      (tools/codegraph/decode.mjs) -> normalized, byte-stable JSON graph
//   C: the decoded graph already carries reverse adjacency (def -> refs)
//
// The indexer/decoder commands live in policy.project.codegraph (the seam:
// swap scip-typescript for any compiler-grade indexer without touching code).

import { existsSync } from "node:fs";
import { dirname } from "node:path";
import { recordRun } from "./recorder.mjs";
import { ensureDir, readJson } from "./util.mjs";

export function codegraphEnabled(ctx) {
  return ctx.policy?.project?.codegraph?.enable === true;
}

// {repo} target repo root, {ow} one-n-workflow root, {out_scip}/{out_json}
// the intermediate index and the decoded graph (both absolute, under evidence/).
function subst(argv, vars) {
  return argv.map((a) =>
    a
      .replaceAll("{repo}", vars.repo)
      .replaceAll("{ow}", vars.ow)
      .replaceAll("{out_scip}", vars.outScip)
      .replaceAll("{out_json}", vars.outJson),
  );
}

// Returns { ok, graph?, indexRun, decodeRun?, stage? }. Never throws on a tool
// failure — the caller degrades (advisory) rather than pausing the run, so a
// non-TS / missing-indexer target stays hands-off.
export function buildCodeGraph(ctx, { station = "p0", repoRoot, outScip, outJson }) {
  const cfg = ctx.policy.project.codegraph;
  ensureDir(dirname(outScip));
  ensureDir(dirname(outJson));
  const vars = { repo: repoRoot, ow: ctx.owRoot, outScip, outJson };

  const indexRun = recordRun(ctx.ledger, ctx.evidenceDir, {
    station,
    label: "codegraph-index",
    argv: subst(cfg.index.argv, vars),
    cwd: repoRoot,
    timeoutMs: cfg.index?.timeout_ms ?? 600000,
  });
  if (!indexRun.ok || !existsSync(outScip)) {
    return { ok: false, stage: "index", indexRun };
  }

  const decodeRun = recordRun(ctx.ledger, ctx.evidenceDir, {
    station,
    label: "codegraph-decode",
    argv: subst(cfg.decode.argv, vars),
    cwd: ctx.owRoot,
    timeoutMs: cfg.decode?.timeout_ms ?? 120000,
  });
  if (!decodeRun.ok || !existsSync(outJson)) {
    return { ok: false, stage: "decode", indexRun, decodeRun };
  }

  return { ok: true, indexRun, decodeRun, graph: readJson(outJson) };
}

// --- Phase 1: code-map injection into the map window ------------------------
// Turn the decoded graph into a compact "code map" the mapping agent reads
// INSTEAD OF opening files to trace RQs: one line per symbol — its definition
// site and the files that reference it (reverse edges = the "who uses X" the
// agent would otherwise grep for). Hubs first (most-referenced = most
// impactful), so a maxChars cap drops the least-connected tail, never the
// load-bearing core. Pure + deterministic → unit-testable and reproducible
// across the A/B (inject on vs off — the only consumption variable changing).
const CODEMAP_HEADER =
  "# code-map — symbol [kind] defined-at ← referenced-by (compiler-derived; use to trace RQs without opening files)";

const fwd = (p) => String(p).replaceAll("\\", "/"); // match tracked-files (git posix paths), cross-platform-stable

export function renderCodeMap(graph, { maxChars = 24000 } = {}) {
  const ranked = (graph?.symbols ?? [])
    // SCIP `local …` symbols are params/block-locals — never a cross-file impact
    // anchor, pure noise for RQ tracing. Drop them; keep everything named.
    .filter((s) => s.def?.path && !String(s.symbol ?? "").startsWith("local "))
    .map((s) => {
      const defPath = fwd(s.def.path);
      const refFiles = [...new Set((s.refs ?? []).map((r) => fwd(r.path)))].filter((p) => p !== defPath);
      return { s, defPath, refFiles, deg: refFiles.length };
    })
    .sort(
      (a, b) =>
        b.deg - a.deg ||
        a.defPath.localeCompare(b.defPath) ||
        (a.s.display_name || a.s.symbol).localeCompare(b.s.display_name || b.s.symbol),
    );
  if (!ranked.length) return null;

  const lines = [];
  let used = CODEMAP_HEADER.length;
  let dropped = 0;
  for (const { s, defPath, refFiles, deg } of ranked) {
    const name = s.display_name || s.symbol;
    const where = `${defPath}:${s.def.range?.[0] ?? 0}`;
    const refs = deg
      ? ` ← ${deg} ref${deg > 1 ? "s" : ""}: ${refFiles.slice(0, 8).join(", ")}${refFiles.length > 8 ? ", …" : ""}`
      : " (no external refs)";
    const line = `${name} [${s.kind || "symbol"}] ${where}${refs}`;
    if (used + line.length + 1 > maxChars) {
      dropped++;
      continue;
    }
    lines.push(line);
    used += line.length + 1;
  }
  if (!lines.length) return null;
  if (dropped) lines.push(`… (${dropped} more symbols omitted to fit ${maxChars} chars; least-referenced dropped first)`);
  return `${CODEMAP_HEADER}\n${lines.join("\n")}`;
}

// Section wrapper both map windows (split P2, merged P1) push when a graph is
// present and injection is enabled. Returns null → the window behaves exactly
// as before: a clean degrade for non-TS targets or a P0 that degraded to
// no-graph. The map_inject.enable flag is the A/B off-switch (build stays on).
export function codeMapSection(ctx) {
  const cg = ctx.policy?.project?.codegraph;
  if (cg?.enable !== true) return null;
  if (cg?.map_inject?.enable === false) return null;
  if (!existsSync(ctx.paths.codeGraph)) return null;
  let graph;
  try {
    graph = readJson(ctx.paths.codeGraph);
  } catch {
    return null;
  }
  const content = renderCodeMap(graph, { maxChars: cg?.map_inject?.max_chars ?? 24000 });
  return content ? { name: "code-map", content } : null;
}
