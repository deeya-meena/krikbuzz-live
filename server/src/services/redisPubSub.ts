import crypto from "node:crypto";
import { createClient, type RedisClientType } from "redis";
import { env } from "../config.js";

const CHANNEL = "krikbuzz:ws:events";

export interface RedisWsEnvelope {
  instanceId: string;
  matchId: string;
  payload: unknown;
}

type RemoteMessageHandler = (matchId: string, payload: unknown) => void;

class RedisPubSub {
  readonly instanceId = crypto.randomUUID();
  private pub: RedisClientType | null = null;
  private sub: RedisClientType | null = null;
  private connected = false;
  private onMessage: RemoteMessageHandler | null = null;

  isEnabled(): boolean {
    return Boolean(env.REDIS_URL);
  }

  isConnected(): boolean {
    return this.connected;
  }

  async connect(handler: RemoteMessageHandler): Promise<void> {
    if (!env.REDIS_URL) return;
    this.onMessage = handler;

    try {
      const pub = createClient({ url: env.REDIS_URL });
      const sub = pub.duplicate();

      pub.on("error", (err) => {
        console.error("[redis:pub] Error:", err instanceof Error ? err.message : err);
      });
      sub.on("error", (err) => {
        console.error("[redis:sub] Error:", err instanceof Error ? err.message : err);
      });

      await Promise.all([pub.connect(), sub.connect()]);
      await sub.subscribe(CHANNEL, (raw) => {
        try {
          const envMsg = JSON.parse(raw) as RedisWsEnvelope;
          if (!envMsg || envMsg.instanceId === this.instanceId) return;
          this.onMessage?.(envMsg.matchId, envMsg.payload);
        } catch (err) {
          console.warn(
            "[redis:sub] Ignoring malformed envelope:",
            err instanceof Error ? err.message : err
          );
        }
      });

      this.pub = pub;
      this.sub = sub;
      this.connected = true;
      console.log(`[redis] Pub/sub connected on channel '${CHANNEL}' (instance=${this.instanceId.slice(0, 8)})`);
    } catch (err) {
      this.connected = false;
      console.error(
        "[redis] Failed to connect; falling back to single-instance WS fan-out:",
        err instanceof Error ? err.message : err
      );
    }
  }

  publish(matchId: string, payload: unknown): void {
    if (!this.connected || !this.pub) return;
    const envelope: RedisWsEnvelope = {
      instanceId: this.instanceId,
      matchId,
      payload,
    };
    void this.pub.publish(CHANNEL, JSON.stringify(envelope)).catch((err) => {
      console.warn(
        "[redis:pub] Publish failed:",
        err instanceof Error ? err.message : err
      );
    });
  }

  async close(): Promise<void> {
    this.connected = false;
    const tasks: Promise<unknown>[] = [];
    if (this.sub) {
      tasks.push(this.sub.unsubscribe(CHANNEL).catch(() => {}).then(() => this.sub?.quit().catch(() => {})));
      this.sub = null;
    }
    if (this.pub) {
      tasks.push(this.pub.quit().catch(() => {}));
      this.pub = null;
    }
    await Promise.all(tasks);
  }
}

export const redisPubSub = new RedisPubSub();
