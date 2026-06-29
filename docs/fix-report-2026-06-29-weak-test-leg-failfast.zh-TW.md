# Fix report — L 軌 weak test leg fail-fast（2026-06-29）

分支：`fix/weak-test-leg-failfast`（基底 `feat/p0-code-graph`）

## 1. 起因：US-040 月度儀表板 run 在 P5 abort

一個 L 軌 run 在 P5 觸發 `T1 / station-retry-exhausted`，根因不是環境，而是**計畫結構缺口**：

- 需求 RQ-24「手機可讀性」在 `tasks.md` 只對應 **T13 = e2e-only 的 `[test]` 任務**
  （`Add dashboard E2E coverage for mobile viewport readability`），其餘 T1–T11 都寫
  `unit tests AND e2e coverage`，唯獨這條漏了 vitest 腿。
- ONW2 規則：Playwright e2e 是 advisory，永不 gating、也不在 fast-suite 跑。所以 T13 的
  checkpoint **green on arrival**（無紅腿）；L 軌要求每條行為需求都有 FAIL→PASS，RQ-24 因此缺證據。
- 框架其實在 P4 當下就記了 `risk_flags: ["T13: test task was green on arrival"]`，
  卻**只記帳、不升級**，一路放到 P5 才失敗 —— 白跑了整個 build（~40 分鐘 / 數十 M token）。
- retry 救不了（缺的是計畫層 test-first 腿，retry 只重跑 P5），最終只能 abort + 重跑。

證據：`evidence/us040-monthly-dashboard/reports/pause-report.md`、`run-state.json`（risk_flags）、
`windows/p4-T13-r2.log`（builder 自述 “I’ll add only E2E coverage…”，照計畫忠實執行）。

## 2. 修補 1 — P4 對 L 軌 weak-test flag fail-fast（自癒 1A）

`driver/stations/p4-build.mjs`（green-checkpoint 區塊）+ `driver/context.mjs`（`weak_test_bounced`）

L 軌偵測到 `[test]` 任務 green-on-arrival 時：

1. 注入權威 hint（`weakTestLegHint`）：要 builder 改寫成「會先紅」的 vitest 測試；
2. **不** `finishTask`、`continue` → 重跑同一個 task 一次（每 task 上限一次，記在 `weak_test_bounced`）；
3. 若 bounce 後仍 green → `pauseRun` T1 `kind: weak-test-leg`（replan）。

效果：把「必然在 P5 失敗」的訊號從第 5 站提前到第 4 站建置當下。理想情況直接自癒補腿、免整輪重跑；
最差也只是早早 fail-fast，不再白跑。driver 仍是唯一權威（沙箱外 checkpoint），原則不變。

## 3. 修補 2 — P3/P1 上游偵測 e2e-only 任務

`driver/tasks.mjs`（新純函式 `e2eOnlyTestTasks`）+ `driver/stations/p3-plan.mjs`

啟發式：`[test]` 任務文字含 `e2e`/`playwright` 但不含 `unit`/`vitest`/`component test` ⇒ e2e-only。
命中者寫進 P3 digest `risk_flags`，而 digest risk_flags **會自動渲染進 L 軌核准簡報**
（`driver/render.mjs`）—— 你在 P3 核准點就看得到缺口，而非等 P5。對真實 US-040 tasks.md 驗證：
只標 T13，放過所有「unit + e2e」的任務。

## 4. 修補 3 — onw-conventions 慣例

`onw-conventions.md`（Stack-generic 段）新增「視覺/RWD/viewport 需求須有 vitest 腿，不可 e2e-only」。
此檔每個 P4 視窗注入給 builder，讓它**第一次**就給這類需求寫 vitest 紅→綠腿。

## 5. 修補 4 — codex 沙箱 vitest EPERM（研究結論）

### 機制（Windows 專屬）

codex 在 Windows 用 **「Windows restricted token sandbox」**（受限權杖）。佐證：
`codex sandbox --help` 明寫此字樣；`codex sandbox` 報 `CreateProcessAsUserW failed: 87`。
沙箱**能**啟動頂層命令（`codex sandbox -- node -e "..."` 可跑），但**該命令再 spawn 子程序會被擋**。
vitest/Vite 透過 esbuild 的子服務程序做轉譯 → 受限權杖在 spawn 時 EPERM（errno -4048）。
這是降權副作用，不是「禁 esbuild」的設計意圖。對 gating **無影響**（driver 的權威 checkpoint 在沙箱外跑）；
代價只是 builder 盲寫、偶有紅 checkpoint 重試，推高 token。

### 三個解法 a / b / c

**(a) codex 設定顆粒度放行 spawn — 實證不可行。**
用 `codex sandbox` 當零模型測試台復現 `spawnSync … EPERM`，再加最大權限
`-c sandbox_permissions=["disk-full-read-access","disk-full-write-access","network-full-access"]`
重測 —— **仍然 EPERM**。codex 的權限詞彙是 disk/network 範疇，**沒有**「允許子程序 spawn」這一項
（Unix 的 workspace-write 本就不限制 spawn，故無此旋鈕）。唯一能解 spawn 的是
`--dangerously-bypass-approvals-and-sandbox`（連網路+程序全解）—— 這會鬆動沙箱、**不採用**。

