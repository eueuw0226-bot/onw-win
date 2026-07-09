// Shared station plumbing: window spawning with schema enforcement,
// verdicts that MUST cite run_ids, pause construction, digest writing,
// integrity pin re-verification.

import { isAbsolute, join } from "node:path";
import { existsSync } from "node:fs";
import { getAdapter } from "../adapters/index.mjs";
import { validate } from "../validate.mjs";
import { buildPrompt, loadBrief } from "../manifest.mjs";
import { saveState } from "../context.mjs";
import { readJson, sha256Hex, canonicalJson, ensureDir, atomicWriteFile, frameworkDrift, pinDriftError } from "../util.mjs";
import { renderPauseReport } from "../render.mjs";
import { verifyChain } from "../ledger.mjs";
import { git } from "../worktree.mjs";

// Any PASS claim without a run_id is a FAIL — enforced at the API level.
export function appendVerdict(ledger, { station, subject_kind, subject_id, verdict, run_ids, confidence = null, note = "" }) {
  if (!Array.isArray(run_ids) || run_ids.length === 0) {
    throw new Error(`verdict for ${subject_kind}:${subject_id} has no run_ids — refusing (no run_id ⇒ FAIL)`);
  }
  return ledger.append("verdict", { station, subject_kind, subject_id, verdict, run_ids, confidence, note });
}

// B2 (protocol 3): every pause carries a structured `kind` — gates match on
// it exactly (e.g. the L-track standing gate vs a step-mode boundary T2),
// never on reason prose. The kind vocabulary is small and owned by call sites.
export function pauseRun(ctx, state, { trigger, kind = null, reason, options, evidence = [], details = [], data = null }) {
  const pause = {
    trigger,
    kind,
    station: state.station,
    reason,
    options,
    evidence,
    details,
    data,
    ts: new Date().toISOString(),
  };
  ctx.ledger.append("pause", { trigger, pause_kind: kind, station: state.station, reason, options: options.map((o) => o.id) });
  ensureDir(ctx.paths.reportsDir);
  atomicWriteFile(ctx.paths.pauseReport, renderPauseReport(ctx, state, pause));
  pause.report_path = ctx.paths.pauseReport;
  state.pause = pause;
  state.run_status = "paused";
  saveState(ctx, state);
  console.log(`[onw] ⏸ ${trigger} @${state.station}: ${reason}`);
  return { paused: true };
}

// The trust SUBSTRATE is the HMAC ledger chain. While it still verifies, a human
// operator — authenticated via the key-gated `decide` TTY, which the agent cannot
// run — may review the diff and vouch that a flagged change is benign, then
// `continue`; the override is recorded as a decision + a reconcile claim, so the
// audit trail stays honest (an auditor can later filter to every human override).
// If the chain itself is broken the recording substrate is compromised: keep
// abort-only (maximum friction) — you can no longer even honestly record a waiver.
export function tamperPause(ctx, state, reason, details = []) {
  const chain = verifyChain(ctx.paths.ledger, ctx.key);
  const options = [{ id: "abort", label: "abort the run; investigate evidence and ledger manually" }];
  if (chain.ok) {
    options.unshift({
      id: "continue",
      label: "you reviewed the diff below and vouch it is benign — commit it as a reconcile checkpoint and continue (recorded as a human override; requires a reason)",
    });
  }
  return pauseRun(ctx, state, {
    trigger: "T4",
    kind: "tamper",
    reason: `tamper-suspect: ${reason}${chain.ok ? "" : " [LEDGER CHAIN BROKEN — abort only]"}`,
    options,
    details,
    data: { paths: details, chain_ok: chain.ok, diff: tamperDiff(state, details) },
  });
}

// Best-effort diff of the flagged paths in the worktree, for the pause report so
// the human can see WHAT changed before vouching. Never throws (advisory only).
function tamperDiff(state, paths) {
  const wt = state.worktree?.path;
  if (!wt || !paths?.length) return null;
  try {
    const stat = git(wt, "diff", "--stat", "--", ...paths);
    const body = git(wt, "diff", "--", ...paths);
    return `${stat}\n${body}`.slice(0, 6000);
  } catch {
    return null;
  }
}

