# 信任架構 {#trust}

信任模型是 tamper-evident、非 tamper-proof（`honest-boundary`）。它立基於單寫者雜湊鏈、
代理無法跨越的進程/工作樹邊界，以及持續重驗的完整性 pin。

## Recorder {#recorder}

內建於 driver（非代理呼叫的腳本）：它 spawn 一個指令、把完整輸出落
`evidence/<id>/runs/<run_id>.log`、並附加帳本 `run` 事件 `{run_id, station, label,
argv, cwd, exit_code, duration_ms, output_sha256, ts}`。規則反轉：**任何 PASS 主張無
run_id 即 FAIL。** 代理自跑的測試是開發迴圈、絕非證據。

## 單鏈帳本 {#ledger}

- 封閉事件型枚舉：`pin / station_start / artifact_accept / run / window / claim /
  verdict / risk / track / pause / decision / land`。每事件為 `{seq, prev_hash,
  payload_sha256}`；鏈為 `sha256(prev_hash ‖ canonical_json)`。改任何歷史事件即廢其後
  全鏈。
- driver 是**唯一**寫入者；人工決策只經 `onw decide`（TTY）入帳。HMAC 鑰匙置於**倉外**
  （鑰匙倉、env 可覆寫）——比藍圖僅要求的裸雜湊鏈更強。
- 引用為對 schema 枚舉的 exact-match ID；子字串比對與 prose regex 從架構上不存在。

## Worktree 隔離 {#worktree}

- P4 在 `change/<id>` worktree 施工；**gate 與 recorder 的程式永遠從主樹載入執行**——
  worktree 內容只是被檢查的資料，故在 worktree 內改 gate 腳本毫無作用。
- driver 親算 diff（`git diff`）；不存在自報髒檔清單。
- diff 觸及 `one-n-workflow/**`、evidence 或帳本 → T4；保護路徑 → T2。落地才 merge；
  放棄則丟整個 worktree（原子回滾、主樹零污染）。driver 每 task commit 一次，故 git 歷史
  成為第二審計面。

## 完整性釘住 {#pin}

P0 把 `one-n-workflow/` 的 tree-hash（gates、policy.json、schemas、briefs；排除
evidence/、.claude/、legacy/）記為帳本首事件。它在**每次 spawn 與每次 gate 執行前**重驗
（per-spawn 紀律，比藍圖的 per-gate 要求更強）；不符為 `ONW_PIN_DRIFT` → T4。這是在無 OS
沙箱的 adapter 下跑 P4 的前提。

## 誠實邊界 {#honest-boundary}

單機檔案系統做不到 tamper-PROOF。以上是 tamper-EVIDENT 加進程/工作樹邊界。需要密碼學級
保證時的升級路徑是 Sigstore / in-toto 三聯署，明確在 ONW2 範圍外。首事件 pin 上的協議
版本化讓稽核電池跳過舊證據時代無法滿足的檢查——明示（◌）、絕不靜默。
