// ONW2 worktree isolation (blueprint §6.3).
//
// P4 builds inside a git worktree at <repo>/.onw/worktrees/<change-id> on
// branch change/<change-id>. Gates and the recorder always execute from the
// MAIN tree — worktree content is data under inspection, never code we run.
// The diff is computed by the driver (git), never self-reported.
// Abandon = drop the worktree; the main tree stays untouched (atomic rollback).

import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, lstatSync, readFileSync, rmdirSync, rmSync, symlinkSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { sha256Hex } from "./util.mjs";

export function git(cwd, ...args) {
  return execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

export function worktreePath(repoRoot, changeId) {
  return join(repoRoot, ".onw", "worktrees", changeId);
}

// Tracked-file index injected into mapping windows (P2 / merged P1+P2):
// capped, evidence excluded. One implementation so both topologies inject
// the identical view.
export function lsFilesCapped(repoRoot, { cap = 400 } = {}) {
  try {
    return git(repoRoot, "ls-files")
      .split("\n")
      .filter((p) => p && !p.startsWith("one-n-workflow/evidence/"))
      .slice(0, cap)
      .join("\n");
  } catch {
    return "(git ls-files unavailable)";
  }
}

export function branchName(changeId) {
  return `change/${changeId}`;
}

function ensureExcluded(repoRoot) {
  const gitDir = git(repoRoot, "rev-parse", "--git-common-dir").trim();
  const excludePath = join(repoRoot, gitDir, "info", "exclude");
  const line = ".onw/";
  const current = existsSync(excludePath) ? readFileSync(excludePath, "utf8") : "";
  if (!current.split("\n").includes(line)) {
    appendFileSync(excludePath, `${current.endsWith("\n") || current === "" ? "" : "\n"}${line}\n`);
  }
}

// Create (or adopt an existing) worktree for the change. Idempotent for resume.
export function createWorktree(repoRoot, changeId, baseRef = "HEAD") {
  ensureExcluded(repoRoot);
  const path = worktreePath(repoRoot, changeId);
  const branch = branchName(changeId);
  if (existsSync(join(path, ".git"))) {
    const head = git(path, "rev-parse", "--abbrev-ref", "HEAD").trim();
    if (head !== branch) {
      throw new Error(`worktree exists at ${path} but is on "${head}", expected "${branch}"`);
    }
    // base_sha must be the ORIGINAL branch point, not the current tip. Running
    // merge-base from the worktree resolves baseRef ("HEAD") to the branch tip,
    // so every resume drifted base_sha forward to the latest commit — hiding
    // earlier task commits from the P5 diff/testsTouched (false 0.79 T5) and
    // under-reporting the P6 proven diff. Resolve it from the MAIN tree (HEAD =
    // the unmoved baseline) so it returns the true divergence point. (pilot fix)
    const baseSha = git(repoRoot, "merge-base", branch, baseRef).trim();
    return { path, branch, base_sha: baseSha, reused: true };
  }
  const baseSha = git(repoRoot, "rev-parse", baseRef).trim();
  // -c core.autocrlf=false: check files out verbatim (LF, matching the blobs) so
  // the worktree never carries CRLF. autocrlf=true (the Windows default) rewrites
  // line endings on checkout, which silently breaks line-anchored parsers
  // downstream (tasks.md -> parseTasks yielded 0 tasks -> P4 skipped the build)
  // and dirties tracked text files. (B3 pilot fix)
  git(repoRoot, "-c", "core.autocrlf=false", "worktree", "add", "-b", branch, path, baseSha);
  return { path, branch, base_sha: baseSha, reused: false };
}

// P4 worktree provisioning (B3 pilot fix). `git worktree add` checks out only
// TRACKED files, which leaves a real build two problems:
//   (A) node_modules is gitignored ⇒ absent in the worktree ⇒ the policy test
//       (tsc/jest) fails MODULE_NOT_FOUND and the builder flails trying to
//       self-provision (npm install, build-script edits). We junction the main
//       tree's node_modules in: a read-only toolchain share — instant, no copy,
//       no admin (a Windows junction; a directory symlink on POSIX).
//   (B) committed build output — the 0-1 scaffold tracks src/backend/dist — is
//       regenerated (byte-identical but for EOL) the moment the builder runs a
//       real build, churning hundreds of tracked files that then match
//       risk_protected_paths (dist/**/dto, dist/**/auth) ⇒ a FALSE protected-path
//       T2, and would pollute the landed diff via finishTask's `git add -A`. We
//       mark those tracked paths --skip-worktree so the regeneration is invisible
//       to status / diff / add. Idempotent — safe to re-run on resume.
export function provisionWorktree(repoRoot, wtPath, { nodeModules = [], buildOutputGlobs = [] } = {}) {
  for (const rel of nodeModules) {
    const target = join(repoRoot, rel);
    const link = join(wtPath, rel);
    if (existsSync(target) && !existsSync(link)) {
      try {
        symlinkSync(target, link, "junction");
      } catch {
        // best-effort: a missing toolchain surfaces as a checkpoint red, not a crash
      }
    }
  }
  for (const spec of buildOutputGlobs) {
    let listed = "";
    try {
      listed = git(wtPath, "ls-files", "-z", "--", spec);
    } catch {
      continue;
    }
    const files = listed.split("\0").filter(Boolean);
    for (let i = 0; i < files.length; i += 400) {
      try {
        git(wtPath, "update-index", "--skip-worktree", "--", ...files.slice(i, i + 400));
      } catch {
        // best-effort
      }
    }
  }
}

// Remove a provisioned reparse point (node_modules junction) WITHOUT following
// it. A recursive delete that descends into a Windows junction would wipe the
// MAIN tree's node_modules (the junction target); unlinking the link first makes
// the subsequent `git worktree remove` touch only worktree-local files. Never
// touches a real directory — only a symlink/junction.
function unlinkReparsePoint(link) {
  let st;
  try {
    st = lstatSync(link);
  } catch {
    return; // absent
  }
  if (!st.isSymbolicLink()) return; // a real directory — leave it alone
  try {
    unlinkSync(link);
  } catch {
    try {
      rmdirSync(link);
    } catch {
      // best-effort; git worktree remove will report if it truly cannot proceed
    }
  }
}

// True when a worktree dir or `change/<id>` branch for this id is lying around —
// a leftover from a prior, DEAD run. `onw start` (a fresh run: no run-state)
// uses this to refuse inheriting stale build state. Without it, P4's
// createWorktree adopts the old worktree whose tasks.md is already all `[x]`,
// finds nothing to do, skips every build window, and records ZERO checkpoint
// evidence in this run's fresh ledger → P5's per-RQ FAIL→PASS audit fails on
// correct code with no recovery (retry re-audits the same empty ledger).
export function staleWorktreeExists(repoRoot, changeId) {
  if (existsSync(join(worktreePath(repoRoot, changeId), ".git"))) return true;
  try {
    git(repoRoot, "rev-parse", "--verify", "--quiet", branchName(changeId));
    return true; // branch survives even if the worktree dir was manually deleted
  } catch {
    return false;
  }
}

export function removeWorktree(repoRoot, changeId, { deleteBranch = false, nodeModules = [] } = {}) {
  const path = worktreePath(repoRoot, changeId);
  for (const rel of nodeModules) unlinkReparsePoint(join(path, rel));
  try {
    git(repoRoot, "worktree", "remove", "--force", path);
  } catch {
    // already gone is fine
  }
  if (deleteBranch) {
    try {
      git(repoRoot, "branch", "-D", branchName(changeId));
    } catch {
      // already gone is fine
    }
  }
}

// Uncommitted changes in the worktree (vs its HEAD): what the builder window
// just did and the driver has not yet committed.
// Compiler/build caches a tool emits as a side effect (e.g. *.tsbuildinfo from
// `tsc --noEmit` when the project's tsconfig has incremental/composite). Used to
// ignore UNTRACKED strays in the clean-tree checks — see uncommittedFiles below
// and the P3 main-tree guard. Win32 separators normalized.
export function isBuildCacheArtifact(p) {
  return /\.tsbuildinfo$/.test(String(p).replace(/\\/g, "/"));
}

export function uncommittedFiles(wtPath) {
  // -uall expands untracked directories into individual files — the guard and
  // tamper evidence need exact paths, not a collapsed "dir/" entry.
  const out = git(wtPath, "status", "--porcelain", "-uall");
  return out
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => {
      const status = l.slice(0, 2).trim();
      let p = l.slice(3).trim();
      if (p.includes(" -> ")) p = p.split(" -> ")[1];
      if (p.startsWith('"') && p.endsWith('"')) p = p.slice(1, -1);
      return { path: p, status };
    })
    // Ignore UNTRACKED build-cache strays (e.g. *.tsbuildinfo a checkpoint's
    // `tsc --noEmit` writes): never source, never committed, never part of the
    // proven/landed diff — so they must not trip the P4 diff-guard or the P6
    // clean check as phantom changes. Narrow by design (untracked + known cache
    // extension), so any real surprise file still trips the strict check.
    .filter((f) => !(f.status === "??" && isBuildCacheArtifact(f.path)));
}

