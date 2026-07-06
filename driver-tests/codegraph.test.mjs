// Code-graph (A+B+C) integration: the official scip-typescript indexer + the
// vendored protobufjs decoder produce a deterministic, real reverse-edge graph.
// Environment-coupled (needs scip-typescript on PATH); skips cleanly if absent.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { Ledger } from "../driver/ledger.mjs";
import { newKeyHex, canonicalJson, sha256Hex } from "../driver/util.mjs";
import { buildCodeGraph, codeMapSection, codegraphMcpDirective, codegraphMcpServers, prepareCodeGraphMcp, renderCodeMap } from "../driver/codegraph.mjs";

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

function writeStubCommand(dir, name, source) {
  const path = join(dir, name);
  writeFileSync(path, source, "utf8");
  return path;
}

function mkMcpCtx(dir, overrides = {}) {
  // Default status stub models a status COMMAND failure (exit 1). Override
  // `statusSource` to model `codegraph status` exiting 0 with a JSON body
  // (initialized true/false) — the real-world shape this driver must gate on.
  const status = writeStubCommand(dir, "cg-status.mjs", overrides.statusSource ?? "process.exit(1);\n");
  const init = writeStubCommand(dir, "cg-init.mjs", "console.log('initialized');\n");
  const sync = writeStubCommand(dir, "cg-sync.mjs", "console.log('synced');\n");
  const policy = {
    project: {
      codegraph: {
        enable: true,
        mode: "mcp_native",
        mcp: {
          cache_dir: ".codegraph-onw",
          tools: "explore,impact,status",
          stations: ["p2", "p1p2"],
          prepare: {
            status_argv: ["node", status],
            init_argv: ["node", init],
            sync_argv: ["node", sync],
            timeout_ms: 120000,
          },
          ...(overrides.mcp ?? {}),
        },
      },
    },
  };
  return {
    policy,
    owRoot: OW,
    repoRoot: FIXTURE,
    evidenceDir: dir,
    paths: { codeGraph: join(dir, "code-graph.json") },
    ledger: new Ledger(join(dir, "ledger.jsonl"), newKeyHex()),
  };
}

test("code-graph mcp_native: status command failure => init then sync", () => {
  const dir = mkdtempSync(join(tmpdir(), "onw-cg-mcp-"));
  const ctx = mkMcpCtx(dir); // default status stub exits 1 (command failure)
  const r = prepareCodeGraphMcp(ctx, { station: "p0", repoRoot: FIXTURE });

  assert.equal(r.ok, true);
  assert.equal(r.mode, "mcp_native");
  assert.equal(r.action, "initialized");
  assert.equal(r.cacheDir, ".codegraph-onw");
  // sync ALWAYS follows a fresh init so the new index is populated to HEAD.
  assert.deepEqual(ctx.ledger.byType("run").map((e) => e.payload.label), ["codegraph-mcp-status", "codegraph-mcp-init", "codegraph-mcp-sync"]);
});

// Regression for the codegraph-arm silent-degrade bug: `codegraph status` exits
// 0 for a never-indexed project but its body says initialized:false. The driver
// must gate on the body and run `init` (then sync) — NOT jump straight to sync,
// which fails against an un-indexed repo.
test("code-graph mcp_native: status exit 0 but initialized:false => init then sync", () => {
  const dir = mkdtempSync(join(tmpdir(), "onw-cg-mcp-"));
  const ctx = mkMcpCtx(dir, { statusSource: "console.log(JSON.stringify({ initialized: false, lastIndexed: null }));\n" });
  const r = prepareCodeGraphMcp(ctx, { station: "p0", repoRoot: FIXTURE });

  assert.equal(r.ok, true);
  assert.equal(r.action, "initialized");
  assert.deepEqual(ctx.ledger.byType("run").map((e) => e.payload.label), ["codegraph-mcp-status", "codegraph-mcp-init", "codegraph-mcp-sync"]);
});

