#!/usr/bin/env node
// G11 root-cause fix (blueprint §12/§14): spec v2 en is the canonical,
// machine-checked source; zh is a FULL human mirror. zh/en drift used to be
// silent and unbounded. This makes structural drift a hard failure.
//
// Contract: every heading in every spec-v2 file carries a stable, language-
// independent anchor `{#kebab-id}`. The ORDERED sequence of (level, anchor)
// pairs in en/X.md must equal zh/X.md. Heading TEXT and body prose are freely
// translated; STRUCTURE (which sections exist, their nesting, their order)
// cannot diverge without turning the check red. Run in CI and pre-commit.
//
// Exit 0 = parity holds; exit 1 = drift (with a precise diff).

import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const v2 = join(dirname(fileURLToPath(import.meta.url)), "..", "specs", "v2");
const enDir = join(v2, "en");
const zhDir = join(v2, "zh");

// Returns the ordered heading skeleton as ["<level>:<anchor>", ...], or flags
// any heading missing its {#anchor}.
function skeleton(file) {
  const out = [];
  const problems = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const h = line.match(/^(#{1,6})\s+(.*?)\s*$/);
    if (!h) continue;
    const a = h[2].match(/\{#([a-z0-9-]+)\}\s*$/);
    if (a) out.push(`${h[1].length}:${a[1]}`);
    else problems.push(line.trim());
  }
  return { out, problems };
}

const failures = [];
const enFiles = existsSync(enDir) ? readdirSync(enDir).filter((f) => f.endsWith(".md")).sort() : [];
if (enFiles.length === 0) failures.push("specs/v2/en/ has no .md files");

for (const f of enFiles) {
  const zhPath = join(zhDir, f);
  if (!existsSync(zhPath)) {
    failures.push(`${f}: no zh mirror at specs/v2/zh/${f}`);
    continue;
  }
  const en = skeleton(join(enDir, f));
  const zh = skeleton(zhPath);
  if (en.problems.length) failures.push(`en/${f}: heading(s) without {#anchor}:\n      ${en.problems.join("\n      ")}`);
  if (zh.problems.length) failures.push(`zh/${f}: heading(s) without {#anchor}:\n      ${zh.problems.join("\n      ")}`);
  if (JSON.stringify(en.out) !== JSON.stringify(zh.out)) {
    failures.push(
      `${f}: anchor skeleton drift\n      en: ${en.out.join(" ")}\n      zh: ${zh.out.join(" ")}`,
    );
  }
}

// orphan zh files (a zh section with no en source — the other drift direction)
const zhFiles = existsSync(zhDir) ? readdirSync(zhDir).filter((f) => f.endsWith(".md")) : [];
for (const f of zhFiles) if (!enFiles.includes(f)) failures.push(`zh/${f}: orphan (no en source — en is canonical)`);

if (failures.length) {
  console.error(`spec-parity FAIL (${failures.length}):\n` + failures.map((x) => `  ✗ ${x}`).join("\n"));
  process.exit(1);
}
console.log(`spec-parity OK: ${enFiles.length} en/zh file pair(s), heading skeletons identical`);
