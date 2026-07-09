// P5 e2e environment provisioning — kevin `environment-provisioner` parity,
// adapted to ONW's worktree isolation.
//
// Just-in-time and ADVISORY: right before the P5 Playwright suite, bring the
// full app stack up IN THE WORKTREE (db push + seed + start backend/frontend),
// poll health, hand off; tear it all down afterwards. A blocked provision
// (servers never healthy, db/seed failed) is recorded ONLY as advisory evidence
// in environment-ready.json — never a verdict, never a `run` failure the gate
// battery can see, so e2e can never bounce P5, burn the red quota, or block P6.
//
// Boundary (mirrors PILOT.md preflight): the DB/Redis DAEMON is NOT started
// here — that is the human's preflight responsibility. This starts the app's
// OWN backend/frontend servers and runs the project's db push/seed against the
// already-running database. Defaults in policy.project.e2e.provision are the
// kevin canonical shape (backend :4000 /api/v1, frontend :5173, prisma seed).

import { spawn } from "node:child_process";
import { get as httpGet } from "node:http";
import { get as httpsGet } from "node:https";
import { copyFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { recordRun } from "./recorder.mjs";
import { deriveTopology, derivedHealthUrl } from "./topology.mjs";
import { win32SpawnArgs, killProcessTree, writeJson, ensureDir } from "./util.mjs";
import { git } from "./worktree.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// One HTTP GET. Resolves true on any response with status < 500 (the server is
// listening and answering — a 401/404 still proves it is up), false on a
// connection error or timeout. Node built-in: no external curl dependency.
function probe(url, timeoutMs = 3000) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (ok) => {
      if (!done) {
        done = true;
        resolve(ok);
      }
    };
    const lib = url.startsWith("https:") ? httpsGet : httpGet;
    let req;
    try {
      req = lib(url, (res) => {
        res.resume(); // drain so the socket can close
        finish((res.statusCode ?? 500) < 500);
      });
    } catch {
      finish(false);
      return;
    }
    req.on("error", () => finish(false));
    req.setTimeout(timeoutMs, () => {
      req.destroy();
      finish(false);
    });
  });
}

// Poll health_url once a second until a healthy response or the deadline.
async function waitHealthy(url, readyTimeoutMs) {
  const deadline = Date.now() + readyTimeoutMs;
  // first probe immediately (reuseExistingServer case), then every 1s
  for (;;) {
    if (await probe(url)) return true;
    if (Date.now() >= deadline) return false;
    await sleep(1000);
  }
}

// Spawn a LONG-RUNNING server: do NOT await its exit; keep the child handle so
// teardown can kill the whole process tree. Output is not captured (the e2e run
// log + the health poll are the evidence); a server that fails to bind is caught
// by the health timeout, not by parsing its stdout.
function spawnServer(server, wtPath) {
  const cwd = join(wtPath, server.cwd ?? ".");
  const sp = win32SpawnArgs(server.argv[0], server.argv.slice(1));
  const child = spawn(sp.command, sp.args, {
    cwd,
    shell: sp.shell,
    windowsHide: true,
    stdio: "ignore",
    env: { ...process.env, ...(server.env ?? {}) },
  });
  child.unref?.(); // the driver must not be kept alive by a server it will kill
  return child;
}

// .env is typically gitignored, so `git worktree add` never checks it out — but
// the servers read it. Copy the listed files from the main tree into the
// worktree before boot; teardown removes the copies (or restores them if the repo
// tracks .env — see removeEnvFiles). The main tree is the untouched source.
function copyEnvFiles(repoRoot, wtPath, envFiles = []) {
  const copied = [];
  for (const rel of envFiles) {
    const src = join(repoRoot, rel);
    if (!existsSync(src)) continue; // missing .env: servers may boot from process env / .env.example
    const dst = join(wtPath, rel);
    ensureDir(dirname(dst));
    copyFileSync(src, dst);
    copied.push(rel);
  }
  return copied;
}

