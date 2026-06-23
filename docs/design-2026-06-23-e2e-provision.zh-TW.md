# 設計 — e2e 環境:Pilot 檢查補裝 + driver 即時佈建

- **日期**:2026-06-23
- **分支**:`feat/p0-code-graph`
- **狀態**:設計待確認(確認後再寫 code)
- **動機**:0622 RMS run 的 e2e 在 P5 跑 1.8 秒就 `webServer exited early`,0 案例執行、被記成含糊的 advisory RED。根因是「環境沒人起 + RMS 的 webServer 只是 echo 佔位」。參考 `D:/kevin_workflow` 的 `environment-provisioner` 模式,把它對映進 ONW 的兩層架構。

---

## 1. 核心決策:兩層分工(誰檢查、誰補裝、誰啟動)

ONW 的關鍵架構事實:**`start` 之後 driver 全自動,Pilot/人插不進去**(S/M 全自動、L 只在 P3 暫停,P5 前無暫停點)。因此「流程中、使用前才啟動」**只能由 driver 做**。據此分三層:

| 角色 | 時機 | 職責 | 起 app server? |
|---|---|---|---|
| **Pilot** | `start` 前 preflight | **檢查 + 主動補裝/排除**靜態前提:裝 Playwright 瀏覽器、`npm install`、補 `.env`、確認 DB daemon 可達、檢查 `playwright.config` 合理。**能自己修的就修;不能的給確切指令並陪你弄到綠** | ❌ 不起 |
| **driver** | P5、跑 e2e 前一刻 | **即時佈建**:把 `.env` 帶進 worktree → prisma generate/push/seed → 起前後端 → 輪詢 health → 寫 `environment-ready.json` → 跑 Playwright → **`finally` teardown 殺進程樹** | ✅ 起 |
| **人** | preflight 期間(Pilot 陪同) | 只負責真的非自動不可的:**啟動 DB/Redis daemon**、提供密鑰(JWT_SECRET / ENCRYPTION_KEY 等) | — |

**Pilot preflight 不再是 fail-fast 拒跑**:它是「check → 能修就修 → 不能修就給指令、陪你修 → 綠了才 `start`」。只有你明確決定放棄(例如根本沒有 DB)才中止,且那是你的決定,不是它自動拒絕。

**為什麼 server 啟動放在 driver/P5,不放 Pilot**:① ONW run 開跑後人插不進去,P5 即時起最新鮮(對著剛建好的 worktree 程式);② server 是長駐進程,不該由 preflight 一路抱著穿越整個 build;③ 守住「Pilot 不長抱服務」的邊界。

---

## 2. `policy.json` 新增欄位(`project.e2e.provision`)

現有 `e2e` 區塊保持不動,**巢狀**加 `provision`。`provision` 缺省 / `enable:false` ⇒ 完全跳過佈建,P5 行為與今天逐字相同(向後相容)。

```jsonc
"e2e": {
  "enable": true,
  "argv": ["npx", "playwright", "test", "--retries=1"],
  "timeout_ms": 600000,

  "provision": {
    "$comment": "OPTIONAL. driver 在 P5 跑 e2e 前即時佈建全棧。enable:false / 缺省 ⇒ 不佈建(行為同今天)。所有 cwd 為 worktree 相對路徑(node_modules 已 junction、.env 由 env_files 帶入)。外部 daemon(DB/Redis)不在此啟動 — 由 Pilot preflight 檢查、由人啟動。",
    "enable": true,

    "env_files": ["src/backend/.env"],          // 從主樹複製進 worktree(.env 多半 gitignore,worktree checkout 不含),teardown 時清掉
    "db": {                                     // ↓ 對齊 kevin environment-provisioner Phase 3 逐字(非破壞性,無 --accept-data-loss)
      "steps": [
        { "label": "prisma-generate", "cwd": "src/backend", "argv": ["npx", "prisma", "generate"], "timeout_ms": 120000 },
        { "label": "prisma-db-push",  "cwd": "src/backend", "argv": ["npx", "prisma", "db", "push", "--skip-generate"], "timeout_ms": 120000 },
        { "label": "prisma-seed",     "cwd": "src/backend", "argv": ["npx", "ts-node", "prisma/seed.ts"], "timeout_ms": 120000 }
      ]
    },
    "servers": [
      { "name": "backend",  "cwd": "src/backend",  "argv": ["npm", "run", "start:dev"], "health_url": "http://localhost:4000/api/v1", "ready_timeout_ms": 60000 },
      { "name": "frontend", "cwd": "src/frontend", "argv": ["npm", "run", "dev"],       "health_url": "http://localhost:5173",        "ready_timeout_ms": 60000 }
    ],
    "smoke": {                                    // 選用;空 ⇒ 跳過。一個一次性 recordRun,非 200 視為 not-ready
      "label": "smoke-login",
      "cwd": "src/backend",
      "argv": ["node", "scripts/smoke.mjs"]
    },
    "cleanup_dirs": ["e2e/test-results", "e2e/playwright-report"]
  }
}
```

