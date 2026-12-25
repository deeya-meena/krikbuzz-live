# Krikbuzz Live — Architecture

This document describes the runtime architecture, PostgreSQL/Drizzle data model, real-time protocols, AI guardrails, and engineering trade-offs of **Krikbuzz Live** (`/server` + `/web`).

## System Diagram

```mermaid
flowchart LR
  subgraph Client["Browser Client (/web — React + Vite + Tailwind PWA)"]
    UI["Match Centre UI\n(ScoreboardHero, CommentaryFeed, InningsSummaryCard,\nScorecardPanel, PredictPanel, ChatPanel, AskAiPanel, AdminBar)"]
    SW["Service Worker (sw.js)\n(offline shell + /api/matches cache\n+ wicket notifications)"]
    WSClient["WebSocket Client\n(auto-reconnect, since=lastSeq)"]
    APIClient["REST Client\n(web/src/api.ts)"]
  end

  subgraph Server["Single-Service Backend (/server — Node.js + Express + ws)"]
    Express["Express HTTP Server\n(trust proxy, CORS, static /web/dist)"]
    AuthRoutes["/api/auth/*\n(signup, login, me)"]
    MatchRoutes["/api/matches/*\n(REST + gzip /balls)"]
    RateLimit["In-Memory Sliding-Window\nRate Limiters"]
    AuthMW["JWT Auth & RBAC\n(requireAuth, requireRole)"]
    Engine["Match Engine\n(withMatchLock, matchStateCache,\nbuildScoreboard, idempotent insert)"]
    Sim["Fixed-Rate Simulator\n(demo @ 2500ms)"]
    Retention["Demo Retention Scheduler\n(hourly cycle pruning)"]
    WsHub["wsHub (/ws)\n(paged replay + single-serialize fan-out)"]
    AI["AI Service (gemini.ts)\n(failover, circuit breaker, validators)"]
  end

  subgraph External["External Services"]
    Neon[("Neon PostgreSQL\n(pg Pool, max=6, SSL)")]
    Redis[("Optional Redis\n(krikbuzz:ws:events pub/sub)")]
    Gemini["Google Gemini API\n(GEMINI_MODELS failover)"]
    FallbackLLM["Optional Fallback LLM\n(groq / openrouter)"]
  end

  UI --> APIClient
  UI --> WSClient
  UI -.-> SW
  APIClient -->|"HTTPS / JSON + Bearer JWT"| Express
  WSClient <-->|"WSS /ws?matchId=<id>&since=<seq>"| WsHub

  Express --> AuthRoutes
  Express --> MatchRoutes
  AuthRoutes --> RateLimit
  MatchRoutes --> RateLimit
  MatchRoutes --> AuthMW
  MatchRoutes --> Engine
  MatchRoutes --> AI
  AuthRoutes --> Neon

  Sim -->|"bowlNextBall('demo')"| Engine
  Retention -->|"DELETE old completed cycles\n(skipped if active WS replay)"| Neon
  Engine -->|"ON CONFLICT DO NOTHING\n(single insert critical path)"| Neon
  Engine -->|"broadcastBall / commentary /\nleaderboard_updated / innings_summary"| WsHub
  MatchRoutes -->|"broadcastChat"| WsHub
  WsHub -.->|"PUBLISH / SUBSCRIBE\n(when REDIS_URL set)"| Redis
  WsHub -->|"indexed replay pages\n(50 then 500 rows)"| Neon

  Engine -.->|"async AI commentary\n(only if viewers > 0)\n+ innings summary"| AI
  AI --> Gemini
  AI -.->|"on failure / open circuit"| FallbackLLM
```

### Real-Time Ball Delivery & WebSocket Replay Flow

