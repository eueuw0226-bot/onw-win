// tasks.md grammar (machine-parsed; drives P4 checkpoints and gate checks):
//   - [ ] T<n>[.<m>] [test|impl|spec|chore] <text>
// Lives outside stations/ so gates can parse tasks without pulling the
// station dependency chain (adapters, render) into the audit path.

export const TASK_RX = /^- \[( |x)\] (T\d+(?:\.\d+)?) \[(test|impl|spec|chore)\] (.+)$/;

export function parseTasks(tasksMd) {
  const tasks = [];
  for (const line of tasksMd.split("\n")) {
    const m = line.match(TASK_RX);
    if (m) tasks.push({ done: m[1] === "x", id: m[2], tag: m[3], text: m[4] });
  }
  return tasks;
}
