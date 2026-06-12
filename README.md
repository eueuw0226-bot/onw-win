# ONW2 — one-n-workflow 2.0

> **一個確定性 driver，帶著最多五個短命 LLM 窗口，把一條 brownfield 變更從 user story
> 推進到 archive；預設不問人，只在五種觸發下暫停；每一句「通過」都有 driver 親手跑出的
> 執行記錄背書。**

一套全自動化的 brownfield **SDD（Spec-Driven Development）** 工作流。與其他主流框架
（OpenSpec、spec-kit、AWS Kiro、BMAD）最大的差異：**編排權在確定性程式、不在 LLM**，而且是目前
唯一把「風險評分式自動續行」做進 SDD 工作流的設計。

- ✅ **原生 Windows 支援**：`.cmd` shim spawn／worktree 佈建（node_modules junction＋tracked dist skip-worktree）／CRLF／atomic-write rename
- ✅ **跨平台**：macOS／Linux／原生 Windows
- ✅ **spec-parity**：正式規格 v2 en/zh 同步（en 單源＋zh 鏡像）

---

## 核心設計（三句話）

1. **自報不可信，只信重跑** —— agent 報 complete 後 30–40% 規格其實沒實作；任何「通過」必須對應
   一筆 driver（非 agent）跑出的執行記錄，**無 run_id 即 FAIL**。
2. **確定性歸 driver，判斷力歸 LLM** —— 排程、重試、風險裁決、帳本全是程式（100% 必然執行）；
   LLM 只做規格化、影響推理、寫碼、語意評審。
3. **風險定軌，只升不降** —— 每條變更依機器事實評為 S/M/L 軌，決定儀式與人工介入；軌道只升不降。

## 七站流程

```
人 ──story──▶ onw start
   P0 接地 → P1 立規 → P2 測繪 → P3 立案 → P4 施工 → P5 求證 → P6 收檔 → landed
  (純driver)  (LLM窗)  (LLM窗+探勘) (LLM窗)  (LLM窗,worktree) (LLM盲驗) (純driver)
```

| 站 | 做什麼 | 關鍵保證 |
| --- | --- | --- |
| P0 接地 | 跑基線測試、釘住框架 tree-hash | 紅基線 → 暫停 |
| P1 立規 | story → 結構化需求（每條含原文引句） | 引句須為 story 子字串 |
| P2 測繪 | 追溯影響、**風險定軌** | 每個檔案路徑核驗存在（反幻覺） |
| P3 立案 | 產 OpenSpec change package | 大軌唯一人工核准點 |
| P4 施工 | git worktree 內逐任務實作 | **driver 每任務親跑測試取證** |
| P5 求證 | 盲驗窗（不含 builder 敘事） | 全套件重跑＋逐需求 FAIL→PASS |
| P6 收檔 | 合併、主樹終跑、歸檔、封帳本 | 合併 diff 必須等於求證的 diff |

**人工介入**：S/M 軌 **0 次**、L 軌 **1 次**（P3 後核准）＋五種觸發式暫停（T1 修不動／T2 大軌或保護路徑／
T3 問題卡關／T4 竄改嫌疑／T5 低信心）。

## 信任架構

- **單鏈帳本**：每筆事件帶前筆 SHA-256＋HMAC（鑰匙在倉外），改任一筆即廢後全鏈。
- **施工隔離**：P4 在 git worktree 內，gate 程式永遠從主樹載入；diff 由 driver 親算。
- **人工決策唯一入口**：`onw decide`（必須真人 TTY），agent 工具面碰不到帳本。

---

## 快速上手

### 前置（機器級依賴，不在本 repo 內）