export function writeDigest(ctx, station, digest) {
  const schema = readJson(join(ctx.schemasDir, "station-digest.schema.json"));
  const problems = validate(digest, schema);
  if (problems.length) throw new Error(`digest schema violation (${station}): ${problems.join("; ")}`);
  ensureDir(ctx.paths.digestsDir);
  const path = join(ctx.paths.digestsDir, `${station}.json`);
  atomicWriteFile(path, `${JSON.stringify(digest, null, 2)}\n`);
  return path;
}

export function acceptArtifact(ctx, { station, artifact, path, value, usage = null, windowLog = null }) {
  return ctx.ledger.append("artifact_accept", {
    station,
    artifact,
    path,
    sha256: sha256Hex(canonicalJson(value)),
    usage,
    window_log: windowLog,
  });
}

// Protocol 2 invariant: a trust artifact on disk hash-matches its LATEST
// artifact_accept event AT ALL TIMES — so every driver-side rewrite goes
// through here (write + accept in one move). A mid-run `onw audit` must
// never false-alarm on a legitimate driver mutation.
export function writeTrustArtifact(ctx, station, artifact, path, value) {
  atomicWriteFile(path, `${JSON.stringify(value, null, 2)}\n`);
  return acceptArtifact(ctx, { station, artifact, path, value });
}

// B1 (protocol 2): every LLM window leaves a ledger event, success OR failure
// — window-level schema/spawn failures used to live only in run-state quotas.
// B2 (配給): events also carry prompt_lines (what the driver injected) and the
// policy budget verdict — breaches are recorded facts, not silent.
export function appendWindowEvent(ctx, { station, label, res, schemaOk = null, blocked = null, promptLines = null, manifest = null }) {
  const budget = ctx.policy.windows?.budgets?.default_input_tokens ?? null;
  const inputTokens = res.usage?.input_tokens ?? 0;
  return ctx.ledger.append("window", {
    station,
    label,
    adapter: getAdapter(ctx.policy).ADAPTER_NAME,
    ok: res.ok,
    exit_code: res.exitCode,
    timed_out: Boolean(res.timedOut),
    schema_ok: schemaOk,
    blocked,
    session_id: res.sessionId ?? null,
    turns: res.usage?.turns ?? 0,
    input_tokens: inputTokens,
    cached_input_tokens: res.usage?.cached_input_tokens ?? 0,
    output_tokens: res.usage?.output_tokens ?? 0,
    duration_ms: res.durationMs ?? 0,
    prompt_lines: promptLines,
    // B3 D7: the manifest is the driver-injected allow-list — what the agent was
    // RATIONED (blueprint §7: "driver 只注入 manifest 內檔"). Recording it makes
    // the allow-list auditable per window. The matching "超出讀取記政策事件" is the
    // AGGREGATE signal budget_exceeded below (total input beyond budget = the
    // agent pulled in context beyond the manifest): per-FILE over-read attribution
    // would need adapter file-access events the codex CLI does not surface (the
    // agent reads natively, not via structured tool events) — named here, not
    // silently dropped. A tool-call adapter (claude Read events) could refine it.
    manifest,
    budget_tokens: budget,
    budget_exceeded: budget !== null && inputTokens > budget,
  });
}

// Re-verify the framework pin: gates/policy/briefs must not drift mid-run.
export function verifyFrameworkPin(ctx) {
  const pin = ctx.ledger.byType("pin").find((e) => e.payload.scope === "one-n-workflow");
  if (!pin) return { ok: true, reason: "no pin yet (pre-P0)" };
  const drift = frameworkDrift(ctx.owRoot, pin.payload);
  return { ok: !drift, reason: drift ?? "match" };
}

