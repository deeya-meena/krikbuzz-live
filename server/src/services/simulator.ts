import { env } from "../config.js";
import { bowlNextBall } from "./matchEngine.js";

interface SimulatorEntry {
  running: boolean;
  timer: NodeJS.Timeout | null;
  intervalMs: number;
  nextTickAt: number;
  consecutiveFailures: number;
}

const MAX_FAILURE_BACKOFF_MS = 1000;

function isDuplicateKeyError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { code?: string; message?: string; cause?: { code?: string; message?: string } };
  const code = e.code ?? e.cause?.code ?? "";
  const msg = `${e.message ?? ""} ${e.cause?.message ?? ""}`;
  return code === "23505" || /duplicate key value violates unique constraint/i.test(msg);
}

class MatchSimulator {
  private entries = new Map<string, SimulatorEntry>();
  private inFlight = new Set<string>();

  start(matchId: string, intervalMs = env.DEMO_SIMULATOR_INTERVAL_MS): void {
    const existing = this.entries.get(matchId);
    if (existing?.running) return;

    const entry: SimulatorEntry = {
      running: true,
      timer: null,
      intervalMs,
      nextTickAt: Date.now(),
      consecutiveFailures: 0,
    };
    this.entries.set(matchId, entry);

    const scheduleAt = (targetTimeMs: number) => {
      if (!entry.running) return;
      const delayMs = Math.max(0, targetTimeMs - Date.now());
      entry.timer = setTimeout(() => {
        void tick();
      }, delayMs);
    };

    const tick = async () => {
      if (!entry.running) return;
      if (this.inFlight.has(matchId)) {
        // Previous ball is still in flight; check again shortly without drifting far
        scheduleAt(Date.now() + 100);
        return;
      }

      // Fixed-rate anchor: nextTick = previousScheduledTime + intervalMs
      const scheduledFor = entry.nextTickAt;
      let nextTickTarget = scheduledFor + entry.intervalMs;

      this.inFlight.add(matchId);
      try {
        await bowlNextBall(matchId);
        if (entry.consecutiveFailures > 0) {
          console.info(
            `[simulator:${matchId}] Recovered after ${entry.consecutiveFailures} failure(s); resuming ${entry.intervalMs}ms fixed-rate cadence`
          );
        }
        entry.consecutiveFailures = 0;

        // If a transient stall pushed us more than a full interval behind,
        // re-anchor cleanly so we don't fire a burst of catch-up balls back-to-back.
        const now = Date.now();
        if (nextTickTarget < now - entry.intervalMs) {
          nextTickTarget = now + entry.intervalMs;
        }
      } catch (err) {
        if (isDuplicateKeyError(err)) {
          // Never back off on duplicate-key; stay locked to the fixed 2.5s schedule
          console.warn(
            `[simulator:${matchId}] Duplicate-key ignored; keeping fixed ${entry.intervalMs}ms schedule`
          );
        } else {
          entry.consecutiveFailures += 1;
          // Jittered backoff capped at 1s, never sleeping past the next scheduled tick
          const baseBackoff = Math.min(
            MAX_FAILURE_BACKOFF_MS,
            200 * Math.pow(2, Math.min(entry.consecutiveFailures - 1, 3))
          );
          const jitter = Math.floor(Math.random() * 150);
          const backoffMs = Math.min(MAX_FAILURE_BACKOFF_MS, baseBackoff + jitter);
          nextTickTarget = Math.min(nextTickTarget, Date.now() + backoffMs);
          console.error(
            `[simulator:${matchId}] Error bowling ball (failure #${entry.consecutiveFailures}, backoff ${backoffMs}ms):`,
            err instanceof Error ? err.message : err
          );
        }
      } finally {
        this.inFlight.delete(matchId);
        entry.nextTickAt = nextTickTarget;
        scheduleAt(entry.nextTickAt);
      }
    };

    // Resume cleanly from stored state with zero catch-up burst at fixed 2.5s cadence
    entry.nextTickAt = Date.now() + intervalMs;
    scheduleAt(entry.nextTickAt);

    console.log(
      `[simulator] Started fixed-rate loop for '${matchId}' (interval ${intervalMs}ms)`
    );
  }

  stop(matchId: string): boolean {
    const entry = this.entries.get(matchId);
    if (!entry) return false;
    entry.running = false;
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
    this.entries.delete(matchId);
    console.log(`[simulator] Stopped loop for '${matchId}'`);
    return true;
  }

  stopAll(): void {
    for (const [matchId] of this.entries.entries()) {
      this.stop(matchId);
    }
  }

  isRunning(matchId: string): boolean {
    return this.entries.get(matchId)?.running ?? false;
  }
}

export const matchSimulator = new MatchSimulator();
