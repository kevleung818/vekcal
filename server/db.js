import { mkdirSync } from "node:fs";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const { Pool } = pg;
const root = resolve(fileURLToPath(new URL("..", import.meta.url)));

function postgresPool() {
  if (!process.env.DATABASE_URL) return null;
  return new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.NODE_ENV === "production" ? { rejectUnauthorized: true } : undefined,
    max: 10,
  });
}

function adaptSqlite(sql, params = []) {
  const ordered = [];
  const text = sql
    .replace(/::(jsonb|int|bigint|text)/gi, "")
    .replace(/\s+for update\b/gi, "")
    .replace(/\$(\d+)/g, (_, index) => {
      ordered.push(params[Number(index) - 1]);
      return "?";
    })
    .replace(/\bnow\(\)/gi, `'${new Date().toISOString()}'`);
  const bound = ordered.map((value) => {
    if (value instanceof Date) return value.toISOString();
    if (typeof value === "boolean") return value ? 1 : 0;
    if (value && typeof value === "object" && !Buffer.isBuffer(value)) return JSON.stringify(value);
    return value ?? null;
  });
  return { text, bound };
}

function reviveRow(row) {
  if (!row || typeof row.result !== "string") return row;
  const trimmed = row.result.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return row;
  try {
    return { ...row, result: JSON.parse(row.result) };
  } catch {
    return row;
  }
}

function openLocalDatabase() {
  const { DatabaseSync } = requireLocalSqlite();
  const file = resolve(process.env.VEKAI_LOCAL_DB || resolve(root, "data/vekai.sqlite"));
  mkdirSync(dirname(file), { recursive: true });
  const database = new DatabaseSync(file);
  database.exec("pragma foreign_keys = on");
  const schema = readFileSync(new URL("../db/schema.sqlite.sql", import.meta.url), "utf8");
  database.exec(schema);
  const readingsSql = database.prepare("select sql from sqlite_master where type = 'table' and name = 'readings'").get()?.sql || "";
  if (!readingsSql.includes("'single'")) {
    database.exec("pragma foreign_keys = off");
    database.exec(`
      create table readings_next (
        id text primary key,
        user_id text not null references users(id) on delete cascade,
        service text not null check (service in ('numerology', 'iching', 'pentagon', 'sequence', 'single', 'bundle')),
        locale text not null,
        status text not null default 'pending' check (status in ('pending', 'paid', 'failed')),
        result text not null,
        created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      );
      insert into readings_next (id, user_id, service, locale, status, result, created_at)
        select id, user_id, service, locale, status, result, created_at from readings;
      drop table readings;
      alter table readings_next rename to readings;
      create index if not exists readings_user_created_idx on readings (user_id, created_at desc);
    `);
    database.exec("pragma foreign_keys = on");
  }

  async function query(sql, params = []) {
    const { text, bound } = adaptSqlite(sql, params);
    try {
      const statement = database.prepare(text);
      const isRead = /^\s*(select|with)\b/i.test(text) || /\breturning\b/i.test(text);
      const rows = isRead ? statement.all(...bound).map(reviveRow) : (statement.run(...bound), []);
      return { rows };
    } catch (error) {
      if (String(error.code || "").includes("SQLITE_CONSTRAINT") || /UNIQUE/i.test(error.message)) {
        error.code = "23505";
      }
      throw error;
    }
  }

  return {
    kind: "sqlite",
    async query(sql, params) {
      return query(sql, params);
    },
    async connect() {
      return {
        async query(sql, params) {
          return query(sql, params);
        },
        release() {},
      };
    },
    async end() {
      database.close();
    },
  };
}

function requireLocalSqlite() {
  let sqlite;
  try {
    sqlite = process.getBuiltinModule("node:sqlite");
  } catch (error) {
    error.status = 503;
    throw error;
  }
  if (!sqlite?.DatabaseSync) {
    const error = new Error(`Vekai needs Node.js 22 or newer. This terminal is running ${process.version}. Run: nvm use 22`);
    error.status = 503;
    throw error;
  }
  return sqlite;
}

const postgres = postgresPool();
export const pool = postgres || (process.env.NODE_ENV === "production" ? null : openLocalDatabase());

export function requireDatabase() {
  if (!pool) {
    const error = new Error("Account and record storage is not configured. Set DATABASE_URL.");
    error.status = 503;
    throw error;
  }
  return pool;
}

export async function initializeDatabase() {
  if (!pool) return;
  if (pool.kind === "sqlite") return;
  const schema = await readFile(new URL("../db/schema.sql", import.meta.url), "utf8");
  await pool.query(schema);
}
