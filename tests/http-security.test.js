import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  AUTH_RATE_LIMIT,
  CHECKOUT_SOCKET_RATE_LIMIT,
  CHECKOUT_USER_RATE_LIMIT,
  RESEND_RATE_LIMIT,
} from "../server/rate-limit.js";
import { seedSession } from "./session-fixture.js";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));

function freePort() {
  return new Promise((resolvePort, reject) => {
    const probe = createServer();
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port = typeof address === "object" && address ? address.port : 0;
      probe.close((error) => (error ? reject(error) : resolvePort(port)));
    });
    probe.on("error", reject);
  });
}

function startServer(port, env) {
  const child = spawn(process.execPath, ["server.mjs"], {
    cwd: root,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  const ready = new Promise((resolveReady, reject) => {
    const timer = setTimeout(() => reject(new Error(`server did not start:\n${output}`)), 15000);
    const onData = (chunk) => {
      output += chunk.toString();
      if (output.includes("Vekai is ready")) {
        clearTimeout(timer);
        resolveReady();
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`server exited ${code}:\n${output}`));
    });
  });
  return { child, ready };
}

function serverEnv(port, directory, extra = {}) {
  return {
    ...process.env,
    PORT: String(port),
    NODE_ENV: "development",
    VEKAI_LOCAL_DB: join(directory, "vekai.sqlite"),
    DATABASE_URL: "",
    VEKAI_TEST_AUTO_VERIFY: "",
    RESEND_API_KEY: "",
    EMAIL_FROM: "",
    TWILIO_ACCOUNT_SID: "",
    TWILIO_AUTH_TOKEN: "",
    TWILIO_FROM_NUMBER: "",
    STRIPE_SECRET_KEY: "",
    STRIPE_WEBHOOK_SECRET: "",
    PAYWALL_ENABLED: "true",
    ...extra,
  };
}

async function postJson(port, path, body, headers = {}) {
  return fetch(`http://127.0.0.1:${port}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

test("health, content security policy, and checkout limits hold on the server", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vekai-http-"));
  const port = await freePort();
  const { child, ready } = startServer(port, serverEnv(port, directory));
  try {
    await ready;

    const health = await fetch(`http://127.0.0.1:${port}/health`);
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { status: "ok" });
    assert.match(health.headers.get("content-security-policy") || "", /default-src 'self'/);

    const home = await fetch(`http://127.0.0.1:${port}/`);
    const policy = home.headers.get("content-security-policy") || "";
    assert.match(policy, /script-src 'self'/);
    assert.match(policy, /style-src 'self' https:\/\/fonts\.googleapis\.com/);
    assert.match(policy, /font-src 'self' https:\/\/fonts\.gstatic\.com/);
    assert.doesNotMatch(policy, /unsafe-inline|unsafe-eval/);

    const signup = await postJson(port, "/api/auth/signup", {
      identifier: "public-signup@example.com",
      password: "correct-horse-battery",
      consent: "yes",
    });
    assert.equal(signup.status, 503);
    assert.equal(signup.headers.get("set-cookie"), null);
    const signupBody = await signup.json();
    assert.equal(signupBody.verificationRequired, undefined);

    for (let attempt = 0; attempt < AUTH_RATE_LIMIT.limit - 1; attempt += 1) {
      const login = await postJson(port, "/api/auth/login", {
        identifier: "public-signup@example.com",
        password: "wrong-password-value",
      }, { "x-forwarded-for": `203.0.113.${attempt + 1}` });
      assert.equal(login.status, 401, `login ${attempt}`);
    }
    const limitedLogin = await postJson(port, "/api/auth/login", {
      identifier: "public-signup@example.com",
      password: "wrong-password-value",
    }, { "x-forwarded-for": "198.51.100.77" });
    assert.equal(limitedLogin.status, 429);

    const checkoutBody = { service: "single", locale: "zh-TW", input: { mobile: "61234567" } };
    for (let attempt = 0; attempt < CHECKOUT_SOCKET_RATE_LIMIT.limit; attempt += 1) {
      const checkout = await postJson(port, "/api/billing/checkout", checkoutBody, {
        "x-forwarded-for": `198.51.100.${attempt + 1}`,
      });
      assert.equal(checkout.status, 401, `checkout ${attempt}`);
    }
    const limitedCheckout = await postJson(port, "/api/billing/checkout", checkoutBody, {
      "x-forwarded-for": "203.0.113.250",
    });
    assert.equal(limitedCheckout.status, 429);
  } finally {
    child.kill("SIGTERM");
    await rm(directory, { recursive: true, force: true });
  }
});

