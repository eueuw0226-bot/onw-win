// Gate: landing closure.
// Old-check ancestry: family 10 (P7 closeout: archive done, change inactive,
// nothing half-finished) + family 9's strengthened form: prove-what-you-land —
// the diff P5 judged must be byte-identical (by sha) to the diff P6 merged
// (protocol ≥2; B0 evidence predates the pin and skips with a mark).

import { join } from "node:path";
import { existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { check, gateResult, skip } from "./pack.mjs";
import { locateChangeDir } from "./plan-package.mjs";

export const GATE = { id: "land", title: "落地閉合（merge/archive/封鏈）" };

export function when(pack) {
  return pack.landed;
}

function gitOk(repoRoot, ...args) {
  try {
    execFileSync("git", args, { cwd: repoRoot, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return true;
  } catch {
    return false;
  }
}

export function run(pack) {
  const checks = [];
  const land = pack.events.filter((e) => e.type === "land").pop();
  const last = pack.events[pack.events.length - 1];

  check(checks, "land-seals-chain", last?.type === "land", `last event: ${last?.type} (seq ${last?.seq})`);

  const p = land.payload;
  check(checks, "land-fields-complete", Boolean(p.merge_commit && p.final_run_id && p.archived === true), JSON.stringify({ merge: Boolean(p.merge_commit), final: Boolean(p.final_run_id), archived: p.archived }));

  const fin = pack.runMap.get(p.final_run_id);
  check(
    checks,
    "final-suite-green-on-main",
    Boolean(fin && fin.label === "p6-final-fullsuite-main" && fin.exit_code === 0),
    fin ? `${fin.label} exit ${fin.exit_code}` : `final_run_id ${p.final_run_id} not in chain`,
  );

  if (p.merge_commit) {
    const exists = gitOk(pack.repoRoot, "cat-file", "-e", `${p.merge_commit}^{commit}`);
    check(checks, "merge-commit-in-git", exists, exists ? p.merge_commit.slice(0, 10) : `${p.merge_commit} not found (history rewritten?)`);
    if (exists) {
      check(
        checks,
        "merge-commit-is-merge",
        gitOk(pack.repoRoot, "rev-parse", "--verify", `${p.merge_commit}^2`),
        "expected a --no-ff merge with two parents",
      );
    }
  }

  const { dir, archived } = locateChangeDir(pack.repoRoot, pack.changeId);
  check(checks, "package-archived", Boolean(dir && archived), dir ? (archived ? dir : "still ACTIVE") : "package not found anywhere");
  check(
    checks,
    "change-not-active",
    !existsSync(join(pack.repoRoot, "openspec", "changes", pack.changeId)),
    "",
  );

  const hadSpecsPin = pack.events.some((e) => e.type === "pin" && e.payload.scope === "specs-baseline");
  if (hadSpecsPin) {
    check(
      checks,
      "specs-baseline-repinned",
      pack.events.some((e) => e.type === "pin" && e.payload.scope === "specs-baseline-post-land"),
      "baseline truth must roll forward at land (blueprint §3 P6)",
    );
  }

  // prove-what-you-land: P5's judged diff == P6's merged diff
  if (pack.protocol >= 2) {
    const provenClaim = pack.events
      .filter((e) => e.type === "claim" && e.payload.kind === "proven_diff")
      .pop();
    const ok = Boolean(provenClaim && p.proven_diff_sha256 && provenClaim.payload.diff_sha256 === p.proven_diff_sha256);
    check(
      checks,
      "proven-diff-is-landed-diff",
      ok,
      provenClaim
        ? ok
          ? `sha ${String(p.proven_diff_sha256).slice(0, 12)}…`
          : `P5 judged ${String(provenClaim.payload.diff_sha256).slice(0, 12)}… but P6 merged ${String(p.proven_diff_sha256).slice(0, 12)}… (post-prove drift!)`
        : "no proven_diff claim recorded at P5",
    );
  } else {
    skip(checks, "proven-diff-is-landed-diff", "protocol 1 evidence: proven-diff pin lands in B1 (protocol 2)");
  }

  return gateResult(GATE.id, checks);
}
