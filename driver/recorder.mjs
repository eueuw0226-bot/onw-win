// ONW2 recorder (blueprint §6.1).
//
// The driver's own execution witness: spawn command → full output captured to
// evidence/<id>/runs/<run_id>.log → "run" event appended to the ledger.
// Rule inversion: any PASS claim without a run_id is a FAIL. Tests an agent ran
// by itself are its development loop and never become evidence.

import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { atomicWriteFile, ensureDir, frameworkDrift, pinDriftError, sha256Hex, shortId, win32SpawnArgs } from "./util.mjs";

// recordRun: execute argv, persist log, append ledger run event.
// Returns { run_id, exit_code, ok, log_path, output_tail }.
export function recordRun(ledger, evidenceDir, { station, label, argv, cwd, timeoutMs = 120000, env }) {
  // B2 (grill #2): re-verify the framework pin before EVERY spawn, not just at
  // station boundaries. Under adapters without an OS sandbox (claude -p) a
  // mid-station main-tree edit must die at the very next piece of evidence —
  // never run a checkpoint against tampered gates/policy first.
  // evidenceDir = <owRoot>/evidence/<change-id> is a layout invariant
  // (context.mjs); the machine routes the coded throw to T4.
  const pin = ledger.byType?.("pin")?.find?.((e) => e.payload?.scope === "one-n-workflow");
  if (pin) {
    const drift = frameworkDrift(dirname(dirname(evidenceDir)), pin.payload);
    if (drift) throw pinDriftError(drift);
  }

  const runId = shortId("run");
  const runsDir = ensureDir(join(evidenceDir, "runs"));
  const logPath = join(runsDir, `${runId}.log`);
  const started = Date.now();

  // Hermetic child env: a leaked NODE_TEST_CONTEXT makes a failing
  // `node --test` child exit 0 (measured) — exactly the kind of silent
  // verdict-flip the recorder exists to prevent. Scrub runner context vars.
  const childEnv = { ...process.env, ...(env ?? {}) };
  for (const k of Object.keys(childEnv)) {
    if (k.startsWith("NODE_TEST")) delete childEnv[k];
  }

  // win32: npm/openspec are .cmd shims — route through cmd.exe with quoted argv.
  const sp = win32SpawnArgs(argv[0], argv.slice(1));
  const result = spawnSync(sp.command, sp.args, {
    cwd,
    encoding: "utf8",
    timeout: timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
    env: childEnv,
    shell: sp.shell,
    windowsHide: true,
  });

  const durationMs = Date.now() - started;
  const stdout = result.stdout ?? "";
  const stderr = result.stderr ?? "";
  const timedOut = result.error?.code === "ETIMEDOUT";
  const spawnError = result.error && !timedOut ? String(result.error) : null;
  const exitCode = typeof result.status === "number" ? result.status : (timedOut ? 124 : 125);

  const output = [
    `# run_id: ${runId}`,
    `# argv: ${JSON.stringify(argv)}`,
    `# cwd: ${cwd}`,
    `# exit_code: ${exitCode}${timedOut ? " (timeout)" : ""}${spawnError ? ` (spawn error: ${spawnError})` : ""}`,
    `# duration_ms: ${durationMs}`,
    "",
    "## stdout",
    stdout,
    "",
    "## stderr",
    stderr,
  ].join("\n");
  atomicWriteFile(logPath, output);

  const event = ledger.append("run", {
    run_id: runId,
    station,
    label,
    argv,
    cwd,
    exit_code: exitCode,
    timed_out: timedOut,
    duration_ms: durationMs,
    output_sha256: sha256Hex(output),
    log_path: logPath,
  });

  return {
    run_id: runId,
    exit_code: exitCode,
    ok: exitCode === 0,
    timed_out: timedOut,
    duration_ms: durationMs,
    log_path: logPath,
    stdout,
    stderr,
    output_tail: tail(stdout + (stderr ? `\n${stderr}` : ""), 40),
    ledger_seq: event.seq,
  };
}

export function tail(text, lines) {
  const all = text.trimEnd().split("\n");
  return all.slice(Math.max(0, all.length - lines)).join("\n");
}

// Defensive JSON extraction for CLI stdout that may carry banner/log lines
// around the JSON document (openspec first-run pollution, measured 91/92→92/92).
// Strategy: exact parse → slice from first opening brace to each closing brace
// (scanning from the end) → line-window fallback. Bounded attempts, not O(n²).
export function extractJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    // fall through
  }
  const start = Math.min(
    ...["{", "["].map((c) => {
      const i = text.indexOf(c);
      return i === -1 ? Infinity : i;
    }),
  );
  if (!Number.isFinite(start)) return null;
  const closers = [];
  for (let i = text.length - 1; i > start && closers.length < 32; i -= 1) {
    if (text[i] === "}" || text[i] === "]") closers.push(i + 1);
  }
  for (const end of closers) {
    try {
      return JSON.parse(text.slice(start, end));
    } catch {
      // try next closer
    }
  }
  return null;
}
