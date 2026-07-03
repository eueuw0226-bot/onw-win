// P1 Frame — LLM window (read-only sandbox; the artifact comes back as the
// final message and the DRIVER writes it to disk — the framing agent has a
// zero write surface).
//
// G14 fix: every RQ must quote the user story verbatim; the driver literally
// checks the quote is a substring of the story file (whitespace-normalized).
//
// B2 merged topology: when the P0 prejudge said "merged" (small story — the S
// economy, blueprint §3 P1 / §4 S=4窗), this station spawns ONE window that
// carries BOTH the frame and map briefs and returns {system_spec, impact_map}.
// The driver validates each part against its own pinned schema, accepts both
// artifacts, and P2 then skips its window (deterministic risk/track only).

import { join } from "node:path";
import { fileEntry } from "../manifest.mjs";
import { readJson, writeJson, readTextOr } from "../util.mjs";
import { lsFilesCapped } from "../worktree.mjs";
import { validate } from "../validate.mjs";
import { checkImpactMap } from "./p2-map.mjs";
import { codeMapSection, codegraphMcpDirective, codegraphMcpServers } from "../codegraph.mjs";
import { acceptArtifact, normWs, pauseRun, runWindow, writeDigest, writeTrustArtifact } from "./common.mjs";

export async function run(ctx, state) {
  if (state.window_plan === "merged") return runMerged(ctx, state);

  const files = storyFiles(ctx, state);
  const sections = [];
  if (state.answers?.length) {
    sections.push({
      name: "human-answers-to-open-questions",
      content: state.answers.map((a) => `- ${a.question}: ${a.answer}`).join("\n"),
    });
  }

  const { res, json, problems } = await runWindow(ctx, state, {
    station: "p1",
    label: `p1-frame-a${state.station_attempt}`,
    briefName: "frame",
    files,
    sections,
    directive: [
      `change_id: ${ctx.changeId}`,
      `Convert the user story at ${state.story_path} into the system-spec JSON described by your output schema.`,
      "Every RQ must carry user_story_quote copied VERBATIM from the story file.",
      "Classify each open question blocking or assumable; assumable ones need an explicit assumption.",
    ].join("\n"),
    schemaFile: "system-spec.schema.json",
    sandbox: "read-only",
    cwd: ctx.repoRoot,
  });

  if (!json) {
    return { stationFail: `frame window produced no schema-valid system-spec: ${problems.join("; ")}` };
  }

  const issues = checkSystemSpec(ctx, state, json);
  if (issues.length) {
    return { stationFail: `system-spec rejected by driver checks: ${issues.join("; ")}` };
  }

  const paused = blockingQuestionsPause(ctx, state, json);
  if (paused) return paused;

  writeJson(ctx.paths.systemSpec, json);
  acceptArtifact(ctx, {
    station: "p1",
    artifact: "system-spec",
    path: ctx.paths.systemSpec,
    value: json,
    usage: res.usage,
    windowLog: join(ctx.paths.windowsDir, `p1-frame-a${state.station_attempt}.log`),
  });
  seedRqLedger(ctx, json);

  writeDigest(ctx, "p1", {
    station: "p1",
    change_id: ctx.changeId,
    status: "ok",
    decisions: [
      `${json.rqs.length} RQs framed`,
      ...json.open_questions.filter((q) => q.severity === "assumable").map((q) => `assumed: ${q.id} → ${q.assumption}`),
    ],
    open_items: [],
    risk_flags: [],
    metrics: { rq_count: json.rqs.length, open_questions: json.open_questions.length },
  });

  return { advance: true };
}

// --- merged P1+P2 (B2) ------------------------------------------------------

