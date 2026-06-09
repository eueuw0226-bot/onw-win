# B0+B1 對藍圖的偏差清單（grill 記錄，B2 開工輸入）

- 日期：2026-06-07（B1 完工後、B2 開工前的 grill 結論）
- 方法：藍圖逐節對照實作，磁碟實證（非憑記憶）。
- 總判：骨架與信任主鏈忠於藍圖；**5 個真偏差（2 個信任面）＋3 個未排程承諾**。
  無一影響已落地 CR-001 的證據效力（audit 9/9 與此正交）。

## 🔴 真偏差

| # | 藍圖條款 | 實作現狀 | 嚴重度 | 處置 |
| --- | --- | --- | --- | --- |
| 1 | §5 T2「保護路徑出現在 diff｜**即停**」 | 每窗 diff guard 只查 protected_globs（→T4）；risk_protected_paths 只在 P4 收尾風險重判時評估（升 L 才 T2）——通知時點從第一窗延到 P4 末，落地前仍會被擋（有界） | 中高 | **B2**：diffGuard 加 risk-protected 命中 → 立即 T2 |
| 2 | §6.4 pin「**每次 gate 執行前**重驗」 | 只在站邊界重驗；P4 站內 checkpoint 之間有空窗。codex 下無實害（OS 沙箱擋主樹寫入）；**claude adapter（無 OS 沙箱）下存在「站內改主樹 gate → 汙染後續 checkpoint verdict → 下一站邊界才 T4」的窗口**（tamper-evident 仍成立，但被汙染 gate 會先執行） | 中（codex）/ 高（claude P4） | **B2 前或 B2 首項**：recordRun 每次 spawn 前重驗 pin（毫秒級）。用 claude 跑 P4 的前提 |
| 3 | §3 P4 FAIL→PASS「**M/L 軌必備**」 | P5 缺對只記 weak-invariant 註記不擋站（p5-prove.mjs:77）；B1 rq-ledger gate 也不查 fail_to_pass 非空——零 [test] 任務的計畫可 M 軌全綠落地 | 中 | **B2 前或 B2 首項**：p5 對 M/L 缺對 stationFail；rq-ledger gate 同步補；B2 帶軌道感知（S 軌降註記） |
| 4 | §15「恢復成本：讀 **≤100 行** run-state」 | CR-001 實測 **272 行**，元兇 windows[] ×23；協議 2 後與帳本 window 事件**冗餘** | 低中 | **B2**：run-state 砍 windows[]，metrics 改從帳本 window 事件彙整 |
| 5 | §4 定軌「P2 初判 → **P3 package 規模復判** → P4 終判」 | decideTrack 只在 p2/p4（grep 實證）——三點做成兩點；forced M 下零行為差，B2 分軌後會漏掉最便宜的升軌時點 | 低（現）中（B2 後） | **B2** 分軌工作項：p3 收尾以 tasks/delta 規模復判 |

## 🟡 詮釋與未排程承諾

| # | 條款 | 現狀 | 處置 |
| --- | --- | --- | --- |
| 6 | §10「brief ×5 + **探勘卡 ×3** = 8 份 runtime 檔」 | runtime/roles/ 不存在（磁碟實證） | **B2** 探勘啟用時建檔——記帳，不得蒸發 |
| 7 | §3 P3「L 軌 **≤200 行核准簡報**（RQ/影響面/風險理由/package 摘要）」 | L 軌 T2 用通用 pause-report，無專用渲染器（forced M 打不到） | **B2** 啟用 L 軌時必補——否則唯一人工 gate 缺藍圖承諾的決策輸入 |
| 8 | §7「**超出 manifest 的讀取**記政策事件」 | 未實作、未排程；codex/claude 都不回報檔案讀取 | **掛 B3**（需 adapter 遙測）——明文記下防無聲消失 |
| 9 | §3 P6「spec-freeze 與 **spec-index** 更新」 | freeze=重拍 specs/ 指紋 ✓；spec-index.md 靠 builder 任務維護，driver 不保證 | **B3** 真實 repo 試煉驗證此詮釋是否站得住 |
| 10 | §14 B1 驗收「同一 CR **重放**」 | 採離線稽核詮釋（onw audit 對 B0 證據），非重新 E2E（已落地不可 verbatim 重跑） | 詮釋成立，記錄在案 |
| 11 | §7「下游收 digest 不收全文」 | digest 寫而不讀，下游收全文工件 | 藍圖 §7 與 §14 的內部張力，按 §14 歸 **B2**（已在 usage doc 標示） |

