// e2e topology derivation (option 2 of the #2 fix).
//
// The e2e provisioner used to poll a HARDCODED health_url from
// policy.project.e2e.provision.servers[] (the kevin-canonical shape:
// backend :4000 /api/v1, frontend :5173). Every target project whose ports or
// prefix differ then needed a manual policy override before the run could
// start — the exact snag US-040 hit on SDD-clean (backend :3000 /api).
//
// deriveTopology reads the project's OWN source of truth and computes the health
// URLs deterministically, so no per-target hand-editing is needed. It is a pure,
// read-only function: it never spawns anything and never throws — an unreadable
// or unrecognised project simply falls back to framework defaults (flagged
// `assumed: true` in `sources`), and because e2e is advisory a wrong guess only
// yields an advisory-blocked provision, never a gate failure.
//
// Scope: the NestJS-backend + Vite-frontend stack ONW/kevin target. Anything it
// cannot parse degrades to a default; it does not attempt to understand
// arbitrary frameworks.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const DEFAULT_BACKEND_PORT = 3000;
const DEFAULT_FRONTEND_PORT = 5173;

const readIf = (p) => {
  try {
    return existsSync(p) ? readFileSync(p, "utf8") : null;
  } catch {
    return null;
  }
};

// First main.{ts,js} under the backend dir (src/main.ts is the Nest convention).
function readMain(backendDir) {
  for (const rel of ["src/main.ts", "src/main.js", "main.ts", "main.js"]) {
    const t = readIf(join(backendDir, rel));
    if (t != null) return t;
  }
  return null;
}

function readViteConfig(frontendDir) {
  for (const rel of ["vite.config.ts", "vite.config.js", "vite.config.mts", "vite.config.mjs"]) {
    const t = readIf(join(frontendDir, rel));
    if (t != null) return t;
  }
  return null;
}

// Read a dotenv value for `key`. Last uncommented assignment wins; surrounding
// quotes stripped. Returns the raw string, or null.
function envValue(text, key) {
  if (!text) return null;
  let val = null;
  for (const line of text.split(/\r?\n/)) {
    if (line.trimStart().startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    if (line.slice(0, eq).trim() !== key) continue;
    val = line.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
  }
  return val;
}

// backend port: .env PORT (what the server actually binds) → the `?? N` / `|| N`
// default or a literal app.listen(N) in main.ts → framework default.
function deriveBackendPort(backendDir, defaultPort) {
  const env = readIf(join(backendDir, ".env"));
  const fromEnv = env && envValue(env, "PORT");
  const envDigits = fromEnv && fromEnv.match(/^\d+/);
  if (envDigits) return { value: Number(envDigits[0]), source: ".env PORT" };

  const main = readMain(backendDir);
  if (main) {
    const fallback = main.match(/process\.env\.PORT\s*(?:\?\?|\|\|)\s*(\d+)/);
    if (fallback) return { value: Number(fallback[1]), source: "main.ts PORT default", assumed: true };
    const literal = main.match(/\.listen\(\s*(\d+)/);
    if (literal) return { value: Number(literal[1]), source: "main.ts app.listen()" };
  }
  return { value: defaultPort, source: "framework default", assumed: true };
}

// backend prefix: NestJS setGlobalPrefix('...'). Normalised to a leading-slash
// path; empty string means "served at root". URI versioning (enableVersioning)
// is intentionally NOT parsed — the health probe treats any <500 (incl. 404) as
// "up", so hitting the base prefix without the /vN segment still proves the
// server is listening.
function deriveBackendPrefix(backendDir) {
  const main = readMain(backendDir);
  if (main) {
    const m = main.match(/setGlobalPrefix\(\s*[`'"]([^`'"]+)[`'"]/);
    if (m) {
      const p = m[1].trim().replace(/^\/+|\/+$/g, "");
      return { value: p ? `/${p}` : "", source: "main.ts setGlobalPrefix()" };
    }
  }
  return { value: "", source: "root (no setGlobalPrefix)", assumed: true };
}

// frontend port: the `port:` inside vite's `server: { ... }` block (NOT a proxy
// port). Falls back to vite's own default 5173.
function deriveFrontendPort(frontendDir, defaultPort) {
  const vite = readViteConfig(frontendDir);
  if (vite) {
    const server = vite.match(/server\s*:\s*\{/);
    if (server) {
      const m = vite.slice(server.index).match(/port\s*:\s*(\d+)/);
      if (m) return { value: Number(m[1]), source: "vite server.port" };
    }
  }
  return { value: defaultPort, source: "vite default", assumed: true };
}

// deriveTopology: compute { backend, frontend, sources } from the project.
// opts.backendCwd / opts.frontendCwd default to the ONW/kevin src/backend,
// src/frontend layout; opts.defaults.{backendPort,frontendPort} let a caller
// (policy) supply the last-resort port.
export function deriveTopology(repoRoot, opts = {}) {
  const backendDir = join(repoRoot, opts.backendCwd ?? "src/backend");
  const frontendDir = join(repoRoot, opts.frontendCwd ?? "src/frontend");
  const defaults = opts.defaults ?? {};

  const bPort = deriveBackendPort(backendDir, defaults.backendPort ?? DEFAULT_BACKEND_PORT);
  const bPrefix = deriveBackendPrefix(backendDir);
  const fPort = deriveFrontendPort(frontendDir, defaults.frontendPort ?? DEFAULT_FRONTEND_PORT);

  return {
    backend: {
      port: bPort.value,
      prefix: bPrefix.value,
      health_url: `http://localhost:${bPort.value}${bPrefix.value}`,
    },
    frontend: {
      port: fPort.value,
      health_url: `http://localhost:${fPort.value}`,
    },
    sources: { backend_port: bPort, backend_prefix: bPrefix, frontend_port: fPort },
  };
}

// Map a provision server (by name) to its derived health_url, or null if the
// name is not one deriveTopology understands (caller then requires an explicit
// policy health_url for it).
export function derivedHealthUrl(serverName, topology) {
  if (serverName === "backend") return topology.backend.health_url;
  if (serverName === "frontend") return topology.frontend.health_url;
  return null;
}
