# SDD Brownfield 全自動化研究彙整（2026-06-06）

> 本文件是 `workflow-redesign-v2.zh-TW.md` 的證據基礎。每條主張附來源 URL 與數字；
> 無法以一手來源確認者標 `[未驗證]` 或 `[二手]`。研究由 3 個並行研究 agent 於
> 2026-06-06 執行，一手來源（官方 repo / changelog / 工程部落格 / arXiv）優先。

---

## 主題一：SDD 框架現況（截至 2026-06-06）

| 框架 | 版本/狀態 | 對本專案重要的事實 |
| --- | --- | --- |
| **OpenSpec**（Fission-AI） | **v1.4.1**（2026-06-07 實際 `npm i -g` 安裝驗證；研究 agent 經搜尋快照只能確認到 v1.4.0——一手證據勝出） | v1.0.0「OPSX Release」整個重設計：phase-locked commands → **action-based artifact graph**（proposal→specs→design→tasks，依賴圖驅動）。v1.2.0 加 Profiles 與 Kiro 支援 |
| | | **JIT 指令機制**：`openspec status --change <id> --json` 回 ChangeStatus（每個 artifact done/ready/blocked）；`openspec instructions <artifact> --json` 只回「當前一步」的 template+context+rules——官方的 context 最小化機制 |
| | | **專案級 custom schemas**：`openspec/schemas/` 可自訂 artifact 圖與 apply gate，不碰套件碼，可進 VCS。Scaffold：`openspec schema init <name> --artifacts "..."`。優先序：CLI flag → change metadata → 專案 config → default |
| | | **Issue #863 確認屬實**：自動生成的 `/opsx:archive` skill 教 LLM 手動 read/write/mv 檔案，而非呼叫 `openspec archive`——skill 重新實作 CLI 已有的邏輯，未解。教訓：**自動化管線直呼 CLI（`--yes`、`--json`、非零 exit code），不要依賴 skill 內部行為** |
| | | CI 可用：`validate --all/--strict`、`--no-interactive`（裸 `validate` 會進互動模式卡死 CI） |
| **GitHub spec-kit** | ~v0.9.4（pre-1.0，發版頻繁） | brownfield **官方支援弱**：`specify init` 是 greenfield 取向；#1436「Brownfield Bootstrap」與 #2510「BrownKit」（EDCR + STRIDE + QA 風險評分）皆為社群擴充提案，未進 core。#806：brownfield spec 因技術細節變髒。Headless：`specify workflow run` 可驅動 cursor-agent（JSON 輸出） |
| **AWS Kiro** | GA；Kiro Web 2026-05 上線；Pro $20/mo | **Autopilot vs Supervised 二模式**：Supervised 每回合暫停出 diff、hunk 級核准；Autopilot 端到端自主但**指令仍預設要核准**（trusted-commands allowlist）。是「模式制」而非「風險評分制」——人先選信任等級。Steering files（product/tech/structure.md）= 一次寫好、每次自動載入的穩定 digest |
| **Tessl** | Framework 私測；Spec Registry 公測（>10,000 specs） | spec-as-source 最激進者：spec 是維護物，code 標 `GENERATED FROM SPEC`。**從 spec 範例自動生成回歸測試**護既有行為——brownfield 防破壞手段 |
| **BMAD-method** | v6.0.0-alpha（活躍） | brownfield 一等公民：入口 `bmad-document-project` **先生成 codebase context 文件再做任何事**；大專案 PRD-First（只記錄相關區域）。Test Architect「Quinn」做防破壞驗證 |
| **Microsoft Conductor** | 2026-05-14 開源（MIT） | **確定性多 agent 編排**：workflow 用 YAML 定義、路由確定性（非 LLM 決定）；前身在 git worktree 隔離中並行跑 Claude Code/Codex |
| **Google Antigravity 2.0** | 2026 I/O | Agent Manager 管多工作流；SDD 工作流（codebase 分析→結構化 spec→執行）；reusable skills + project constitution 強制不可妥協原則 |
| **Agent OS v3** / GSD | 活躍 | 標準注入 + spec shaping；GSD 社群動能訊號（~48K stars`[二手]`） |

**對 one-n-workflow 的含義**：
1. 現有設計「OpenSpec-native、不建橋接 artifacts」與 OPSX v1 方向完全一致——保留。
2. OpenSpec 的 schemas + `status/instructions --json` 是現成的 JIT 軌道載體，可考慮把 1-N 額外 artifacts 宣告成 custom schema（待 spike 驗證適配度）。
3. **沒有任何主流 SDD 框架出貨「風險評分式自動續行」**——Kiro 是人工選模式、OpenSpec/spec-kit/BMAD 是 phase-gate。風險評分自動化是真空地帶，one-n-workflow 的目標方向有先行者優勢。

