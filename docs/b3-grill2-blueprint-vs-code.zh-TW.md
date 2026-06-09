# B3 grill 第二輪：藍圖 vs 實際程式碼（對抗式重審）

- 日期：2026-06-09
- 範圍：ONW2 driver 全量 vs `docs/onw2-blueprint.zh-TW.md`；「好偏差可接受，真實 repo pilot 已知未跑」
- 方法：**不信任既有 `b3-blueprint-conformance.zh-TW.md`**（那是順著散文善意讀），改用 5 個對抗式
  reader 平行掃 ~25 個原始碼檔，逐條把藍圖的可證偽宣稱往死裡打，回傳 file:line 證據；作者再親自
  覆核兩條領頭發現（R1/R6）後拍板處置。

## 結論

實作對藍圖**高度忠實**，信任核心多處比藍圖**更硬**（好偏差）。對抗式重審抓到 **3 處
「藍圖宣稱 > 程式實際」的 overreach**，其中一處落在差異化核心（§4 風險模型）。其中 R1、R6
**已補強程式**，E7 與三項散文已**改寫誠實化**；其餘為好偏差（保留）或過時文字（改字）。

| 類別 | 件數 | 處置 |
| --- | --- | --- |
| 🔴 Tier 1 真實 overreach | 3（R1/R6/E7） | R1+R6 補程式；E7 改文案 |
| 🟢 Tier 2 好偏差 | 7 | 保留，文字補成現況 |
| ⚪ Tier 3 過時文字 | 4 | 改字 |
| 🛡️ 硬邊界守住 | 4 | 對抗測試全數通過 |

---

## Tier 1：真實 overreach（已處置）

### R1 — 風險評分「純函數、無 agent 自評」原為假（差異化核心）✅ 已補程式

**發現**：`risk.mjs` 開宗寫「pure function, no agent self-assessment」，但 `scoreRisk` 的
`feature_count`/`contract_count`/`predicted_files`/`predicted_diff_lines`/`tests_planned` 全直讀
agent 寫的 `impactMap.risk_inputs.*`，且 driver **從不拿 `entries[]` 對帳**——scorer 第 44–47 行
已在遍歷 `entries[].files` 抓保護路徑，手邊就有真值卻沒用。藍圖 §4 表格自己把這兩列來源標為
「impact-map 的 feature/契約面條數」（agent 工件），與散文「無 agent 自評」自相矛盾。真相：系統靠
「單調升軌＋P4 實際 diff 復判」兜底，**不是靠輸入純度**——一個 agent 在 P2 少報 feature/contract
條數即可壓低自己的 S/M/L，而 P4 只修正行數/檔數、**feature/contract 永不被糾正**。

**修法**（`driver/risk.mjs`）：`scoreRisk` 改為從 existence-verified 的 `entries[]` **機器親數**：
- `predicted_files` ＝ `entries[].files` 中 action∈{modify,create} 的**去重路徑數**（read 是 context，不計）
- `feature_count` ＝ `entries[].features` 去重聯集大小
- `contract_count` ＝ `entries[].contracts` 去重聯集大小

`predicted_diff_lines`、`tests_planned`、`baseline_trust` 仍是 agent 估計（行數/測試意圖/信任判斷
無法施工前機器化），**刻意以 P4 實際 diff 復判＋單調升軌兜底**——這點現在於 header comment 誠實寫明。

**鎖定測試**（`driver-tests/b3-grill2.test.mjs`）：
- 「self-report 0/0/0、entries 列 5 feature+3 contract → score 4 → M」（自報無法壓軌）
- 「read 檔不計入 predicted_files、自報 99 被忽略」
- 「跨 RQ 重複路徑去重」
- 並順手把 `b2-tracks.test.mjs` 三點裁決測試改成宣告真實 entries（自報 0 檔、score 仍數出 6）

### R6 — 保護路徑只覆蓋 §4 七類中的四類 ✅ 已補程式

**發現**：§4 列保護面 7 類並承諾「命中即至少 L」，但 `policy.json` 的 `risk_protected_paths` 只有
4 條 glob（auth/migration/payment/CI）。**加密金鑰／API contract／共用 DTO 三類完全沒有 glob**，
對它們「命中即 L」根本不觸發。

