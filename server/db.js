import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { safeJsonParse } from './util.js';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS documents (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS drips (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  text TEXT NOT NULL,
  prefix TEXT NOT NULL DEFAULT '',
  target_type TEXT NOT NULL,
  target_doc_id TEXT NOT NULL,
  target_url TEXT,
  doc_title TEXT NOT NULL,
  status TEXT NOT NULL,
  duration_ms INTEGER NOT NULL,
  active_ms INTEGER NOT NULL DEFAULT 0,
  last_tick_at INTEGER NOT NULL,
  started_at INTEGER NOT NULL,
  start_at INTEGER,
  ends_at INTEGER,
  paused_at INTEGER,
  total_paused_ms INTEGER NOT NULL DEFAULT 0,
  completed_at INTEGER,
  step_index INTEGER NOT NULL DEFAULT 0,
  step_count INTEGER NOT NULL DEFAULT 0,
  words_total INTEGER NOT NULL DEFAULT 0,
  words_done INTEGER NOT NULL DEFAULT 0,
  chars_total INTEGER NOT NULL DEFAULT 0,
  options TEXT NOT NULL,
  work_window TEXT,
  plan TEXT NOT NULL,
  region_start INTEGER NOT NULL DEFAULT 0,
  base_content TEXT NOT NULL DEFAULT '',
  error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_drips_status ON drips(status);
CREATE INDEX IF NOT EXISTS idx_drips_target ON drips(target_type, target_doc_id);

CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  drip_id TEXT NOT NULL REFERENCES drips(id) ON DELETE CASCADE,
  ts INTEGER NOT NULL,
  type TEXT NOT NULL,
  label TEXT NOT NULL,
  words INTEGER NOT NULL DEFAULT 0,
  chars INTEGER NOT NULL DEFAULT 0,
  op TEXT,
  step INTEGER
);
CREATE INDEX IF NOT EXISTS idx_events_drip ON events(drip_id, id);

CREATE TABLE IF NOT EXISTS google_account (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  email TEXT,
  refresh_token TEXT,
  access_token TEXT,
  access_expires_at INTEGER,
  scope TEXT,
  connected_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);
`;

const DRIP_COLUMNS = new Set([
  'title', 'text', 'prefix', 'target_type', 'target_doc_id', 'target_url', 'doc_title',
  'status', 'duration_ms', 'active_ms', 'last_tick_at', 'started_at', 'start_at', 'ends_at', 'paused_at',
  'total_paused_ms', 'completed_at', 'step_index', 'step_count', 'words_total', 'words_done',
  'chars_total', 'options', 'work_window', 'plan', 'region_start', 'base_content', 'error',
  'created_at', 'updated_at',
]);

function hydrateDrip(row) {
  if (!row) return null;
  return {
    ...row,
    options: safeJsonParse(row.options, {}),
    work_window: safeJsonParse(row.work_window, null),
    plan: safeJsonParse(row.plan, []),
  };
}

function hydrateEvent(row) {
  if (!row) return null;
  return { ...row, op: safeJsonParse(row.op, null) };
}

export class Store {
  constructor(dataDir) {
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    this.dataDir = dataDir;
    this.dbPath = path.join(dataDir, 'opendrip.db');
    this.db = new DatabaseSync(this.dbPath);
    try {
      this.db.exec('PRAGMA journal_mode = WAL;');
    } catch {
      /* WAL is best-effort (e.g. some network filesystems) */
    }
    this.db.exec('PRAGMA synchronous = NORMAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA busy_timeout = 4000;');
    this.db.exec(SCHEMA);
    // Lightweight migrations for databases created by earlier versions.
    const columns = new Set(this.db.prepare('PRAGMA table_info(drips)').all().map((c) => c.name));
    if (!columns.has('start_at')) this.db.exec('ALTER TABLE drips ADD COLUMN start_at INTEGER');
    try {
      fs.chmodSync(this.dbPath, 0o600);
    } catch {
      /* ignore */
    }
  }

  close() {
    try {
      this.db.close();
    } catch {
      /* ignore */
    }
  }

  /* ----------------------------- documents ----------------------------- */

  createDoc({ id, title, content = '', now }) {
    this.db
      .prepare('INSERT INTO documents (id, title, content, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, title, content, now, now);
    return this.getDoc(id);
  }

  getDoc(id) {
    return this.db.prepare('SELECT * FROM documents WHERE id = ?').get(id) ?? null;
  }

  listDocs() {
    return this.db.prepare('SELECT * FROM documents ORDER BY updated_at DESC').all();
  }

  updateDoc(id, patch) {
    const fields = [];
    const values = [];
    for (const key of ['title', 'content', 'updated_at']) {
      if (key in patch) {
        fields.push(`${key} = ?`);
        values.push(patch[key]);
      }
    }
    if (!fields.length) return;
    values.push(id);
    this.db.prepare(`UPDATE documents SET ${fields.join(', ')} WHERE id = ?`).run(...values);
  }

  deleteDoc(id) {
    const res = this.db.prepare('DELETE FROM documents WHERE id = ?').run(id);
    return res.changes > 0;
  }

  /* ------------------------------- drips ------------------------------- */

  createDrip(drip) {
    const cols = ['id', ...DRIP_COLUMNS];
    const values = cols.map((c) => {
      const v = drip[c];
      if (c === 'options' || c === 'work_window' || c === 'plan') return v == null ? null : JSON.stringify(v);
      return v ?? null;
    });
    const placeholders = cols.map(() => '?').join(', ');
    this.db.prepare(`INSERT INTO drips (${cols.join(', ')}) VALUES (${placeholders})`).run(...values);
    return this.getDrip(drip.id);
  }

  getDrip(id) {
    return hydrateDrip(this.db.prepare('SELECT * FROM drips WHERE id = ?').get(id));
  }

  listDrips() {
    return this.db.prepare('SELECT * FROM drips ORDER BY created_at DESC').all().map(hydrateDrip);
  }

  listDripsByStatus(status) {
    return this.db.prepare('SELECT * FROM drips WHERE status = ? ORDER BY created_at ASC').all(status).map(hydrateDrip);
  }

  listDripsByTarget(targetType, targetDocId) {
    return this.db
      .prepare('SELECT * FROM drips WHERE target_type = ? AND target_doc_id = ? ORDER BY created_at DESC')
      .all(targetType, targetDocId)
      .map(hydrateDrip);
  }

  updateDrip(id, patch) {
    const fields = [];
    const values = [];
    for (const [key, raw] of Object.entries(patch)) {
      if (!DRIP_COLUMNS.has(key)) throw new Error(`Unknown drip column: ${key}`);
      let v = raw;
      if (key === 'options' || key === 'work_window' || key === 'plan') {
        v = v == null ? null : JSON.stringify(v);
      }
      fields.push(`${key} = ?`);
      values.push(v ?? null);
    }
    if (!fields.length) return;
    values.push(id);
    this.db.prepare(`UPDATE drips SET ${fields.join(', ')} WHERE id = ?`).run(...values);
  }

  deleteDrip(id) {
    const res = this.db.prepare('DELETE FROM drips WHERE id = ?').run(id);
    return res.changes > 0;
  }

  /* ------------------------------- events ------------------------------ */

  addEvent(dripId, { ts, type, label, words = 0, chars = 0, op = null, step = null }) {
    const res = this.db
      .prepare('INSERT INTO events (drip_id, ts, type, label, words, chars, op, step) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(dripId, ts, type, label, words, chars, op == null ? null : JSON.stringify(op), step);
    return Number(res.lastInsertRowid);
  }

  listEvents(dripId, afterId = null) {
    let rows;
    if (afterId == null) {
      rows = this.db.prepare('SELECT * FROM events WHERE drip_id = ? ORDER BY id ASC').all(dripId);
    } else {
      rows = this.db.prepare('SELECT * FROM events WHERE drip_id = ? AND id > ? ORDER BY id ASC').all(dripId, afterId);
    }
    return rows.map(hydrateEvent);
  }

  countEvents(dripId) {
    const row = this.db.prepare('SELECT COUNT(*) AS n FROM events WHERE drip_id = ?').get(dripId);
    return Number(row.n);
  }

  /* --------------------------- google account -------------------------- */

  getGoogleAccount() {
    return this.db.prepare('SELECT * FROM google_account WHERE id = 1').get() ?? null;
  }

  setGoogleAccount({ email, refresh_token, access_token, access_expires_at, scope, connected_at }) {
    this.db
      .prepare(
        `INSERT INTO google_account (id, email, refresh_token, access_token, access_expires_at, scope, connected_at)
         VALUES (1, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           email = excluded.email,
           refresh_token = excluded.refresh_token,
           access_token = excluded.access_token,
           access_expires_at = excluded.access_expires_at,
           scope = excluded.scope,
           connected_at = excluded.connected_at`,
      )
      .run(email ?? null, refresh_token ?? null, access_token ?? null, access_expires_at ?? null, scope ?? null, connected_at);
  }

  updateGoogleTokens({ access_token, access_expires_at, refresh_token }) {
    if (refresh_token) {
      this.db
        .prepare('UPDATE google_account SET access_token = ?, access_expires_at = ?, refresh_token = ? WHERE id = 1')
        .run(access_token ?? null, access_expires_at ?? null, refresh_token);
    } else {
      this.db
        .prepare('UPDATE google_account SET access_token = ?, access_expires_at = ? WHERE id = 1')
        .run(access_token ?? null, access_expires_at ?? null);
    }
  }

  clearGoogleAccount() {
    this.db.prepare('DELETE FROM google_account WHERE id = 1').run();
  }

  /* ------------------------------ settings ----------------------------- */

  getSetting(key) {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
    return row ? row.value : null;
  }

  setSetting(key, value) {
    this.db
      .prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, value);
  }

  /* ------------------------------- stats ------------------------------- */

  stats() {
    const one = (sql, ...args) => {
      const row = this.db.prepare(sql).get(...args);
      return row ? Number(Object.values(row)[0] ?? 0) : 0;
    };
    return {
      dripsTotal: one('SELECT COUNT(*) FROM drips'),
      dripsActive: one("SELECT COUNT(*) FROM drips WHERE status IN ('running', 'paused', 'scheduled')"),
      dripsCompleted: one("SELECT COUNT(*) FROM drips WHERE status = 'completed'"),
      wordsDripped: one("SELECT COALESCE(SUM(words_total), 0) FROM drips WHERE status = 'completed'"),
      localDocs: one('SELECT COUNT(*) FROM documents'),
    };
  }
}
