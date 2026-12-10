import crypto from "node:crypto";
import { promisify } from "node:util";
import { DatabaseSync } from "node:sqlite";

const scrypt = promisify(crypto.scrypt);

export async function seedSession(dbFile, { email, phone }) {
  const database = new DatabaseSync(dbFile);
  const id = crypto.randomUUID();
  const salt = crypto.randomBytes(16);
  const derived = await scrypt("correct-horse-battery", salt, 64, { N: 16384, r: 8, p: 1 });
  const passwordHash = `${salt.toString("hex")}:${derived.toString("hex")}`;
  database.prepare(
    `insert into users (
      id, email, phone, password_hash, display_name, email_verified, phone_verified, privacy_consented_at
    ) values (?, ?, ?, ?, 'Test', ?, ?, ?)`,
  ).run(id, email ?? null, phone ?? null, passwordHash, email ? 1 : 0, phone ? 1 : 0, new Date().toISOString());
  const token = crypto.randomBytes(32).toString("base64url");
  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
  database.prepare("insert into sessions (token_hash, user_id, expires_at) values (?, ?, ?)").run(
    tokenHash,
    id,
    new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
  );
  database.close();
  return `vekai_session=${encodeURIComponent(token)}`;
}
