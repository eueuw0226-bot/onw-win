// G11 regression: spec v2 en is canonical, zh is a full mirror; their heading
// skeletons must stay structurally identical. This runs the parity script as the
// CI does and asserts it passes — so a section added/moved/reordered in one
// language but not the other turns this test red.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join, dirname } from "node:path";

test("G11: spec v2 en/zh heading skeletons stay in parity", () => {
  const script = join(dirname(fileURLToPath(import.meta.url)), "..", "scripts", "check-spec-parity.mjs");
  const r = spawnSync("node", [script], { encoding: "utf8" });
  assert.equal(r.status, 0, `spec-parity failed:\n${r.stdout}\n${r.stderr}`);
  assert.match(r.stdout, /spec-parity OK/);
});
