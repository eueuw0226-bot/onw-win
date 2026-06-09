# Runtime 層與 OpenSpec 整合 {#runtime}

## Adapters {#adapters}

adapter 介面為 `spawn(brief, manifest, schema) → {artifacts, usage}`。出貨兩個 adapter：
`codex exec`（參考）與 `claude -p`。adapter 選擇是 `policy.json` 設定、無 env 旁路。usage
回報原生餵 `metrics.json`，故 B0 起每變更皆有量測。沙箱對映：read-only → 唯讀工具（無
shell）；workspace-write → 寫工具，信任邊界為 worktree＋diff guard。

## Runtime 檔案 {#runtime-files}

恰 **5 份站 brief＋3 份探勘卡＝8 份 runtime 檔**（`runtime/briefs/`、`runtime/roles/`）。
名冊固定；禁止為單次變更增卡。brief ≤120 行；探勘卡 ≤80 行且帶 K6 證據契約。

## 入口鏈 {#entry-chain}

`templates/runtime/AGENTS.md` 是薄殼、只指 `node one-n-workflow/bin/onw.mjs`；
`one-n-workflow/AGENTS.md` 是 ≤60 行的內部 guardrail。Skill 與 `.agents/` 發現式載入整個
退役——消失、非修好。OPSX 互動 prompts 保留於 `templates/codex-prompts/`（由
`scripts/sync-opsx-prompts.mjs` 散佈）作為互動後備。

## OpenSpec 整合 {#openspec-integration}

- 一律直呼 CLI（`--yes`、`--json`、`--no-interactive`、`--strict`、非零 exit code）；
  絕不依賴 skill 內部行為（#863 的教訓）。
- recorder 做防禦性 JSON 擷取（首次執行 stdout banner 污染真實存在並已處理）。
- 軌道 ↔ profile：S slim、M/L 標準。P6 的 `openspec archive --yes` 把 delta 併入基線；
  driver 隨後從能力面重新生成 `specs/spec-index.md` 並寫 freeze 記錄。
- 退役元件（舊 8-phase 模板、獨立 `check-*.mjs` 腳本、髒檔自報）在 live 樹不存在；其意圖
  吸收進 `driver/gates/` 與 worktree 模型。
