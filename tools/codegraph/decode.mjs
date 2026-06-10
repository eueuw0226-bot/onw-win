#!/usr/bin/env node
// ONW2 code-graph decoder.
//
// Reads an official SCIP index (index.scip, produced by scip-typescript) using
// the official scip.proto schema and protobufjs, and emits a normalized,
// byte-stable JSON graph the driver can read. The index itself stays 100%
// official SCIP — this tool only DECODES the official format (the Windows-only
// substitute for the `scip` Go CLI, which ships no Windows binary).
//
// Output is deterministic by construction: relative paths only (no project_root
// absolute path), sorted documents/symbols/refs, no timestamps. Same source +
// same tool version => byte-identical JSON => stable hash for the ledger chain.
//
// Usage: node decode.mjs <index.scip> <output.json> [--proto <scip.proto>]

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import protobuf from "protobufjs";

const HERE = dirname(fileURLToPath(import.meta.url));

// SCIP SymbolRole bitset (scip.proto): Definition = 0x1.
const ROLE_DEFINITION = 0x1;

function parseArgs(argv) {
  const positional = [];
  let proto = join(HERE, "scip.proto");
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--proto") {
      proto = argv[i + 1];
      i += 1;
    } else {
      positional.push(argv[i]);
    }
  }
  if (positional.length < 2) {
    console.error("usage: node decode.mjs <index.scip> <output.json> [--proto <scip.proto>]");
    process.exit(2);
  }
  return { indexPath: positional[0], outPath: positional[1], protoPath: proto };
}

// Derive a human-readable name from a SCIP symbol moniker. scip-typescript
// 0.4.0 does not populate SymbolInformation.display_name, so we parse the
// trailing descriptor of the moniker (deterministic, pure):
//   "<scheme> <mgr> <pkg> <ver> <descriptors>" where descriptors are suffix-
//   coded: name/ (namespace) name# (type) name. (term) name(). (method)
//   (param) [typeparam]. Names with specials are backtick-wrapped.
function deriveName(symbol) {
  if (symbol.startsWith("local ")) return symbol;
  let d = symbol.split(" ").slice(4).join(" ").trim();
  if (!d) return "";
  // trailing parameter (name) or type-parameter [name]
  let m = d.match(/[([]([^()[\]]+)[)\]]\.?$/);
  if (m) return m[1];
  d = d.replace(/\([^()]*\)\.?$/, "");   // drop a method-call disambiguator ().
  d = d.replace(/[#./:!]+$/, "");         // drop one trailing descriptor marker
  m = d.match(/`([^`]+)`$/);              // backtick-quoted last segment
  if (m) return m[1];
  m = d.match(/[A-Za-z0-9_$]+$/);         // last plain identifier
  return m ? m[0] : d;
}

// SCIP ranges are [startLine, startChar, endChar] (same-line) or
// [startLine, startChar, endLine, endChar]. Normalize to the 4-tuple.
function normRange(r) {
  if (!Array.isArray(r)) return [0, 0, 0, 0];
  if (r.length === 3) return [r[0], r[1], r[0], r[2]];
  if (r.length >= 4) return [r[0], r[1], r[2], r[3]];
  return [r[0] ?? 0, r[1] ?? 0, r[0] ?? 0, r[1] ?? 0];
}

const cmpStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const cmpSite = (a, b) =>
  cmpStr(a.path, b.path) ||
  a.range[0] - b.range[0] || a.range[1] - b.range[1] ||
  a.range[2] - b.range[2] || a.range[3] - b.range[3];

async function main() {
  const { indexPath, outPath, protoPath } = parseArgs(process.argv.slice(2));
  const root = await protobuf.load(protoPath);
  const Index = root.lookupType("scip.Index");

  const buf = readFileSync(indexPath);
  const msg = Index.decode(buf);
  const idx = Index.toObject(msg, {
    enums: String,    // SymbolInformation.kind / SyntaxKind as readable names
    longs: Number,
    arrays: true,
    defaults: false,
  });

  // symbol moniker -> aggregated record
  const symbols = new Map();
  const rec = (sym) => {
    let r = symbols.get(sym);
    if (!r) {
      r = { symbol: sym, display_name: "", kind: "", def: null, refs: [], relationships: [] };
      symbols.set(sym, r);
    }
    return r;
  };

  const documents = [];
  let defCount = 0;
  let refCount = 0;

  for (const doc of idx.documents ?? []) {
    const path = doc.relativePath ?? doc.relative_path ?? "";
    documents.push(path);

    // SymbolInformation attached to this document (display_name, kind, relationships)
    for (const si of doc.symbols ?? []) {
      const r = rec(si.symbol);
      if (si.displayName ?? si.display_name) r.display_name = si.displayName ?? si.display_name;
      if (si.kind) r.kind = String(si.kind);
      for (const rel of si.relationships ?? []) {
        r.relationships.push({
          symbol: rel.symbol,
          is_implementation: Boolean(rel.isImplementation ?? rel.is_implementation),
          is_reference: Boolean(rel.isReference ?? rel.is_reference),
          is_type_definition: Boolean(rel.isTypeDefinition ?? rel.is_type_definition),
          is_definition: Boolean(rel.isDefinition ?? rel.is_definition),
        });
      }
    }

    for (const occ of doc.occurrences ?? []) {
      if (!occ.symbol) continue;
      const role = occ.symbolRoles ?? occ.symbol_roles ?? 0;
      const site = { path, range: normRange(occ.range) };
      const r = rec(occ.symbol);
      if (role & ROLE_DEFINITION) {
        if (!r.def) r.def = site; // first definition wins; refs still collected
        defCount += 1;
      } else {
        r.refs.push(site);
        refCount += 1;
      }
    }
  }

  // external symbols carry display_name/kind/relationships for cross-package refs
  for (const si of idx.externalSymbols ?? idx.external_symbols ?? []) {
    const r = rec(si.symbol);
    if (si.displayName ?? si.display_name) r.display_name = si.displayName ?? si.display_name;
    if (si.kind) r.kind = String(si.kind);
  }

  // deterministic ordering
  documents.sort(cmpStr);
  const symList = [...symbols.values()].sort((a, b) => cmpStr(a.symbol, b.symbol));
  for (const s of symList) {
    if (!s.display_name) s.display_name = deriveName(s.symbol);
    s.refs.sort(cmpSite);
    s.relationships.sort((a, b) => cmpStr(a.symbol, b.symbol));
  }

  const tool = idx.metadata?.toolInfo ?? idx.metadata?.tool_info ?? {};
  const graph = {
    schema: 1,
    generator: {
      // explicit + stable; deliberately NOT capturing metadata.project_root
      // (absolute, machine-specific — would break the byte-stable hash)
      name: tool.name ?? "scip-typescript",
      version: tool.version ?? "",
    },
    stats: {
      documents: documents.length,
      symbols: symList.length,
      definitions: defCount,
      references: refCount,
    },
    documents,
    symbols: symList,
  };

  writeFileSync(outPath, `${JSON.stringify(graph, null, 2)}\n`);
  // small summary to stdout for the recorder log (the big JSON is on disk)
  console.log(
    `code-graph: ${graph.stats.documents} docs, ${graph.stats.symbols} symbols, ` +
    `${graph.stats.definitions} defs, ${graph.stats.references} refs -> ${outPath}`,
  );
}

main().catch((err) => {
  console.error(`decode failed: ${err?.stack ?? err}`);
  process.exit(1);
});
