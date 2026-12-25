# Krikbuzz Live

Real-time cricket match centre built as a TypeScript monorepo (`/server` + `/web`).

For system diagrams, PostgreSQL/Drizzle data model, real-time protocols, and engineering trade-offs, see [ARCHITECTURE.md](ARCHITECTURE.md).

## Stack
- **Backend (`/server`)**: Node.js, Express, TypeScript, Drizzle ORM, Neon PostgreSQL (`pg`), native `ws` WebSockets, optional Redis pub/sub (`redis`), Zod validation, JWT auth (`jsonwebtoken` + `bcryptjs`), Google Gemini API (`GEMINI_API_KEY`) with optional `groq` / `openrouter` fallback.
- **Frontend (`/web`)**: React, Vite, TypeScript, Tailwind CSS, `lucide-react` icons (mobile-first broadcast PWA with Service Worker, offline scorecard cache, Web Speech API voice Q&A, and opt-in wicket notifications).
- **Tooling**: npm workspaces, `concurrently`, `tsx`, `drizzle-kit`, Node built-in `node:test`.

## Setup (Local Dev)

### Prerequisites
- Node.js 20+ (tested with `node --import tsx --test`)
- npm 9+
- A PostgreSQL database (Neon pooled endpoint recommended with `?sslmode=verify-full`)
- Optional: a Google Gemini API key (`GEMINI_API_KEY`)

### Steps
1. Copy `.env.example` to `.env` and fill in `DATABASE_URL`, `JWT_SECRET`, `ADMIN_PASSWORD`, and optionally `GEMINI_API_KEY`:
   ```bash
   # macOS / Linux / Git Bash
   cp .env.example .env

   # PowerShell
   Copy-Item .env.example .env
   ```
2. Install workspace dependencies:
   ```bash
   npm install
   ```
3. Push the Drizzle schema to PostgreSQL and seed matches + admin account:
   ```bash
   npm run db:push
   npm run db:seed
   ```
4. Start backend and frontend in dev mode:
   ```bash
   npm run dev
   ```
   - Backend API: `http://localhost:3001`
   - WebSocket: `ws://localhost:3001/ws?matchId=demo&since=0`
   - Frontend (Vite dev server with `/api` and `/ws` proxy): `http://localhost:5173`
   - Separate scripts are also available: `npm run dev:server`, `npm run dev:web`
5. Run unit tests (no server, database, or `.env` required):
   ```bash
   npm test
   ```
6. Verify the full API and WebSocket contract (while the server is running):
   ```bash
   npm run test:api
   ```

## Environment Variables (`.env.example`)

Copy [`.env.example`](.env.example) to `.env`. Never commit `.env` or real credentials.

