# B3 provisional §15 校準（離線，用既有 metrics；待真實 pilot 定版）

- 日期：2026-06-08。資料源：**B0 add-task-priority**（真 codex M 軌零人工落地，`evidence/.../metrics.json`）＋ B2 add-task-count pilot 記錄（已丟棄 run，數字存 usage doc）。
- 性質：**provisional**。只有 1 個真實 M 軌資料點（B0）＋1 個丟棄 pilot（B2）。**風險門檻與 D2 權重無法用 1 點校準**——那需要真實 pilot 的多個不同尺寸變更。本文只動「可從現有資料誠實推斷」的 §15 措辭。

## B0 實測（單窗 input vs §15「≤50K」）

| 站 | 窗數 | input | cached% | 解讀 |
| --- | --- | --- | --- | --- |
| p1 立規 | 1 | 13.2K | 18% | ✅ 純注入、agent 幾乎沒自讀 → §15 50K 對「driver 注入」成立 |
| p2 測繪 | 1 | 104K | 44% | agent 開始掃碼 |
| p3 立案 | 1 | **468K** | **92%** | D3 元兇；但 92% cached → 未快取 ≈37K |
| p4 施工 | 19 | 49.3M | 96% | session-resume 累積；avg/win 2.6M、未快取 ≈104K/win |
| p5 求證 | 1 | 150K | 72% | 未快取 ≈42K |
| 站窗合計 | **5 站** | — | — | ✅ §15「5(M/L)」對（p4 的 19 是站內 resume/紅燈重試，另一軸） |

人工觸碰 0、bounces 0、landed ⇒ §15「0 常設 gate(S/M)」✅。

## 關鍵發現：§15「單窗 ≤50K」要重新定義（D3）

**50K 是「context-rot 門檻」**（研究§4：相關上下文超 50K 品質衰退）。但 B0 的單窗 raw input 混了三種東西：
1. **driver 注入**（brief＋manifest＋投影）——可控、小（p1=13K 是純注入下限）；
2. **agent 自主讀檔**——隨站任務加重而漲（p2→p3→p4）；
3. **快取重複上下文**——p3 92%、p4 96% 是 cached。

raw 468K 不是「模型要消化的相關上下文」，是 adapter 把快取與自讀全算進 input。**未快取部分**才接近品質訊號：p3 ≈37K、p5 ≈42K——**反而都在 50K 附近或以下**。

### 建議改法（provisional，spec v2 採用、真 pilot 定版）

§15「單窗輸入 ≤50K」**拆兩條**：
- **driver 注入上下文 ≤ ~15K（硬目標、可控）**——brief＋manifest＋lean 投影。D1 投影實測縮 80% 行正是壓這條；B0 p1=13K 證明可達。
- **單窗總 input（觀測、不硬上限）**——adapter＋agent 自讀主導，記錄「未快取 input＋cache 率」當品質訊號。B0：p3 468K@92% cached（≈37K 未快取）。
- context-rot 的 50K 意圖 → 對映「未快取相關上下文」，靠 lean 注入（D1）＋cache 紀律維持。

`policy.json` 現況：`default_input_tokens: 500000` 是 raw input 的**軟警報**（`budget_exceeded`），不是硬上限——對映 B0 p3 468K，當「這窗吃很多」的旗標合理，保留。新增「driver 注入 ≤15K」需先讓 metrics 分離「注入 vs 總量」（D7 已記 prompt_lines/manifest，可推注入量）——列 spec v2 待辦。

## 其餘 §15（B0 證實，非待校準）

| 指標 | 目標 | B0 實測 |
| --- | --- | --- |
| 常設人工 gate | 0(S/M) | ✅ 0 |
| LLM 窗/變更 | 5(M/L) | ✅ 5 站窗 |
| passed 證據 | 100% run_id | ✅ |
| 恢復成本 | ≤100 行 | ✅（schema 2） |
| 度量取得 | 原生自動 | ✅（本檔即證據） |

## 明確無法離線校準（需真實 pilot）

- **風險門檻 M≥3／L≥7**：B0 是 forced-M 單點，無法定 S/M/L 邊界。
- **D2 churn 權重**（`prove_bounce:2` 等）：B0 bounces=0，零觸發資料。
- **D3 注入上限的確切數**（15K? 20K?）：需多個真變更的注入量分佈。
- **agent 工件/變更 ≤12 是否貼線**：需真 pilot 數工件。

⇒ 這些在 spec v2 標 **provisional / 待真實 pilot 定版**，不假裝已校準。
