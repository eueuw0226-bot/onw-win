// ONW2 single-chain ledger (blueprint §6.2).
//
// - Closed event-type enum; anything else is rejected at write AND at verify.
// - Each event: { seq, ts, type, payload, payload_sha256, prev_hash, hash, hmac }
//   hash = sha256(prev_hash + canonical_json({seq, ts, type, payload}))
//   hmac = HMAC-SHA256(run key, hash) — key lives outside the repo (~/.onw),
//   so events appended by anything other than the driver fail HMAC verification
//   even when the hash chain itself is well-formed (forged-decision fixture).
// - The driver process is the only writer. Human decisions enter only through
//   `onw decide` (TTY), which calls appendEvent with type "decision".
// - Tamper-evident, not tamper-proof (blueprint §6.5).

import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { canonicalJson, ensureDir, hmacHex, nowIso, sha256Hex } from "./util.mjs";

export const EVENT_TYPES = Object.freeze([
  "pin",
  "station_start",
  "artifact_accept",
  "run",
  "window", // B1 (protocol 2): every LLM window outcome, success or failure
  "claim",
  "verdict",
  "risk",
  "track",
  "pause",
  "decision",
  "land",
]);

const GENESIS = "0".repeat(64);

export class Ledger {
  constructor(path, keyHex) {
    this.path = path;
    this.keyHex = keyHex;
    ensureDir(dirname(path));
  }

  readAll() {
    if (!existsSync(this.path)) return [];
    const lines = readFileSync(this.path, "utf8").split("\n").filter((l) => l.trim());
    return lines.map((line, i) => {
      try {
        return JSON.parse(line);
      } catch {
        return { __parse_error: true, __line: i + 1 };
      }
    });
  }

  head() {
    const events = this.readAll();
    if (!events.length) return { seq: 0, hash: GENESIS };
    const last = events[events.length - 1];
    return { seq: last.seq ?? events.length, hash: last.hash ?? GENESIS };
  }

  append(type, payload) {
    if (!EVENT_TYPES.includes(type)) {
      throw new Error(`ledger: event type not in closed enum: ${type}`);
    }
    const { seq: prevSeq, hash: prevHash } = this.head();
    const core = { seq: prevSeq + 1, ts: nowIso(), type, payload };
    const payloadSha = sha256Hex(canonicalJson(payload));
    const hash = sha256Hex(prevHash + canonicalJson(core));
    const event = {
      ...core,
      payload_sha256: payloadSha,
      prev_hash: prevHash,
      hash,
      hmac: hmacHex(this.keyHex, hash),
    };
    appendFileSync(this.path, `${JSON.stringify(event)}\n`);
    return event;
  }

  // Convenience filters --------------------------------------------------

  byType(type) {
    return this.readAll().filter((e) => e.type === type);
  }

  lastOfType(type) {
    const all = this.byType(type);
    return all.length ? all[all.length - 1] : null;
  }
}

// Read-only event access without a key (status/render/metrics/audit packs):
// reading the chain requires no secret, only verifying it does.
export function readEvents(path) {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

// Verify the chain. keyHex may be null (degraded: chain-only, e.g. auditing
// on a machine without the run key) — result.hmac_checked tells which mode.
export function verifyChain(path, keyHex) {
  const problems = [];
  if (!existsSync(path)) {
    return { ok: false, hmac_checked: false, events: 0, problems: ["ledger file missing"] };
  }
  const lines = readFileSync(path, "utf8").split("\n").filter((l) => l.trim());
  let prevHash = GENESIS;
  let prevSeq = 0;
  lines.forEach((line, i) => {
    const n = i + 1;
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      problems.push(`line ${n}: not valid JSON`);
      return;
    }
    if (!EVENT_TYPES.includes(event.type)) {
      problems.push(`line ${n}: type "${event.type}" outside closed enum`);
    }
    if (event.seq !== prevSeq + 1) {
      problems.push(`line ${n}: seq ${event.seq} breaks continuity (expected ${prevSeq + 1})`);
    }
    if (event.prev_hash !== prevHash) {
      problems.push(`line ${n}: prev_hash mismatch`);
    }
    const payloadSha = sha256Hex(canonicalJson(event.payload));
    if (event.payload_sha256 !== payloadSha) {
      problems.push(`line ${n}: payload_sha256 mismatch`);
    }
    const core = { seq: event.seq, ts: event.ts, type: event.type, payload: event.payload };
    const expectHash = sha256Hex(event.prev_hash + canonicalJson(core));
    if (event.hash !== expectHash) {
      problems.push(`line ${n}: event hash mismatch (history rewritten?)`);
    }
    if (keyHex) {
      const expectHmac = hmacHex(keyHex, event.hash);
      if (event.hmac !== expectHmac) {
        problems.push(`line ${n}: HMAC invalid (event not written by driver?)`);
      }
    }
    prevHash = event.hash ?? prevHash;
    prevSeq = typeof event.seq === "number" ? event.seq : prevSeq + 1;
  });
  return {
    ok: problems.length === 0,
    hmac_checked: Boolean(keyHex),
    events: lines.length,
    problems,
  };
}
