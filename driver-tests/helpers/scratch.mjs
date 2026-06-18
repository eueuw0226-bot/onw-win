// Dry-run helpers: scratch target repo + queue-based codex stub.
// The stub serves canned responses in call order and only advances its cursor
// AFTER completing — so a SIGKILL mid-window replays the same response on
// resume (mirrors real resume semantics cheaply).

import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// fileURLToPath (not URL.pathname): on win32 .pathname yields "/D:/..." which
// join()s into the bogus "D:\D:\...", breaking every scratch-based dev test on
// Windows. fileURLToPath returns the native "D:\..." path. (pilot dev-test fix)
export const FRAMEWORK_ROOT = fileURLToPath(new URL("../..", import.meta.url)).replace(/[\\/]$/, "");

export function gitq(cwd, ...args) {
  return execFileSync("git", args, { cwd, encoding: "utf8" });
}

// Minimal brownfield target: calc lib + green test + specs index + framework
// runtime essentials (policy/schemas/briefs) copied from the real framework.
//
// The copied policy is PINNED to forced-M + prejudge-off by default: the
// machine-mechanics tests must not change topology whenever the real
// policy.json moves (B2 made tracks real). Track behavior is tested by the
// dedicated B2 suites via the `policy` override.
export function makeScratchRepo({ policy = null } = {}) {
  const root = mkdtempSync(join(tmpdir(), "onw-dry-"));
  gitq(root, "init", "-b", "main");

  mkdirSync(join(root, "src"), { recursive: true });
  mkdirSync(join(root, "tests"), { recursive: true });
  mkdirSync(join(root, "specs"), { recursive: true });
  mkdirSync(join(root, "change-requests"), { recursive: true });

  writeFileSync(join(root, "package.json"), JSON.stringify({
    name: "scratch",
    type: "module",
    private: true,
    scripts: { test: 'node --test "tests/*.test.mjs"' },
  }, null, 2));
  writeFileSync(join(root, "src", "calc.mjs"), "export function add(a, b) {\n  return a + b;\n}\n");
  writeFileSync(join(root, "tests", "calc.test.mjs"), [
    "import { test } from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { add } from '../src/calc.mjs';",
    "test('add', () => assert.equal(add(1, 2), 3));",
    "",
  ].join("\n"));
  writeFileSync(join(root, "specs", "spec-index.md"), "# Scratch spec index\n\n- calc: src/calc.mjs\n");
  writeFileSync(join(root, "change-requests", "story.md"), [
    "# Story: multiply",
    "",
    "As a calc user I want a multiply function that returns the product of two numbers,",
    "so that I can compute products without repeating addition.",
    "",
    "## Acceptance",
    "- AC1: multiply(3, 4) returns 12",
    "- AC2: existing add behavior unchanged",
    "",
    "## Non-goals",
    "- no division",
    "",
  ].join("\n"));

  const ow = join(root, "one-n-workflow");
  mkdirSync(ow, { recursive: true });
  cpSync(join(FRAMEWORK_ROOT, "policy.json"), join(ow, "policy.json"));
  cpSync(join(FRAMEWORK_ROOT, "schemas"), join(ow, "schemas"), { recursive: true });
  cpSync(join(FRAMEWORK_ROOT, "runtime"), join(ow, "runtime"), { recursive: true });

  const pPath = join(ow, "policy.json");
  const p = JSON.parse(readFileSync(pPath, "utf8"));
  p.tracks = { forced: "M", prejudge: { s_max_story_lines: 0 } };
  // The scratch repo is a flat zero-dep `node --test` calc lib, NOT a
  // src/backend|src/frontend monorepo. The shipped policy points project.test at
  // the fast-test wrapper ({ow}/tools/fast-test/run.mjs), which (a) is not copied
  // into the scratch ow and (b) finds no backend/frontend steps here anyway — so
  // it red-baselines every dry run at P0. Point project.test at the repo's real
  // runner instead. (tools/ is intentionally not copied.)
  p.project = p.project ?? {};
  p.project.test = { argv: ["node", "--test", "tests/calc.test.mjs"], timeout_ms: 120000 };
  delete p.project.test_targeted;
  // Code-graph off by default in scratch repos (synthetic, non-TS): keeps the
  // station/dry suites hermetic (no scip-typescript spawn). The dedicated
  // codegraph suite exercises it directly; a test may re-enable via override.
  if (p.project?.codegraph) p.project.codegraph.enable = false;
  deepMerge(p, policy ?? {});
  writeFileSync(pPath, `${JSON.stringify(p, null, 2)}\n`);

  gitq(root, "add", "-A");
  gitq(root, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-m", "scratch baseline");
  return root;
}

function deepMerge(target, src) {
  for (const [k, v] of Object.entries(src)) {
    if (v && typeof v === "object" && !Array.isArray(v) && target[k] && typeof target[k] === "object" && !Array.isArray(target[k])) {
      deepMerge(target[k], v);
    } else {
      target[k] = v;
    }
  }
  return target;
}

export function writeQueueStub(dir) {
  const stub = join(dir, "codex-stub.mjs");
  writeFileSync(stub, [
    "#!/usr/bin/env node",
    "import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';",
    "import { join, dirname, isAbsolute } from 'node:path';",
    "const queue = process.env.ONW_STUB_QUEUE;",
    "const args = process.argv.slice(2);",
    "const argAfter = (f) => { const i = args.indexOf(f); return i === -1 ? null : args[i + 1]; };",
    "const cwd = argAfter('-C') || process.cwd();",
    "const oPath = argAfter('-o');",
    "let stdin = '';",
    "process.stdin.setEncoding('utf8');",
    "for await (const c of process.stdin) stdin += c;",
    "const cursorFile = join(queue, 'cursor');",
    "const cursor = existsSync(cursorFile) ? parseInt(readFileSync(cursorFile, 'utf8'), 10) || 0 : 0;",
    "const respFile = join(queue, cursor + '.json');",
    "if (!existsSync(respFile)) { console.error('stub queue exhausted at ' + cursor); process.exit(1); }",
    "writeFileSync(join(queue, 'prompt-' + cursor + '.txt'), stdin);",
    "const resp = JSON.parse(readFileSync(respFile, 'utf8'));",
    "if (resp.delay_ms) await new Promise((r) => setTimeout(r, resp.delay_ms));",
    "for (const w of resp.writes || []) {",
    "  const p = isAbsolute(w.path) ? w.path : join(cwd, w.path);",
    "  mkdirSync(dirname(p), { recursive: true });",
    "  writeFileSync(p, w.content);",
    "}",
    "const last = typeof resp.lastMessage === 'string' ? resp.lastMessage : JSON.stringify(resp.lastMessage);",
    "if (oPath) writeFileSync(oPath, last);",
    "writeFileSync(cursorFile, String(cursor + 1));",
    "console.log(JSON.stringify({ type: 'thread.started', thread_id: 'thread-stub-' + cursor }));",
    "console.log(JSON.stringify({ type: 'item.completed', item: { id: 'i0', type: 'agent_message', text: last } }));",
    "console.log(JSON.stringify({ type: 'turn.completed', usage: resp.usage || { input_tokens: 1000, cached_input_tokens: 100, output_tokens: 200 } }));",
    "process.exit(0);",
    "",
  ].join("\n"), { mode: 0o755 });
  return stub;
}

const CHANGE_ID = "add-multiply";
export { CHANGE_ID };

const NEW_TESTS = [
  "import { test } from 'node:test';",
  "import assert from 'node:assert/strict';",
  "import { add, multiply } from '../src/calc.mjs';",
  "test('add', () => assert.equal(add(1, 2), 3));",
  "test('multiply', () => assert.equal(multiply(3, 4), 12));",
  "",
].join("\n");

const NEW_SRC = [
  "export function add(a, b) {",
  "  return a + b;",
  "}",
  "",
  "export function multiply(a, b) {",
  "  return a * b;",
  "}",
  "",
].join("\n");

// Canned window responses, in driver call order.
export function happyResponses() {
  return [
    // 0: P1 frame
    {
      lastMessage: {
        change_id: CHANGE_ID,
        title: "Add multiply",
        rqs: [
          {
            rq_id: "RQ-01",
            statement: "calc exposes multiply(a, b) returning the product",
            user_story_quote: "I want a multiply function that returns the product of two numbers",
            acceptance: ["AC1: multiply(3, 4) returns 12"],
            kind: "functional",
          },
          {
            rq_id: "RQ-02",
            statement: "existing add behavior is unchanged",
            user_story_quote: "existing add behavior unchanged",
            acceptance: ["AC2: existing add behavior unchanged"],
            kind: "compatibility",
          },
        ],
        open_questions: [],
        non_goals: ["no division"],
      },
    },
    // 1: P2 map
    {
      lastMessage: {
        change_id: CHANGE_ID,
        entries: [
          {
            rq_id: "RQ-01",
            files: [{ path: "src/calc.mjs", action: "modify", reason: "add multiply export" }],
            features: ["calc"],
            contracts: ["calc module API"],
            tests: [{ path: "tests/calc.test.mjs", action: "modify", note: "add multiply test" }],
          },
          {
            rq_id: "RQ-02",
            files: [{ path: "src/calc.mjs", action: "read", reason: "add must stay untouched" }],
            features: ["calc"],
            contracts: [],
            tests: [{ path: "tests/calc.test.mjs", action: "modify", note: "keep add test green" }],
          },
        ],
        test_infra: { runner: "node --test", command: "npm test", notes: "zero-dep" },
        baseline_trust: { scope_note: "calc area pinned by add test", trusted: true, gaps: [] },
        risk_inputs: {
          predicted_diff_lines: 20,
          predicted_files: 2,
          feature_count: 1,
          contract_count: 1,
          tests_planned: 1,
          notes: "small additive change",
        },
      },
    },
    // 2: P3 plan (writes the OpenSpec package, then hands off)
    {
      writes: [
        {
          path: `openspec/changes/${CHANGE_ID}/proposal.md`,
          content: [
            `# Proposal: ${CHANGE_ID}`,
            "",
            "## Why",
            "Users need products without repeated addition.",
            "",
            "## What Changes",
            "Add multiply(a, b) to the calc module, covered by tests.",
            "",
            "## Impact",
            "- calc capability: one new function",
            "- non-goals: no division",
            "",
          ].join("\n"),
        },
        {
          path: `openspec/changes/${CHANGE_ID}/design.md`,
          content: [
            "# Design",
            "",
            "## API Contract Impact",
            "calc module gains multiply(a, b) → number.",
            "",
            "## Data Model Impact",
            "None.",
            "",
            "## Test Strategy",
            "Failing test first (T1), implementation second (T2), full suite green.",
            "",
            "## Implementation Order",
            "T1 → T2",
            "",
          ].join("\n"),
        },
        {
          path: `openspec/changes/${CHANGE_ID}/tasks.md`,
          content: [
            "# Tasks",
            "",
            "- [ ] T1 [test] Add failing test for multiply(3, 4) === 12",
            "- [ ] T2 [impl] Implement multiply in src/calc.mjs so the suite passes",
            "",
          ].join("\n"),
        },
        {
          path: `openspec/changes/${CHANGE_ID}/specs/calc/spec.md`,
          content: [
            "## ADDED Requirements",
            "",
            "### Requirement: Multiply numbers",
            "The calc module SHALL provide multiply(a, b) returning the product of a and b.",
            "",
            "#### Scenario: multiply two numbers",
            "- **WHEN** multiply(3, 4) is called",
            "- **THEN** it returns 12",
            "",
            "#### Scenario: existing addition unaffected",
            "- **WHEN** add(1, 2) is called after this change",
            "- **THEN** it still returns 3",
            "",
          ].join("\n"),
        },
      ],
      lastMessage: {
        change_id: CHANGE_ID,
        capabilities: ["calc"],
        rq_rows: [
          {
            rq_id: "RQ-01",
            openspec_refs: ["calc: Requirement: Multiply numbers"],
            delta_files: [`openspec/changes/${CHANGE_ID}/specs/calc/spec.md`],
            task_ids: ["T1", "T2"],
            test_refs: ["tests/calc.test.mjs"],
          },
          {
            rq_id: "RQ-02",
            openspec_refs: ["calc: Requirement: Multiply numbers"],
            delta_files: [`openspec/changes/${CHANGE_ID}/specs/calc/spec.md`],
            task_ids: ["T1", "T2"],
            test_refs: ["tests/calc.test.mjs"],
          },
        ],
        deferrals: [],
        notes: "test-first ordering",
      },
    },
    // 3: P4 window for T1 [test] — writes the failing test
    {
      writes: [{ path: "tests/calc.test.mjs", content: NEW_TESTS }],
      lastMessage: {
        task_id: "T1",
        status: "done",
        summary: "added failing multiply test",
        files_touched: ["tests/calc.test.mjs"],
        blocked_reason: null,
      },
    },
    // 4: P4 window for T2 [impl] — implements multiply
    {
      writes: [{ path: "src/calc.mjs", content: NEW_SRC }],
      lastMessage: {
        task_id: "T2",
        status: "done",
        summary: "implemented multiply",
        files_touched: ["src/calc.mjs"],
        blocked_reason: null,
      },
    },
    // 5: P5 prove
    {
      lastMessage: {
        change_id: CHANGE_ID,
        rq_verdicts: [
          {
            rq_id: "RQ-01",
            expectation: "multiply(3, 4) returns 12 via exported multiply",
            binary_checks: [
              { check: "multiply is exported from src/calc.mjs", result: "pass" },
              { check: "multiply(3,4) returns 12", result: "pass" },
            ],
            verdict: "pass",
            confidence: 0.95,
            evidence: ["src/calc.mjs: multiply", "tests/calc.test.mjs: multiply", "run-index: p5-fullsuite exit=0"],
            issues: [],
          },
          {
            rq_id: "RQ-02",
            expectation: "add(1, 2) still returns 3 and stays tested",
            binary_checks: [{ check: "add(1,2)===3 unchanged", result: "pass" }],
            verdict: "pass",
            confidence: 0.97,
            evidence: ["src/calc.mjs: add unchanged", "run-index: p5-fullsuite exit=0"],
            issues: [],
          },
        ],
        code_vs_story: { alignment: "aligned", findings: [] },
        tests_touched_assessment: "multiply pinned by a new failing-first test; add still covered",
        overall_confidence: 0.95,
        summary: "both RQs satisfied with direct evidence",
      },
    },
  ];
}

// B2 (grill #7) fixture: an L-track change. The map points the impacted file
// at src/auth/** (a risk_protected_path ⇒ computed L), so P2 locks L and P3
// renders the standing approval brief before pausing. Source/test/spec all
// live under auth so the FAIL→PASS M/L invariant holds.
export function lTrackResponses() {
  const NEW_AUTH_TESTS = [
    "import { test } from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { add } from '../src/calc.mjs';",
    "import { scope } from '../src/auth/scope.mjs';",
    "test('add', () => assert.equal(add(1, 2), 3));",
    "test('scope', () => assert.equal(scope('x'), 'x:ok'));",
    "",
  ].join("\n");
  return [
    happyResponses()[0],
    // map: impacted file is under src/auth/** ⇒ protected hit ⇒ L
    {
      lastMessage: {
        change_id: CHANGE_ID,
        entries: [
          {
            rq_id: "RQ-01",
            files: [{ path: "src/auth/scope.mjs", action: "create", reason: "new auth scope helper" }],
            features: ["auth"],
            contracts: ["scope() API"],
            tests: [{ path: "tests/calc.test.mjs", action: "modify", note: "add scope test" }],
          },
          {
            rq_id: "RQ-02",
            files: [{ path: "src/calc.mjs", action: "read", reason: "add must stay untouched" }],
            features: ["calc"],
            contracts: [],
            tests: [{ path: "tests/calc.test.mjs", action: "modify", note: "keep add test green" }],
          },
        ],
        test_infra: { runner: "node --test", command: "npm test", notes: "zero-dep" },
        baseline_trust: { scope_note: "auth area", trusted: true, gaps: [] },
        risk_inputs: { predicted_diff_lines: 20, predicted_files: 1, feature_count: 1, contract_count: 1, tests_planned: 1, notes: "auth touch" },
      },
    },
    // p3 plan: auth-scoped package
    {
      writes: [
        { path: `openspec/changes/${CHANGE_ID}/proposal.md`, content: "# Proposal\n\n## Why\nAuth scope helper.\n\n## What Changes\nAdd scope().\n" },
        { path: `openspec/changes/${CHANGE_ID}/design.md`, content: "# Design\n\n## API\nscope(x)->'x:ok'.\n" },
        {
          path: `openspec/changes/${CHANGE_ID}/tasks.md`,
          content: "# Tasks\n\n- [ ] T1 [test] Add failing test for scope()\n- [ ] T2 [impl] Implement scope in src/auth/scope.mjs\n",
        },
        {
          path: `openspec/changes/${CHANGE_ID}/specs/auth/spec.md`,
          content: "## ADDED Requirements\n\n### Requirement: Scope helper\nThe auth module SHALL provide scope(x) returning `${x}:ok`.\n\n#### Scenario: scope a value\n- **WHEN** scope('x') is called\n- **THEN** it returns 'x:ok'\n\n#### Scenario: existing addition unaffected\n- **WHEN** add(1, 2) is called\n- **THEN** it still returns 3\n",
        },
      ],
      lastMessage: {
        change_id: CHANGE_ID,
        capabilities: ["auth"],
        rq_rows: [
          { rq_id: "RQ-01", openspec_refs: ["auth: Requirement: Scope helper"], delta_files: [`openspec/changes/${CHANGE_ID}/specs/auth/spec.md`], task_ids: ["T1", "T2"], test_refs: ["tests/calc.test.mjs"] },
          { rq_id: "RQ-02", openspec_refs: ["auth: Requirement: Scope helper"], delta_files: [`openspec/changes/${CHANGE_ID}/specs/auth/spec.md`], task_ids: ["T1", "T2"], test_refs: ["tests/calc.test.mjs"] },
        ],
        deferrals: [],
        notes: "test-first",
      },
    },
    // T1 [test]: failing test that imports the not-yet-existing auth helper
    {
      writes: [{ path: "tests/calc.test.mjs", content: NEW_AUTH_TESTS }],
      lastMessage: { task_id: "T1", status: "done", summary: "failing scope test", files_touched: ["tests/calc.test.mjs"], blocked_reason: null },
    },
    // T2 [impl]: implement the auth helper
    {
      writes: [{ path: "src/auth/scope.mjs", content: "export function scope(x) {\n  return `${x}:ok`;\n}\n" }],
      lastMessage: { task_id: "T2", status: "done", summary: "implemented scope", files_touched: ["src/auth/scope.mjs"], blocked_reason: null },
    },
    // p5 prove
    {
      lastMessage: {
        change_id: CHANGE_ID,
        rq_verdicts: [
          { rq_id: "RQ-01", expectation: "scope('x') returns 'x:ok'", binary_checks: [{ check: "scope('x')==='x:ok'", result: "pass" }], verdict: "pass", confidence: 0.95, evidence: ["src/auth/scope.mjs", "run-index: p5-fullsuite exit=0"], issues: [] },
          { rq_id: "RQ-02", expectation: "add unchanged", binary_checks: [{ check: "add(1,2)===3 still holds", result: "pass" }], verdict: "pass", confidence: 0.96, evidence: ["run-index: p5-fullsuite exit=0"], issues: [] },
        ],
        code_vs_story: { alignment: "aligned", findings: [] },
        tests_touched_assessment: "scope pinned by a new failing-first test",
        overall_confidence: 0.95,
        summary: "both RQs satisfied",
      },
    },
  ];
}

// B2: S-economy merged topology — one window returns BOTH artifacts, and the
// S slim profile ships no design.md.
export function sMergedResponses() {
  const happy = happyResponses();
  const p3 = happy[2];
  p3.writes = p3.writes.filter((w) => !w.path.endsWith("design.md"));
  p3.lastMessage.notes = "S slim profile: proposal + tasks + deltas, no design.md";
  return [
    { lastMessage: { system_spec: happy[0].lastMessage, impact_map: happy[1].lastMessage } },
    p3,
    happy[3],
    happy[4],
    happy[5],
  ];
}

// B2 (grill #1) fixture: the T1 window also writes an auth file — a
// risk-protected path that the impact map never predicted. The driver must
// stop IMMEDIATELY (T2 kind=protected-path), before any checkpoint runs.
// After approval the re-spawned T1 window finds its files already in place.
export function protectedPathResponses() {
  const happy = happyResponses();
  const t1 = happy[3];
  const t1Protected = {
    writes: [...t1.writes, { path: "src/auth/token.mjs", content: "export const token = () => 'x';\n" }],
    lastMessage: { ...t1.lastMessage, files_touched: [...t1.lastMessage.files_touched, "src/auth/token.mjs"] },
  };
  const t1Retry = {
    lastMessage: { ...t1.lastMessage, summary: "files already in place after the protected-path approval" },
  };
  return [happy[0], happy[1], happy[2], t1Protected, t1Retry, happy[4], happy[5]];
}

// B2 (grill #3) fixture: a plan with NO [test] tasks — one impl task writes
// code and tests together, so no checkpoint ever goes red and no FAIL→PASS
// pair exists. On the M track P5 must refuse this run.
export function implOnlyResponses() {
  const happy = happyResponses();
  const p3 = happy[2];
  const tasksWrite = p3.writes.find((w) => w.path.endsWith("tasks.md"));
  tasksWrite.content = [
    "# Tasks",
    "",
    "- [ ] T1 [impl] Implement multiply AND its test in one task (no failing-first leg)",
    "",
  ].join("\n");
  p3.lastMessage.rq_rows = p3.lastMessage.rq_rows.map((r) => ({ ...r, task_ids: ["T1"] }));
  p3.lastMessage.notes = "impl-only ordering (deliberately not test-first)";
  return [
    happy[0],
    happy[1],
    p3,
    // single P4 window: writes tests AND src together, checkpoint green at once
    {
      writes: [
        { path: "tests/calc.test.mjs", content: NEW_TESTS },
        { path: "src/calc.mjs", content: NEW_SRC },
      ],
      lastMessage: {
        task_id: "T1",
        status: "done",
        summary: "implemented multiply and its test in one go",
        files_touched: ["src/calc.mjs", "tests/calc.test.mjs"],
        blocked_reason: null,
      },
    },
    // NO P5 response on purpose: the deterministic FAIL→PASS check must fire
    // before any prover window would be spawned.
  ];
}

export function writeQueue(dir, responses) {
  mkdirSync(dir, { recursive: true });
  responses.forEach((r, i) => writeFileSync(join(dir, `${i}.json`), JSON.stringify(r, null, 2)));
}

// Stub-adapter env wiring shared by the dry-run suites.
export function setupStubEnv(root) {
  const aux = mkdtempSync(join(tmpdir(), "onw-dry-aux-"));
  const queue = join(aux, "queue");
  const stub = writeQueueStub(aux);
  process.env.ONW_CODEX_BIN = stub;
  process.env.ONW_STUB_QUEUE = queue;
  process.env.ONW_KEY_DIR = join(aux, "keys");
  return { aux, queue, stub };
}
