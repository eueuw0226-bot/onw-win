#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = "install-runtime-entrypoints";
const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const workflowRoot = path.resolve(scriptDir, "..");
const templateRoot = path.join(workflowRoot, "templates", "runtime");

function print(payload, code) {
  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  process.exit(code);
}

function usage(code = 0, message = "") {
  print({
    script: SCRIPT,
    status: code === 0 ? "HELP" : "USAGE_ERROR",
    message,
    usage: "node one-n-workflow/scripts/install-runtime-entrypoints.mjs --target-root <path> [--check] [--dry-run] [--force]",
    exit_codes: {
      success: 0,
      out_of_sync_or_conflict: 1,
      usage_or_config_error: 2
    }
  }, code);
}

function parseArgs(argv) {
  const args = {
    targetRoot: "",
    check: false,
    dryRun: false,
    force: false
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") usage(0);
    if (arg === "--target-root") {
      const value = argv[i + 1];
      if (!value || value.startsWith("--")) usage(2, "Missing value for --target-root");
      args.targetRoot = path.resolve(value);
      i += 1;
      continue;
    }
    if (arg === "--check") {
      args.check = true;
      continue;
    }
    if (arg === "--dry-run") {
      args.dryRun = true;
      continue;
    }
    if (arg === "--force") {
      args.force = true;
      continue;
    }
    usage(2, `Unknown argument: ${arg}`);
  }

  if (!args.targetRoot) usage(2, "Missing --target-root");
  if (args.check && args.dryRun) usage(2, "Use only one of --check or --dry-run");
  if (args.check && args.force) usage(2, "--force cannot be combined with --check");

  return args;
}

function exists(filePath) {
  try {
    return fs.existsSync(filePath);
  } catch {
    return false;
  }
}

function isDirectory(filePath) {
  try {
    return fs.statSync(filePath).isDirectory();
  } catch {
    return false;
  }
}

function isFile(filePath) {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function relativeDisplay(root, filePath) {
  const relative = path.relative(root, filePath);
  return normalizeSlashes(relative || ".");
}

function normalizeSlashes(value) {
  return value.replace(/\\/g, "/");
}

function listTemplateFiles(root) {
  const files = [];

  function walk(current) {
    const entries = fs.readdirSync(current, { withFileTypes: true })
      .sort((left, right) => left.name.localeCompare(right.name));

    for (const entry of entries) {
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile()) {
        files.push({
          relativePath: relativeDisplay(root, fullPath),
          sourcePath: fullPath
        });
      }
    }
  }

  walk(root);
  return files;
}

function sameFile(leftPath, rightPath) {
  if (!isFile(leftPath) || !isFile(rightPath)) return false;
  const left = fs.readFileSync(leftPath);
  const right = fs.readFileSync(rightPath);
  return left.length === right.length && left.equals(right);
}

function classifyFile(file, options) {
  const targetPath = path.join(options.targetRoot, ...file.relativePath.split("/"));
  const targetExists = exists(targetPath);
  const entry = {
    path: file.relativePath,
    source: relativeDisplay(workflowRoot, file.sourcePath),
    target: relativeDisplay(options.targetRoot, targetPath),
    action: "",
    reason: ""
  };

  if (!targetExists) {
    entry.action = options.check ? "missing" : "add";
    entry.reason = options.check
      ? "target file is missing"
      : "target file will be created";
    return { ...entry, sourcePath: file.sourcePath, targetPath };
  }

  if (!isFile(targetPath)) {
    entry.action = options.check ? "different" : "conflict";
    entry.reason = "target path exists but is not a file";
    return { ...entry, sourcePath: file.sourcePath, targetPath };
  }

  if (sameFile(file.sourcePath, targetPath)) {
    entry.action = options.check ? "match" : "skip";
    entry.reason = "target file matches template";
    return { ...entry, sourcePath: file.sourcePath, targetPath };
  }

  if (options.check) {
    entry.action = "different";
    entry.reason = "target file differs from template";
  } else if (options.force) {
    entry.action = "update";
    entry.reason = "target file differs and --force was provided";
  } else {
    entry.action = "conflict";
    entry.reason = "target file differs; rerun with --force to overwrite";
  }

  return { ...entry, sourcePath: file.sourcePath, targetPath };
}

function summarize(entries) {
  const summary = {};
  for (const entry of entries) {
    summary[entry.action] = (summary[entry.action] || 0) + 1;
  }
  return summary;
}

function writeEntries(entries) {
  for (const entry of entries) {
    if (!["add", "update"].includes(entry.action)) continue;
    fs.mkdirSync(path.dirname(entry.targetPath), { recursive: true });
    fs.copyFileSync(entry.sourcePath, entry.targetPath);
  }
}

function withoutInternalPaths(entry) {
  const { sourcePath, targetPath, ...publicEntry } = entry;
  return publicEntry;
}

function configError(message, details = {}) {
  print({
    script: SCRIPT,
    status: "CONFIG_ERROR",
    message,
    workflow_root: workflowRoot,
    template_root: templateRoot,
    ...details
  }, 2);
}

const args = parseArgs(process.argv.slice(2));

if (!isDirectory(workflowRoot)) {
  configError("Workflow root is not a directory");
}
if (!isDirectory(templateRoot)) {
  configError("Runtime template root is not a directory");
}
if (!isDirectory(args.targetRoot)) {
  configError("Target root is not a directory", { target_root: args.targetRoot });
}

const mode = args.check ? "check" : args.dryRun ? "dry-run" : "install";
const templateFiles = listTemplateFiles(templateRoot);
if (templateFiles.length === 0) {
  configError("Runtime template contains no files");
}

const entries = templateFiles.map((file) => classifyFile(file, args));
const hasConflict = entries.some((entry) => entry.action === "conflict");
const hasOutOfSync = entries.some((entry) => ["missing", "different"].includes(entry.action));

if (args.check) {
  print({
    script: SCRIPT,
    mode,
    status: hasOutOfSync ? "OUT_OF_SYNC" : "PASS",
    workflow_root: workflowRoot,
    template_root: templateRoot,
    target_root: args.targetRoot,
    summary: summarize(entries),
    files: entries.map(withoutInternalPaths)
  }, hasOutOfSync ? 1 : 0);
}

if (!args.dryRun && !hasConflict) {
  writeEntries(entries);
}

print({
  script: SCRIPT,
  mode,
  status: hasConflict ? "CONFLICT" : "PASS",
  workflow_root: workflowRoot,
  template_root: templateRoot,
  target_root: args.targetRoot,
  force: args.force,
  wrote_files: !args.dryRun && !hasConflict,
  summary: summarize(entries),
  files: entries.map(withoutInternalPaths)
}, hasConflict ? 1 : 0);
