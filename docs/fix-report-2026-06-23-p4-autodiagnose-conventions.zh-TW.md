# 框架修復報告 — P4 早診斷 + Convention 迭代閘

- **日期**：2026-06-23
- **分支**：`feat/p0-code-graph`
- **commit**：`5426a79`（6 檔，+162 / −13）
- **依據**：2026-06-22 RMS pilot（`us-035-notification-delete`）的卡關盤點

---

## 1. 背景：上一輪卡在哪

0622 那輪 RMS run 最終成功落地,但在 **P4 出現一次可完全避免的 T1 暫停**：

- 前端 7 條測試紅,連續 3 次零前進 → 撞 `checkpoint_consecutive_red=3` → 暫停等人工。
- 根因兩類,**都是 stack 慣例、規格無法表達**：
  1. **5 條** = Antd 兩字 CJK 按鈕 `autoInsertSpace` 插空格,`getByRole({name:'確認'})` 因無障礙名變「確 認」而找不到。
  2. **2 條** = builder 自寫測試查詢過寬(`getByText(/通知|未讀/)` 命中多元素)。
- 代價:3 個紅 checkpoint + 1 個診斷窗(**1.54M tokens**)+ 1 次人工暫停。

兩個問題本應被 conventions channel 預防(它的招牌範例就是 autoInsertSpace),但當時 `conventions.path` 是 `null` —— 通道機制完工卻**沒填內容、沒接線**。而診斷只在撞滿配額(連續 3 紅)才觸發,等於**先盲目燒兩個大窗才求救**。

---

## 2. 本次修了什麼（兩個相連的改良）

### 2.1 早診斷 + 自動重試一次（driver 行為）

把「撞滿配額才診斷」改成「**第一次零前進紅就診斷,並自動重試一次**」：

- 落點:`driver/stations/p4-build.mjs` 的 `bumpRed()`。
- 新增**純函式 `planRed()`**(可單元測試)決定每個零前進紅的去向:
  - `auto` —— 還在 `auto_diagnose_before_pause` 額度內 → 跑唯讀診斷、hint 注入、**自動重試,不暫停**。
  - `pause` —— 自動額度用完仍紅,或撞 consecutive/total 配額 → T1 暫停,**並顯示「已自動診斷過、retry 仍紅」**,人改給不同根因。
  - `continue` —— 自動關閉(額度 0)且配額未到 → 舊版盲目重試。
- **天生跳過 TDD 紅腿**:test-first（`expected_fail`)與 forward-progress（`progress`)都會重設紅串、**不進 bumpRed**,所以 `auto` 永遠不會打在「測試先行該紅」的那次上。
- 新 config `quotas.auto_diagnose_before_pause`(預設 1);設 **0 = 與舊版逐字相同**(向後相容)。
- 新 state `build.last_auto_hint`(供暫停升級時顯示已試過的診斷)。

**效果**:同類卡關從「3 盲目紅 + 暫停」變「1 紅 → 自動診斷重試 → 過了就過,沒過才叫人」,省掉最肥的重試窗,並把人工留給「連診斷都解不了」的情況。

### 2.2 Convention 通道接線 + Pilot 收尾採集（迭代閘）

通道程式本就完工,本次**接線 + 填內容 + 教會 Pilot 維護**：

- **接線**:`policy.json` → `conventions.path = "{ow}/onw-conventions.md"`。
  - 用 `{ow}`(框架資料夾內)而非 `{repo}`,因為測試模型是「每次重裝乾淨框架進全新 RMS 分支」—— 放框架內,**檔案就跟著重裝自動帶進 RMS**,維護者只需顧乾淨框架那一份。
- **填內容**:新檔 `onw-conventions.md`,把 0622 卡死的兩條 quirk 寫成權威規則,分兩區:
  - **Stack 通用**(Antd autoInsertSpace、icon-only aria-label、RTL 查詢要窄)—— 任何同 stack 專案可複用。
  - **專案專屬**(留白待長)。
- **Pilot 協定**:`PILOT.md` 新增 **§10**。每次 run 收尾(無論落地或中止),Pilot 會:
  1. 從手上已有的診斷(T1 hint、`p4-diagnose-*` 窗)挑出**新** quirk;
  2. 比對現有 convention 檔去重、用**品質閘**過濾(只收「未來同 stack 還會再撞的框架/測試慣例」,排除一次性邏輯 bug);
  3. **問使用者**要不要記錄;
  4. 是 → 給一段**可直接複製、已歸到正確區塊**的 markdown,使用者貼進自己維護的乾淨框架版本。
- **不碰被保護檔**:`onw-conventions.md` 在 `{ow}` 屬框架 surface、納入 P0 tree-hash pin,driver/Pilot **絕不在 run 中寫它**(避開 T4 竄改)。回寫一律「Pilot 提議 → 人在 run 之間手動貼」。

---

## 3. 形成的三層棘輪

```
Layer 0  onw-conventions.md      已知 quirk 第一次就寫對（autoInsertSpace 已是種子條目）
Layer 1  早診斷 + 自動重試        沒收錄的新 quirk，第一次零前進就自動診斷重試
Layer 2  Pilot §10 收尾採集       確認過的新 quirk，問人後給可貼回 Layer 0 的內容
```

下次開乾淨 RMS 分支重裝重跑:autoInsertSpace 那串 T1 **不該再發生**;真冒出新問題,Layer 1 自動接住,Layer 2 收尾再問是否沉澱。

---

## 4. 驗證

- `gates`（含新 `planRed` 路由測試 + 既有 `loadConventions` 測試）+ `tamper`（框架 pin,新檔已納入)：**37/37 綠**。
- `planRed` 對「預設 1 / 較大額度 / legacy 0 / total 上限」四種情境皆有斷言。
- **回歸對照**:把改動 stash 掉跑 baseline,`machine-dry` 失敗集合與改動後**完全一致**(6/6 同樣卡在 P1「無 LLM adapter → frame 產不出 JSON」的既有環境問題)→ 證明本次改動**零新增失敗**。那批 dry-suite 紅是測試環境缺 adapter 的既有基線,與本次無關。

---

## 5. 刻意未做（範圍外 / 延後）

- **自動回寫 convention 檔**:評估後**捨棄**。理由:① 目標檔被 pin/保護,run 中不能寫;② RMS 用完即丟,寫進去也留不住。改用 Pilot 收尾提議 + 人工貼回,更乾淨、更可控,且零程式。
- **預算重新校準**（盤點第 2 項）:0622 有 13/17 窗破表,500K 預設預算形同虛設。**未動**,待後續。
- **P2 探勘 code-graph 注入 A/B 量測**、**e2e advisory 噪音**：未動,待後續。

---

## 6. 如何驗收下一輪

1. 開一個全新、未跑過變更的 RMS 分支。
2. 把這版乾淨框架(含 `onw-conventions.md`)複製/重裝進去,確認 `policy.json` 的 `conventions.path` 已是 `{ow}/onw-conventions.md`。
3. 用**同一份規格書**重跑。預期:
   - P4 不再因 autoInsertSpace / RTL 查詢過寬卡關(Layer 0 生效);
   - 若有新 quirk,第一次零前進就自動診斷重試(Layer 1);
   - 收尾時 Pilot 會問你要不要把新發現記進 convention(Layer 2)。

---

*~45% 已接受的 agent PR 仍需後續修正 —— 全自動 ≠ 免抽查。建議重跑後仍人工複看最終 diff。*
