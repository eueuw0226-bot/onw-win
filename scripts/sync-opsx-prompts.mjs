#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = "sync-opsx-prompts";
const PROMPT_FILES = ["opsx-apply.md", "opsx-verify.md", "opsx-archive.md"];

function print(payload, code) {
  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  process.exit(code);
}

function usage(code = 0, message = "") {
  print({
    script: SCRIPT,
    status: code === 0 ? "HELP" : "USAGE_ERROR",
    message,
    usage: "node one-n-workflow/scripts/sync-opsx-prompts.mjs --target-root <path> [--scope codex-home|target-root] [--prompt-root <path>] [--check] [--dry-run]",
    exit_codes: { synced_or_check_pass: 0, check_failed: 1, usage_or_config_error: 2 }
  }, code);
}

function parseArgs(argv) {
  const args = { check: false, dryRun: false, scope: "codex-home" };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") usage(0);
    if (arg === "--check") {
      args.check = true;
      continue;
    }
    if (arg === "--dry-run") {
      args.dryRun = true;
      continue;
    }
    if (arg === "--target-root") {
      const value = argv[i + 1];
      if (!value || value.startsWith("--")) usage(2, "Missing value for --target-root");
      args.targetRoot = value;
      i += 1;
      continue;
    }
    if (arg === "--scope") {
      const value = argv[i + 1];
      if (!value || value.startsWith("--")) usage(2, "Missing value for --scope");
      if (!new Set(["codex-home", "target-root"]).has(value)) {
        usage(2, "Invalid --scope; use codex-home or target-root");
      }
      args.scope = value;
      i += 1;
      continue;
    }
    if (arg === "--prompt-root") {
      const value = argv[i + 1];
      if (!value || value.startsWith("--")) usage(2, "Missing value for --prompt-root");
      args.promptRoot = value;
      i += 1;
      continue;
    }
    usage(2, `Unknown argument: ${arg}`);
  }
  if (!args.targetRoot) usage(2, "Missing --target-root");
  return {
    targetRoot: path.resolve(args.targetRoot),
    promptRoot: args.promptRoot ? path.resolve(args.promptRoot) : "",
    scope: args.scope,
    check: args.check,
    dryRun: args.dryRun
  };
}

function normalize(text) {
  return text.replace(/\r\n/g, "\n");
}

function readRequired(filePath) {
  try {
    return fs.readFileSync(filePath, "utf8");
  } catch (error) {
    print({
      script: SCRIPT,
      status: "CONFIG_ERROR",
      message: `Unable to read required file: ${filePath}`,
      error: error.message
    }, 2);
  }
}

function codexHome() {
  const envHome = process.env.CODEX_HOME?.trim();
  return path.resolve(envHome ? envHome : path.join(os.homedir(), ".codex"));
}

function resolvePromptRoot({ promptRoot, scope, targetRoot }) {
  if (promptRoot) return promptRoot;
  if (scope === "target-root") return path.join(targetRoot, ".codex", "prompts");
  return path.join(codexHome(), "prompts");
}

const args = parseArgs(process.argv.slice(2));
const { targetRoot, check, dryRun } = args;
try {
  if (!fs.statSync(targetRoot).isDirectory()) {
    throw new Error("target root is not a directory");
  }
} catch (error) {
  print({
    script: SCRIPT,
    status: "CONFIG_ERROR",
    message: `Invalid --target-root: ${targetRoot}`,
    error: error.message
  }, 2);
}

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const workflowRoot = path.resolve(scriptDir, "..");
const templateRoot = path.join(workflowRoot, "templates", "codex-prompts");
const promptRoot = resolvePromptRoot(args);
const results = [];

for (const fileName of PROMPT_FILES) {
  const templatePath = path.join(templateRoot, fileName);
  const targetPath = path.join(promptRoot, fileName);
  const templateText = readRequired(templatePath);
  const targetExists = fs.existsSync(targetPath);
  const targetText = targetExists ? fs.readFileSync(targetPath, "utf8") : "";
  const inSync = targetExists && normalize(targetText) === normalize(templateText);

  if (!check && !dryRun && !inSync) {
    fs.mkdirSync(promptRoot, { recursive: true });
    fs.writeFileSync(targetPath, templateText, "utf8");
  }

  results.push({
    file: fileName,
    template_path: path.relative(targetRoot, templatePath),
    target_path: path.relative(targetRoot, targetPath),
    status: inSync ? "in_sync" : check ? "out_of_sync" : dryRun ? "would_sync" : "synced"
  });
}

const ok = results.every((result) => result.status === "in_sync")
  || (!check && results.every((result) => ["in_sync", "synced", "would_sync"].includes(result.status)));

print({
  script: SCRIPT,
  target_root: targetRoot,
  scope: args.promptRoot ? "custom" : args.scope,
  codex_home: codexHome(),
  template_root: path.relative(targetRoot, templateRoot),
  prompt_root: path.isAbsolute(promptRoot) ? promptRoot : path.relative(targetRoot, promptRoot),
  mode: check ? "check" : dryRun ? "dry-run" : "sync",
  status: ok ? "PASS" : "BLOCKED",
  results
}, ok ? 0 : 1);
