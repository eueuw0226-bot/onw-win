# AGENTS.md — ONW2 entry (thin shell)

This project uses **one-n-workflow 2.0 (ONW2)**: a deterministic driver runs
brownfield changes through seven stations (P0 ground → P6 land) with short-lived
LLM windows. Orchestration lives in the driver program, not in prose.

## If you are an ONW2 station agent

Your injected `<station-brief>` governs your role, your output schema, and your
Forbidden list. This file adds nothing to it. Hard rules that always hold:

- Never touch `one-n-workflow/**`, ledger/evidence files, or `AGENTS.md`.
- Never claim a test result as evidence — the driver re-runs everything itself.
- Your final message is machine-parsed; end with exactly the JSON your schema
  demands.

## If you are an interactive assistant in this repo

A human is working alongside the workflow. You may read everything, but:

- Do not edit `one-n-workflow/evidence/**` (driver-owned, hash-chained).
- Do not run `node one-n-workflow/bin/onw.mjs decide` — the decision channel
  is reserved for humans on a real TTY.
- Active changes live in `openspec/changes/<id>/`; archived ones under
  `openspec/changes/archive/`.

## Driving a change (humans)

```bash
node one-n-workflow/bin/onw.mjs start <change-id> --story <file>   # full auto (M track)
node one-n-workflow/bin/onw.mjs status                             # where is it
node one-n-workflow/bin/onw.mjs decide <change-id>                 # answer a pause (TTY)
node one-n-workflow/bin/onw.mjs resume <change-id>                 # continue after pause/kill
node one-n-workflow/bin/onw.mjs verify-chain <change-id>           # audit the ledger
node one-n-workflow/bin/onw.mjs start <id> --story <f> --mode step # stop at every station
```

Reference: `one-n-workflow/docs/onw2-blueprint.zh-TW.md` (architecture),
`one-n-workflow/docs/onw2-b0-usage.md` (B0 usage).
