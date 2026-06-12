# ONW2 真實 repo pilot — runbook ＋ 待辦交接

> **這份檔案的用途**：把「下一步該做什麼＋怎麼做」釘進 git，讓**任何 agent、任何機器**
> （clone 到就有）都能接手——不依賴某台機器的 `~/.claude` 記憶。

## 待辦狀態（2026-06-08，HEAD `da8364b`）

B0–B3 的**離線部分全部完成**：driver 七站、信任鏈、真三軌、配給、grill 偏差全修
（D1–D7＋兩 pilot 校準項）、藍圖逐節 conformance 稽核、provisional §15 校準、正式規格 v2
（`specs/v2/`，en 單源＋zh 鏡像＋CI 結構比對，斷 G11）。**71 driver 測綠、B0 證據 audit 9/9**。

**唯一掛起的 acceptance**（藍圖 §14 B3 白紙黑字、本質需真 repo）：

> ☐ 拿一個**真實（非樣本）repo** 跑 pilot 落地，用其 metrics 把 provisional 數字定版。

這份 runbook 就是執行那一條。跑完它 → B3 打勾 → 接 B4（見末節）。

## 前置條件（缺一不可）

1. **目標**：一個 **git repo**，有**跑得動的測試套件**，是 **brownfield**（有既有碼可改）。
   工作樹必須 **clean**（P0 在 start 時強制檢查）。
2. **adapter 已登入**（機器級、不在 repo 內）：`codex`（預設）或 `claude`。
   `which codex && codex --version`／`which claude` 應有版本。**新機器要先裝＋登入。**
3. **一條變更 story**（markdown）：清楚的使用者故事句子（P1 會逐字 quote 當 `user_story_quote`，
   故事裡要有可引用的原句）＋ acceptance ＋ non-goals。範例見末節。

## 設定（把 ONW2 掛上目標 repo）

ONW2 的既定用法是 **`one-n-workflow/` 掛在目標專案根目錄**。對一個全新真實 repo：

```bash
# 1) 把框架放進目標 repo 根（排除 evidence/——那是 run 產物）
#    從本框架 repo 複製：bin driver schemas runtime tools scripts templates policy.json AGENTS.md PILOT.md REFERENCE.md
#    （specs/docs/legacy 為參考可一併帶；evidence/ 不要帶）
rsync -a --exclude evidence/ /path/to/one-n-workflow/  <target-repo>/one-n-workflow/

# 2)（可選）裝目標 repo 根的薄殼入口（AGENTS.md thin shell）
node <target-repo>/one-n-workflow/scripts/install-runtime-entrypoints.mjs --target-root <target-repo>

# 3) 把測試指令配成「這個 repo 的」測試指令
#    編輯 <target-repo>/one-n-workflow/policy.json 的 project.test：
#    預設＝fast 行為套件 {"argv":["node","{ow}/tools/fast-test/run.mjs"],"timeout_ms":300000}（跑 tsc+jest+vitest，全綠才算）；
#    非 node 專案改成你的測試指令（pytest / go test …），須維持「任一失敗即非零退出」
```

關鍵設定事實：
- `policy.json` `windows.adapter`：`"codex"`（預設）或 `"claude"`。
- `policy.json` `tracks.forced: null`（真三軌）、`tracks.prejudge.s_max_story_lines: 30`
  （story ≤30 行 → merged S 拓撲＝最便宜的 4 窗、零人工）。**第一條 pilot 建議用小型 additive
  變更走 S 軌**：最省 token、驗證 merged 併窗＋零人工 S 路徑。
- 帳本 HMAC 鑰匙在 **倉外**：`$ONW_KEY_DIR/keys` 或 `~/.onw/keys`（缺則自動生）。新機器會生新鑰匙——
  對新 pilot 無妨（舊機器的證據才需舊鑰匙驗）。

## 跑 pilot

