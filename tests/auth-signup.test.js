import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const saved = {};
const keys = [
  "NODE_ENV",
  "DATABASE_URL",
  "VEKAI_LOCAL_DB",
  "VEKAI_TEST_AUTO_VERIFY",
  "RESEND_API_KEY",
  "EMAIL_FROM",
  "TWILIO_ACCOUNT_SID",
  "TWILIO_AUTH_TOKEN",
  "TWILIO_FROM_NUMBER",
];
for (const key of keys) saved[key] = process.env[key];

const directory = await mkdtemp(join(tmpdir(), "vekai-auth-"));
process.env.NODE_ENV = "development";
process.env.VEKAI_LOCAL_DB = join(directory, "vekai.sqlite");
delete process.env.DATABASE_URL;
delete process.env.VEKAI_TEST_AUTO_VERIFY;
delete process.env.RESEND_API_KEY;
delete process.env.EMAIL_FROM;
delete process.env.TWILIO_ACCOUNT_SID;
delete process.env.TWILIO_AUTH_TOKEN;
delete process.env.TWILIO_FROM_NUMBER;

const { signup } = await import("../server/auth.js");
const { requireDatabase } = await import("../server/db.js");

function responseStub() {
  return {
    statusCode: 200,
    body: null,
    headers: {},
    setHeader(name, value) {
      this.headers[name] = value;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

function signupBody(identifier) {
  return {
    body: {
      identifier,
      password: "correct-horse-battery",
      consent: "yes",
      displayName: "Security",
    },
  };
}

async function userRow(column, value) {
  const result = await requireDatabase().query(`select * from users where ${column} = $1`, [value]);
  return result.rows[0];
}

async function sessionCount(userId) {
  const result = await requireDatabase().query("select token_hash from sessions where user_id = $1", [userId]);
  return result.rows.length;
}

test("signup stays unverified unless a test explicitly opts in", async () => {
  const originalFetch = globalThis.fetch;
  try {
    delete process.env.VEKAI_TEST_AUTO_VERIFY;
    process.env.NODE_ENV = "development";
    const emailResponse = responseStub();
    await assert.rejects(
      () => signup(signupBody("unverified@example.com"), emailResponse),
      (error) => error.status === 503 && error.expose === true,
    );
    assert.equal(await userRow("email", "unverified@example.com"), undefined);
    assert.equal(emailResponse.headers["Set-Cookie"], undefined);

    process.env.VEKAI_TEST_AUTO_VERIFY = "true";
    const phoneResponse = responseStub();
    await assert.rejects(
      () => signup(signupBody("+85291234567"), phoneResponse),
      (error) => error.status === 503 && /Twilio/.test(error.message),
    );
    assert.equal(await userRow("phone", "+85291234567"), undefined);
    assert.equal(phoneResponse.headers["Set-Cookie"], undefined);

    process.env.NODE_ENV = "production";
    process.env.VEKAI_TEST_AUTO_VERIFY = "1";
    const productionResponse = responseStub();
    await assert.rejects(
      () => signup(signupBody("production-flag@example.com"), productionResponse),
      (error) => error.status === 503,
    );
    assert.equal(await userRow("email", "production-flag@example.com"), undefined);
    assert.equal(productionResponse.headers["Set-Cookie"], undefined);

    process.env.NODE_ENV = "development";
    process.env.VEKAI_TEST_AUTO_VERIFY = "1";
    const optedIn = responseStub();
    await signup(signupBody("opted-in@example.com"), optedIn);
    const optedUser = await userRow("email", "opted-in@example.com");
    assert.equal(optedIn.statusCode, 201);
    assert.equal(optedIn.body.verificationRequired, false);
    assert.match(optedIn.headers["Set-Cookie"], /vekai_session=/);
    assert.equal(optedUser.email_verified, 1);
    assert.equal(optedUser.phone_verified, 1);
    assert.equal(await sessionCount(optedUser.id), 1);

    process.env.RESEND_API_KEY = "test-key";
    process.env.EMAIL_FROM = "Vekai <vek@vekcompany.com>";
    const calls = [];
    globalThis.fetch = async (url, init) => {
      const headers = new Headers(init?.headers);
      calls.push({ url: String(url), idempotencyKey: headers.get("Idempotency-Key"), body: init?.body });
      return new Response("no", { status: 500, headers: { "retry-after": "0" } });
    };
    const configured = responseStub();
    await assert.rejects(
      () => signup(signupBody("provider-ready@example.com"), configured),
      (error) => error.status === 502,
    );
    const configuredUser = await userRow("email", "provider-ready@example.com");
    assert.equal(configuredUser.email_verified, 0);
    assert.equal(configuredUser.phone_verified, 0);
    assert.equal(await sessionCount(configuredUser.id), 0);
    assert.equal(configured.headers["Set-Cookie"], undefined);
    assert.equal(calls.length, 4);
    assert.ok(calls.every((call) => call.url.includes("https://api.resend.com/emails")));
    assert.ok(calls.every((call) => call.idempotencyKey.startsWith("signup-verification/")));
    assert.equal(new Set(calls.map((call) => call.idempotencyKey)).size, 1);
    assert.match(calls[0].body, /Vekai <vek@vekcompany.com>/);

    const sent = [];
    globalThis.fetch = async (url, init) => {
      sent.push(new Headers(init?.headers).get("Idempotency-Key"));
      return Response.json({ id: "email_test_1" });
    };
    const delivered = responseStub();
    await signup(signupBody("delivered@example.com"), delivered);
    const deliveredUser = await userRow("email", "delivered@example.com");
    assert.equal(delivered.statusCode, 201);
    assert.equal(delivered.body.verificationRequired, true);
    assert.equal(deliveredUser.email_verified, 0);
    assert.equal(await sessionCount(deliveredUser.id), 0);
    assert.equal(sent.length, 1);
    assert.match(sent[0], /^signup-verification\//);
  } finally {
    globalThis.fetch = originalFetch;
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
});

test.after(async () => {
  await requireDatabase().end();
  await rm(directory, { recursive: true, force: true });
});
