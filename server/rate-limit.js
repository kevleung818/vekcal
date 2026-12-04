// request.ip follows X-Forwarded-For when trust proxy is enabled, so a client
// can rotate buckets. Use the session user, otherwise the TCP peer.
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
export const CHECKOUT_USER_RATE_LIMIT = Object.freeze({ limit: 5, windowMs: 10 * 60_000 });
export const CHECKOUT_SOCKET_RATE_LIMIT = Object.freeze({ limit: 15, windowMs: 10 * 60_000 });

export function createRateLimit({ limit, windowMs, keyFor = rateLimitKey, now = () => Date.now() }) {
  const buckets = new Map();
  return function rateLimit(request, response, next) {
    const current = now();
    const key = keyFor(request);
    const hits = (buckets.get(key) || []).filter((time) => current - time < windowMs);
    if (hits.length >= limit) {
      buckets.set(key, hits);
      response.status(429).json({ error: "請稍後再試。" });
      return;
    }
    hits.push(current);
    buckets.set(key, hits);
    next();
  };
}