```bash
# 從「目標 repo 根」（含 one-n-workflow/ 的那層）執行：
node one-n-workflow/bin/onw.mjs start <change-id> --story change-requests/<story>.md
node one-n-workflow/bin/onw.mjs status                 # ≤100 行恢復索引
node one-n-workflow/bin/onw.mjs resume <change-id>     # 暫停/崩潰後同一入口續跑
node one-n-workflow/bin/onw.mjs decide <change-id>     # ⚠ TTY 互動決策（人工核准唯一入口）
node one-n-workflow/bin/onw.mjs audit  <change-id>     # 離線跑完整 gate 電池
```

**預期行為**：
- S/M 軌 **0 人工**，全自動跑完七站落地。
- **L 軌會在 P3 後停一次**（T2 常設核准）：終端跑 `onw decide <id>`，讀 ≤200 行核准簡報，
  approve/reject。**這一步必須真人在 TTY**——agent 不能代跑（信任邊界；指令 `node one-n-workflow/bin/onw.mjs decide <id>`）。保護路徑命中或中途升 L
  也會停。
- 任何 T1–T5 暫停都產 `pause-report.md`（≤150 行、可讀可恢復）；`resume` 接回。
- 落地後：`evidence/<id>/metrics.json`＋`reports/land-report.md`（人事後抽查面）。

## 成功判準 ＋ pilot 後待辦

**這條 pilot 成功** = run_status `landed`、`node one-n-workflow/bin/onw.mjs audit <id>` 全 PASS、land-report 的 RQ verdict 與
diff 合理。

接著（B3 acceptance 收尾）：
1. 讀 `evidence/<id>/metrics.json` 的真實 per-station tokens／窗數／bounces。
2. 用真 metrics **逐項定版** `docs/b3-provisional-calibration.zh-TW.md` 裡標 provisional 的數字
   （特別是 §15 注入上限、風險門檻 M≥3/L≥7、D2 churn 權重）→ 改進 `specs/v2/en+zh/07-targets.md`
   （拿掉 *provisional* 標記，跑 `node scripts/check-spec-parity.mjs` 確認 en/zh 仍同步）。
3. 此時 **B3 acceptance 打勾**。

## 接著就是 B4（預設 auto）

B4 的框架姿態**已經在**（預設 mode=auto、S/M 0 gate、L 留 T2——磁碟已確認），所以 B4 不是建構、
是**用真實里程驗證**：

- 驗收 = **連續 3 個 S/M 變更零人工觸碰**（觸發器命中除外）、每次暫停 pause-report 可讀可恢復、
  事後審計無漏網 drift。**這條 pilot 就是三趟裡的第一趟。**
- 再跑 2 個 S/M 變更（手不碰）。
- 把實際觀察到的 **async 抽查節奏寫成文**（人多久翻一次 land-report、看什麼；land-report 已印
  「~45% 仍需再修，全自動 ≠ 免審計」）。
- 三趟齊 + 節奏成文 → B4 打勾。

## Story 範例（P1 可逐字 quote 的格式）

```markdown
# Story: <一句話標題>

As a <角色> I want <能力>, so that <好處>.   ← P1 會逐字引用這種句子當 user_story_quote

## Acceptance
- AC1: <可客觀檢查的判準>
- AC2: 既有 <X> 行為不變

## Non-goals
- <不做的事>
```

## 疑難排解速查

- **start 報 not clean tree**：先 commit/stash 目標 repo 的工作樹。
- **P0 red-baseline T1**：目標 repo 的測試套件本來就紅——先把基線弄綠（或人工接受紅基線）。
- **adapter 失敗**：`codex`/`claude` 沒登入或版本不符；先在終端手動跑一次確認可用。
- **L 軌卡住**：需要真人 `onw decide`（TTY）；CI/headless 無法代跑 L 核准。
- **改了 `one-n-workflow/**` 害 T4**：run 中**絕不可**編輯框架任何檔（含 docs/AGENTS.md，都在 pin 內）；
  框架/文件編輯一律 run 間做。
