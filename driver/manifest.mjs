// ONW2 prompt assembly (blueprint §7).
//
// Fixed injection order — brief → manifest files → state/digest → directive —
// append-only and deterministically serialized (KV-cache discipline).
// The driver injects ONLY manifest-listed content; there is no discovery-based
// loading (.agents/ scanning is retired).

import { readFileSync } from "node:fs";
import { join, relative } from "node:path";

export function buildPrompt({ brief, files = [], sections = [], directive }) {
  const parts = [];
  parts.push("<station-brief>", brief.trim(), "</station-brief>", "");
  for (const f of files) {
    parts.push(`<file path="${f.label}">`, f.content.trimEnd(), "</file>", "");
  }
  for (const s of sections) {
    parts.push(`<context name="${s.name}">`, s.content.trimEnd(), "</context>", "");
  }
  parts.push("<directive>", directive.trim(), "</directive>");
  return parts.join("\n");
}

export function fileEntry(repoRoot, absOrRelPath, label = null) {
  const abs = absOrRelPath.startsWith("/") ? absOrRelPath : join(repoRoot, absOrRelPath);
  const rel = label ?? relative(repoRoot, abs);
  return { label: rel, content: readFileSync(abs, "utf8") };
}

export function loadBrief(briefsDir, name) {
  return readFileSync(join(briefsDir, `${name}.md`), "utf8");
}
