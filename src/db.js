'use strict';
// Camada de banco com duas implementações e a mesma interface assíncrona:
// - DATABASE_URL definida  -> Postgres externo (ex.: Neon free). É o modo
//   de produção: os dados ficam fora do servidor web, então deploy/reinício
//   no Render grátis NÃO apaga contas nem livros.
// - Sem DATABASE_URL       -> SQLite local (node:sqlite), para dev/testes.
//
// Interface: db.all(sql, params), db.get(sql, params),
// db.run(sql, params) -> { lastInsertRowid, changes },
// db.transaction(async (tx) => { ... }) com tx.all/get/run.
// O SQL é escrito com placeholders "?" (estilo SQLite); no Postgres eles
// são convertidos para $1, $2, ... automaticamente.
const path = require('path');
const fs = require('fs');

const TABLES_WITH_ID = /^\s*insert\s+into\s+(users|books|recommendations)\b/i;

function toPgPlaceholders(sql) {
  let i = 0;
  return sql.replace(/\?/g, () => `$${++i}`);
}

const SCHEMA_SQLITE = `
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL DEFAULT '',
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS books (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    authors TEXT NOT NULL DEFAULT '',
    price_cents INTEGER,
    cover_url TEXT,
    description TEXT NOT NULL DEFAULT '',
    possession TEXT NOT NULL DEFAULT 'want' CHECK (possession IN ('want','owned','none')),
    reading TEXT NOT NULL DEFAULT 'unread' CHECK (reading IN ('unread','reading','read')),
    rating INTEGER CHECK (rating BETWEEN 1 AND 5),
    review TEXT NOT NULL DEFAULT '',
    store_url TEXT,
    subjects TEXT NOT NULL DEFAULT '[]',
    pages INTEGER,
    year INTEGER,
    priority TEXT CHECK (priority IN ('high','medium','low')),
    current_page INTEGER,
    store_name TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_books_user ON books(user_id);
  CREATE TABLE IF NOT EXISTS recommendations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    authors TEXT NOT NULL DEFAULT '',
    reason TEXT NOT NULL DEFAULT '',
    cover_url TEXT,
    description TEXT NOT NULL DEFAULT '',
    dismissed INTEGER NOT NULL DEFAULT 0,
    br_checked INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`;

// Colunas adicionadas depois da primeira versão (bancos antigos).
const ADDED_COLUMNS = {
  books: [
    ['pages', 'INTEGER'],
    ['year', 'INTEGER'],
    ['priority', "TEXT CHECK (priority IN ('high','medium','low'))"],
    ['current_page', 'INTEGER'],
    ['store_name', 'TEXT'],
  ],
  recommendations: [
    ['description', "TEXT NOT NULL DEFAULT ''"],
    ['br_checked', 'INTEGER NOT NULL DEFAULT 0'],
  ],
};

const NOW_TEXT_PG = "to_char(now() at time zone 'utc', 'YYYY-MM-DD HH24:MI:SS')";
const SCHEMA_PG = `
  CREATE TABLE IF NOT EXISTS users (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL DEFAULT '',
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (${NOW_TEXT_PG})
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS books (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    authors TEXT NOT NULL DEFAULT '',
    price_cents INTEGER,
    cover_url TEXT,
    description TEXT NOT NULL DEFAULT '',
    possession TEXT NOT NULL DEFAULT 'want' CHECK (possession IN ('want','owned','none')),
    reading TEXT NOT NULL DEFAULT 'unread' CHECK (reading IN ('unread','reading','read')),
    rating INTEGER CHECK (rating BETWEEN 1 AND 5),
    review TEXT NOT NULL DEFAULT '',
    store_url TEXT,
    subjects TEXT NOT NULL DEFAULT '[]',
    pages INTEGER,
    year INTEGER,
    priority TEXT CHECK (priority IN ('high','medium','low')),
    current_page INTEGER,
    store_name TEXT,
    created_at TEXT NOT NULL DEFAULT (${NOW_TEXT_PG})
  );
  CREATE INDEX IF NOT EXISTS idx_books_user ON books(user_id);
  CREATE TABLE IF NOT EXISTS recommendations (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    authors TEXT NOT NULL DEFAULT '',
    reason TEXT NOT NULL DEFAULT '',
    cover_url TEXT,
    description TEXT NOT NULL DEFAULT '',
    dismissed INTEGER NOT NULL DEFAULT 0,
    br_checked INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (${NOW_TEXT_PG})
  );
`;

function createSqliteDb(dbPath) {
  const { DatabaseSync } = require('node:sqlite');
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const raw = new DatabaseSync(dbPath);
  const wrap = (conn) => ({
    async all(sql, params = []) { return conn.prepare(sql).all(...params); },
    async get(sql, params = []) { return conn.prepare(sql).get(...params); },
    async run(sql, params = []) {
      const info = conn.prepare(sql).run(...params);
      return { lastInsertRowid: Number(info.lastInsertRowid), changes: Number(info.changes) };
    },
  });
  const api = wrap(raw);
  api.kind = 'sqlite';
  api.init = async () => {
    raw.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    raw.exec(SCHEMA_SQLITE);
    for (const [table, cols] of Object.entries(ADDED_COLUMNS)) {
      const existing = raw.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
      for (const [name, type] of cols) {
        if (!existing.includes(name)) raw.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
      }
    }
  };
  api.transaction = async (fn) => {
    raw.exec('BEGIN');
    try {
      const out = await fn(api);
      raw.exec('COMMIT');
      return out;
    } catch (e) {
      raw.exec('ROLLBACK');
      throw e;
    }
  };
  return api;
}

function createPgDb(connectionString) {
  const { Pool } = require('pg');
  // Neon e outros Postgres hospedados exigem SSL; banco local, não.
  const isLocal = /@(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(connectionString);
  const pool = new Pool({
    connectionString,
    ssl: isLocal ? false : { rejectUnauthorized: false },
    max: 5,
  });
  const wrap = (client) => ({
    async all(sql, params = []) {
      const r = await client.query(toPgPlaceholders(sql), params);
      return r.rows;
    },
    async get(sql, params = []) {
      const r = await client.query(toPgPlaceholders(sql), params);
      return r.rows[0];
    },
    async run(sql, params = []) {
      let text = toPgPlaceholders(sql);
      if (TABLES_WITH_ID.test(sql) && !/returning/i.test(sql)) text += ' RETURNING id';
      const r = await client.query(text, params);
      return { lastInsertRowid: r.rows[0]?.id ?? null, changes: r.rowCount };
    },
  });
  const api = wrap(pool);
  api.kind = 'postgres';
  api.init = async () => {
    await pool.query(SCHEMA_PG);
    for (const [table, cols] of Object.entries(ADDED_COLUMNS)) {
      for (const [name, type] of cols) {
        await pool.query(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS ${name} ${type}`);
      }
    }
  };
  api.transaction = async (fn) => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const out = await fn(wrap(client));
      await client.query('COMMIT');
      return out;
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  };
  return api;
}

function createDb() {
  const url = process.env.DATABASE_URL;
  if (url) return createPgDb(url);
  const dbPath = path.resolve(__dirname, '..', process.env.DATABASE_PATH || './data/livros.db');
  return createSqliteDb(dbPath);
}

module.exports = { createDb };
