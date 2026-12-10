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

const { signup, login, resendVerification } = await import("../server/auth.js");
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

    process.env.PAYWALL_ENABLED = "false";
    const paywallOff = responseStub();
    await assert.rejects(
      () => signup(signupBody("paywall-off@example.com"), paywallOff),
      (error) => error.status === 503,
    );
    assert.equal(await userRow("email", "paywall-off@example.com"), undefined);
    delete process.env.NODE_ENV;
    const unsetEnv = responseStub();
    await assert.rejects(
      () => signup(signupBody("unset-env@example.com"), unsetEnv),
      (error) => error.status === 503,
    );
    assert.equal(await userRow("email", "unset-env@example.com"), undefined);
    delete process.env.PAYWALL_ENABLED;
    process.env.NODE_ENV = "test";
    process.env.VEKAI_TEST_AUTO_VERIFY = "1";
    process.env.PAYWALL_ENABLED = "false";
    const flagged = responseStub();
    await assert.rejects(
      () => signup(signupBody("flagged@example.com"), flagged),
      (error) => error.status === 503,
    );
    assert.equal(await userRow("email", "flagged@example.com"), undefined);
    assert.equal(flagged.headers["Set-Cookie"], undefined);
    delete process.env.PAYWALL_ENABLED;
    delete process.env.VEKAI_TEST_AUTO_VERIFY;
    process.env.RESEND_API_KEY = "test-key";
    process.env.EMAIL_FROM = "verify@example.com";
    process.env.TWILIO_ACCOUNT_SID = "AC123";
    process.env.TWILIO_AUTH_TOKEN = "token";
    process.env.TWILIO_FROM_NUMBER = "+85260000000";
    globalThis.fetch = async () => new Response(JSON.stringify({ id: "email_1" }), { status: 200 });
    const localSignup = responseStub();
    await signup(signupBody("local@example.com"), localSignup);
    const localUser = await userRow("email", "local@example.com");
    assert.equal(localSignup.statusCode, 201);
    assert.equal(localSignup.body.verificationRequired, true);
    assert.equal(localSignup.headers["Set-Cookie"], undefined);
    assert.equal(localUser.email_verified, 0);
    await requireDatabase().query(
      "update users set email_verified = $1, phone_verified = $1 where email = $2",
      [true, "local@example.com"],
    );
    const wrong = responseStub();
    await assert.rejects(
      () => login({ body: { identifier: "local@example.com", password: "wrong-password-value" } }, wrong),
      (error) => error.status === 401 && error.message === "電子郵件、手機號碼或密碼不正確。",
    );
    const signedIn = responseStub();
    await login({ body: { identifier: "local@example.com", password: "correct-horse-battery" } }, signedIn);
    assert.equal(signedIn.body.user.email, "local@example.com");
    assert.match(signedIn.headers["Set-Cookie"], /vekai_session=/);
    const duplicate = responseStub();
    await signup(signupBody("local@example.com"), duplicate);
    assert.equal(duplicate.statusCode, 201);
    assert.equal(duplicate.body.verificationRequired, false);
    assert.equal(duplicate.body.user.email, "local@example.com");
    assert.match(duplicate.headers["Set-Cookie"], /vekai_session=/);
    const phoneSignup = responseStub();
    await signup(signupBody("98070001"), phoneSignup);
    await requireDatabase().query(
      "update users set phone_verified = $1 where phone = $2",
      [true, "+85298070001"],
    );
    assert.equal((await userRow("phone", "+85298070001")).phone, "+85298070001");
    const phoneLogin = responseStub();
    await login({ body: { identifier: "+852 9807-0001", password: "correct-horse-battery" } }, phoneLogin);
    assert.equal(phoneLogin.body.user.phone, "+85298070001");
    process.env.NODE_ENV = "development";
    delete process.env.RESEND_API_KEY;
    delete process.env.EMAIL_FROM;
    delete process.env.TWILIO_ACCOUNT_SID;
    delete process.env.TWILIO_AUTH_TOKEN;
    delete process.env.TWILIO_FROM_NUMBER;

    process.env.VEKAI_TEST_AUTO_VERIFY = "1";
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

    process.env.NODE_ENV = "test";
    const optedIn = responseStub();
    await assert.rejects(
      () => signup(signupBody("opted-in@example.com"), optedIn),
      (error) => error.status === 503,
    );
    assert.equal(await userRow("email", "opted-in@example.com"), undefined);
    assert.equal(optedIn.headers["Set-Cookie"], undefined);
    delete process.env.VEKAI_TEST_AUTO_VERIFY;

    process.env.RESEND_API_KEY = "test-key";
    process.env.EMAIL_FROM = "verify@example.com";
    const calls = [];
    globalThis.fetch = async (url) => {
      calls.push(String(url));
      return new Response("no", { status: 500 });
    };
    const configured = responseStub();
    await assert.rejects(
      () => signup(signupBody("provider-ready@example.com"), configured),
      (error) => error.status === 502 && error.message === "無法發送驗證電郵。",
    );
    assert.equal(await userRow("email", "provider-ready@example.com"), undefined);
    assert.equal(configured.headers["Set-Cookie"], undefined);
    assert.ok(calls.some((url) => url.includes("api.resend.com")));

    globalThis.fetch = async (url, options) => {
      if (String(url).endsWith("/domains")) {
        return new Response(JSON.stringify({ data: [{ name: "example.com", status: "verified" }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      calls.push(JSON.parse(options.body).from);
      return new Response(JSON.stringify({ id: "email_1" }), { status: 200 });
    };
    const pending = responseStub();
    await signup(signupBody("pending@example.com"), pending);
    assert.equal(pending.body.verificationRequired, true);
    assert.equal(calls.at(-1), "Vekai <verify@example.com>");
    const pendingUser = await userRow("email", "pending@example.com");
    assert.equal(pendingUser.email_verified, 0);
    await requireDatabase().query("delete from verification_challenges where user_id = $1", [pendingUser.id]);
    globalThis.fetch = async () => new Response(JSON.stringify({ message: "The domain is not verified." }), {
      status: 403,
      headers: { "content-type": "application/json" },
    });
    const resumed = responseStub();
    await assert.rejects(
      () => login({ body: { identifier: "pending@example.com", password: "correct-horse-battery" } }, resumed),
      (error) => error.status === 502 && error.message === "寄件網域尚未通過 Resend 驗證。請到 Resend 的 Domains 按 Verify，直到 vekcompany.com 顯示 Verified，然後再註冊。",
    );
    assert.equal((await userRow("email", "pending@example.com")).email_verified, 0);
    assert.equal(await sessionCount(pendingUser.id), 0);
    assert.equal(resumed.headers["Set-Cookie"], undefined);
  } finally {
    globalThis.fetch = originalFetch;
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
});

test("a bare vekcompany sender is completed and a refused domain is rechecked", async () => {
  const originalFetch = globalThis.fetch;
  process.env.NODE_ENV = "development";
  process.env.RESEND_API_KEY = "test-key";
  process.env.EMAIL_FROM = "vek@vekcompany";
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), method: options.method || "GET", body: options.body || "" });
    if (String(url).endsWith("/domains")) {
      return new Response(JSON.stringify({
        data: [{ id: "d91cd9bd-1176-453e-8fc1-35364d380206", name: "vekcompany.com", status: "not_started" }],
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (String(url).endsWith("/verify")) {
      return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    }
    const from = JSON.parse(options.body).from;
    if (calls.filter((call) => String(call.url).endsWith("/emails")).length === 1) {
      return new Response(JSON.stringify({ message: "The vekcompany.com domain is not verified." }), {
        status: 403,
        headers: { "content-type": "application/json" },
      });
    }
    assert.equal(from, "Vekai <vek@vekcompany.com>");
    return new Response(JSON.stringify({ id: "email_2" }), { status: 200 });
  };
  try {
    const response = responseStub();
    await signup(signupBody("recheck@example.com"), response);
    assert.equal(response.statusCode, 201);
    assert.equal(response.body.verificationRequired, true);
    assert.ok(calls.some((call) => call.url.endsWith("/verify") && call.method === "POST"));
    const user = await userRow("email", "recheck@example.com");
    assert.equal(user.email_verified, 0);
    await requireDatabase().query("delete from verification_challenges where user_id = $1", [user.id]);
    await requireDatabase().query("delete from users where id = $1", [user.id]);
  } finally {
    globalThis.fetch = originalFetch;
    delete process.env.RESEND_API_KEY;
    delete process.env.EMAIL_FROM;
  }
});

test("a verified Resend domain replaces an unverified from address", async () => {
  const originalFetch = globalThis.fetch;
  process.env.NODE_ENV = "development";
  process.env.RESEND_API_KEY = "test-key";
  process.env.EMAIL_FROM = "person@gmail.com";
  const sentFrom = [];
  globalThis.fetch = async (url, options = {}) => {
    if (String(url).endsWith("/domains")) {
      return new Response(JSON.stringify({
        data: [{ id: "d91cd9bd-1176-453e-8fc1-35364d380206", name: "vekcompany.com", status: "verified" }],
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    sentFrom.push(JSON.parse(options.body).from);
    return new Response(JSON.stringify({ id: "email_3" }), { status: 200 });
  };
  try {
    const response = responseStub();
    await signup(signupBody("aligned@example.com"), response);
    assert.equal(response.statusCode, 201);
    assert.equal(sentFrom.at(-1), "Vekai <person@vekcompany.com>");
    const user = await userRow("email", "aligned@example.com");
    await requireDatabase().query("delete from verification_challenges where user_id = $1", [user.id]);
    await requireDatabase().query("delete from users where id = $1", [user.id]);
  } finally {
    globalThis.fetch = originalFetch;
    delete process.env.RESEND_API_KEY;
    delete process.env.EMAIL_FROM;
  }
});

test("resend stops after three codes for the same address", async () => {
  const originalFetch = globalThis.fetch;
  process.env.NODE_ENV = "development";
  process.env.RESEND_API_KEY = "test-key";
  process.env.EMAIL_FROM = "verify@example.com";
  let sent = 0;
  globalThis.fetch = async (url) => {
    if (String(url).endsWith("/domains")) {
      return new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "content-type": "application/json" } });
    }
    sent += 1;
    return new Response(JSON.stringify({ id: "email_1" }), { status: 200 });
  };
  try {
    const created = responseStub();
    await signup(signupBody("resend-cap@example.com"), created);
    assert.equal(created.body.verificationRequired, true);
    const user = await userRow("email", "resend-cap@example.com");
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await requireDatabase().query("delete from verification_challenges where user_id = $1", [user.id]);
      const response = responseStub();
      await resendVerification({ body: { identifier: "resend-cap@example.com" } }, response);
      assert.equal(response.body.message, "若帳戶存在且尚未驗證，驗證碼已發送。");
    }
    const blocked = responseStub();
    await resendVerification({ body: { identifier: "resend-cap@example.com" } }, blocked);
    assert.equal(blocked.body.message, "若帳戶存在且尚未驗證，驗證碼已發送。");
    assert.equal(sent, 4);
    await requireDatabase().query("delete from verification_challenges where user_id = $1", [user.id]);
    await requireDatabase().query("delete from users where id = $1", [user.id]);
  } finally {
    globalThis.fetch = originalFetch;
    delete process.env.RESEND_API_KEY;
    delete process.env.EMAIL_FROM;
  }
});

test.after(async () => {
  await requireDatabase().end();
  await rm(directory, { recursive: true, force: true });
});
