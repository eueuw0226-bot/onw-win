# ONW2 工作流盤點報告

> 產製日期：2026-06-10　·　基準：`main` @ 7ee7907
> 目的：盤出每一站的「輸入 / 輸出 / 經過哪些 gate / 驗證項目與目標 / 用到哪些檔案」，
> 讓決策者全盤掌握現況後再決定要不要補強。

> **⚠️ 已過時快照（保留作歷史）**：本文件是 `main @ 7ee7907` 當時的盤點。其後 `project.test` 已改為 **fast 行為套件**（`tools/fast-test/run.mjs`：tsc + jest + vitest），**縫 C（信任核心架在型別檢查上）已關閉**；doc/spec-only RQ 也已豁免 FAIL→PASS（driver 旗標 `spec_only`）。下文凡寫「tsc-only／checkpoint 綠＝能編譯／縫 C 未補／補強選項 1 待做」者，皆為當時狀態。現況請見 `README.md`、`PILOT.md`、`docs/onw2-troubleshooting.zh-TW.md`。

---

## 0. 全局架構（先建立心智模型）

- **指揮者**：`driver/machine.mjs` 是 100% 確定性的狀態機，依序跑七站，沒有任何「靠話術說服」的環節。
- **七站**：`P0 接地 → P1 立規 → P2 測繪 → P3 立案 → P4 施工 → P5 求證 → P6 收檔`。
  - `P0`、`P6` 是**純 driver**（不開 LLM 窗）。
  - `P1`、`P2`、`P3`、`P4`、`P5` 各開短命 LLM 窗（adapter 預設 codex）。
- **兩種拓撲**（`policy.tracks.prejudge.s_max_story_lines = 30`）：
  - **merged（S 經濟）**：story ≤ 30 行 → P1 一窗同時做 frame+map，P2 不開窗。
  - **split**：其餘 → P1、P2 各自開窗。
- **兩層 gate（關鍵區分）**：
  1. **站內驗證（inline checks）**：每一站自己的 driver 端檢查，**當下**決定能不能 advance。下面第 1 節逐站列。
  2. **落地閘電池（gate battery，9 道）**：`driver/gates/`，在 **P6 落地前自稽**跑一次，也可離線 `onw audit <id>` 重跑。它**回頭重驗整條證據鏈**。下面第 2 節列。
- **帳本（ledger）**：hash-chain + HMAC 的事件流，是整個系統的真相脊椎；每站結束在**主樹** git commit（第二稽核面）。
- **五觸發（暫停點）**：T1–T5，見第 3 節。
- **三軌（S/M/L）**：風險分數決定，**只升不降**，在 P2 / P3 / P4 三個決策點復判。

> ⚠️ **（已過時，見頂部 banner；現已換 fast 行為套件）** 此盤點**當時** `policy.json` 的「測試指令」是
> `tsc -p src/backend/tsconfig.json --noEmit`（型別檢查），故當時所有 `PASS→PASS`、`FAIL→PASS`、checkpoint「綠」＝「能編譯/型別過」。
> **現況：`project.test` 已是 fast 行為套件（tsc+jest+vitest），綠＝編譯＋斷言通過。**

---

## 1. 各站盤點（In / Out / 站內驗證 / 失敗觸發 / 用到的檔案）

### P0 接地 ── `driver/stations/p0-ground.mjs`（純 driver）

| 項目 | 內容 |
| --- | --- |
| **In** | change-id、story 檔（`state.story_path`） |
| **Out** | 完整性 pin（`one-n-workflow` tree-hash + `specs-baseline` tree-hash）、`preflight.json` 探針、凍結的綠基線 run、`window_plan`、（必要時）bootstrap openspec workspace |
| **用到的檔案** | story 檔、`policy.json`（測試指令）、`specs/onw-baseline/spec-index.md`（**僅探存在**）、`evidence/<id>/preflight.json`、ledger |

