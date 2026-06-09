# B3 藍圖符合性稽核（§-by-§ conformance，建構完成後、真實 pilot 前）

- 日期：2026-06-08（B3 階段①框架硬化完成、HEAD `b9695f7` 後）
- 方法：藍圖 `onw2-blueprint.zh-TW.md` 逐節對實作，**磁碟驗證**（grep/讀檔/跑 audit），非憑記憶。
- 目的：回答「改版是否忠於當初藍圖設計」，並誠實標出**唯一掛起的 acceptance gate**（真實 repo pilot）。
- 總判：**§3–§10 核心設計全數忠實落地，多處比藍圖更嚴**；§15 目標 8/9 結構達成，1 項（單窗 50K）是已知 D3 校準缺口；§14 B3 acceptance 的「真實非樣本 repo pilot」是唯一未打勾項（本質需真 repo）。

> **⚠ 2026-06-09 grill 第二輪修正**：本份 §4 評語「忠實」**過寬**。對抗式重審（`b3-grill2-blueprint-vs-code.zh-TW.md`）斷出兩條本份漏抓的 overreach——**R1**：風險評分「純函數、無 agent 自評」在 P2/P3 為假（count 直讀 agent `risk_inputs`）；**R6**：保護路徑只覆蓋 §4 七類中四類。二者**已補強程式**（`risk.mjs` 改為 `entries[]` 機器親數；`policy.json` 保護 glob 4→15 七類全覆蓋）並改寫 §4/§15 散文。本份下文 §4 段落應連同 grill2 doc 一併閱讀。

## 圖例
✅ 忠實落地（磁碟證據）｜➕ 比藍圖更強（正向偏差）｜⏳ 待真實 pilot/校準｜⚠ 已知缺口（grill 記錄在案）

## §1 設計信條（七條）

| 信條 | 落地 | 證據 |
| --- | --- | --- |
| ①自報不可信只信重跑 | ✅ | `recorder.mjs:5`「any PASS claim without a run_id is a FAIL」；agent 自跑測試不入證據 |
| ②評分/執行面分離 | ✅➕ | gates/帳本/政策全 driver 進程內；worktree builder 改不到（§6.3）；HMAC 鑰匙**倉外**（超出藍圖） |
| ③確定性歸 driver 判斷歸 LLM | ✅ | 排程/重試/風險/帳本皆程式；LLM 只規格化/影響/寫碼/語意評審 |
| ④窗短命檔長壽、交接 ≤150 行 digest | ✅ | 每站新窗；`station-digest.schema.json` ≤150；run-state schema 2 ≤100 行 |
| ⑤風險定軌只升不降 | ✅ | `risk.mjs` `upgradeOnly`；三點定軌 P2→P3→P4（B2）；對抗測 track-only-upgrades |
| ⑥預設續行例外暫停 | ✅ | 暫停僅 T1–T5；pause 是 checkpoint（state 落檔、resume 同入口） |
| ⑦delta-spec 不 spec 整個系統 | ✅ | P1–P3 只產 change-level delta（openspec change）；spec-freeze 漸進（D4 後真累積） |

## §3 七站

| 站 | 落地 | 證據 |
| --- | --- | --- |
| P0 接地（純 driver） | ✅ | `p0-ground.mjs`：readiness 探針、openspec init、baseline 凍結、pin 首事件、window-plan prejudge |
| P1 立規（LLM 窗） | ✅ | `p1-frame.mjs`：system-spec JSON 單源、`user_story_quote` 強制；merged 併窗（S） |
| P2 測繪（窗＋探勘） | ✅ | `p2-map.mjs`：impact-map、風險定軌發生地、條件式唯讀探勘窗（K6 卡） |
| P3 立案（LLM 窗） | ✅ | `p3-plan.mjs`：OpenSpec package、三點復判、L 軌 ≤200 行核准簡報（站後 1 道人工） |
| P4 施工（worktree） | ✅➕ | `p4-build.mjs`：worktree 隔離、driver checkpoint 取證、**每 task 一 commit**（藍圖只要求每站） |
| P5 求證（盲驗新窗） | ✅➕ | `p5-prove.mjs`：確定性歸 driver、語意盲驗（無 builder 敘事）、**二元子檢查硬把關**（D5 升級） |
| P6 收檔（純 driver） | ✅ | `p6-land.mjs`：merge＋終跑＋archive＋**真 spec-index/freeze 更新**（D4 修）＋封鏈 |

## §4 三軌風險模型
✅➕ `risk.mjs` 純函數評分（無 agent 自評輸入）、權重/門檻在 `policy.json`（被 pin）、三點定軌、protected→L、**程序訊號 churn**（D2 新）。validate/chain 在 ONW2 是**硬閘**（比藍圖軟輸入強）。

## §5 暫停模型與 onw CLI
✅ T1–T5 全部會觸發（T1×10/T2×5/T3×6/T4×1 路由/T5×3 站點）；`pause_kind` 結構欄（B2）。
✅ CLI 六指令全在 `bin/onw.mjs`：start（含 `--mode step`）/status/decide（TTY 唯一人工入口）/resume/render/verify-chain（＋audit）。pause-report 腳本渲染 ≤150 行。

