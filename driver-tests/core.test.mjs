// ONW2 driver core self-tests: util, ledger chain+HMAC, recorder, validator.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, appendFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { canonicalJson, sha256Hex, treeHash, newKeyHex, atomicWriteFile, readJson, FRAMEWORK_PIN_EXCLUDE } from "../driver/util.mjs";
import { Ledger, verifyChain, EVENT_TYPES } from "../driver/ledger.mjs";
import { recordRun, extractJson } from "../driver/recorder.mjs";
import { validate } from "../driver/validate.mjs";

function tmp() {
  return mkdtempSync(join(tmpdir(), "onw-test-"));
}

// --- util ---------------------------------------------------------------

test("canonicalJson sorts keys recursively and is stable", () => {
  const a = canonicalJson({ b: 1, a: { d: [2, { z: 1, y: 2 }], c: 3 } });
  const b = canonicalJson({ a: { c: 3, d: [2, { y: 2, z: 1 }] }, b: 1 });
  assert.equal(a, b);
});

test("treeHash is deterministic and respects excludes", () => {
  const dir = tmp();
  mkdirSync(join(dir, "sub"), { recursive: true });
  mkdirSync(join(dir, "evidence"), { recursive: true });
  writeFileSync(join(dir, "a.txt"), "alpha");
  writeFileSync(join(dir, "sub", "b.txt"), "beta");
  writeFileSync(join(dir, "evidence", "noise.log"), "changes every run");
  const h1 = treeHash(dir, { exclude: ["evidence"] });
  writeFileSync(join(dir, "evidence", "noise.log"), "different");
  const h2 = treeHash(dir, { exclude: ["evidence"] });
  assert.equal(h1.tree_hash, h2.tree_hash);
  assert.equal(h1.file_count, 2);
  writeFileSync(join(dir, "sub", "b.txt"), "tampered");
  const h3 = treeHash(dir, { exclude: ["evidence"] });
  assert.notEqual(h1.tree_hash, h3.tree_hash);
});

test("atomicWriteFile + readJson roundtrip", () => {
  const dir = tmp();
  const p = join(dir, "deep", "x.json");
  atomicWriteFile(p, JSON.stringify({ ok: true }));
  assert.deepEqual(readJson(p), { ok: true });
});

// --- ledger -------------------------------------------------------------

test("ledger appends a verifiable chain", () => {
  const dir = tmp();
  const key = newKeyHex();
  const ledger = new Ledger(join(dir, "ledger.jsonl"), key);
  ledger.append("pin", { scope: "one-n-workflow", tree_hash: "abc", paths_count: 2 });
  ledger.append("station_start", { station: "p0", attempt: 1 });
  ledger.append("run", { run_id: "run-x", exit_code: 0 });
  const res = verifyChain(join(dir, "ledger.jsonl"), key);
  assert.equal(res.ok, true, JSON.stringify(res.problems));
  assert.equal(res.events, 3);
  assert.equal(res.hmac_checked, true);
});

test("ledger rejects event types outside the closed enum", () => {
  const dir = tmp();
  const ledger = new Ledger(join(dir, "ledger.jsonl"), newKeyHex());
  assert.throws(() => ledger.append("custom_event", {}), /closed enum/);
  assert.equal(EVENT_TYPES.includes("decision"), true);
});

test("verifyChain without key still verifies chain shape (degraded)", () => {
  const dir = tmp();
  const key = newKeyHex();
  const ledger = new Ledger(join(dir, "ledger.jsonl"), key);
  ledger.append("pin", { scope: "specs", tree_hash: "h" });
  const res = verifyChain(join(dir, "ledger.jsonl"), null);
  assert.equal(res.ok, true);
  assert.equal(res.hmac_checked, false);
});

// --- recorder -----------------------------------------------------------

