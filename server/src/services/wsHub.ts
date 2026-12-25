import type { Server as HttpServer } from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import { pool } from "../db/index.js";
import type { BallRow, ChatMessageRow } from "../db/schema.js";
import { getCachedMatchMeta } from "./matchEngine.js";
import type { InningsHighlightSummary } from "./inningsSummary.js";
import { redisPubSub } from "./redisPubSub.js";
import type { Scoreboard } from "./scoring.js";

const FIRST_REPLAY_PAGE_SIZE = 50;
const REPLAY_PAGE_SIZE = 500;
const WS_HIGH_WATER_MARK_BYTES = 1024 * 1024; // 1 MiB
const WS_BACKPRESSURE_POLL_MS = 15;
const WS_HEARTBEAT_INTERVAL_MS = 25_000;

export const BALL_SELECT_COLUMNS = `
  id,
  match_id AS "matchId",
  seq,
  cycle,
  innings,
  over,
  ball_in_over AS "ballInOver",
  over_display AS "overDisplay",
  batting_team AS "battingTeam",
  bowling_team AS "bowlingTeam",
  batter,
  non_striker AS "nonStriker",
  bowler,
  runs,
  extras,
  extra_type AS "extraType",
  total_runs AS "totalRuns",
  is_legal AS "isLegal",
  is_wicket AS "isWicket",
  wicket_type AS "wicketType",
  dismissed_batter AS "dismissedBatter",
  commentary,
  ai_commentary AS "aiCommentary",
  created_at AS "createdAt"
`;

export interface BallWsPayload {
  type: "ball";
  seq: number;
  matchId: string;
  ball: BallRow;
  // Flatten core fields at top level too for strict test ergonomics
  innings: number;
  over: number;
  ballInOver: number;
  overDisplay: string;
  runs: number;
  extras: number;
  extraType: string | null;
  totalRuns: number;
  isLegal: boolean;
  isWicket: boolean;
  batter: string;
  bowler: string;
  commentary: string;
  scoreboard?: Scoreboard;
  createdAt: string;
}

interface ClientState {
  ws: WebSocket;
  matchId: string;
  ready: boolean;
  lastSentSeq: number;
  pendingBalls: BallWsPayload[];
}

export function formatBallWsPayload(
  ball: BallRow,
  scoreboard?: Scoreboard
): BallWsPayload {
  return {
    type: "ball",
    seq: ball.seq,
    matchId: ball.matchId,
    ball,
    innings: ball.innings,
    over: ball.over,
    ballInOver: ball.ballInOver,
    overDisplay: ball.overDisplay,
    runs: ball.runs,
    extras: ball.extras,
    extraType: ball.extraType,
    totalRuns: ball.totalRuns,
    isLegal: ball.isLegal,
    isWicket: ball.isWicket,
    batter: ball.batter,
    bowler: ball.bowler,
    commentary: ball.commentary,
    scoreboard,
    createdAt:
      ball.createdAt instanceof Date
        ? ball.createdAt.toISOString()
        : String(ball.createdAt),
  };
}

async function waitForBufferDrain(ws: WebSocket): Promise<void> {
  while (
    ws.readyState === WebSocket.OPEN &&
    ws.bufferedAmount > WS_HIGH_WATER_MARK_BYTES
  ) {
    await new Promise<void>((resolve) => setTimeout(resolve, WS_BACKPRESSURE_POLL_MS));
  }
}

interface AliveWebSocket extends WebSocket {
  isAlive?: boolean;
}

class WsHub {
  private wss: WebSocketServer | null = null;
  private clients = new Map<string, Set<ClientState>>();
  private activeReplays = new Map<string, number>();

  attach(server: HttpServer): void {
    // No origin restrictions so proxied production domains connect seamlessly
    this.wss = new WebSocketServer({ server, path: "/ws" });

    this.wss.on("connection", (ws: AliveWebSocket, req) => {
      ws.isAlive = true;
      ws.on("pong", () => {
        ws.isAlive = true;
      });
      void this.handleConnection(ws, req.url ?? "/ws");
    });

    // Heartbeat ping every 25s; terminate unresponsive/dead sockets
    const interval = setInterval(() => {
      if (!this.wss) return;
      for (const client of this.wss.clients as Set<AliveWebSocket>) {
        if (client.isAlive === false) {
          client.terminate();
          continue;
        }
        client.isAlive = false;
        if (client.readyState === WebSocket.OPEN) {
          client.ping();
        }
      }
    }, WS_HEARTBEAT_INTERVAL_MS);
    interval.unref();
  }

