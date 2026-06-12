# ONW2 操作疑難排解（Troubleshooting）

> 收錄使用 ONW2 時遇到的操作問題與正解。新問題往下追加即可。

---

## Q1：`onw decide <id>` 出現「無法辨識 'onw'」

**症狀**

```
PS C:\Users\EUGENEW0226> onw decide delete-notification
onw : 無法辨識 'onw' 詞彙是否為 Cmdlet、函數、指令檔或可執行程式的名稱。請檢查名稱拼字是否正確，
如果包含路徑的話，請確認路徑是否正確，然後再試一次。
    + CategoryInfo          : ObjectNotFound: (onw:String) [], CommandNotFoundException
    + FullyQualifiedErrorId : CommandNotFoundException
```

**根因（兩個）**

1. **`onw` 不是已安裝的全域指令**——它只是 README 為了好讀用的簡寫。真正的入口是
   `node one-n-workflow/bin/onw.mjs`。系統 PATH 上沒有 `onw`，所以 PowerShell 找不到。
2. **執行所在目錄錯了**：上面是在家目錄 `C:\Users\...` 跑。CLI 會以「**當前專案根**」去找這條變更的
   狀態與金鑰（`one-n-workflow/evidence/<id>/`）；在家目錄找不到這條 run（會回 `no run key for
   this change on this machine.` 之類）。

**正解**

```powershell
# 1) 先切到「掛載 one-n-workflow/ 的目標專案根目錄」（= 當初 start 這條變更的地方）
cd <目標專案根>

# 2) 用 node 跑完整路徑（不是 onw）
node one-n-workflow/bin/onw.mjs decide delete-notification
```

**TTY 說明（這部分本來就對，不是錯誤）**

- `onw decide` 要求**真互動 TTY**（`bin/onw.mjs` 會檢查 `process.stdin.isTTY` / `process.stdout.isTTY`），
  目的是確保決策「**是真人按的、不是 agent**」。
- 一個**正常的 PowerShell / CMD / Windows Terminal 視窗就是合格 TTY**；由你本人在真終端機執行，
  正是它的設計意圖——另一個對話裡的 agent 故意碰不到這個通道，所以它才請你「自己開終端機用這個指令」。

**檢查清單**

- [ ] 用 `node one-n-workflow/bin/onw.mjs ...`，不是 `onw ...`
- [ ] 在**目標專案根目錄**執行（不是家目錄）
- [ ] 在**真終端機**執行（PowerShell / CMD / Windows Terminal），不是透過 agent 工具面
- [ ] （可選）先 `node one-n-workflow/bin/onw.mjs status <id>` 確認 run 確實暫停中、卡在哪個觸發點，再 `decide`

**可選：想直接打 `onw`**

設一個 PowerShell function / alias，或對該 CLI 做 `npm link`。屬額外設定，不設也能用上面的完整寫法。

---

## Q2：`D:\rms` 的 checkpoint 還是 tsc，FAIL→PASS 只到型別層（縫 C）— ✅ 已解決

**背景**

- fast 真套件（`tools/fast-test/run.mjs` + `project.test` 切換 + `driver/context.mjs` 的 `{ow}/{repo}` 替換）
  已在框架 repo 的 `feat/p0-code-graph` 分支做好並 push，但**尚未同步到 `D:\rms\one-n-workflow`**。
- 實測 `D:\rms` 的 `project.test.argv` 仍是 `["node","src/backend/node_modules/typescript/bin/tsc",
  "-p","src/backend/tsconfig.json","--noEmit","--incremental","false"]`（純型別檢查）。
- 註：`D:\rms` **已有** `project.e2e`（P5 advisory），但**沒有** fast wrapper——兩者是分開的。

**影響**

- `D:\rms` 上跑的變更（含進行中的 `delete-notification`），每個 P4 checkpoint 由 driver 跑的是 **tsc**，
  所以 FAIL→PASS / PASS→PASS 的「綠」= **能編譯／型別過**，不是**測試斷言通過**。
- builder 寫的 jest/vitest 測試檔，**driver 不會執行它們當關卡** → 行為層的回歸與驗收這條 run 享受不到。
- 這正是**縫 C**（信任核心架在型別檢查上）——見 `docs/onw2-inventory-audit.zh-TW.md` 第 4 節。

**正解 / 待辦**

1. 把這三項同步進 `D:\rms\one-n-workflow`：
   - `tools/fast-test/run.mjs`（新檔）
   - `policy.json` 的 `project.test` → `["node","{ow}/tools/fast-test/run.mjs"]`（timeout 調大，如 300000）
   - `driver/context.mjs` 的 `{ow}/{repo}` 替換邏輯
2. 同步**前**先在 `D:\rms` 驗基線全綠：
   `node one-n-workflow/tools/fast-test/run.mjs` → 末行須 `overall: PASS`（否則下一條 P0 紅基線 → T1）。
3. ⚠️ **只能在沒有 run 在跑的乾淨時點做**。`delete-notification` 跑到一半改 `policy.json` /
   `one-n-workflow/**`，會被框架 tree-hash pin 重驗判定竄改 → **T4 停機**。
   所以等這條 run 落地後再同步，**下一條**變更才會升級成行為級 FAIL→PASS。

**✅ 結論（已解決，2026-06-12）**

- fast 真套件三項**已同步進 `D:\rms`**：實測 `project.test.argv = ["node","{ow}/tools/fast-test/run.mjs"]`、wrapper 檔存在、`{ow}` 解析正常（`delete-notification-2` 能跑過 P0 基線即為證）。`D:\rms` 的 P4 checkpoint 現在跑 jest/vitest 行為套件，**縫 C 已關**。
- 連帶發現並修了一個框架缺口：`[spec]`/doc-only RQ 結構上無法 FAIL→PASS、會永久卡 M/L 軌 P5——已由 driver 端 `spec_only` 豁免修正（框架 commit `c3fe773`）。
- 提醒：`spec_only` 修正在乾淨框架 repo；要讓 `D:\rms` 下一條變更也受惠，需在**無 run 在跑時**把該 commit 的 4 個檔同步進 `D:\rms\one-n-workflow`。

---
