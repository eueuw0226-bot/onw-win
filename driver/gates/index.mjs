// Gate battery registry (B1). One battery, two callers:
//   - P6 entry: pre-land self-audit (mode "live") — the last boundary before
//     the irreversible merge/archive runs the exact code a human auditor runs.
//   - `onw audit <id>`: offline replay over an evidence directory (mode
//     "audit"), reproducible after land, after archive, on another machine
//     (degrades to chain-only when the HMAC key is absent — and says so).
//
// Gates execute from the MAIN tree only (blueprint §6.3); nothing here is on
// any agent-callable surface.

import * as chain from "./chain.mjs";
import * as artifacts from "./artifacts.mjs";
import * as runCitations from "./run-citations.mjs";
import * as rqLedger from "./rq-ledger.mjs";
import * as planPackage from "./plan-package.mjs";
import * as decisions from "./decisions.mjs";
import * as risk from "./risk.mjs";
import * as reportCoherence from "./report-coherence.mjs";
import * as land from "./land.mjs";

export { loadPack, CURRENT_PROTOCOL } from "./pack.mjs";

export const GATES = [chain, artifacts, runCitations, rqLedger, planPackage, decisions, risk, reportCoherence, land];

export function runBattery(pack) {
  const gates = [];
  for (const g of GATES) {
    if (g.when && !g.when(pack)) {
      gates.push({ gate: g.GATE.id, ok: true, skipped: true, checks: [] });
      continue;
    }
    try {
      gates.push(g.run(pack));
    } catch (err) {
      // a crashing gate is a failing gate — never a silently passing one
      gates.push({
        gate: g.GATE.id,
        ok: false,
        checks: [{ id: "gate-crashed", pass: false, detail: String(err?.stack ?? err).slice(0, 400) }],
      });
    }
  }
  const failed = gates.filter((g) => !g.ok);
  return {
    ok: failed.length === 0,
    protocol: pack.protocol,
    hmac_checked: pack.chain.hmac_checked,
    gates,
    failed_gates: failed.map((g) => g.gate),
  };
}

export function renderBattery(result) {
  const lines = [];
  lines.push(`protocol: ${result.protocol}${result.hmac_checked ? "" : "   (NO KEY — degraded chain-only verification)"}`);
  for (const g of result.gates) {
    if (g.skipped) {
      lines.push(`  ◌ ${g.gate}  (not applicable)`);
      continue;
    }
    lines.push(`  ${g.ok ? "✓" : "✖"} ${g.gate}`);
    for (const c of g.checks) {
      if (c.skipped) {
        lines.push(`      ◌ ${c.id} — ${c.detail}`);
      } else if (!c.pass) {
        lines.push(`      ✖ ${c.id}${c.detail ? ` — ${c.detail}` : ""}`);
      }
    }
  }
  const total = result.gates.filter((g) => !g.skipped).length;
  const passed = result.gates.filter((g) => !g.skipped && g.ok).length;
  lines.push(`battery: ${passed}/${total} gates ${result.ok ? "PASS" : `FAIL (${result.failed_gates.join(", ")})`}`);
  return lines.join("\n");
}