**(b) 目標專案改用 esbuild-wasm — 今日唯一可行的窄修法。**
esbuild-wasm 是 in-process WASM、**不 spawn 子程序**，所以在受限權杖下能跑
（已驗證：非 spawn 的 node 程式在 `codex sandbox` 下正常）。在目標 repo 的 vite/vitest 設定把
`esbuild` 別名到 `esbuild-wasm` 即可。**對沙箱零影響、屬目標端（非框架）改動**。代價：WASM 轉譯較慢，
拖慢 builder 的每次 vitest。

**(c) 升級 / 回報 codex-cli — 觀望。**
受限權杖擋巢狀 spawn 可能是 codex 在 Windows 的限制/bug；未來版本或解除。現版 0.138.0 無法，不能依賴，列管追蹤。

### 差異與效果速覽

| 解法 | 改在哪 | 是否鬆動沙箱 | 解 spawn? | 代價 | 採用 |
|---|---|---|---|---|---|
| (a) codex 權限 | 框架 adapter | 否（但實證無此旋鈕） | ✗ 實測仍 EPERM | — | ✗ 不可行 |
| (a′) dangerous-bypass | 框架 adapter | **是（破壞原則）** | ✓ | 全解沙箱 | ✗ 禁用 |
| (b) esbuild-wasm | 目標 repo 設定 | 否 | ✓ | 轉譯較慢 | ✔ 可選（cost-only） |
| (c) codex 升級 | 外部 | 否 | 未知 | — | ⏳ 觀望 |

### 建議

修補 4 純屬**降成本**，不影響正確性（1/2/3 已堵住 RQ-24 缺口）。(a) 實證死路、(a′) 禁用、(c) 觀望；
唯一可行是 (b)，且它是**目標端**改動、屬重跑時的選配。除非盲寫成本變痛，否則不急著做。

## 6. 驗證狀態

- 修補 2 單元測試（`driver-tests/weak-test-leg.test.mjs`）：2/2 pass。
- `gates.test.mjs`（FAIL→PASS 不變量，含全部改動）：35/0，核心 gate 無回歸。
- `core.test.mjs`：帶/不帶改動皆 9/1（那 1 是既有 Windows baseline）。
- 修補 1 整合測試：本機被既有的 P1 dry-run baseline 擋住（同一點也讓既有 `b2-lgate.test.mjs` 失敗），
  非本次改動造成；待 dry 套件正常綠的環境（CI）驗證。

## 7. 修補 4 的框架層根因解法（取代 §5「esbuild-wasm 是唯一」的暫時結論）

§5 把 esbuild-wasm 當唯一可行解，是因為當時把 codex 的 OS 沙箱當成承重的信任邊界。翻框架自己的設計文件後，這個前提是錯的：

- `driver/adapters/claude.mjs:21-23` 明寫：claude 無 OS 沙箱，「**the driver's diff guard stays the actual trust boundary（it already is for codex workspace-write）**」。
- `driver/recorder.mjs:14-25` 的 per-spawn pin 重驗，註解直指「Under adapters without an OS sandbox (claude -p) a mid-station main-tree edit must die at the very next piece of evidence」。

**真正的信任邊界**是四層、**與 OS 沙箱無關**：git worktree 隔離 ／ 每窗 diff-guard（`protected_globs`→T4）／ 每次 spawn 前重驗框架 pin（主樹/框架竄改→T4）／ ledger HMAC 鏈。框架**早已**用 claude adapter 無 OS 沙箱跑 P4，視為「same trust posture」。

### 解法

新增 `policy.windows.builder_sandbox`（預設 `"workspace-write"` = 維持現狀/Unix；設 `"bypass"` 時 codex builder 窗改用 `--dangerously-bypass-approvals-and-sandbox`，這是 codex 唯一允許沙箱內 spawn 子程序的模式）。只動 P4 builder 窗（`p4-build.mjs:418/953`），其餘窗（P1/P2/P5 read-only、P3 openspec-only）不變；resume 視窗由 session 繼承。

- 比 esbuild-wasm 根治：解的是「受限權杖擋**任何** spawn」，不只 esbuild；且 codex 與 claude 兩 adapter 信任姿態統一。
- **唯一失去**：OS 層 network isolation —— 不在威脅模型（tamper-evident、單機、可信 agent；claude adapter 也沒有）。寫入關押由 diff-guard + per-spawn pin 接手（框架本來就倚賴）。

### 測試背書（`driver-tests/builder-sandbox.test.mjs`，4/4 綠）

證明卸下 OS 沙箱後信任邊界仍成立：(1) diff-guard 攔截框架竄改 + 越界寫入；(2) frameworkDrift 偵測主樹框架被改；
(3) **recordRun 在框架漂移時拒跑 checkpoint（丟 `ONW_PIN_DRIFT`→T4）**；(4) codex buildArgv 接線（bypass/workspace-write/resume）。`adapter.test.mjs` 在有無此改動下皆 1/3（既有 baseline），零新增失敗。

### 怎麼啟用

框架預設不變（`workspace-write`）。要解 Windows EPERM：在目標的 `policy.json` 設 `windows.builder_sandbox: "bypass"`（重跑 D:\SDD-clean 時設它即可）。Unix 維持 `workspace-write`（spawn 本就放行，留著 OS 沙箱當免費防禦）。
