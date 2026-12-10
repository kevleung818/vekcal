import crypto from "node:crypto";
import { promisify } from "node:util";
import { pool, requireDatabase } from "./db.js";
import { RESEND_RATE_LIMIT, takeRateLimit } from "./rate-limit.js";
import { isAdminEmail } from "./admin.js";

const scrypt = promisify(crypto.scrypt);
const SESSION_COOKIE = "vekai_session";
const GITHUB_STATE_COOKIE = "vekai_github_oauth_state";
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const CODE_TTL_MS = 10 * 60 * 1000;
const GENDER_IDENTITIES = new Set([
  "woman",
  "man",
  "non-binary",
  "prefer-not-to-say",
]);

function httpError(message, status) {
  const error = new Error(message);
  error.status = status;
  error.expose = true;
  return error;
}

function normalizeIdentifier(value) {
  const identifier = String(value ?? "").trim();
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(identifier)) {
    return { type: "email", value: identifier.toLowerCase() };
  }
  const compact = identifier.replace(/[\s()-]/g, "");
  let phone = compact;
  if (/^852\d{8}$/.test(phone)) phone = `+${phone}`;
  else if (/^\d{8}$/.test(phone)) phone = `+852${phone}`;
  if (/^\+[1-9]\d{7,14}$/.test(phone)) {
    return { type: "phone", value: phone };
  }
  throw httpError("請輸入有效的電子郵件，或 8 位香港手機號碼。", 400);
}

function safeUser(row) {
  return {
    id: row.id,
    email: row.email,
    phone: row.phone,
    displayName: row.display_name,
    genderIdentity: row.gender_identity,
    createdAt: row.created_at,
  };
}