```mermaid
sequenceDiagram
  autonumber
  participant Sim as Simulator / Admin (/simulate)
  participant Eng as matchEngine (withMatchLock)
  participant DB as Neon PostgreSQL
  participant Hub as wsHub (/ws)
  participant C1 as Live Client
  participant C2 as Reconnecting Client (since=N)
  participant AI as Gemini / Fallback

  Sim->>Eng: bowlNextBall(matchId)
  Eng->>Eng: Compute outcome, crease, over.ball, template commentary
  Eng->>DB: INSERT balls ... ON CONFLICT (match_id, seq) DO NOTHING RETURNING *
  DB-->>Eng: Ball row (seq = S)
  Eng->>Eng: Update matchStateCache & derive Scoreboard
  Eng->>Hub: broadcastBall(matchId, ball, scoreboard)
  Note over Hub,C1: JSON serialized once and sent to every ready socket
  Hub-->>C1: {"type":"ball","seq":S,...}

  par Async off-critical-path work
    Eng->>DB: UPDATE matches SET last_seq=S (guarded by last_seq < S)
    Eng->>DB: Settle over predictions (if 6th legal ball) & reconcile on rollover
    Hub-->>C1: {"type":"leaderboard_updated","matchId":...}
    opt wsViewers > 0 and ENABLE_AI_COMMENTARY
      Eng->>AI: generateBallCommentary(ball-only fields, 4s timeout)
      AI-->>Eng: Validated 1-sentence commentary (<=20 words, input names only)
      Eng->>DB: UPDATE balls SET commentary=..., ai_commentary=true
      Eng->>Hub: broadcastCommentaryUpdate(matchId, seq, commentary)
      Hub-->>C1: {"type":"commentary","seq":S,"aiCommentary":true,...}
    end
  and Concurrent client reconnect / replay
    C2->>Hub: Connect /ws?matchId=demo&since=N
    Hub->>Hub: Mark client ready=false, buffer live frames in pendingBalls
    Hub->>DB: SELECT ... WHERE match_id=$1 AND seq>$2 ORDER BY seq ASC LIMIT 50 (then 500)
    DB-->>Hub: Replay page rows
    Hub-->>C2: Stream replay balls (yield + 1 MiB bufferedAmount backpressure)
    Hub->>Hub: Sort & flush pendingBalls where seq > lastSentSeq and set ready=true
  end
```

### Gemini Failover & Circuit Breaker States

```mermaid
stateDiagram-v2
  [*] --> Closed
  Closed --> Closed: Model succeeds (remembers lastWorkingModel)
  Closed --> Closed: Retryable error (404/429/503/timeout) -> try next model
  Closed --> Open: 3 consecutive total failures (60s cooldown)
  Closed --> Open: 429 quota error (15m cooldown or Retry-After)
  Open --> Open: Cooldown active (skip Gemini, try optional groq/openrouter)
  Open --> HalfOpen: Cooldown elapsed
  HalfOpen --> Closed: Single probe call succeeds
  HalfOpen --> Open: Single probe call fails
```

## Data Model

Schema is defined with Drizzle ORM in [server/src/db/schema.ts](server/src/db/schema.ts) and pushed directly to PostgreSQL via `npm run db:push` (`drizzle-kit push --force`).

```mermaid
erDiagram
  users ||--o{ predictions : places
  users ||--o{ chat_messages : writes
  matches ||--o{ balls : contains
  matches ||--o{ predictions : tracks
  matches ||--o{ chat_messages : hosts

  users {
    text id PK
    text email UK
    text name
    text password_hash
    text role "fan | admin"
    timestamptz created_at
  }

  matches {
    text id PK
    text title
    text short_title
    text team_a
    text team_a_short
    text team_b
    text team_b_short
    text format "default T6"
    int overs_per_innings "default 6"
    text venue
    text status "live | upcoming | completed"
    text toss_info
    int current_cycle "default 1"
    int current_innings "default 1"
    int last_seq "monotonic high-water mark"
    text result_text "nullable"
    timestamptz created_at
    timestamptz updated_at
  }

  balls {
    serial id PK
    text match_id FK
    int seq "strictly monotonic per match"
    int cycle "default 1"
    int innings "1 | 2"
    int over "1-indexed"
    int ball_in_over "1..6 legal (current count for extras)"
    text over_display "e.g. 0.1, 0.6, 1.0"
    text batting_team
    text bowling_team
    text batter
    text non_striker
    text bowler
    int runs
    int extras
    text extra_type "wide | noball | bye | legbye | null"
    int total_runs
    bool is_legal
    bool is_wicket
    text wicket_type "nullable"
    text dismissed_batter "nullable"
    text commentary
    bool ai_commentary
    timestamptz created_at
  }

  predictions {
    text id PK
    text match_id FK
    text user_id FK
    int cycle "default 1"
    int innings "1 | 2"
    int over "1..overs_per_innings"
    text bucket "0-5 | 6-10 | 11+"
    text status "pending | won | partial | lost | void"
    int actual_runs "nullable"
    text actual_bucket "nullable"
    int points_awarded "0 | 3 | 10"
    timestamptz created_at
    timestamptz settled_at "nullable"
  }

  chat_messages {
    text id PK
    text match_id FK
    text user_id FK
    text user_name
    text user_role "fan | admin"
    text text
    timestamptz created_at
  }
```

