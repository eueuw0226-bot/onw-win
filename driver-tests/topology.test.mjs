// deriveTopology (option-2 #2 fix): read a project's own backend .env / main.ts
// and frontend vite config to compute e2e health URLs, so the provisioner no
// longer needs a hand-edited policy health_url per target. Pure/read-only —
// runs everywhere, no external tools.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deriveTopology, derivedHealthUrl } from "../driver/topology.mjs";

// Scaffold a fake repo: { backendEnv, backendMain, viteConfig } are file bodies;
// omit any to leave that file absent.
function scaffold({ backendEnv, backendMain, viteConfig } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "onw-topo-"));
  const be = join(dir, "src", "backend");
  const fe = join(dir, "src", "frontend");
  mkdirSync(join(be, "src"), { recursive: true });
  mkdirSync(fe, { recursive: true });
  if (backendEnv != null) writeFileSync(join(be, ".env"), backendEnv, "utf8");
  if (backendMain != null) writeFileSync(join(be, "src", "main.ts"), backendMain, "utf8");
  if (viteConfig != null) writeFileSync(join(fe, "vite.config.ts"), viteConfig, "utf8");
  return dir;
}

test("topology: SDD-clean shape => backend :3000/api, frontend :5173", () => {
  const dir = scaffold({
    backendEnv: 'PORT=3000\nFRONTEND_ORIGIN="http://localhost:5174"\n',
    backendMain: "async function bootstrap() {\n  app.setGlobalPrefix('api');\n  const port = Number(process.env.PORT ?? 3000);\n  await app.listen(port);\n}\n",
    viteConfig: "export default defineConfig({\n  server: {\n    port: 5173,\n    proxy: { '/api': { target: 'http://localhost:3000' } },\n  },\n});\n",
  });
  const t = deriveTopology(dir);
  assert.equal(t.backend.port, 3000);
  assert.equal(t.backend.prefix, "/api");
  assert.equal(t.backend.health_url, "http://localhost:3000/api");
  assert.equal(t.frontend.port, 5173);
  assert.equal(t.frontend.health_url, "http://localhost:5173");
  assert.equal(t.sources.backend_port.source, ".env PORT");
  assert.equal(t.sources.frontend_port.source, "vite server.port");
  // proxy target (also :3000) must NOT be picked as the frontend port
  assert.notEqual(t.frontend.port, 3000);
});

test("topology: multi-segment prefix in setGlobalPrefix => kept verbatim (:4000/api/v1)", () => {
  const dir = scaffold({
    backendEnv: "PORT=4000\n",
    backendMain: "app.setGlobalPrefix('api/v1');\nawait app.listen(process.env.PORT ?? 4000);\n",
  });
  const t = deriveTopology(dir);
  assert.equal(t.backend.health_url, "http://localhost:4000/api/v1");
});

test("topology: no .env PORT => main.ts `?? N` default (assumed)", () => {
  const dir = scaffold({
    backendMain: "app.setGlobalPrefix('api');\nawait app.listen(process.env.PORT ?? 8080);\n",
  });
  const t = deriveTopology(dir);
  assert.equal(t.backend.port, 8080);
  assert.equal(t.sources.backend_port.source, "main.ts PORT default");
  assert.equal(t.sources.backend_port.assumed, true);
});

test("topology: literal app.listen(N) with no env => picks the literal", () => {
  const dir = scaffold({ backendMain: "await app.listen(4100);\n" });
  const t = deriveTopology(dir);
  assert.equal(t.backend.port, 4100);
  assert.equal(t.sources.backend_port.source, "main.ts app.listen()");
});

test("topology: no setGlobalPrefix => served at root, health has no path", () => {
  const dir = scaffold({ backendEnv: "PORT=3000\n" });
  const t = deriveTopology(dir);
  assert.equal(t.backend.prefix, "");
  assert.equal(t.backend.health_url, "http://localhost:3000");
  assert.equal(t.sources.backend_prefix.assumed, true);
});

test("topology: empty project => framework defaults, all flagged assumed", () => {
  const dir = scaffold({});
  const t = deriveTopology(dir);
  assert.equal(t.backend.port, 3000);
  assert.equal(t.frontend.port, 5173);
  assert.equal(t.sources.backend_port.assumed, true);
  assert.equal(t.sources.frontend_port.assumed, true);
});

test("topology: policy-supplied defaults are the last-resort fallback", () => {
  const dir = scaffold({});
  const t = deriveTopology(dir, { defaults: { backendPort: 4000, frontendPort: 5199 } });
  assert.equal(t.backend.port, 4000);
  assert.equal(t.frontend.port, 5199);
});

test("topology: derivedHealthUrl maps by server name, null for unknown", () => {
  const dir = scaffold({ backendEnv: "PORT=3000\n", backendMain: "app.setGlobalPrefix('api');\n" });
  const t = deriveTopology(dir);
  assert.equal(derivedHealthUrl("backend", t), "http://localhost:3000/api");
  assert.equal(derivedHealthUrl("frontend", t), "http://localhost:5173");
  assert.equal(derivedHealthUrl("worker", t), null);
});
