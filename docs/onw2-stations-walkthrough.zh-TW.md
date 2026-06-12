# ONW2 逐站運作詳解（怎麼運作 · 碰了什麼 · 驗得了什麼）

> 產製日期：2026-06-10　·　基準：`main` @ 7ee7907
> 這份文件用「**讀內容 / 算指紋 / 只探存在 / 跑指令**」的區分，逐站說明每一階段**實際對你的目標專案做了什麼**，
> 以及每一站的**信任邊界**（driver 驗得了什麼、驗不了什麼）。
> 搭配 [`onw2-inventory-audit.zh-TW.md`](./onw2-inventory-audit.zh-TW.md)（清單式 In/Out/gate 表）一起看。

> **⚠️ 已過時快照（保留作歷史）**：本文件是 `main @ 7ee7907` 當時的逐站盤點。其後 `project.test` 已改為 **fast 行為套件**（tsc + jest + vitest），**縫 C 已關閉**、doc/spec-only RQ 已豁免 FAIL→PASS（`spec_only`）。下文凡寫「tsc-only／綠基線＝能編譯／三道縫含 C」者皆為當時狀態。現況請見 `README.md`、`PILOT.md`、`docs/onw2-troubleshooting.zh-TW.md`。

---

## 先建立兩個基本觀念

### 觀念一：場上只有兩種角色

| 角色 | 是誰 | 能做什麼 | 信任地位 |
| --- | --- | --- | --- |
| **driver（指揮者）** | `driver/machine.mjs` 帶動的純程式 | 跑指令、算 hash、查 git、落盤、判 gate、commit | **真相來源**：只有 driver 親手記錄的才算證據 |
| **LLM 窗（短命代理）** | P1–P5 各開的 codex/claude 窗 | 讀檔、想、回一段 JSON 當「最後訊息」 | **不被信任**：它說的都要 driver 復驗；它**碰不到帳本、evidence、gate** |

口訣：**「代理提議，driver 處置」**。LLM 窗連工件都不能自己寫進磁碟——它把 JSON 當最後一則訊息回傳，由 **driver 落盤**（例：`p1-frame.mjs:63`）。

### 觀念二：三種沙盒權限（窗能動什麼）

| 沙盒 | 哪些站 | 能寫嗎 |
| --- | --- | --- |
| **read-only** | P1 立規、P2 測繪、P5 求證 | 完全不能寫，只能讀 |
| **workspace-write（主樹）** | P3 立案 | 只能寫 `openspec/**`，越界 driver 還原 |
| **workspace-write（worktree）** | P4 施工 | 只能寫隔離 worktree 內白名單，碰主樹/保護路徑即停 |

> 每次開窗前、每次 gate 執行前，driver 都會**重驗框架 tree-hash**（`machine.mjs:34`、`util.mjs:147`）；
> 框架（gate/policy/schemas/briefs）若被動過 → **T4 竄改**，絕不在飄移的框架上再產一筆證據。

---

## P0 接地 ── `driver/stations/p0-ground.mjs`（純 driver，**不開窗**）

**一句話**：在動你的專案之前，先確認底盤可信、把基準凍結起來。

**誰在做**：全程 driver，沒有 LLM。

**它對你的專案實際碰了什麼**——重點是：**P0 不讀你的原始碼內容**。

| 動作 | 碰了什麼 | 性質 |
| --- | --- | --- |
| 啟動把關（在 P0 前，`bin/onw.mjs:80,84`） | story 檔存在；`git status --porcelain` 必須乾淨 | 探存在 / 查 git |
| 完整性 pin（`:18-27`） | `treeHash` 對 `one-n-workflow/` 框架、`specs/` 目錄各算一個 SHA256（`util.mjs:130-140` 逐檔讀位元組算雜湊） | **算指紋**（防竄改），不解析內容 |
| 探針（`:29-34`） | `existsSync`：story 檔、`specs/onw-baseline/spec-index.md`、`openspec/` | 只探存在 |
| 拓撲預判（`:49-62`） | `readTextOr(story).split("\n").length` —— 數 story **行數**（≤30 走 merged） | 只讀 story 行數 |
| openspec bootstrap（`:64-86`） | 沒有 `openspec/` 就跑 `openspec init` | 跑指令 |
| 凍結綠基線（`:90-118`） | 在 repoRoot 跑 `policy.project.test`、記 `git rev-parse HEAD`（`:127-130`） | 跑指令 + 記 sha |