test("recordRun captures exit code, log file, and ledger event", () => {
  const dir = tmp();
  const key = newKeyHex();
  const ledger = new Ledger(join(dir, "ledger.jsonl"), key);
  const green = recordRun(ledger, dir, {
    station: "p0",
    label: "echo-ok",
    argv: ["node", "-e", "console.log('hello'); process.exit(0)"],
    cwd: dir,
  });
  assert.equal(green.ok, true);
  assert.match(readFileSync(green.log_path, "utf8"), /hello/);

  const red = recordRun(ledger, dir, {
    station: "p4",
    label: "fail",
    argv: ["node", "-e", "console.error('boom'); process.exit(3)"],
    cwd: dir,
  });
  assert.equal(red.ok, false);
  assert.equal(red.exit_code, 3);

  const runs = ledger.byType("run");
  assert.equal(runs.length, 2);
  assert.equal(runs[0].payload.run_id, green.run_id);
  assert.equal(verifyChain(join(dir, "ledger.jsonl"), key).ok, true);
});

test("B2: recordRun refuses to spawn once the pinned framework drifted (per-spawn pin)", () => {
  // evidenceDir = <owRoot>/evidence/<id> — the layout invariant the recorder
  // derives its pin scope from. evidence/ is pin-excluded, so the ledger's own
  // growth never trips the check; a gate edit does.
  const owRoot = tmp();
  const evidenceDir = join(owRoot, "evidence", "x");
  mkdirSync(join(owRoot, "driver"), { recursive: true });
  writeFileSync(join(owRoot, "driver", "g.mjs"), "// gate\n");
  const ledger = new Ledger(join(evidenceDir, "ledger.jsonl"), newKeyHex());
  ledger.append("pin", { scope: "one-n-workflow", protocol: 3, ...treeHash(owRoot, { exclude: FRAMEWORK_PIN_EXCLUDE }) });

  const ok = recordRun(ledger, evidenceDir, {
    station: "p4",
    label: "fresh-pin",
    argv: ["node", "-e", "process.exit(0)"],
    cwd: owRoot,
  });
  assert.equal(ok.ok, true);

  writeFileSync(join(owRoot, "driver", "g.mjs"), "// tampered gate\n");
  const before = ledger.byType("run").length;
  assert.throws(
    () => recordRun(ledger, evidenceDir, { station: "p4", label: "refused", argv: ["node", "-e", "process.exit(0)"], cwd: owRoot }),
    (err) => err.code === "ONW_PIN_DRIFT" && /drifted/.test(err.message),
  );
  assert.equal(ledger.byType("run").length, before, "a refused spawn must leave no run event");
});

test("extractJson survives banner pollution", () => {
  assert.deepEqual(extractJson('{"a":1}'), { a: 1 });
  assert.deepEqual(extractJson('Welcome to CLI v1.4.1\nUpdating...\n{"a":{"b":[1,2]}}'), { a: { b: [1, 2] } });
  assert.deepEqual(extractJson('banner\n[1,2,3]\n'), [1, 2, 3]);
  assert.equal(extractJson("no json here"), null);
});

// --- validator ----------------------------------------------------------

test("validate enforces the schema subset", () => {
  const schema = readJson(new URL("../schemas/system-spec.schema.json", import.meta.url).pathname);
  const good = {
    change_id: "add-task-priority",
    title: "Task priority",
    rqs: [
      {
        rq_id: "RQ-01",
        statement: "POST /tasks accepts optional priority",
        user_story_quote: "我想要在建立任務時指定優先級",
        acceptance: ["AC1"],
        kind: "functional",
      },
    ],
    open_questions: [],
    non_goals: ["no sorting"],
  };
  assert.deepEqual(validate(good, schema), []);

  const bad = JSON.parse(JSON.stringify(good));
  bad.rqs[0].rq_id = "REQ-1";
  bad.rqs[0].extra = "nope";
  delete bad.title;
  const problems = validate(bad, schema);
  assert.ok(problems.some((p) => p.includes("pattern")));
  assert.ok(problems.some((p) => p.includes('unexpected property "extra"')));
  assert.ok(problems.some((p) => p.includes('missing required property "title"')));
});

// --- tamper fixtures live in tamper.test.mjs ------------------------------
