# 七站 {#stations}

管線恰為七站，由 driver 依序執行。P0 與 P6 是純 driver（不開 LLM 窗）。其餘各開一個
短命窗（P2 可另開唯讀探勘窗；P4 可 resume 其 session）。

## 契約形狀 {#contract-shape}

下列每站陳述：**In**（消費什麼）、**Out**（產出工件）、**Invariants**（成功時什麼必須
成立）、**Fail**（失敗路徑與其觸發）。無法滿足不變量的站，要嘛在額度內 bounce、要嘛在
某觸發暫停（`03-pause-cli`）；它**絕不**在不變量破損下落地。

## P0 接地 {#p0}

- **In**：change-id、story 檔。**Out**：完整性 pin（框架 tree-hash＋specs 基線）、
  preflight 探針、凍結的綠基線 run、window-plan。
- **Invariants**：框架 tree-hash 必須是帳本首事件；基線全套件必須綠（每個後續 PASS→PASS
  的 PASS 半）；openspec workspace 必須存在（driver 自舉）。
- **Fail**：紅基線 → T1；缺 story／openspec init 失敗 → T3。

## P1 立規 {#p1}

- **In**：story、可選 brownfield 基線（`specs/spec-index.md`、freeze-scope）。
  **Out**：`system-spec.json`（RQ 帶逐字 `user_story_quote`、acceptance、non-goals、
  open questions）。
- **Invariants**：每個 RQ 的 `user_story_quote` 必須是 story 的逐字子字串；工件必須通過
  其 schema。
- **Fail**：blocking open question → T3。merged（S）拓撲下 P1 在一窗回傳 `system_spec`
  與 `impact_map` 兩者。

## P2 測繪 {#p2}

- **In**：system-spec、基線。**Out**：`impact-map.json`（每 RQ 的檔案、契約、特徵、測試、
  test-infra、風險輸入、範圍化基線信任）；`risk.json`；鎖定的軌道；可選
  `explorer-reports.json`。
- **Invariants**：軌道在此首次鎖定（由影響圖）；唯讀探勘窗遵守 K6 契約（≤2K 回傳、
  evidence metadata）。
- **Fail**：blocking 信任/探勘缺口抬升風險；影響面中的保護路徑強制至少 L。

## P3 立案 {#p3}

- **In**：system-spec ⋈ impact-map 的 lean 投影（`05-context-artifacts`）。
  **Out**：OpenSpec 變更包（proposal、tasks、spec deltas；design.md 僅 M/L）；
  plan-handoff 帶 RQ→task→test 對映；rq-ledger 列。
- **Invariants**：`openspec validate --strict` 必須過；tasks 必須通過 task 文法、
  test-first；軌道由 package 規模復判（第二決策點）且只升。
- **Fail**：有 RQ 未規劃且未延後 → 站失敗。在 L（或升入 L）時，P3 渲染 ≤200 行核准簡報
  並在 T2 暫停——唯一的常設人工 gate。

## P4 施工 {#p4}

- **In**：lean 投影、tasks recitation。**Out**：`change/<id>` git worktree 內的實作
  diff；每 task 的 driver commit；FAIL→PASS run 對。
- **Invariants**：gate 與 recorder 從**主樹**執行；driver 親算 diff（絕非自報髒檔清單）；
  每 task 的完成由綠 checkpoint run_id 背書；`[chore]` 可為 no-op，impl/test/spec 必須
  改檔；風險以實際 diff 加自修 churn 復判（第三決策點、只升）。
- **Fail**：保護路徑出現在 worktree → 立即 T2；checkpoint 額度耗盡 → T1；反覆 `blocked`
  → T3；觸及 `one-n-workflow/**`／evidence／帳本 → T4。

## P5 求證 {#p5}

- **In**：預算化盲驗 dossier（story 引句、spec deltas、driver 親算 diff、run 索引）——
  刻意**無 builder 敘事**。**Out**：`prove-report.json`（每 RQ 的二元子檢查、verdict、
  信心、code-vs-story grill）。
- **Invariants**：確定性半（全套件重跑、FAIL→PASS 齊備、`openspec validate`、驗鏈）歸
  driver；prover 只判語意；每 RQ 必須帶 ≥1 客觀 `binary_checks`；`pass` 但有子檢查 fail
  即不一致、強制 T5；M/L 上缺 FAIL→PASS 對則站失敗。
- **Fail**：信心低於門檻或不一致的 pass → T5（永不低信心放行）；驗證為失敗的 RQ → 額度內
  bounce 回 P4。

## P6 收檔 {#p6}

- **In**：已驗證的 diff。**Out**：merge commit、主樹終跑全套件、openspec archive、重新
  生成的 `specs/spec-index.md`＋freeze 記錄、`metrics.json`、`land-report.md`、封鏈。
- **Invariants**：不可逆 merge 前必須通過完整自稽電池；worktree 必須完全 commit；落地 diff
  必須與 P5 判過的 diff 逐位元相同（prove-what-you-land）；基線真相滾動前進（spec-index＋
  freeze 重新生成）。
- **Fail**：自稽失敗／求證後 diff 漂移 → T4；merge 衝突或終跑紅 → T1。

## 跨站不變量 {#cross-station-invariants}

1. 每個 PASS 主張引用 driver 記錄的 run_id，否則 FAIL。
2. 框架 pin 在每次 spawn 與每次 gate 執行前重驗；drift → T4。
3. 軌道只升（S→M→L）、絕不降級，貫穿三個決策點。
4. 每站後狀態落磁碟；`onw resume` 由 ≤100 行 run-state 加帳本重建。