**產出**：`one-n-workflow` 與 `specs-baseline` 兩個 pin、`preflight.json`、凍結的綠基線 run、`window_plan`。

**把哪些關**：紅基線 → **T1**；缺 story / openspec init 失敗 → **T3**。

**信任邊界（關鍵）**：P0 對你專案的全部認知 = **「能編譯 + HEAD sha + 幾個檔存在 + specs 指紋」**。
那個 `specs/` 指紋只是「跑程中這目錄有沒有被動過」，**從不比對「specs 內容 vs 你的 code」**。
所以——**P0 沒有任何「現況 code 是否仍符合既有規格書」的能力**，它把「測試綠」當成底盤可信的唯一證據。

> ⚠️ **（已過時，見頂部 banner）** 此盤點當時 `policy.json` 的測試指令是 `tsc --noEmit`，故「綠基線」當時＝「能編譯」。**現已改為 fast 行為套件，綠＝編譯＋斷言通過。**

---

## P1 立規 ── `driver/stations/p1-frame.mjs`（LLM 窗，**read-only**）

**一句話**：把你的 user story 變成結構化的需求規格（每條需求帶逐字引句與驗收標準）。

**誰在做**：LLM 窗想，**driver 落盤**（窗零寫入面）。

**它讀了什麼**：
- **完整 story 檔**（`fileEntry`，`storyFiles:200-207`）。
- 可選的 brownfield 基線檔 `spec-index.md`、`freeze-scope-latest.json`——當**軟 context**（有就附，沒有就算了）。
- merged 拓撲時，額外附 `git ls-files` 追蹤檔清單（`:115`）。

**它讀你的 code 嗎**：
- **split 的純 frame 窗：不讀 code**——只看 story + 基線檔，把需求框出來。
- **merged 窗：會讀 code**（因為它兼做 P2 的 map）。

**產出**：`system-spec.json`（每 RQ：`statement`、逐字 `user_story_quote`、`acceptance[]`、`kind`；`open_questions`、`non_goals`），並**種下** `rq-ledger.json`（每 RQ 一列，plan/implemented/verified/grill 全 `pending`，`:246-261`）。

**driver 把哪些關**（`checkSystemSpec:210-225`）：schema 合法、`change_id` 相符、**每條 `user_story_quote` 是 story 的逐字子字串**（正規化空白後 `includes`，`:213-218`，G14 防杜撰）、assumable 開放問題必帶假設；blocking 問題 → **T3**。

**信任邊界**：driver 能驗「引句**確實出自** story」，但**驗不了「RQ 是否完整涵蓋 story 的意圖」**。
換句話說——LLM 漏掉一條需求、或把驗收標準寫得很空，driver 不會知道（它只檢查「有寫」與「引句為真」）。需求的**完整性與品質**是 LLM 自由心證。

---

## P2 測繪 ── `driver/stations/p2-map.mjs`（LLM 窗 **read-only** + driver 確定性尾段）

**一句話**：把每條需求追蹤到你 codebase 的實際檔案/契約/測試，並算風險、**鎖定軌道**。

**誰在做**：LLM 窗追蹤（read-only）＋ driver 跑風險/軌道/digest。merged 時**不開窗**，只跑 driver 尾段（`:20-25`）。

**它讀了什麼**：
- driver 把 `system-spec.json` 當文字餵進窗（`:27-29`）、附 `git ls-files` 清單（`:40`）、可選 `spec-index.md`/`pipeline-config.json`。
- **這是 split 拓撲下第一個真正讀你 code 的地方**：窗以 read-only 沙盒、cwd=repoRoot，**自己去 open/read** 它判斷會被碰到的檔案。