### Indexes & Integrity Constraints
| Table | Index / Constraint | Columns | Purpose |
| --- | --- | --- | --- |
| `users` | `unique` | `(email)` | Prevent duplicate accounts (lowercase normalized in route handler) |
| `balls` | `balls_match_seq_idx` (`uniqueIndex`) | `(match_id, seq)` | Enforce monotonic unique sequence numbers per match; powers `GET /api/matches/:id/balls?since=` and `WS /ws` paged replay |
| `balls` | `balls_match_cycle_innings_idx` (`index`) | `(match_id, cycle, innings, over)` | Speed up cycle loading on boot, prediction lock checks, and over settlement |
| `predictions` | `predictions_unique_idx` (`uniqueIndex`) | `(user_id, match_id, cycle, innings, over)` | Enforce one prediction per user per over per cycle (never overwrite; returns HTTP `409`) |
| `predictions` | `predictions_match_settle_idx` (`index`) | `(match_id, cycle, innings, over, status)` | Fast lookup for pending rows during async over-end settlement |
| `chat_messages` | `chat_match_created_idx` (`index`) | `(match_id, created_at)` | Fast tail fetch of latest 50 chat messages (`GET /api/matches/:id/chat`) |

All foreign keys (`match_id`, `user_id`) use `ON DELETE CASCADE`.

### Key Domain Invariants
- **Single source of truth for scoring**: `Scoreboard` (runs, wickets, legal balls, overs, CRR, RRR, target, chase `resultText`, batting/bowling figures, partnership) is computed purely by `buildScoreboard(match, cycleBalls)` in [server/src/services/scoring.ts](server/src/services/scoring.ts). Stale `matches.result_text` values are overridden dynamically in innings 2.
- **Strictly monotonic `seq`**: `demo` cycles forever by incrementing `current_cycle` without resetting `seq`. On boot, `loadMatchStateFromDb` sets `lastSeq = max(matches.last_seq, MAX(balls.seq))`. Retention deletes only whole completed cycles older than `DEMO_RETENTION_DAYS` and never modifies `matches.last_seq`.
- **Serialized mutations**: `withMatchLock(matchId, fn)` serializes `bowlNextBall` and `POST /api/matches/:id/predictions` so a prediction cannot sneak in during an over/cycle rollover.
- **Idempotent writes**: `insertBallIdempotent` uses `ON CONFLICT (match_id, seq) DO NOTHING RETURNING *`. On transient network errors (`ECONNRESET`, `57P01`, etc.), it discards the broken `pg` client, acquires a fresh one, checks `MAX(seq)` before retrying, and broadcasts each `seq` at most once (`lastBroadcastSeqByMatch`).
- **Prediction lifecycle**:
  - `pending` → `won` (`10` pts exact bucket) / `partial` (`3` pts adjacent bucket) / `lost` (`0` pts opposite bucket) once 6 legal balls are recorded for that over.
  - Incomplete overs when an innings ends, a cycle completes, or legacy `"late"` rows exist are marked `void` (`0` pts) by `reconcileUnsettledPredictions` and excluded from leaderboard `totalPredictions` / `accuracy`.

