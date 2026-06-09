# B1 差距分析：舊 11 支 check 意圖 → ONW2 落點

- 日期：2026-06-07（B1-1 交付物；B1-2 的施工圖）
- 方法：逐支萃取舊 check 不變量（~200 條，編號見各支前綴 OC/PM/FR/OX/P7/PV/RT/GR/BT/PC），
  歸併為 15 個意圖族，逐族裁定處置。**移植的是意圖，不是逐字**（藍圖 §14 B1）。
- 處置分四類：
  - **構造性覆蓋**——ONW2 架構使該病不可能發生，無需 gate
  - **移植 → gates/**——意圖以 driver/gates/ 電池形式重生（站邊界內聯 + `onw audit` 離線）
  - **延後 B2**——依附尚未啟用的機制（探勘卡、E2E overlay、分軌）
  - **退役**——載體已消失且意圖無殘值

## 意圖族裁定

| # | 意圖族（舊編號樣本） | 處置 | 落點 |
| --- | --- | --- | --- |
| 1 | 工件存在/可解析（OC-1..9, RT-1..5, PC-1..6, GR-1..9） | 構造性覆蓋＋電池重驗 | driver 親寫工件（schema 先驗後寫）；`gates/artifacts` 離線重驗 |
| 2 | MD 標題/章節結構（OC-10..31, OX-7..11） | 退役（意圖轉嫁） | G9 斷根：driver 不 regex 解析 MD；結構歸 `openspec validate --strict`（recorder 跑）；「package 完整」意圖活在 `gates/plan-package` |
| 3 | result_status 枚舉與列狀態一致（PC-11, PV-11, GR-16） | 移植 | `gates/report-coherence`：prove-report 總裁決 ⇔ 逐 RQ verdict ⇔ 信心門檻 ⇔ tests_touched=0 降信心旗標 |
| 4 | RQ 覆蓋/無未知/無重複/跨表一致（RT-8..12, PC-13..21, PV-12..26, GR-17..28） | 移植＋構造性強化 | 單檔 rq-ledger 使「跨表漂移」無從發生；`gates/rq-ledger` 驗單檔生命週期完整性（逐 RQ：quote→plan→implemented→verified→grill） |
| 5 | 證據引用有效性（PC-27..35, GR-29/30, RT-25） | 移植＋**大幅強化** | `gates/run-citations`：run_id 必解析回帳本 run 事件＋日誌檔在＋**sha256 重雜湊吻合**＋exit_code 極性吻合 verdict。舊清單僅查「檔案存在」；新電池查到內容指紋（舊 gap「無證據指紋」就此關閉） |
| 6 | 核可/deferral 閉合（PC-22..25, PV-32/33, FR-8/9/19..23, BT-6/7） | 移植（變形） | 舊 approval-events.jsonl 可偽造（G3）；新：`gates/decisions`——每個 deferral 引用的 decision_event_seq 必存在、型別 decision、payload 涵蓋該項；紅基線續行必有 T1 decision |
| 7 | 佔位符/具體性（RT-15, PC-18, GR-24, PV-20） | 移植（輕量） | `gates/artifacts` 佔位符掃描（TODO/TBD/path\/to\/、N/A 無理由）＋change_id 一致 |
| 8 | 追溯錨格式（RT-19..23 openspec ref 格式/標題塊存在） | 移植（變形） | `gates/plan-package`：plan.delta 指向實存 delta 檔、task_ids 經 parseTasks 精確存在、RQ↔delta↔task 閉合；標題塊格式歸 validate --strict，不重造 regex |
| 9 | 髒檔清單符合預期（P7-17, FR-25） | 構造性覆蓋（G15） | 申報制退役；driver 親算 diff＋allowlist＋保護 glob→T4；`gates/land` 驗 merge 後主樹乾淨＋**proven-diff == landed-diff**（B1-5 釘） |
| 10 | 歸檔閉合（P7-3..15） | 移植 | `gates/land`：archive 目錄在、active 清單無此 id、land 事件在、specs 重釘事件在、終跑綠 |
| 11 | 基線信任（BT-4..8） | 構造性覆蓋（K12 拆兩半） | P0 機械凍結＋P2 範圍化評估；電池驗基線 run 事件 exit 0，紅基線須有 decision |
| 12 | 風險⇒評審必要性（FR-3..20 final reviewer） | 移植（變形） | 舊「中高風險⇒人工終審」→ 新三軌：L⇒T2 人工放行＋P5 盲驗常設（每變更都有機器終審）。`gates/risk`：risk/track 事件在、只升不降、L 軌⇒P4 前有 T2 decision |
| 13 | 探勘者證據契約（PM-6..37） | **延後 B2** | 探勘卡 B2 才啟用；意圖保留於藍圖 §7 K6；電池預留掛點 |
| 14 | Prompt/模板同步（OX-20..31） | 退役 | 發現式載入已死；briefs/templates 漂移由框架 tree-hash pin 覆蓋 |
| 15 | blocking 問題不得殘留（OX-19） | 構造性覆蓋＋電池重驗 | P1 即 T3；電池驗 blocking 問題皆有對應 decision |

## ONW2 獨有新不變量（舊清單沒有，B1 新增）

| 不變量 | 防什麼 | 落點 |
| --- | --- | --- |
| artifact_accept.sha256 == 磁碟檔案重雜湊 | **接受後改工件**（繞 schema 的主路徑：改完仍 schema-valid） | `gates/artifacts` |
| run 日誌 sha256 == 帳本 output_sha256 | 事後改測試輸出日誌 | `gates/run-citations` |
| 帳本 seq 連續 + ts 單調 | 抽換/重排歷史 | `gates/chain`（驗鏈強化） |
| verdict 無 run_ids 即 FAIL（離線重申） | 繞過 appendVerdict 的離線偽造 | `gates/run-citations` |
| 窗級 window 事件齊備（B1-6 後） | 窗失敗無痕 | `gates/chain` 站事件完整性 |

## 對抗 fixtures 對映（B1-3）

| 情境（藍圖點名） | 製造方式 | 必須被誰抓 |
| --- | --- | --- |
| 假 run_id | verdict 引不存在 run_id；引他站 run；事後改 runs/<id>.log | `run-citations`（解析失敗/極性不符/sha 不符） |
| 湊 ID | rq-ledger 重複 rq_id；未知 RQ-99 列；tasks.md 重複 task id；claim 引不存在 task | `rq-ledger`、`plan-package`（parseTasks 拒重複） |
| 繞 schema | 接受後改 artifact（仍 schema-valid）；走私欄位；工件檔塞 JSON 外雜訊 | `artifacts`（hash 不符/strict additionalProperties/嚴格 JSON.parse 整檔） |

既有三件（偽造 decision HMAC、改史斷鏈、worktree 動 gate 路徑）保留不動。

## 架構決定

- `driver/gates/`：每 gate 一檔，純函數吃 **evidence pack**（`pack.mjs` 統一載入：已驗鏈事件、工件 JSON、runs 索引、story、openspec 樹），回 `{gate, ok, checks:[{id, pass, detail}]}`。
- 雙模式同一電池：站邊界內聯（live，machine 接線）＋ `onw audit <id>`（離線，吃 evidence 目錄）。
- **P6 在 land 事件前跑全電池自稽**——落地前的最後一道，與人類事後 `onw audit` 用同一套程式。
- gate 程式永遠從主樹載入（§6.3 不變）；agent 可呼叫面不存在這些檢查。

## B1 驗收對映（藍圖 §14）

- fixtures 全綠（含上表對抗組）→ driver-tests。
- 「同一 CR 重放、gate 裁決與 B0 人工抽查一致」→ `onw audit add-task-priority` 對 B0 保留證據跑全電池，
  裁決應全 PASS（B0 人工抽查結論）；任何 FAIL 即電池誤殺，修到一致。