async function runMerged(ctx, state) {
  // Wrapper schema composed at runtime from the two PINNED component schemas
  // into evidence/ (pin-excluded): single source, no drift, strict-friendly.
  const strip = ({ $schema, $id, ...rest }) => rest;
  const wrapper = {
    type: "object",
    additionalProperties: false,
    required: ["system_spec", "impact_map"],
    properties: {
      system_spec: strip(readJson(join(ctx.schemasDir, "system-spec.schema.json"))),
      impact_map: strip(readJson(join(ctx.schemasDir, "impact-map.schema.json"))),
    },
  };
  const wrapperPath = join(ctx.evidenceDir, "frame-map.schema.json");
  writeJson(wrapperPath, wrapper);

  const sections = [];
  if (state.answers?.length) {
    sections.push({
      name: "human-answers-to-open-questions",
      content: state.answers.map((a) => `- ${a.question}: ${a.answer}`).join("\n"),
    });
  }
  sections.push({ name: "tracked-files", content: lsFilesCapped(ctx.repoRoot) });
  // Same code-map the split P2 mapper gets (advisory; null ⇒ today's behavior).
  const codeMap = codeMapSection(ctx);
  const codegraphMcp = codegraphMcpDirective(ctx);
  const mcpServers = codegraphMcpServers(ctx, "p1p2");
  if (codeMap) sections.push(codeMap);

  const label = `p1p2-frame-map-a${state.station_attempt}`;
  const { res, json, problems } = await runWindow(ctx, state, {
    station: "p1",
    label,
    briefName: ["frame", "map"],
    files: storyFiles(ctx, state),
    sections,
    directive: [
      `change_id: ${ctx.changeId}`,
      "This is a MERGED window (small change): do the frame job, then the map job, in one session.",
      `1. Convert the user story at ${state.story_path} into the system-spec (frame brief rules; verbatim user_story_quote per RQ).`,
      "2. Trace every RQ onto this codebase into the impact-map (map brief rules; only real paths -- each one is verified).",
      ...(codegraphMcp ? [codegraphMcp] : []),
      ...(codeMap
        ? ["A compiler-derived code-map section is provided -- use it to trace RQs to code before opening files; fall back to reading files only where it is silent (e.g. non-TypeScript code)."]
        : []),
      "Assess baseline trust ONLY for the regions this change touches; estimate risk inputs honestly.",
      'End with ONLY this JSON object: {"system_spec": <system-spec JSON>, "impact_map": <impact-map JSON>}.',
    ].join("\n"),
    schemaFile: wrapperPath,
    sandbox: "read-only",
    cwd: ctx.repoRoot,
    mcpServers,
  });

  if (!json) {
    return { stationFail: `merged frame+map window produced no schema-valid output: ${problems.join("; ")}` };
  }

  // Belt and suspenders: validate each part against its own pinned schema
  // (precise errors; guards the wrapper composition itself).
  const sysProblems = validate(json.system_spec, readJson(join(ctx.schemasDir, "system-spec.schema.json")));
  const mapProblems = validate(json.impact_map, readJson(join(ctx.schemasDir, "impact-map.schema.json")));
  if (sysProblems.length || mapProblems.length) {
    return { stationFail: `merged output failed component schemas: ${[...sysProblems, ...mapProblems].join("; ")}` };
  }

  const issues = [
    ...checkSystemSpec(ctx, state, json.system_spec),
    ...checkImpactMap(ctx, json.system_spec, json.impact_map),
  ];
  if (issues.length) {
    return { stationFail: `merged frame+map rejected by driver checks: ${issues.join("; ")}` };
  }

  const paused = blockingQuestionsPause(ctx, state, json.system_spec);
  if (paused) return paused;

  const windowLog = join(ctx.paths.windowsDir, `${label}.log`);
  writeJson(ctx.paths.systemSpec, json.system_spec);
  acceptArtifact(ctx, {
    station: "p1",
    artifact: "system-spec",
    path: ctx.paths.systemSpec,
    value: json.system_spec,
    usage: res.usage,
    windowLog,
  });
  seedRqLedger(ctx, json.system_spec);
  writeJson(ctx.paths.impactMap, json.impact_map);
  acceptArtifact(ctx, {
    station: "p1",
    artifact: "impact-map",
    path: ctx.paths.impactMap,
    value: json.impact_map,
    usage: null, // window usage already attributed on the system-spec accept
    windowLog,
  });

  writeDigest(ctx, "p1", {
    station: "p1",
    change_id: ctx.changeId,
    status: "ok",
    decisions: [
      "merged frame+map window (S prejudge)",
      `${json.system_spec.rqs.length} RQs framed; ${json.impact_map.entries.length} impact entries`,
      ...json.system_spec.open_questions.filter((q) => q.severity === "assumable").map((q) => `assumed: ${q.id} → ${q.assumption}`),
    ],
    open_items: [],
    risk_flags: [],
    metrics: { rq_count: json.system_spec.rqs.length, open_questions: json.system_spec.open_questions.length },
  });

  return { advance: true };
}

// --- shared helpers ---------------------------------------------------------

function storyFiles(ctx, state) {
  const files = [fileEntry(ctx.repoRoot, state.story_path)];
  for (const optional of ["specs/onw-baseline/spec-index.md", "specs/onw-baseline/freeze-scope-latest.json"]) {
    const content = readTextOr(join(ctx.repoRoot, optional), "");
    if (content) files.push({ label: optional, content });
  }
  return files;
}

// Driver-side checks beyond schema — identical in both topologies.
function checkSystemSpec(ctx, state, json) {
  const issues = [];
  if (json.change_id !== ctx.changeId) issues.push(`change_id mismatch: ${json.change_id}`);
  const story = normWs(readTextOr(join(ctx.repoRoot, state.story_path)));
  for (const rq of json.rqs) {
    if (!story.includes(normWs(rq.user_story_quote))) {
      issues.push(`${rq.rq_id}: user_story_quote is not a verbatim substring of the story`);
    }
  }
  for (const oq of json.open_questions) {
    if (oq.severity === "assumable" && (!oq.assumption || !oq.assumption.trim())) {
      issues.push(`${oq.id}: assumable question without an explicit assumption`);
    }
  }
  return issues;
}

function blockingQuestionsPause(ctx, state, systemSpec) {
  const blocking = systemSpec.open_questions.filter((q) => q.severity === "blocking");
  const answered = new Set((state.answers ?? []).map((a) => a.question_id));
  const unanswered = blocking.filter((q) => !answered.has(q.id));
  if (!unanswered.length) return null;
  return pauseRun(ctx, state, {
    trigger: "T3",
    kind: "blocking-question",
    reason: `${unanswered.length} blocking open question(s) — intent only a human can settle`,
    details: unanswered.map((q) => `${q.id}: ${q.question}`),
    data: { questions: unanswered.map((q) => ({ id: q.id, question: q.question })) },
    options: [
      { id: "answer", label: "answer the questions interactively (then resume re-runs P1)" },
      { id: "abort", label: "abort the run" },
    ],
  });
}

// Seed the RQ ledger (single-file lifecycle, G5/G6)
function seedRqLedger(ctx, systemSpec) {
  const rqLedger = {
    change_id: ctx.changeId,
    rows: systemSpec.rqs.map((rq) => ({
      rq_id: rq.rq_id,
      user_story_quote: rq.user_story_quote,
      openspec_refs: [],
      plan: { delta_files: [], task_ids: [], test_refs: [] },
      implemented: { checkpoint_run_ids: [], files: [], fail_to_pass: [] },
      verified: { verdict: "pending", run_ids: [], confidence: null },
      grill: { alignment: "pending", evidence: [] },
      deferral: null,
    })),
  };
  writeTrustArtifact(ctx, "p1", "rq-ledger", ctx.paths.rqLedger, rqLedger);
}
