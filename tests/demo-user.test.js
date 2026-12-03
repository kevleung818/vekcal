import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import net from "node:net";

const root = fileURLToPath(new URL("..", import.meta.url));
const DEMO_EMAIL = "demo@vekai.app";
const DEMO_PASSWORD = "VekaiDemo89";

function temporaryDatabase() {
  const directory = mkdtempSync(join(tmpdir(), "vekai-demo-"));
  return { directory, file: join(directory, "vekai.sqlite") };
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

function startServer(port, databaseFile) {
  const child = spawn(process.execPath, ["server.mjs"], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      VEKAI_LOCAL_DB: databaseFile,
      NODE_ENV: "development",
      DATABASE_URL: "",
      RESEND_API_KEY: "",
      EMAIL_FROM: "",
      TWILIO_ACCOUNT_SID: "",
      TWILIO_AUTH_TOKEN: "",
      TWILIO_FROM_NUMBER: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  return { child, readOutput: () => output };
}

async function waitForReady(child, readOutput) {
  const started = Date.now();
  while (Date.now() - started < 20000) {
    if (readOutput().includes("Vekai is ready")) return;
    if (child.exitCode !== null) {
      throw new Error(`server exited ${child.exitCode}\n${readOutput()}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`server did not start\n${readOutput()}`);
}

async function stopServer(child) {
  if (!child || child.exitCode !== null) return;
  child.kill("SIGTERM");
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      resolve();
    }, 5000);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

function readDemoUsers(databaseFile) {
  const database = new DatabaseSync(databaseFile, { readOnly: true });
  try {
    return database.prepare(
      `select email, display_name, email_verified, phone_verified, privacy_consented_at, password_hash
       from users where lower(email) = ?`,
    ).all(DEMO_EMAIL);
  } finally {
    database.close();
  }
}

async function loginRequest(port) {
  const response = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ identifier: DEMO_EMAIL, password: DEMO_PASSWORD }),
  });
  return {
    status: response.status,
    body: await response.json(),
    cookies: response.headers.getSetCookie(),
  };
}

test("server startup seeds a verified demo user that can log in", async (t) => {
  const database = temporaryDatabase();
  let current;
  t.after(async () => {
    await stopServer(current?.child);
    rmSync(database.directory, { recursive: true, force: true });
  });

  const port = await freePort();
  current = startServer(port, database.file);
  await waitForReady(current.child, current.readOutput);
  const firstOutput = current.readOutput();
  assert.match(firstOutput, /Seeded verified demo account for demo@vekai\.app/);
  assert.equal(firstOutput.includes(DEMO_PASSWORD), false);

  const firstLogin = await loginRequest(port);
  assert.equal(firstLogin.status, 200);
  assert.equal(firstLogin.body.verificationRequired, undefined);
  assert.equal(firstLogin.body.user.email, DEMO_EMAIL);
  assert.equal(firstLogin.body.user.displayName, "Demo");
  assert.ok(firstLogin.cookies.some((cookie) => cookie.startsWith("vekai_session=") && cookie.includes("HttpOnly")));

  await stopServer(current.child);
  const seeded = readDemoUsers(database.file);
  assert.equal(seeded.length, 1);
  assert.equal(seeded[0].email, DEMO_EMAIL);
  assert.equal(seeded[0].display_name, "Demo");
  assert.equal(seeded[0].email_verified, 1);
  assert.ok(seeded[0].privacy_consented_at);
  assert.equal(String(seeded[0].password_hash).includes(DEMO_PASSWORD), false);

  current = startServer(port, database.file);
  await waitForReady(current.child, current.readOutput);
  const secondOutput = current.readOutput();
  assert.equal(secondOutput.includes("Seeded verified demo account"), false);
  assert.equal(secondOutput.includes(DEMO_PASSWORD), false);

  const secondLogin = await loginRequest(port);
  assert.equal(secondLogin.status, 200);
  assert.equal(secondLogin.body.verificationRequired, undefined);
  assert.equal(secondLogin.body.user.displayName, "Demo");
  assert.equal(readDemoUsers(database.file).length, 1);
});

test("ensureDemoUser inserts the demo account once", async (t) => {
  const database = temporaryDatabase();
  process.env.VEKAI_LOCAL_DB = database.file;
  process.env.NODE_ENV = "test";
  delete process.env.DATABASE_URL;

  const logs = [];
  const originalLog = console.log;
  console.log = (...args) => { logs.push(args.map(String).join(" ")); };
  try {
    const { ensureDemoUser, login } = await import("../server/auth.js");
    const { pool } = await import("../server/db.js");
    t.after(async () => {
      console.log = originalLog;
      await pool?.end();
      rmSync(database.directory, { recursive: true, force: true });
    });

    await ensureDemoUser();
    await ensureDemoUser();
    assert.equal(logs.length, 1);
    assert.equal(logs.some((line) => line.includes(DEMO_PASSWORD)), false);

    const stored = await pool.query(
      "select email, display_name, email_verified, privacy_consented_at from users where lower(email) = $1",
      [DEMO_EMAIL],
    );
    assert.equal(stored.rows.length, 1);
    assert.equal(stored.rows[0].display_name, "Demo");
    assert.ok(stored.rows[0].email_verified);
    assert.ok(stored.rows[0].privacy_consented_at);

    let statusCode = 200;
    let body;
    const response = {
      setHeader() {},
      status(code) { statusCode = code; return this; },
      json(payload) { body = payload; },
    };
    await login({ body: { identifier: DEMO_EMAIL, password: DEMO_PASSWORD } }, response);
    assert.equal(statusCode, 200);
    assert.equal(body.verificationRequired, undefined);
    assert.equal(body.user.displayName, "Demo");
  } finally {
    console.log = originalLog;
  }
});
