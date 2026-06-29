// tasks.md grammar (machine-parsed; drives P4 checkpoints and gate checks):
//   - [ ] T<n>[.<m>] [test|impl|spec|chore] <text>
// Lives outside stations/ so gates can parse tasks without pulling the
// station dependency chain (adapters, render) into the audit path.

export const TASK_RX = /^- \[( |x)\] (T\d+(?:\.\d+)?) \[(test|impl|spec|chore)\] (.+)$/;

export function parseTasks(tasksMd) {
  const tasks = [];
  // split on /\r?\n/, not "\n": a CRLF checkout leaves a trailing \r that the
  // line-anchored TASK_RX `(.+)$` cannot absorb (\r is a line terminator JS `.`
  // rejects), silently yielding zero tasks → P4 skips the whole build. (B3 pilot)
  for (const line of tasksMd.split(/\r?\n/)) {
    const m = line.match(TASK_RX);
    if (m) tasks.push({ done: m[1] === "x", id: m[2], tag: m[3], text: m[4] });
  }
  return tasks;
}

// A [test] task that covers its requirement with e2e ONLY (Playwright, no
// unit/vitest leg) cannot supply an L-track FAIL→PASS red leg: e2e is advisory,
// never gates, and never runs in the fast-suite — so its checkpoint is green on
// arrival. P3 flags these into the approval brief (visible BEFORE the build is
// spent); P4 bounces them on the L track. Heuristic on the task text: names
// e2e/Playwright but no unit/vitest/component test ("Add E2E coverage for …").
export function e2eOnlyTestTasks(tasks) {
  return (tasks ?? []).filter(
    (t) => t.tag === "test" && /\be2e\b|playwright/i.test(t.text) && !/\bunit\b|vitest|component test/i.test(t.text),
  );
}