設計要點:
- **cwd 一律 worktree 相對**:`join(wt.path, step.cwd)`。不碰 `context.mjs` 的 `{ow}/{repo}` placeholder 解析(縮小改動面)。
- **`.env` 帶入 worktree**:`.env` 通常被 gitignore → `git worktree` 不會 checkout 它,但 server 啟動需要它。`env_files` 從主樹 `repoRoot` 複製進 worktree 對應路徑,teardown 時刪掉(worktree 反正 P6 會移除,複製進去不污染主樹)。
- **db 步驟用現成 `recordRun`**(一次性、跑到完、自動記帳)——零新基礎建設。
- **server 是唯一的新樣板**:spawn 後**不 await**,留著 handle/PID,輪詢 health_url(Node 內建 `http.get`,不依賴 curl)。
- **health 輪詢**:每 1s GET 一次 `health_url`,任一 2xx/3xx ⇒ ready;到 `ready_timeout_ms` 仍不通 ⇒ 該 server not-ready → 整體 blocked。

---

## 3. `environment-ready.json`(證據檔 + 握手)

寫到 `evidence/<id>/artifacts/environment-ready.json`,P5 讀它決定「跑 e2e」還是「記 blocked」。沿用 kevin 的握手精神。

```jsonc
{
  "status": "ready | blocked",
  "ts": "2026-06-23T...Z",
  "track": "L",
  "db": {
    "generate": "pass | fail",
    "push": "pass | fail",
    "seed": "pass | fail",
    "step_run_ids": ["run-...","run-...","run-..."]   // 對映 ledger run 事件,可審計
  },
  "servers": [
    { "name": "backend",  "pid": 12345, "health_url": "...", "health": "ok | timeout", "waited_ms": 8200 },
    { "name": "frontend", "pid": 12346, "health_url": "...", "health": "ok | timeout", "waited_ms": 5100 }
  ],
  "smoke": "pass | fail | skipped",
  "blocked_reason": null            // status=blocked 時填:哪一步、什麼原因(直接進 P5 的 blocked 記錄)
}
```

ledger 端:新增一個 `provision` 事件(station=p5)記 `status` + 摘要;db 各步本來就有 `run` 事件。**不動 schema 版本、不動 gate battery。**

---

## 4. driver 改動

### 4.1 新檔 `driver/provision.mjs`(約 ~150 行,半數複用現成原語)

```
export async function provision(ctx, state, wt)
  1. 解析 ctx.policy.project.e2e.provision;enable 假 / 缺 ⇒ return { skipped:true }
  2. copyEnvFiles(repoRoot → wt.path, env_files)            // fs.copyFileSync
  3. for step of db.steps: recordRun(...cwd=join(wt.path,step.cwd))  // 任一失敗 ⇒ blocked
  4. for s of servers: handle = spawnServer(s, wt.path)     // spawn 不 await,複用 win32SpawnArgs
                       await waitHealthy(s.health_url, s.ready_timeout_ms)  // http.get 輪詢
                       任一逾時 ⇒ blocked(已起的也要 teardown)
  5. smoke?(recordRun;非 0 ⇒ blocked)
  6. writeJson(environment-ready.json) + ledger.append("provision", {...})
  7. return { ready:true, handles, reportPath }   // 或 { ready:false, blocked_reason, handles }

export function teardown(handles)
  for h of handles: killProcessTree(h.pid)   // ← util.mjs 已存在,直接用
  removeEnvFiles(wt, env_files)
```