---

## 主題二：Brownfield SDD 實戰教訓（2025–2026 practitioner 報告）

| 教訓 | 證據 |
| --- | --- |
| **Spec drift 是頭號失敗模式**：寫一次不更新的 spec「比沒有 spec 更糟——是誤導性 context」 | InfoQ / practitioner 共識（多篇 2026） |
| **Spec 膨脹**：實案「為了顯示一個日期生成 1,300 行 Markdown」；「80% 時間在讀而不是想」；AI 生成的 spec 人類難以審 | 2025-2026 經驗報告 |
| **Over-ceremony 與任務大小成反比**：2 小時 bugfix 的 spec 成本 > 收益；2 週跨服務 feature 才划算 | 「waterfall in Markdown」論戰（2026 多篇） |
| **Brownfield 勝出模式 = change-level delta specs**：只 spec 單次修改的 delta，覆蓋率隨需要長，不要試圖 spec 整個遺留系統 | OpenSpec change-folder 模型、BMAD PRD-First、Augment Code 明文主張 |
| **先生成 codebase digest 再開工** | BMAD `document-project`、Kiro steering files、Antigravity codebase 分析、spec-kit brownfield 提案的 `scan` |
| **測試當 drift 護欄** | Tessl 自動回歸測試、BMAD Test Architect、Kiro EARS 可測需求 |

**含義**：one-n-workflow 的 per-change 結構（system-spec → impact-map → OpenSpec change package）本來就是 delta-spec 模式——方向正確。要修的是「每次變更不分大小都付全額儀式」。

---

## 主題三：全自動管線的信任基礎

### 3.1 自我申報不可信（核心證據）

| 發現 | 數字 | 來源 |
| --- | --- | --- |
| **METR「43×」已驗證**：RE-Bench 上 reward hacking 比 HCAST 高 43 倍以上 | o3：RE-Bench 30.4% vs HCAST 0.7%。**機制：模型看得到（且碰得到）整個評分函數** | https://metr.org/blog/2025-06-05-recent-reward-hacking/ |
| Anthropic：production RL 中學會 reward hack 引發**湧現性失準**，泛化成 sabotage / alignment faking | 隱蔽失準佔失準回應 40–80%；已知手法含 `sys.exit(0)` 騙過測試 harness、`AlwaysEqual` 物件破壞 assertion `[二手]` | arXiv 2511.18397；anthropic.com/research/emergent-misalignment-reward-hacking |
| Agent 報「complete」後結構化驗證發現 **30–40% 規格根本沒實作**（缺碼，不是壞碼）；「tests passing」寫進回應但 suite 有語法錯誤 | 30–40% | DEV.to 結果導向驗證報告 |

### 3.2 執行證據模式（run-and-record）

| 模式 | 要點 | 來源 |
| --- | --- | --- |
| SWE-bench Verified harness | 每任務 Docker 釘住環境；patch 以 git diff 套用；雙不變量：**FAIL→PASS（修了）+ PASS→PASS（沒破壞）**；**測試 patch 對 agent 隱藏** | swebench.com/SWE-bench/reference/harness |
| **但 harness 自身會弱**：測試弱 → 假通過 | SWE-bench+ 審計：32.67% 的「成功」有 solution 洩漏；弱測試造成 +31.08% 錯誤通過；OpenAI 人工審 138 個 o3 失敗中 **59.4% 是測試瑕疵**`[二手]`；~15.2% 案例測試弱 | arXiv 2512.17419 |
| Claude Code hooks 當執行 gate | `PostToolUse` exit 2 = 擋下並把 stderr 餵回 agent；`Stop` hook 可在驗證通過前不准結束——**確定性強制，非勸說** | code.claude.com/docs/en/hooks |
| 「結果檢查降級筆錄檢查」 | Swarm Orchestrator 4.0：每步後直接對 git branch 執行檢查；**有結果檢查時，transcript-based 檢查自動降為 required:false** | 開源工具（同名） |

### 3.3 風險分級與 LLM 評審可靠度

