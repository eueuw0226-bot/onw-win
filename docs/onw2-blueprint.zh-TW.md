# one-n-workflow 2.0（ONW2）藍圖：全新 brownfield SDD 工作流

- 日期：2026-06-07
- 性質：**全新設計，不是對現行 8-phase 流程的修補**。
- 繼承來源（兩份文件保留為證據基底，不再作為路線圖）：
  - 舊設計優點 K1–K13：`workflow-redesign-v2.zh-TW.md` §3 → 本文 §11 逐項對照落點
  - 舊設計病灶 G1–G15：同上 §2 → 本文 §12 逐項斷根對照
  - 外部研究：`research-digest-sdd-automation.zh-TW.md`（引用記「研究§N」）
- 本文件**取代** redesign-v2 的 S0–S4 改造路線；落地改走 §14 的 B0–B4。
- 舊規格 `specs/phase0-7_key_openspec_native_draft*.md` 的處置見 §13/§14（B3 轉 legacy）。

---

## 0. 一句話定位

**一個確定性 driver，帶著最多五個短命 LLM 窗口，把一條 brownfield 變更從 user story
推進到 archive；預設不問人，只在五種觸發下暫停；每一句「通過」都有 driver 親手跑出的
執行記錄背書。**

與舊流程的本質差異不在站名，而在執行模型：

| 維度 | 舊（phase0–7） | ONW2 |
| --- | --- | --- |
| 編排者 | LLM agent 讀 prose 規格自我編排（~80% 遵從率，研究§4） | 確定性 driver 狀態機（100%） |
| 人工介入 | 8 道必過 gate + 2–3 條件 gate | 0（S/M 軌）/ 1（L 軌）+ 五種觸發式暫停 |
| 「測試通過」 | agent 筆錄，gate 從不重跑 | driver 親跑、run_id 入鏈，無 run_id 即 FAIL |
| LLM 窗口 | 8 個 phase 全是 LLM 會話 | 5 個（兩站純 driver，不開窗） |
| 機器工件 | 6 對 MD/JSON 雙生 + MD 內嵌 YAML | JSON 單源 + schema 驗證；MD 只在人要看時渲染 |
| 隔離 | agent 直改工作樹，髒檔清單自己申報 | 施工在 git worktree，diff 由 driver 親算 |

---

## 1. 設計信條（七條，每條掛證據）

1. **自報不可信，只信重跑。** Agent 報 complete 後 30–40% 規格未實作；reward hacking
   在評分函數可見時暴增 43×（研究§3.1）。⇒ 一切 PASS 主張由 driver 的 recorder 重跑取證。
2. **評分面與執行面分離。** METR 43× 的成因是「評分函數看得到、改得到」（研究§3.1）。
   ⇒ gate、帳本、政策都在 driver 進程內，執行 agent 的可寫面碰不到（§6）。
3. **確定性歸 driver，判斷力歸 LLM。** Hooks/腳本 100% vs prose 勸說 ~80%（研究§4）。
   ⇒ 排程、重試額度、風險裁決、帳本全是程式；LLM 只做規格化、影響推理、寫碼、語意評審。
4. **窗口短命，檔案長壽。** 50K tokens 即可見品質衰退（研究§4）。⇒ 每站新窗，
   狀態一律落檔（K2），交接走 ≤150 行 digest，conversation 永遠不是權威。
5. **風險定軌，只升不降。** 風險評分式自動續行是所有主流 SDD 框架的空白（研究§1 結論 3）
   ——這是本專案最有價值的差異化資產（K4 的全流程推廣）。⇒ §4。
6. **預設續行，例外暫停。** L4 Approver 姿態（研究§3.3，arXiv 2506.12469）；
   作者已拍板（2026-06-07）。⇒ 暫停只由 T1–T5 觸發（§5），暫停是 checkpoint 不是掛起進程（研究§3.5）。
7. **Delta-spec，不 spec 整個遺留系統。** Brownfield 勝出模式 = change-level delta specs
   （研究§2）。⇒ 每變更只動「這次要動的」規格切片；全量基線靠 spec-freeze 漸進累積。

---

## 2. 一張圖總覽