| Variable | Default | Required | Purpose |
| --- | --- | --- | --- |
| `PORT` | `3001` | No | HTTP/WS server port (injected by host in production) |
| `CORS_ORIGIN` | `http://localhost:5173` | No | Allowed CORS origin(s), comma-separated (`localhost` / `127.0.0.1` ports are also permitted) |
| `DATABASE_URL` | — | **Yes** | Neon **pooled** PostgreSQL connection string (`-pooler.`) with `?sslmode=verify-full` |
| `JWT_SECRET` | — | **Yes** | Strong random secret used to sign Bearer JWTs |
| `JWT_EXPIRES_IN` | `7d` | No | JWT expiry duration passed to `jsonwebtoken` |
| `ADMIN_EMAIL` | `admin@krikbuzz.live` | No | Seeded admin account email |
| `ADMIN_PASSWORD` | `""` | Recommended | Seeded admin account password (admin row is skipped when empty; required by `npm run test:api`) |
| `ADMIN_NAME` | `Match Referee` | No | Display name for seeded admin account |
| `GEMINI_API_KEY` | `""` | No | Google Gemini API key (enables AI commentary, moderation & `/ask` phrasing) |
| `GEMINI_MODEL` | `gemini-flash-lite-latest` | No | Single fallback Gemini model if `GEMINI_MODELS` is unset |
| `GEMINI_MODELS` | `gemini-flash-lite-latest,gemini-3.1-flash-lite,gemini-3.5-flash-lite` | No | Comma-separated failover order; remembers last working model |
| `LLM_FALLBACK_PROVIDER` | `""` | No | Optional second LLM provider tried after Gemini fails/opens circuit (`groq` \| `openrouter`) |
| `LLM_FALLBACK_API_KEY` | `""` | No | API key for the optional fallback provider |
| `LLM_FALLBACK_MODEL` | `""` | No | Model override for fallback provider (defaults: `llama-3.1-8b-instant` for `groq`, `google/gemini-2.0-flash-lite-001` for `openrouter`) |
| `DEMO_SIMULATOR_INTERVAL_MS` | `2500` | No | Fixed-rate `demo` simulator cadence in ms (minimum `1000`) |
| `DEMO_RETENTION_DAYS` | `3` | No | Retention window for completed `demo` cycles (minimum `1`) |
| `ENABLE_DEMO_SIMULATOR` | `true` | No | Set `false` to disable automatic `demo` ball generation on boot |
| `ENABLE_AI_COMMENTARY` | `true` | No | Set `false` to keep ball-data-only template commentary even when an LLM key is set |
| `REDIS_URL` | `""` | No | Optional Redis connection URL enabling multi-instance WebSocket pub/sub (`krikbuzz:ws:events`); inactive when empty |
| `VITE_API_URL` | `""` (`http://localhost:3001` in `.env.example`) | No | Frontend API base URL for local dev (**omit in production single-service builds**) |
| `VITE_WS_URL` | `""` (`ws://localhost:3001` in `.env.example`) | No | Frontend WebSocket base URL for local dev (**omit in production single-service builds**) |

> Test script overrides (not needed at runtime): `BASE` (used by all `server/scripts/*.mjs` and `verify-api.ts`) and `TEST_BASE_URL` (fallback in `verify-api.ts`), defaulting to `http://localhost:3001`.

## Test Logins

Do **not** commit real passwords in docs or source control.

| Role | Email | Password | How created |
| --- | --- | --- | --- |
| `admin` | `ADMIN_EMAIL` (default `admin@krikbuzz.live`) | Value of `ADMIN_PASSWORD` in your `.env` | Created/promoted automatically by `npm run db:seed` (and on server boot) when `ADMIN_PASSWORD` is set |
| `fan` | Any email | Min 6 chars | Self-register via UI (**Sign In → Sign Up**) or `POST /api/auth/signup` (server always enforces `role: "fan"`) |
| `fan` (script fixture) | `a@b.com` | `Pass1234` | **Not seeded automatically.** Required only by `npm run test:contract` (`server/scripts/verify.mjs`) and `npm run test:predict` (`server/scripts/predict-test2.mjs`). |

To create the optional fan fixture account for `test:contract` and `test:predict`:
```bash
curl -X POST http://localhost:3001/api/auth/signup \
  -H "Content-Type: application/json" \
  -d '{"email":"a@b.com","password":"Pass1234","name":"Test Fan"}'
```

