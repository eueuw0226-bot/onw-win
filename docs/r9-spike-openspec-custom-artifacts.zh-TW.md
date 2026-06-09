# R9 spike 結論：openspec 自訂 artifact 圖（B1-8）

- 日期：2026-06-07
- 問題（藍圖 §9）：能否把 system-spec / impact-map / rq-ledger 宣告成
  `openspec/schemas/` 自訂 artifacts，用 `openspec status --json` 原生驅動
  站 readiness，砍掉 driver 的自管依賴？
- **結論：不採用。driver 自管維持現狀。**（藍圖原話：「不成立就 driver 自管，
  架構不押注於此」——本 spike 確認能力存在但不值得押。）

## 實測事實（OpenSpec v1.4.1）

能力**存在**且比預期完整：

- `openspec schema init/fork/validate/which`（標記 **experimental**）；
  三層解析：專案 `openspec/schemas/<name>/schema.yaml` → 使用者 XDG → 套件內建。
- schema.yaml 可宣告任意 artifact：`{id, generates(glob), description, template,
  requires[]}`；`requires` 構成 DAG，有環檢測、拓撲排序。
- `openspec status --json --change <id>` 回報每個 artifact 的
  `done|ready|blocked` + `missingDeps[]`——readiness 圖真的能跑。
- 實證：spike 中 fork `spec-driven` 成功產出自訂 schema 並通過
  `schema validate`（事後已清除，不留在 repo）。

## 不採用的四個理由

1. **完成判定 = 檔案存在性，無內容驗證。** ONW2 的工件接受是
   schema 驗證 + sha256 入帳本 + accept 事件（協議 2 後全時不變量）。
   `status --json` 的 done/ready 對信任鏈零增益——它只會說「檔案在」，
   而「檔案在」在我們的威脅模型裡恰恰是最不值錢的事實。
2. **experimental 表面。** 子指令自標 experimental；押注它等於把站
   readiness 的權威交給一個可能改版的外部介面（#863 的教訓是反方向：
   只依賴穩定 CLI 契約）。
3. **split-brain 風險。** ONW2 的 readiness 權威是 run-state + 帳本
   （`onw resume` 的唯一恢復索引）。再引一個 openspec 端的 readiness
   來源，兩者不一致時必須再寫仲裁邏輯——淨複雜度為負。
4. **要省的程式碼不存在。** 七站是線性狀態機（machine.mjs ~140 行），
   不是 artifact DAG；station 順序硬編碼是設計（確定性歸 driver）。
   沒有「driver 自管依賴圖」可砍。

## 保留的火種

- B2 的 S 軌 slim profile（§4 軌道↔artifact 圖對映）**不需要**自訂 schema：
  S 軌裁減的是 OpenSpec 原生 artifacts（design 免產），用內建
  `spec-driven` schema + 站內條件即可。
- 若 B3+ 出現真正非線性的 artifact 圖（多變更編隊、跨 repo），
  屆時 `openspec schema` 可能已脫離 experimental，再評一次。

## 處置

- 藍圖 §9 spike 條目可標結案；driver 不新增任何 openspec schema 依賴。
- spike 過程中產生的 `openspec/schemas/custom-artifacts/` fork 已刪除，
  工作樹乾淨。