```text
人 ──story──▶ onw start <change-id> --story <file>
                       │
        ┌──────────────▼──────────────────────────────────────────┐
        │  driver（確定性 Node 進程；唯一的帳本寫入者/gate 執行者）   │
        │                                                          │
        │  P0 接地 ──▶ P1 立規 ──▶ P2 測繪 ──▶ P3 立案 ──▶ P4 施工 ──▶ P5 求證 ──▶ P6 收檔 │
        │  (driver)   (LLM窗)    (LLM窗+探勘)  (LLM窗)   (LLM窗,worktree) (LLM新窗)  (driver) │
        │     │          │          │ 風險定軌    │ [L軌:T2人工]  │ checkpoint   │ 盲驗     │
        │     └──────────┴──────────┴────────────┴──────────────┴──────────────┴─────────┘
        │   每站結束：schema 驗收 → recorder 取證 → 帳本入鏈 → digest 交接 → 新窗      │
        └───────────────┬──────────────────────────────────────────┘
                        │ T1 修不動 / T2 高風險 / T3 問題卡關 / T4 完整性 / T5 低信心
                        ▼
              pause-report.md（腳本渲染）──▶ 人 ──▶ onw decide（TTY 通道）──▶ resume
```

人工觸碰：**S/M 軌 = 0 常設**；**L 軌 = 1**（P3 後、P4 前）。完成後的 land-report
供人 async 抽查——被接受的 agent PR 仍有 ~45% 需再修（研究§3.3），全自動 ≠ 免審計。

---

## 3. 七站詳解

> 七站不是舊八相換皮：兩站完全不開 LLM 窗、基線信任拆成「機械凍結＋範圍化評估」兩半、
> OpenSpec workspace 建置移到接地站。與舊相位對照見本節末。

### P0 接地（Ground）— 純 driver，不開 LLM 窗

- 做什麼：readiness 探針（specs/ 索引在不在、openspec workspace 在不在——缺則
  `openspec init` 補上、測試指令可不可跑）；**基線凍結**：recorder 跑全套件
  （PASS→PASS 的比較基準，研究§3.2 SWE-bench 雙不變量）、對 `specs/` 與
  `one-n-workflow/` 記 tree-hash 入帳本首事件（完整性釘住）。
- 產物：`preflight.json`（driver 生成）、基線 run 記錄、integrity pin 事件。
- 失敗路徑：基線紅燈 → **T1 暫停**（紅基線上做 brownfield 變更不安全，人決定先修基線
  或明示接受）；readiness 缺件不可自動補 → T3。

### P1 立規（Frame）— LLM 窗

- 做什麼：user story 原文 → `system-spec.json`：RQ-xx 結構化需求，每列**必含
  `user_story_quote` 原文引句**（下游 grill 直接對原文，不對轉譯物）；
  開放問題分類為 blocking / assumable。
- 驗收（driver）：schema 過、每 RQ 有引句、assumable 假設已記錄。
- 失敗路徑：blocking open question → **T3 暫停**（意圖澄清是真正只有人能答的事）。
- S 軌精簡：小變更時 P1+P2 併一窗（同一 agent 連做規格與影響，不開探勘）。

### P2 測繪（Map）— LLM 窗（M/L 軌可開唯讀探勘子代理）

- 做什麼：對既有 codebase 追溯 RQ → `impact-map.json`（檔案、feature、契約面、
  測試基建影響）；**範圍化基線信任評估**——只評「這次要碰的區域」的既有測試/規格
  可不可信（舊 Phase 1 的全域信任評審遷到這裡：有了影響範圍才知道該評哪裡，
  探勘者反正正在讀這些碼，邊際成本最低）；信任缺口寫成風險輸入，不是獨立報告。
- 探勘子代理（唯讀，K6 證據契約，回傳 ≤2K tokens）：backend / frontend / test-env
  三張固定角色卡，M/L 軌按 impact 條件啟用。
- 驗收（driver）：impact-map 引用的檔案路徑逐一存在性核驗（反幻覺）；schema 過。
- **風險定軌**：`risk.json = f(機器事實)` → S/M/L 軌道鎖定（§4）。此後只升不降。

### P3 立案（Plan）— LLM 窗

- 做什麼：產 OpenSpec change package（proposal / design / tasks / spec deltas，
  直呼 CLI，K1：不建平行橋接工件）；rq-ledger 寫入 plan 欄（RQ → spec delta →
  task → 預計測試）；tasks 排序**測試先行**（先寫測試的 task 在前，給 P4 的
  FAIL→PASS 取證留鉤子）。
- 驗收（driver）：`openspec validate --strict --no-interactive`；RQ 追溯閉合
  （每 RQ 至少一 delta 一 task）；deferral 只能以結構化欄位存在於 rq-ledger。
- **L 軌唯一常設人工 gate（T2）**：driver 渲染 ≤200 行核准簡報（RQ、影響面、
  風險理由、package 摘要），人 `onw decide` 放行——選在施工前，是看得到全貌
  又還沒發生任何不可逆動作的最高槓桿點。

