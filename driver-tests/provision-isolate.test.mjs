// provision() e2e-DB isolation (opt-in db.isolate). When on, provision rewrites
// the DATABASE_URL in the WORKTREE COPY of .env to a dedicated throwaway DB
// (<dev>_e2e), leaving the dev .env untouched — so there is nothing to restore and
// reset_guard then passes on the _e2e-marked URL. Verified WITHOUT a real DB:
// db.steps and servers are empty so provision returns as soon as the guard decides.
// Mirrors provision-reset-guard.test.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { Ledger } from "../driver/ledger.mjs";
import { newKeyHex } from "../driver/util.mjs";
import { provision, teardown, isolatedDbUrl } from "../driver/provision.mjs";

const OW = join(dirname(fileURLToPath(import.meta.url)), "..");

// repoRoot and worktree are DISTINCT dirs; the .env lives in the worktree (as it
// would after copyEnvFiles). repoRoot has none so copyEnvFiles is a no-op — the
// worktree .env is the thing under test.
function scaffold(dbUrl) {
  const repo = mkdtempSync(join(tmpdir(), "onw-iso-repo-"));
  const wt = mkdtempSync(join(tmpdir(), "onw-iso-wt-"));
  mkdirSync(join(wt, "src", "backend"), { recursive: true });
  writeFileSync(join(wt, "src", "backend", ".env"), `DATABASE_URL="${dbUrl}"\nPORT=3000\n`, "utf8");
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

const cfg = (dbCfg) => ({ enable: true, env_files: ["src/backend/.env"], servers: [], db: dbCfg });

async function run(repo, wt, provisionCfg) {
  const ctx = mkCtx(repo, provisionCfg);
  const wtObj = { path: wt };
  let res;
  try {
    res = await provision(ctx, { track: "L" }, wtObj);
  } finally {
    if (res) teardown(ctx, wtObj, res.handles);
  }
  const report = JSON.parse(readFileSync(res.reportPath, "utf8"));
  const envAfter = readFileSync(join(wt, "src", "backend", ".env"), "utf8");
  return { res, report, envAfter };
}

// --- unit: isolatedDbUrl ----------------------------------------------------

test("isolatedDbUrl: appends the default _e2e suffix to the db-name segment", () => {
  const r = isolatedDbUrl("postgresql://postgres:postgres@localhost:5432/goden_ledger?schema=public");
  assert.equal(r.changed, true);
  assert.equal(r.from, "goden_ledger");
  assert.equal(r.db, "goden_ledger_e2e");
  assert.equal(r.url, "postgresql://postgres:postgres@localhost:5432/goden_ledger_e2e?schema=public");
});

test("isolatedDbUrl: an explicit database name replaces the segment entirely", () => {
  const r = isolatedDbUrl("mysql://root@localhost:3306/app", { database: "app_test" });
  assert.equal(r.db, "app_test");
  assert.equal(r.url, "mysql://root@localhost:3306/app_test");
});

test("isolatedDbUrl: a non-URL DSN (SQLite file path) is left unchanged", () => {
  const r = isolatedDbUrl("file:./dev.db");
  assert.equal(r.changed, false);
  assert.equal(r.url, "file:./dev.db");
});

// --- integration: provision rewrites the worktree .env, guard flips to ok ----

test("isolate on: prod-looking dev URL is rewritten to <dev>_e2e → reset_guard ok, ready", async () => {
  const { repo, wt } = scaffold("postgresql://postgres:postgres@localhost:5432/goden_ledger?schema=public");
  const { res, report, envAfter } = await run(
    repo,
    wt,
    cfg({ isolate: true, e2e_suffix: "_e2e", reset_guard: ["e2e", "test"], steps: [] }),
  );
  // the dev name had no marker → without isolate this would be "unsafe" (blocked);
  // isolate rewrites it first, so the guard now passes and provision is ready.
  assert.equal(report.db.reset_guard, "ok");
  assert.equal(res.ready, true);
  assert.match(envAfter, /goden_ledger_e2e\?schema=public/);
  assert.deepEqual(report.db.isolated, [{ file: "src/backend/.env", from: "goden_ledger", to: "goden_ledger_e2e" }]);
});

test("isolate on: e2e_database pins the exact db name", async () => {
  const { repo, wt } = scaffold("postgresql://u:p@localhost:5432/goden_ledger");
  const { report, envAfter } = await run(
    repo,
    wt,
    cfg({ isolate: true, e2e_database: "onw_e2e", reset_guard: ["e2e", "test"], steps: [] }),
  );
  assert.match(envAfter, /localhost:5432\/onw_e2e"/); // rewritten (note the trailing quote)
  assert.equal(report.db.isolated[0].to, "onw_e2e");
});

test("isolate off: the copied .env is left as-is (legacy) → guard still judges the dev URL", async () => {
  const { repo, wt } = scaffold("postgresql://u:p@localhost:5432/goden_ledger");
  const { res, report, envAfter } = await run(
    repo,
    wt,
    cfg({ reset_guard: ["e2e", "test"], steps: [] }), // no isolate
  );
  assert.match(envAfter, /goden_ledger"/); // untouched...
  assert.doesNotMatch(envAfter, /_e2e/); // ...not rewritten
  assert.equal(report.db.reset_guard, "unsafe"); // no marker, no isolate → blocked
  assert.equal(res.ready, false);
});