Seeded matches:
- `demo` — **India vs Australia — Live Thriller** (`T6`, 6 overs/innings, Wankhede Stadium, Mumbai). Always-live auto-simulator looping across cycles when `ENABLE_DEMO_SIMULATOR=true`.
- `eng-sa-clash` — **England vs South Africa — Super Sixes** (`T6`, 6 overs/innings, Lord's, London). Starts as `upcoming` with no background loop (admin can step/start via `/api/matches/eng-sa-clash/simulate`). Note: `runSeed()` resets `eng-sa-clash` status to `upcoming` on server restart.

## Feature Status

| Feature | Status | Notes |
| --- | --- | --- |
| Auth & RBAC (`signup`, `login`, `me`) | **Implemented** | `bcryptjs` (cost 10), stateless JWT Bearer auth, server-enforced `role: "fan"` on signup, 20 req / 60s per-IP rate limit on auth routes. |
| Multi-match centre (`demo`, `eng-sa-clash`) | **Implemented** | Lightweight `GET /api/matches` summaries with score line, `lastSeq`, and `wsViewers`; full `GET /api/matches/:id` scoreboard + `inningsSummaries`. |
| Real-time ball streaming (`WS /ws`) | **Implemented** | Paged replay (`50` first page, `500` subsequent), `1 MiB` `bufferedAmount` backpressure, live frame buffering & dedup, single-serialize broadcast, `25s` ping/pong heartbeat, client exponential backoff reconnect (`1s` → `8s`), graceful `wsHub.close()` on shutdown. |
| Historical ball catch-up (`GET /api/matches/:id/balls`) | **Implemented** | Indexed `(match_id, seq)` query, strictly `seq > since`, no hidden row limit, gzip compression above `1024` bytes. |
| Live scoreboard & scorecard | **Implemented** | Derived strictly from recorded cycle deliveries: runs, wickets, legal balls, overs, CRR, RRR, target, live chase `resultText`, batting/bowling tables, extras breakdown, partnership, current over pills. |
| Ball-by-ball commentary | **Implemented** | Immediate varied ball-data-only template line + async AI enrichment (only when ≥1 WS viewer is connected), validated for ≤20 words, 1 sentence, and allowed player names only. |
| AI innings summary (3 highlights) | **Implemented** | Triggered when Innings 1 or Innings 2 ends. Generates a headline + 3 grounded highlights (top batter, top bowler/extras, highest-scoring over + boundaries), optionally rephrased by Gemini with exact-number validation (`source: "gemini" \| "live-stats"`), broadcast over WS (`type: "innings_summary"`), and returned on `GET /api/matches/:id`. |
| Over run predictions & leaderboard | **Implemented** | Buckets `0-5`, `6-10`, `11+`; exact `+10`, adjacent `+3`, opposite `0`; HTTP `409` for started/passed/duplicate overs and completed non-demo matches (queues `demo` rollover picks onto `currentCycle + 1`); async over-end settlement + startup/rollover reconciliation; `void` rows excluded from counts/accuracy. |
| Live fan chat & moderation | **Implemented** | Auth required, `5 msgs / 10s` per-user sliding-window limit (`429` with `retryAfterSeconds` shown in UI), local leetspeak/symbol/regex pre-check (`422`), Gemini moderation (`3s` timeout, fail open), WS broadcast. |
| Ask AI + Voice Q&A (`POST /api/matches/:id/ask`) | **Implemented** | Local intent routing across 21 match intents + `off_topic` refusal (never calls Gemini for off-topic/unmatched questions), DB-computed facts, optional Gemini/fallback phrasing (`2.5s` timeout) validated to preserve exact numbers. `15 req / 30s` rate limit. Includes Web Speech API (`SpeechRecognition` / `webkitSpeechRecognition`) mic input button with auto-submit. |
| Admin Umpire Console (`POST /api/matches/:id/simulate`) | **Implemented** | Admin-only random ball, forced outcomes (`Dot`, `+1`, `4!`, `6!`, `W`, `WD`, `NB` in UI; API also accepts `runs: 2\|3`, `noball` bat runs, `count` 1–12), start/stop auto loop. `bye`/`legbye` are generated randomly by the engine but not exposed as UI buttons or forced API outcomes. |
| Demo cycle retention | **Implemented** | Hourly background cleanup deletes completed `demo` cycles older than `DEMO_RETENTION_DAYS`, skips during active WS replays, never resets `matches.last_seq`. |
| LLM failover & circuit breaker | **Implemented** | Ordered `GEMINI_MODELS`, remembers last working model, opens circuit `60s` after 3 total failures (or `15m` / `Retry-After` on `429` quota), optional `groq` / `openrouter` fallback, per-minute metrics log. |
| Mobile-first responsive & accessible UI | **Implemented** | Desktop 2-column match centre + mobile 5-tab bottom nav (`Live`, `Card`, `Predict`, `Chat`, `Ask AI`), skip-to-content link, `:focus-visible` outlines, pinch-zoom enabled, `AuthModal` dialog/focus-trap/`Escape`, `role="tablist"`/`tab` + arrow-key nav, `aria-live` updates, `role="alert"` errors, descriptive `BallBadge` labels, loading skeletons, and Retry banner. |
| Offline PWA scorecard | **Implemented** | `manifest.webmanifest`, SVG app icon, Service Worker (`sw.js`: cache-first static shell, network-first + cache fallback for `/api/matches/*` GET), and `localStorage` scorecard + innings-summary snapshot fallback with offline status banner. |
| Wicket browser notifications | **Implemented** | Opt-in header bell toggle using `Notification` API / Service Worker `showNotification` for live wicket balls only (`seq`-deduplicated so WS replay never spams old wickets). |
| Multi-instance WS pub/sub (Redis) | **Implemented (optional)** | When `REDIS_URL` is set, `wsHub` publishes/subscribes on `krikbuzz:ws:events` with `instanceId` deduplication. `matchStateCache`, `matchLocks`, rate limiters, and circuit breaker remain in-process memory. |
| Background Web Push (VAPID / closed tab) | **Not implemented** | Wicket alerts run while the tab is open/backgrounded via live WS + Service Worker `showNotification`. |
| Refresh tokens / logout revocation / password reset | **Not implemented** | Uses stateless Bearer JWTs stored in `localStorage`. |
| Admin UI for creating matches / editing squads | **Not implemented** | Matches are seeded in `server/src/db/seed.ts`; squads are static in `server/src/services/squads.ts`. |
| Frontend unit / E2E tests & CI pipeline | **Not implemented** | Backend pure logic has 43 `node:test` unit tests; live API/WS checks are CLI scripts in `server/scripts/`. |
| Versioned SQL migration files | **Not implemented** | Schema sync uses `drizzle-kit push --force`. |

## Testing & Verification Scripts

### Unit Tests (`npm test`)
Powered by Node's built-in `node:test` runner via `tsx` (`server/src/tests/*.test.ts`). No running server, database, or `.env` is required.

- `chase-result.test.ts`: live/completed chase text, singular/plural grammar, ties, and stale DB `resultText` override
- `scoring.test.ts`: `formatOvers`, `computeRunRate`, prediction buckets/scoring (`10` / `3` / `0`), extras, batter/bowler stats, partnerships, and `requiredRunRate`
- `commentary-validator.test.ts`: length/sentence limits, quote stripping, allowed batter/bowler/dismissed names, hallucinated squad/scoreboard names, and case-sensitive ambiguous names
- `ask-phrasing.test.ts`: verifies `/ask` AI rewording preserves exact numbers and rejects altered or invented numbers
- `innings-summary.test.ts`: verifies deterministic 3-highlight innings summaries and JSON/number validation for AI-reworded summaries
- `moderation.test.ts`: local profanity, self-harm, violent threats, leetspeak/symbol/repeat evasion, hate speech, and safe cricket banter

Verified output:
```text
ℹ tests 43
ℹ suites 11
ℹ pass 43
ℹ fail 0
```

### Live Verification Scripts (`server/scripts/`)
All HTTP/WebSocket scripts read `BASE` from the environment (defaults to `http://localhost:3001`; WS scripts automatically derive `ws://` or `wss://` from `BASE`).

```bash
# macOS / Linux / Git Bash
BASE=https://your-app.example.com npm run test:integrity

# PowerShell
$env:BASE="https://your-app.example.com"; npm run test:integrity
```

| npm script | Script file | Requires | Purpose & expected output |
| --- | --- | --- | --- |
| `npm run test:api` | `server/src/tests/verify-api.ts` | Running server + `.env` (`ADMIN_PASSWORD`) | Full API & WS contract check (auth, RBAC, exact scoring, monotonic `/balls`, WS replay+live, predictions, moderation `422`, rate limit `429`, `/ask`). Ends with `ALL API & WEBSOCKET VERIFICATION CHECKS PASSED!` |
| `npm run test:contract` | `server/scripts/verify.mjs` | Running server + `a@b.com` user | Smoke-checks `/api/matches` payload size & live status, chase banner, banned template commentary phrases, `/ask` sources, and signup role enforcement (`signup role: fan ok`, `template lines with banned phrases: 0 []`). |
| `npm run test:integrity` | `server/scripts/integrity.mjs` | Running server | Scans the latest 400 `demo` balls for `seq` gaps/duplicates and checks complete overs have 6 legal balls (`seq gaps: 0, duplicates: 0`, `complete overs without exactly 6 legal balls: none`). |
| `npm run test:overs` | `server/scripts/overs.mjs` | Running server | Checks cycle innings totals and completion reasons across the latest 400 `demo` balls (each finished cycle prints `full 6 overs`, `chase won early (ok)`, or `all out (ok)` with no `CHECK:` lines). |
| `npm run test:gaps` | `server/scripts/gaps.mjs` | Running server | Reports timing intervals between the latest 60 `demo` balls (`avg: ~2.50s`, `gaps over 3s: none` under default `2500ms` cadence). |
| `npm run test:predict` | `server/scripts/predict-test2.mjs` | Running server + `a@b.com` user | End-to-end prediction lock (`409`), create (`201`), duplicate (`409`), validation (`400`), and async settlement check (`points <before> -> <after> (delta <d>, expected <e>) PASS`). |
| `npm run test:ws` | `server/scripts/ws-test.mjs` | Running server | Connects from `since=0`, disconnects 10s, reconnects from last seen `seq`, and verifies `starts at last+1: true`, `consecutive, no gaps or duplicates: true`, and `catch-up delivered missed balls: true`. |
| `npm run test:ws-replay` | `server/scripts/ws-test2.mjs` | Running server | Tests near-live replay (`since=last-30`), live disconnect/reconnect, and full `since=0` replay (`consecutive=true` on all three checks and sub-second `first after` timing). |
| `npm run test:load` | `server/scripts/load-test.mjs` | Running server | Concurrent WS fan-out test (accepts optional `[clients] [seconds]`, e.g. `npm run test:load -- 50 60`). Expect `clients still connected: 50/50`, `delivered to ALL clients: N/N`, and `worst spread ... well under 1000`. |
| `npm run test:soak` | `server/scripts/soak.mjs` | Running server | Polls `demo` `lastSeq` every 30s for 10 minutes (20 intervals) and checks for stalls (`done, stalled intervals: 0`). |
| `npm run test:dbping` | `server/scripts/dbping.mjs` | `DATABASE_URL` in env or `.env` | Measures direct PostgreSQL `connect:` and six `SELECT 1:` round-trip latencies in ms (same-region Neon is typically ~10–40ms per query). |

## Deployment (Single Service)

Express builds and serves the React SPA from `/web/dist` alongside `/api` and `/ws` on the **same origin** and single `PORT`.

### Build & Start
```bash
npm run build   # Builds /web first, then /server
npm start       # Starts Express serving /web/dist, /api, and /ws on $PORT
```

> Do **not** set `VITE_API_URL` or `VITE_WS_URL` in production builds so the frontend automatically targets the same origin (`window.location.host`).

### Region & Proxy Note
- Deploy the single Node.js service in the **same cloud region** as your Neon PostgreSQL project (this project is provisioned in `aws-us-east-2` / US East Ohio) to keep single-insert ball latency around ~10–40ms instead of cross-continent round-trips.
- Express runs with `trust proxy` enabled (`1`), and WebSocket accepts proxied connections on any deployed domain. Heartbeat pings run every `25s` and terminate unresponsive sockets automatically.

## API Contract
- `GET /api/health` → `{"status":"ok"}`
- `POST /api/auth/signup` `{email, password, name}` → `{"token","user"}` (enforces `role: "fan"` server-side)
- `POST /api/auth/login` `{email, password}` → `{"token","user"}`
- `GET /api/auth/me` (Bearer auth) → `{"user"}`
- `GET /api/matches` (lightweight summaries with score line, `lastSeq`, `wsViewers`)
- `GET /api/matches/:id` (full scoreboard with batting, bowling, recent balls & `inningsSummaries`)
- `GET /api/matches/:id/balls?since=<seq>` → `{"balls":[...],"lastSeq":<int>}` ordered strictly by `seq > since` (gzip enabled)
- `WS /ws?matchId=<id>&since=<seq>` → replays missed balls in order, then streams live balls (`{"type":"ball","seq":<int>,...}` plus `commentary`, `chat`, `leaderboard_updated`, and `innings_summary` frames)
- `POST /api/matches/:id/predictions` `{innings, over, bucket}` (`"0-5" | "6-10" | "11+"`)
- `GET /api/matches/:id/predictions/me` (Bearer auth) → `{"predictions":[...]}`
- `GET /api/matches/:id/leaderboard`
- `GET /api/matches/:id/chat` → `{"messages":[...]}` (last 50 messages)
- `POST /api/matches/:id/chat` `{text}` (rate limit 5 msgs / 10s per user, AI moderation → HTTP `422`)
- `POST /api/matches/:id/ask` `{question}` → `{"answer":"...","source":"gemini"|"live-stats"|"refusal"}`
- `POST /api/matches/:id/simulate` (admin only)

## Scoring, AI Resilience & Reliability Guarantees
- Every delivery has a monotonically increasing `seq` per match serialized via an in-memory per-match mutex (`withMatchLock`) with a unique `(match_id, seq)` database index (`balls_match_seq_idx`) and idempotent `ON CONFLICT (match_id, seq) DO NOTHING` insert with fresh-client retry.
- The always-live `demo` match loops across cycles forever without resetting or deleting `seq` (fixed-rate `2500ms` cadence, resuming cleanly from stored state on boot with no catch-up burst).
- Overs count legal deliveries only (wides and no-balls never increment legal ball count or overs).
- Scoreboard totals (runs, wickets, overs, run rate, required run rate, live chase `resultText`) are derived directly from recorded deliveries.
- **Predictions**: Overs already started or completed (and duplicate predictions by the same user for the same match/cycle/innings/over) return HTTP `409`. Exact bucket awards `10` pts, adjacent bucket awards `3` pts, else `0` pts (counting all runs including extras). Startup and rollover reconciliation settles or voids any unfinished rows and excludes `void` from leaderboard counts/accuracy.
- **Chat moderation & rate limiting**: Sliding-window limit of 5 msgs / 10s per user (`429`). Local blocklist/regex pre-check normalizes leetspeak and symbol masking (`422` instantly for abuse, threats, and self-harm baiting) while allowing mild cricket banter; Gemini moderation runs with a `3s` timeout and fails open on error/timeout.
- **Paged WebSocket replay & fast `/balls` API**:
  - `WS /ws?matchId=<id>&since=<seq>` streams replay in indexed pages (`balls_match_seq_idx` on `(match_id, seq)`): `50`-row first page for sub-second time-to-first-ball even at `since=0`, then `500`-row pages with `ws.bufferedAmount` backpressure and per-socket live buffering/dedup.
  - Each live ball broadcast is serialized **once** and sent identically to all sockets in that match (no DB work per client).
  - `GET /api/matches/:id/balls?since=N` uses the same indexed query with fast JSON serialization and gzip compression (via `Accept-Encoding: gzip`), returning every ball with `seq > N` and no hidden limit.
- **Demo retention policy**: For the `demo` match only, a background hourly job deletes whole completed cycles older than `DEMO_RETENTION_DAYS` (default `3` days). It skips whenever a WebSocket replay for `demo` is active and never touches `matches.last_seq`, so `seq` stays strictly monotonic forever.
- **Resilient Gemini client**:
  - Reads an ordered failover list from `GEMINI_MODELS` (`gemini-flash-lite-latest,gemini-3.1-flash-lite,gemini-3.5-flash-lite`). On `503`/`429`/`404`/timeout, immediately tries the next model and remembers the last working model.
  - Per-feature timeouts: commentary `4s` (async, never blocks WS broadcast; ball-data-only prompt with player-name output validation), moderation `3s` (fail open), `/ask` deterministic routing & DB facts first with Gemini phrasing at `2.5s` timeout (off-topic/unmatched questions return `source: "refusal"` without calling Gemini).
  - Circuit breaker opens for `60s` after `3` consecutive total failures across all models (or `15 min` / `Retry-After` on `429` quota exhaustion), logging once per state transition (`OPENED` / `HALF-OPEN` / `Closed`), then probes again automatically.
  - Optional secondary provider (`groq` / `openrouter`) is tried when all Gemini models fail or the circuit is open.
  - Varying ball-data-only template fallback commentary never emits the same line twice in a row.

## AI Usage Log

### Runtime AI Usage (In-App)
| Feature | Provider / Model Chain | Guardrails & Fallbacks | Timeout |
| --- | --- | --- | --- |
| Live ball commentary | `GEMINI_MODELS` → optional `groq` / `openrouter` | Only runs when ≥1 WS viewer is connected. Prompt receives ball fields only (no match stats/context). `validateBallCommentary` enforces ≤20 words, 1 sentence, and input-only player names; falls back to varied ball-data-only templates. | `4s` |
| Innings summary (3 highlights) | `GEMINI_MODELS` → optional `groq` / `openrouter` | Triggered at end of Innings 1 and 2 from DB-computed innings facts. `validateInningsSummaryJson` enforces valid JSON, exact 3 highlights, and zero invented numbers; falls back to `source: "live-stats"`. | `4s` |
| Chat moderation | Local regex/leetspeak pre-check → `GEMINI_MODELS` → optional fallback | Obvious abuse/threats/self-harm rejected locally (`422`) before any LLM call; ambiguous messages sent to Gemini JSON classifier (`{"flagged", "reason"}`), failing open on timeout/error. | `3s` |
| Ask AI phrasing | Local intent router (21 intents + `off_topic`) → DB facts → `GEMINI_MODELS` → optional fallback | Off-topic/unmatched queries return `source: "refusal"` without calling any LLM. `validateAskPhrasing` verifies every number in the reworded sentence exists in the DB fact; otherwise returns deterministic `source: "live-stats"`. | `2.5s` |

Outbound LLM calls are counted in a 60s sliding window and logged every minute alongside `geminiCircuit` state and WS viewer count (`[llm:metrics]`).

### Development AI Usage Log
| Date | Tool / Assistant | Scope | Verification |
| --- | --- | --- | --- |
| 2026-12-23 | AI coding assistant | Initial monorepo scaffolding, Drizzle schema, Express/WS backend, React/Tailwind frontend, and verification scripts (`c0500b2`). | Replaced/hardened in follow-up commits below. |
| 2026-12-23 | AI coding assistant | Extracted pure helpers (`moderation.ts`, `commentaryValidator.ts`, `askValidator.ts`), converted checks to `node:test` unit tests (`38/38`), hardened DB client errors, prediction locking, auth rate limits, WS replay debounce, and status labels (`05fec77`–`410aca8`). | `npm test` passing (38/38) and stabilized live verification scripts in `server/scripts/`. |
| 2026-12-25 | Antigravity (Gemini Helium High) | Audited codebase, `.env.example`, routes, schema, and tests; expanded `README.md` (setup, `.env.example` table, test logins, feature status, AI usage log) and added `ARCHITECTURE.md` (diagrams, data model, trade-offs). | Verified `npm test` (`38/38` pass) and cross-checked every endpoint, table column, index, env var, and script name against source files. |
| 2026-12-25 | Antigravity (Gemini Helium High) | Fixed prediction rollover/over-break/chat-error edge cases; implemented M7 accessibility/loading/error states, G2 AI innings summary (3 highlights), optional G1 Redis WS pub/sub (`REDIS_URL`), Voice Ask AI, offline PWA (`sw.js` + `manifest.webmanifest` + `localStorage` cache), opt-in wicket notifications, and updated `README.md` & `ARCHITECTURE.md`. | Verified `npm test` (`43/43` pass) and `npm run build` (`web` + `server` exit `0`). |

> Add any earlier prompt/decision notes from your own build sessions here if needed.