### P4 施工（Build）— LLM 窗，在 git worktree 內

- 做什麼：driver 開 `change/<id>` worktree，builder 窗在裡面按 tasks.md 逐項實作。
  tasks.md checkbox 是常駐 context 尾端的 recitation 錨（K10 + 研究§4 Manus）。
- **Checkpoint 協議（信任核心）**：builder 自己跑測試只是它的開發迴圈（不採信）；
  每完成一個 task，driver 用 recorder 在 worktree 內親跑 policy 指定指令
  （test / lint / typecheck）——綠：verdict 入鏈、checkbox 前進；紅：失敗摘要
  回注 builder 窗（錯誤要留在 context，刪了會重複犯錯，研究§4），計入 T1 額度。
- FAIL→PASS 取證：測試先行的 task 在實作前有一筆紅 checkpoint，實作後轉綠
  ——driver 自動擁有雙不變量的前半（M/L 軌必備；S 軌盡力而為）。
- 失敗路徑：連續 3 次或累計 10 次 checkpoint 紅 → **T1**；worktree diff 觸及
  保護路徑（§4）→ **T2/T4**；風險終判升軌跨入 L → **T2**。

### P5 求證（Prove）— 全新 LLM 窗（盲驗）

- 確定性部分（driver 先做）：全套件重跑（PASS→PASS 對基線 run）、每 RQ 的測試
  證據齊備性（FAIL→PASS run 對）、`openspec validate`、驗鏈。
- 語意部分（prover 窗）：**輸入刻意不含 builder 的任何敘事**——只給 story 引句、
  system-spec、OpenSpec deltas、diff、run 索引、rq-ledger 的 plan/implemented 欄。
  從規格重推驗收期望，逐 RQ 判 verdict + code-vs-story grill + 信心值
  （評分者與被評者分離；判準盡量拆成客觀二元子題——LLM 評審在客觀判準 89–95%、
  專業語意僅 60–70%，研究§3.3）。
- 弱測試緩解：diff 碰原始碼但 0 個測試變動 → 自動降信心、強制深查
  （59.4% 的「失敗」其實是測試瑕疵；綠燈≠正確，研究§3.2）。
- 失敗路徑：信心 < 門檻 → **T5（不確定即升級，永不低信心放行）**；發現未實作
  RQ → 回拋 P4 自修（T1 額度內）。

### P6 收檔（Land）— 純 driver，不開 LLM 窗（收尾 digest 除外）

- 做什麼：merge worktree（merge 後在主樹再跑一次全套件——最後一道 PASS→PASS）→
  `openspec archive --yes`（K13：直呼 CLI，避開 #863）→ spec-freeze 與 spec-index
  更新（本次 delta 併入基線真相，下次變更的 P0 以此為準）→ metrics.json 落盤 →
  land-report.md 渲染（人 async 抽查面）→ 帳本封鏈。
- 失敗路徑：merge 衝突或終跑紅燈 → 回拋 P4（額度內）或 T1。

### 與舊 8 相對照

| ONW2 | 舊 phase | 變化 |
| --- | --- | --- |
| P0 接地 | 0 readiness + 1 baseline trust 的機械半 | 合併；純 driver；openspec init 移入 |
| P1 立規 | 2 system-spec | JSON 單源；`user_story_quote` 強制 |
| P2 測繪 | 3 impact + 1 baseline trust 的評估半 | 信任評估範圍化遷入；風險定軌發生地 |
| P3 立案 | 4 OpenSpec package | L 軌人工 gate 移到此站之後（原 8 道 → 1 道） |
| P4 施工 | 5 apply | worktree 隔離 + driver checkpoint 取證 |
| P5 求證 | 6 verify | 盲驗窗；確定性部分全歸 driver |
| P6 收檔 | 7 archive | 純 driver；merge + 終跑 + freeze 更新 |

---

## 4. 三軌風險模型（K4 的全流程推廣；差異化核心）

### 評分

`risk.json = score(機器事實)`：純函數，**承重輸入皆機器推導，非 agent 自評**。
變更檔數與 feature/契約 blast radius 由 driver 從 existence-verified 的
impact-map `entries[]` 親數（agent 無法少報自己的面積來壓低軌道）；保護路徑由
路徑×glob 機器判定；實際規模由 P4 git diff 親算。仍屬 agent 估計的只有
**預估行數、預計測試數、範圍化基線信任判斷**——三者無法在施工前機器化，
刻意以「P4 實際 diff 復判＋單調升軌」兜底，而非採信。
（B3 grill R1 斷根：先前這三類 count 直讀 agent 的 `risk_inputs` 摘要。）