// Teardown counterpart of copyEnvFiles. The common case is a gitignored .env that
// copyEnvFiles created fresh in the worktree → delete it. BUT some repos TRACK
// .env (force-added / committed "for shared dev setup"); then `git worktree add`
// already checked it out, so a plain rmSync leaves an uncommitted DELETION that
// P6's clean-worktree audit reads as tamper (false T4 — the run cannot land even
// though nothing was tampered). For a tracked file, restore the committed version
// with `git checkout` instead — this also undoes any copyEnvFiles overwrite, so
// the worktree ends byte-identical to its HEAD and P6 stays clean either way.
function removeEnvFiles(wtPath, envFiles = []) {
  for (const rel of envFiles) {
    try {
      // `git ls-files` lists the path iff it is tracked (exit 0, empty if not).
      const tracked = git(wtPath, "ls-files", "--", rel).trim() !== "";
      if (tracked) git(wtPath, "checkout", "--", rel);
      else rmSync(join(wtPath, rel), { force: true });
    } catch {
      // best effort — the worktree is removed at P6 anyway
    }
  }
}

// checkResetGuard: a db.steps sequence that RESETS (wipes) the DB runs against
// whatever DATABASE_URL the copied .env carries; if that points at a shared/prod
// DB the reset destroys it. Before running the steps we scan the copied env files
// for a connection string and require a disposable-DB marker — matching ONLY the
// marker substring, never the DB dialect, so this stays DB-agnostic. Returns { state }:
//   "disabled"   — reset_guard [] / absent: caller runs steps unguarded
//   "unverified" — guard on but no DATABASE_URL found: caller proceeds (can't judge)
//   "ok"         — every URL found contains a marker: safe to wipe
//   "unsafe"     — a URL is missing every marker: caller must block (advisory)
export function checkResetGuard(wtPath, cfg) {
  const markers = cfg.db?.reset_guard;
  if (!Array.isArray(markers) || markers.length === 0) return { state: "disabled" };
  const urls = [];
  for (const rel of cfg.env_files ?? []) {
    let text;
    try {
      text = readFileSync(join(wtPath, rel), "utf8");
    } catch {
      continue; // env file absent in the worktree ⇒ nothing to inspect
    }
    for (const m of text.matchAll(/^\s*(?:DATABASE_URL|DB_URL|MONGODB_URI|MYSQL_URL|POSTGRES_URL)\s*=\s*(.+?)\s*$/gim)) {
      urls.push(m[1].replace(/^["']|["']$/g, "").trim());
    }
  }
  if (urls.length === 0) return { state: "unverified", urls };
  const lc = markers.map((s) => String(s).toLowerCase());
  const safe = urls.every((u) => lc.some((mk) => u.toLowerCase().includes(mk)));
  return { state: safe ? "ok" : "unsafe", urls };
}

// isolatedDbUrl: rewrite the db-name segment of a URL-style DSN so e2e targets a
// dedicated throwaway DB. Handles scheme://authority/DBNAME?query — the db name is
// the segment between the authority's first "/" and the "?"/"#"/end. A DSN with no
// such segment (e.g. a SQLite file path, or a bare host with no db) is returned
// unchanged with changed:false, so the caller leaves it to reset_guard's judgement.
// Pure string surgery ⇒ DB-agnostic (postgres/mysql/mongo URLs all share this shape).
export function isolatedDbUrl(url, { database = null, suffix = "_e2e" } = {}) {
  const m = String(url).match(/^([a-z][a-z0-9+.-]*:\/\/[^/]+\/)([^/?#]+)(.*)$/i);
  if (!m) return { url, changed: false, db: null };
  const [, head, name, tail] = m;
  const next = database ?? `${name}${suffix}`;
  if (next === name) return { url, changed: false, db: name };
  return { url: `${head}${next}${tail}`, changed: true, from: name, db: next };
}

// isolateEnvDbUrls: rewrite DATABASE_URL (+ siblings) in the WORKTREE's copied env
// files to an isolated e2e DB (<dev-db> + e2e_suffix, or e2e_database if pinned).
// Mutates ONLY the worktree copy — the main-tree .env is never touched, so there is
// nothing to switch back and a crash mid-run cannot strand the developer's env. The
// _e2e-marked URL it produces also satisfies reset_guard automatically. Returns a
// per-rewrite summary ({file, from, to}[]) for environment-ready.json.
function isolateEnvDbUrls(wtPath, cfg) {
  const { e2e_database = null, e2e_suffix = "_e2e" } = cfg.db ?? {};
  const summary = [];
  for (const rel of cfg.env_files ?? []) {
    const p = join(wtPath, rel);
    let text;
    try {
      text = readFileSync(p, "utf8");
    } catch {
      continue; // env file absent in the worktree ⇒ nothing to rewrite
    }
    let touched = false;
    const next = text.replace(
      /^(\s*(?:DATABASE_URL|DB_URL|MONGODB_URI|MYSQL_URL|POSTGRES_URL)\s*=\s*)(["']?)(.+?)\2(\s*)$/gim,
      (whole, key, quote, val, trail) => {
        const r = isolatedDbUrl(val, { database: e2e_database, suffix: e2e_suffix });
        if (!r.changed) return whole;
        touched = true;
        summary.push({ file: rel, from: r.from, to: r.db });
        return `${key}${quote}${r.url}${quote}${trail}`;
      },
    );
    if (touched) writeFileSync(p, next, "utf8");
  }
  return summary;
}

// provision: bring up DB + servers in the worktree. Returns one of:
//   { skipped: true,  handles: [] }                        — no provision config (caller runs e2e directly: legacy behaviour)
//   { ready: true,    handles, reportPath }                — stack up → run e2e
//   { ready: false,   handles, blocked_reason, reportPath }— blocked (advisory) → do NOT run e2e
// `handles` is ALWAYS present (even on block / partial bring-up) so the caller's
// finally can always tear down whatever started.
export async function provision(ctx, state, wt) {
  const cfg = ctx.policy?.project?.e2e?.provision;
  if (!cfg || cfg.enable === false) return { skipped: true, handles: [] };

  const handles = [];
  const report = {
    status: "blocked",
    track: state?.track ?? null,
    env_files: [],
    db: { steps: {}, step_run_ids: [] },
    servers: [],
    smoke: "skipped",
    blocked_reason: null,
  };
  ensureDir(ctx.paths.artifactsDir);
  const reportPath = join(ctx.paths.artifactsDir, "environment-ready.json");

  const finishBlocked = (reason) => {
    report.status = "blocked";
    report.blocked_reason = reason;
    writeJson(reportPath, report);
    return { ready: false, handles, blocked_reason: reason, reportPath };
  };

  // 1) .env into the worktree (gitignored ⇒ absent from the checkout)
  report.env_files = copyEnvFiles(ctx.repoRoot, wt.path, cfg.env_files);

  // 1a) isolate the e2e DB (opt-in: db.isolate). Rewrite the WORKTREE COPY's
  // DATABASE_URL to a dedicated throwaway DB (<dev-db>_e2e) so the reset never
  // touches the dev DB. Only the copy is mutated ⇒ the dev .env is untouched, so
  // there is nothing to restore and a crash cannot strand it. The steps below
  // (prisma db push --force-reset) create the isolated DB if it does not yet exist;
  // a tool that will not auto-create supplies its own create command as the first
  // db.step (project-owned argv, same DB-agnostic mechanism as the reset step).
  if (cfg.db?.isolate) {
    report.db.isolated = isolateEnvDbUrls(wt.path, cfg);
  }

  // 1b) reset guard — the db.steps may WIPE the DB the copied .env points at.
  // Refuse (advisory block) if that DATABASE_URL doesn't look like a disposable
  // test DB, so a shared/prod URL is never destroyed. DB-agnostic (marker match only).
  const guard = checkResetGuard(wt.path, cfg);
  report.db.reset_guard = guard.state;
  if (guard.state === "unsafe") {
    return finishBlocked(
      `db reset guard: E2E DATABASE_URL doesn't look like a disposable test DB ` +
        `(need one of: ${cfg.db.reset_guard.join(", ")}). Refusing to run db.steps that may WIPE it. ` +
        `Point E2E at a throwaway DB, or set project.e2e.provision.db.reset_guard: [] to bypass.`,
    );
  }

  // 2) DB steps — one-shot, via recordRun (pin re-verified, ledgered as `run`)
  for (const step of cfg.db?.steps ?? []) {
    const r = recordRun(ctx.ledger, ctx.evidenceDir, {
      station: "p5",
      label: `p5-provision-${step.label}`,
      argv: step.argv,
      cwd: join(wt.path, step.cwd ?? "."),
      timeoutMs: step.timeout_ms ?? 120000,
      env: step.env,
    });
    report.db.steps[step.label] = r.ok ? "pass" : "fail";
    report.db.step_run_ids.push(r.run_id);
    if (!r.ok) return finishBlocked(`db step '${step.label}' failed (run ${r.run_id}, exit ${r.exit_code})`);
  }

  // 3) Servers — long-running: spawn, don't await, poll health.
  // health_url is DERIVED from the project's own config (deriveTopology: backend
  // .env PORT / main.ts setGlobalPrefix, frontend vite server.port) unless a
  // server pins an explicit health_url override in policy. This removes the
  // per-target manual policy edit the kevin-canonical hardcoded shape used to
  // force (US-040 had to hand-fix :4000/api/v1 → :3000/api before it could start).
  const topology = deriveTopology(ctx.repoRoot, {
    backendCwd: cfg.servers?.find((s) => s.name === "backend")?.cwd,
    frontendCwd: cfg.servers?.find((s) => s.name === "frontend")?.cwd,
  });
  report.topology = topology;
  for (const s of cfg.servers ?? []) {
    const healthUrl = s.health_url ?? derivedHealthUrl(s.name, topology);
    if (!healthUrl) {
      return finishBlocked(`server '${s.name}' has no health_url and none could be derived — add an explicit health_url in policy`);
    }
    const child = spawnServer(s, wt.path);
    handles.push({ name: s.name, child });
    const startedAt = Date.now();
    const healthy = await waitHealthy(healthUrl, s.ready_timeout_ms ?? 60000);
    report.servers.push({
      name: s.name,
      pid: child.pid ?? null,
      health_url: healthUrl,
      health_url_source: s.health_url ? "policy override" : "derived",
      health: healthy ? "ok" : "timeout",
      waited_ms: Date.now() - startedAt,
    });
    if (!healthy) return finishBlocked(`server '${s.name}' not healthy at ${healthUrl} within ${s.ready_timeout_ms ?? 60000}ms`);
  }

  // 4) Optional smoke — one-shot recordRun (login → API → frontend, kevin-style)
  if (cfg.smoke && Array.isArray(cfg.smoke.argv)) {
    const r = recordRun(ctx.ledger, ctx.evidenceDir, {
      station: "p5",
      label: "p5-provision-smoke",
      argv: cfg.smoke.argv,
      cwd: join(wt.path, cfg.smoke.cwd ?? "."),
      timeoutMs: cfg.smoke.timeout_ms ?? 60000,
      env: cfg.smoke.env,
    });
    report.smoke = r.ok ? "pass" : "fail";
    if (!r.ok) return finishBlocked(`smoke test failed (run ${r.run_id}, exit ${r.exit_code})`);
  }

  report.status = "ready";
  writeJson(reportPath, report);
  return { ready: true, handles, reportPath };
}

// teardown: kill every started server's process tree and remove the copied
// .env. Idempotent and exception-safe — always call it from a finally, before
// the worktree is removed at P6 (a live server would hold file locks).
export function teardown(ctx, wt, handles = []) {
  for (const h of handles) {
    try {
      killProcessTree(h.child);
    } catch {
      // already exited
    }
  }
  const envFiles = ctx.policy?.project?.e2e?.provision?.env_files ?? [];
  if (wt?.path) removeEnvFiles(wt.path, envFiles);
}
