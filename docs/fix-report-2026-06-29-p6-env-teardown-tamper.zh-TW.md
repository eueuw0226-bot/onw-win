# Fix report — P6 false-T4：e2e provision teardown 刪掉 tracked .env（2026-06-29）

分支：`fix/weak-test-leg-failfast`（基底 `feat/p0-code-graph` + 本輪修復；**不含** codegraph ondemand 改動）

## 起因（RMS US-035 codegraph A/B run）

一個 P0~P5 全綠、26/26 RQ pass、T5 已 accept 的 L 軌 run，在 **P6 卡 T4 tamper-suspect 無法落地**。
worktree 唯一的未提交變更是 ` D src/backend/.env`（被刪）。這不是竄改，是設定衝突造成的**假性 T4**。

## 根因（程式碼路徑）

- `driver/provision.mjs` 的 e2e provisioning 假設 **`.env` 是 gitignored**（註解 :87-90、:144；policy 註解亦然）。
  - `copyEnvFiles`（:91-102）在開 server 前把主樹 `.env` 複製進 worktree。
  - `teardown`（:200-210）→ `removeEnvFiles`（:104-112）在 finally **無條件 `rmSync`** 掉 worktree 的 `.env`。
- 但 RMS 在 `e1a3e21`「Commit src/backend/.env for shared dev setup」**force-add 把 `.env` 提交進版控（tracked）**。
  於是 `git worktree add` 會 checkout 它 → teardown 的 `rmSync` 變成一筆 **tracked 檔刪除** → P6「worktree 必須等於已驗證 diff、每個變更都要是 driver commit」的完整性稽核判 **T4**，且 P6 樹完整性**只給 abort**（設計上絕不在被竄改的樹上落地）。
- 觸發條件：L/M 軌（e2e advisory 自動跑）或 e2e 啟用 **×** 目標 repo 把 `.env` tracked。與 codegraph A/B 開關**正交**（三個 arm 都會撞）。

## 修法（`driver/provision.mjs` `removeEnvFiles`）

teardown 時分辨 tracked / untracked：

- **tracked**（`git ls-files -- <rel>` 非空）→ `git checkout -- <rel>` **還原**committed 版本（同時抵銷 copyEnvFiles 的覆寫）→ worktree 與 HEAD 逐位元相同 → P6 乾淨。
- **untracked**（gitignored 的新複本）→ `rmSync`（**原行為不變**）。

只動 teardown 端、不動 copy 端；對「.env 真的是 gitignored」的常態零影響。

## 測試（`driver-tests/env-teardown.test.mjs`，3/3 綠）

從公開入口 `teardown` 驗證：(1) **tracked .env → 還原**，`git status --porcelain` 空（這就是修掉的 false-T4）；
(2) gitignored .env → 刪除（原行為保留）；(3) 無 `env_files` → no-op。皆不依賴 dry-run，故本機可綠。

## 還有別的辦法嗎（為何選框架修法）

設定面繞法仍可用（皆 between-runs）：`e2e.enable=false`／`e2e.provision.env_files=[]`／`git rm --cached src/backend/.env`。
但那要每個 tracked-.env 的目標各自處理；本修法在**框架層一次根治**，且保留 e2e 仍可在 tracked-.env 專案正常跑。
