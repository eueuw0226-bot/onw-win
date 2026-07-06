// ONW2 code-graph integration.
//
// Two consumption modes are supported:
// - decoded_json (legacy): scip-typescript -> index.scip -> decoded JSON graph -> prompt code-map.
// - mcp_native: CodeGraph owns its local DB; ONW records init/sync runs and exposes
//   the CodeGraph MCP server only to impact-discovery windows.

import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { recordRun, extractJson } from "./recorder.mjs";
import { ensureDir, readJson } from "./util.mjs";
import { git } from "./worktree.mjs";

const DEFAULT_CODEGRAPH_CACHE_DIR = ".codegraph-onw";
const DEFAULT_CODEGRAPH_TOOLS = "explore,impact,status";

export function codegraphEnabled(ctx) {
  return ctx.policy?.project?.codegraph?.enable === true;
}

export function codegraphMode(ctx) {
  return ctx.policy?.project?.codegraph?.mode ?? "decoded_json";
}

export function codegraphMcpEnabled(ctx) {
  return codegraphEnabled(ctx) && codegraphMode(ctx) === "mcp_native";
}

// {repo} target repo root, {ow} one-n-workflow root, {out_scip}/{out_json}
// the intermediate index and decoded graph (absolute, under evidence/).
function subst(argv, vars) {
  return argv.map((a) => substText(a, vars));
}

function substText(value, vars) {
  return String(value)
    .replaceAll("{repo}", vars.repo)
    .replaceAll("{ow}", vars.ow)
    .replaceAll("{out_scip}", vars.outScip ?? "")
    .replaceAll("{out_json}", vars.outJson ?? "")
    .replaceAll("{cache_dir}", vars.cacheDir ?? DEFAULT_CODEGRAPH_CACHE_DIR);
}

function substEnv(env, vars) {
  const out = {};
  for (const [k, v] of Object.entries(env ?? {})) out[k] = substText(v, vars);
  return out;
}

function codegraphMcpCfg(ctx) {
  return ctx.policy?.project?.codegraph?.mcp ?? {};
}

export function codegraphCacheDir(ctx) {
  const raw = codegraphMcpCfg(ctx).cache_dir ?? DEFAULT_CODEGRAPH_CACHE_DIR;
  const s = String(raw).trim() || DEFAULT_CODEGRAPH_CACHE_DIR;
  if (s.includes("/") || s.includes("\\") || s.includes("..") || isAbsolute(s)) {
    return DEFAULT_CODEGRAPH_CACHE_DIR;
  }
  return s;
}

function codegraphTools(ctx) {
  const tools = codegraphMcpCfg(ctx).tools ?? DEFAULT_CODEGRAPH_TOOLS;
  return Array.isArray(tools) ? tools.join(",") : String(tools);
}

function codegraphMcpEnv(ctx, vars) {
  const cfg = codegraphMcpCfg(ctx);
  return {
    CODEGRAPH_DIR: codegraphCacheDir(ctx),
    CODEGRAPH_MCP_TOOLS: codegraphTools(ctx),
    CODEGRAPH_NO_DAEMON: cfg.no_daemon === false ? "0" : "1",
    CODEGRAPH_TELEMETRY: "0",
    ...substEnv(cfg.env ?? {}, vars),
  };
}

function codegraphBin(ctx) {
  return codegraphMcpCfg(ctx).bin ?? "codegraph";
}

function codegraphVars(ctx, repoRoot = ctx.repoRoot) {
  return { repo: repoRoot, ow: ctx.owRoot, cacheDir: codegraphCacheDir(ctx) };
}

function ensureCodegraphCacheIgnored(repoRoot, cacheDir) {
  try {
    const gitDir = git(repoRoot, "rev-parse", "--git-common-dir").trim();
    const excludePath = isAbsolute(gitDir) ? join(gitDir, "info", "exclude") : join(repoRoot, gitDir, "info", "exclude");
    ensureDir(dirname(excludePath));
    const line = `${cacheDir}/`;
    const current = existsSync(excludePath) ? readFileSync(excludePath, "utf8") : "";
    if (!current.split("\n").includes(line)) {
      appendFileSync(excludePath, `${current.endsWith("\n") || current === "" ? "" : "\n"}${line}\n`);
    }
  } catch {
    // Non-git or locked metadata: advisory cache may show as untracked, but the run can continue.
  }
}

// Returns { ok, graph?, indexRun, decodeRun?, stage? }. Never throws on a tool
// failure; callers degrade (advisory) rather than pausing the run.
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

