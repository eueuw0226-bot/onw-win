# 三軌風險模型 {#risk-model}

ONW2 的差異化資產：風險評分驅動貫穿全管線的 S/M/L 軌，而非僅第六 phase 的 gate。
軌道決定儀式（工件圖、窗數、人工 gate）。

## 評分 {#scoring}

`risk.json = f(機器推導輸入)`——純函數，承重輸入皆機器推導、非代理自評：變更檔數與
feature/契約 blast radius 由 driver 從 existence-verified 的影響圖 `entries[]` 親數，
保護路徑由路徑×policy glob 判定，實際規模由 P4 git diff 親算。僅 `predicted_diff_lines`、
`tests_planned`、範圍化基線信任判斷仍為代理估計——刻意以「P4 實際 diff 復判＋單調升軌」
兜底，絕不採信以把 run 講低一軌（B3 grill R1）。每個觸發的權重產生可稽核的理由。權重與
門檻在 `policy.json`（被 pin、可校準）。分數按門檻對映到軌道（預設 M≥3、L≥7）。

## 評分輸入 {#scoring-inputs}

- 變更檔數與特徵/契約面數——由 driver 從影響圖 `entries[]` 親數（非代理的 `risk_inputs`
  摘要）；預測（P2）與實際（P4 git）diff 行數/檔數；計畫測試數；範圍化基線信任與 blocking
  信任缺口；blocking 探勘缺口；package task/delta 數。
- **程序訊號（自修 churn）**：P4 checkpoint 紅燈與 P5→P4 bounce 餵入施工後裁判——churn
  到綠的變更，比同尺寸一次過的更危險。`openspec validate` 與驗鏈在此**不是**軟輸入；
  ONW2 把它們做成硬閘（validate 失敗在 P3 中止；鏈破為 T4），比風險權重嚴格得多。

## 軌道 {#tracks}

- **S**（小）：slim 工件圖（無 design.md）、merged P1+P2 窗、4 窗、grill-lite 求證、
  0 人工 gate。
- **M**（中）：完整包、5 窗、完整求證、0 人工 gate。
- **L**（大）：完整包＋唯一常設人工核准 gate（P3 後）、5 窗。任何保護路徑命中強制至少 L。

## 三個決策點 {#three-point}

軌道恰判三次且只升：
1. **P2 初判**——由影響圖（首次鎖定）。
2. **P3 package 復判**——由 task/delta 數（P2 估計看不到的規模）。
3. **P4 實際 diff 裁判**——由真實 diff 加自修 churn。

## 單調性 {#monotonic}

軌道轉換必須是升級或不變；降級是 tamper 訊號，被稽核電池駁回（`track-only-upgrades`）。
任一點升入 L 都在落地前觸發 L 核准 gate。

## OpenSpec profiles {#profiles}

軌道選擇 OpenSpec 工件 profile：S 用 slim profile（proposal＋tasks＋spec deltas、無
design.md；driver 在 S 拒收肥包）；M/L 用標準 profile（加 design.md）。profile 執行是
站 gate、非建議。

## 保護路徑 {#protected-paths}

被 `policy.risk_protected_paths` 命中的路徑強制軌道至少 L，且一旦出現在 worktree 即
**立即停跑**（T2）——在任何 checkpoint 之前，而非 P4 末復判。