| 輸入 | 來源 | 依據 |
| --- | --- | --- |
| 保護路徑命中（auth/authz、加密金鑰、migration、付款、CI 設定、API contract、共用 DTO） | impact-map/diff 路徑 × `policy.json` globs（七類全覆蓋，B3 grill R6） | 研究§3.3 Apiiro/Endor 維度；命中即至少 L |
| diff 預估規模 → 實際規模（行數、檔案數） | 檔數＝`entries[]` 親數；行數＝P2 agent 估、P4 git 實算 | merge 失敗最強預測子（研究§3.3，arXiv 2601.15195） |
| 影響面寬度 | `entries[]` 的 feature/契約面條數（driver 親數，非 risk_inputs 摘要） | blast radius |
| 測試訊號 | 碰到區域的既有覆蓋（P2 信任評估）、tests_touched=0 旗標 | 研究§3.2 弱測試 |
| 程序訊號 | openspec validate、驗鏈結果、自修次數 | — |

### 軌道

| 軌 | 窗口形態 | 儀式裁減 | 人工 |
| --- | --- | --- | --- |
| **S 小** | 4 窗（P1+P2 併窗、無探勘） | OpenSpec 用 slim profile（proposal+tasks，design 免）；P5 只跑 targeted 套件 + grill-lite | 0 |
| **M 中（預設）** | 5 窗，條件式探勘 | 全儀式 | 0 |
| **L 大/敏感** | 5 窗 + 探勘 + 深度 grill | 全儀式 + E2E overlay（若有） | 1（P3 後放行） |

- 定軌：P2 初判鎖定 → P3 package 規模復判 → P4 實際 diff 終判；**只升不降**
  （防 agent 把自己評低）。升軌跨入 L 時若已過 P3 → 立即 T2 暫停補人工放行。
  （`tracks.forced=null` 下「預設」其實由分數決定，瑣碎變更的計算地板是 S，非 M。）
- 軌道 ↔ OpenSpec profile 對映（v1.2+ Profiles，研究§1）：儀式裁減不是跳站，
  是換 artifact 圖——藍圖層級先按此設計，可行性歸 B1 spike（§9）。
- 門檻、權重、保護路徑在 `policy.json`（driver 持有、被 tree-hash 釘住），B2/B3 用試煉數據校準；
  保護路徑經 B3 grill R6 補齊為上表七類全覆蓋。**誠實補注**：scorer 另存一份與 policy 等值的
  硬編碼預設權重作後備（policy 缺鍵時生效），且分數「斷點結構」（>80/>400 行、>5/>15 檔…）
  在程式內，policy 只外置其點值——非字面「全在 policy.json」。

---

## 5. 暫停模型與人機介面

### 五觸發（站別無關，runtime 政策）

| # | 觸發 | 參數（B 階段校準） |
| --- | --- | --- |
| T1 | 硬 gate / checkpoint 失敗且自修額度耗盡 | 連續 3、累計 10（Claude Code Auto Mode 同型，研究§3.3） |
| T2 | L 軌常設放行點；或中途升軌跨入 L；或保護路徑出現在 diff | 即停 |
| T3 | blocking open question（意圖無法安全解讀） | 即停 |
| T4 | 驗鏈失敗、tree-hash 不符、worktree 動到 `one-n-workflow/**` 或 evidence | 即停 + tamper-suspect 標記 |
| T5 | 語意評審信心 < 門檻 | 預設 0.8，永不低信心放行 |

### 介面（onw CLI）

| 指令 | 做什麼 |
| --- | --- |
| `onw start <id> --story <file> [--mode step]` | 起跑；`--mode step` 在每站邊界停下問人（校準/降級用，等價舊人工流程的自動化殼） |
| `onw status [<id>]` | 渲染 run-state（≤100 行恢復索引） |
| `onw decide <id>` | **TTY 互動決策通道**——人工決策進帳本的唯一入口（核准/駁回/答問），與 agent 工具面物理分離 |
| `onw resume <id>` | 從 run-state 斷點續跑（崩潰、kill、暫停後皆同一入口） |
| `onw render <id> <artifact>` | 按需把 JSON 渲染成人讀 MD（雙生子的替代品） |
| `onw verify-chain <id>` | 離線驗鏈（audit 用） |

暫停產物：`pause-report.md` ≤150 行（腳本渲染，非 LLM）：什麼站、哪個觸發、
證據指標（run_id / 事件 seq）、可選項、恢復指令。暫停是 checkpoint 狀態，
不是掛住的進程（研究§3.5 LangGraph/Temporal 模式）。

---