async function derivePasswordHash(password) {
  const salt = crypto.randomBytes(16);
  const derived = await scrypt(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return `${salt.toString("hex")}:${derived.toString("hex")}`;
}

async function hashPassword(password) {
  if (typeof password !== "string" || password.length < 12 || password.length > 256) {
    throw httpError("密碼須介乎 12 至 256 個字元。", 400);
  }
  return derivePasswordHash(password);
}

async function passwordMatches(password, storedHash) {
  const [saltHex, hashHex] = String(storedHash ?? "").split(":");
  if (!/^[\da-f]{32}$/i.test(saltHex) || !/^[\da-f]{128}$/i.test(hashHex)) return false;
  const derived = await scrypt(password, Buffer.from(saltHex, "hex"), 64, { N: 16384, r: 8, p: 1 });
  return crypto.timingSafeEqual(derived, Buffer.from(hashHex, "hex"));
}

function getCookie(request, name) {
  const cookie = request.headers.cookie?.split(";").map((part) => part.trim())
    .find((part) => part.startsWith(`${name}=`));
  return cookie ? decodeURIComponent(cookie.slice(name.length + 1)) : "";
}

function requestIsHttps(request) {
  if (request?.secure) return true;
  const forwarded = request?.headers?.["x-forwarded-proto"];
  const proto = Array.isArray(forwarded) ? forwarded[0] : forwarded;
  return String(proto || "").split(",")[0].trim() === "https";
}

function secureCookieSuffix(request) {
  return process.env.NODE_ENV === "production" || requestIsHttps(request) ? "; Secure" : "";
}

function setSessionCookie(response, token, maxAge, request) {
  response.setHeader(
    "Set-Cookie",
    `${SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${secureCookieSuffix(request)}`,
  );
}

function setGithubStateCookie(response, state, maxAge, request) {
  const secure = secureCookieSuffix(request);
  response.append(
    "Set-Cookie",
    `${GITHUB_STATE_COOKIE}=${encodeURIComponent(state)}; HttpOnly; SameSite=Lax; Path=/api/auth/github; Max-Age=${maxAge}${secure}`,
  );
}

function adminLoginRedirect(response, code) {
  const appUrl = new URL("/", process.env.APP_URL || "http://localhost:4173");
  appUrl.searchParams.set("adminLogin", code);
  appUrl.hash = "admin";
  response.redirect(303, appUrl.toString());
}

export function startGithubAdminLogin(request, response) {
  const clientId = process.env.GITHUB_CLIENT_ID;
  if (!clientId || !process.env.GITHUB_CLIENT_SECRET || !process.env.APP_URL) {
    return adminLoginRedirect(response, "not-configured");
  }
  if (!process.env.ADMIN_EMAILS?.trim()) return adminLoginRedirect(response, "not-configured");

  const state = crypto.randomBytes(32).toString("base64url");
  setGithubStateCookie(response, state, 600, request);
  const redirectUri = new URL("/api/auth/github/callback", process.env.APP_URL).toString();
  const authorizationUrl = new URL("https://github.com/login/oauth/authorize");
  authorizationUrl.searchParams.set("client_id", clientId);
  authorizationUrl.searchParams.set("redirect_uri", redirectUri);
  authorizationUrl.searchParams.set("scope", "read:user user:email");
  authorizationUrl.searchParams.set("state", state);
  return response.redirect(302, authorizationUrl.toString());
}

export async function finishGithubAdminLogin(request, response) {
  const cookieState = getCookie(request, GITHUB_STATE_COOKIE);
  setGithubStateCookie(response, "", 0, request);
  const requestState = String(request.query.state || "");
  if (
    !/^[\w-]{43}$/.test(requestState)
    || !cookieState
    || requestState.length !== cookieState.length
    || !crypto.timingSafeEqual(Buffer.from(requestState), Buffer.from(cookieState))
    || !request.query.code
  ) {
    return adminLoginRedirect(response, "invalid-state");
  }
  const clientId = process.env.GITHUB_CLIENT_ID;
  const clientSecret = process.env.GITHUB_CLIENT_SECRET;
  const appUrl = process.env.APP_URL;
  if (!clientId || !clientSecret || !appUrl || !process.env.ADMIN_EMAILS?.trim()) {
    return adminLoginRedirect(response, "not-configured");
  }

  const redirectUri = new URL("/api/auth/github/callback", appUrl).toString();
  const tokenResponse = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({
      client_id: clientId,
      client_secret: clientSecret,
      code: String(request.query.code),
      redirect_uri: redirectUri,
      state: requestState,
    }),
  });
  if (!tokenResponse.ok) return adminLoginRedirect(response, "github-error");
  const tokenPayload = await tokenResponse.json();
  if (typeof tokenPayload.access_token !== "string" || !tokenPayload.access_token) {
    return adminLoginRedirect(response, "github-error");
  }

  const emailResponse = await fetch("https://api.github.com/user/emails", {
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${tokenPayload.access_token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "Vekai",
    },
  });
  if (!emailResponse.ok) return adminLoginRedirect(response, "github-error");
  const emails = await emailResponse.json();
  const primaryEmail = Array.isArray(emails)
    ? emails.find((entry) => entry.primary && entry.verified)?.email
    : null;
  const revokeResponse = await fetch(`https://api.github.com/applications/${encodeURIComponent(clientId)}/token`, {
    method: "DELETE",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`,
      "Content-Type": "application/json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "Vekai",
    },
    body: JSON.stringify({ access_token: tokenPayload.access_token }),
  });
  if (!revokeResponse.ok) return adminLoginRedirect(response, "github-error");
  if (typeof primaryEmail !== "string" || !primaryEmail.trim()) {
    return adminLoginRedirect(response, "email-unverified");
  }
  const email = primaryEmail.trim().toLowerCase();
  if (!isAdminEmail(email)) return adminLoginRedirect(response, "not-admin");

  const userResult = await requireDatabase().query(
    "select id from users where lower(email) = $1 and email_verified = true",
    [email],
  );
  const user = userResult.rows[0];
  if (!user) return adminLoginRedirect(response, "account-required");
  await createSession(user.id, response, request);
  const appRedirect = new URL("/", appUrl);
  appRedirect.hash = "admin";
  return response.redirect(303, appRedirect.toString());
}

async function createSession(userId, response, request) {
  const db = requireDatabase();
  const token = crypto.randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  await db.query(
    "insert into sessions (token_hash, user_id, expires_at) values ($1, $2, $3)",
    [crypto.createHash("sha256").update(token).digest("hex"), userId, expiresAt],
  );
  setSessionCookie(response, token, SESSION_TTL_MS / 1000, request);
}

function secret(name) {
  return String(process.env[name] ?? "").trim().replace(/^['"]|['"]$/g, "");
}

function mailFrom() {
  let from = secret("EMAIL_FROM");
  from = from.replace(/@vekcompany>/i, "@vekcompany.com>").replace(/@vekcompany$/i, "@vekcompany.com");
  const address = from.match(/<([^>]+)>/)?.[1] || from;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) return "";
  return from.includes("<") ? from : `Vekai <${address}>`;
}

function publicProviderMessage(fallback, detail) {
  if (fallback !== "無法發送驗證電郵。") {
    return detail ? `${fallback} ${detail}` : fallback;
  }
  const text = detail.toLowerCase();
  if (/not verified|verify your domain|domain mismatch|not authorized to send/.test(text)) {
    const status = detail.match(/Domain status: ([a-z_]+)/)?.[1];
    if (status === "verified" || status === "partially_verified") {
      return "Resend 已顯示網域已驗證，但這個 API 金鑰仍拒絕寄出。請在顯示 Verified 的同一個 Resend 帳戶建立金鑰，並在 App Secrets 更新 RESEND_API_KEY。";
    }
    if (status === "missing") {
      return "這個網站的 RESEND_API_KEY 所屬帳戶沒有已驗證的 vekcompany.com。請改用顯示 Verified 的那個 Resend 帳戶的 API 金鑰。";
    }
    if (status) {
      return `寄件網域尚未通過 Resend 驗證（狀態：${status}）。系統已要求 Resend 重新檢查 vekcompany.com，請等一兩分鐘再註冊。`;
    }
    return "寄件網域尚未通過 Resend 驗證。請到 Resend 的 Domains 按 Verify，直到 vekcompany.com 顯示 Verified，然後再註冊。";
  }
  if (/testing emails|only send/.test(text)) {
    return "Resend 仍在測試模式，只能寄給帳戶本人。請先驗證 vekcompany.com，並把 EMAIL_FROM 設成該網域上的地址。";
  }
  if (/invalid [`']?from[`']?|invalid from|from address/.test(text)) {
    return "EMAIL_FROM 不是有效的寄件地址。請在 App Secrets 改成已驗證網域上的地址，例如 verify@vekcompany.com。";
  }
  return detail ? `${fallback} ${detail}` : fallback;
}

