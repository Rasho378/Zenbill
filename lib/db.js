const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  pass_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','cajero')),
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS charges (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token TEXT NOT NULL UNIQUE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  tipo TEXT NOT NULL CHECK (tipo IN ('qr','push')),
  amount_cents INTEGER NOT NULL,
  concept TEXT NOT NULL,
  phone_last4 TEXT,
  status TEXT NOT NULL,
  pey_id TEXT,
  pey_tx_id TEXT,
  qr_string TEXT,
  idem_key TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER,
  paid_at INTEGER,
  last_check_at INTEGER,
  tracking_key TEXT,
  error TEXT,
  needs_review INTEGER NOT NULL DEFAULT 0,
  review_note TEXT,
  UNIQUE (user_id, idem_key)
);
CREATE INDEX IF NOT EXISTS idx_charges_status ON charges(status);
CREATE INDEX IF NOT EXISTS idx_charges_pey_id ON charges(pey_id);
CREATE INDEX IF NOT EXISTS idx_charges_pey_tx ON charges(pey_tx_id);
CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tx_id TEXT NOT NULL UNIQUE,
  charge_id INTEGER NOT NULL REFERENCES charges(id),
  amount_cents INTEGER NOT NULL,
  paid_at INTEGER NOT NULL,
  source TEXT NOT NULL,
  flag TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS webhook_events (
  id TEXT PRIMARY KEY,
  type TEXT,
  received_at INTEGER NOT NULL,
  note TEXT
);
CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  user_id INTEGER,
  action TEXT NOT NULL,
  detail TEXT,
  ip TEXT
);
`;

function abrir(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
  db.exec(SCHEMA);
  return db;
}

function crearAuditoria(db) {
  const ins = db.prepare('INSERT INTO audit (ts, user_id, action, detail, ip) VALUES (?,?,?,?,?)');
  return (userId, action, detail = null, ip = null) =>
    ins.run(Date.now(), userId ?? null, action, detail && String(detail).slice(0, 500), ip);
}

module.exports = { abrir, crearAuditoria };