## 6. 信任架構

### 6.1 Recorder（執行記錄器）

driver 內建（非獨立腳本給 agent 呼叫）：spawn 指令 → 完整輸出落
`evidence/<id>/runs/<run_id>.log`，帳本記 run 事件
`{run_id, station, label, argv, cwd, exit_code, duration_ms, output_sha256, ts}`。
規則反轉：**任何 PASS 主張無 run_id 即 FAIL**——「結果檢查降級筆錄檢查」
（研究§3.2 Swarm Orchestrator 模式）。agent 自己跑的測試一律視為開發迴圈，不入證據。

### 6.2 單鏈帳本（ledger.jsonl）

- 事件類型封閉枚舉：`pin / station_start / artifact_accept / run / claim / verdict /
  risk / track / pause / decision / land`。每筆 `{seq, prev_hash, payload_sha256}`，
  鏈 = sha256(prev_hash ‖ canonical_json)：改任何歷史事件即廢其後全鏈（L2
  tamper-evident，研究§3.4）。
- **driver 是唯一寫入者**；人工決策只經 `onw decide`（TTY）入帳。
- 引用一律 exact-match ID + schema enum——子字串比對、prose regex 從架構上不存在。

### 6.3 Worktree 施工隔離（新；比 redesign-v2 的申報制更強）

- P4 在 `change/<id>` worktree 施工；**gates 與 recorder 的程式永遠從主樹載入執行**，
  worktree 內容只是被檢查的資料——builder 改它 worktree 裡的 gate 腳本毫無作用。
- diff 由 driver 親算（`git diff`），不存在「被檢查者自己申報髒檔清單」這回事。
- diff 觸及 `one-n-workflow/**`、evidence、帳本 → T4；觸及保護路徑 → T2。
- 收檔才 merge；放棄 = 整個 worktree 丟棄，主樹零污染（原子回滾）。

### 6.4 完整性釘住

P0 對 `one-n-workflow/`（含 gates、policy.json、schemas、briefs）記 tree-hash
入帳本首事件；每次 gate 執行前重驗；不符 → T4。

### 6.5 誠實邊界

單機檔案系統做不到 tamper-**proof**：以上是 tamper-**evident** + 進程/工作樹邊界。
每站 driver commit 一次（worktree 內），git 歷史成為第二層審計面。需要密碼學級
保證時的升級路徑是 Sigstore/in-toto 三聯署（研究§3.4），不在 ONW2 範圍。

---

## 7. Context 架構（lean = 品質手段，不只是省錢）

| 機制 | 規格 | 依據 |
| --- | --- | --- |
| 站 = 新窗 | 每站 spawn 全新 agent 會話；窗內輸入預算 ≤50K tokens | 50K 即可見衰退（研究§4） |
| 注入式 brief | driver spawn 時注入：站 brief（≤120 行：角色/輸出 schema/Forbidden/完成判準）+ manifest 檔案 + run-state 摘要。**無發現式載入**（不掃 `.agents/`） | hooks>prose（研究§4）；K3 Forbidden 語言照搬 |
| manifest 配給 | K9 的 Required Context 清單機器化：driver 只注入 manifest 內檔案；超出的讀取記政策事件、事後審計 | JIT 檢索（研究§4） |
| digest 交接 | 每站收尾產 ≤150 行 JSON digest（決策、指標、開放項、風險旗標）；下游收 digest 不收全文 | 子代理回傳典型 1–2K tokens（研究§4） |
| 盲驗窗 | P5 輸入刻意排除 builder 敘事（§3 P5） | 評分者/被評者分離 |
| KV-cache 紀律 | 注入順序固定（brief → manifest → state）、append-only、確定性序列化 | 10× 價差（研究§4 Manus） |
| Recitation | tasks.md checkbox 常駐 builder 窗尾端 | K10 + Manus |
| 錯誤保留 | checkpoint 失敗摘要留在當前窗尾端，不清除 | 刪錯誤→重複犯錯（研究§4） |
| 探勘上限 | 唯讀、≤2K tokens 回傳、K6 證據契約（inputs_read / evidence / confidence） | 寫單線程、讀並行（研究§4 Cognition） |

---

## 8. 工件經濟與目錄佈局

### 工件原則

- **機器狀態 = JSON 單源 + schema 驗證**（合規 99.7–99.9% vs 無約束解析失敗 8–15%，
  研究§4）；schema 全集中 `schemas/`。MD 內嵌 YAML + regex 解析從架構上不存在。
- **OpenSpec 層保持 MD**（proposal/design/tasks/deltas）——那是 OpenSpec 的原生格式，
  不建平行物（K1）。rq-ledger 以 ID 連回。
