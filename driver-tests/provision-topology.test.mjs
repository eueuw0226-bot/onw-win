// provision() health-url resolution (option-2 #2 fix): a server with no
// health_url in policy must poll the DERIVED url; one that pins health_url must
// use that override. Deterministic + fast: the fake server argv exits
// immediately so nothing ever listens, health times out at once, and we assert
// the url provision CHOSE (recorded in environment-ready.json) — no real stack.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { Ledger } from "../driver/ledger.mjs";
import { newKeyHex } from "../driver/util.mjs";
import { provision, teardown } from "../driver/provision.mjs";

const OW = join(dirname(fileURLToPath(import.meta.url)), "..");

function scaffold({ backendEnv, backendMain } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "onw-prov-"));
  const be = join(dir, "src", "backend");
  mkdirSync(join(be, "src"), { recursive: true });
  mkdirSync(join(dir, "src", "frontend"), { recursive: true });
  if (backendEnv != null) writeFileSync(join(be, ".env"), backendEnv, "utf8");
  if (backendMain != null) writeFileSync(join(be, "src", "main.ts"), backendMain, "utf8");
  return dir;
}

function mkCtx(dir, provisionCfg) {
  return {
    policy: { project: { e2e: { provision: provisionCfg } } },
    repoRoot: dir,
    owRoot: OW,
    evidenceDir: join(dir, "evidence"),
    paths: { artifactsDir: join(dir, "artifacts") },
    ledger: new Ledger(join(dir, "ledger.jsonl"), newKeyHex()),
  };
}

// A server whose argv exits at once → never listens → health times out fast.
const NOOP_SERVER = { name: "backend", cwd: "src/backend", argv: ["node", "-e", ""], ready_timeout_ms: 100 };

test("provision: server without health_url polls the DERIVED url", async () => {
  const dir = scaffold({ backendEnv: "PORT=39001\n", backendMain: "app.setGlobalPrefix('api');\n" });
  const ctx = mkCtx(dir, { enable: true, env_files: [], db: { steps: [] }, servers: [{ ...NOOP_SERVER }] });
  const wt = { path: dir };
  let res;
  try {
    res = await provision(ctx, { track: "L" }, wt);
  } finally {
    if (res) teardown(ctx, wt, res.handles);
  }
  assert.equal(res.ready, false); // nothing listening ⇒ advisory block (expected)
  const report = JSON.parse(readFileSync(res.reportPath, "utf8"));
  assert.equal(report.servers[0].health_url, "http://localhost:39001/api");
  assert.equal(report.servers[0].health_url_source, "derived");
  assert.equal(report.topology.backend.port, 39001);
  assert.match(res.blocked_reason, /39001\/api/);
});

test("provision: explicit health_url in policy overrides derivation", async () => {
  const dir = scaffold({ backendEnv: "PORT=39001\n", backendMain: "app.setGlobalPrefix('api');\n" });
  const ctx = mkCtx(dir, {
    enable: true,
    env_files: [],
    db: { steps: [] },
    servers: [{ ...NOOP_SERVER, health_url: "http://localhost:12345/custom" }],
  });
  const wt = { path: dir };
  let res;
  try {
    res = await provision(ctx, { track: "L" }, wt);
  } finally {
    if (res) teardown(ctx, wt, res.handles);
  }
  const report = JSON.parse(readFileSync(res.reportPath, "utf8"));
  assert.equal(report.servers[0].health_url, "http://localhost:12345/custom");
  assert.equal(report.servers[0].health_url_source, "policy override");
});