### In-Memory Runtime State
- `matchStateCache`: per-match `MatchRow`, current cycle `BallRow[]`, `lastSeq`, `previousCommentary` — eliminates DB reads on `GET /api/matches`, `GET /api/matches/:id`, `POST /api/matches/:id/ask`, and WS match existence checks.
- `matchLocks`: Promise-chain mutex per `matchId`.
- `persistQueues`: FIFO async queue for off-critical-path `matches` row metadata updates (`WHERE last_seq < $nextSeq`).
- `lastBroadcastSeqByMatch`: prevents duplicate WS ball broadcasts across retries.
- `inningsSummariesByMatch`: stores the current cycle's generated `InningsHighlightSummary` entries per match (cleared on cycle rollover).
- `wsHub`: room map (`Map<matchId, Set<ClientState>>`), `activeReplays` counter (blocks `demoRetention` while a replay is running), and optional `redisPubSub` fan-out across instances (`krikbuzz:ws:events`, deduplicated by `instanceId`).
- Rate limiters (`authRateLimiter` 20/60s per IP, `chatRateLimiter` 5/10s per user, `askRateLimiter` 15/30s per user) and LLM circuit breaker + 60s call metrics window.

## API & WebSocket Protocol Summary

| Method / Proto | Exact Path | Auth / Limits | Purpose |
| --- | --- | --- | --- |
| `GET` | `/api/health` | Public | Returns `{"status":"ok"}` |
| `POST` | `/api/auth/signup` | Public, 20/60s/IP | Creates `role: "fan"` user (ignores client `role`), returns `{"token","user"}` |
| `POST` | `/api/auth/login` | Public, 20/60s/IP | Verifies `bcryptjs` hash, returns `{"token","user"}` |
| `GET` | `/api/auth/me` | Bearer JWT | Returns current `{"user"}` |
| `GET` | `/api/matches` | Public | Lightweight match summaries + `score`, `lastSeq`, `wsViewers` |
| `GET` | `/api/matches/:id` | Public | Full scoreboard with batting, bowling, extras, recent balls & `inningsSummaries` |
| `GET` | `/api/matches/:id/balls?since=<seq>` | Public | All balls with `seq > since` ordered ASC (`gzip` when >1024 B and accepted) |
| `WS` | `/ws?matchId=<id>&since=<seq>` | Public | Paged replay + live frames (`ball`, `commentary`, `chat`, `leaderboard_updated`, `innings_summary`) |
| `POST` | `/api/matches/:id/predictions` | Bearer JWT | Lock prediction for unstarted future over (`409` on locked/duplicate, `400` on invalid bucket/over) |
| `GET` | `/api/matches/:id/predictions/me` | Bearer JWT | Latest 20 predictions for current user on match |
| `GET` | `/api/matches/:id/leaderboard` | Public | Top 50 ranked by points, exact hits, name (`void` excluded) |
| `GET` | `/api/matches/:id/chat` | Public | Latest 50 chat messages (chronological) |
| `POST` | `/api/matches/:id/chat` | Bearer JWT, 5/10s/user | Local + Gemini moderation (`422` flagged, `429` rate limit), persists & broadcasts |
| `POST` | `/api/matches/:id/ask` | Public, 15/30s/user/IP | Deterministic intent routing + DB facts + optional validated phrasing (`source`: `gemini` \| `live-stats` \| `refusal`) |
| `POST` | `/api/matches/:id/simulate` | Bearer JWT (`admin`) | Manual ball, forced outcome, or `start`/`stop` simulator loop |

## Key Engineering Trade-offs

