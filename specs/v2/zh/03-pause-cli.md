# 暫停模型與 CLI {#pause-model}

暫停是可恢復的 checkpoint、非掛起的進程：狀態落磁碟，任何暫停經 `onw resume` /
`onw decide` 重入。暫停與站別無關，由 runtime 政策驅動。

## 五觸發 {#triggers}

| # | 觸發 | 何時 |
| --- | --- | --- |
| T1 | 硬 gate／checkpoint 失敗且自修額度耗盡 | 連續 3、累計 10（可校準） |
| T2 | L 軌常設核准；或中途升入 L；或保護路徑出現在 diff | 即停 |
| T3 | blocking open question（意圖無法安全解讀） | 即停 |
| T4 | 驗鏈失敗、tree-hash 不符、worktree 動到 `one-n-workflow/**` 或 evidence | 即停＋tamper-suspect |
| T5 | 語意評審信心 < 門檻，或不一致的求證 verdict | 預設 0.8；永不低信心放行 |

每個暫停與解決它的決策都帶結構化 `pause_kind` / `kind`；稽核電池精確匹配（step-boundary
核准無法滿足常設 L gate）。

## onw CLI {#cli}

| 指令 | 做什麼 |
| --- | --- |
| `onw start <id> --story <file> [--mode step]` | 起跑 |
| `onw status [<id>]` | 渲染 run-state（≤100 行恢復索引） |
| `onw decide <id>` | **TTY 互動決策通道**——人工決策進帳本的唯一入口，與代理工具面物理分離 |
| `onw resume <id>` | 從 run-state checkpoint 續跑（崩潰、kill、暫停皆同一入口） |
| `onw render <id> <artifact>` | 按需把 JSON 渲染成人讀 MD |
| `onw verify-chain <id>` | 離線驗鏈（audit） |
| `onw audit <id>` | 對記錄證據離線跑完整 gate 電池 |

## 暫停產物 {#pause-report}

暫停產生 `pause-report.md`（≤150 行、腳本渲染、絕非 LLM 寫）：站別、觸發、證據指標
（run_id／事件 seq）、選項、恢復指令。它是恰三處人讀 MD 渲染點之一（另為 L 核准簡報與
land-report）。

## Step 模式 {#step-mode}

`--mode step` 在每站邊界暫停問人——回滾姿態，等價舊人工流程的自動化殼。任一階段出問題時
永遠可用。