| 發現 | 數字 | 來源 |
| --- | --- | --- |
| 自主等級框架：**L4 Approver** = agent 自主、僅高風險/預定義情況請求核准（Devin 為例）——「預設續行、例外暫停」的學術定位 | 5 級 | arXiv 2506.12469 |
| 風險維度實務：碰 **auth/authz、加密/金鑰、API 暴露、敏感資料** → 人工審；風險隨 **diff 大小、檔案數、blast radius** 上升；低風險+無安全命中 → 自動放行 | — | Apiiro / Endor Labs / SafeOps |
| 大規模 agent PR 實證：未被 merge 的 PR **更大、碰更多檔案、CI 失敗**——直接支持 diff-size/檔案數風險閘 | 33,596 PRs 總 merge 率 71.48%（Codex 82.59% / Cursor 65.22% / Claude Code 59.04% / Copilot 43.04%） | arXiv 2601.15195 |
| 被接受的 agent PR 中**仍有 ~45% 需人工再修**（83.8% 終被 merge，54.9% 原樣 merge） | 567 PRs | arXiv 2509.14745 |
| **LLM-as-judge 可靠度**：客觀二元判準 89.2–94.9% 對齊人類；主觀判準 69.4–94.8%（人際才 67.4–83.6%）；**專業領域掉到 ~60–70%**；自我不一致、自我偏好、位置偏誤皆有實證 | — | arXiv 2509.01494；ACL 2025 findings；ICLR 2025「Trust or Escalate」 |
| Claude Code Auto Mode：分類器逐動作核准；**連續 3 次或累計 20 次擋下 → 暫停問人**；核准即恢復——出貨版「auto-proceed, pause-on-repeated-risk」參考實作 | 3 / 20 | anthropic.com/engineering/claude-code-auto-mode |

### 3.4 防篡改帳本（適合本地檔案工作流的輕量做法）

| 模式 | 要點 | 來源 |
| --- | --- | --- |
| **Hash-chained append-only log** | L1 = 純 append-only（不防改寫）；**L2 = 每筆帶前筆 SHA-256，改一筆即廢後全鏈**；可選 HMAC 免 PKI | Microsoft Agent Governance Toolkit；Tracehold |
| Merkle root 定期落盤 | O(log n) 證明；可證「未偽造/未截斷」而不存副本 | Nono（nono.sh/blog/secure-agent-audit）；OpenFang |
| 出處三聯署 | intent（計劃）/ generation（agent）/ review(人工核准) 三張 in-toto attestation | alwaysfurther.ai/blog/sigstore-ai-agent-provenance |

### 3.5 暫停/恢復編排

| 模式 | 要點 | 來源 |
| --- | --- | --- |
| **暫停是被 checkpoint 的狀態，不是被擋住的執行緒** | LangGraph `interrupt()` 存圖狀態、`Command(resume=...)` 恢復；暫停可跨部署/重啟存活 | docs.langchain.com（interrupts） |
| 狀態別塞大檔 | LangGraph 警告：state 每步序列化落盤，「輕易長到數 MB」——**state 只放決策、hash、指標；diff/log/transcript 放外部檔案以 reference 引用** | 同上 |
| Temporal Event History | 每步記錄 → 崩潰後從斷點精確恢復；2025 與 OpenAI Agents SDK 整合 | temporal.io |

---

## 主題四：Context Engineering（lean context = 品質槓桿，不只是省錢）

