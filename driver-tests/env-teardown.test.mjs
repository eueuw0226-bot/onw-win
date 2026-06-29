// P6 false-T4 fix: e2e provision teardown must leave the worktree clean whether
// or not the repo TRACKS its .env.
//
// Bug (RMS US-035): the repo force-committed src/backend/.env "for shared dev
// setup", so `git worktree add` checked it out. Provision teardown rmSync'd it →
// an uncommitted DELETION → P6's clean-worktree audit flagged tamper (false T4),
// blocking a fully-verified run from landing. Fix: restore tracked env files with
// `git checkout` instead of deleting; only delete the gitignored copies.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { teardown } from "../driver/provision.mjs";

function gitq(cwd, ...args) {
  return execFileSync("git", args, { cwd, encoding: "utf8" });
}
function initRepo() {
  const root = mkdtempSync(join(tmpdir(), "onw-env-"));
  gitq(root, "init");
  gitq(root, "config", "user.name", "t");
  gitq(root, "config", "user.email", "t@t");
  mkdirSync(join(root, "src", "backend"), { recursive: true });
  return root;
}
const ENV_REL = "src/backend/.env";
const ctxWith = (envFiles) => ({ policy: { project: { e2e: { provision: { env_files: envFiles } } } } });
const porcelain = (root) => gitq(root, "status", "--porcelain").trim();

test("teardown RESTORES a tracked .env (no uncommitted deletion → no P6 false-T4)", () => {
  const root = initRepo();
  // repo tracks .env (the RMS e1a3e21 "shared dev setup" case)
  writeFileSync(join(root, ENV_REL), "DATABASE_URL=committed\n");
  gitq(root, "add", "-A");
  gitq(root, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-m", "track .env");
  assert.equal(porcelain(root), "", "clean before provision");

  // copyEnvFiles overwrote it with the main-tree copy during P5
  writeFileSync(join(root, ENV_REL), "DATABASE_URL=local-overwrite\n");
  assert.notEqual(porcelain(root), "", "modified by the copy");

  teardown(ctxWith([ENV_REL]), { path: root }, []);

  // the fix: restored to HEAD, worktree clean → P6 sees no tamper
  assert.equal(porcelain(root), "", "worktree clean after teardown (restored, not deleted)");
  assert.ok(existsSync(join(root, ENV_REL)), ".env still present");
  assert.match(readFileSync(join(root, ENV_REL), "utf8"), /committed/, "restored to the committed version");
});

test("teardown DELETES a gitignored .env copy (original behavior preserved)", () => {
  const root = initRepo();
  writeFileSync(join(root, ".gitignore"), "src/backend/.env\n");
  gitq(root, "add", "-A");
  gitq(root, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-m", "gitignore .env");

  // copyEnvFiles created the .env fresh (it is untracked / gitignored)
  writeFileSync(join(root, ENV_REL), "DATABASE_URL=local\n");

  teardown(ctxWith([ENV_REL]), { path: root }, []);

  assert.ok(!existsSync(join(root, ENV_REL)), "gitignored copy deleted");
  assert.equal(porcelain(root), "", "worktree clean (gitignored file gone, nothing tracked changed)");
});

test("teardown with no env_files configured is a no-op", () => {
  const root = initRepo();
  writeFileSync(join(root, "keep.txt"), "x");
  gitq(root, "add", "-A");
  gitq(root, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-m", "base");
  teardown(ctxWith([]), { path: root }, []);
  assert.equal(porcelain(root), "", "nothing touched");
  assert.ok(existsSync(join(root, "keep.txt")));
});
