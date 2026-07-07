// provision() reset guard (DB-agnostic): before running a db.steps sequence that
// may WIPE the DB, the copied .env's DATABASE_URL must contain a disposable-DB
// marker or provision blocks (advisory, non-gating). Verifies ok / unsafe /
// disabled / unverified WITHOUT a real DB — db.steps and servers are empty so
// provision returns as soon as the guard decides. Mirrors provision-topology.test.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { Ledger } from "../driver/ledger.mjs";
import { newKeyHex } from "../driver/util.mjs";
import { provision, teardown, checkResetGuard } from "../driver/provision.mjs";

const OW = join(dirname(fileURLToPath(import.meta.url)), "..");

// repoRoot and worktree are DISTINCT dirs; the .env lives in the worktree (as it
// would after copyEnvFiles), and repoRoot has none so copyEnvFiles is a no-op.
function scaffold(dbUrl) {
  const repo = mkdtempSync(join(tmpdir(), "onw-guard-repo-"));
  const wt = mkdtempSync(join(tmpdir(), "onw-guard-wt-"));
  if (dbUrl != null) {
    mkdirSync(join(wt, "src", "backend"), { recursive: true });
    writeFileSync(join(wt, "src", "backend", ".env"), `DATABASE_URL=${dbUrl}\n`, "utf8");
  }
  return { repo, wt };
}

function mkCtx(repo, provisionCfg) {
  return {
    policy: { project: { e2e: { provision: provisionCfg } } },
    repoRoot: repo,
    owRoot: OW,
    evidenceDir: join(repo, "evidence"),
    paths: { artifactsDir: join(repo, "artifacts") },
    ledger: new Ledger(join(repo, "ledger.jsonl"), newKeyHex()),
  };
}

const baseCfg = (dbCfg) => ({ enable: true, env_files: ["src/backend/.env"], servers: [], db: dbCfg });

async function run(repo, wt, cfg) {
  const ctx = mkCtx(repo, cfg);
  const wtObj = { path: wt };
  let res;
  try {
    res = await provision(ctx, { track: "L" }, wtObj);
  } finally {
    if (res) teardown(ctx, wtObj, res.handles);
  }
  const report = JSON.parse(readFileSync(res.reportPath, "utf8"));
  return { res, report };
}

test("reset guard: prod-looking DATABASE_URL is refused (advisory block, never wipes)", async () => {
  const { repo, wt } = scaffold("postgresql://u:p@db.internal:5432/rms_prod");
  const { res, report } = await run(repo, wt, baseCfg({ reset_guard: ["e2e", "test"], steps: [] }));
  assert.equal(res.ready, false); // advisory block — non-gating, but db.steps never run
  assert.equal(report.db.reset_guard, "unsafe");
  assert.match(res.blocked_reason, /reset guard/i);
});

test("reset guard: e2e-marked DATABASE_URL is allowed → ready", async () => {
  const { repo, wt } = scaffold("postgresql://u:p@localhost:5432/rms_e2e");
  const { res, report } = await run(repo, wt, baseCfg({ reset_guard: ["e2e", "test"], steps: [] }));
  assert.equal(res.ready, true);
  assert.equal(report.db.reset_guard, "ok");
});

test("reset guard: absent reset_guard disables the check (proceeds even on a prod URL)", async () => {
  const { repo, wt } = scaffold("postgresql://u:p@db.internal:5432/rms_prod");
  const { res, report } = await run(repo, wt, baseCfg({ steps: [] }));
  assert.equal(res.ready, true);
  assert.equal(report.db.reset_guard, "disabled");
});

test("reset guard: guard on but no DATABASE_URL found → unverified, proceeds", async () => {
  const { repo, wt } = scaffold(null); // no .env in the worktree
  const { res, report } = await run(repo, wt, baseCfg({ reset_guard: ["e2e", "test"], steps: [] }));
  assert.equal(res.ready, true);
  assert.equal(report.db.reset_guard, "unverified");
});

test("checkResetGuard: unit — markers matched case-insensitively and dialect-agnostically", () => {
  const wt = mkdtempSync(join(tmpdir(), "onw-guard-unit-"));
  mkdirSync(join(wt, "src", "backend"), { recursive: true });
  writeFileSync(join(wt, "src", "backend", ".env"), 'MYSQL_URL="mysql://root@localhost:3306/App_E2E"\n', "utf8");
  const envFiles = ["src/backend/.env"];
  // App_E2E contains "e2e" (case-insensitive), value is a MySQL DSN → ok
  assert.equal(checkResetGuard(wt, { env_files: envFiles, db: { reset_guard: ["e2e"] } }).state, "ok");
  // empty markers → disabled regardless of URL
  assert.equal(checkResetGuard(wt, { env_files: envFiles, db: { reset_guard: [] } }).state, "disabled");
  // marker that doesn't appear → unsafe
  assert.equal(checkResetGuard(wt, { env_files: envFiles, db: { reset_guard: ["sandbox"] } }).state, "unsafe");
});
