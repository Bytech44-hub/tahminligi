import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cloudEnabled, restore } from './cloud.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.join(ROOT, 'data');
fs.mkdirSync(dataDir, { recursive: true });

export const db = new DatabaseSync(cloudEnabled ? ':memory:' : process.env.DB_PATH || path.join(dataDir, 'tahminligi.db'));

db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY,
  username TEXT UNIQUE NOT NULL COLLATE NOCASE,
  display_name TEXT NOT NULL,
  pass_hash TEXT NOT NULL,
  salt TEXT NOT NULL,
  is_admin INTEGER NOT NULL DEFAULT 0,
  color TEXT NOT NULL DEFAULT '#22c55e',
  fav_team_id INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS sessions(
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS teams(
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  short TEXT NOT NULL,
  color TEXT NOT NULL,
  color2 TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS matches(
  id INTEGER PRIMARY KEY,
  week INTEGER NOT NULL,
  home_id INTEGER NOT NULL REFERENCES teams(id),
  away_id INTEGER NOT NULL REFERENCES teams(id),
  kickoff TEXT NOT NULL,
  home_score INTEGER,
  away_score INTEGER
);
CREATE INDEX IF NOT EXISTS ix_matches_week ON matches(week);
CREATE INDEX IF NOT EXISTS ix_matches_kickoff ON matches(kickoff);
CREATE TABLE IF NOT EXISTS predictions(
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  match_id INTEGER NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  home INTEGER NOT NULL,
  away INTEGER NOT NULL,
  joker INTEGER NOT NULL DEFAULT 0,
  points INTEGER,
  kind TEXT,
  surprise INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(user_id, match_id)
);
CREATE INDEX IF NOT EXISTS ix_pred_match ON predictions(match_id);
CREATE TABLE IF NOT EXISTS leagues(
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  code TEXT UNIQUE NOT NULL,
  owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS league_members(
  league_id INTEGER NOT NULL REFERENCES leagues(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  joined_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY(league_id, user_id)
);
CREATE TABLE IF NOT EXISTS season_bets(
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  champion_id INTEGER REFERENCES teams(id),
  top_scorer TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS comments(
  id INTEGER PRIMARY KEY,
  match_id INTEGER NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
`);

// Şema güncellemeleri (dış kaynak eşitlemesi için)
const cols = t => new Set(db.prepare(`PRAGMA table_info(${t})`).all().map(c => c.name));
const addCol = (t, c, def) => { if (!cols(t).has(c)) db.exec(`ALTER TABLE ${t} ADD COLUMN ${c} ${def}`); };
addCol('teams', 'ext_id', 'TEXT');
addCol('teams', 'badge', 'TEXT');
addCol('matches', 'ext_id', 'TEXT');
addCol('matches', 'status', "TEXT NOT NULL DEFAULT 'NS'");
addCol('matches', 'venue', 'TEXT');
db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS ux_teams_ext ON teams(ext_id);
CREATE UNIQUE INDEX IF NOT EXISTS ux_matches_ext ON matches(ext_id);`);

if (cloudEnabled) await restore(db);

let depth = 0;
export function tx(fn) {
  if (depth > 0) return fn();
  depth++;
  db.exec('BEGIN');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  } finally {
    depth--;
  }
}

export const NUMERIC_SETTINGS = ['exact', 'diff', 'result', 'surprise', 'surprise_pct', 'season_champion', 'season_topscorer'];
export const TEXT_SETTINGS = ['season_name', 'season_lock', 'result_champion', 'result_topscorer'];

const DEFAULTS = {
  exact: '5', diff: '3', result: '2', surprise: '1', surprise_pct: '20',
  season_champion: '15', season_topscorer: '10',
  season_name: '2026-27', season_lock: '', result_champion: '', result_topscorer: ''
};

export function getSettings() {
  const s = { ...DEFAULTS };
  for (const r of db.prepare('SELECT key, value FROM settings').all()) s[r.key] = r.value;
  for (const k of NUMERIC_SETTINGS) s[k] = Number(s[k]);
  return s;
}

export function setSetting(key, value) {
  db.prepare('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, String(value));
}

// ---- İlk kurulum: takımlar + fikstür ----
const TEAMS = [
  ['Galatasaray', 'GS', '#a90432', '#fdb912'],
  ['Fenerbahçe', 'FB', '#163962', '#ffed00'],
  ['Beşiktaş', 'BJK', '#111111', '#ffffff'],
  ['Trabzonspor', 'TS', '#6d1a2f', '#43a1d5'],
  ['Başakşehir', 'İBFK', '#f26522', '#1a2d5a'],
  ['Samsunspor', 'SAM', '#e30613', '#ffffff'],
  ['Göztepe', 'GÖZ', '#f6c100', '#d50000'],
  ['Eyüpspor', 'EYP', '#6a1b9a', '#fdd835'],
  ['Kasımpaşa', 'KSP', '#1d3c87', '#ffffff'],
  ['Kocaelispor', 'KOC', '#00843d', '#111111'],
  ['Konyaspor', 'KON', '#00843d', '#ffffff'],
  ['Alanyaspor', 'ALN', '#f37021', '#00843d'],
  ['Antalyaspor', 'ANT', '#e30613', '#ffffff'],
  ['Gaziantep FK', 'GFK', '#d71920', '#111111'],
  ['Kayserispor', 'KAY', '#fdd100', '#e30613'],
  ['Rizespor', 'RİZ', '#00843d', '#1d4ea0'],
  ['Gençlerbirliği', 'GB', '#e30613', '#111111'],
  ['Fatih Karagümrük', 'FKG', '#b71c1c', '#111111']
];

// Maç saatleri (TSİ): [gün farkı (Cuma=0), saat, dakika]
const SLOTS = [[0, 20, 0], [1, 14, 30], [1, 17, 0], [1, 20, 0], [2, 14, 30], [2, 17, 0], [2, 20, 0], [3, 19, 0], [3, 20, 0]];

function roundRobin(ids) {
  const n = ids.length, arr = [...ids], rounds = [];
  for (let r = 0; r < n - 1; r++) {
    const pairs = [];
    for (let i = 0; i < n / 2; i++) {
      let h = arr[i], a = arr[n - 1 - i];
      if ((r + i) % 2 === 1) [h, a] = [a, h];
      pairs.push([h, a]);
    }
    rounds.push(pairs);
    arr.splice(1, 0, arr.pop());
  }
  return rounds;
}

// Çevrimdışı mod (SYNC=0): örnek fikstür üretir. Normalde fikstür sync.js ile gerçek kaynaktan gelir.
function seedBase() {
  if (process.env.SYNC !== '0') return;
  if (db.prepare('SELECT COUNT(*) c FROM teams').get().c > 0) return;
  tx(() => {
    const ins = db.prepare('INSERT INTO teams(name, short, color, color2) VALUES(?,?,?,?)');
    const ids = TEAMS.map(t => Number(ins.run(...t).lastInsertRowid));
    const first = roundRobin(ids);
    const all = [...first, ...first.map(r => r.map(([h, a]) => [a, h]))];
    const insM = db.prepare('INSERT INTO matches(week, home_id, away_id, kickoff) VALUES(?,?,?,?)');
    const start = Date.UTC(2026, 7, 7); // 7 Ağustos 2026 Cuma
    all.forEach((pairs, w) => {
      pairs.forEach(([h, a], i) => {
        const [d, hh, mm] = SLOTS[i % SLOTS.length];
        const t = start + (w * 7 + d) * 864e5 + ((hh - 3) * 60 + mm) * 6e4; // TSİ = UTC+3
        insM.run(w + 1, h, a, new Date(t).toISOString());
      });
    });
    const lock = db.prepare('SELECT MIN(kickoff) k FROM matches WHERE week = 22').get();
    if (lock?.k) setSetting('season_lock', lock.k);
  });
}
seedBase();
