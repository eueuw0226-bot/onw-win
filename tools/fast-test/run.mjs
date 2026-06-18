#!/usr/bin/env node
// ONW2 fast test tier — the deterministic per-checkpoint suite the driver runs
// as policy.project.test (resolved from "{ow}/tools/fast-test/run.mjs" to an
// absolute path in loadCtx, so it runs from any cwd).
//
// WHY THIS EXISTS: the pilot policy ran only `tsc --noEmit` on the backend, so a
// P4 checkpoint "green" meant "compiles", never "behaves". This wrapper turns the
// checkpoint into a BEHAVIORAL gate by also executing the project's unit suites —
// so FAIL->PASS finally proves a feature works, not merely that it type-checks
// (closes seam C). Type checks are kept (the cheap文法 layer); jest/vitest add the
// 試吃 layer.
//
// Steps (in order; cwd = the tree under test = process.cwd(), i.e. the worktree
// during P4/P5, the main tree at P0/P6):
//   1. backend  prisma generate   (jest needs the generated client)
//   2. backend  tsc --noEmit      (type check)
//   3. frontend tsc --noEmit      (type check — the pilot never checked the FE)
//   4. backend  jest              (behavioral unit tests)
//   5. frontend vitest run        (behavioral unit tests)
//
// CONTRACT WITH THE DRIVER: exit 0 ONLY if every runnable step passes; ANY
// failure -> exit 1. This preserves ONW2's "green = ALL green" invariant — do
// NOT soften it to a pass-threshold (that is what breaks the trust core).
//
// GENERIC BY DESIGN: each step is SKIPPED (not failed) when its package or
// config is absent, so this degrades gracefully on non-kevin layouts (e.g. the
// backend-only 0-1 scaffold runs just backend tsc, exactly as before). Runners
// use --passWithNoTests so "tool installed but no specs yet" is not a false red.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = process.cwd();
const backend = join(root, "src", "backend");
const frontend = join(root, "src", "frontend");

// Resolve a package's executable JS entry from its package.json "bin", so each
// step runs as `node <entry>` — no .cmd/.ps1 shim, no PATH games, cross-platform
// (the same reason the old policy pointed node straight at typescript/bin/tsc).
// Returns null when the package is not installed -> the step is skipped.
function binEntry(pkgDir, pkgName, binName = pkgName) {
  const pj = join(pkgDir, "node_modules", pkgName, "package.json");
  if (!existsSync(pj)) return null;
  let meta;
  try {
    meta = JSON.parse(readFileSync(pj, "utf8"));
  } catch {
    return null;
  }
  const rel = typeof meta.bin === "string" ? meta.bin : meta.bin?.[binName];
  if (!rel) return null;
  const entry = join(pkgDir, "node_modules", pkgName, rel);
  return existsSync(entry) ? entry : null;
}

const steps = [];

// 1. prisma generate (backend) — only when a schema is present.
if (existsSync(join(backend, "prisma", "schema.prisma"))) {
  const prisma = binEntry(backend, "prisma");
  if (prisma) steps.push({ name: "backend prisma generate", cwd: backend, argv: [prisma, "generate"] });
}

// 2. backend tsc
{
  const tsc = binEntry(backend, "typescript", "tsc");
  if (tsc && existsSync(join(backend, "tsconfig.json"))) {
    steps.push({ name: "backend tsc", cwd: backend, argv: [tsc, "--noEmit"] });
  }
}

// 3. frontend tsc
{
  const tsc = binEntry(frontend, "typescript", "tsc");
  if (tsc && existsSync(join(frontend, "tsconfig.json"))) {
    steps.push({ name: "frontend tsc", cwd: frontend, argv: [tsc, "--noEmit"] });
  }
}

// 4. backend jest (behavioral)
{
  const jest = binEntry(backend, "jest");
  if (jest) steps.push({ name: "backend jest", cwd: backend, argv: [jest, "--ci", "--forceExit", "--passWithNoTests"] });
}

// 5. frontend vitest (behavioral)
{
  const vitest = binEntry(frontend, "vitest");
  if (vitest) steps.push({ name: "frontend vitest", cwd: frontend, argv: [vitest, "run", "--passWithNoTests"] });
}

if (steps.length === 0) {
  console.error("[fast-test] FAIL: no runnable steps found (no src/backend|src/frontend toolchain under " + root + ")");
  process.exit(1);
}

let failed = false;
const summary = [];
const stepResults = {};
for (const step of steps) {
  process.stdout.write(`\n[fast-test] >>> ${step.name}\n`);
  const r = spawnSync(process.execPath, step.argv, { cwd: step.cwd, stdio: "inherit", env: process.env });
  const ok = !r.error && r.status === 0;
  const detail = r.error ? `spawn error: ${r.error.message}` : `exit ${r.status}`;
  process.stdout.write(`[fast-test] <<< ${step.name}: ${ok ? "PASS" : "FAIL"} (${detail})\n`);
  summary.push(`${ok ? "PASS" : "FAIL"}  ${step.name}  (${detail})`);
  stepResults[step.name] = ok ? "PASS" : "FAIL";
  if (!ok) failed = true;
  // Keep going so one run surfaces ALL failing tiers (faster triage), instead of
  // stopping at the first red.
}

process.stdout.write(`\n[fast-test] summary:\n  ${summary.join("\n  ")}\n`);
// Machine-readable per-step verdicts on ONE line with a unique prefix — the
// driver's P4 checkpoint parses this to allow forward progress on a layered
// plan (a backend [impl] turning the backend tier green while the frontend tier
// still waits for a later task) WITHOUT requiring the whole suite green at
// every intermediate task. Purely additive: the overall exit code is unchanged,
// so any consumer that only reads exit status is unaffected.
process.stdout.write(`[fast-test] steps-json: ${JSON.stringify(stepResults)}\n`);
process.stdout.write(`[fast-test] overall: ${failed ? "FAIL" : "PASS"}\n`);
process.exit(failed ? 1 : 0);
