// Gate: trust-artifact integrity.
// Old-check ancestry: artifact exists/parses (family 1), result enums via
// schema (family 3), placeholder concreteness (family 7), change_id match.
// ONW2-only strengthening: every artifact on disk must hash-match its LATEST
// artifact_accept event — schema-valid-but-edited-after-acceptance is the
// schema-bypass fixture's main road, and only the hash closes it.

import { join } from "node:path";
import { existsSync } from "node:fs";
import { validate } from "../validate.mjs";
import { canonicalJson, readJson, sha256Hex } from "../util.mjs";
import { check, gateResult, latestAccepts, skip } from "./pack.mjs";

export const GATE = { id: "artifacts", title: "工件完整性（schema/hash/引句錨定）" };

// Deliberately narrow: the pilot target is literally a todo app, so a bare
// "TODO" net would false-positive on legitimate story quotes.
const PLACEHOLDER_RX = /__placeholder__|path\/to\/|\bTBD\b|<fill[ -]?in>|\bFIXME\b|\blorem ipsum\b/i;

const SCHEMA_FILES = {
  systemSpec: "system-spec.schema.json",
  impactMap: "impact-map.schema.json",
  rqLedger: "rq-ledger.schema.json",
  proveReport: "prove-report.schema.json",
  explorerReports: "explorer-reports.schema.json", // B2: driver-wrapped explorer returns
  // risk.json is a driver-computed record (decideTrack output), no agent in
  // the loop — shape-checked below instead of schema-checked.
};

export function when() {
  return true;
}

export function run(pack) {
  const checks = [];
  const accepts = latestAccepts(pack);

  for (const [key, art] of Object.entries(pack.artifacts)) {
    if (!art.exists) continue;

    check(checks, `${art.name}-parses-strict`, !art.parseError, art.parseError ?? "");
    if (art.parseError) continue;

    const schemaFile = SCHEMA_FILES[key];
    if (schemaFile) {
      const schemaPath = join(pack.ctx.schemasDir, schemaFile);
      if (existsSync(schemaPath)) {
        let schema = readJson(schemaPath);
        // B3 D5: binary_checks is a protocol-3 (B3) era field on prove-report.
        // Pre-B3 evidence predates it — validate against a relaxed schema and
        // record the era skip explicitly (◌), never hard-fail the past for a
        // requirement that did not exist when it ran.
        if (key === "proveReport" && pack.protocol < 3) {
          schema = relaxProveReportForEra(schema);
          skip(checks, "prove-report-binary-checks", "protocol <3 evidence (pre-B3 era): binary_checks not required");
        }
        const problems = validate(art.value, schema);
        check(checks, `${art.name}-schema`, problems.length === 0, problems.slice(0, 5).join("; "));
      }
    } else if (key === "risk") {
      const v = art.value;
      check(
        checks,
        "risk-shape",
        v && typeof v.score === "number" && typeof v.track === "string" && v.inputs && typeof v.inputs === "object",
        "risk.json must carry {inputs, score, track} (driver-computed)",
      );
    }

    if (art.value && art.value.change_id !== undefined) {
      check(
        checks,
        `${art.name}-change-id`,
        art.value.change_id === pack.changeId,
        `artifact change_id ${art.value.change_id} vs run ${pack.changeId}`,
      );
    }

    // hash vs latest accept event
    const accept = accepts.get(art.name);
    if (accept) {
      const mutatedPostAccept = key === "rqLedger" || key === "risk";
      if (mutatedPostAccept && pack.protocol < 2) {
        skip(
          checks,
          `${art.name}-hash-vs-accept`,
          "protocol 1 evidence: driver mutated this artifact after accept without re-accept (B1 closes this)",
        );
      } else {
        const sha = sha256Hex(canonicalJson(art.value));
        check(
          checks,
          `${art.name}-hash-vs-accept`,
          sha === accept.payload.sha256,
          sha === accept.payload.sha256
            ? `seq ${accept.seq}`
            : `disk ${sha.slice(0, 12)}… ≠ accepted ${String(accept.payload.sha256).slice(0, 12)}… (edited after acceptance?)`,
        );
      }
    }
  }

  // placeholder concreteness on agent-authored trust artifacts
  for (const key of ["systemSpec", "impactMap", "rqLedger"]) {
    const art = pack.artifacts[key];
    if (!art.exists || !art.value) continue;
    const text = JSON.stringify(art.value);
    const m = text.match(PLACEHOLDER_RX);
    check(checks, `${art.name}-no-placeholders`, !m, m ? `found "${m[0]}"` : "");
  }

  // quote anchoring (G14): spec quotes must be verbatim substrings of the
  // story; rq-ledger quotes must equal the spec's for the same RQ.
  const spec = pack.artifacts.systemSpec.value;
  if (spec && pack.story) {
    const storyNorm = normWs(pack.story);
    const missing = (spec.rqs ?? []).filter((r) => !storyNorm.includes(normWs(r.user_story_quote)));
    check(
      checks,
      "quotes-anchor-in-story",
      missing.length === 0,
      missing.length ? `not in story: ${missing.map((r) => r.rq_id).join(", ")}` : `${(spec.rqs ?? []).length} quotes verified`,
    );
  } else if (spec && !pack.story) {
    skip(checks, "quotes-anchor-in-story", "story file unavailable at audit time");
  }
  const rq = pack.artifacts.rqLedger.value;
  if (spec && rq) {
    const byId = new Map((spec.rqs ?? []).map((r) => [r.rq_id, r.user_story_quote]));
    const drift = (rq.rows ?? []).filter((row) => byId.has(row.rq_id) && byId.get(row.rq_id) !== row.user_story_quote);
    check(
      checks,
      "rq-ledger-quotes-match-spec",
      drift.length === 0,
      drift.length ? `quote drift: ${drift.map((r) => r.rq_id).join(", ")}` : "",
    );
  }

  return gateResult(GATE.id, checks);
}

function normWs(s) {
  return s.replace(/\s+/g, " ").trim();
}

// Deep clone of the prove-report schema with the protocol-3 binary_checks
// requirement dropped (kept in `properties`, removed from `required`), so
// pre-B3 evidence validates without it. Never mutates the cached schema.
function relaxProveReportForEra(schema) {
  const s = JSON.parse(JSON.stringify(schema));
  const item = s.properties?.rq_verdicts?.items;
  if (Array.isArray(item?.required)) item.required = item.required.filter((r) => r !== "binary_checks");
  return s;
}
