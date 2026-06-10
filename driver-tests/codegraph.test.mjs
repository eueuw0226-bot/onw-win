// Code-graph (A+B+C) integration: the official scip-typescript indexer + the
// vendored protobufjs decoder produce a deterministic, real reverse-edge graph.
// Environment-coupled (needs scip-typescript on PATH); skips cleanly if absent.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { Ledger } from "../driver/ledger.mjs";
import { newKeyHex, canonicalJson, sha256Hex } from "../driver/util.mjs";
import { buildCodeGraph } from "../driver/codegraph.mjs";

const OW = join(dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURE = join(OW, "tools", "codegraph", "fixture");

function scipAvailable() {
  const sp = process.platform === "win32"
    ? spawnSync("cmd", ["/c", "scip-typescript", "--version"], { encoding: "utf8" })
    : spawnSync("scip-typescript", ["--version"], { encoding: "utf8" });
  return sp.status === 0;
}
const SKIP = scipAvailable() ? false : "scip-typescript not installed";

function mkCtx(dir) {
  const policy = {
    project: {
      codegraph: {
        enable: true,
        index: { argv: ["scip-typescript", "index", "--cwd", "{repo}", "--output", "{out_scip}", "--no-progress-bar", "--infer-tsconfig"], timeout_ms: 600000 },
        decode: { argv: ["node", "{ow}/tools/codegraph/decode.mjs", "{out_scip}", "{out_json}"], timeout_ms: 120000 },
      },
    },
  };
  return { policy, owRoot: OW, evidenceDir: dir, ledger: new Ledger(join(dir, "ledger.jsonl"), newKeyHex()) };
}

function build(dir) {
  return buildCodeGraph(mkCtx(dir), {
    station: "p0",
    repoRoot: FIXTURE,
    outScip: join(dir, "index.scip"),
    outJson: join(dir, "code-graph.json"),
  });
}

test("code-graph: official index decodes to a real reverse-edge graph", { skip: SKIP }, () => {
  const dir = mkdtempSync(join(tmpdir(), "onw-cg-"));
  const ctx = mkCtx(dir);
  const r = buildCodeGraph(ctx, { station: "p0", repoRoot: FIXTURE, outScip: join(dir, "index.scip"), outJson: join(dir, "code-graph.json") });

  assert.ok(r.ok, `build failed at stage ${r.stage}`);
  assert.ok(r.graph.stats.symbols > 0, "graph has symbols");
  assert.ok(r.graph.stats.references > 0, "graph has references");

  // both steps are RECORDED runs (run_id-backed evidence, P0 discipline)
  const runs = ctx.ledger.byType("run").map((e) => e.payload.label);
  assert.equal(runs.filter((l) => l === "codegraph-index").length, 1, "one index run");
  assert.equal(runs.filter((l) => l === "codegraph-decode").length, 1, "one decode run");

  // the real graph value: a reverse edge across files. `add` is defined in
  // math.ts and referenced from calculator.ts — the edge a flat file list
  // cannot give you.
  const add = r.graph.symbols.find((s) => s.display_name === "add" && s.def);
  assert.ok(add, "add() definition present");
  assert.ok(add.def.path.includes("math"), "add defined in math.ts");
  assert.ok(add.refs.some((rf) => rf.path.includes("calculator")), "add referenced from calculator.ts");
});

test("code-graph: decode is deterministic (byte-stable across rebuilds)", { skip: SKIP }, () => {
  const r1 = build(mkdtempSync(join(tmpdir(), "onw-cg-")));
  const r2 = build(mkdtempSync(join(tmpdir(), "onw-cg-")));
  assert.ok(r1.ok && r2.ok, "both builds ok");
  assert.equal(
    sha256Hex(canonicalJson(r1.graph)),
    sha256Hex(canonicalJson(r2.graph)),
    "same source => byte-identical graph (ledger-chain safe)",
  );
});