test("resend verification is capped below the shared auth limit", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vekai-resend-"));
  const port = await freePort();
  const { child, ready } = startServer(port, serverEnv(port, directory));
  try {
    await ready;
    for (let attempt = 0; attempt < RESEND_RATE_LIMIT.limit; attempt += 1) {
      const resend = await postJson(port, "/api/auth/resend-verification", {
        identifier: `missing-${attempt}@example.com`,
      });
      assert.equal(resend.status, 200, `resend ${attempt}`);
    }
    const limitedResend = await postJson(port, "/api/auth/resend-verification", {
      identifier: "missing-final@example.com",
    });
    assert.equal(limitedResend.status, 429);
  } finally {
    child.kill("SIGTERM");
    await rm(directory, { recursive: true, force: true });
  }
});

test("checkout is limited per signed-in user", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vekai-checkout-"));
  const port = await freePort();
  const { child, ready } = startServer(port, serverEnv(port, directory));
  try {
    await ready;
    async function openSession(identifier) {
      const cookie = await seedSession(join(directory, "vekai.sqlite"), { email: identifier });
      assert.match(cookie, /vekai_session=/);
      return cookie;
    }

    const userA = await openSession("checkout-a@example.com");
    const userB = await openSession("checkout-b@example.com");
    const checkoutBody = { service: "single", locale: "zh-TW", input: { mobile: "61234567" } };
    for (let attempt = 0; attempt < CHECKOUT_USER_RATE_LIMIT.limit; attempt += 1) {
      const checkout = await postJson(port, "/api/billing/checkout", checkoutBody, {
        cookie: userA,
        "x-forwarded-for": `203.0.113.${attempt + 1}`,
      });
      assert.equal(checkout.status, 503, `paid attempt ${attempt}`);
    }
    const blocked = await postJson(port, "/api/billing/checkout", checkoutBody, {
      cookie: userA,
      "x-forwarded-for": "198.51.100.9",
    });
    assert.equal(blocked.status, 429);
    const otherUser = await postJson(port, "/api/billing/checkout", checkoutBody, {
      cookie: userB,
      "x-forwarded-for": "198.51.100.10",
    });
    assert.equal(otherUser.status, 503);
  } finally {
    child.kill("SIGTERM");
    await rm(directory, { recursive: true, force: true });
  }
});

test("a turned-off paywall saves the reading without calling Stripe", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vekai-paywall-off-"));
  const port = await freePort();
  const { child, ready } = startServer(port, serverEnv(port, directory, {
    PAYWALL_ENABLED: "false",
  }));
  try {
    await ready;
    const cookie = await seedSession(join(directory, "vekai.sqlite"), { email: "preview@example.com" });
    const checkout = await postJson(port, "/api/billing/checkout", {
      service: "single",
      locale: "zh-TW",
      input: { mobile: "98765432" },
    }, { cookie });
    assert.equal(checkout.status, 201);
    const body = await checkout.json();
    assert.equal(body.checkoutUrl, undefined);
    assert.match(body.readingId, /^[0-9a-f-]{36}$/);
    const record = await fetch(`http://127.0.0.1:${port}/api/records/${body.readingId}`, { headers: { cookie } });
    assert.equal(record.status, 200);
    const saved = await record.json();
    assert.equal(saved.record.status, "paid");
    assert.equal(saved.record.result.mobile, "98765432");
  } finally {
    child.kill("SIGTERM");
    await rm(directory, { recursive: true, force: true });
  }
});
