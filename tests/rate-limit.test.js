import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const directory = await mkdtemp(join(tmpdir(), "vekai-rate-"));
process.env.NODE_ENV = "development";
process.env.VEKAI_LOCAL_DB = join(directory, "vekai.sqlite");
delete process.env.DATABASE_URL;

const {
  createRateLimit,
  rateLimitKey,
  socketRateLimitKey,
  userRateLimitKey,
} = await import("../server/rate-limit.js");
const { requireDatabase } = await import("../server/db.js");

function request({ userId, socketAddress = "203.0.113.10", forwarded = "198.51.100.20", ip } = {}) {
  return {
    user: userId ? { id: userId } : null,
    ip: ip ?? forwarded,
    headers: { "x-forwarded-for": forwarded },
    socket: socketAddress ? { remoteAddress: socketAddress } : {},
  };
}

function apply(middleware, req) {
  return new Promise((resolve, reject) => {
    const response = {
      statusCode: 200,
      body: null,
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(body) {
        this.body = body;
        resolve(response);
      },
    };
    middleware(req, response, (error) => (error ? reject(error) : resolve(response)));
  });
}

test("rate limit keys ignore client-supplied forwarded addresses", () => {
  const loggedIn = request({ userId: "user-1", forwarded: "1.2.3.4", ip: "1.2.3.4" });
  assert.equal(rateLimitKey(loggedIn), "user:user-1");
  assert.equal(userRateLimitKey(loggedIn), "user:user-1");
  assert.equal(rateLimitKey(request({ forwarded: "8.8.8.8", ip: "8.8.8.8" })), "socket:203.0.113.10");
  assert.equal(socketRateLimitKey(request({ forwarded: "8.8.8.8", ip: "8.8.8.8" })), "socket:203.0.113.10");
  const noSocket = { ip: "9.9.9.9", headers: { "x-forwarded-for": "9.9.9.9" }, socket: {} };
  assert.equal(rateLimitKey(noSocket), "untrusted");
  assert.equal(rateLimitKey({ ip: "4.4.4.4", headers: { "x-forwarded-for": "4.4.4.4" } }), "untrusted");
  assert.equal(userRateLimitKey({ headers: {} }), "untrusted");
});

test("a logged-in user cannot rotate the limit with X-Forwarded-For", async () => {
  const limit = createRateLimit({ limit: 1, windowMs: 60_000, keyFor: userRateLimitKey, name: "user-rotate" });
  const first = await apply(limit, request({ userId: "user-a", socketAddress: "192.0.2.1", forwarded: "1.1.1.1" }));
  const rotated = await apply(limit, request({ userId: "user-a", socketAddress: "192.0.2.2", forwarded: "2.2.2.2", ip: "2.2.2.2" }));
  const otherUser = await apply(limit, request({ userId: "user-b", socketAddress: "192.0.2.1", forwarded: "1.1.1.1" }));
  assert.equal(first.statusCode, 200);
  assert.equal(rotated.statusCode, 429);
  assert.equal(otherUser.statusCode, 200);
});

test("socket limits ignore X-Forwarded-For and separate TCP peers", async () => {
  const limit = createRateLimit({ limit: 1, windowMs: 60_000, keyFor: socketRateLimitKey, name: "socket-peers" });
  const first = await apply(limit, request({ socketAddress: "192.0.2.10", forwarded: "1.1.1.1", ip: "1.1.1.1" }));
  const rotated = await apply(limit, request({ socketAddress: "192.0.2.10", forwarded: "8.8.4.4", ip: "8.8.4.4" }));
  const otherSocket = await apply(limit, request({ socketAddress: "192.0.2.11", forwarded: "8.8.4.4", ip: "8.8.4.4" }));
  assert.equal(first.statusCode, 200);
  assert.equal(rotated.statusCode, 429);
  assert.equal(otherSocket.statusCode, 200);
});

test("anonymous requests with no socket share one bucket", async () => {
  const limit = createRateLimit({ limit: 1, windowMs: 60_000, name: "anonymous" });
  const first = await apply(limit, { ip: "1.1.1.1", headers: { "x-forwarded-for": "1.1.1.1" } });
  const rotated = await apply(limit, { ip: "2.2.2.2", headers: { "x-forwarded-for": "2.2.2.2" } });
  assert.equal(first.statusCode, 200);
  assert.equal(rotated.statusCode, 429);
  assert.equal(rotated.body.error, "請稍後再試。");
});

test("separate limiters share one database window", async () => {
  const firstInstance = createRateLimit({ limit: 1, windowMs: 60_000, name: "shared" });
  const secondInstance = createRateLimit({ limit: 1, windowMs: 60_000, name: "shared" });
  const req = request({ socketAddress: "192.0.2.40" });
  assert.equal((await apply(firstInstance, req)).statusCode, 200);
  assert.equal((await apply(secondInstance, req)).statusCode, 429);
});

test("hits outside the window no longer count", async () => {
  let current = 1_000_000;
  const limit = createRateLimit({ limit: 1, windowMs: 1000, now: () => current, name: "window" });
  const req = request({ socketAddress: "192.0.2.50" });
  assert.equal((await apply(limit, req)).statusCode, 200);
  assert.equal((await apply(limit, req)).statusCode, 429);
  current += 1000;
  assert.equal((await apply(limit, req)).statusCode, 200);
});

test.after(async () => {
  await requireDatabase().end();
  await rm(directory, { recursive: true, force: true });
});
