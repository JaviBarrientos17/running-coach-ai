import { Ratelimit } from "@upstash/ratelimit";
import { createHash } from "node:crypto";
import { getRedis } from "./redis.js";

const limits = { login: 5, token: 10, registration: 5, mcp: 60, garmin: 30, anonymous: 30 } as const;
type Bucket = keyof typeof limits;
const instances = new Map<Bucket, Ratelimit>();

export function fingerprint(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

export function ipOf(req: any): string {
  const ip = req.headers["x-vercel-forwarded-for"];
  return typeof ip === "string" ? ip.split(",")[0].trim().slice(0, 100) : "unknown";
}

export class RateLimitError extends Error {
  constructor(public retryAfter: number) { super("Rate limit exceeded"); }
}

export async function enforceLimit(bucket: Bucket, identity: string) {
  let limiter = instances.get(bucket);
  if (!limiter) {
    limiter = new Ratelimit({
      redis: getRedis(),
      limiter: Ratelimit.slidingWindow(limits[bucket], "1 m"),
      prefix: "running-coach:rl:" + bucket,
      analytics: false,
      timeout: 0,
    });
    instances.set(bucket, limiter);
  }
  const result = await limiter.limit(fingerprint(identity));
  if (!result.success || result.reason === "timeout") {
    throw new RateLimitError(Math.max(1, Math.ceil((result.reset - Date.now()) / 1000)));
  }
}

export function handleLimit(error: unknown, res: any): boolean {
  if (!(error instanceof RateLimitError)) return false;
  res.setHeader("Retry-After", String(error.retryAfter));
  res.status(429).json({ error: "rate_limit_exceeded" });
  return true;
}
