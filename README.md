# Krikbuzz Live

Real-time cricket match centre built as a TypeScript monorepo (`/server` + `/web`).

## Stack
- **Backend (`/server`)**: Node.js, Express, TypeScript, Drizzle ORM, Neon PostgreSQL (`pg`), native `ws` WebSockets, Zod validation, JWT auth, Google Gemini API (`GEMINI_API_KEY`).
- **Frontend (`/web`)**: React, Vite, TypeScript, Tailwind CSS (mobile-first broadcast UI).

## Quick Start (Local Dev)

1. Copy `.env.example` to `.env` and fill in `DATABASE_URL`, `JWT_SECRET`, `ADMIN_PASSWORD`, and optionally `GEMINI_API_KEY`.
2. Install dependencies:
   ```bash
   npm install
   ```
3. Push database schema and seed matches/admin:
   ```bash
   npm run db:push
   npm run db:seed
   ```
4. Start backend + frontend in dev mode:
   ```bash
   npm run dev
   ```
   - Backend API: `http://localhost:3001`
   - WebSocket: `ws://localhost:3001/ws?matchId=demo&since=0`
   - Frontend: `http://localhost:5173`

5. Verify the full API contract (while server is running):
   ```bash
   npm run test:api
   ```

## Deployment (Single Service)

Express builds and serves the React SPA from `/web/dist` alongside `/api` and `/ws` on the **same origin** and single `PORT`.

### Required Environment Variables
| Variable | Purpose |
| --- | --- |
| `PORT` | HTTP/WS port injected by host (defaults to `3001`) |
| `DATABASE_URL` | Neon **pooled** connection string (`-pooler.`) with `?sslmode=verify-full` |
| `JWT_SECRET` | Strong random secret used to sign Bearer JWTs |
| `GEMINI_API_KEY` | Google Gemini API key (optional; enables live commentary, moderation & phrasing) |
| `GEMINI_MODELS` | Comma-separated failover order (e.g. `gemini-flash-lite-latest,gemini-3.1-flash-lite,gemini-3.5-flash-lite`) |
| `ADMIN_EMAIL` | Seeded admin account email |
| `ADMIN_PASSWORD` | Seeded admin account password |
| `ADMIN_NAME` | Optional display name for seeded admin account |
| `DEMO_SIMULATOR_INTERVAL_MS` | Fixed-rate demo cadence in ms (default `2500`) |
| `DEMO_RETENTION_DAYS` | Retention window for completed `demo` cycles (default `3`) |

> Do **not** set `VITE_API_URL` or `VITE_WS_URL` in production builds so the frontend automatically targets the same origin (`window.location.host`).

### Build & Start
```bash
npm run build   # Builds /web first, then /server
npm start       # Starts Express serving /web/dist, /api, and /ws on $PORT
```

### Region & Proxy Note
- Deploy the single Node.js service in the **same cloud region** as your Neon PostgreSQL project (this project is provisioned in `aws-us-east-2` / US East Ohio) to keep single-insert ball latency around ~10–40ms instead of cross-continent round-trips.
- Express runs with `trust proxy` enabled and WebSocket accepts proxied connections on any deployed domain. Heartbeat pings run every `25s` and terminate unresponsive sockets automatically.

## API Contract
- `GET /api/health` -> `{"status":"ok"}`
- `POST /api/auth/signup` `{email, password, name}` -> `{"token","user"}` (enforces `role: "fan"` server-side)
- `POST /api/auth/login` `{email, password}` -> `{"token","user"}`
- `GET /api/matches` (lightweight summaries with score line, `lastSeq`, `wsViewers`)
- `GET /api/matches/:id` (full scoreboard with batting, bowling & recent balls)
- `GET /api/matches/:id/balls?since=<seq>` -> `{"balls":[...]}` ordered strictly by `seq > since` (gzip enabled)
- `WS /ws?matchId=<id>&since=<seq>` -> replays missed balls in order, then streams live balls (`{"type":"ball","seq":<int>,...}`)
- `POST /api/matches/:id/predictions` `{innings, over, bucket}` (`"0-5" | "6-10" | "11+"`)
- `GET /api/matches/:id/leaderboard`
- `POST /api/matches/:id/chat` `{text}` (rate limit 5 msgs / 10s per user, AI moderation -> HTTP `422`)
- `POST /api/matches/:id/ask` `{question}` -> `{"answer":"..."}`
- `POST /api/matches/:id/simulate` (admin only)

## Scoring, AI Resilience & Reliability Guarantees
- Every delivery has a monotonically increasing `seq` per match serialized via an in-memory per-match mutex with a unique `(match_id, seq)` database index.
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
  - Reads an ordered failover list from `GEMINI_MODELS` (e.g. `gemini-flash-lite-latest,gemini-3.1-flash-lite,gemini-3.5-flash-lite`). On `503`/`429`/`404`/timeout, immediately tries the next model and remembers the last working model.
  - Per-feature timeouts: commentary `4s` (async, never blocks WS broadcast; ball-data-only prompt with player-name output validation), moderation `3s` (fail open), `/ask` deterministic routing & DB facts first with Gemini phrasing at `2.5s` timeout (off-topic/unmatched questions return `source: "refusal"` without calling Gemini).
  - Circuit breaker opens for `60s` after `3` consecutive total failures across all models, logging once per state transition (`OPENED` / `HALF-OPEN` / `Closed`), then probes again automatically.
  - Varying ball-data-only template fallback commentary never emits the same line twice in a row.
