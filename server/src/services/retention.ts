import { env } from "../config.js";
import { pool } from "../db/index.js";
import { getCachedMatchMeta } from "./matchEngine.js";
import { wsHub } from "./wsHub.js";

const RETENTION_INTERVAL_MS = 60 * 60 * 1000; // Hourly
const INITIAL_DELAY_MS = 2 * 60 * 1000; // Wait 2 min after boot

class DemoRetentionScheduler {
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  start(): void {
    if (this.timer) return;

    const scheduleNext = (delayMs: number) => {
      this.timer = setTimeout(() => {
        void this.runOnce().finally(() => scheduleNext(RETENTION_INTERVAL_MS));
      }, delayMs);
      this.timer.unref();
    };

    scheduleNext(INITIAL_DELAY_MS);
    console.log(
      `[retention] Demo retention enabled: keep last ${env.DEMO_RETENTION_DAYS} days of cycles (hourly cleanup, skips during active WS replays)`
    );
  }

  stop(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  async runOnce(): Promise<{ deleted: number; skippedReason?: string }> {
    if (this.running) {
      return { deleted: 0, skippedReason: "already_running" };
    }

    // Never delete balls while a client WebSocket replay for 'demo' is in progress
    if (wsHub.hasActiveReplays("demo")) {
      return { deleted: 0, skippedReason: "active_replay" };
    }

    this.running = true;
    try {
      const meta = getCachedMatchMeta("demo");
      let currentCycle = meta?.currentCycle;
      if (currentCycle === undefined) {
        const res = await pool.query<{ current_cycle: number }>(
          "SELECT current_cycle FROM matches WHERE id = 'demo' LIMIT 1"
        );
        if (res.rowCount === 0) return { deleted: 0, skippedReason: "no_demo_match" };
        currentCycle = Number(res.rows[0].current_cycle);
      }

      // Delete only whole completed cycles strictly older than DEMO_RETENTION_DAYS.
      // Never modifies matches.last_seq or the in-memory seq counter, so seq stays monotonic.
      const del = await pool.query(
        `DELETE FROM balls
         WHERE match_id = 'demo'
           AND cycle < $1
           AND cycle IN (
             SELECT cycle
             FROM balls
             WHERE match_id = 'demo'
             GROUP BY cycle
             HAVING MAX(created_at) < NOW() - make_interval(days => $2)
           )`,
        [currentCycle, env.DEMO_RETENTION_DAYS]
      );

      const deleted = del.rowCount ?? 0;
      if (deleted > 0) {
        console.info(
          `[retention] Pruned ${deleted} ball(s) from completed 'demo' cycles older than ${env.DEMO_RETENTION_DAYS} days (seq remains monotonic)`
        );
      }
      return { deleted };
    } catch (err) {
      console.error(
        "[retention] Demo retention cleanup error:",
        err instanceof Error ? err.message : err
      );
      return { deleted: 0, skippedReason: "error" };
    } finally {
      this.running = false;
    }
  }
}

export const demoRetention = new DemoRetentionScheduler();
