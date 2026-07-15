// ④ Preflight tool-churn detector. `onw start` requires a clean tree; the recurring
// snag is that the ONLY dirt is context-memory tool files (events.sqlite / state.yaml)
// that were committed by mistake and get rewritten every session. contextMemoryChurnOnly
// returns those paths when EVERY dirty porcelain entry is under .context-memory/, so the
// CLI can print a one-time root fix instead of the per-run --skip-worktree band-aid. It
// NEVER relaxes the check (the CLI still exits 2) — it only decides which message to show.

import { test } from "node:test";
import assert from "node:assert/strict";

import { contextMemoryChurnOnly } from "../driver/util.mjs";

test("all-churn tree → returns the context-memory paths", () => {
  const porcelain = [" M .context-memory/events.sqlite", " M .context-memory/state.yaml", "?? .context-memory/history.md"].join("\n");
  assert.deepEqual(contextMemoryChurnOnly(porcelain), [
    ".context-memory/events.sqlite",
    ".context-memory/state.yaml",
    ".context-memory/history.md",
  ]);
});

test("any real source dirt mixed in → null (fall back to the strict generic message)", () => {
  const porcelain = [" M .context-memory/events.sqlite", " M src/frontend/src/App.tsx"].join("\n");
  assert.equal(contextMemoryChurnOnly(porcelain), null);
});

test("non-churn dirt only → null", () => {
  assert.equal(contextMemoryChurnOnly(" M openspec/changes/x/tasks.md"), null);
});

test("clean tree (empty) → null", () => {
  assert.equal(contextMemoryChurnOnly(""), null);
  assert.equal(contextMemoryChurnOnly("   "), null);
  assert.equal(contextMemoryChurnOnly(undefined), null);
});

test("handles renames and quoted non-ASCII paths under .context-memory/", () => {
  // rename: keep the destination path
  assert.deepEqual(contextMemoryChurnOnly('R  .context-memory/old.md -> .context-memory/new.md'), [".context-memory/new.md"]);
  // a quoted path (git quotes paths with unusual bytes) still parses
  assert.deepEqual(contextMemoryChurnOnly(' M ".context-memory/state.yaml"'), [".context-memory/state.yaml"]);
});

test("a path that merely contains the string but is not under the dir → null", () => {
  assert.equal(contextMemoryChurnOnly(" M src/.context-memory/nope.txt"), null);
});
