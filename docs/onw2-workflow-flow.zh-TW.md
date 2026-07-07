# ONW2 七站完整流程速查

> 產製日期：2026-06-15　·　基準：乾淨版框架現行程式（`driver/stations/p0..p6`、`policy.json`、`driver/gates/`）
> 這是一頁式的**流程速查**：每一站標明「純 driver 還是開 LLM 窗」「sandbox 權限」與「做什麼／什麼條件會擋下來」。
> 想看更細的信任邊界（driver 驗得了什麼、驗不了什麼），搭配 [`onw2-stations-walkthrough.zh-TW.md`](./onw2-stations-walkthrough.zh-TW.md)（注意該文有部分已過時快照）。

---

## 總覽

```
P0 接地 → P1 立規 → P2 測繪 → P3 立案 → P4 施工 → P5 求證 → P6 收檔 → landed
  純driver   讀唯一窗   讀唯一窗   主樹寫窗   worktree窗  盲驗窗    純driver
```

編排權在 **程式（driver）** 手上，LLM 只在 P1/P2/P3/P4/P5 被開成短命窗、用完即棄；**P0、P6 完全沒有 LLM**。
口訣：**「代理提議，driver 處置」**——LLM 窗連工件都不能自己寫進磁碟，它把 JSON 當最後一則訊息回傳，由 driver 落盤、復驗、判 gate。

---

## P0「接地」— 純 driver 站（沒有 LLM）

1. 檢查工作樹乾淨 + readiness probes（story 檔存在、`specs/onw-baseline/spec-index.md`、`openspec/` workspace）
2. **釘 integrity pins**：框架 tree-hash（`one-n-workflow/**`）+ specs baseline——之後每一站每個 gate 執行前都會比對，框架被動過就停
3. **跑基線測試（`policy.json` 的 `project.test`）→ 必須 100% 綠**（紅 → T1，連起跑都進不去）
   - 乾淨版預設 `project.test` ＝ 行為套件 `node {ow}/tools/fast-test/run.mjs`（backend prisma generate → backend tsc → frontend tsc → backend jest → frontend vitest，全綠才算數）
   - ⚠️ 這條基線必須先在目標專案 100% 綠才能起跑；若改成 tsc-only 只驗編譯，會在 P5 給不出 FAIL→PASS（見文末「踩過的雷」）
4. 建 code-graph（scip-typescript 索引）——給 P2 追溯用的編譯級真圖
5. window-plan 預判：story ≤ `s_max_story_lines`（預設 30）行 → `merged`（S 經濟，P1+P2 併一窗）；否則 `split`

## P1「立規」— LLM 窗（read-only sandbox，零寫入面）

1. 把 user story 轉成 **system-spec JSON**（拆成一條條 RQ 結構化需求）
2. **每條 RQ 必須逐字引用 story 原文**（G14 反幻覺；driver 真的檢查引句是 story 的子字串，對不上就退回）
3. 把 open questions 分類成 blocking / assumable（assumable 要寫明假設）
4. 產物由 **driver 寫到磁碟**，框架窗本身完全不能寫檔
   - merged 拓樸時：這一窗同時帶 frame + map 兩份 brief，回傳 `{system_spec, impact_map}`，P2 不再開窗

## P2「測繪」— LLM 窗（read-only）

1. 把每條 RQ **追溯到既有程式碼**的影響檔（driver 核驗每個被點到的路徑真的存在——反幻覺）
2. 帶 scoped 的「基線可信度」評估
3. 跑 **唯讀探勘子代理（≤3 個）** 深化信任評估（命中影響路徑才 spawn；merged/S 拓樸不開探勘）
4. **風險評分在這站鎖定軌道（S/M/L）**——只升不降，後面不會再降回去

## P3「立案」— LLM 窗（唯一能寫主樹，但只能寫 `openspec/**`）

1. 直接呼叫 OpenSpec CLI 產 **change package**：proposal + `tasks.md` + spec deltas（+ design.md，S 軌精簡跳過）
2. `tasks.md` 用機器可解析文法、**測試優先排序**（`[test]` 任務排在 `[impl]` 前）→ 給 P4 FAIL→PASS 的鉤子
   - 任務標籤：`[test]` / `[impl]` / `[spec]` / `[chore]`
   - driver 在此計算每條 RQ 的 `spec_only`：若某 RQ 的任務**全是 `[spec]`/`[chore]`**（沒有 `[test]`/`[impl]`），標為 `spec_only`（例：「更新 api-contract.md」），P5 對它豁免 FAIL→PASS
3. 回傳 RQ 對任務的可追溯列（給 rq-ledger）
4. driver 寫完比對實際 git status——**碰到 `openspec/**` 以外的保護路徑 → T4 篡改停**
5. **L 軌會在 P3 結尾強制暫停一次** ＝ 常設 L-gate 人工核准（T2）；若計畫延後了某些 RQ，還會多一次延後簽核（T3）

## P4「施工」— LLM 窗（在 git worktree 內，分支 `change/<id>`）

