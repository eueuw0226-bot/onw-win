# Context 架構與工件經濟 {#context-economy}

Lean context 是品質手段、不只省錢：相關上下文超 ~50K tokens 即見品質衰退。driver 配給
每個窗看到的東西。

## 窗 {#windows}

每站 spawn 全新代理會話。無發現式載入（不掃 `.agents/`）。driver 以固定序注入：站 brief
（≤120 行：角色、輸出 schema、Forbidden、完成判準）、配給的 manifest、run-state 摘要。

## 注入與 manifest {#injection-manifest}

manifest 是 driver 注入的 allow-list——這窗被配給了什麼。每個窗事件記錄其 manifest，使
allow-list 可稽核。聚合超讀訊號是 `budget_exceeded`（總輸入逾預算）；逐檔超讀歸因需 codex
CLI 未提供的 adapter 檔讀事件，誠實延後、非靜默丟棄。

## Digest 交接 {#digest-handoff}

每站收尾產 ≤150 行 JSON digest（決策、指標、開放項、風險旗標）。下游收 digest、不收全文。
land-report 渲染每站 digest 軌跡供人稽核（digest 有了讀者）。

## Lean 投影 {#lean-projection}

P3 與全新 P4 會話被注入 system-spec ⋈ impact-map 的確定性**投影**（每 RQ 接其影響條目：
statement、acceptance、story 引句、檔案+動作、契約、測試）——非原始全 JSON。它丟掉包裝雜訊
與逐檔理據；實測約少 80% 行。它是指標、非牆：全文工件仍可在磁碟讀取。

## 盲驗窗 {#blind-window}

P5 的輸入刻意排除所有 builder 敘事（評分者/被評者分離）。其注入確定性預算化至 ≤400 行：
story 引句與 plan/implemented 摘要的 dossier 取代全文工件，deltas 其次，diff 以截斷指標
吸收餘額。

## KV-cache 紀律 {#kv-cache}

注入順序固定（brief → manifest → state）、append-only、確定性序列化——保住 prompt 快取。
tasks.md recitation 常駐 builder 窗尾；失敗 checkpoint 摘要保留、不清除。

## 工件經濟 {#artifact-economy}

機器狀態為 JSON 單源加 schema 驗證；OpenSpec 層保持 MD（不建平行橋接物）；人讀 MD 恰三處
按需渲染。MD/JSON 雙生子在 live 樹為零。每變更代理親寫工件 ≈ 12（從 ~24 降）。

## JSON 單源 {#json-single-source}

所有機器狀態對 `schemas/` 驗證。MD 內嵌 YAML 加 regex 解析從架構上不存在（合規 99.7–99.9%
vs 無約束解析失敗 8–15%）。

## rq-ledger {#rq-ledger}

單一 `rq-ledger.json` 承載每 RQ 生命週期 `{rq_id, user_story_quote, openspec_refs,
plan{delta, task_ids, test_refs}, implemented{checkpoint_run_ids, files},
verified{verdict, run_ids, confidence}, grill{alignment, evidence}, deferral|null}`。
它取代四份舊表；gate 檢查單檔內部一致性加 run_id 抽驗。

## 按需渲染 {#render-on-demand}

人讀 MD 只存在於：pause-report、L 核准簡報、land-report——皆腳本渲染、絕非 LLM 寫，由權威
JSON 生成。
