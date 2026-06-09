# 目標數字與校準 {#targets}

目標自 B0 起成為真實量測（driver 原生 metrics）。標 *provisional* 的數字源自單一真實 run
（B0）、尚非定版。

## 目標表 {#target-table}

| 指標 | 目標 | 狀態 |
| --- | --- | --- |
| 常設人工 gate | 0（S/M）／1（L） | 達成 |
| 每變更 LLM 窗 | 4（S）／5（M/L） | 達成（站窗；P4 session resume 是另一額度軸） |
| 每變更代理親寫工件 | ≤12 | 貼線；pilot 時複核 |
| 求證站注入 | ≤400 行 | 達成（預算化、測試鎖定） |
| 每窗 driver 注入上下文 | ≤~15K tokens *(provisional)* | 可控；B0 P1＝13K 純注入 |
| 觀測單窗總 input | 記錄、不硬上限 | adapter＋agent 自讀主導；B0 P3＝468K @ 92% cached（~37K 未快取） |
| 「passed」證據形態 | 100% run_id 背書 | 達成 |
| 帳本防護 | 對抗 fixtures 全抓 | 達成 |
| 恢復成本 | ≤100 行 run-state | 達成 |
| 度量取得 | driver 原生、自動 | 達成 |

## 校準狀態 {#calibration-status}

藍圖單一「≤50K tokens／窗」目標重新定義（D3）：50K context-rot 意圖對映*相關未快取上下文*，
由 lean 投影維持其小。原始單窗 input 由 adapter 主導（高快取率）、記錄而非硬上限。
`policy.json` 的 `default_input_tokens` 是軟超讀警報（`budget_exceeded`）、非硬天花板。

**無法**離線校準者（確實需真實 pilot 的多個不同變更）：
- 風險門檻（M≥3／L≥7）——B0 是單一 forced-M 點。
- 程序訊號（churn）權重——B0 zero bounces。
- driver 注入上限的確切值——需注入量分佈。

這些在 pilot 前維持 *provisional*；driver 記錄資料以定版之。

## 掛起的 acceptance {#open-acceptance}

一條 B3 acceptance 依設計掛起：在**真實（非樣本）repo** 上 pilot 落地，並用其 metrics
逐項修訂目標數字。其餘全部已建構、已對藍圖 conformance 稽核、有測試覆蓋（69 driver 測綠；
B0 證據 audit 9/9 含明示 era-skip）。框架已 commit 乾淨；真實 repo 與變更 story 到位時即可
hands-off 跑 pilot。
