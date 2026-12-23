import type { NextFunction, Request, Response } from "express";

interface SlidingWindowOptions {
  maxRequests: number;
  windowMs: number;
  keyFn: (req: Request) => string;
  message?: string;
}

export function createSlidingWindowLimiter(options: SlidingWindowOptions) {
  const hits = new Map<string, number[]>();

  // Periodic cleanup to avoid unbounded memory growth
  const cleanup = setInterval(() => {
    const cutoff = Date.now() - options.windowMs * 2;
    for (const [key, timestamps] of hits.entries()) {
      const fresh = timestamps.filter((t) => t > cutoff);
      if (fresh.length === 0) {
        hits.delete(key);
      } else {
        hits.set(key, fresh);
      }
    }
  }, Math.max(30_000, options.windowMs));
  cleanup.unref();

  return (req: Request, res: Response, next: NextFunction): void => {
    const key = options.keyFn(req);
    const now = Date.now();
    const windowStart = now - options.windowMs;

    const existing = hits.get(key) ?? [];
    const active = existing.filter((t) => t > windowStart);

    if (active.length >= options.maxRequests) {
      const retryAfterSec = Math.max(
        1,
        Math.ceil((active[0] + options.windowMs - now) / 1000)
      );
      res.setHeader("Retry-After", String(retryAfterSec));
      res.status(429).json({
        error:
          options.message ??
          `Rate limit exceeded: max ${options.maxRequests} requests per ${
            options.windowMs / 1000
          }s`,
        retryAfterSeconds: retryAfterSec,
      });
      return;
    }

    active.push(now);
    hits.set(key, active);
    next();
  };
}