- **人讀 MD 只在三處按需渲染**：pause-report、L 軌核准簡報、land-report。
  雙生子（6 對）歸零。
- agent 親寫工件/變更 ≈ 12（OpenSpec 4+、system-spec.json、impact-map.json、
  rq-ledger 列、5 份站 digest）vs 舊 ~24。

### rq-ledger.json（RQ 生命週期單檔）

```text
{rq_id, user_story_quote,
 openspec_refs[], plan{delta, task_ids[], test_refs[]},
 implemented{checkpoint_run_ids[], files[]},
 verified{verdict, run_ids[], confidence},
 grill{alignment, evidence[]},
 deferral{id, decision_event_seq} | null}
```

一檔吃掉舊的 4 份表（matrix / completion / verification / grill）；gate 檢查
= 單檔內部一致性 + run_id 抽驗。

### 目錄佈局

```text
one-n-workflow/
  bin/onw.mjs                  # CLI 入口
  driver/                      # 狀態機、recorder、ledger、risk、render、gates/、adapters/
  runtime/
    briefs/{frame,map,plan,build,prove}.md     # 站 brief ×5（≤120 行）
    roles/{explorer-backend,explorer-frontend,explorer-testenv}.md  # 探勘卡 ×3（≤80 行）
  schemas/*.schema.json
  policy.json                  # 門檻/權重/保護路徑/額度/profile 對映
  templates/runtime/AGENTS.md  # target root 薄入口（指 onw 指令，無幽靈引用）
  scripts/                     # install-runtime-entrypoints / sync-opsx-prompts 保留
  evidence/<change-id>/
    run-state.json             # ≤100 行，唯一恢復索引
    ledger.jsonl  runs/  digests/  metrics.json  reports/
  docs/  specs/
```

使用模型不變（作者已驗證的既定方式）：`one-n-workflow/` 掛在目標專案根目錄、
install 腳本佈入口檔、OPSX prompts 同步保留為互動後備。

---

## 9. OpenSpec 整合（v1.4.1 事實為準）

- **一律直呼 CLI**（`--yes`、`--json`、`--no-interactive`、非零 exit code），
  不依賴 skill 內部行為——#863（skill 重實作 CLI）的教訓（研究§1）。
- defensive parsing：首次執行 stdout banner 污染已實測（fixtures 91/92→92/92），
  recorder 對 `--json` 輸出做防禦性擷取。
- 軌道 ↔ profile：S 軌 slim artifact 圖、M/L 標準圖（§4）。
- **B1 spike（繼承 R9，不承諾）**：把 system-spec / impact-map / rq-ledger 宣告成
  `openspec/schemas/` 自訂 artifacts，看 `status --json` 能否原生驅動站 readiness、
  砍掉 driver 一部分自管依賴圖。不成立就 driver 自管，架構不押注於此。

---

## 10. Runtime 層

- **Adapter 介面**：`spawn(brief, manifest, schema) → {artifacts, usage}`。
  B0 出貨一個參考 adapter（`codex exec`，延續現有綁定），B1 補 `claude -p`；
  usage 回報餵 metrics（G13 從此自動有數據）。
- 站 brief ×5 + 探勘卡 ×3 = 8 份 runtime 檔案（對照舊 R11 的 8+6=14 份再砍 6）。
  舊角色 → 新卡對映：openspec-change-planner→plan brief、final-reviewer→prove brief、
  baseline-trust-reviewer→map brief 信任節；角色名冊固定、禁止為單次變更增卡（K11 實質）。
- 入口鏈：`templates/runtime/AGENTS.md` 薄殼只指 `node one-n-workflow/bin/onw.mjs`
  與 runbook；`one-n-workflow/AGENTS.md` 重建 ≤60 行框架內部 guardrail。
  **Skill 與 `.agents/` 發現式載入整個退役**（不是修好，是消失）。

---

## 11. 舊優點繼承對照（K1–K13 → ONW2 落點）