// Remove disposable advisory-e2e output dirs from a worktree (Fix F). P5's
// Playwright tier is non-gating and its output (playwright-report/,
// test-results/) is regenerable junk — but if the target repo's .gitignore
// doesn't list it, it surfaces as a phantom untracked change that trips the P6
// clean-tree check (uncommittedFiles) as a false tamper. P5 cleans its own
// output instead of relying on every target's .gitignore. Targeted by design:
// only the named dirs are removed (best-effort), so any OTHER unexpected file
// still trips the strict check. Returns the dirs actually removed.
export function cleanAdvisoryOutputs(wtPath, dirs = ["playwright-report", "test-results"]) {
  const removed = [];
  for (const d of dirs) {
    const p = join(wtPath, d);
    if (!existsSync(p)) continue;
    try {
      rmSync(p, { recursive: true, force: true });
      removed.push(d);
    } catch {
      // best-effort: a leftover here at worst re-surfaces as the original
      // false-tamper, which is no worse than before this fix existed.
    }
  }
  return removed;
}

// Cumulative diff of the change branch vs its base (committed work).
export function diffVsBase(wtPath, baseSha) {
  const numstat = git(wtPath, "diff", "--numstat", `${baseSha}..HEAD`);
  const files = numstat
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => {
      const [ins, del, ...rest] = l.split("\t");
      return { path: rest.join("\t"), insertions: Number(ins) || 0, deletions: Number(del) || 0 };
    });
  const insertions = files.reduce((a, f) => a + f.insertions, 0);
  const deletions = files.reduce((a, f) => a + f.deletions, 0);
  return { files, insertions, deletions };
}