複用的現成東西:`recordRun`(recorder.mjs)、`killProcessTree` + `win32SpawnArgs`(util.mjs)、`spawn`(adapter 同款用法)、`readJson/writeJson`(util.mjs)。**唯一新肌肉 = 「spawn server 但不 await + 輪詢 health」。**

### 4.2 改 `driver/stations/p5-prove.mjs`(e2e 段,~+30/−8)

現在的 e2e 段(約 15 行)改成:

```js
const e2e = ctx.policy.project.e2e;
if (e2e && e2e.enable !== false && (state.track === "M" || state.track === "L")) {
  let handles = [];
  try {
    const prov = await provision(ctx, state, wt);     // skipped ⇒ 視為 ready(維持舊行為:直接跑 e2e)
    handles = prov.handles ?? [];
    if (prov.skipped || prov.ready) {
      const er = recordRun(ctx.ledger, ctx.evidenceDir, { station:"p5", label:"p5-e2e-advisory", argv:e2e.argv, cwd:wt.path, timeoutMs:e2e.timeout_ms, env:e2e.env });
      console.log(`[onw]   p5 e2e (advisory): ${er.ok ? "green" : "RED (non-gating)"} (run ${er.run_id})`);
    } else {
      // ★ 你的 B:blocked ≠ failed。記一筆 advisory blocked,不扣信心、不擋路
      recordE2eBlocked(ctx, prov.blocked_reason);
      console.log(`[onw]   p5 e2e (advisory): BLOCKED — ${prov.blocked_reason} (non-gating)`);
    }
  } finally {
    teardown(handles);                                 // ★ 一定殺 server、清 .env,即使上面爆掉
    cleanAdvisoryOutputs(wt.path, e2e.provision?.cleanup_dirs ?? e2e.cleanup_dirs);
  }
}
```

- `provision` 缺省(`skipped`)時 = 今天的行為(直接 `recordRun(e2e)`),**逐字相容**。
- `blocked` 是 advisory 記錄,**不附 verdict、不 bounce、不吃紅額度、不擋 P6**——和現在 RED 的非閘門性質一致,只是語義誠實。
- teardown 在 `finally`,且在 P6 移除 worktree **之前**(P5 結束就清),避免 junction/檔案鎖。
- **resume 安全**:`t5_accepted` 早返回路徑在 e2e 段之前,佈建天生不會重跑。

---

## 5. Pilot preflight:檢查 + 補裝 + 陪你到綠(PILOT.md 新增)

在 §2 preflight 加一步(`start` 前)。**這層只裝靜態前提、不起 app server**;不過的項目能自己修就修,不能就給指令、陪你修,**不自動拒跑**。

```
e2e readiness（只在你回答「這次要納入 e2e」時做;track 在 P2 才定,故用詢問)

逐項 check → remediate → re-check:
  □ Playwright 瀏覽器      未裝 → Pilot 跑 `npx playwright install`            ← Pilot 自己修
  □ backend/frontend deps  缺   → Pilot 跑 `npm install`(對應目錄)             ← Pilot 自己修
  □ .env 在且關鍵鍵齊全     缺檔 → 從 .env.example 複製;缺密鑰 → 列出哪幾個鍵,請你填  ← 半自動:檔 Pilot 補、密鑰你給
  □ DB daemon 可達          沒起 → 給確切啟動指令,陪你起(可代跑你授權的指令)        ← 需要你的 DB,但 Pilot 全程引導
  □ Redis(若專案用)        同上
  □ port 一致性            policy.provision 的 frontend port(5173)= playwright.config `baseURL`?
                           backend port(4000)= 後端實際 port?不一致 → 指出(例如 RMS webServer
                           echo 寫 3000/4000 但 baseURL 是 5173)、建議校正           ← 在 preflight 就抓出來,不必 driver 解析 .ts

全綠(或你明確選擇不跑 e2e)→ 才 `node onw start`。
```

- Pilot **可自己做**:裝瀏覽器、`npm install`、複製 `.env.example`、跑你授權的一次性指令。
- Pilot **不做**:啟動 app 的前後端(那是 P5/driver);無中生有密鑰;替你裝/起 DB daemon 本體。
- 微調現有 §2.5 與 §9 那句「Pilot cannot start services」→「Pilot 可裝瀏覽器/相依、可探測與引導,但 **app server 由 driver 在 P5 即時起**、**DB daemon 由你起**」。