  hasActiveReplays(matchId: string): boolean {
    return (this.activeReplays.get(matchId) ?? 0) > 0;
  }

  private beginReplay(matchId: string): void {
    this.activeReplays.set(matchId, (this.activeReplays.get(matchId) ?? 0) + 1);
  }

  private endReplay(matchId: string): void {
    const next = (this.activeReplays.get(matchId) ?? 1) - 1;
    if (next <= 0) {
      this.activeReplays.delete(matchId);
    } else {
      this.activeReplays.set(matchId, next);
    }
  }

  private async handleConnection(ws: WebSocket, rawUrl: string): Promise<void> {
    const parsed = new URL(rawUrl, "http://localhost");
    const matchId = parsed.searchParams.get("matchId")?.trim();
    const sinceParam = parsed.searchParams.get("since");

    if (!matchId) {
      ws.close(1008, "Missing matchId query parameter");
      return;
    }

    let since = 0;
    if (sinceParam !== null && sinceParam !== "") {
      const n = Number(sinceParam);
      if (!Number.isInteger(n) || n < 0) {
        ws.close(1008, "Invalid since query parameter");
        return;
      }
      since = n;
    }

    // Fast path: check in-memory match cache first to avoid an extra DB round-trip before replay
    const cachedMeta = getCachedMatchMeta(matchId);
    if (!cachedMeta) {
      const check = await pool.query("SELECT id FROM matches WHERE id = $1 LIMIT 1", [
        matchId,
      ]);
      if (check.rowCount === 0) {
        ws.close(1008, `Match '${matchId}' not found`);
        return;
      }
    }

    const state: ClientState = {
      ws,
      matchId,
      ready: false,
      lastSentSeq: since,
      pendingBalls: [],
    };

    let room = this.clients.get(matchId);
    if (!room) {
      room = new Set();
      this.clients.set(matchId, room);
    }
    room.add(state);

    ws.on("close", () => {
      this.removeClient(state);
    });
    ws.on("error", () => {
      this.removeClient(state);
    });

    // Paged replay (500 rows/page) using indexed (match_id, seq) scan.
    // Each page is sent as soon as it is read so the first ball arrives quickly even for since=0.
    // Live balls broadcast while replay runs are buffered in state.pendingBalls and flushed
    // in strictly ascending seq order with deduplication on lastSentSeq.
    this.beginReplay(matchId);
    try {
      let cursor = since;
      let pageSize = FIRST_REPLAY_PAGE_SIZE;

      while (ws.readyState === WebSocket.OPEN) {
        const res = await pool.query<BallRow>(
          `SELECT ${BALL_SELECT_COLUMNS}
           FROM balls
           WHERE match_id = $1 AND seq > $2
           ORDER BY seq ASC
           LIMIT $3`,
          [matchId, cursor, pageSize]
        );

        const page = res.rows;
        if (page.length === 0 || ws.readyState !== WebSocket.OPEN) {
          break;
        }

        for (const ball of page) {
          if (ws.readyState !== WebSocket.OPEN) break;
          if (ball.seq > state.lastSentSeq) {
            this.sendJson(ws, formatBallWsPayload(ball));
            state.lastSentSeq = ball.seq;
          }
          cursor = ball.seq;

          if (ws.bufferedAmount > WS_HIGH_WATER_MARK_BYTES) {
            await waitForBufferDrain(ws);
          }
        }

        if (page.length < pageSize) {
          break;
        }

        pageSize = REPLAY_PAGE_SIZE;

        // Yield briefly to event loop so live broadcasts and pings stay responsive
        await new Promise<void>((resolve) => setImmediate(resolve));
      }

      if (ws.readyState !== WebSocket.OPEN) {
        this.removeClient(state);
        return;
      }

      // Flush buffered live balls in ascending seq order without duplicates
      state.pendingBalls.sort((a, b) => a.seq - b.seq);
      for (const buffered of state.pendingBalls) {
        if (buffered.seq > state.lastSentSeq) {
          this.sendJson(ws, buffered);
          state.lastSentSeq = buffered.seq;
        }
      }
      state.pendingBalls = [];
      state.ready = true;
    } catch (err) {
      console.error("[ws] Replay error:", err);
      ws.close(1011, "Failed to replay match balls");
      this.removeClient(state);
    } finally {
      this.endReplay(matchId);
    }
  }