export function prepareCodeGraphMcp(ctx, { station = "p0", repoRoot = ctx.repoRoot } = {}) {
  const cfg = codegraphMcpCfg(ctx);
  const vars = codegraphVars(ctx, repoRoot);
  const env = codegraphMcpEnv(ctx, vars);
  const bin = codegraphBin(ctx);
  const timeoutMs = cfg.prepare?.timeout_ms ?? 600000;
  ensureCodegraphCacheIgnored(repoRoot, vars.cacheDir);

  const statusRun = recordRun(ctx.ledger, ctx.evidenceDir, {
    station,
    label: "codegraph-mcp-status",
    argv: subst(cfg.prepare?.status_argv ?? [bin, "status", "--json", "{repo}"], vars),
    cwd: repoRoot,
    timeoutMs: cfg.prepare?.status_timeout_ms ?? 120000,
    env,
  });

  // A 0 exit from `codegraph status` does NOT mean the graph is built: for a
  // project it has never indexed, status still exits 0 with a body of
  // {"initialized":false,"lastIndexed":null}. Gate on the PARSED body, not the
  // command exit code. The original `if (!statusRun.ok)` did the latter, so on a
  // fresh project it skipped `init` and ran `sync` against an un-indexed repo —
  // which fails (exit 1, empty output) and silently degrades the whole codegraph
  // arm (P2 then falls back to plain read/search). Treat "cannot confirm
  // initialized:true" (command failed, unparseable body, or initialized!==true)
  // as not-initialized and run `init` first.
  const status = statusRun.ok ? extractJson(statusRun.stdout) : null;
  const initialized = status?.initialized === true;

  let initRun = null;
  if (!initialized) {
    initRun = recordRun(ctx.ledger, ctx.evidenceDir, {
      station,
      label: "codegraph-mcp-init",
      argv: subst(cfg.prepare?.init_argv ?? [bin, "init", "{repo}"], vars),
      cwd: repoRoot,
      timeoutMs,
      env,
    });
    if (!initRun.ok) return { ok: false, mode: "mcp_native", stage: "init", statusRun, initRun, cacheDir: vars.cacheDir };
  }

  // Always sync after ensuring the project is initialized. For a fresh `init`
  // this populates/refreshes the index to the current tree; for an already
  // initialized project it is the incremental update. Either way the graph now
  // reflects the code P2 will query, and readiness (ok) is tied to the sync that
  // actually leaves a queryable index — not to init alone.
  const syncRun = recordRun(ctx.ledger, ctx.evidenceDir, {
    station,
    label: "codegraph-mcp-sync",
    argv: subst(cfg.prepare?.sync_argv ?? [bin, "sync", "--quiet", "{repo}"], vars),
    cwd: repoRoot,
    timeoutMs: cfg.prepare?.sync_timeout_ms ?? 120000,
    env,
  });
  if (!syncRun.ok) return { ok: false, mode: "mcp_native", stage: "sync", statusRun, initRun, syncRun, cacheDir: vars.cacheDir };
  return { ok: true, mode: "mcp_native", action: initRun ? "initialized" : "synced", statusRun, initRun, syncRun, cacheDir: vars.cacheDir };
}

export function codegraphMcpServer(ctx) {
  if (!codegraphMcpEnabled(ctx)) return null;
  const cfg = codegraphMcpCfg(ctx);
  const vars = codegraphVars(ctx, ctx.repoRoot);
  const bin = codegraphBin(ctx);
  const args = cfg.server?.args ?? ["serve", "--mcp", "--path", "{repo}", ...(cfg.no_watch === false ? [] : ["--no-watch"] )];
  return {
    name: cfg.server_name ?? "codegraph",
    command: cfg.server?.command ?? bin,
    args: subst(args, vars),
    env: codegraphMcpEnv(ctx, vars),
  };
}

export function codegraphMcpServers(ctx, stationKey) {
  if (!codegraphMcpEnabled(ctx)) return [];
  const cfg = codegraphMcpCfg(ctx);
  const stations = cfg.stations ?? ["p2", "p1p2"];
  if (!stations.includes(stationKey)) return [];
  const server = codegraphMcpServer(ctx);
  return server ? [server] : [];
}

export function codegraphMcpDirective(ctx) {
  if (!codegraphMcpEnabled(ctx)) return null;
  const projectPath = fwd(ctx.repoRoot);
  return [
    "CodeGraph MCP is available for impact discovery.",
    `Before finalizing impacted paths, call codegraph_explore for each RQ or affected feature area (projectPath: ${projectPath}).`,
    "Use the returned source, call paths, relationship map, and blast-radius summary to identify files, contract surfaces, and tests.",
    "Keep queries targeted; do not paste large tool output into the final JSON.",
    "If CodeGraph is unavailable or silent for a non-indexed area, fall back to tracked-files plus normal read/search.",
  ].join(" ");
}

// --- Legacy decoded-json code-map injection into the map window -------------
const CODEMAP_HEADER =
  "# code-map -- symbol [kind] defined-at -- referenced-by (compiler-derived; use to trace RQs without opening files)";

const fwd = (p) => String(p).replaceAll("\\", "/");

export function renderCodeMap(graph, { maxChars = 24000 } = {}) {
  const ranked = (graph?.symbols ?? [])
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
      ? ` -- ${deg} ref${deg > 1 ? "s" : ""}: ${refFiles.slice(0, 8).join(", ")}${refFiles.length > 8 ? ", ..." : ""}`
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
  if (dropped) lines.push(`...(${dropped} more symbols omitted to fit ${maxChars} chars; least-referenced dropped first)`);
  return `${CODEMAP_HEADER}\n${lines.join("\n")}`;
}

export function codeMapSection(ctx) {
  const cg = ctx.policy?.project?.codegraph;
  if (cg?.enable !== true) return null;
  if (codegraphMode(ctx) !== "decoded_json") return null;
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