// B2 (grill #2): per-spawn pin discipline for LLM windows — same posture as
// the recorder. A drifted framework must not shape one more prompt.
export function assertPinFresh(ctx) {
  const pin = verifyFrameworkPin(ctx);
  if (!pin.ok) throw pinDriftError(pin.reason);
}

// Spawn an LLM window with schema-validated structured output.
// One in-session retry on schema violation, then null (station decides).
export async function runWindow(ctx, state, {
  station,
  label,
  briefName,
  briefsDir = null, // override for role cards (runtime/roles, B2 explorers)
  files = [],
  sections = [],
  directive,
  schemaFile = null,
  sandbox,
  cwd,
  resumeSessionId = null,
  expectJson = true,
  mcpServers = [],
}) {
  assertPinFresh(ctx);
  // briefName may be an array (B2 merged P1+P2 window: both briefs, one spawn
  // — the fixed 5-brief roster stays intact, composition happens at runtime).
  const brief = [briefName].flat().map((n) => loadBrief(briefsDir ?? ctx.briefsDir, n)).join("\n\n---\n\n");
  const prompt = buildPrompt({ brief, files, sections, directive });
  // schemaFile: name under schemas/ (pinned) or an absolute path (driver-
  // composed wrapper schemas live in evidence/, outside the pin by design).
  const schemaPath = schemaFile ? (isAbsolute(schemaFile) ? schemaFile : join(ctx.schemasDir, schemaFile)) : null;
  ensureDir(ctx.paths.windowsDir);
  const logPath = join(ctx.paths.windowsDir, `${label}.log`);
  const { spawnWindow } = getAdapter(ctx.policy);

  const promptLines = prompt.split("\n").length;
  const manifest = files.map((f) => f.label); // D7: the injected allow-list
  let res = await spawnWindow({
    prompt,
    cwd,
    sandbox,
    outputSchemaPath: schemaPath,
    resumeSessionId,
    model: ctx.policy.windows?.model ?? null,
    timeoutMs: ctx.policy.windows?.timeout_ms ?? 1_800_000,
    logPath,
    mcpServers: resumeSessionId ? [] : mcpServers,
  });
  saveState(ctx, state);

  if (!expectJson) {
    appendWindowEvent(ctx, { station, label, res, promptLines, manifest });
    return { res, json: null, problems: [], promptLines };
  }

  let json = res.lastJson;
  let problems = schemaPath && json ? validate(json, readJson(schemaPath)) : json ? [] : ["final message is not valid JSON"];
  appendWindowEvent(ctx, { station, label, res, schemaOk: Boolean(json && !problems.length), promptLines, manifest });

  if ((!json || problems.length) && res.sessionId && res.ok) {
    const feedback = [
      "Your final message failed schema validation:",
      ...(problems.length ? problems.map((p) => `- ${p}`) : ["- output was not parseable JSON"]),
      "",
      "Reply with ONLY the corrected JSON object — no prose, no code fences.",
    ].join("\n");
    assertPinFresh(ctx);
    res = await spawnWindow({
      prompt: feedback,
      cwd,
      sandbox,
      outputSchemaPath: schemaPath,
      resumeSessionId: res.sessionId,
      model: ctx.policy.windows?.model ?? null,
      timeoutMs: ctx.policy.windows?.timeout_ms ?? 1_800_000,
      logPath: join(ctx.paths.windowsDir, `${label}-retry.log`),
    });
    saveState(ctx, state);
    json = res.lastJson;
    problems = schemaPath && json ? validate(json, readJson(schemaPath)) : json ? [] : ["final message is not valid JSON"];
    appendWindowEvent(ctx, { station, label: `${label}-retry`, res, schemaOk: Boolean(json && !problems.length), promptLines: feedback.split("\n").length });
  }

  if (!json || problems.length) {
    return { res, json: null, problems, promptLines };
  }
  return { res, json, problems: [], promptLines };
}

