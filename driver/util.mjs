// ONW2 driver — shared utilities.
// Deterministic primitives only: canonical JSON, hashing, atomic writes, tree-hash.

import { createHash, createHmac, randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { homedir } from "node:os";

// --- test-file classification ------------------------------------------
// A path counts as a test if it lives in a conventional test dir
// (tests/, test/, e2e/, __tests__/) OR carries a .spec./.test. suffix —
// covering both top-level layouts AND co-located conventions (jest
// rootDir:src *.spec.ts, vitest src/**/__tests__/*.test.tsx). Used by the
// P4 [test]-task check and the P5 tests-touched signal so neither hard-codes
// a single `tests/` layout. Path separators are normalized for win32.
export function isTestFile(p) {
  const s = String(p).replace(/\\/g, "/");
  return (
    /(^|\/)(tests?|e2e)\//.test(s) ||
    /(^|\/)__tests__\//.test(s) ||
    /\.(spec|test)\.[cm]?[jt]sx?$/.test(s)
  );
}

// --- canonical JSON -----------------------------------------------------
// Stable recursive key sort, no whitespace. Hash inputs MUST go through this.

export function canonicalJson(value) {
  return JSON.stringify(sortValue(value));
}

function sortValue(value) {
  if (Array.isArray(value)) return value.map(sortValue);
  if (value && typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = sortValue(value[key]);
    return out;
  }
  return value;
}

export function sha256Hex(input) {
  return createHash("sha256").update(input).digest("hex");
}

export function hmacHex(keyHex, input) {
  return createHmac("sha256", Buffer.from(keyHex, "hex")).update(input).digest("hex");
}

export function newKeyHex() {
  return randomBytes(32).toString("hex");
}

export function nowIso() {
  return new Date().toISOString();
}

// --- filesystem ---------------------------------------------------------

export function ensureDir(path) {
  mkdirSync(path, { recursive: true });
  return path;
}

// Synchronous backoff — the driver's state machine runs synchronously, so we
// cannot yield to an async timer between rename attempts.
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// Atomic write: tmp file + rename, so a kill -9 never leaves a torn file.
// The rename is retried with backoff: on Windows a virus scanner, the Search
// indexer, or a just-finished `git` process can hold the destination for a few
// ms, surfacing as a transient EPERM/EACCES/EBUSY (POSIX rename-replace never
// hits this). saveState rewrites run-state.json on every transition, so one
// unlucky scan would otherwise crash the whole run. (B3 pilot fix)
export function atomicWriteFile(path, content) {
  ensureDir(dirname(path));
  const tmp = `${path}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmp, content);
  let lastErr;
  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      renameSync(tmp, path);
      return;
    } catch (err) {
      lastErr = err;
      if (err.code !== "EPERM" && err.code !== "EACCES" && err.code !== "EBUSY") break;
      sleepSync(20 + attempt * 10); // 20ms → ~210ms, ~2.3s total worst case
    }
  }
  try {
    unlinkSync(tmp);
  } catch {
    // don't mask the original rename failure
  }
  throw lastErr;
}

export function writeJson(path, value) {
  atomicWriteFile(path, `${JSON.stringify(value, null, 2)}\n`);
}

export function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

export function readJsonOr(path, fallback) {
  try {
    return readJson(path);
  } catch {
    return fallback;
  }
}

export function readTextOr(path, fallback = "") {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return fallback;
  }
}

// --- tree hash ----------------------------------------------------------
// Deterministic content hash of a directory: sorted relative paths,
// sha256 over "path\0filehash\n" lines. `exclude` takes path prefixes
// relative to root (POSIX style).

// Framework-pin scope: evidence/ is run-mutable by design; .claude/ is
// session-local editor state (permission grants rewrite settings.local.json
// mid-run — measured live: it T4'd an E2E run); legacy/ is retired pre-ONW2
// templates kept only for reference (§8 雙生子歸零 / §13 退役 — B3 D6), never
// loaded by driver/gates. None are trust surface.
export const FRAMEWORK_PIN_EXCLUDE = Object.freeze(["evidence", ".claude", "legacy", ".codegraph-onw"]);

export function treeHash(root, { exclude = [] } = {}) {
  const files = [];
  walk(root, root, files, exclude);
  files.sort();
  const acc = createHash("sha256");
  for (const rel of files) {
    const fileHash = sha256Hex(readFileSync(join(root, rel)));
    acc.update(`${rel}\0${fileHash}\n`);
  }
  return { tree_hash: acc.digest("hex"), file_count: files.length };
}

// B2 (grill #2): the ONE shared "has the pinned framework drifted?" predicate.
// Blueprint §6.4 demands the pin re-verified before every gate execution —
// the recorder and the window spawners both refuse to produce one more piece
// of evidence on a drifted framework. Milliseconds per call (tree minus
// evidence/), so calling it per spawn is free in practice.
export function frameworkDrift(owRoot, pinPayload) {
  const current = treeHash(owRoot, { exclude: FRAMEWORK_PIN_EXCLUDE });
  if (current.tree_hash === pinPayload.tree_hash) return null;
  return `framework tree-hash drifted (pinned ${pinPayload.tree_hash.slice(0, 12)}…, now ${current.tree_hash.slice(0, 12)}…)`;
}

// Coded error so the machine can route it to T4 (tamper), not T1 (retry).
export function pinDriftError(reason) {
  const err = new Error(`refusing to spawn on a drifted framework: ${reason}`);
  err.code = "ONW_PIN_DRIFT";
  return err;
}

function walk(root, dir, out, exclude) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name);
    const rel = relative(root, abs).split(sep).join("/");
    if (exclude.some((ex) => rel === ex || rel.startsWith(`${ex}/`))) continue;
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      if (entry.name === ".git" || entry.name === "node_modules") continue;
      walk(root, abs, out, exclude);
    } else if (entry.isFile()) {
      if (entry.name === ".DS_Store") continue; // macOS noise, not content
      out.push(rel);
    }
  }
}

// --- run/key locations --------------------------------------------------
// The HMAC key lives OUTSIDE the target repo (agent write surfaces never
// include it). Honest boundary: this is tamper-evident, not tamper-proof
// (blueprint §6.5).

// Canonical on-disk form of a path: the filesystem's TRUE spelling (real casing
// + canonical separators). The per-run HMAC key is addressed by
// sha256(repoRoot) (keyPath below), and repoRoot is process.cwd() — which on
// Windows yields different STRINGS for the same directory depending on how the
// shell was launched (D:\rms vs D:\RMS vs /d/rms). An agent-driven `start`
// /`resume` (cwd → D:\RMS) and a human TTY `decide` (cwd → D:\rms) would then
// sign ONE ledger chain with TWO different keys → no single key verifies the
// chain → a false T4 tamper that wedges the run irrecoverably (only abort left).
// Canonicalizing the cwd at the source collapses every spelling to one key.
// realpathSync.native returns the on-disk casing; falls back to the raw path if
// it cannot resolve (e.g. the dir was removed mid-run) so callers never throw.
export function canonicalPath(p) {
  try {
    return realpathSync.native(p);
  } catch {
    return p;
  }
}

export function keyDir() {
  return join(process.env.ONW_KEY_DIR || join(homedir(), ".onw"), "keys");
}

export function keyPath(repoRoot, changeId) {
  const fingerprint = sha256Hex(repoRoot).slice(0, 16);
  return join(keyDir(), fingerprint, `${changeId}.key`);
}

export function loadOrCreateKey(repoRoot, changeId) {
  const path = keyPath(repoRoot, changeId);
  if (existsSync(path)) return readFileSync(path, "utf8").trim();
  const key = newKeyHex();
  ensureDir(dirname(path));
  writeFileSync(path, `${key}\n`, { mode: 0o600 });
  return key;
}

export function loadKeyIfPresent(repoRoot, changeId) {
  const path = keyPath(repoRoot, changeId);
  return existsSync(path) ? readFileSync(path, "utf8").trim() : null;
}

// --- misc ---------------------------------------------------------------

export function shortId(prefix) {
  return `${prefix}-${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;
}

export function isDir(path) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

// --- win32 child-process portability ------------------------------------
// The CLIs the driver spawns (npm, codex, claude, openspec) are installed as
// .cmd shims on Windows; since the CVE-2024-27980 fix Node refuses to spawn a
// .cmd/.bat without a shell. So on win32 every external spawn must route
// through cmd.exe (shell:true). But shell:true makes Node join command+args
// into ONE string with NO escaping, so paths with spaces/parens (e.g.
// "新增資料夾 (2)") and the claude adapter's inline --json-schema JSON would be
// mangled — we pre-quote each token here. POSIX is left byte-for-byte
// untouched: shell:false, tokens verbatim. callers add { shell, windowsHide }.

const WIN_QUOTE_RE = /[\s"()[\]{}^&|<>,;=%!`]/;

// cmd.exe token quoting: wrap in double quotes; an embedded " becomes "" (the
// cmd convention, not \"). Node adds one more outer quote pair which cmd's
// `/s` strips, leaving these per-token quotes intact.
export function winQuote(token) {
  const s = String(token);
  if (s === "") return '""';
  if (!WIN_QUOTE_RE.test(s)) return s;
  return `"${s.replace(/"/g, '""')}"`;
}

// Returns { command, args, shell } ready to hand to spawn/spawnSync. On POSIX
// it is an identity passthrough; on win32 it quotes and flips shell on.
export function win32SpawnArgs(command, args = []) {
  if (process.platform !== "win32") {
    return { command, args, shell: false };
  }
  return { command: winQuote(command), args: args.map(winQuote), shell: true };
}

// SIGKILL on a shell:true child only fells the cmd.exe parent — the real
// grandchild (codex/claude/node) leaks and keeps burning tokens. On win32 use
// taskkill to drop the whole tree; taskkill.exe is a real binary (no shell).
export function killProcessTree(child) {
  if (process.platform === "win32" && child && child.pid) {
    try {
      spawnSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore" });
      return;
    } catch {
      // fall through to a plain kill
    }
  }
  try {
    child.kill("SIGKILL");
  } catch {
    // already exited
  }
}

// P2: resolve whether the P5 advisory e2e tier is active for THIS run. A per-run
// override (onw start --e2e / --no-e2e → state.e2eOverride: true|false) wins over
// the policy default (project.e2e.enable); when no flag was given (undefined) the
// policy default stands, so a bare `onw start` behaves exactly as before. Pure —
// the M/L-track gate is applied separately at the P5 call site (e2e is an M/L
// economic tier), and P3 uses the negation to decide whether to author e2e tasks.
export function e2eEnabledForRun(state, policy) {
  const policyOn = Boolean(policy?.project?.e2e) && policy.project.e2e.enable !== false;
  return state?.e2eOverride === undefined ? policyOn : Boolean(state.e2eOverride);
}

// ④ Preflight helper: ONW requires a clean tree at start (so it can attribute every
// per-station change + pin the P0 tree-hash). The recurring snag is that the ONLY
// dirt is context-memory tool files (events.sqlite / state.yaml …) that the harness
// rewrites constantly and that were committed by mistake — so every run trips the
// clean-tree wall and gets a per-clone `git update-index --skip-worktree` band-aid.
// Returns the churn paths when EVERY dirty porcelain entry is under .context-memory/,
// else null — letting the CLI print a one-time root fix (untrack + gitignore) instead
// of the generic message. It NEVER relaxes the check (still exit 2); it only guides.
export function contextMemoryChurnOnly(porcelain) {
  const lines = String(porcelain ?? "")
    .split("\n")
    .map((l) => l.replace(/\s+$/, ""))
    .filter(Boolean);
  if (!lines.length) return null;
  const paths = lines.map((l) => {
    let p = l.slice(3).trim(); // strip the XY status + space
    if (p.includes(" -> ")) p = p.split(" -> ")[1]; // rename: keep the destination
    if (p.startsWith('"') && p.endsWith('"')) p = p.slice(1, -1); // unquote non-ASCII paths
    return p;
  });
  return paths.every((p) => p.startsWith(".context-memory/")) ? paths : null;
}