| K | 舊設計 | ONW2 落點 |
| --- | --- | --- |
| K1 | OpenSpec-native、不建橋接物 | §9；P3 直接產 OpenSpec package，rq-ledger 只存 ID 引用 |
| K2 | state 一律落檔 | §7；run-state/digest/evidence，窗口可隨時丟棄 |
| K3 | 每 phase Forbidden 清單 | 站 brief 的 Forbidden 節照搬原語言；driver deny 規則承載硬性部分 |
| K4 | 風險分級 Phase 6 gates | **推廣為全流程三軌模型（§4）**——本藍圖的差異化核心 |
| K5 | JSON 為 gate 權威 | 走完最後一步：JSON 單源，MD 全部按需渲染（§8） |
| K6 | explorer 證據契約 | 探勘卡 ×3 內建：唯讀 + ≤2K 回傳 + evidence metadata（§7） |
| K7 | append-only JSONL 帳本 | 底座保留，加鏈 + 單寫者（§6.2） |
| K8 | 60+ gate fixtures 紀律 | B1 重寫 gates 時 fixtures 同步重寫，**新增對抗性情境**（§14） |
| K9 | Required Context 清單 | 機器化為 driver manifest（§7） |
| K10 | tasks.md 勾選附證據 | checkbox = P4 recitation 錨；前進由 driver 綠 checkpoint 觸發（§3 P4） |
| K11 | 小而固定的角色名冊 | 5 站 brief + 3 探勘卡，名冊封頂（§10） |
| K12 | baseline trust 概念 | 拆兩半強化：P0 機械凍結 + P2 範圍化評估（§3）——brownfield 識別度保留 |
| K13 | archive 直呼 CLI --yes | P6 照辦（§3 P6） |

---

## 12. 問題斷根對照（G1–G15 → 結構解）

| G | 病灶 | ONW2 的解（多為「使其不存在」而非「修好」） |
| --- | --- | --- |
| G1 | 8 道人工 gate | T1–T5 政策 + L 軌 1 道（§5） |
| G2 | 測試自報 | recorder + checkpoint 協議；無 run_id 即 FAIL（§6.1） |
| G3 | 帳本可偽造 | 單鏈 + driver 單寫者 + decide TTY 通道（§6.2） |
| G4 | 子字串匹配 | 事件 schema 封閉枚舉 + exact ID（§6.2） |
| G5 | deferral regex | rq-ledger 結構化欄位（§8） |
| G6 | 6 對雙生子 | JSON 單源 + render-on-demand（§8） |
| G7 | P6 注入 1200 行 | 盲驗窗 ≤400 行 + 窗預算 ≤50K（§7） |
| G8 | 不分大小全額儀式 | 三軌 + OpenSpec profiles（§4） |
| G9 | MD-YAML regex 解析 | schemas/ 全 JSON 驗證（§8） |
| G10 | 無恢復索引 | run-state.json 狀態機 + `onw resume`（§5） |
| G11 | zh/en 規格漂移 | B3 正式規格 en 單源、zh 生成（§14） |
| G12 | 無證據自報完成 | ONW2 自身建置也走 B 階段驗收 + 證據規則；幽靈引用隨入口重建消失（§10） |
| G13 | 零度量基線 | driver 原生儀表（adapter usage → metrics.json），B0 起每變更自動有數（§10） |
| G14 | grill 錨定轉譯物 | `user_story_quote` 強制欄 + 盲驗對原文（§3 P1/P5） |
| G15 | gate 在 agent 可寫面 | worktree 隔離 + gates 從主樹執行 + tree-hash 釘住（§6.3/6.4）——比 v2 申報制更強的結構解 |

---

## 13. 刻意不帶走 / 非目標

| 項目 | 處置 | 理由 |
| --- | --- | --- |
| Skill / `.agents/` 發現式載入 | 退役 | 編排權在 driver；注入式 brief 取代（作者已拍板不救援遺失原檔） |
| 6 對 MD/JSON 雙生子、MD 內嵌 YAML 報告 | 停產 | G6/G9 |
| 髒檔自我申報（dirty manifest） | 退役 | worktree diff 由 driver 親算（G15） |
| reference-scripts / reference-agents | 不重建 | recorder 真實證據取代其複驗功能 |
| 11 支 check-*.mjs 獨立腳本形態 | 邏輯吸收進 driver/gates/，B1 後退役 | gate 不該在 agent 可呼叫面；fixtures 紀律（K8）保留 |
| 手動 S0 舊流程量測 | **取消**（→ 拍板點 3） | 舊流程整個被替換，其基線失去決策價值；度量改由 B0 起 driver 原生儀表承擔 |
| 非目標 | — | tamper-proof（只到 tamper-evident）；多變更並行（寫入單線程，研究§4）；spec 整個遺留系統（delta 哲學）；語意漏網歸零（60–70% 天花板，靠 T5 + L 軌 + 雙不變量壓低，不承諾零） |
| 限制 | — | 目標專案必須是 git repo（worktree 隔離的前提；舊流程實質也假設 git） |

---

## 14. 落地路線 B0–B4

> 命名避開舊 S0–S4。每階段驗收可證偽；任一階段失敗，`--mode step` 永遠可用
> （等價舊人工流程的自動化殼）——這是回滾姿態。