- [Node.js](https://nodejs.org)（driver 為純 ESM、零套件依賴）
- `git`（driver 每站 commit、P4 用 worktree 隔離施工）
- [`codex`](https://github.com/openai/codex) 或 [`claude`](https://docs.claude.com/claude-code) CLI，**且已登入**（Windows 預設用 codex adapter）
- [`openspec`](https://github.com/Fission-AI/OpenSpec) CLI（v1.4+）
- **平台**：macOS／Linux／**原生 Windows 皆可**（Windows 移植已驗證落地）

### 1) 掛進目標專案（首次，每專案一次）

1. 把 `one-n-workflow/`（含其 `.gitignore`、**不含** `.git/`）複製進目標 repo 根；資料夾名必須剛好是 `one-n-workflow/`（掛載路徑寫死）。
2. 主樹 `npm install`（含 `src/backend`、`src/frontend` 若有）—— P4 在 worktree 內以 junction 接主樹 `node_modules`。
3. `git commit`，讓工作樹乾淨（`onw start` 要求乾淨樹；框架自帶 `.gitignore` 會擋掉之後的 `evidence/`、`.onw/`，下一條變更仍乾淨）。
4. （建議）在目標 `CLAUDE.md` 接上 `@one-n-workflow/PILOT.md`（見下方「目標專案的 CLAUDE.md」），Pilot 即每次自動知道流程。

> 用 `git clone` 取得框架也行，但 clone 後要先刪掉 `one-n-workflow/.git/` 再 commit，否則它會成為內嵌 repo。
> 給 AI 的完整首次設定在 `one-n-workflow/REFERENCE.md`（§ First-time setup）。

`policy.json` 的 `project.test` = **fast 真套件**（`tools/fast-test/run.mjs`：依序跑 backend prisma generate → 雙 tsc → jest → vitest，缺哪層自動跳過、**全綠才 exit 0**）。掛上專案後**先手動驗一次基線全綠**（見下方「使用流程」步驟 3）。如需改回「只做型別檢查」模式，見 `policy.json` 內 `project.test.$comment`。

### 2) 跑一條變更（從目標專案根目錄）

```bash
cd <目標專案>
node one-n-workflow/bin/onw.mjs start <change-id> --story change-requests/<story>.md
# 小/中變更：全自動落地
# 大軌：P3 後暫停 → node one-n-workflow/bin/onw.mjs decide <id>（核准）→ … resume <id>
```

| 指令 | 用途 |
| --- | --- |
| `onw start <id> --story <file>` | 起跑（hands-off） |
| `onw status [<id>]` | ≤100 行恢復索引 |
| `onw decide <id>` | 真人 TTY 決策（核准/答問） |
| `onw resume <id>` | 暫停/崩潰後續跑 |
| `onw audit <id>` | 離線重跑完整 gate 電池 |

> 上表為簡寫；**實際執行一律 `node one-n-workflow/bin/onw.mjs <sub>`，無全域 `onw` 指令**。`decide` 須真人在 TTY。

### 3) 驗證框架健康

```bash
node --test driver-tests/*.test.mjs   # POSIX 下全綠（含 tamper fixtures）
```

> `driver-tests/` 的自測在 **POSIX** 環境執行；Windows 上以「跑一條真實變更落地」作為健康證明。

---

## 使用流程（端到端）

> 從「掛上一個專案」到「一條變更落地」的完整操作順序。除步驟 1 外，指令都從**目標專案根目錄**執行。

### Pilot 驅動（建議流程）

讓目標專案裡的 Claude Code 窗（= **Pilot**）幫你跑。

**一次性設定（每個目標專案一次）**

1. 把 `one-n-workflow/`（含 `.gitignore`、**不含** `.git/`）複製進目標 repo 根 → `npm install` → `git commit`。
2. 在目標 repo 根的 `CLAUDE.md` 最上方接上手冊（完整區塊見下方「目標專案的 CLAUDE.md」），核心是這一行：

   ```
   @one-n-workflow/PILOT.md
   ```

   Pilot 從此每次開窗都自動知道流程。

**每跑一條變更**

1. 把**當次需求書**複製進目標 repo 根 → `git commit`（保持工作樹乾淨）。
2. 開 Claude Code 窗，下這句 prompt（CLAUDE.md 已載入手冊，不必再叫它讀）：
   > 幫我用 ONW 把這條變更跑到落地。需求書在 `<路徑>`，change-id 用 `<id>`。需要我決策時，把該在終端機跑的 `onw decide` 指令給我。
3. Pilot 自動：preflight（git／deps／基線）→ `onw start` → 監看 P0–P6 → **跑完寫一份報告到 `onw-runs/<id>.md`**。
   - **S／M 無觸發** → 跑到落地。
   - **L 軌／觸發** → Pilot 暫停解釋，你在終端機 `onw decide`，Pilot `resume`。

> 下方步驟 0–7 是這條流程的手動細節拆解（Pilot 會代你執行大部分）。

### 步驟 0 — 確認機器前置
```bash
node -v                  # Node 18+
codex --version          # 或 claude；且必須「已登入」（P1–P5 開窗要用）
openspec --version       # 需 v1.4+（P3 validate / P6 archive）
```

### 步驟 1 — 掛載框架
把 `one-n-workflow/`（含 `.gitignore`、**不含** `.git/`）複製進目標根，命名**剛好** `one-n-workflow/`（掛載路徑寫死），然後 `git commit` 讓工作樹乾淨。

### 步驟 2 — 安裝執行環境
ONW2 在 worktree 內以 junction 共用主樹依賴，所以**主樹必須先裝好**：
```bash
cd <目標專案>
npm install                          # 前後端依賴（含 jest / vitest / @playwright/test）
npx playwright install               # e2e 瀏覽器 binary（要跑 P5 e2e advisory 才需要）
cd src/backend && npx prisma generate && cd ../..   # 後端若用 Prisma
```

### 步驟 3 — ✅ 驗證基線全綠（最關鍵的 gate）
P0 要求基線在 `project.test` 上 **100% 綠**，先手動驗一次：
```bash
node one-n-workflow/tools/fast-test/run.mjs   # 末行須為：[fast-test] overall: PASS
```
紅就先修綠或隔離 flaky 測試（基線綠才能起跑）。

### 步驟 4 — 寫 story、確認 git 乾淨
- `git status` 必須**乾淨**。
- 寫一條 user story：**≤30 行 → 走 S 經濟軌**（P1+P2 合窗、最快驗完整鏈）；>30 行 → split（較完整）。

### 步驟 5 — 起跑
```bash
node one-n-workflow/bin/onw.mjs start <change-id> --story change-requests/<story>.md
```
- **S / M 軌**：全自動 P0 → P6 落地，過程 0 人工。
- **L 軌**：P3 後暫停一次（整條管線唯一常設人工核准點）。

### 步驟 6 — 暫停處理（五觸發）
過程中若暫停（T1 修不動／T2 大軌或保護路徑／T3 問題卡關／T4 竄改／T5 低信心）：
```bash
node one-n-workflow/bin/onw.mjs status <id>    # ≤100 行恢復索引，先看卡在哪
node one-n-workflow/bin/onw.mjs decide <id>    # 真人 TTY 核准 / 答問
node one-n-workflow/bin/onw.mjs resume <id>    # 暫停或崩潰後續跑
```

### 步驟 7 — 落地後稽核（可選）
```bash
node one-n-workflow/bin/onw.mjs audit <id>     # 離線重跑完整 9 道 gate 電池
```

### 這條管線跑哪些測試（測試分層）
| 層 | 指令（`policy.json`） | 在哪跑 | 性質 |
| --- | --- | --- | --- |
| **fast 真套件** | `project.test`（雙 tsc + jest + vitest） | P0 基線 · P4 每 checkpoint · P5 · P6 | **行為測試，全綠才算數（gating）**——讓 FAIL→PASS 證明「功能會動」而非「能編譯」 |
| **e2e** | `project.e2e`（Playwright） | P5（M/L 軌、fast 綠之後） | **advisory**：記證據、不擋路、不吃紅額度、retries 吸抖動。穩定後再升 gating |

---

## 目標專案的 CLAUDE.md（讓 Pilot 一直記得）

Claude Code 每次開窗會自動讀目標 repo 根的 `CLAUDE.md`。在它**最上方**放一段、並用 import 把手冊拉進來，Pilot 就**每次都自動知道流程**（連起手 prompt 的「讀 PILOT.md」都可省）：

```markdown
# Change workflow: ONW2 (read first on any change request)

All code changes to this project go through the ONW2 workflow.
(Any content below describing how this project was originally built is historical
context, not the change process.)

On a change request, follow `one-n-workflow/PILOT.md` (imported below).

Rules:
- Invoke commands as `node one-n-workflow/bin/onw.mjs <sub>` (project root).
- `onw decide` is run by the user in their own terminal; hand them the command.
- Do not edit `one-n-workflow/**` or `policy.json` while a run is in progress.

@one-n-workflow/PILOT.md
```

- 最後一行 `@one-n-workflow/PILOT.md` 是 Claude Code 的 import 語法：**必須是獨立一行、不能包在程式碼框內**（上面框只是展示用；實際貼進 `CLAUDE.md` 時它是純文字一行）。路徑相對於 `CLAUDE.md` 所在的專案根。
- **沒有 `CLAUDE.md`** → 在專案根**新建一個**、貼上即可。**已有**（例如 0-1 產物附帶的）→ 把這段**前置到最上方**，原內容留在下面。
- **不需要 `.claude/` 目錄**：`CLAUDE.md` 是專案根的**單一檔、獨立運作**；`.claude/`（放 settings／commands／agents）與此無關，沒有也沒差。
- 確認 `one-n-workflow/PILOT.md` 已在目標裡（隨框架複製）。import 指向不存在的檔＝不載入。

---

## 目錄結構

| 路徑 | 內容 |
| --- | --- |
| `bin/` | CLI 入口（`onw.mjs`） |
| `driver/` | 狀態機、recorder、ledger、risk、gates、adapters |
| `schemas/` | 各工件 JSON schema |
| `runtime/` | 5 站 brief ＋ 3 探勘卡 |
| `tools/` | fast-test wrapper、codegraph 索引工具 |
| `policy.json` | 門檻／權重／保護路徑／測試指令 |
| `REFERENCE.md` | 完整技術參考（現況，給 AI；PILOT.md 的 how-it-works 深讀來源） |
| `PILOT.md` | Pilot 操作手冊（agent 驅動變更用；目標專案 CLAUDE.md 以 `@import` 載入） |
| `driver-tests/` | driver 自測（POSIX 下須全綠） |
| `specs/v2/` | 正式規格 v2（en 單源＋zh 鏡像） |
| `docs/` | 設計藍圖、runbook、研究摘要等 |

## 文件

- **完整技術參考（現況，給 AI）**：[`REFERENCE.md`](REFERENCE.md)
- **Pilot 操作手冊（agent 驅動變更用）**：[`PILOT.md`](PILOT.md)
- **設計藍圖**：[`docs/onw2-blueprint.zh-TW.md`](docs/onw2-blueprint.zh-TW.md)
- **操作 runbook**：[`docs/onw2-pilot-runbook.zh-TW.md`](docs/onw2-pilot-runbook.zh-TW.md)
- **研究依據**：[`docs/research-digest-sdd-automation.zh-TW.md`](docs/research-digest-sdd-automation.zh-TW.md)
- **正式規格 v2**：[`specs/v2/`](specs/v2/)

## 研究依據（節選）

| 設計決定 | 研究依據 | 來源 |
| --- | --- | --- |
| 自報不可信、只信重跑 | reward hacking 43×；30–40% 未實作 | metr.org；DEV.to |
| 確定性歸 driver | hook 100% vs prose ~80% | code.claude.com |
| 短命窗口 | 50K tokens 可見品質衰退 | research.trychroma.com |
| 風險評分自動續行 | L4 Approver「預設續行、例外暫停」 | arXiv 2506.12469 |
| FAIL→PASS＋PASS→PASS 雙不變量 | SWE-bench harness | swebench.com |
| 語意不確定即升級 | LLM judge 語意僅 60–70% | arXiv 2509.01494 |
| 全自動仍需抽查 | ~45% 接受的 agent PR 需再修 | arXiv 2509.14745 |

完整對照見 [`docs/research-digest-sdd-automation.zh-TW.md`](docs/research-digest-sdd-automation.zh-TW.md)。
