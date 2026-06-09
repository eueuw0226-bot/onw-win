# ONW2 — 正式規格 v2 {#overview}

本文件是 one-n-workflow 2.0（ONW2）的**規範性、as-built 規格**：一套確定性、
brownfield、規格驅動的開發工作流，在信任架構下驅動 LLM 代理。它取代舊的 `phase0-7`
草稿（現置於 `specs/legacy/`）。藍圖 `docs/onw2-blueprint.zh-TW.md` 仍是設計理據；
本文件陳述「什麼必須成立」。

## 狀態 {#status}

- as-built 至 B3 階段①（框架硬化）＋藍圖 conformance 稽核。
- 標 *provisional* 的數字僅以單一真實 run（B0）校準，尚非定版；見 `07-targets`。
- 一條 acceptance 依設計仍掛起：在**真實（非樣本）repo** 上跑 pilot。其餘全部已建構並有測試覆蓋。

## 定位 {#positioning}

ONW2 把一條變更 story 經七站變成已落地、已稽核的變更。一個確定性 Node driver 持有
所有控制流、排程、重試、風險裁決與證據帳本。LLM 窗短命，只做需要判斷力的事：立規、
影響推理、立案、施工、盲驗。對話永遠不是權威——檔案才是。

## 設計信條 {#creeds}

1. **自報不可信，只信重跑。** 每個 PASS 主張都由 driver 記錄的 run_id 背書，否則 FAIL。
2. **評分面與執行面分離。** gate、帳本、政策在 driver 進程內；執行代理的可寫面碰不到。
3. **確定性歸 driver，判斷力歸 LLM。** 排程、重試額度、風險裁決、帳本皆為程式；
   LLM 只做規格化、推理、寫碼、評審。
4. **窗短命、檔長壽。** 每站新窗；狀態恆在磁碟；交接是 ≤150 行 digest。
5. **風險定軌，軌道只升不降。** 風險評分驅動永不降級的 S/M/L 軌。
6. **預設續行，例外暫停。** 暫停僅由 T1–T5 觸發，且是可恢復的 checkpoint、非掛起的進程。
7. **Delta-spec，絕不 spec 整個遺留系統。** 每變更只動自己的規格切片；全量基線靠
   spec-freeze 漸進累積。

## 七站總覽 {#map}

```
P0 接地 → P1 立規 → P2 測繪 → P3 立案 → P4 施工 → P5 求證 → P6 收檔
(driver)  (窗)      (窗+探勘)  (窗)      (窗、     (盲驗     (driver)
                                         worktree)  新窗)
```

人工觸碰：**S/M 軌 0 常設 gate**、**L 軌 1**（P3 後、P4 前）。落地後有 land-report
供人非同步抽查。

## 規格慣例 {#conventions}

- MUST / MUST NOT / SHALL 為規範性要求；SHOULD 為強預設。
- 每個標題帶穩定 `{#anchor}`。`specs/v2/zh/` 的 zh 鏡像使用**完全相同的 anchor 序列**；
  `scripts/check-spec-parity.mjs` 強制之（G11）。prose 可譯、結構不可漂。