| 站內驗證項目 | 目標 | 不過時 |
| --- | --- | --- |
| story 檔存在 | 沒輸入就不啟動 | **T3** readiness-gap |
| 框架 pin 為帳本首事件 | gate/policy/schemas 在任何證據之前被指紋化 | （pin 缺失由 chain gate 抓） |
| openspec workspace 存在，否則 `openspec init` | 規格工作區就緒 | **T3**（init 失敗） |
| 基線全套件**綠** | 紅底盤上動 brownfield 不安全；建立 PASS→PASS 的 PASS 半 | **T1** red-baseline |
| window_plan 預判 | story ≤30 行走 merged 經濟拓撲 | —（只影響拓撲） |

> 缺 `spec-index.md` 只會掛一個風險旗標 `brownfield baseline thin`（`p0-ground.mjs:149`）——**不阻斷**。

### P1 立規 ── `driver/stations/p1-frame.mjs`（LLM 窗，唯讀沙盒；agent 零寫入面，driver 落盤）

| 項目 | 內容 |
| --- | --- |
| **In** | story 檔、可選 brownfield 基線（`spec-index.md`、`freeze-scope-latest.json`） |
| **Out** | `system-spec.json`（每 RQ：逐字 `user_story_quote`、`acceptance[]`、`kind`、`statement`；`open_questions`、`non_goals`）、種下 `rq-ledger.json`；（merged 時另出 `impact-map.json`） |
| **brief / schema** | `runtime/briefs/frame.md`（merged：+`map.md`）／`schemas/system-spec.schema.json`（merged：執行期合成 `frame-map.schema.json` wrapper） |

| 站內驗證項目 | 目標 | 不過時 |
| --- | --- | --- |
| 通過 system-spec schema | 結構合法（每 RQ `acceptance` 至少 1 條） | 站重試 → **T1** |
| `change_id` 相符 | 防錯置 | 站失敗 |
| 每 RQ `user_story_quote` 為 story 的**逐字子字串**（正規化空白）| G14 防杜撰、錨定意圖 | 站失敗 |
| assumable open question 必帶明確 assumption | 假設要寫出來 | 站失敗 |
| blocking open question 須由人解 | 意圖無法安全解讀 | **T3** blocking-question |

### P2 測繪 ── `driver/stations/p2-map.mjs`（LLM 窗，唯讀；merged 時不開窗只跑確定性尾段）