**讀的角度**：戴著「這次 story 的 RQ」眼鏡去追蹤——**只看這次變更會碰到的地方**，不是對整個 codebase 做規格符合性掃描。

**探勘 explorer（條件式深掘，`:119-191`）**：當影響面 ≥5 檔 / ≥3 契約 / 有信任缺口 / 命中保護路徑時，再開最多 3 個**唯讀**角色子窗（backend/frontend/testenv），各自只查自己領域、報告被 K6 規則截到 ≤2K（`:92-117`）。explorer 失敗是 **advisory**（降級不殺 run）。

**產出**：`impact-map.json`（每 RQ 的檔案/契約/特徵/測試/test-infra/風險輸入/**範圍化基線信任**）、`risk.json`、鎖定的軌道、可選 `explorer-reports.json`。

**driver 把哪些關**（`checkImpactMap:195-218`）：schema、`change_id`、**每個被引用檔案真的存在**（除 `action=create`，`:203-212`，反幻覺）、**每個 spec RQ 都被映射**（`:214-216`）；信任 **block** 缺口（mapper + explorer）→ **T1 停機**；`decideTrack` 鎖軌（第一決策點，只升）。

**信任邊界**：driver 能驗「路徑真假」與「RQ 有沒有漏映射」，但**「baseline_trust（這塊底盤可不可信）」是 LLM 的主觀評估**——driver 不會自己去查 code 來核對那個信任判斷對不對。

---

## P3 立案 ── `driver/stations/p3-plan.mjs`（LLM 窗，**workspace-write，唯一可寫主樹**）

**一句話**：把需求＋影響圖變成可執行的 OpenSpec 變更包（提案 / 任務清單 / 規格增量）。

**誰在做**：LLM 窗直接呼叫 `openspec` CLI 建包，**driver 事後查它有沒有越界**。

**它讀了什麼**：
- **精煉投影** `spec-impact-digest.md`（`project.mjs` 把 spec ⋈ impact 摘要化，`:61`）——**不是原始 JSON**（digest-handoff 原則，省 context）；原始 JSON 仍在 disk 可查。

**它寫了什麼 / 邊界**：只能寫 `openspec/**`。每次窗結束 driver 跑 `git status --porcelain`（`:80-110`）：碰**保護路徑** → **T4 竄改**；寫到 `openspec/**` **以外** → driver 自動還原（checkout/clean）＋站失敗。

**產出**：`openspec/changes/<id>/`（`proposal.md`、`tasks.md`、spec deltas；`design.md` 僅 M/L）、`plan-handoff`（RQ→task→test 列 + 延後清單）、回填 `rq-ledger` 的 plan 列。

**driver 把哪些關**（`:117-172`）：`openspec validate --strict` 跑綠、必要檔存在、`tasks.md` 合文法且 id 不重、plan 引用的 task id 都解析得到、**每個 spec RQ 被規劃或被延後**、delta 檔存在、test-first 排序（不過＝風險旗標）。

**人工 gate**：延後 RQ → **T3 簽核**；**升/在 L 軌 → T2 常設核准**（`:260-277`，整條管線**唯一的常設人工點**：計畫全貌可見、尚未動任何不可逆）。包規模復判＝第二決策點（`:228-241`）。

**信任邊界**：driver 驗「包閉合 + 結構合法 + 每個 RQ 都有規劃」，但——
**不驗「每條 `acceptance` 驗收標準有對映到某個 task/test」**（這是「縫 B」），也不評斷計畫的好壞。RQ 可以有 3 條驗收標準，計畫只規劃涵蓋 1 條，driver 照樣放行。

---

## P4 施工 ── `driver/stations/p4-build.mjs`（LLM 窗，**workspace-write，只在隔離 worktree**）

**一句話**：在一個與主樹隔離的 git worktree 裡，逐一任務地實作。

**誰在做**：LLM 窗寫 code（只在 worktree），**driver 親手跑每個 checkpoint 當證據**。

**隔離怎麼建**：`createWorktree` 開 `change/<id>` 分支的獨立工作目錄（`:39`）；`provisionWorktree`（`:45`）把 `node_modules` 用 junction 接進來、把追蹤的 build 產物設 `skip-worktree`（避免假的保護路徑命中）。**主樹全程不被碰**。

**它讀了什麼**：新 session 給精煉投影 digest + tasks 復誦；resume session 只給「復誦 + 上次回饋」（**不重餵檔**，靠復誦當交接，抗 context rot，`:279-323`）。

**信任核心（最重要的機制）**：
- **builder 自己跑的測試永遠不算數**——它那是開發迴圈。
- 每個 task 宣稱完成後，**driver 從主樹、在 worktree 內、親跑 `policy.project.test`**（checkpoint，`:87-93`）：綠才給 verdict + 勾選；紅就把錯誤尾巴回灌進**同一個 session**（錯誤留在脈絡裡），並計入 T1 額度。
- `[test]` 任務**預期先紅**＝FAIL→PASS 的 FAIL 腿；之後第一個綠閉合這個對（`:96-110, 138-149`）。

**守衛**：每窗後 diff guard（`:366-387`）——碰保護路徑 **T4**、越白名單 driver 還原＋紅回饋；風險保護路徑**一出現在 worktree 即停 T2**（`:457-483`）；`blocked` ≠ 紅（一次提點，達 2 次 → **T3**，`:401-431`）；非 chore 卻零變更 / `[test]` 卻沒動 `tests/` → 紅。

**額度**：連續紅 3 / 累計紅 10 → **T1**；session 輸入破 1600 萬 token 退役換新窗。終了在**實際 diff + 自修 churn** 上做第三決策點（只升），升入 L → **T2**（`:193-228`）。

**信任邊界**：完成度由 **driver 親算 diff**（非 builder 自報）＋**綠 checkpoint run_id** 背書，這層很硬。
但 checkpoint 的「綠」**當時** = `tsc` 編譯過（**縫 C**）。**（已過時：現已換 fast 行為套件，綠＝編譯＋斷言通過，證據力已完整——見頂部 banner。）**

---

## P5 求證 ── `driver/stations/p5-prove.mjs`（driver 確定性半 + LLM **盲驗**窗 read-only）

**一句話**：請一個**沒看過 builder 講什麼**的獨立評審，拿「故事原句」去質問「實際的 code」。

**誰在做**：driver 先做確定性檢查，再開一個**盲驗** LLM 窗判語意。

**driver 的確定性半（`:30-102`）**：驗鏈、**全套件重跑必須綠**（紅 → 彈回 P4）、`openspec validate --strict`、RQ 證據完整（有 checkpoint id）、**M/L 軌強制 FAIL→PASS**（缺 → 站失敗）。

**盲驗窗讀了什麼（刻意設計）**：一份**預算化 dossier，≤400 行**（`:107-184`），內容是**故事引句、spec deltas、driver 親算 diff、run 索引**——**刻意不含任何 builder 敘事**（評分者／被評分者分離）。窗對整個工作區有唯讀存取，截斷只是「指標」不是「牆」。

**`acceptance` 怎麼被用**：只是 dossier 裡的一行參考文字（`:122`）。prover 被要求**自己重新推導**期望、**自己產** `binary_checks`（客觀二元檢查）。

**driver 把哪些關**：每個 active RQ 都被判（`:218-223`）、每 RQ ≥1 `binary_check`、tests_touched=0 且改 src → **信心封頂**（`:225-230`）、**不一致**（verdict=pass 但有子檢查 fail）→ 轉 uncertain（`:238-242`）。
觸發：有 fail → 彈回 **P4**；uncertain / 信心 < 0.8 / `code_vs_story=violation` → **T5**（永不低信心放行，`:291-313`）。並記 `proven_diff` sha256（prove-what-you-land，`:254-265`）。

**信任邊界**：盲驗＋FAIL→PASS＋信心門檻是很強的防線，但——
**「binary_checks 涵蓋了哪幾條 `acceptance`」是 prover 自己決定的**（**縫 B**）。driver 驗「有沒有 ≥1 個」，**不驗「夠不夠／有沒有逐條對上 P1 的驗收標準」**。

---

## P6 收檔 ── `driver/stations/p6-land.mjs`（純 driver，**不開窗**，唯一不可逆站）

**一句話**：在不可逆地併入之前，跑一遍人工稽核員會跑的同一套電池，全過才落地。

**誰在做**：全程 driver。

**落地前硬化（全部在不可逆動作之前）**：
1. **跑完整 9 道 gate 電池自稽**（`runBattery`，`:27-37`）——與 `onw audit` 同一份程式；失敗 → **T4**。
2. worktree 必須**全數 commit**（無未提交髒檔，`:41-49`）→ 否則 T4。
3. **prove-what-you-land**：現在要併的 diff sha 必須與 P5 判過的 `proven_diff` **逐位元相同**（`:53-67`）→ 漂移 = T4。

**不可逆序列**：merge `--no-ff`（衝突 → **T1**）→ 主樹**終跑全套件**（紅 → T1）→ `openspec archive --yes` 並確認該變更不再 active（→ T1）。

**滾動基線**：重生 `specs/onw-baseline/{spec-index.md, freeze-scope-latest.json}`、重新 pin `specs-baseline-post-land`（`:199-217`）——讓**下一次變更**的 P0/P1/P2 以此為新基準。

**收尾**：append `land` 事件**封鏈**、寫 `metrics.json`、`land-report.md`、移除 worktree。

**信任邊界**：自稽電池驗的是**「整條證據鏈內部一致、且落地 diff 就是求證過的 diff」**——這非常嚴謹。
但它**驗不了「落地後的 code 真的符合你原本的規格書」**：它的真相基準是「這次 run 自己產生的證據」，不是外部規格。而它重生的 `spec-index.md` 是**從 `openspec/specs/` 的能力清單生成**（`:286-306`），是「宣告的能力」滾動前進，不是拿實際 code 回頭驗證。

---

## 全局「讀 vs 不讀」對照

| 站 | 開 LLM 窗？ | driver 讀你 code 的內容嗎 | LLM 讀你 code 的內容嗎 | 寫入面 |
| --- | --- | --- | --- | --- |
| P0 | ✗ | ✗（只指紋/探存在/跑編譯） | — | driver 落盤 evidence |
| P1 | ✓ read-only | ✗ | split：✗（只 story）／merged：✓ | driver 落盤 |
| P2 | ✓ read-only | ✗ | ✓（戴 RQ 眼鏡追蹤） | driver 落盤 |
| P3 | ✓ workspace-write | ✗（只讀 digest 投影） | 讀 digest，寫 `openspec/**` | 窗寫主樹（受守衛） |
| P4 | ✓ workspace-write | driver 親算 diff、親跑 checkpoint | ✓（在 worktree 內實作） | 窗寫 worktree（受守衛） |
| P5 | ✓ read-only | driver 親算 diff 餵 dossier | ✓（盲驗，唯讀全工作區） | driver 落盤 |
| P6 | ✗ | ✗（驗證據鏈一致性） | — | driver merge/archive/落盤 |

**一句話總結**：driver 從頭到尾**不「讀懂」你的程式碼**——它只 hash、查 git、跑指令、算 diff、判 gate。
真正「讀懂 code」的永遠是**戴著當前 story RQ 眼鏡的 LLM 窗**，而且只在 P1(merged)/P2/P4/P5 出現。
**沒有任何一站、任何一個角色，會獨立地把「整個 codebase」拿去跟「整本規格書」做符合性比對**——這是嚴謹度縫的共同根源（A 入口飄移、B 驗收覆蓋仍在；**C 信任核心已從型別檢查升級為 fast 行為套件——見頂部 banner**）。