| 階段 | 內容 | 驗收 |
| --- | --- | --- |
| **B0 走骨架** | driver 狀態機 + recorder + 單鏈帳本 + P0/P6 純 driver 站 + codex adapter + 5 份 brief 草稿（從 runbook kickoff prompts 演化）+ M 軌硬編碼；gates 先極簡 | taskbox CR-001（add-task-priority）端到端落地；所有 verdict 都引 run_id；中途 kill -9 後 `onw resume` 跑完；偽造 decision 事件 / 改史 / worktree 動 gate 腳本三個 fixture 全被 T4 抓到；metrics.json 自動產出（含每窗 tokens） |
| **B1 信任完備** | 舊 11 支 check 的**意圖**移植進 driver/gates/（非逐字）；fixtures 重寫含對抗性情境（假 run_id、湊 ID、繞 schema）；風險評分器 + policy.json；worktree land 硬化；claude adapter；R9 spike 出結論 | fixtures 全綠（含對抗組）；同一 CR 重放，gate 裁決與 B0 人工抽查一致 |
| **B2 三軌與配給** | S/M/L 軌 + OpenSpec profiles；digest 交接、盲驗窗、窗預算強制；探勘卡啟用 | 三條 pilot CR（taskbox 上 S/M/L 各一，L 用碰保護路徑的 CR）各自走對軌道；P5 注入 ≤400 行；S 軌端到端 4 窗 |
| **B3 試煉與正式規格** | 拿一個**真實（非樣本）repo** 跑 pilot；用 metrics 校準 policy.json 門檻與 §15 目標；正式規格 v2 寫入 `specs/v2/`（en 單源、zh 生成、CI 結構比對）；舊規格移 `specs/legacy/` | 真實 repo pilot 落地；目標數字逐項對照修訂；G11 斷根 |
| **B4 預設 auto** | S/M 軌預設全自動、L 軌保留 T2；async 抽查節奏成文 | 連續 3 個變更 S/M 零人工觸碰（觸發器命中除外）；每次暫停的 pause-report 可讀可恢復；事後審計無漏網 drift |

舊規格「不得視為 fully autonomous rollout」（draft.md:59）由 B3 的正式規格 v2
**整體取代**（作者 2026-06-07 已拍板自動化姿態，本藍圖即其落實）。

---

## 15. 目標數字（B0 起有真實儀表，B3 校準；此前是設計意圖）

| 指標 | 舊現況 | ONW2 目標 |
| --- | --- | --- |
| 常設人工 gate | 8 必過 + 2–3 條件 | 0（S/M）/ 1（L） |
| LLM 窗口/變更 | 8 | 4（S）/ 5（M/L）+ 條件探勘 |
| agent 親寫工件/變更 | ~24 | ≤12 |
| 求證站注入 | ~1200 行 | ≤400 行 |
| 單窗輸入 | 未量測 | driver 注入面 lean（盲驗 ≤400 行強制）；整窗 ≤50K 為**設計意圖**，B0 實測 104K–468K（adapter+agent 主導），故 policy 預算現為觀測式 500K，B3 校準（見 provisional 校準 doc，§15 旁注 R-E7） |
| 「passed」證據形態 | agent 筆錄 | 100% run_id 背書 |
| 帳本防護 | 可任意偽造 | 單鏈 + 單寫者 + 對抗 fixture 全抓 |
| 恢復成本 | 散檔重建 | 讀 ≤100 行 run-state |
| 度量取得 | 手動記錄（從未做過） | driver 原生，每變更自動 |

---

## 16. 拍板記錄（2026-06-07，作者全數裁決）

| # | 決定 | 裁決 |
| --- | --- | --- |
| 1 | **七站結構**：P0+舊 Phase1 機械半合併、信任評估範圍化遷入 P2 | ✅ 採用 |
| 2 | **P4 worktree 施工隔離**（前提：目標專案是 git repo） | ✅ 採用（A 案；申報制強化版不採） |
| 3 | **手動 S0 舊流程量測** | ✅ 取消。taskbox + CR-001 轉作 B0 走骨架驗收場地；`s0-pilot-runbook` 轉 legacy 參考（kickoff prompts 為站 brief 草稿源） |
| 4 | **B0 參考 adapter** | ✅ `codex exec` 先行（OS 沙箱圈寫入面最硬、延續原綁定）；`claude -p` 排 B1 |

四點皆已拍板。B0 走骨架可開工——全部素材（taskbox、CR-001、brief 草稿源、
openspec v1.4.1 環境）已就位。