| Decision | Benefit | Cost / Limitation | What to change at larger scale |
| --- | --- | --- | --- |
| **Single-service Node.js host** (Express serves `/web/dist`, `/api`, `/ws` on one `PORT`) | Zero CORS/cookie friction, single deploy, `window.location.host` WS URL works automatically on any domain. | Couples frontend static serving and backend compute; cannot scale UI edge cache independently from WS nodes. | Put `/web/dist` behind a CDN and route `/api` + `/ws` via reverse proxy. |
| **Optional Redis Pub/Sub (`REDIS_URL`) + in-memory cache/locks/rate limiters** | Zero extra infrastructure in single-instance mode; drop-in multi-instance WS fan-out on `krikbuzz:ws:events` (`instanceId` dedup) when `REDIS_URL` is configured. | `matchStateCache`, `matchLocks`, `inningsSummariesByMatch`, and rate limiters remain per-process; horizontal scaling still needs shared locks/rate limits and simulator leader election (`ENABLE_DEMO_SIMULATOR=false` on replicas). | Move locks, rate limits, scoreboard/summary snapshots, and simulator leadership to Redis or dedicated worker processes. |
| **Single-insert critical path + async side effects** | Keeps `bowlNextBall` critical path to 1 PostgreSQL round-trip (~10–40ms same-region) and guarantees steady `2500ms` ticks without blocking on AI or prediction queries. | `matches.last_seq`, predictions, and AI commentary trail slightly behind the initial ball broadcast; process crash mid-flight relies on startup `MAX(seq)` sync and `reconcileUnsettledPredictions`. | Use an outbox/job queue (e.g., pg-boss or BullMQ) if durable guaranteed side-effect delivery is required. |
| **Derived scoreboard from `cycleBalls`** instead of persisting aggregate columns | Impossible for scoreboard totals, run rates, or chase banners to drift out of sync with recorded balls. | Rebuilds innings summaries on read (cheap for 6-over T6 cycles: ≤~80 balls/cycle). | Cache computed `Scoreboard` per `lastSeq` or store snapshots for 50-over ODI / high-ball-count matches. |
| **Native `ws` with `50`/`500` paged replay & single-serialize fan-out** vs Socket.IO | Minimal overhead, fast time-to-first-ball on `since=0`, explicit `bufferedAmount` backpressure, and zero per-client JSON serialization cost during live fan-out. | No built-in Socket.IO fallback transports, rooms abstraction, or automatic acks; reconnect logic is written explicitly in `web/src/App.tsx`. | Add WS compression negotiation (`permessage-deflate`) or a dedicated WS gateway/edge fan-out layer for 10k+ concurrent viewers. |
| **Deterministic `/ask` routing + number-preserving rewording** vs free-form LLM RAG | Zero hallucinated stats, zero LLM spend on off-topic questions, predictable latency, and instant fallback to exact `live-stats`. | Rigid intent coverage (21 regex-routed intents); novel phrasings outside those patterns return `source: "refusal"`. | Add structured tool-calling or embedding-based intent classification that still executes strictly against deterministic DB query functions. |
| **Local regex pre-check + fail-open Gemini moderation** | Blocks severe abuse, threats, self-harm baiting, and leetspeak instantaneously with zero API cost; chat stays available during LLM outages. | Sophisticated implicit harassment can slip through if Gemini times out (`3s`) or its circuit is open. | Queue fail-open messages for async post-moderation and auto-tombstone flagged posts over WS. |
| **Ball-data-only AI commentary gated on `wsViewers > 0`** | Eliminates wasted LLM quota when nobody is watching; `validateBallCommentary` prevents hallucinated fielders, shots, or other players. | First viewers after idle see template lines until the next ball; strict prompt makes AI commentary intentionally terse (≤20 words, 1 sentence). | Optionally pre-warm AI commentary for key events (wickets, boundaries) or use a fast dedicated fine-tuned model. |
| **Small Neon pool (`max: 6`, `idleTimeoutMillis: 15s`, `keepAlive`) + same-region deploy** | Avoids exhausting pooled connections and recovers gracefully when Neon closes idle backends (`pool.on("error")` + fresh-client retry). | Cross-region deployments suffer noticeable RTT per ball insert; heavy concurrent `/balls?since=0` requests share the same 6-connection pool. | Tune pool size per compute tier, deploy beside the DB region (`aws-us-east-2`), and consider caching immutable completed-cycle `/balls` chunks. |
| **Hourly retention pruning of old `demo` cycles (never resetting `last_seq`)** | Bounds database growth indefinitely while preserving strict monotonic `seq` ordering and avoiding locks during active WS replays. | Clients reconnecting with `since=0` after >`DEMO_RETENTION_DAYS` only receive retained cycles, not historical deleted balls. | Archive pruned cycles to object storage (S3/R2) if long-term replay/analytics history is needed. |
| **Stateless JWTs in `localStorage` + `drizzle-kit push`** | Fast iteration, simple auth flow across REST calls, no server session store needed. | No server-side token revocation before `JWT_EXPIRES_IN`; `localStorage` is readable by XSS; `push --force` lacks audited migration history. | Switch to `HttpOnly; Secure; SameSite` cookies with short-lived access + rotating refresh tokens, and commit generated Drizzle SQL migrations for production deploys. |