**修法**（`policy.json` `risk_protected_paths` 4→15 條）：補 `**/authz/**`、`**/secrets/**`、
`**/*.pem`、`**/*.key`、`**/openapi*`、`**/swagger*`、`**/*.proto`、`**/*.graphql`、`**/dto/**`、
`**/dtos/**`、`**/*.dto.*`。七類全覆蓋。

**鎖定測試**：`b3-grill2.test.mjs` 用**真實 `policy.json`** 對 12 條代表路徑逐一驗證 computed=L 且
記為 protected hit；另測「size score 0 但碰 DTO → 仍 L」。

> 注：scorer 的 `risk_protected_paths`（敏感域→L）與 worktree 防竄改的 `protected_globs`
> （框架/規格→T4）刻意是兩份清單——用途不同，**保留分立**，R6 只補前者的域覆蓋。

### E7 — 單窗 ≤50K：藍圖頭號 context 數字，沒強制、policy 設成 10× ✅ 已改文案

**發現**：`policy.json` `default_input_tokens: 500000` 是 §15「≤50K」的 10 倍，且只記
`budget_exceeded` 旗標、不截斷。B0 實測 P3 單窗 468K——50K 這個**設計意圖數字早被量測證偽**。

**處置**（不改程式，改文案）：500K 是 B3 校準前的**刻意觀測式**預算（旗標 egregious 破口，不誤殺
真實窗）；driver 真正可壓的是注入面（盲驗 ≤400 行，已強制截斷）。§15 該列已改寫為誠實版＋指向
provisional 校準 doc。真實 repo pilot 後用實 metrics 定版。

---

## Tier 2：好偏差（保留——比藍圖強）

| # | 好偏差 | 證據 |
| --- | --- | --- |
| 1 | HMAC 鑰匙在倉外，重鏈偽造也驗不過 | `ledger.mjs` HMAC + `util.mjs:152` keyDir |
| 2 | 無 run_id 即 FAIL 做成兩層（API throw＋gate pass-polarity） | `common.mjs:15-18`、`gates/run-citations.mjs` |
| 3 | validate／驗鏈 從軟風險輸入**升級為硬 gate** | `risk.mjs` header；P3 validate、T4 chain |
| 4 | 單調升軌縱深：runtime clamp＋獨立 `track-only-upgrades` gate 重審鏈 | `risk.mjs:125`、`gates/risk.mjs:62-76` |
| 5 | P6 prove-what-you-land＋land 前自跑全 gate 電池 | `p6-land.mjs:27-66` |
| 6 | rq-ledger 加 `fail_to_pass[]`（雙不變量證據對） | `schemas/rq-ledger.schema.json` |
| 7 | adapter 把 prompt 組裝＋KV-cache 序留在 driver | `adapters/codex.mjs`、`manifest.mjs` |

## Tier 3：過時文字（程式對，已/可改字）

- 事件枚舉 **12 種非 11**（B1 加 `window`，合理硬化）
- 完整性 pin 是帳本**第 2 個**事件（`station_start` 後），非字面「首事件」
- 「M＝預設」過時：`forced:null`→分數決定，地板是 S（§4 已補注）
- run 事件 `ts` 在信封、不在 payload；digest/pause-report ≤150 是結構性有界、非斷言

## 🛡️ 最硬的對抗測試——全數守住

- `onw decide` **TTY-only**（`bin/onw.mjs:165-168` 同檢 stdin+stdout、無旁路、唯一 decision 寫入點；偽造行被 HMAC＋每邊界驗鏈擋下）
- **gate 從主樹載入**（靜態 import 錨主樹＋recorder 重錨＋每 spawn 重驗 pin；worktree 改 gate 無效且落 T4）
- **單調升軌**（找不到降軌路徑）
- **無 run_id → FAIL**（API 層 throw）

---

## 自我糾正