| 項目 | 內容 |
| --- | --- |
| **In** | `system-spec.json`、基線（`spec-index.md`、`pipeline-config.json` 皆可選） |
| **Out** | `impact-map.json`（每 RQ：檔案/契約/特徵/測試/test-infra/風險輸入/**範圍化基線信任**）、`risk.json`、鎖定的軌道、可選 `explorer-reports.json` |
| **brief / schema / 角色** | `runtime/briefs/map.md`／`impact-map.schema.json`、`explorer-report.schema.json`／`runtime/roles/explorer-{backend,frontend,testenv}.md` |

| 站內驗證項目 | 目標 | 不過時 |
| --- | --- | --- |
| 通過 impact-map schema、`change_id` 相符 | 結構合法 | 站失敗 |
| 每 entry 的 `rq_id` ∈ system-spec | 不映射幻覺 RQ | 站失敗 |
| 每個被引用檔案**真的存在**（除 `action=create`）；modify 的測試檔存在 | **反幻覺**：路徑必須真 | 站失敗 |
| 每個 spec RQ 都被映射（覆蓋） | 不漏 RQ | 站失敗 |
| `decideTrack` 鎖軌（第 1 決策點，只升） | 由影響面定 S/M/L | —— |
| 信任 block 缺口（mapper + explorer）停機 | 底盤不可信就不往下做 | **T1** trust-gap |
| 探勘條件啟用（≥5 檔／≥3 契約／任一信任缺口／命中保護路徑）；K6 ≤2K 截斷 | 唯讀深掘 mapper 漏的 | explorer 失敗為 advisory，不殺 run |

### P3 立案 ── `driver/stations/p3-plan.mjs`（LLM 窗，**唯一**可寫主樹、且僅限 `openspec/**`）

| 項目 | 內容 |
| --- | --- |
| **In** | system-spec ⋈ impact-map 的精煉投影（`spec-impact-digest.md`，由 `driver/project.mjs` 產） |
| **Out** | OpenSpec 變更包（`proposal.md`、`tasks.md`、spec deltas；`design.md` 僅 M/L）、`plan-handoff`（RQ→task→test 列 + deferrals）、回填 `rq-ledger` plan 列 |
| **brief / schema** | `runtime/briefs/plan.md`／`schemas/plan-handoff.schema.json` |

| 站內驗證項目 | 目標 | 不過時 |
| --- | --- | --- |
| 主樹寫入守衛：碰保護路徑 / 寫到 `openspec/**` 外 | 越權即擋（碰保護路徑＝竄改） | **T4** / 還原後站失敗 |
| `openspec validate --strict`（記錄式 run）| 結構權威交給 openspec | 站失敗 |
| 必要檔存在（proposal、tasks；M/L 要 design） | 包完整 | 站失敗 |
| `tasks.md` 合文法、task id 不重複、plan 引用的 task id 都解析得到 | 機器可解析、可驅動 P4 | 站失敗 |
| 每個 spec RQ **被規劃或被延後** | 不漏 RQ | 站失敗 |
| delta 檔存在 | 規劃落地到真檔 | 站失敗 |
| test-first 排序（[test] 在第一個 [impl] 前） | FAIL→PASS 證據鉤 | 不過＝風險旗標（非硬擋） |
| 有延後 RQ → 人工簽核 | 縮範圍要人點頭 | **T3** deferral-signoff |
| package 規模復判（第 2 決策點，只升） | 包揭露 P2 估不到的規模 | —— |
| **L 軌常設人工 gate**（plan 完、未動任何不可逆） | 唯一常設人工核准點 | **T2** l-gate |

### P4 施工 ── `driver/stations/p4-build.mjs`（LLM 窗，僅在 git worktree 內 workspace-write）

| 項目 | 內容 |
| --- | --- |
| **In** | 精煉投影、tasks 復誦（recitation） |
| **Out** | `change/<id>` worktree 內的實作 diff、每 task 的 driver commit、FAIL→PASS run 對 |
| **brief / schema** | `runtime/briefs/build.md`／`schemas/build-report.schema.json`（在程式內驗，非用 output-schema） |

| 站內驗證項目（信任核心） | 目標 | 不過時 |
| --- | --- | --- |
| 每 task **driver 親跑 checkpoint**（builder 自己的測試永不當證據） | 綠→verdict+勾選；紅→錯誤回灌同 session | 紅累計：連 3 / 共 10 → **T1** |
| [test] task 先紅＝FAIL 半，之後第一綠閉合 FAIL→PASS 對 | 雙不變量的另一半 | M/L 缺對在 P5 硬擋 |
| 每窗後 diff 守衛：保護路徑 / 越白名單 | 即時擋竄改、還原越界 | 保護路徑 **T4**；越界還原+紅回灌 |
| 風險保護路徑一出現在 worktree 即停 | 藍圖 §5「即停」 | **T2** protected-path |
| `blocked` ≠ 紅：一次提點後升人工 | blocker 是問題不是失敗 | 達 2 次 → **T3** blocked-question |
| 非 chore 卻零變更 / [test] 卻沒動 `tests/` | 不准空交差 | 紅回灌 |
| session 輸入預算超標即退役（recitation = 交接摘要） | 抗 context rot | —— |
| 最終全套件在 worktree 綠 | 收尾前自驗 | 進 fix loop / **T1** |
| 實際 diff + 自修 churn 復判（第 3 決策點，只升） | 真實規模/動盪反映風險 | 升入 L → **T2** track-upgrade-l |

### P5 求證 ── `driver/stations/p5-prove.mjs`（**盲驗** LLM 窗：刻意零 builder 敘事）

| 項目 | 內容 |
| --- | --- |
| **In** | 預算化盲驗 dossier（story 引句、spec deltas、driver 親算 diff、run 索引；**無 builder 敘事**，≤400 注入行） |
| **Out** | `prove-report.json`（每 RQ：客觀 `binary_checks`、verdict、confidence、code-vs-story grill） |
| **brief / schema** | `runtime/briefs/prove.md`／`schemas/prove-report.schema.json` |

| 站內驗證項目 | 目標 | 不過時 |
| --- | --- | --- |
| **確定性半**（driver）：驗鏈、全套件重跑綠、`openspec validate --strict` | 客觀事實歸機器 | 全套件紅 → 彈回 **P4**；驗證失敗 → 站失敗 |
| RQ 證據完整：有 checkpoint run id | 每 RQ 有施工證據 | 站失敗 |
| **FAIL→PASS 對：M/L 強制** | 沒紅腿過的計畫不准放行 | M/L 缺 → 站失敗（S 盡力） |
| 每 RQ ≥1 客觀 `binary_checks` | 客觀二元檢查（89–95% 準度）優於語意 verdict | schema 擋 |
| 覆蓋：每個 active RQ 都被判 | 不漏判 | 站失敗 |
| tests_touched=0 且改 src → confidence 封頂 | 綠 ≠ 正確 | 壓到門檻下 → T5 |
| 不一致：verdict=pass 但子檢查 fail → 轉 uncertain | 可靠訊號與模糊訊號衝突 | **T5** |
| fails → 彈回 P4；uncertain / 低信心 / 違反 → **T5** | 永不低信心放行（門檻 0.8） | **T5** low-confidence |
| 記錄 `proven_diff` sha256 | prove-what-you-land 指紋 | —— |

### P6 收檔 ── `driver/stations/p6-land.mjs`（純 driver，唯一不可逆站）

| 項目 | 內容 |
| --- | --- |
| **In** | 已驗證的 diff |
| **Out** | merge commit、主樹終跑全套件、`openspec archive`、重生 `specs/onw-baseline/{spec-index.md, freeze-scope-latest.json}`、重新 pin、`metrics.json`、`land-report.md`、封鏈的 land 事件 |
| **用到的檔案** | `driver/gates/*`（整套電池）、`specs/onw-baseline/*`、`evidence/<id>/{metrics.json,land-report.md}`、ledger |

| 落地前硬化（全在不可逆前） | 目標 | 不過時 |
| --- | --- | --- |
| **跑完整 9 道 gate 電池自稽**（與 `onw audit` 同碼） | 人工稽核員會跑的程式，落地前先跑 | **T4** |
| worktree 全數 commit（無未提交髒檔） | 每筆改動都有 driver 背書的 commit | **T4** |
| **prove-what-you-land**：落地 diff sha == P5 判過的 sha | 不准落地與求證不同位元的 diff | **T4** post-prove drift |
| merge（--no-ff）| 不可逆併入 | 衝突 → **T1** |
| 主樹終跑全套件綠 | 最後 PASS→PASS 腿 | 紅 → **T1** |
| `openspec archive --yes` + 確認不再 active | 規格歸檔 | **T1** |
| 基線真相滾動前進（重生 spec-index/freeze、重新 pin） | 下次變更的 P0/P1/P2 以此為準 | —— |

---

## 2. 落地閘電池（9 道 gate ── `driver/gates/`）

執行時機：**P6 落地前自稽**一次（`runBattery`，mode `live`）＋ 任意時刻離線 `onw audit <id>`（mode `audit`，無 HMAC key 時降級為「僅鏈」並明說）。
gate 是對「證據 pack」（`driver/gates/pack.mjs`）的**純函數**；任一 gate crash 視為 fail（永不靜默放行）。
**協定分層跳過**：證據標 protocol 1/2/3，舊era 不會被新規則回溯處死，跳過的檢查標 `◌`。

| # | Gate（檔案） | 驗證項目（重點） | 目標／防的是什麼 |
| --- | --- | --- | --- |
| 1 | **chain**（`chain.mjs`） | chain-verifies（hash/HMAC/seq 連續）、ts 單調遞增、框架 pin 在首個 run 前、landed 須有 window 事件、station 名合法、首站為 p0 | 帳本未被竄改 / 重排 / 偽造 |
| 2 | **artifacts**（`artifacts.mjs`） | 每工件嚴格 parse、合 schema、`change_id`、**磁碟 hash == 最後 accept 事件**、無 placeholder、引句錨定 story（G14）、rq-ledger 引句 == spec | schema-valid 但**事後被改**的漏洞 |
| 3 | **run-citations**（`run-citations.mjs`） | 每 verdict 引 ≥1 run_id 且解析得到、**PASS 只能站在綠 run 上**、expected_fail 須有紅、run log 存在且**重算 hash 相符**、FAIL→PASS 對紅先於綠且 exit 誠實 | 假 run_id / 事後改 log / 假紅綠對 |
| 4 | **rq-ledger**（`rq-ledger.mjs`） | rows 非空、RQ id 不重、**覆蓋每個 spec RQ**、無未知列、plan 階段完整（delta+task+**test_refs**）、implemented 完整、路徑安全、**M/L 須有 FAIL→PASS**、verified 全 pass（或 T5）、confidence 誠實、grill aligned、deferral 引真決策 | 湊 ID / 跨階段漂移 / 缺證據 |
| 5 | **plan-package**（`plan-package.mjs`） | 變更目錄存在、proposal/tasks（M/L 含 design）、task 文法、id 不重、落地時全勾、test-first、plan task/delta 解析得到、`openspec validate` 跑綠 | OpenSpec 變更包閉合 |
| 6 | **decisions**（`decisions.mjs`） | 每 pause 有 decision、trigger 與 kind 精確匹配、**決策只走 TTY**、T5-accept 須帶理由、blocking 問題有 T3、紅基線有 T1 | 偽造核准 / 暫停溜過 |
| 7 | **risk**（`risk.mjs`） | P2 評分、P3 復判、P4 復判、**軌道只升不降**、L 軌須有對應 kind 的 T2 核准、risk 檔 == 鏈最後一筆、保護命中 ⇒ 必 L | 風險/軌道紀律 |
| 8 | **report-coherence**（`report-coherence.mjs`） | 覆蓋 active RQ、無幻影 RQ、ledger confidence == report、overall 合理、落地時無未接受 fail/不對齊（或 T5） | prove-report 內部一致 |
| 9 | **land**（`land.mjs`） | land 封鏈、欄位完整、主樹終跑綠、merge commit 在 git 且為雙親 merge、包已歸檔、change 不再 active、specs 重新 pin、**判過 diff == 落地 diff** | 落地閉合 / prove-what-you-land |

---

## 3. 跨站機制（速查）

### 五觸發（暫停＝可恢復 checkpoint，狀態落盤，`onw resume`/`onw decide` 重入）

| 觸發 | 何時 | 典型出處 |
| --- | --- | --- |
| **T1** | 硬 gate / checkpoint 失敗且自修額度耗盡（連 3 / 共 10） | P0 紅基線、P2 信任缺口、P4 紅額度、P6 merge/終跑 |
| **T2** | L 軌常設核准 / 中途升 L / 保護路徑出現 | P3 l-gate、P4 protected-path、step 邊界 |
| **T3** | blocking open question（意圖無法安全解讀） | P1 blocking、P3 deferral、P4 blocked |
| **T4** | 驗鏈失敗 / tree-hash 不符 / 動到 `one-n-workflow`、evidence、保護路徑 | machine 邊界、P3/P4 diff 守衛、P6 自稽 |
| **T5** | 語意信心 < 門檻（0.8）或不一致 verdict | P5 |

### 三軌（只升不降）與三決策點
`P2 初判（影響圖）` → `P3 規模復判（包大小）` → `P4 終判（實際 diff + 自修 churn）`。
分數門檻：`M≥3`、`L≥7`（`policy.json.risk`）。L 軌觸發常設人工 gate。

### 額度與門檻（`policy.json`）
- checkpoint：連續紅 3、累計紅 10；station 重試 1；P5 彈回上限 2；blocked→T3 2 次。
- 求證信心門檻 0.8；prover 注入 ≤400 行；窗預設輸入 50 萬 token、P4 session 1600 萬 token。
- 保護路徑（即停 T2）：auth/authz/migration/payment/secrets/openapi/dto/`.pem`/`.key` 等。

---

## 4. 嚴謹度盤點結論（三道縫）

盤完整條鏈後，**流程閘門本身非常嚴謹**（防竄改、prove-what-you-land、盲驗、軌道只升、離線可重稽）。
真正的嚴謹度缺口集中在三處：

### 縫 A：開場沒有「codebase ↔ 規格書」飄移掃描（你提的第一點）
- P0 對「基線」的定義只有兩種，**都不是 code-vs-spec 一致性**：①綠燈測試基線（`p0-ground.mjs:90`）②specs 樹雜湊**防竄改** pin（`:23`）。
- `spec-index.md` 只做存在性探針（`:31`），不存在僅掛軟旗標（`:149`）；P1/P2 也只把它當**軟 context** 餵窗。
- **結論**：既有程式碼若早已偏離規格、只要「測試」過，管線完全看不到，會把漂移當正確前提往上疊。ONW2 是「變更管線」非「審計管線」——這是設計取捨，但對 brownfield 是實缺口。

### 縫 B：每個 RQ 有驗收標準，但「逐項覆蓋」沒被閘住（你提的第二點）
- `acceptance[]` 在 P1 是 schema 強制（`system-spec.schema.json:16`，`minItems:1`），但全 driver 對它**沒有任何覆蓋閘**（`grep acceptance` 僅 `project.mjs`、`p5-prove.mjs` 兩處，皆為注入給 LLM 的參考文字）。
- P3 不驗「每條 acceptance 對映到某 task/test」；P5 只驗「有 ≥1 個 binary_check」，**不驗 binary_checks 是否涵蓋 P1 宣告的那幾條 acceptance**。
- **結論**：驗收標準在入口硬性、在規劃與驗證的覆蓋率交給 LLM 自由心證。RQ 可宣告 3 條卻只驗 1 條而不被抓。

### 縫 C：信任核心目前架在「型別檢查」上 — ✅ 已解決（已換 fast 行為套件；見頂部 banner）
- `policy.json.project.test` = `tsc --noEmit`。所有 PASS→PASS / FAIL→PASS / checkpoint「綠」目前 = **能編譯**，不是行為測試通過。
- P5 自己的警語「綠 ≠ 正確、59.4% 失敗是測試缺陷」是針對**真測試**設計的；當「測試」其實是型別檢查時，這層保護更弱。
- **結論**：框架與測試器無關（`test.argv` 可換），但**現況 pilot 設定**讓整個雙不變量的證據力大打折扣。這往往是最高 CP 值的一改（換成真 test runner）。

### 補強選項（按 CP 值）
1. **換 `test.argv` 為真測試套件**（縫 C）— ✅ **已完成**：`project.test` 已是 fast 行為套件（tsc+jest+vitest）。
2. **acceptance 覆蓋閘**（縫 B）— rq-ledger 增 `acceptance_coverage`，P3 要求每條 acceptance 對映 task/test、P5 要求對映 binary_check，漏即站失敗。純 driver，端到端硬化。
3. **P0 入口飄移探針**（縫 A）— 新增唯讀 brownfield-conformance 檢查產 `entry-drift.json`；需先決定是阻斷式（T 觸發）還是僅報告式。等於給管線加「審計模式」，工程量最大。