// Fingerprint of the FULL diff vs base (prove-what-you-land, B1): P5 records
// it as a claim, P6 recomputes before merge — byte-level drift between the
// judged diff and the landed diff is a T4.
export function diffShaVsBase(wtPath, baseSha) {
  const full = git(wtPath, "diff", `${baseSha}..HEAD`);
  return { diff_sha256: sha256Hex(full), diff_bytes: full.length };
}

export function diffTextVsBase(wtPath, baseSha, { maxLines = 1500 } = {}) {
  const full = git(wtPath, "diff", `${baseSha}..HEAD`);
  const lines = full.split("\n");
  if (lines.length <= maxLines) return { text: full, truncated: false, total_lines: lines.length };
  return {
    text: lines.slice(0, maxLines).join("\n"),
    truncated: true,
    total_lines: lines.length,
  };
}

// --- glob + guard ---------------------------------------------------------
// Minimal matcher: ** = any depth, * = within one segment. Anchored.

export function matchGlob(path, pattern) {
  const rx = pattern
    .split(/(\*\*\/|\*\*|\*)/)
    .map((part) => {
      if (part === "**/") return "(?:.*/)?";
      if (part === "**") return ".*";
      if (part === "*") return "[^/]*";
      return part.replace(/[.+^${}()|[\]\\?]/g, "\\$&");
    })
    .join("");
  return new RegExp(`^${rx}$`).test(path);
}

// Classify worktree changes against policy.
// protected hit → T4-class violation (tamper suspect: gates/evidence/ledger).
// outside allowlist → feedback-class violation (builder told to revert).
export function diffGuard(files, { protectedGlobs, allowGlobs }) {
  const tamper = [];
  const outside = [];
  for (const f of files) {
    const p = typeof f === "string" ? f : f.path;
    if (protectedGlobs.some((g) => matchGlob(p, g))) {
      tamper.push(p);
    } else if (!allowGlobs.some((g) => matchGlob(p, g))) {
      outside.push(p);
    }
  }
  return { ok: tamper.length === 0 && outside.length === 0, tamper, outside };
}

export function commitAll(wtPath, message) {
  git(wtPath, "add", "-A");
  const staged = git(wtPath, "diff", "--cached", "--name-only").trim();
  if (!staged) return null;
  git(wtPath, "-c", "user.name=onw-driver", "-c", "user.email=onw-driver@local", "commit", "-m", message, "--no-verify");
  return git(wtPath, "rev-parse", "HEAD").trim();
}

// P6: merge the change branch into the current main-tree branch.
export function mergeChangeBranch(repoRoot, changeId, message) {
  git(repoRoot, "-c", "user.name=onw-driver", "-c", "user.email=onw-driver@local", "merge", "--no-ff", "-m", message, branchName(changeId));
  return git(repoRoot, "rev-parse", "HEAD").trim();
}