1. builder 在 worktree 內 **逐任務** 實作（先寫 `[test]` 失敗測試 → 再寫 `[impl]` 讓它轉綠）
2. **每完成一個任務，由 driver 親跑 `project.test` 取證**（不信 builder 自報）：
   - 綠 → 寫 verdict + 打勾
   - 紅 → 把失敗尾巴餵回 **同一個 session**，計入 T1 額度（**連續 3 次 / 總計 10 次** 用盡 → 暫停）
3. `[test]` 任務 **預期先紅** ＝ FAIL→PASS 的 FAIL 半邊；之後第一次綠 = PASS 半邊，配成一對證據
4. 每個窗結束做 diff guard：碰保護路徑 → T4；超出 `worktree_allow_globs` → 回滾 + 紅回饋
5. provision：把主樹 `node_modules` 以 junction 共享進 worktree（tsc/jest 免 install）；tracked build output 設 `--skip-worktree` 不污染 diff

## P5「求證」— 先 driver 確定性檢查，再開盲驗窗

1. 驗 ledger 雜湊鏈完整（被動過 → 篡改停）
2. driver 在 worktree 跑 **整套測試**（紅 → bounce 回 P4，最多 2 次）
3. 開 **盲驗窗**：prover 的輸入刻意不含 builder 任何敘事（scorer／scored 分離），**逐 RQ 驗 FAIL→PASS** 並給信心分（門檻 **0.8**，低於 → T5 殘餘風險簽核）
4. **L 軌要求每條「非延後且非 `spec_only`」RQ 都有 FAIL→PASS 證據**
   - `spec_only` RQ（純文件／設定）與已延後 RQ **豁免** 這道檢查——但仍要過 implemented-stage-complete、verified-stage、grill

## P6「收檔」— 純 driver 站（沒有 LLM）

1. 落地前自審：跑完整 gate battery（= `onw audit` 離線跑的同一批）、worktree 必須全 commit、**prove-what-you-land**（要合的 diff 與 P5 驗過的 byte-identical）
2. 合併 worktree → 主樹
3. 在 **主樹** 跑整套測試（最後一段 PASS→PASS 淨網）
4. `openspec archive --yes` 歸檔變更
5. 重新釘 specs baseline、產 `metrics.json` + `land-report.md`
6. land 事件封住整條帳本鏈，junction-safe 移除 worktree → **landed**

---

## 軌道（P2 鎖定，風險分決定，只升不降）

| 軌 | 風險分 | 人工核准 | 探勘 | 特性 |
|---|---|---|---|---|
| **S** | < 3 | 無 | 無 | P1+P2 併窗、design 跳過、全自動 |
| **M** | 3–6 | 無 | 有 | 完整七站、全自動 |
| **L** | ≥ 7 | **P3 強制 L-gate** | 有 | 最重儀式，每 RQ 須 FAIL→PASS（`spec_only`/延後者除外）|

> 風險權重與門檻在 `policy.json` 的 `risk.weights` / `risk.thresholds`（M=3、L=7）。

## 觸發碼（暫停原因）

| 碼 | 意義 | 解法 |
|---|---|---|
| **T1** | checkpoint 紅 / 額度用盡（基線紅、FAIL→PASS 缺證據） | retry / abort |
| **T2** | L-gate 常設計畫核准 | 人工 `onw decide` → approve |
| **T3** | 需人類輸入（readiness gap、延後簽核、builder 卡關提問） | answer / approve-deferrals |
| **T4** | 篡改（碰保護路徑、框架 pin 被動） | 通常 abort |
| **T5** | 求證信心 < 0.8（殘餘風險） | 人工接受 / 退回 |

## 人工 gate 的分工

- `onw decide` **只能真人在 TTY 跑**（approve / retry / answer / approve-deferrals）
- `onw resume`、`onw status` 助手可代跑
- 所以每次暫停的節奏是：**你 decide → 助手 resume → Monitor 監看到下一個站別轉換**

---

## 踩過的雷（US-035 pilot，2026-06-12）

1. **tsc-only 基線與 L 軌 FAIL→PASS 不相容**：P0 基線若改成只編譯（tsc-only），P4 的 `[test]` checkpoint 永遠不會「先紅」，P5 就給不出 FAIL→PASS 證據 → 整條 run 卡死。對會被定成 M/L 軌的變更，`project.test` 必須是 **會真的跑測試的行為套件**；且行為基線要求目標專案測試先 100% 綠。
2. **doc/spec-only RQ 曾永久卡 P5（已修）**：純文件需求（如「更新 api-contract.md」）結構上無法 FAIL→PASS。現行版 driver 在 P3 自動把這類 RQ 標 `spec_only`，P5／rq-ledger 對它豁免（`p3-plan.mjs` ~L214、`p5-prove.mjs` ~L107、`rq-ledger.mjs` ~L90）。pilot 當時是手動落地繞過，現況可純 ONW 跑完。
3. **`*.tsbuildinfo` 污染乾淨樹**：行為基線的 `tsc --noEmit` 在 `incremental:true` 專案會吐 `dist/tsconfig.tsbuildinfo`，是未追蹤 stray，會害 P3 的「`openspec/**` 以外不可變動」檢查失敗——記得 gitignore 它。
