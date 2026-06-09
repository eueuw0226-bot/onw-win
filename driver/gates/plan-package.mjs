// Gate: OpenSpec change-package closure.
// Old-check ancestry: families 2/8 — package completeness, RQ↔delta↔task
// traceability anchors, task-grammar discipline. MD heading regexes were NOT
// ported (G9: structure belongs to `openspec validate --strict`, recorded as
// a run event); what the driver owns is closure: files exist, tasks parse and
// are unique, every planned task id resolves, validate ran green.

import { join } from "node:path";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { parseTasks } from "../tasks.mjs";
import { check, gateResult, lastTrack, skip } from "./pack.mjs";

export const GATE = { id: "plan-package", title: "OpenSpec 變更包閉合" };

export function when(pack) {
  return pack.events.some((e) => e.type === "artifact_accept" && e.payload.artifact === "plan-handoff");
}

// The package lives at openspec/changes/<id>/ while active and moves to
// openspec/changes/archive/<date>-<id>/ at P6 — resolve both.
export function locateChangeDir(repoRoot, changeId) {
  const active = join(repoRoot, "openspec", "changes", changeId);
  if (existsSync(active)) return { dir: active, archived: false };
  const archiveRoot = join(repoRoot, "openspec", "changes", "archive");
  if (existsSync(archiveRoot)) {
    const hit = readdirSync(archiveRoot).find((d) => d === changeId || d.endsWith(`-${changeId}`));
    if (hit) return { dir: join(archiveRoot, hit), archived: true };
  }
  return { dir: null, archived: false };
}

export function run(pack) {
  const checks = [];
  const { dir, archived } = locateChangeDir(pack.repoRoot, pack.changeId);

  check(checks, "change-dir-found", Boolean(dir), dir ? `${archived ? "archived" : "active"}: ${dir}` : "neither active nor archived");
  if (!dir) return gateResult(GATE.id, checks);

  // Track-aware package shape (B2): the S slim profile carries no design.md
  // (blueprint §4). The judging track is the one in force AT P3 — a later
  // upgrade must not retroactively demand artifacts the era didn't require.
  const acceptEv = pack.events.find((e) => e.type === "artifact_accept" && e.payload.artifact === "plan-handoff");
  const trackAtP3 =
    pack.events
      .filter((e) => e.type === "track" && (!acceptEv || e.seq < acceptEv.seq))
      .map((e) => e.payload.track)
      .pop() ?? lastTrack(pack) ?? "M";
  for (const f of ["proposal.md", "tasks.md"]) {
    check(checks, `has-${f}`, existsSync(join(dir, f)));
  }
  if (trackAtP3 === "S") {
    skip(checks, "has-design.md", "S-track slim profile (design.md not part of the artifact graph)");
  } else {
    check(checks, "has-design.md", existsSync(join(dir, "design.md")));
  }

  const tasksPath = join(dir, "tasks.md");
  let tasks = [];
  if (existsSync(tasksPath)) {
    tasks = parseTasks(readFileSync(tasksPath, "utf8"));
    check(checks, "tasks-grammar", tasks.length > 0, `${tasks.length} tasks parsed`);

    const ids = tasks.map((t) => t.id);
    const dup = ids.filter((id, i) => ids.indexOf(id) !== i);
    check(checks, "tasks-ids-unique", dup.length === 0, dup.length ? `duplicates: ${[...new Set(dup)].join(", ")}` : "");

    if (pack.landed) {
      const open = tasks.filter((t) => !t.done);
      check(checks, "tasks-all-done-at-land", open.length === 0, open.length ? `unchecked: ${open.map((t) => t.id).join(", ")}` : "");
    }

    const firstImpl = tasks.findIndex((t) => t.tag === "impl");
    const firstTest = tasks.findIndex((t) => t.tag === "test");
    if (firstImpl === -1) {
      // chore/spec-only change: nothing to test-first against (B2 grill note)
      skip(checks, "test-first-ordering", "no [impl] tasks — test-first is vacuous");
    } else {
      const testFirst = firstTest !== -1 && firstTest < firstImpl;
      check(checks, "test-first-ordering", testFirst, testFirst ? "" : "no [test] task before the first [impl] — FAIL→PASS evidence is weak");
    }
  }

  // every rq-ledger plan reference resolves: task ids into tasks.md, delta
  // files on disk (archive-aware path mapping)
  const rq = pack.artifacts.rqLedger.value;
  if (rq?.rows && tasks.length) {
    const ids = new Set(tasks.map((t) => t.id));
    const badTasks = [];
    const badDeltas = [];
    const activePrefix = `openspec/changes/${pack.changeId}/`;
    for (const row of rq.rows) {
      for (const tid of row.plan?.task_ids ?? []) {
        if (!ids.has(tid)) badTasks.push(`${row.rq_id}→${tid}`);
      }
      for (const df of row.plan?.delta_files ?? []) {
        const candidates = [join(pack.repoRoot, df)];
        if (df.startsWith(activePrefix)) candidates.push(join(dir, df.slice(activePrefix.length)));
        if (!candidates.some((c) => existsSync(c))) badDeltas.push(`${row.rq_id}→${df}`);
      }
    }
    check(checks, "plan-task-ids-resolve", badTasks.length === 0, badTasks.slice(0, 6).join(", "));
    check(checks, "plan-delta-files-exist", badDeltas.length === 0, badDeltas.slice(0, 6).join(", "));
  }

  // structure authority: openspec validate --strict ran green (recorder-run)
  const validateRuns = [...pack.runMap.values()].filter((r) => r.label === "openspec-validate-strict");
  check(
    checks,
    "openspec-validate-ran-green",
    validateRuns.some((r) => r.exit_code === 0),
    validateRuns.length ? `${validateRuns.length} run(s), exits: ${validateRuns.map((r) => r.exit_code).join(",")}` : "no validate run recorded",
  );

  return gateResult(GATE.id, checks);
}
