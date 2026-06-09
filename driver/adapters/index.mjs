// Adapter registry (blueprint §10). Selection is POLICY-ONLY — policy.json is
// pinned by the framework tree-hash, so the adapter in use is part of the
// audited configuration. (Binary overrides for tests go through ONW_CODEX_BIN
// / ONW_CLAUDE_BIN inside each adapter; there is deliberately no env override
// for the adapter choice itself.)

import * as codex from "./codex.mjs";
import * as claude from "./claude.mjs";

const ADAPTERS = {
  codex,
  "codex-exec": codex,
  claude,
  "claude-print": claude,
};

export function getAdapter(policy) {
  const name = policy?.windows?.adapter ?? "codex";
  const adapter = ADAPTERS[name];
  if (!adapter) {
    throw new Error(`unknown window adapter "${name}" (have: ${[...new Set(Object.values(ADAPTERS).map((a) => a.ADAPTER_NAME))].join(", ")})`);
  }
  return adapter;
}