---

## 6. 不變 / 圍堵(為什麼風險低)

- e2e 維持 **advisory**:佈建/server 即使全爆,最糟只記 `e2e: blocked`,**不可能讓 run 失敗、不吃紅額度、不擋 P6**。整件事在沒有閘門權力的側通道上。
- 不動:`recordRun`、ledger 鏈/HMAC、gate battery、P0–P4、P6、schema 版本、tamper pin 名單(新檔 `provision.mjs` 屬框架 surface,自動納入 P0 pin)。
- DB daemon、密鑰仍是人的責任(Pilot 引導),符合「driver 不碰外部 daemon」。

---

## 7. 改動量總估

| 檔案 | 改動 | 量級 |
|---|---|---|
| 新 `driver/provision.mjs` | provision + teardown + waitHealthy | ~150 行(半數複用) |
| `driver/stations/p5-prove.mjs` | e2e 段包 provision→e2e→teardown + blocked 分支 | ~+30 / −8 |
| `policy.json` | `e2e.provision` 區塊 | +~25(純加、向後相容) |
| `PILOT.md` | preflight readiness 步驟 + 邊界微調 | 純文件 +~25 |
| `driver-tests/gates.test.mjs` | provision skip=no-op、blocked≠failed 路由 | +~25 |

≈ 一個新 ~150 行模組 + 跨 3 檔約 50 行編輯。中等、可控、低風險(全在 advisory 旁支)。

---

## 8. 決策(大多已由 kevin 慣例定案)

ONW 是 kevin 的下游,目標(含 RMS)都是 kevin 產物、形狀穩定且已知,故 policy 預設**直接抄 kevin canonical shape**,多數決策無需臆測。

| # | 決策 | kevin 怎麼做 / 結論 | 還需你拍板? |
|---|---|---|---|
| 1 | `.env` 帶入 worktree | kevin 不用 worktree(就地建),所以這條 **kevin 沒答案,是 ONW worktree 隔離的特有稅**。`.env` 在 `src/backend/.env`(kevin 慣例),用 `env_files` 從主樹複製進 worktree、teardown 清掉。替代(server 從主樹起)會測到主樹而非變更碼,不採用 | 確認複製法 OK |
| 2 | seed 動哪個 DB | kevin 的 provisioner **本來就 push+seed `DATABASE_URL` 指的那個庫**(灌 admin@humanai.local 等測試帳號)——即 kevin 把該庫當可重置測試庫。RMS 的 `.env` 已指向 kevin 那個可 seed 的庫,故沿用即可。**已對齊 kevin、去掉我多加的 `--accept-data-loss`(較不破壞)** | ⚠ 只需你確認那個 DB 確實是可重置測試庫(kevin 一向如此假設) |
| 3 | health 探測 | kevin 用 `curl` 30 次輪詢;ONW driver 內部改用 **Node 內建 `http.get`**(免外部依賴、Windows 穩),health 預設 backend `/api/v1`、frontend `/`(kevin 慣例) | 採 Node http.get,OK? |
| 4 | advisory vs gating | **kevin 是 gating**(blocked/skip 就不能 all-pass)。ONW 現為 advisory。建議:**先 advisory 跑穩,再升 gating**——provisioner 還沒驗證前就 gating,會讓佈建不穩直接擋 land。kevin 的 gating 是「賺來的」終點,不是起點 | 你要直接跟 kevin 一樣 gating,還是先 advisory? |
| 5 | server/db 指令與 port | **全抄 kevin canonical**:backend `src/backend` `npm run start:dev` @4000 health `/api/v1`;frontend `src/frontend` `npm run dev` @5173;db `generate→push→ts-node prisma/seed.ts`;env `src/backend/.env`。RMS webServer echo 寫的「3000/4000」是它佔位字串寫錯,**canonical 是 4000/5173**;port 一致性由 Pilot preflight 檢查(§5),不靠 driver 解析 .ts | 確認照 kevin 預設 |

**淨剩真正要你回的只有兩點**:**②** 那個 DB 是可重置測試庫嗎(風險確認)、**④** e2e 要 advisory 起步還是直接 gating(跟 kevin 對齊程度)。其餘 ①③⑤ 都已由 kevin 慣例定案,你說「OK 照 kevin」即可。