async function providerFailure(response, fallback) {
  let detail = "";
  try {
    const body = await response.json();
    const message = typeof body?.message === "string" ? body.message : "";
    detail = message.replace(/\s+/g, " ").slice(0, 160);
  } catch {
    detail = "";
  }
  if (/re_[A-Za-z0-9]|sk_|bearer|api[_-]?key|token/i.test(detail)) detail = "";
  throw httpError(publicProviderMessage(fallback, detail), 502);
}

async function sendCode(user, purpose) {
  const db = requireDatabase();
  const contactType = user.email ? "email" : "phone";
  const contact = user.email || user.phone;
  const recent = await db.query(
    "select created_at from verification_challenges where user_id = $1 and purpose = $2 order by created_at desc limit 1",
    [user.id, purpose],
  );
  if (recent.rows[0] && Date.now() - new Date(recent.rows[0].created_at).getTime() < 60_000) {
    throw httpError("請稍等一分鐘再要求驗證碼。", 429);
  }

  const code = String(crypto.randomInt(100000, 1000000));
  const challengeId = crypto.randomUUID();
  const codeHash = crypto.createHash("sha256").update(`${challengeId}:${code}`).digest("hex");
  await db.query(
    `insert into verification_challenges (id, user_id, purpose, code_hash, expires_at)
     values ($1, $2, $3, $4, $5)`,
    [challengeId, user.id, purpose, codeHash, new Date(Date.now() + CODE_TTL_MS)],
  );

  try {
    if (contactType === "email") await sendEmailCode(contact, code);
    else await sendSmsCode(contact, code);
  } catch (error) {
    await db.query("delete from verification_challenges where id = $1", [challengeId]);
    throw error;
  }
}