先前 `docs/b3-blueprint-conformance.zh-TW.md` 把 §4 評為「忠實＋3 處更強」，**漏抓 R1（純度為自估）
與 R6（保護面不全）**——該份是順著散文善意讀、未逆向追輸入。本輪獨立對抗式重跑斷出此二者並修正。
conformance doc 已加修正旁注。

## 殘項（不變）

唯一掛起的 acceptance 仍是藍圖 §14 B3 的**真實（非樣本）repo pilot**——本質需真 repo，框架乾淨
待命（見 `onw2-pilot-runbook.zh-TW.md`）。R1/R6 的補強讓那條 pilot 跑出的風險定軌**更可信**
（軌道由機器面積驅動、七類敏感面齊備），但不改其 deferred 狀態。

## 第二輪 re-grill（改完再 grill：抓出修補的盲區，2026-06-09）

對 R1/R6 補完後再做一次對抗式重審（聚焦改動面＋二階效應），結論：**修補正確但不完整**——
fix 的 blast radius 沒追全，且改 §4 散文後與其他規範物產生漂移。再修 5 條：

| 發現 | 性質 | 處置 |
| --- | --- | --- |
| **G1** explorer 觸發仍讀已棄的 `risk_inputs.predicted_files/contract_count`（`p2-map.mjs:128`）——同一壓報攻擊，只是改壓制探勘窗而非軌道 | R1 殘留 | ✅ 抽出 `impactSurface()` 單一來源，scorer 與 explorer 觸發共用 `entries[]` 親數；新 e2e 鎖定測試（自報 0、仍從 entries 啟探勘） |
| **G7** R6 的 `**/payment*/**`、`**/migration*/**` 只配目錄形，漏**單檔形**（`billing/payment.ts`、`db/migration.sql`）→ 單檔敏感變更逃過 force-L；鎖定測試只試了目錄形 | **不安全漏覆蓋（我自己 R6 的洞）** | ✅ 補 `**/payment*`、`**/migration*`；family 測試加單檔形路徑 |
| **D1** spec v2 `02-risk-tracks.md`（**規範性 as-built**）仍寫「pure function, no agent self-assessment」 | 規範物互相矛盾 | ✅ en+zh 改寫對齊 §4＋程式（僅改正文、標題不動→parity 仍綠） |
| **D3** map brief 仍告訴 agent 其 `risk_inputs` 寬度估計「feed the score」（已 false），且未點明 `entries[]` 完整性才驅動 blast radius | 我的 fix 引入的失真 | ✅ 改寫 `map.md` §5：blast radius 由 `entries[]` 親數、`risk_inputs` 只剩 lines/tests 進分 |
| **D4a** `impact-map.schema.json` `$comment`「risk_inputs feed risk.json」過度 | coherence | ✅ 改寫頂層＋`risk_inputs` 加欄位 `$comment`（寬度欄＝telemetry） |

**接受為校準項（不修，err-safe）**：`**/*.key`／`**/openapi*`／`**/swagger*` 偏寬（license key、doc、UI 元件會誤命中）——方向安全（多送人工審），pilot 再收緊。**D4e**：`workflow-redesign-v2.zh-TW.md` 是已凍結前身提案，留存不改，純度誠實版以 §4＋spec v2 為準。

**再確認**：四硬邊界＋單調升軌仍守；77 driver 測綠／B0 audit 9/9／spec-parity 8 對同步。

## 錨點

- 程式：`driver/risk.mjs`（R1＋`impactSurface` 共用）、`policy.json`（R6＋G7 單檔形）、`driver/stations/p2-map.mjs`（G1）
- 測試：`driver-tests/b3-grill2.test.mjs`（R1 反壓軌＋R6 七類含單檔形）＋`b2-explorers.test.mjs`（G1 鎖定）＋`b2-tracks.test.mjs`（改）；**全 77 driver 測綠**
- 證據：B0 audit 9/9（不受 policy 變動影響——audit 驗錄存證據、不重雜湊現役框架）；spec-parity 8 對同步
- 文案：藍圖 §4／§15；spec v2 `02-risk-tracks` en+zh；`runtime/briefs/map.md`；schema `$comment`；conformance doc 旁注；本 doc