test("code-graph mcp_native: status exit 0 and initialized:true => sync only, no init", () => {
  const dir = mkdtempSync(join(tmpdir(), "onw-cg-mcp-"));
  const ctx = mkMcpCtx(dir, { statusSource: "console.log(JSON.stringify({ initialized: true, lastIndexed: '2026-01-01T00:00:00Z' }));\n" });
  const r = prepareCodeGraphMcp(ctx, { station: "p0", repoRoot: FIXTURE });

  assert.equal(r.ok, true);
  assert.equal(r.action, "synced");
  assert.deepEqual(ctx.ledger.byType("run").map((e) => e.payload.label), ["codegraph-mcp-status", "codegraph-mcp-sync"]);
});

test("code-graph mcp_native: exposes native CodeGraph MCP only to impact discovery windows", () => {
  const dir = mkdtempSync(join(tmpdir(), "onw-cg-mcp-"));
  const ctx = mkMcpCtx(dir);

  const p2 = codegraphMcpServers(ctx, "p2");
  assert.equal(p2.length, 1);
  assert.equal(p2[0].name, "codegraph");
  assert.deepEqual(p2[0].args.slice(0, 4), ["serve", "--mcp", "--path", FIXTURE]);
  assert.equal(p2[0].env.CODEGRAPH_DIR, ".codegraph-onw");
  assert.equal(p2[0].env.CODEGRAPH_MCP_TOOLS, "explore,impact,status");
  assert.equal(codegraphMcpServers(ctx, "p4").length, 0);
  assert.match(codegraphMcpDirective(ctx), /codegraph_explore/);
});

test("code-graph mcp_native: legacy code-map injection stays off", () => {
  const dir = mkdtempSync(join(tmpdir(), "onw-cg-mcp-"));
  const ctx = mkMcpCtx(dir);
  writeFileSync(ctx.paths.codeGraph, JSON.stringify(FAKE_GRAPH), "utf8");
  assert.equal(codeMapSection(ctx), null);
});
// renderCodeMap is the Phase-1 consumption-side: graph -> compact code-map text
// injected into the map window. Pure function — no indexer needed, runs always.
const FAKE_GRAPH = {
  symbols: [
    { symbol: "add#", display_name: "add", kind: "function", def: { path: "math.ts", range: [1, 0, 3, 1] }, refs: [{ path: "calc.ts", range: [2, 0, 2, 3] }, { path: "main.ts", range: [5, 0, 5, 3] }] },
    { symbol: "mul#", display_name: "multiply", kind: "function", def: { path: "math.ts", range: [5, 0, 7, 1] }, refs: [{ path: "calc.ts", range: [3, 0, 3, 8] }] },
    { symbol: "zonk#", display_name: "zonk", kind: "function", def: { path: "z.ts", range: [0, 0, 1, 1] }, refs: [] },
  ],
};

test("renderCodeMap: hubs first, reverse refs, deterministic", () => {
  const out = renderCodeMap(FAKE_GRAPH, { maxChars: 24000 });
  // most-referenced first: add (2) before multiply (1) before zonk (0)
  const order = ["add", "multiply", "zonk"].map((n) => out.indexOf(n));
  assert.ok(order[0] >= 0 && order[0] < order[1] && order[1] < order[2], "hubs ordered first");
  // a real reverse edge surfaces in the rendered line
  assert.match(out, /add \[function\] math\.ts:1 -- 2 refs: calc\.ts, main\.ts/);
  assert.match(out, /zonk .*\(no external refs\)/);
  // self-references (def file) are not counted as reverse edges
  assert.equal(renderCodeMap(FAKE_GRAPH, { maxChars: 24000 }), out, "deterministic");
});

test("renderCodeMap: cap keeps hubs, drops the tail with a count", () => {
  // header (~112 chars) + the top hub fits in 200; the rest is dropped
  const capped = renderCodeMap(FAKE_GRAPH, { maxChars: 200 });
  assert.ok(capped.includes("add"), "top hub survives the cap");
  assert.ok(!capped.includes("zonk"), "least-referenced tail dropped");
  assert.match(capped, /more symbols omitted/);
});

test("renderCodeMap: empty / def-less graph degrades to null", () => {
  assert.equal(renderCodeMap({ symbols: [] }), null);
  assert.equal(renderCodeMap({ symbols: [{ symbol: "x#", def: null, refs: [] }] }), null);
  assert.equal(renderCodeMap(null), null);
});
