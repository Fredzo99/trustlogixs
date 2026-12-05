import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { config } from './config.js';
import { migrate } from './migrate.js';

export const db = new DatabaseSync(join(config.dataDir, 'trustlogix.db'));

db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 4000;

CREATE TABLE IF NOT EXISTS admins (
  id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY, admin_id INTEGER NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS locations (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL, address TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '', country TEXT NOT NULL DEFAULT '',
  lat REAL NOT NULL, lng REAL NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS contacts (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '', city TEXT NOT NULL DEFAULT '', country TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS packages (
  id INTEGER PRIMARY KEY, tracking_number TEXT NOT NULL UNIQUE,
  sender_id INTEGER NOT NULL REFERENCES contacts(id),
  receiver_id INTEGER NOT NULL REFERENCES contacts(id),
  origin_id INTEGER NOT NULL REFERENCES locations(id),
  destination_id INTEGER NOT NULL REFERENCES locations(id),
  service TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
  weight_kg REAL, pieces INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL, eta TEXT NOT NULL DEFAULT '',
  current_lat REAL, current_lng REAL, current_label TEXT NOT NULL DEFAULT '', current_at TEXT,
  gps_at TEXT, driver_token TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY, package_id INTEGER NOT NULL REFERENCES packages(id) ON DELETE CASCADE,
  status TEXT NOT NULL, place TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '',
  lat REAL, lng REAL, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS events_pkg ON events(package_id, id);
CREATE TABLE IF NOT EXISTS positions (
  id INTEGER PRIMARY KEY, package_id INTEGER NOT NULL REFERENCES packages(id) ON DELETE CASCADE,
  lat REAL NOT NULL, lng REAL NOT NULL, accuracy REAL, recorded_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS positions_pkg ON positions(package_id, id);
CREATE TABLE IF NOT EXISTS emails (
  id INTEGER PRIMARY KEY, package_id INTEGER REFERENCES packages(id) ON DELETE SET NULL,
  recipient TEXT NOT NULL, subject TEXT NOT NULL, html TEXT NOT NULL, text TEXT NOT NULL,
  status TEXT NOT NULL, error TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
);
`);

migrate(db, config.dataDir);

export const now = () => new Date().toISOString();
export const all = (sql, ...p) => db.prepare(sql).all(...p);
export const get = (sql, ...p) => db.prepare(sql).get(...p);
export const run = (sql, ...p) => db.prepare(sql).run(...p);

export function insert(table, row) {
  const keys = Object.keys(row);
  const r = run(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`, ...keys.map((k) => row[k]));
  return Number(r.lastInsertRowid);
}

export function update(table, id, row) {
  const keys = Object.keys(row);
  return run(`UPDATE ${table} SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...keys.map((k) => row[k]), id).changes;
}

export function transaction(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
