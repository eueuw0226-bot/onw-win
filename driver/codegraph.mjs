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
