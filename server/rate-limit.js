// request.ip follows X-Forwarded-For when trust proxy is enabled, so a client
// can rotate buckets. Use the session user, otherwise the TCP peer.
// Hits live in the shared database so every instance counts the same window.
import { requireDatabase } from "./db.js";

const UNTRUSTED_BUCKET = "untrusted";

function userId(request) {
  const id = request.user?.id;
  return typeof id === "string" && id.length > 0 ? id : "";
}

export function userRateLimitKey(request) {
  const id = userId(request);
  return id ? `user:${id}` : UNTRUSTED_BUCKET;
}

export function socketRateLimitKey(request) {
  const address = request.socket?.remoteAddress;
  return typeof address === "string" && address.length > 0 ? `socket:${address}` : UNTRUSTED_BUCKET;
}

export function rateLimitKey(request) {
  return userId(request) ? userRateLimitKey(request) : socketRateLimitKey(request);
}

export const AUTH_RATE_LIMIT = Object.freeze({ limit: 10, windowMs: 60_000 });
export const RESEND_RATE_LIMIT = Object.freeze({ limit: 3, windowMs: 15 * 60_000 });
export const CHECKOUT_USER_RATE_LIMIT = Object.freeze({ limit: 5, windowMs: 10 * 60_000 });
export const CHECKOUT_SOCKET_RATE_LIMIT = Object.freeze({ limit: 15, windowMs: 10 * 60_000 });

export async function takeRateLimit({ name, key, limit, windowMs, now = Date.now }) {
  const current = now();
  const bucketKey = `${name}:${String(key).slice(0, 180)}`;
  const result = await requireDatabase().query(
    `insert into rate_limit_buckets (bucket_key, window_start, hits)
     values ($1, $2, 1)
     on conflict (bucket_key) do update set
       hits = case when rate_limit_buckets.window_start <= $3 then 1 else rate_limit_buckets.hits + 1 end,
       window_start = case when rate_limit_buckets.window_start <= $3 then excluded.window_start else rate_limit_buckets.window_start end
     returning hits`,
    [bucketKey, new Date(current).toISOString(), new Date(current - windowMs).toISOString()],
  );
  return Number(result.rows[0]?.hits ?? 0) <= limit;
}

export function createRateLimit({ limit, windowMs, keyFor = rateLimitKey, now = () => Date.now(), name = "default" }) {
  return function rateLimit(request, response, next) {
    takeRateLimit({ name, key: keyFor(request), limit, windowMs, now }).then((allowed) => {
      if (response.headersSent) return;
      if (!allowed) {
        response.status(429).json({ error: "請稍後再試。" });
        return;
      }
      next();
    }).catch(next);
  };
}