## §6 信任架構
| 子節 | 落地 | 證據 |
| --- | --- | --- |
| 6.1 Recorder | ✅ | run 事件 `{run_id, station, label, argv, cwd, exit_code, duration_ms, output_sha256, ts}`（`recorder.mjs:79`）；no-run_id=FAIL |
| 6.2 單鏈帳本 | ✅➕ | `EVENT_TYPES` 封閉枚舉 12 類（藍圖 11＋window）；sha256 鏈、driver 單寫者、decide TTY；**HMAC 鑰匙倉外**（超出藍圖 hash 鏈要求） |
| 6.3 Worktree 隔離 | ✅ | gates 從主樹載入；diff driver 親算（`diffVsBase`）；觸 `one-n-workflow/**`/evidence→T4、保護路徑→T2；放棄=丟 worktree 原子回滾 |
| 6.4 完整性釘住 | ✅➕ | P0 tree-hash 首事件；**每 spawn＋每 gate 前重驗**（17 call sites，B2 比藍圖「每 gate 前」更密） |
| 6.5 誠實邊界 | ✅ | tamper-**evident** 非 proof；每站 git commit 第二審計面；明示不做密碼學三聯署 |

## §7 Context 架構
✅ 站=新窗、注入式 brief（無發現式載入）、digest ≤150、盲驗窗、KV-cache 紀律（固定注入序）、recitation、錯誤保留、探勘 ≤2K。
✅ D1 後 P3/P4 注入 lean 投影（非全 JSON，實測縮 80% 行）；digest 有讀者（land-report 決策軌跡）。
⚠ manifest 逐檔超讀遙測不可行（codex 原生讀），降聚合 `budget_exceeded`（D7，明文）。⏳ 單窗 ≤50K 未達（D3）。

## §8 工件經濟
✅ 機器狀態 JSON 單源＋schema 驗證；OpenSpec 層保持 MD（不建橋接物）；人讀 MD **恰三處**按需渲染（pause/approval/land）；**live 樹零 MD/JSON 雙生子**（D6 清）；rq-ledger 單檔吃四表。
⏳ agent 工件/變更 ≤12（加 explorer-reports 後貼線，§15 校準複核）。

## §9 OpenSpec 整合
✅ 一律直呼 CLI（`--yes`/`--json`/`--no-interactive`/`--strict` + archive/validate/init/list）；defensive parsing（`extractJson` 抗 banner）；S slim / M-L 標準 profile。
ℹ R9/B1 spike（自訂 artifacts 驅動 readiness）：driver 自管路線，架構未押注（符合藍圖「不成立就 driver 自管」）。

## §10 Runtime 層
✅ adapter 介面 spawn→{usage}；codex＋claude 雙 adapter；**5 brief＋3 探勘卡=8 檔**（精確）；入口鏈 `templates/runtime/AGENTS.md`（39 行薄殼）＋`AGENTS.md`（56≤60 行）；**skill/`.agents` 發現式載入整個消失**（磁碟確認無此目錄）。

## §11/§12 K1–K13 / G1–G15
✅ K1–K13 全有落點（K4 三軌為核心、K6 探勘卡、K8 對抗 fixtures、K10 recitation、K13 archive CLI）。
✅ G1–G15 結構解到位：G2 no-run_id-FAIL、G3 單鏈、G4 exact-ID enum、G6 雙生子歸零、G9 全 JSON、G10 resume、G13 原生 metrics、G15 worktree＋pin。
⏳ **G11（zh/en 漂移）= spec v2 階段才斷**（en 單源＋zh 生成＋CI 比對，尚未做）。

## §13 非目標（確認「使其消失」）
✅ skill/`.agents`（無目錄）、6 對雙生子（live 樹 0）、dirty manifest（driver 親算 diff）、`check-*.mjs` 獨立腳本（無，吸收進 gates）、reference-scripts/agents（無）——全部確認退役，非「修好」。

## §15 目標數字（建構後可驗者）
| 指標 | 目標 | 現況 |
| --- | --- | --- |
| 常設人工 gate | 0(S/M)/1(L) | ✅ L-gate 唯一 |
| LLM 窗/變更 | 4(S)/5(M/L) | ✅ S merged=4（B2 實證） |
| agent 工件/變更 | ≤12 | ⏳ 貼線，校準複核 |
| 求證注入 | ≤400 行 | ✅ P5 budget 測鎖 |
| 單窗輸入 | ≤50K tokens | ⚠ 實測 468K（D3，**很可能改目標**，待真 metrics） |
| passed 證據形態 | 100% run_id | ✅ no-run_id-FAIL |
| 帳本防護 | 對抗全抓 | ✅ 對抗 fixtures 綠 |
| 恢復成本 | ≤100 行 | ✅ run-state schema 2 |
| 度量取得 | 原生自動 | ✅ metrics.json |

## 結論與唯一掛起項

**結論**：改版**忠於藍圖**——§1 信條、§3 七站、§4 三軌、§5 暫停、§6 信任、§7 context、§8 工件、§9 openspec、§10 runtime 全數落地，且 ②⑥ HMAC 倉外、P4 每-task commit、6.4 每-spawn pin 三處**比藍圖更嚴**。69 driver 測綠、B0 證據 audit 9/9（era 明示跳過）。

**唯一未打勾的 acceptance**（誠實）：§14 B3 白紙黑字要求「拿一個真實（非樣本）repo 跑 pilot」「真實 repo pilot 落地」——這條本質需真 repo，無法離線完成。其餘 B3 交付物（spec v2、provisional §15 校準）可離線完成。框架已 commit 乾淨（`b9695f7`），真實 repo 到位當天即可 hands-off 跑。

**待辦（離線）**：spec v2（斷 G11）＋ provisional §15 校準（用既有 B0/B2 metrics）＋ 補 G6 關鍵測試缺口。
**待辦（需真 repo）**：真實 pilot 落地 ＋ §15/policy 閾值定版。