明示遞延（§14 B2 列，文件有標、無爭議）：50K 窗預算強制、P5 注入 ≤400 行
（B0 實測 P3 單窗 468K，超標 9 倍）、S/L 分軌、profile 對映、探勘啟用。

## 附：超出藍圖的正向偏差（不用修，記錄存在即可）

HMAC 鑰匙倉外（藍圖只要求 hash 鏈）、協議版本化＋明示跳過、prove-what-you-land、
`onw audit` 與 P6 自稽同碼、window 事件、blocked T3 專屬路徑、對抗組超出點名三種、
worktree 每 task 一 commit（藍圖只要求每站一次）。

## B2 開工時的消化順序建議

1. 先堵 #2（pin per-run）與 #3（FAIL→PASS 硬把關）——信任面、各約十行。
2. #1/#5/#4/#6/#7 併入 B2 分軌與配給的本體工作。
3. #8/#9 寫進 B3 範圍備忘。

## B2 結案狀態（2026-06-08）

逐項對照上表，B2 實際落點：

| # | 偏差 | B2 處置 | 落點 |
| --- | --- | --- | --- |
| 1 | T2 保護路徑未即停 | ✅ 修 | diffGuard 後 `protectedPathPause`：worktree 一出現 risk-protected 路徑即 T2（kind=protected-path），checkpoint 之前；核准記憶＋立即升 L（B2-3） |
| 2 | pin 未每 gate 前重驗 | ✅ 修 | `frameworkDrift`/`assertPinFresh` 進 recorder 與每個窗 spawn 前；drift→`ONW_PIN_DRIFT`→machine 路由 T4。**claude 跑 P4 的前提已滿足**（B2-1） |
| 3 | FAIL→PASS M/L 無硬把關 | ✅ 修 | p5 對 M/L 缺對 `stationFail`；rq-ledger gate `fail-to-pass-pairs-present`（軌道＋protocol 感知，S 降註記）（B2-1） |
| 4 | run-state 272 行/windows[] 冗餘 | ✅ 修 | windows[] 退役，metrics/status/render 改從帳本 window 事件彙整；run-state schema 2、≤100 行回歸（B2-4） |
| 5 | P3 規模復判缺席 | ✅ 修 | `decideTrack` 三點：P2 初判→P3 package（tasks/delta 權重）→P4 終判；升 L 即觸發站尾 gate（B2-3） |
| 6 | 探勘卡 ×3 未建檔 | ✅ 修 | `runtime/roles/` ×3 建檔＋P2 條件式唯讀探勘窗＋explorer-reports 信任工件（B2-5） |
| 7 | L 軌 ≤200 行核准簡報未實作 | ✅ 修 | `renderApprovalBrief`；P3 l-gate／P4 升 L／保護路徑 T2 暫停前渲染，decide 顯示（B2-6） |
| 8 | manifest 超讀遙測 | ⏳ B3 | 需 adapter 檔案讀取遙測，未排程於 B2，明文留 B3 |
| 9 | spec-index 歸屬 | ⏳ B3 | 真實 repo 試煉時驗證 builder 維護詮釋 |
| 10 | 重放＝離線稽核 | ✅ 詮釋成立 | onw audit 對 B0 證據 9/9（protocol-1 era 明示跳過 3 項新檢查） |
| 11 | digest 寫而不讀 | ✅ 修 | P5 盲驗注入改為 dossier（story 引句＋plan/implemented 摘要行），即「收 digest 不收全文」的落實；P4 session 退役後 recitation 即交接（B2-4） |

新增信任面（超出偏差表，B2 帶出）：pause_kind 結構化欄位（B2-2，L gate 與 step-boundary 不再靠 prose 區分）。

B2 仍遺留 B3：#8 manifest 超讀遙測、#9 spec-index 歸屬。
B2 live pilot（codex，2026-06-08，add-task-count）再帶出兩條 B3 校準項（非 B2 迴歸，詳見 usage doc「B2 live pilot」）：
- **模型過度拆解**：codex 把 ~15 行端點膨脹成 12-task／score-7（含一條複製 driver 職責的「跑 npm test」驗證 chore）→ plan brief 應禁驗證型任務、風險權重/門檻待真 diff 校準。
- **P4 無 no-op chore 路徑**：「零檔變更＝紅」對合法空任務無分支，配上模型愛加驗證 chore 成隱性陷阱 → brief 禁此類任務（或 P4 接受 no-op chore）。
pilot 實證（全機制真跳，僅 P5/P6 未達）：merged 併窗、P2 無窗鎖軌、三點 M→L 升軌、L-gate 41 行簡報＋人工 TTY 核准＋resume 短路、FAIL→PASS 對、紅燈自復、blocked→T3；17 窗、20.4M token、audit 7/7。
