> **Moved.** This project now lives in [j172/agent-tools/muse-inbox](https://github.com/j172/agent-tools/tree/main/muse-inbox), with its full history. This repository is archived and read-only.

# muse-inbox

English | [繁體中文](#繁體中文)

A small task inbox that lets an agent such as Claude Code hand work to **Meta Muse** (which has no direct connection to other agents), as a Cloudflare Worker + D1 database speaking MCP over HTTPS. Free plan is enough.

```
Claude Code ──post_task──▶  inbox (MCP over HTTPS)  ◀──claim_task / complete_task── Muse (scheduled poll)
```

Inspired by [alan8983/muse-mcp-bridge](https://github.com/alan8983/muse-mcp-bridge) (MIT). This is an independent implementation written from scratch; only its README was used as a design reference.

## What we do differently

Muse's connector calls show **no approval card**: whatever sits in the inbox runs. So the safety has to live on the server, not in Muse's good manners.

- **Server-side default-deny kind whitelist.** The `claude` token may post only `ping`, `read_check` and `fill_stop` (read and report; or fill a form and stop before submitting). Any other kind (`submit`, `post`, `save`, `delete`, `send`, `pay`, `change_setting`, unknown names) is rejected **before anything is stored**. Adding a kind is a code change with a test, never a runtime setting.
- **Real-world approval stays with the human.** State-changing steps never go through the inbox: the human says "go ahead" in the Muse chat.
- Per-identity permissions in code: each identity claims and completes only mail addressed to itself. `claude` posts only the three whitelisted kinds to `muse` (and acknowledges the `note`/`report` mail it receives); `muse` posts only `note`/`report` back and cannot queue work for itself. A repeated identity or one token shared by two identities makes the whole `TOKENS` secret invalid (500), so one identity can never act as the other.
- Credential-looking text (bearer strings, `password=...`, long opaque runs) is refused in payloads and results, so tokens never travel through tasks.
- Stateless, idempotent, no runtime dependencies: dedupe key, lease with attempt cap (3 expired leases = failed), `complete_task` is a no-op the second time, `not_before` (at most 30 days ahead), per-sender open-task cap (unclaimed notes expire after 7 days, other unclaimed tasks after 30, so the cap cannot stall), 30-day retention cron.
- `fill_stop` is enforced to **one attempt on the server**: if its lease expires it is failed, never re-issued.

## Tools

| Tool | Purpose |
|---|---|
| `post_task(to, kind, payload?, key?, not_before?)` | Send a task. Same `key` again returns the existing task (`deduped: true`). `not_before` = ISO time with offset. |
| `claim_task()` | Take the oldest eligible task addressed to you; leased for `LEASE_SECONDS` (default 600). The reply includes `allowed_actions` text from the server for that kind. |
| `complete_task(id, result?, status?)` | `done` or `failed`. A second call is a no-op returning the stored outcome. |
| `get_task(id)` / `list_tasks(status?, limit?)` | Tasks you sent or received. |

Identity comes from the bearer token, never from arguments. Kind payloads: `read_check` and `fill_stop` require `goal`, `site_account`, `forbidden`, `success_criteria`, `context` (non-empty strings); `fill_stop` is forced to `max_attempts: 1`.

## Setup (free Cloudflare account, workers.dev URL, no domain needed)

```bash
npm install
cp wrangler.example.jsonc wrangler.local.jsonc      # untracked; fill in your own values
npx wrangler d1 create muse-inbox                    # copy the printed database_id into wrangler.local.jsonc
npx wrangler d1 migrations apply muse-inbox --remote --config wrangler.local.jsonc
npm run deploy
npx wrangler secret put TOKENS --config wrangler.local.jsonc   # type: claude:<token1>,muse:<token2>
```

Make two tokens (>= 24 chars each): `node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"` (run twice). Never put tokens in files, chat or task payloads. Endpoint: `https://muse-inbox.<your-subdomain>.workers.dev/mcp`; `GET /health` answers `ok`.

Claude Code: `claude mcp add --transport http --scope user muse-inbox https://<host>/mcp --header "Authorization: Bearer <claude token>"` (or keep the token in an environment variable).
Muse: paste [`docs/muse-connector-prompt.md`](docs/muse-connector-prompt.md) into the Muse chat; give Muse the muse token through its secure credential flow.

Tests: `npm test` (Node >= 22.23.4, real SQLite, no network), `npm run typecheck`.

## Threat model

| Concern | What we do | What we do not claim |
|---|---|---|
| Claude (or anyone with the claude token) queues something destructive | Default-deny whitelist on the task **kind**, enforced before storing | Free-text fields (`goal`, `context`, `success_criteria`...) are read and acted on by Muse, and there is **no verb filter**: a `read_check` whose goal says "submit the form" is accepted. The kind whitelist limits what can be queued, not what the text asks. The real guard for any state change is the human saying "go ahead" in the Muse chat, plus Muse's own instructions (see the prompt in `docs/`) |
| Token theft | Per-identity tokens compared by SHA-256 digest; wrong token = empty 401; tokens never logged or echoed; rotate with `wrangler secret put` | A leaked muse token can claim tasks and read results addressed to muse |
| Secrets leaking through tasks | Credential-looking text rejected in payloads/results | Heuristic, not a guarantee |
| Replays/double delivery | Dedupe key, leases, idempotent complete | A task can run twice if Muse is slower than the lease, so use read-only or fill-and-stop kinds |
| Abuse/cost | Payload <= 16 KB, 100 open tasks per sender, free-plan limits | No rate limiter beyond Cloudflare's own |

## License

MIT, see [LICENSE](LICENSE).

---

## 繁體中文

讓 Claude Code 這類 agent 把工作交給 **Meta Muse**（Muse 無法直接連其他 agent）的小型任務信箱：Cloudflare Worker + D1，以 HTTPS 提供 MCP，免費方案即可。

靈感來自 [alan8983/muse-mcp-bridge](https://github.com/alan8983/muse-mcp-bridge)（MIT）。本專案為獨立從零撰寫，只參考其 README 的設計。

### 我們的不同之處

Muse 的連接器呼叫**不會出現核准卡**：信箱裡有什麼就會被執行。所以安全必須放在伺服器端，而不是靠 Muse 自律。

- **伺服器端預設拒絕的任務種類白名單**：`claude` 權杖只能送 `ping`、`read_check`、`fill_stop`（只讀回報；或填表但在送出前停下）。其他種類（`submit`、`post`、`save`、`delete`、`send`、`pay`、`change_setting`、未知名稱）在**寫入資料庫之前**就被拒絕。新增種類要改程式並附測試，不是執行期設定。
- **真實世界的核准留給人**：會改變狀態的動作不走信箱，由人在 Muse 對話中說「可以」。
- 權限依身分寫在程式裡：`claude` 能送給 `muse`，但不能 claim／complete；`muse` 只能 claim／complete 自己的任務，且只能回送 `note`／`report`；Muse 不能替自己排工作。
- 看起來像憑證的文字（Bearer、`password=...`、長亂碼）在內容與結果中一律拒收，權杖不會經由任務外流。
- 無狀態、冪等、零執行期相依：去重 key、含次數上限的租約（租約過期 3 次即失敗）、`complete_task` 第二次呼叫為 no-op、`not_before`、每個寄件者待處理上限、30 天保留的排程清理。

### 工具

`post_task`、`claim_task`、`complete_task`、`get_task`、`list_tasks`，用法同上表。身分一律來自 Bearer 權杖，不來自參數。`read_check` 與 `fill_stop` 的內容必須有 `goal`、`site_account`、`forbidden`、`success_criteria`、`context`（非空字串）；`fill_stop` 強制 `max_attempts: 1`，且伺服器端只允許一次嘗試（租約過期即失敗，不會重派）。

### 安裝（免費 Cloudflare 帳號，使用 workers.dev 網址，不需網域）

步驟同上方 Setup。權杖用 `node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"` 產生兩組（各 24 字元以上）；`TOKENS` 以 `wrangler secret put` 自行輸入，不要寫進檔案、對話或任務內容。Muse 端把 [`docs/muse-connector-prompt.md`](docs/muse-connector-prompt.md) 貼進 Muse 對話，muse 權杖透過 Muse 的安全憑證流程提供。

### 威脅模型

見上方表格：我們保證「claude 權杖永遠無法排入改變狀態的**種類**」，但自由文字欄位（`goal`、`context`、`success_criteria` 等）由 Muse 閱讀並執行，**沒有動詞過濾**：goal 寫「送出表單」的 `read_check` 也會被接受；真正的把關是人在 Muse 對話中說「可以」，以及 Muse 自己的指示（見 `docs/` 的提示）。我們也不保證 Muse 自身瀏覽器行為；洩漏的 muse 權杖可領取並讀取送給 muse 的任務；憑證偵測為啟發式；租約過期可能重複執行，所以只允許唯讀或填到送出前為止的種類。

### 授權

MIT，見 [LICENSE](LICENSE)。
