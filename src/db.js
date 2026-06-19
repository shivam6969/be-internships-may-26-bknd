import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';

const dbPath = process.env.DATABASE_URL || './data/signals.db';
fs.mkdirSync(path.dirname(dbPath), { recursive: true });
const db = new Database(dbPath);


//wal mode readers don't block writers, and writes from multiple processes are serialized by the database engine, so this is safe for our use case where we have multiple server instances writing to the same db file on a shared volume. busy_timeout helps with transient lock contention.
db.pragma('journal_mode = WAL');
db.pragma('busy_timeout = 5000');

// schema
db.exec(`
CREATE TABLE IF NOT EXISTS signals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  type TEXT NOT NULL,
  payload TEXT NOT NULL,
  idempotency_key TEXT UNIQUE,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_user_created ON signals(user_id, created_at);

CREATE TABLE IF NOT EXISTS rate_limits (
  user_id TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, window_start)
);
`);

// failure simulation
function maybeFail() {
  const rate = Number(process.env.DB_FAIL_RATE || 0);
  if (rate > 0 && Math.random() < rate) {
    const err = new Error('simulated_db_failure');
    err.code = 'SQLITE_BUSY';
    throw err;
  }
}

function isUniqueViolation(e) {
  return (
    e &&
    (e.code === 'SQLITE_CONSTRAINT_UNIQUE' ||
      e.code === 'SQLITE_CONSTRAINT' ||
      /UNIQUE constraint failed/i.test(e.message || ''))
  );
}
const insertStmt = db.prepare(
  'INSERT INTO signals (user_id, type, payload, idempotency_key, created_at) VALUES (?,?,?,?,?)'
);

const getByIdemStmt = db.prepare(
  'SELECT id, user_id as userId, type, payload, idempotency_key as idempotencyKey, created_at as createdAt FROM signals WHERE idempotency_key = ?'
);

const listStmt = db.prepare(
  'SELECT id, user_id as userId, type, payload, idempotency_key as idempotencyKey, created_at as createdAt FROM signals WHERE user_id = ? ORDER BY created_at DESC LIMIT ?'
);

const upsertRateLimitStmt = db.prepare(`
  INSERT INTO rate_limits (user_id, window_start, count)
  VALUES (?, ?, 1)
  ON CONFLICT(user_id, window_start) DO UPDATE SET count = count + 1
  RETURNING count
`);

const cleanupRateLimitStmt = db.prepare(
  'DELETE FROM rate_limits WHERE window_start < ?'
);

export function insertSignalAtomic(userId, type, payload, idemKey, nowMs) {
  maybeFail();
  try {
    const info = insertStmt.run(userId, type, String(payload), idemKey || null, nowMs);
    return {
      created: true,
      row: {
        id: info.lastInsertRowid,
        userId,
        type,
        payload: String(payload),
        idempotencyKey: idemKey || null,
        createdAt: nowMs,
      },
    };
  } catch (e) {
    if (idemKey && isUniqueViolation(e)) {
      // Someone else (this instance or another) already inserted this key.
      // Fetch and return that row instead of erroring out.
      const existing = getByIdemStmt.get(idemKey);
      if (existing) return { created: false, row: existing };
    }
    throw e;
  }
}

export function getByIdemKey(idemKey) {
  maybeFail();
  return getByIdemStmt.get(idemKey);
}

export function listSignals(userId, limit) {
  maybeFail();
  return listStmt.all(userId, limit);
}


export function incrementRateLimit(userId, windowStart) {
  maybeFail();
  // so the table doesn't grow unbounded.
  if (Math.random() < 0.01) {
    cleanupRateLimitStmt.run(windowStart - 5 * 60_000);
  }
  const row = upsertRateLimitStmt.get(userId, windowStart);
  return row.count;
}