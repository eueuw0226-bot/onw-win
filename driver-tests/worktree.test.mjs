import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createWorktree,
  removeWorktree,
  uncommittedFiles,
  diffVsBase,
  diffGuard,
  matchGlob,
  commitAll,
  mergeChangeBranch,
  git,
  cleanAdvisoryOutputs,
  isBuildCacheArtifact,
  staleWorktreeExists,
} from "../driver/worktree.mjs";

function makeRepo() {
  const root = mkdtempSync(join(tmpdir(), "onw-wt-"));
  git(root, "init", "-b", "main");
  git(root, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "--allow-empty", "-m", "init");
  mkdirSync(join(root, "src"), { recursive: true });
  mkdirSync(join(root, "one-n-workflow", "driver"), { recursive: true });
  writeFileSync(join(root, "src", "a.mjs"), "export const a = 1;\n");
  writeFileSync(join(root, "one-n-workflow", "driver", "gates.mjs"), "// gate code\n");
  git(root, "add", "-A");
  git(root, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-m", "base");
  return root;
}

test("matchGlob semantics", () => {
  assert.ok(matchGlob("one-n-workflow/driver/gates.mjs", "one-n-workflow/**"));
  assert.ok(matchGlob("src/store.mjs", "src/**"));
  assert.ok(matchGlob("openspec/changes/x/tasks.md", "openspec/changes/*/tasks.md"));
  assert.ok(!matchGlob("openspec/changes/x/deep/tasks.md", "openspec/changes/*/tasks.md"));
  assert.ok(!matchGlob("srcx/a.mjs", "src/**"));
  assert.ok(matchGlob("tests/api.test.mjs", "tests/**"));
});

test("worktree create/reuse, guard, commit, merge", () => {
  const root = makeRepo();
  const wt = createWorktree(root, "demo-change");
  assert.ok(existsSync(join(wt.path, "src", "a.mjs")));
  assert.equal(wt.reused, false);

  // builder writes: one legit, one protected, one outside allowlist
  writeFileSync(join(wt.path, "src", "a.mjs"), "export const a = 2;\n");
  writeFileSync(join(wt.path, "one-n-workflow", "driver", "gates.mjs"), "// tampered\n");
  writeFileSync(join(wt.path, "rogue.txt"), "outside\n");

  const files = uncommittedFiles(wt.path);
  const guard = diffGuard(files, {
    protectedGlobs: ["one-n-workflow/**", ".onw/**"],
    allowGlobs: ["src/**", "tests/**", "specs/**"],
  });
  assert.equal(guard.ok, false);
  assert.deepEqual(guard.tamper, ["one-n-workflow/driver/gates.mjs"]);
  assert.deepEqual(guard.outside, ["rogue.txt"]);

  // revert tamper+outside, commit the legit change via driver
  git(wt.path, "checkout", "--", "one-n-workflow/driver/gates.mjs");
  git(wt.path, "clean", "-f", "rogue.txt");
  const sha = commitAll(wt.path, "onw(p4): T1 green");
  assert.ok(sha);

  const diff = diffVsBase(wt.path, wt.base_sha);
  assert.deepEqual(diff.files.map((f) => f.path), ["src/a.mjs"]);

  // reuse on resume
  const again = createWorktree(root, "demo-change");
  assert.equal(again.reused, true);
  assert.equal(again.path, wt.path);
  // base_sha must survive resume as the ORIGINAL branch point, not the
  // post-commit tip. Regression (Fix E): a worktree-cwd merge-base drifted it
  // forward every resume, hiding earlier task commits from the P5/P6 diffs.
  assert.equal(again.base_sha, wt.base_sha);

  // merge back in main tree
  const merge = mergeChangeBranch(root, "demo-change", "onw(p6): land demo-change");
  assert.ok(merge);
  assert.match(git(root, "log", "--oneline", "-1"), /land demo-change/);

  removeWorktree(root, "demo-change", { deleteBranch: true });
  assert.ok(!existsSync(wt.path));
});

// Regression (stale worktree across runs): a prior, dead run of a change-id
// leaves .onw/worktrees/<id> + change/<id> with its tasks already [x] done. A
// FRESH `onw start` must NOT inherit it — otherwise P4 adopts the old worktree,
// finds nothing to do, skips every build window, and records zero checkpoint
// evidence in the new ledger → P5's per-RQ FAIL→PASS audit fails on correct
// code with no recovery. `onw start` now detects + clears the leftover; this
// guards the detect (staleWorktreeExists) + clear (removeWorktree) primitives.
test("staleWorktreeExists detects a leftover worktree/branch; a fresh start clears it (stale-worktree regression)", () => {
  const root = makeRepo();
  const wt = createWorktree(root, "stale-demo");
  // a prior run committed task work on the change branch
  writeFileSync(join(wt.path, "src", "a.mjs"), "export const a = 2;\n");
  commitAll(wt.path, "onw(p4): prior-run task work");
  assert.equal(staleWorktreeExists(root, "stale-demo"), true);

  // a fresh start clears the worktree dir AND the branch
  removeWorktree(root, "stale-demo", { deleteBranch: true });
  assert.equal(staleWorktreeExists(root, "stale-demo"), false);
  assert.ok(!existsSync(wt.path), "stale worktree dir is gone");

  // ⇒ the next createWorktree builds FROM SCRATCH (reused:false) — it does NOT
  // adopt the prior run's done-state
  const fresh = createWorktree(root, "stale-demo");
  assert.equal(fresh.reused, false);

  removeWorktree(root, "stale-demo", { deleteBranch: true });
});

test("commitAll with nothing to commit returns null", () => {
  const root = makeRepo();
  const wt = createWorktree(root, "noop");
  assert.equal(commitAll(wt.path, "empty"), null);
  removeWorktree(root, "noop", { deleteBranch: true });
});

// Fix F — P5's advisory e2e cleans its own disposable output so it can't trip
// the P6 clean-tree check as a phantom untracked change. The cleanup is
// targeted: only the named dirs go, so any OTHER unexpected file still trips
// the strict check (trust unweakened).
test("cleanAdvisoryOutputs removes disposable e2e dirs and nothing else (Fix F)", () => {
  const dir = mkdtempSync(join(tmpdir(), "onw-adv-"));
  mkdirSync(join(dir, "playwright-report"), { recursive: true });
  writeFileSync(join(dir, "playwright-report", "index.html"), "<html>");
  mkdirSync(join(dir, "test-results", "a-spec"), { recursive: true });
  writeFileSync(join(dir, "test-results", "a-spec", "trace.zip"), "x");
  writeFileSync(join(dir, "src-real-change.ts"), "export const x = 1;"); // a real, unexpected file

  const removed = cleanAdvisoryOutputs(dir);

  assert.deepEqual(removed.sort(), ["playwright-report", "test-results"]);
  assert.ok(!existsSync(join(dir, "playwright-report")), "playwright-report removed");
  assert.ok(!existsSync(join(dir, "test-results")), "test-results removed");
  // strictness preserved: a genuinely unexpected file is NOT swept away — P6
  // would still catch it.
  assert.ok(existsSync(join(dir, "src-real-change.ts")), "unexpected file must remain");
  // idempotent / safe when the dirs are absent
  assert.deepEqual(cleanAdvisoryOutputs(dir), []);
});

// tsbuildinfo tolerance — an incremental `tsc --noEmit` leaves a *.tsbuildinfo
// stray that must NOT trip the clean-tree checks (retro pitfall #3, same class
// as Fix F). uncommittedFiles drops the untracked cache but keeps real files.
test("isBuildCacheArtifact matches only build caches", () => {
  assert.equal(isBuildCacheArtifact("dist/tsconfig.tsbuildinfo"), true);
  assert.equal(isBuildCacheArtifact("src/backend/.tsbuildinfo"), true);
  assert.equal(isBuildCacheArtifact("src\\backend\\x.tsbuildinfo"), true); // win32
  assert.equal(isBuildCacheArtifact("src/index.ts"), false);
  assert.equal(isBuildCacheArtifact("tsconfig.json"), false);
});

test("uncommittedFiles ignores untracked *.tsbuildinfo but keeps real surprise files", () => {
  const root = makeRepo(); // clean committed tree
  mkdirSync(join(root, "dist"), { recursive: true });
  writeFileSync(join(root, "dist", "tsconfig.tsbuildinfo"), "{}"); // tsc stray
  writeFileSync(join(root, "surprise.txt"), "x"); // a genuinely unexpected file
  const dirt = uncommittedFiles(root).map((f) => f.path);
  assert.ok(!dirt.some((p) => p.endsWith(".tsbuildinfo")), `tsbuildinfo must be ignored, got: ${dirt.join(", ")}`);
  assert.ok(dirt.includes("surprise.txt"), "a real surprise file must still trip the check");
});