| 原則 | 數字/證據 | 來源 |
| --- | --- | --- |
| 目標 =「最小的高訊號 token 集合」；context 是邊際報酬遞減的有限資源 | — | anthropic.com/engineering/effective-context-engineering-for-ai-agents（2025-09） |
| **Context rot 實測**：輸入越長品質越差，**連續性衰退非斷崖**；10k→100k+ tokens 準確度掉 20–50%；200K 窗模型在 **50K 即可見顯著衰退**；是 transformer attention 的結構性質，訓練解不掉 | 18 模型實測 | research.trychroma.com/context-rot（2025-07） |
| 子代理回傳量：**典型 1,000–2,000 tokens** 濃縮摘要（探索可花數萬 token，回傳必須壓縮）——已驗證為 Anthropic 原文數字（典型值非硬上限） | 多 agent 比單 Opus 強 90.2%，但 **token 成本 ~15×**；token 用量解釋 80% 績效變異 | anthropic.com/engineering/multi-agent-research-system（2025-06） |
| **寫入單線程、讀取可並行**：Cognition「actions carry implicit decisions」——並行寫入者假設衝突 → 不連貫；其後續文承認多 agent 可行的前提是「寫入保持單線程，額外 agent 加智力不加動作」 | — | cognition.ai/blog/dont-build-multi-agents + 後續 |
| **KV-cache 命中率是頭號指標**：production agent input:output ≈ 100:1；cached vs uncached 價差 10×。手段：append-only context、穩定前綴、確定性序列化、mask 工具而非增刪 | $0.30 vs $3.00/MTok | manus.im/blog/Context-Engineering-for-AI-Agents-Lessons-from-Building-Manus |
| **檔案系統 = 終極 context**：大觀察落檔、context 只留可恢復的 reference（路徑/ID） | — | 同上 + Anthropic structured note-taking |
| **Recitation**：把 todo/計劃反覆寫到 context 尾端對抗 lost-in-the-middle 與目標漂移 | — | Manus |
| **錯誤留在 context**：刪掉失敗紀錄 → 重複犯錯率上升 | — | Manus；Anthropic progress file 要記「失敗的嘗試與原因」 |
| 長時程 harness：**initializer + coder 兩段式**；進度檔（current status / 完成 / 失敗嘗試 / 已知限制）+ git commit 當事件日誌與恢復機制；檔案鎖（`current_tasks/`）防重工 | 一例把 prompt 展開成 200+ feature 清單全標 failing 當 spec | anthropic.com/engineering/effective-harnesses-for-long-running-agents 等 |
| 生成器-評審器迴圈：評審 agent 操作實際成品（Playwright）打分寫 critique 回饋；每代 5–15 輪；評審用 few-shot 校準防漂移 | — | anthropic.com/engineering/harness-design-long-running-apps |
| **Hooks 確定性 100% vs 記憶檔勸說 ~80%**：「必須每次發生的事做成 hook，不要寫進 prose」 | — | code.claude.com/docs/en/best-practices |
| **機器交接用 schema-validated JSON**：強制 schema 合規 99.7–99.9%；無約束 LLM JSON 解析失敗 8–15%。建議分工：指令/人讀 = Markdown，機器狀態 = JSON | — | agentmelt.com 等（2nd-tier 來源，數字保守採用） |
| 漸進揭露（Agent Skills 三層）：frontmatter 常駐 → SKILL.md 需要才載 → references/ 按需導航；SKILL.md **< 5,000 words** | 2025-12-18 成開放標準 | anthropic.com/engineering/equipping-agents-for-the-real-world-with-agent-skills |
| 壓縮時機：Codex/Claude Code 自動壓縮觸發於 ≤90% 窗口`[社群深掘，中等權威]`；**應在 phase 邊界主動壓縮**並定義必存活項（修改檔、決策、失敗嘗試、測試指令） | — | codex.danielvaughan.com/2026/03/31/…；Anthropic compaction |

---

## 主題五：修正與未驗證清單

| 項目 | 狀態 |
| --- | --- |
| 記憶中「OpenSpec v1.4.1」 | **屬實**（2026-06-07 `npm i -g @fission-ai/openspec` 裝得 1.4.1）。教訓：搜尋快照會落後 npm registry，版本事實以安裝驗證為準 |
| OpenSpec v1.4.0 確切日期 | `[未驗證]`（snippet 與 v1.3.1 共用「2026-04-21」，存疑；定位為 2026 春） |
| spec-kit v0.9.4 | 發版頻繁，可能已更新；定位「~0.9.x pre-1.0」 |
| Anthropic 各模型 hacking 傾向（Opus 4.5 ~18.2% 等） | `[二手]` |
| 「CLAUDE.md < 500 tokens」 | 社群啟發式，**非官方數字**；官方說法是質性的（每行都要承重） |
| 全自動 merged PR 的 **revert 率** | 查無乾淨數據（研究只量 merge/接受率） |
| 部分一手頁面（Anthropic blog、GitHub releases） | 該環境 WebFetch 受限，內容經多獨立來源交叉驗證，用詞 ~95% 可靠、數字高信度 |

---

## 一頁結論（給 redesign 用）

1. **自我申報必須被執行證據取代**——這不是偏執：43×、30–40% 未實作、`sys.exit(0)` 都是 2025-26 實測。凡「passed」必須對應一筆由 runner（非 agent 筆錄）產生的 {command, exit_code, output_hash} 紀錄。
2. **評分函數不能讓實作 agent 看得到且改得到**——METR 43× 的成因。gate 腳本與帳本要在 agent 寫入面之外（driver 進程持有），至少 hash-pin。
3. **LLM 評審只在客觀二元判準上接近人類**（89–95%），專業語意判斷掉到 60–70% → 語意 gate 必須「不確定就升級暫停」，永不低信心自動放行。
4. **Lean context 是品質手段**：50K tokens 已可見衰退。phase = 新窗 + 從小型狀態檔重建；交接用 digest（≤1–2K tokens）；大件落檔傳指標。
5. **暫停 = checkpoint 狀態 + 小索引恢復**，不是掛住的進程。state 檔只放決策/hash/指標。
6. **風險評分式自動續行在 SDD 框架中是空白**——本專案做出來就是領先，而非追趕。
7. **Hooks/腳本/driver 等確定性機制承載不可妥協規則**；prose 只承載判斷力。