async function resend(apiKey, path, init = {}) {
  return fetch(`https://api.resend.com${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...(init.headers || {}),
    },
  });
}

async function readProviderDetail(response) {
  try {
    const body = await response.json();
    const message = typeof body?.message === "string" ? body.message : "";
    const detail = message.replace(/\s+/g, " ").slice(0, 160);
    if (/re_[A-Za-z0-9]|sk_|bearer|api[_-]?key|token/i.test(detail)) return "";
    return detail;
  } catch {
    return "";
  }
}

function senderDomain(from) {
  return (from.match(/<([^>]+)>/)?.[1] || from).split("@")[1]?.toLowerCase() || "";
}

function domainCanSend(domain) {
  const status = String(domain?.status || "").toLowerCase();
  return status === "verified" || status === "partially_verified";
}

async function listSendingDomains(apiKey) {
  const listed = await resend(apiKey, "/domains");
  if (!listed.ok) return { ok: false, domains: [] };
  const body = await listed.json().catch(() => null);
  return { ok: true, domains: Array.isArray(body?.data) ? body.data : [] };
}

function alignFrom(from, domains) {
  const wanted = senderDomain(from);
  const match = domains.find((item) => String(item?.name || "").toLowerCase() === wanted);
  if (match && domainCanSend(match)) {
    return { from, status: String(match.status || "").toLowerCase() };
  }
  const usable = domains.find((item) => String(item?.name || "").toLowerCase() === "vekcompany.com" && domainCanSend(item))
    || domains.find((item) => domainCanSend(item));
  if (!usable?.name) return { from, status: String(match?.status || "").toLowerCase() };
  const local = (from.match(/<([^>]+)>/)?.[1] || from).split("@")[0];
  const safeLocal = /^[a-z0-9._+-]+$/i.test(local) ? local : "verify";
  return {
    from: `Vekai <${safeLocal}@${String(usable.name).toLowerCase()}>`,
    status: String(usable.status || "").toLowerCase(),
  };
}

async function askResendToVerify(apiKey, from) {
  const domain = senderDomain(from);
  if (!domain) return "";
  const listed = await listSendingDomains(apiKey);
  if (!listed.ok) return "";
  const match = listed.domains.find((item) => String(item?.name || "").toLowerCase() === domain);
  const status = String(match?.status || "").toLowerCase();
  if (!match?.id || !/^[\da-f-]{36}$/i.test(match.id) || domainCanSend(match)) return status;
  await resend(apiKey, `/domains/${encodeURIComponent(match.id)}/verify`, { method: "POST", body: "{}" });
  return status;
}

async function postVerificationEmail(apiKey, from, email, code) {
  return resend(apiKey, "/emails", {
    method: "POST",
    body: JSON.stringify({
      from,
      to: [email],
      subject: "Vekai 帳戶驗證碼",
      text: `Vekai 帳戶驗證碼：${code}。此驗證碼將於 10 分鐘後失效。`,
    }),
  });
}

async function sendEmailCode(email, code) {
  const apiKey = secret("RESEND_API_KEY");
  let from = mailFrom();
  if (!apiKey || !from) {
    throw httpError("電郵驗證尚未設定，請在部署環境設定 RESEND_API_KEY 及 EMAIL_FROM。", 503);
  }
  const listed = await listSendingDomains(apiKey);
  let status = "";
  if (listed.ok) {
    const aligned = alignFrom(from, listed.domains);
    from = aligned.from;
    status = aligned.status || "missing";
  }
  let response = await postVerificationEmail(apiKey, from, email, code);
  if (response.ok) return;
  let detail = await readProviderDetail(response);
  if (/not verified|verify your domain|domain mismatch|not authorized to send/i.test(detail)) {
    try {
      if (status !== "verified" && status !== "partially_verified") {
        const refreshed = await askResendToVerify(apiKey, from);
        if (refreshed) status = refreshed;
      }
      response = await postVerificationEmail(apiKey, from, email, code);
      if (response.ok) return;
      const retryDetail = await readProviderDetail(response);
      if (retryDetail) detail = retryDetail;
      if (status) detail = `${detail} Domain status: ${status}.`.replace(/\s+/g, " ").slice(0, 160);
    } catch {
      // Keep the provider detail from the first send.
    }
  }
  throw httpError(publicProviderMessage("無法發送驗證電郵。", detail), 502);
}

async function sendSmsCode(phone, code) {
  const accountSid = secret("TWILIO_ACCOUNT_SID");
  const authToken = secret("TWILIO_AUTH_TOKEN");
  const fromNumber = secret("TWILIO_FROM_NUMBER");
  if (!accountSid || !authToken || !fromNumber) {
    throw httpError("手機驗證尚未設定，請在部署環境設定 Twilio 憑證。", 503);
  }
  const body = new URLSearchParams({
    To: phone,
    From: fromNumber,
    Body: `Vekai 帳戶驗證碼：${code}。此驗證碼將於 10 分鐘後失效。`,
  });
  const auth = Buffer.from(`${accountSid}:${authToken}`).toString("base64");
  const response = await fetch(
    `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(accountSid)}/Messages.json`,
    { method: "POST", headers: { Authorization: `Basic ${auth}`, "Content-Type": "application/x-www-form-urlencoded" }, body },
  );
  if (!response.ok) await providerFailure(response, "無法發送手機驗證碼。");
}

export async function requireUser(request, _response, next) {
  try {
    const token = getCookie(request, SESSION_COOKIE);
    if (!token) throw httpError("請先登入以繼續。", 401);
    request.user = await sessionUser(token);
    next();
  } catch (error) {
    next(error);
  }
}

export async function optionalUser(request, _response, next) {
  try {
    const token = getCookie(request, SESSION_COOKIE);
    request.user = token ? await sessionUser(token) : null;
    next();
  } catch (error) {
    next(error);
  }
}

async function sessionUser(token) {
  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
  const result = await requireDatabase().query(
    `select u.* from sessions s join users u on u.id = s.user_id
     where s.token_hash = $1 and s.expires_at > now()`,
    [tokenHash],
  );
  if (!result.rows[0]) throw httpError("登入狀態已逾期，請重新登入。", 401);
  return safeUser(result.rows[0]);
}

export async function signup(request, response) {
  const db = requireDatabase();
  if (request.body?.consent !== "yes") {
    throw httpError("請確認同意 Vekai 保存帳戶資料、已付款的解讀結果及交易紀錄。", 400);
  }
  const identifier = normalizeIdentifier(request.body?.identifier);
  const displayName = String(request.body?.displayName ?? "").trim().slice(0, 80);
  const genderIdentity = request.body?.genderIdentity || null;
  if (genderIdentity && !GENDER_IDENTITIES.has(genderIdentity)) {
    throw httpError("請選擇有效的性別認同選項。", 400);
  }
  const passwordHash = await hashPassword(request.body?.password);
  const providersReady = identifier.type === "email"
    ? Boolean(secret("RESEND_API_KEY") && mailFrom())
    : Boolean(secret("TWILIO_ACCOUNT_SID") && secret("TWILIO_AUTH_TOKEN") && secret("TWILIO_FROM_NUMBER"));
  if (!providersReady) {
    throw httpError(
      identifier.type === "email"
        ? "電郵驗證尚未設定，請在部署環境設定 RESEND_API_KEY 及 EMAIL_FROM。"
        : "手機驗證尚未設定，請在部署環境設定 Twilio 憑證。",
      503,
    );
  }
  const id = crypto.randomUUID();
  try {
    await db.query(
      `insert into users (id, email, phone, password_hash, display_name, gender_identity, privacy_consented_at)
       values ($1, $2, $3, $4, $5, $6, now())`,
      [id, identifier.type === "email" ? identifier.value : null, identifier.type === "phone" ? identifier.value : null, passwordHash, displayName, genderIdentity],
    );
  } catch (error) {
    if (error.code === "23505") {
      await finishExistingSignup(request, response, identifier);
      return;
    }
    throw error;
  }
  const user = { id, email: identifier.type === "email" ? identifier.value : null, phone: identifier.type === "phone" ? identifier.value : null };
  try {
    await sendCode(user, "signup");
  } catch (error) {
    await db.query("delete from users where id = $1", [id]);
    throw error;
  }
  response.status(201).json({ verificationRequired: true, message: "驗證碼已發送至你的帳戶聯絡方式。" });
}

async function finishExistingSignup(request, response, identifier) {
  const db = requireDatabase();
  const column = identifier.type === "email" ? "email" : "phone";
  const lookup = identifier.type === "email" ? "lower(email) = $1" : `${column} = $1`;
  const existing = (await db.query(`select * from users where ${lookup}`, [identifier.value])).rows[0];
  const matches = await passwordMatches(String(request.body?.password ?? ""), existing?.password_hash);
  if (!existing || !matches) {
    response.status(201).json({ verificationRequired: true, message: "驗證碼已發送至你的帳戶聯絡方式。" });
    return;
  }
  const verified = identifier.type === "email" ? existing.email_verified : existing.phone_verified;
  if (verified) {
    await createSession(existing.id, response, request);
    response.status(201).json({ verificationRequired: false, user: safeUser(existing) });
    return;
  }
  await sendCode(existing, "signup");
  response.status(201).json({ verificationRequired: true, message: "驗證碼已發送至你的帳戶聯絡方式。" });
}

const RESEND_MESSAGE = "若帳戶存在且尚未驗證，驗證碼已發送。";

export async function resendVerification(request, response) {
  const db = requireDatabase();
  const identifier = normalizeIdentifier(request.body?.identifier);
  const allowed = await takeRateLimit({
    name: "resend-identifier",
    key: identifier.value,
    ...RESEND_RATE_LIMIT,
  });
  if (!allowed) {
    response.json({ message: RESEND_MESSAGE });
    return;
  }
  const column = identifier.type === "email" ? "email" : "phone";
  const userResult = await db.query(`select * from users where ${column} = $1`, [identifier.value]);
  const user = userResult.rows[0];
  const verified = user && (identifier.type === "email" ? user.email_verified : user.phone_verified);
  if (user && !verified) {
    try {
      await sendCode(user, "signup");
    } catch (error) {
      if (error.status !== 429) throw error;
    }
  }
  response.json({ message: RESEND_MESSAGE });
}

export async function verifyAccount(request, response) {
  const db = requireDatabase();
  const identifier = normalizeIdentifier(request.body?.identifier);
  const code = String(request.body?.code ?? "").trim();
  if (!/^\d{6}$/.test(code)) throw httpError("請輸入六位數驗證碼。", 400);
  const column = identifier.type === "email" ? "email" : "phone";
  const userResult = await db.query(`select * from users where ${column} = $1`, [identifier.value]);
  const user = userResult.rows[0];
  if (!user) throw httpError("驗證碼無效或已逾期。", 400);
  const challengeResult = await db.query(
    `select * from verification_challenges where user_id = $1 and purpose = 'signup'
     and expires_at > now() order by created_at desc limit 1`,
    [user.id],
  );
  const challenge = challengeResult.rows[0];
  if (!challenge || challenge.attempts >= 5) throw httpError("驗證碼無效或已逾期。", 400);
  const codeHash = crypto.createHash("sha256").update(`${challenge.id}:${code}`).digest("hex");
  if (!crypto.timingSafeEqual(Buffer.from(codeHash), Buffer.from(challenge.code_hash))) {
    await db.query("update verification_challenges set attempts = attempts + 1 where id = $1", [challenge.id]);
    throw httpError("驗證碼無效或已逾期。", 400);
  }
  await db.query(
    `update users set ${identifier.type === "email" ? "email_verified" : "phone_verified"} = true where id = $1`,
    [user.id],
  );
  await db.query("delete from verification_challenges where user_id = $1", [user.id]);
  await createSession(user.id, response, request);
  response.json({ user: safeUser({ ...user, [identifier.type === "email" ? "email_verified" : "phone_verified"]: true }) });
}

export async function login(request, response) {
  const db = requireDatabase();
  const identifier = normalizeIdentifier(request.body?.identifier);
  const column = identifier.type === "email" ? "email" : "phone";
  const lookup = identifier.type === "email" ? "lower(email) = $1" : `${column} = $1`;
  const result = await db.query(`select * from users where ${lookup}`, [identifier.value]);
  const user = result.rows[0];
  const matches = await passwordMatches(String(request.body?.password ?? ""), user?.password_hash);
  if (!user || !matches) {
    const detailed = process.env.NODE_ENV === "development";
    const message = !detailed
      ? "電子郵件、手機號碼或密碼不正確。"
      : !user
        ? (identifier.type === "email" ? "沒有使用這個電子郵件的帳戶。請先建立帳戶。" : "沒有使用這個手機號碼的帳戶。請先建立帳戶。")
        : "密碼不正確。";
    throw httpError(message, 401);
  }
  const verified = identifier.type === "email" ? user.email_verified : user.phone_verified;
  if (!verified) {
    await sendCode(user, "signup");
    return response.status(403).json({ verificationRequired: true, message: "請先完成帳戶驗證，再登入。" });
  }
  await createSession(user.id, response, request);
  response.json({ user: safeUser(user) });
}

export async function logout(request, response) {
  const token = getCookie(request, SESSION_COOKIE);
  if (token && pool) {
    const hash = crypto.createHash("sha256").update(token).digest("hex");
    await pool.query("delete from sessions where token_hash = $1", [hash]);
  }
  setSessionCookie(response, "", 0, request);
  response.status(204).end();
}

export async function updateProfile(request, response) {
  const displayName = String(request.body?.displayName ?? "").trim().slice(0, 80);
  const genderIdentity = request.body?.genderIdentity || null;
  if (genderIdentity && !GENDER_IDENTITIES.has(genderIdentity)) {
    throw httpError("請選擇有效的性別認同選項。", 400);
  }
  const result = await requireDatabase().query(
    "update users set display_name = $1, gender_identity = $2 where id = $3 returning *",
    [displayName, genderIdentity, request.user.id],
  );
  response.json({ user: safeUser(result.rows[0]) });
}