// Parallel sibling of runWindow, for INDEPENDENT read-only windows (the B2
// explorers). The codex spawns run concurrently — spawnWindow touches no shared
// state (its own child process + its own log file) — but EVERY ledger append and
// state write is deferred to a SERIAL phase in deterministic spec order, because
// the ledger is a hash-linked chain and a concurrent append would race prev_hash
// and corrupt the audit chain. Returns one { res, json, problems } per spec, in
// input order. Use ONLY where the windows do not write the tree and do not
// depend on one another (⇒ a fresh session each; no resumeSessionId).
export async function runWindowsParallel(ctx, state, specs) {
  if (!specs.length) return [];
  assertPinFresh(ctx);
  ensureDir(ctx.paths.windowsDir);
  const { spawnWindow } = getAdapter(ctx.policy);
  const model = ctx.policy.windows?.model ?? null;
  const timeoutMs = ctx.policy.windows?.timeout_ms ?? 1_800_000;

  const prepared = specs.map((spec) => {
    const brief = [spec.briefName].flat().map((n) => loadBrief(spec.briefsDir ?? ctx.briefsDir, n)).join("\n\n---\n\n");
    const prompt = buildPrompt({ brief, files: spec.files ?? [], sections: spec.sections ?? [], directive: spec.directive });
    const schemaPath = spec.schemaFile ? (isAbsolute(spec.schemaFile) ? spec.schemaFile : join(ctx.schemasDir, spec.schemaFile)) : null;
    return { spec, prompt, schemaPath, promptLines: prompt.split("\n").length, manifest: (spec.files ?? []).map((f) => f.label) };
  });

  // parallel phase — pure I/O, no ledger/state writes
  const spawned = await Promise.all(prepared.map((p) => spawnWindow({
    prompt: p.prompt,
    cwd: p.spec.cwd,
    sandbox: p.spec.sandbox,
    outputSchemaPath: p.schemaPath,
    resumeSessionId: null,
    model,
    timeoutMs,
    logPath: join(ctx.paths.windowsDir, `${p.spec.label}.log`),
    mcpServers: p.spec.mcpServers ?? [],
  })));

  // serial phase — validate, one in-session schema-retry, ledger append; ORDER
  const out = [];
  for (let i = 0; i < prepared.length; i++) {
    const { spec, schemaPath, promptLines, manifest } = prepared[i];
    let res = spawned[i];
    let json = res.lastJson;
    let problems = schemaPath && json ? validate(json, readJson(schemaPath)) : json ? [] : ["final message is not valid JSON"];
    appendWindowEvent(ctx, { station: spec.station, label: spec.label, res, schemaOk: Boolean(json && !problems.length), promptLines, manifest });
    if ((!json || problems.length) && res.sessionId && res.ok) {
      const feedback = [
        "Your final message failed schema validation:",
        ...(problems.length ? problems.map((p) => `- ${p}`) : ["- output was not parseable JSON"]),
        "",
        "Reply with ONLY the corrected JSON object — no prose, no code fences.",
      ].join("\n");
      assertPinFresh(ctx);
      res = await spawnWindow({
        prompt: feedback,
        cwd: spec.cwd,
        sandbox: spec.sandbox,
        outputSchemaPath: schemaPath,
        resumeSessionId: res.sessionId,
        model,
        timeoutMs,
        logPath: join(ctx.paths.windowsDir, `${spec.label}-retry.log`),
      });
      json = res.lastJson;
      problems = schemaPath && json ? validate(json, readJson(schemaPath)) : json ? [] : ["final message is not valid JSON"];
      appendWindowEvent(ctx, { station: spec.station, label: `${spec.label}-retry`, res, schemaOk: Boolean(json && !problems.length), promptLines: feedback.split("\n").length });
    }
    out.push({ res, json: (!json || problems.length) ? null : json, problems });
  }
  saveState(ctx, state);
  return out;
}

export function fileExistsInRepo(repoRoot, relPath) {
  return existsSync(join(repoRoot, relPath));
}

export function normWs(s) {
  return s.replace(/\s+/g, " ").trim();
}
