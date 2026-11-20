import type { Request, Response, NextFunction } from 'express';

interface RateLimitBucket {
  count: number;
  resetAt: number;
}

const buckets = new Map<string, RateLimitBucket>();
let lastPrunedAt = Date.now();

function pruneExpiredBuckets(now: number): void {
  if (now - lastPrunedAt < 60_000 && buckets.size < 1000) return;
  lastPrunedAt = now;
  for (const [key, bucket] of buckets.entries()) {
    if (bucket.resetAt <= now) {
      buckets.delete(key);
    }
  }
}

export function createRateLimiter(options: {
  windowMs: number;
  maxRequests: number;
  keyPrefix: string;
}) {
  return (req: Request, res: Response, next: NextFunction) => {
    const now = Date.now();
    pruneExpiredBuckets(now);

    const ip = req.ip || req.socket.remoteAddress || 'local';
    const key = `${options.keyPrefix}:${ip}`;

    const existing = buckets.get(key);
    if (!existing || existing.resetAt <= now) {
      buckets.set(key, {
        count: 1,
        resetAt: now + options.windowMs,
      });
      res.setHeader('X-RateLimit-Limit', String(options.maxRequests));
      res.setHeader(
        'X-RateLimit-Remaining',
        String(Math.max(0, options.maxRequests - 1))
      );
      return next();
    }

    existing.count += 1;
    const remaining = Math.max(0, options.maxRequests - existing.count);
    res.setHeader('X-RateLimit-Limit', String(options.maxRequests));
    res.setHeader('X-RateLimit-Remaining', String(remaining));

    if (existing.count > options.maxRequests) {
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((existing.resetAt - now) / 1000)
      );
      res.setHeader('Retry-After', String(retryAfterSeconds));
      return res.status(429).json({
        success: false,
        errorCode: 'RATE_LIMITED',
        retryAfterSeconds,
        error: 'Too many requests. Please wait a moment and try again.',
      });
    }

    return next();
  };
}
