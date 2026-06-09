# B0+B1+B2 對藍圖的偏差清單（grill 記錄，B3 開工輸入）

- 日期：2026-06-08（B2 完工後、B3 開工前的 grill 結論）
- 方法：藍圖逐節對照實作，磁碟實證（grep/讀檔，非憑記憶）。
- 前份：B0+B1 的 grill 在 `b0-b1-grill-deviations.zh-TW.md`（#1–#11，B2 已逐項結案，見該檔「B2 結案狀態」表）。本檔接續，編號 **D1–D7**。
- 總判：骨架、信任鏈、三軌引擎忠於藍圖；**無 B0/B1 既有不變量迴歸**（65 測綠、B0 證據 audit 仍 9/9）。
  抓到 **7 個真偏差**：5 個 B2 引入或本該收而沒收的新洞，2 個把先前 B3-延後項看得更精確（且比原以為更糟）。
  另含一處 B2 文件的**自我糾正**。

## 🔴 真偏差

| # | 藍圖條款 | 實作現狀（證據） | 嚴重度 | 處置 |
| --- | --- | --- | --- | --- |
| D1 | §7「digest 交接：下游**收 digest 不收全文**」 | `writeDigest` 17 寫入點、**0 下游讀取**（grep 實證）。P3/P4 注入完整 system-spec+impact-map（`JSON.stringify(systemSpec)`）。只有 P5 用精簡 dossier——且是 B2-4 另寫的 bespoke 結構，**非 digest 機制**。digests/*.json 是純寫入遙測。 | 中 | **B3**：下游真吃上游 digest，或誠實降級藍圖措辭 |
| D2 | §4 風險輸入含「**程序訊號：openspec validate、驗鏈結果、自修次數**」 | `risk.mjs` inputs **完全沒有** bounces/validate/chain。需 3 次 bounce 才綠的變更，風險分與一次過相同。 | 中 | **B3** 校準：fix_round/bounces 餵進風險分 |
| D3 | §15「單窗輸入 **≤50K tokens**」 | 強制預算 `default_input_tokens: 500000`（10×）、`p4_session 16M`。B0 實測 P3 單窗 468K——目標與現實差一數量級。 | 低 | **B3**：校準＋很可能修正 §15 目標（50K 為設計意圖，B0 數據打臉） |
| D4 | §3 P6「spec-freeze 與 **spec-index 更新**」 | p6 只 `state.p6.freeze_updated = true` 化妝旗標＋重釘 specs/ 雜湊。**無任何** spec-index.md 更新或真 freeze。比舊 grill #9「builder 維護」更糟：driver 用旗標**謊稱**做了沒做的事。 | 中 | **B3**：真更新 spec-index，或拿掉誤導旗標 |
| D5 | §3 P5「判準盡量**拆成客觀二元子題**」（研究§3.3：客觀 89-95% vs 語意 60-70%） | prove brief 第 15 行**有叫** agent「Break fuzzy judgements into binary」，但 prove-report **schema 無對應結構**（僅 verdict/confidence/evidence/issues）。研究背書的準確度槓桿**未被結構捕捉**。 | 中 | **B3**：prove-report 改要求逐驗收二元檢查 |
| D6 | §8「**雙生子歸零**」/§13 退役 | `templates/phase/`（24 檔，含 **impact-map.md＋impact-map.json 雙生子本人**、baseline-trust-report.md、evidence-record.schema.json）＋`templates/codex-prompts/` 仍在**被 pin 的樹**內。正是 §8 廢掉的 MD/JSON 雙生子。 | 低 | **現在或 B3**：移 legacy/、清出 pin |
| D7 | §7「manifest 配給：driver 只注入 manifest 內檔；**超出讀取記政策事件**」 | `manifest.mjs` 只是 prompt 組裝（buildPrompt/loadBrief）。無 manifest 結構、無 allow-list、**無超讀遙測**。各站 `files:[]` 手挑。= 舊 grill #8 結構性確認。 | 低中 | **B3**（需 adapter 檔讀回報） |

## 自我糾正（B2 文件過度宣稱）

B2-4 文件與 session 總結曾稱「grill #11（digest 寫而不讀）**已修**」——**過度宣稱**。D1 證明：digests/ 仍無人讀，只有 P5 換了 bespoke dossier。#11 僅在 P5 局部成立，P3/P4 照吃全文。usage doc 與記憶已就此校正方向（B3 要嘛真做 digest 交接、要嘛改藍圖措辭）。

## 🟡 詮釋與次要

| 項 | 條款 | 現狀 | 處置 |
| --- | --- | --- | --- |
| I1 | §7 探勘 K6 契約「inputs_read / **evidence** / confidence」 | schema 用 `findings`/`trust_gaps`（語意涵蓋，命名偏離） | 記錄；B3 對齊命名可選 |
| I2 | §2 P2「探勘者反正正在讀這些碼，邊際成本最低」 | 探勘窗在 map 接受**後另開**（新讀），非測繪時順便 | 詮釋成立，記錄 |
| I3 | §15「agent 親寫工件 ≤12」 | 加 explorer-reports 後約 12–13，貼著/微超 | 低；B3 校準時複核 |

## ✅ 保留清單（設計良好，勿動）

七站結構與兩純 driver 站、recorder「無 run_id 即 FAIL」、單鏈+HMAC 鑰匙倉外、worktree 隔離、
**per-spawn pin（B2 比藍圖更嚴）**、三點定軌、merged S 併窗、L-gate ≤200 行簡報、FAIL→PASS 硬把關、
pause_kind 結構欄、盲驗窗 ≤400、協議版本化+era 明示跳過（◌）、prove-what-you-land、
`onw audit`=P6 自稽同碼、blocked→T3 專屬路徑、65 測+對抗組、**B2 live pilot 真碼驗證**。
這些是骨幹，全留。

## B3 開工時的消化順序建議

1. **D4、D5 優先**——driver 誠信（化妝旗標）＋求證品質槓桿（研究背書），都影響「落地的東西可不可信」，真實 repo 試煉前該補。
2. **D1、D2、D7** 併入 B3 配給/校準本體（digest 真交接、風險程序訊號、manifest 結構化+超讀遙測）。
3. **D3** 純校準＋很可能改 §15 目標數字（用 B3 真 metrics 定）。
4. **D6** 現在即可清（移 legacy/，不必等 B3）。

## B3 Stage 1 結案狀態（2026-06-08，run 前框架硬化）

B3 拆四階段：**①run 前框架硬化（本表）→ ②真實 repo pilot → ③校準 policy.json＋§15 → ④正式規格 v2**。
階段①把 grill 七偏差＋兩 pilot 校準項全落地，**69 driver 測綠（65＋4 新對抗）、B0 證據 audit 仍 9/9**
（新增 `binary_checks` era-skip ◌，與既有三項並列——pre-B3 證據明示跳過、非靜默）。

| 項 | 處置 | 落點（磁碟證據） |
| --- | --- | --- |
| D4 spec-index 化妝旗標 | ✅ 修 | `p6-land.mjs` 真寫 `specs/spec-index.md`（從 `openspec/specs/` 列能力）＋ `spec-freeze/freeze-scope-latest.json`（P1/P2 本就讀取），移除 `state.p6.freeze_updated`；idempotent。新測 D4 鎖 |
| D5 二元判準未結構化 | ✅ 修＋**升級為硬把關** | `prove-report.schema.json` 加 required `binary_checks[]`；`p5-prove.mjs`：verdict=pass 但子檢查 fail = 不一致 → 強制 T5。brief 說明。新測 D5（incoherent→T5）鎖 |
| D2 風險缺程序訊號 | ✅ 修（自修次數）；validate/chain **誠實標記為硬閘非軟輸入** | `risk.mjs` 加 `build_reds`/`prove_bounces` 輸入＋權重（`policy.json`），P4 終判餵入 churn → 可升 L。validate 失敗 P3 即 abort、chain 破即 T4，比藍圖「軟輸入」更強，註明。新測 D2 鎖 |
| D1 digest 交接虛設 | ✅ 修（兩面） | facet1：`project.mjs` `projectSpecAndImpact`（推廣 P5 dossier），P3/P4 注入 lean 投影非全 JSON。facet2：land-report 讀站 digest 出「決策軌跡」——digest 從 17 寫 0 讀變有讀者。新測 D1＋D1-facet2 鎖 |
| D7 manifest 無結構 | ✅ 修（Part A）＋**誠實降級（Part B）** | 每窗事件記 `manifest`（注入 allow-list，可審計）。超讀＝**聚合**訊號 `budget_exceeded`（總輸入逾預算）；**逐檔**超讀歸因需 adapter 檔讀事件（codex 原生讀無結構事件，明文記為不可行、非靜默消失）。新測 D7 鎖 |
| D6 legacy 雙生子 | ✅ 清 | `templates/{phase,checklists,openspec-change}` → `legacy/`（git mv 留史），`FRAMEWORK_PIN_EXCLUDE` 加 `legacy`。**磁碟糾正 grill：`codex-prompts` 是 `sync-opsx-prompts.mjs` 活來源，保留**（非 twin） |
| D3 §15 預算 10× | ⏳ 階段③ | 純校準＋很可能改 §15；需 pilot 真 metrics。D1 lean 投影縮的是「driver 注入」那段，真大頭（agent 自主讀）由 D7 聚合訊號＋pilot 量 |
| pilot① 模型過度拆解 | ✅ 修 | `plan.md` brief 禁驗證型任務＋禁過度拆解（task 數餵風險分） |
| pilot② P4 無 no-op chore | ✅ 修 | `p4-build.mjs`：`[chore]` 零檔變更不再紅（仍過綠 checkpoint＋per-task commit，run_id 背書）；impl/test/spec 仍須改檔。信任鏈不弱（缺實作的 RQ 無 FAIL→PASS 仍卡 M/L 硬閘） |

**三處磁碟糾正 grill**：①D6 `codex-prompts` 保留（活來源非 twin）；②D7 逐檔超讀不可行（codex 原生讀），降為聚合 token 訊號並明文；③D2 validate/chain 在 ONW2 是硬閘，比藍圖軟輸入強，不放風險分。
**已知測試缺口**（誠實記）：pilot② no-op chore 走 1 行豁免＋註解，未補 e2e（tasks.md 客製成本高）——真實 repo pilot 會踩到。

## B3 Stage 1 自評（G1–G7，對抗式自 grill，2026-06-08）

對「階段①交付」本身的對抗式自評，磁碟驗證、非憑記憶。按嚴重度排。

| # | 嚴重 | 發現 | 處置 |
| --- | --- | --- | --- |
| G1 | 🔴 | **D1/D3 核心主張「lean = 品質」整個未驗證**。注入實測縮 80% 行（66% 字元），但「縮了之後 plan/build 品質變好還是變差」——stub 測不讀注入內容＝零驗證。階段①本質是「接線」，品質回報未兌現。 | **階段② pilot 兌現**；在此之前不得宣稱已贏 |
| G2 | 🟠 | **D1 投影丟掉 `baseline_trust`＋`risk_inputs`**（實測確認）。對 P4 builder 無妨，但 P3 planner 寫風險註記時少了「哪塊地基不可信」的具體訊號。 | 賭「軌道已編碼風險」；pilot 若顯示 planner 需要 → 投影加回 baseline_trust |
| G3 | 🟠 | **D2 權重是未校準猜測**（`prove_bounce:2` 等全拍的）。一次 bounce 可能把邊緣 M 推上 L＝過度升軌。端到端「churn→升 L」只有純 scorer 測、無 e2e。 | **階段③校準**（真數據定）；標記 provisional |
| G4 | 🟡 | **D5 選 T5（人工）而非 bounce（自動打回）**。不一致的 pass 送人工——人可「接受殘餘風險」放行一個客觀子檢查是 fail 的東西。選 bounce 會更硬。 | 判斷非定論；pilot 觀察後可改 bounce |
| G5 | 🟡 | **D7「manifest」名不副實**。記的是「注入了什麼」非「允許讀什麼」（codex 無法限制讀取）。藍圖「超讀記政策事件」只做到聚合 token、逐檔空白。 | 誠實降級已明文；逐檔需 tool-call adapter（claude Read 事件）才可行 |
| G6 | 🟡 | **測試缺口**：pilot② no-op 無 e2e；D4 idempotency（kill 重入）＋空能力 thin-baseline 未測；D2 端到端升軌未測；「投影不餓死 planner」無法 stub 測。 | 補關鍵 e2e 或明文留 pilot |
| G7 | 🟢 | **小瑕疵**：D4 在 writeSpecIndex↔saveState 間被 kill 會留重複 post-land pin（機率極小、不比舊版差）。D6 多搬 checklists＋openspec-change（grill 只點名 phase，零引用、同屬退役 phase 模板，越界判斷）。 | 記錄；不阻塞 |

**沒找到的**：69 測＋B0 audit 9/9 真綠；無 B0/B1/B2 不變量迴歸；三處反糾正 grill 是把 grill grill 回去非粉飾。
**一句總評**：階段①把七誠信漏洞補成「機制真在那」，但最關鍵的「lean 是否真提品質」要靠 pilot 兌現；G2/G3 是 pilot 該盯的兩個賭注。

## 附：B2 live pilot 實證摘要（add-task-count，2026-06-08）

小型 `GET /tasks/count`（21 行 story）真 codex 跑：merged 併窗、P2 無窗鎖軌、**三點 M→L 升軌**
（codex 高估成 9 檔/6 contract/12 task→score 7）、**L-gate 41 行簡報＋人工 TTY approve＋resume 短路**、
P4 11/12 task 綠含 FAIL→PASS 對、1 真紅自復、**blocked→T3**（T12 偽驗證 chore）。17 窗、20.4M token
（18.3M cached）、audit 7/7。除 P5/P6 外全機制真跳；於偽任務中止丟棄。帶出兩條 B3 校準項：
①模型過度拆解（含複製 driver 職責的驗證 chore）②P4 無 no-op chore 路徑——均已入 B3 範圍。