  private removeClient(state: ClientState): void {
    const room = this.clients.get(state.matchId);
    if (!room) return;
    room.delete(state);
    if (room.size === 0) {
      this.clients.delete(state.matchId);
    }
  }

  private sendJson(ws: WebSocket, payload: unknown): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }

  broadcastBall(matchId: string, ball: BallRow, scoreboard: Scoreboard): void {
    // Serialize ONCE and reuse the exact string for every socket in this match (zero DB work per client)
    const payload = formatBallWsPayload(ball, scoreboard);
    this.deliverLocalBall(matchId, payload);
    redisPubSub.publish(matchId, payload);
  }

  private deliverLocalBall(matchId: string, payload: BallWsPayload): void {
    const room = this.clients.get(matchId);
    if (!room || room.size === 0) return;

    const serialized = JSON.stringify(payload);
    for (const state of room) {
      if (state.ws.readyState !== WebSocket.OPEN) continue;
      if (!state.ready) {
        state.pendingBalls.push(payload);
        continue;
      }
      if (payload.seq > state.lastSentSeq) {
        state.ws.send(serialized);
        state.lastSentSeq = payload.seq;
      }
    }
  }

  broadcastCommentaryUpdate(
    matchId: string,
    seq: number,
    commentary: string
  ): void {
    this.broadcastGeneric(matchId, {
      type: "commentary",
      matchId,
      seq,
      commentary,
      aiCommentary: true,
    });
  }

  broadcastChat(matchId: string, message: ChatMessageRow): void {
    this.broadcastGeneric(matchId, {
      type: "chat",
      matchId,
      message,
    });
  }

  broadcastLeaderboardUpdated(matchId: string): void {
    this.broadcastGeneric(matchId, {
      type: "leaderboard_updated",
      matchId,
    });
  }

  broadcastInningsSummary(
    matchId: string,
    summary: InningsHighlightSummary
  ): void {
    this.broadcastGeneric(matchId, {
      type: "innings_summary",
      matchId,
      summary,
    });
  }

  broadcastGeneric(matchId: string, payload: unknown): void {
    this.deliverLocalGeneric(matchId, payload);
    redisPubSub.publish(matchId, payload);
  }

  deliverRemote(matchId: string, payload: unknown): void {
    if (
      payload &&
      typeof payload === "object" &&
      (payload as { type?: unknown }).type === "ball" &&
      typeof (payload as { seq?: unknown }).seq === "number"
    ) {
      this.deliverLocalBall(matchId, payload as BallWsPayload);
      return;
    }
    this.deliverLocalGeneric(matchId, payload);
  }

  private deliverLocalGeneric(matchId: string, payload: unknown): void {
    const room = this.clients.get(matchId);
    if (!room || room.size === 0) return;
    const serialized = JSON.stringify(payload);
    for (const state of room) {
      if (state.ready && state.ws.readyState === WebSocket.OPEN) {
        state.ws.send(serialized);
      }
    }
  }

  close(): void {
    if (!this.wss) return;
    for (const client of this.wss.clients) {
      try {
        client.close(1001, "Server shutting down");
      } catch {
        // ignore close errors during shutdown
      }
    }
    this.wss.close();
    this.wss = null;
  }

  getClientCount(matchId?: string): number {
    if (matchId) return this.clients.get(matchId)?.size ?? 0;
    let total = 0;
    for (const room of this.clients.values()) total += room.size;
    return total;
  }
}

export const wsHub = new WsHub();
