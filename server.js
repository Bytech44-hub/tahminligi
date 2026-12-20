import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { db, tx, getSettings, setSetting, NUMERIC_SETTINGS, TEXT_SETTINGS } from './db.js';
import { recalcMatch, recalcAll, seasonPoints, basePoints } from './scoring.js';
import { startLive, liveScores, liveState } from './live.js';
import { teamTable, sortedTable, suggestScore } from './stats.js';
import { hashPw, checkPw, randomColor } from './auth.js';
import { cloudEnabled, flush } from './cloud.js';
import { startSync, fullSync, quickSync, syncState, seasonName } from './sync.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUB = path.join(ROOT, 'public');
const PORT = Number(process.env.PORT) || 3000;
const PROXY = !!process.env.RENDER || process.env.TRUST_PROXY === '1'; // HTTPS vekili arkasında mıyız
const SECURE = PROXY ? '; Secure' : '';
const SESSION_DAYS = 30;
const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png', '.webmanifest': 'application/manifest+json'
};

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const fail = (msg, status = 400) => { throw new HttpError(status, msg); };
const HEX = /^#[0-9a-f]{6}$/i;

// ---------- yardımcılar ----------
const parseCookies = (h = '') => Object.fromEntries(h.split(';').map(s => s.trim()).filter(Boolean)
  .map(s => { const i = s.indexOf('='); return [s.slice(0, i), decodeURIComponent(s.slice(i + 1))]; }));

function currentUser(req) {
  const sid = parseCookies(req.headers.cookie).sid;
  if (!sid) return null;
  return db.prepare(`SELECT u.id, u.username, u.display_name, u.is_admin, u.color, u.fav_team_id
    FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ? AND s.expires > ?`).get(sid, Date.now()) || null;
}

function createSession(res, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  db.prepare('INSERT INTO sessions(token, user_id, expires) VALUES(?,?,?)').run(token, userId, Date.now() + SESSION_DAYS * 864e5);
  res.setHeader('Set-Cookie', `sid=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_DAYS * 86400}${SECURE}`);
}

// Vekil arkasında tüm istekler aynı adresten gelir; gerçek adresi Cloudflare/Render başlığından al
const clientIp = req => (PROXY && (req.headers['cf-connecting-ip'] || String(req.headers['x-forwarded-for'] || '').split(',').pop().trim())) || req.socket.remoteAddress;

const limits = new Map();
setInterval(() => { const now = Date.now(); for (const [k, e] of limits) if (e.reset < now) limits.delete(k); }, 6e5).unref();
function rateLimit(key, max, windowMs) {
  const now = Date.now();
  const e = limits.get(key);
  if (!e || e.reset < now) { limits.set(key, { n: 1, reset: now + windowMs }); return; }
  if (++e.n > max) fail('Çok fazla deneme. Biraz sonra tekrar deneyin.', 429);
}

const nowIso = () => new Date().toISOString();
const isLocked = m => Date.now() >= Date.parse(m.kickoff);
const isFinished = m => m.home_score !== null && m.home_score !== undefined;
const intIn = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
const publicUser = u => u && ({ id: u.id, username: u.username, display_name: u.display_name, color: u.color, is_admin: !!u.is_admin, fav_team_id: u.fav_team_id });

const MATCH_SQL = `SELECT m.id, m.week, m.kickoff, m.home_score, m.away_score, m.home_id, m.away_id, m.status, m.venue,
  h.name home_name, h.short home_short, h.color home_c1, h.color2 home_c2, h.badge home_badge,
  a.name away_name, a.short away_short, a.color away_c1, a.color2 away_c2, a.badge away_badge
  FROM matches m JOIN teams h ON h.id = m.home_id JOIN teams a ON a.id = m.away_id`;

const maxWeek = () => db.prepare('SELECT MAX(week) w FROM matches').get().w || 1;
const lastFinishedWeek = () => db.prepare('SELECT MAX(week) w FROM matches WHERE home_score IS NOT NULL').get().w || 0;

// Güncel hafta: son maçı bitene kadar aynı haftada kalır, sonra sıradakine geçer.
// Haftanın ortanca tarihinden 4 günden fazla sapan (ertelenmiş/öne alınmış) maçlar haftayı tutmaz;
// sonucu gelmeyen maç da başlangıcından 4 saat sonra bitmiş sayılır.
function currentWeek(now = Date.now()) {
  const rows = db.prepare("SELECT week, kickoff, home_score FROM matches WHERE status <> 'PST' ORDER BY kickoff").all();
  const weeks = new Map();
  for (const r of rows) {
    if (!weeks.has(r.week)) weeks.set(r.week, []);
    weeks.get(r.week).push({ t: Date.parse(r.kickoff), done: isFinished(r) });
  }
  let best = null;
  for (const [week, ms] of weeks) {
    const mid = ms[ms.length >> 1].t;
    const pending = ms.some(m => !m.done && m.t > now - 4 * 36e5 && Math.abs(m.t - mid) <= 4 * 864e5);
    if (pending && (!best || mid < best.mid || (mid === best.mid && week < best.week))) best = { week, mid };
  }
  return best ? best.week : maxWeek();
}

function distribution(matchId) {
  const rows = db.prepare('SELECT home, away FROM predictions WHERE match_id = ?').all(matchId);
  const d = { total: rows.length, home: 0, draw: 0, away: 0, avgHome: 0, avgAway: 0, top: [] };
  const scores = {};
  for (const r of rows) {
    if (r.home > r.away) d.home++; else if (r.home < r.away) d.away++; else d.draw++;
    d.avgHome += r.home; d.avgAway += r.away;
    const k = `${r.home}-${r.away}`; scores[k] = (scores[k] || 0) + 1;
  }
  if (rows.length) { d.avgHome = +(d.avgHome / rows.length).toFixed(1); d.avgAway = +(d.avgAway / rows.length).toFixed(1); }
  d.top = Object.entries(scores).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([score, n]) => ({ score, n }));
  return d;
}

const rankRows = rows => {
  rows.sort((a, b) => b.pts - a.pts || b.exact - a.exact || b.diff - a.diff || a.display_name.localeCompare(b.display_name, 'tr'));
  let rank = 0, prev = null;
  rows.forEach((r, i) => {
    if (!prev || r.pts !== prev.pts || r.exact !== prev.exact) rank = i + 1;
    r.rank = rank; prev = r;
  });
};

/** Oynanan maçlar varsa geçici puanları sıralamaya ekler (r.live), sırayı yeniden hesaplar (r.liveMove). */
function applyLive(rows, { scope, week, month, league }) {
  if (!liveScores.size) return false;
  const ids = [...liveScores.keys()];
  const ms = db.prepare(`SELECT id, week, strftime('%Y-%m', kickoff, '+3 hours') ym FROM matches
    WHERE home_score IS NULL AND id IN (${ids.map(() => '?').join(',')})`).all(...ids)
    .filter(m => scope === 'overall' || (scope === 'week' && m.week === Number(week)) || (scope === 'month' && m.ym === String(month)));
  if (!ms.length) return false;
  const s = getSettings();
  const preds = db.prepare(`SELECT p.user_id, p.match_id, p.home, p.away, p.joker FROM predictions p
    ${league ? 'JOIN league_members lm ON lm.user_id = p.user_id AND lm.league_id = ?' : ''}
    WHERE p.points IS NULL AND p.match_id IN (${ms.map(() => '?').join(',')})`).all(...(league ? [league] : []), ...ms.map(m => m.id));
  const byUser = new Map();
  for (const p of preds) byUser.set(p.user_id, (byUser.get(p.user_id) || 0) + livePoints(p, liveScores.get(p.match_id), s).points);
  const have = new Set(rows.map(r => r.id));
  for (const id of byUser.keys()) {
    if (have.has(id)) continue;
    const u = db.prepare('SELECT id, username, display_name, color FROM users WHERE id = ?').get(id);
    if (u) rows.push({ ...u, pts: 0, exact: 0, diff: 0, res: 0, played: 0, sur: 0, season: 0, rank: null });
  }
  for (const r of rows) { r.baseRank = r.rank; r.live = byUser.get(r.id) || 0; r.pts += r.live; }
  rankRows(rows);
  for (const r of rows) r.liveMove = r.baseRank ? r.baseRank - r.rank : null;
  rows.live = true;
  return true;
}

/** Şu an oynanan maçların haftası (yoksa null) */
const liveWeek = () => {
  const ids = [...liveScores.keys()];
  return ids.length ? db.prepare(`SELECT MAX(week) w FROM matches WHERE id IN (${ids.map(() => '?').join(',')})`).get(...ids).w : null;
};

function leaderboard({ scope = 'overall', week, month, league, excludeWeek, withMove = true, live = false } = {}) {
  const s = getSettings();
  const cond = ['p.points IS NOT NULL'], params = [];
  if (scope === 'week') { cond.push('m.week = ?'); params.push(Number(week)); }
  if (scope === 'month') { cond.push("strftime('%Y-%m', m.kickoff, '+3 hours') = ?"); params.push(String(month)); }
  if (excludeWeek) { cond.push('m.week <> ?'); params.push(excludeWeek); }
  const sql = `SELECT u.id, u.username, u.display_name, u.color,
      COALESCE(x.pts,0) pts, COALESCE(x.exact,0) exact, COALESCE(x.diff,0) diff, COALESCE(x.res,0) res,
      COALESCE(x.played,0) played, COALESCE(x.sur,0) sur
    FROM users u ${league ? 'JOIN league_members lm ON lm.user_id = u.id AND lm.league_id = ?' : ''}
    LEFT JOIN (SELECT p.user_id, SUM(p.points) pts, SUM(p.kind='exact') exact, SUM(p.kind='diff') diff,
        SUM(p.kind='result') res, COUNT(*) played, SUM(p.surprise) sur
      FROM predictions p JOIN matches m ON m.id = p.match_id
      WHERE ${cond.join(' AND ')} GROUP BY p.user_id) x ON x.user_id = u.id`;
  let rows = db.prepare(sql).all(...(league ? [league, ...params] : params));
  if (scope === 'overall') {
    const bets = new Map(db.prepare('SELECT * FROM season_bets').all().map(b => [b.user_id, b]));
    for (const r of rows) { r.season = seasonPoints(bets.get(r.id), s); r.pts += r.season; }
  }
  if (!league) rows = rows.filter(r => r.played > 0 || r.season > 0);
  rankRows(rows);
  if (scope === 'overall' && withMove) {
    const lw = lastFinishedWeek();
    if (lw > 1) {
      const before = new Map(leaderboard({ scope, league, excludeWeek: lw, withMove: false }).map(r => [r.id, r.rank]));
      for (const r of rows) r.move = before.has(r.id) ? before.get(r.id) - r.rank : null;
    }
  }
  if (live) applyLive(rows, { scope, week, month, league });
  return rows;
}

function weekWinners() {
  const rows = db.prepare(`SELECT m.week, p.user_id, SUM(p.points) pts FROM predictions p
    JOIN matches m ON m.id = p.match_id WHERE p.points IS NOT NULL GROUP BY m.week, p.user_id`).all();
  const complete = new Set(db.prepare('SELECT week FROM matches GROUP BY week HAVING SUM(home_score IS NULL) = 0').all().map(r => r.week));
  const users = new Map(db.prepare('SELECT id, display_name, color FROM users').all().map(u => [u.id, u]));
  const best = new Map();
  for (const r of rows) {
    if (!complete.has(r.week)) continue;
    const b = best.get(r.week);
    if (!b || r.pts > b.pts) best.set(r.week, { week: r.week, pts: r.pts, users: [r.user_id] });
    else if (r.pts === b.pts) b.users.push(r.user_id);
  }
  return [...best.values()].filter(w => w.pts > 0).sort((a, b) => a.week - b.week)
    .map(w => ({ ...w, users: w.users.map(id => users.get(id)).filter(Boolean) }));
}

/** Canlı skora göre geçici puan (sürpriz bonusu maç bitince hesaplanır). */
function livePoints(p, live, s = getSettings()) {
  if (!p || !live) return null;
  const b = basePoints(p, live, s);
  return { points: b.pts * (p.joker ? 2 : 1), kind: b.kind };
}

function shapeMatch(m, my, extra = {}) {
  const locked = isLocked(m);
  const finished = isFinished(m);
  const live = finished ? null : liveScores.get(m.id) || null;
  return {
    ...m, locked, finished, live,
    my: my ? { home: my.home, away: my.away, joker: !!my.joker, points: my.points, kind: my.kind, surprise: !!my.surprise,
      live: livePoints(my, live) } : null,
    ...extra
  };
}

function weekDetail(week, user) {
  const table = teamTable();
  const matches = db.prepare(MATCH_SQL + ' WHERE m.week = ? ORDER BY m.kickoff, m.id').all(week);
  const mine = new Map(db.prepare(`SELECT p.* FROM predictions p JOIN matches m ON m.id = p.match_id
    WHERE p.user_id = ? AND m.week = ?`).all(user.id, week).map(p => [p.match_id, p]));
  const cnt = db.prepare('SELECT COUNT(*) c FROM predictions WHERE match_id = ?');
  return matches.map(m => shapeMatch(m, mine.get(m.id), {
    dist: isLocked(m) ? distribution(m.id) : { total: cnt.get(m.id).c },
    suggest: suggestScore(table, m.home_id, m.away_id),
    form: { home: table.get(m.home_id)?.form || [], away: table.get(m.away_id)?.form || [] }
  }));
}

function myLeagues(userId) {
  return db.prepare(`SELECT l.id, l.name, l.code, l.owner_id, (SELECT COUNT(*) FROM league_members WHERE league_id = l.id) members
    FROM leagues l JOIN league_members lm ON lm.league_id = l.id AND lm.user_id = ? ORDER BY l.name`).all(userId);
}

const BADGES = [
  ['ilk-adim', 'İlk Adım', 'İlk tahminini yaptın', s => s.played >= 1],
  ['keskin', 'Keskin Nişancı', '10 tam skor', s => s.exact >= 10, s => [s.exact, 10]],
  ['kahin', 'Kâhin', '25 tam skor', s => s.exact >= 25, s => [s.exact, 25]],
  ['joker', 'Joker Ustası', 'Jokerli maçta tam skor', s => s.jokerExact >= 1],
  ['surpriz', 'Sürpriz Avcısı', '5 sürpriz bonusu', s => s.surprises >= 5, s => [s.surprises, 5]],
  ['haftanin', 'Haftanın Birincisi', 'Bir haftayı birinci bitir', s => s.weekWins >= 1],
  ['istikrar', 'İstikrar', '10 farklı haftada tahmin', s => s.weeksPlayed >= 10, s => [s.weeksPlayed, 10]],
  ['yuzluk', 'Yüzlük', '100 sonuçlanan tahmin', s => s.played >= 100, s => [s.played, 100]],
  ['zirve', 'Zirvede', 'Genel sıralamada 1. ol', s => s.rank === 1]
];

// ---------- rotalar ----------
const routes = [];
const route = (method, pattern, handler, opt = {}) => routes.push({
  method, handler, opt: { auth: true, ...opt },
  re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$')
});

route('GET', '/api/saglik', () => ({ ok: true }), { auth: false });

// Kimlik
route('GET', '/api/me', ({ user }) => ({ user: publicUser(user) }), { auth: false });

route('POST', '/api/register', ({ body, res, req }) => {
  rateLimit('reg:' + clientIp(req), 10, 36e5);
  const username = String(body.username || '').trim();
  const display = String(body.display_name || '').trim() || username;
  const pw = String(body.password || '');
  if (!/^[a-zA-Z0-9_.]{3,20}$/.test(username)) fail('Kullanıcı adı 3-20 karakter; harf, rakam, _ ve . kullanılabilir.');
  if (display.length < 2 || display.length > 30) fail('Görünen ad 2-30 karakter olmalı.');
  if (pw.length < 6) fail('Şifre en az 6 karakter olmalı.');
  if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) fail('Bu kullanıcı adı alınmış.');
  // Yayında yönetici ortam değişkenlerinden oluşturulur; ilk kayıt olan yönetici olmaz
  const first = !cloudEnabled && db.prepare('SELECT COUNT(*) c FROM users').get().c === 0;
  const { salt, hash } = hashPw(pw);
  const id = Number(db.prepare('INSERT INTO users(username, display_name, pass_hash, salt, is_admin, color) VALUES(?,?,?,?,?,?)')
    .run(username, display, hash, salt, first ? 1 : 0, randomColor()).lastInsertRowid);
  createSession(res, id);
  return { user: publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(id)) };
}, { auth: false });

route('POST', '/api/login', ({ body, res, req }) => {
  rateLimit('login:' + clientIp(req), 15, 6e5);
  rateLimit('user:' + String(body.username || '').trim().toLowerCase().slice(0, 20), 30, 6e5);
  const u = db.prepare('SELECT * FROM users WHERE username = ?').get(String(body.username || '').trim());
  if (!u || !checkPw(String(body.password || ''), u.salt, u.pass_hash)) fail('Kullanıcı adı veya şifre hatalı.', 401);
  db.prepare('DELETE FROM sessions WHERE expires < ?').run(Date.now());
  createSession(res, u.id);
  return { user: publicUser(u) };
}, { auth: false });

route('POST', '/api/logout', ({ req, res }) => {
  const sid = parseCookies(req.headers.cookie).sid;
  if (sid) db.prepare('DELETE FROM sessions WHERE token = ?').run(sid);
  res.setHeader('Set-Cookie', 'sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0' + SECURE);
  return { ok: true };
}, { auth: false });

route('PUT', '/api/me', ({ user, body }) => {
  const display = String(body.display_name ?? user.display_name).trim();
  const color = String(body.color ?? user.color);
  const fav = body.fav_team_id ? Number(body.fav_team_id) : null;
  if (display.length < 2 || display.length > 30) fail('Görünen ad 2-30 karakter olmalı.');
  if (!HEX.test(color)) fail('Geçersiz renk.');
  if (fav && !db.prepare('SELECT 1 FROM teams WHERE id = ?').get(fav)) fail('Geçersiz takım.');
  db.prepare('UPDATE users SET display_name = ?, color = ?, fav_team_id = ? WHERE id = ?').run(display, color, fav, user.id);
  return { user: publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(user.id)) };
});

route('POST', '/api/me/password', ({ user, body }) => {
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
  if (!checkPw(String(body.old || ''), u.salt, u.pass_hash)) fail('Mevcut şifre hatalı.');
  if (String(body.new || '').length < 6) fail('Yeni şifre en az 6 karakter olmalı.');
  const { salt, hash } = hashPw(String(body.new));
  db.prepare('UPDATE users SET salt = ?, pass_hash = ? WHERE id = ?').run(salt, hash, user.id);
  return { ok: true };
});

// Genel
route('GET', '/api/rules', () => {
  const s = getSettings();
  return { exact: s.exact, diff: s.diff, result: s.result, surprise: s.surprise, surprise_pct: s.surprise_pct,
    season_champion: s.season_champion, season_topscorer: s.season_topscorer, season_name: s.season_name, season_lock: s.season_lock };
}, { auth: false });

route('GET', '/api/teams', () => ({ teams: db.prepare('SELECT * FROM teams ORDER BY name').all() }));

route('GET', '/api/dashboard', ({ user }) => {
  const cw = currentWeek();
  const board = leaderboard({ live: true });
  const weekBoard = leaderboard({ scope: 'week', week: liveWeek() || cw, live: true });
  const matches = weekDetail(cw, user);
  const open = matches.filter(m => !m.locked);
  const missing = open.filter(m => !m.my);
  const leagues = myLeagues(user.id).map(l => {
    const lb = leaderboard({ league: l.id });
    return { ...l, rank: lb.find(r => r.id === user.id)?.rank ?? null, leader: lb[0]?.display_name };
  });
  const recent = db.prepare(MATCH_SQL + ' WHERE m.home_score IS NOT NULL ORDER BY m.kickoff DESC LIMIT 9').all();
  const myRecent = new Map(db.prepare(`SELECT * FROM predictions WHERE user_id = ? AND match_id IN (${recent.map(() => '?').join(',') || 'NULL'})`)
    .all(user.id, ...recent.map(m => m.id)).map(p => [p.match_id, p]));
  return {
    week: cw, maxWeek: maxWeek(),
    me: board.find(r => r.id === user.id) || null, players: board.length, live: !!board.live,
    meWeek: weekBoard.find(r => r.id === user.id) || null,
    top: board.slice(0, 8),
    matches, missing: missing.length, open: open.length,
    nextDeadline: (missing[0] || open[0])?.kickoff || null,
    winners: weekWinners().slice(-6).reverse(),
    leagues,
    recent: recent.map(m => shapeMatch(m, myRecent.get(m.id)))
  };
});

route('GET', '/api/weeks/:w', ({ user, params }) => {
  const w = params.w === 'current' ? currentWeek() : Number(params.w);
  if (!intIn(w, 1, maxWeek())) fail('Hafta bulunamadı.', 404);
  const lb = leaderboard({ scope: 'week', week: w });
  return { week: w, maxWeek: maxWeek(), current: currentWeek(), matches: weekDetail(w, user),
    weekPoints: lb.find(r => r.id === user.id)?.pts ?? 0, weekRank: lb.find(r => r.id === user.id)?.rank ?? null, weekPlayers: lb.length };
});

route('POST', '/api/predictions', ({ user, body }) => {
  const week = Number(body.week);
  const items = Array.isArray(body.items) ? body.items : [];
  if (items.length > 50) fail('Çok fazla tahmin.');
  let saved = 0, skipped = 0;
  tx(() => {
    const getM = db.prepare('SELECT * FROM matches WHERE id = ?');
    const up = db.prepare(`INSERT INTO predictions(user_id, match_id, home, away, updated_at) VALUES(?,?,?,?,datetime('now'))
      ON CONFLICT(user_id, match_id) DO UPDATE SET home = excluded.home, away = excluded.away, updated_at = excluded.updated_at`);
    for (const it of items) {
      const m = getM.get(Number(it.match_id));
      if (!m || m.week !== week) fail('Geçersiz maç.');
      const h = Number(it.home), a = Number(it.away);
      if (!intIn(h, 0, 20) || !intIn(a, 0, 20)) fail('Skorlar 0-20 arası tam sayı olmalı.');
      if (isLocked(m)) { skipped++; continue; }
      up.run(user.id, m.id, h, a); saved++;
    }
    if ('joker' in body) {
      const cur = db.prepare(`SELECT p.match_id, m.kickoff FROM predictions p JOIN matches m ON m.id = p.match_id
        WHERE p.user_id = ? AND m.week = ? AND p.joker = 1`).get(user.id, week);
      const target = body.joker ? Number(body.joker) : null;
      if ((cur?.match_id ?? null) !== target) {
        if (cur && isLocked(cur)) fail('Joker başlamış bir maçta; artık değiştirilemez.');
        if (target) {
          const m = getM.get(target);
          if (!m || m.week !== week) fail('Geçersiz joker maçı.');
          if (isLocked(m)) fail('Joker, başlamış maça atanamaz.');
          if (!db.prepare('SELECT 1 FROM predictions WHERE user_id = ? AND match_id = ?').get(user.id, target)) fail('Joker için önce o maça tahmin girin.');
        }
        db.prepare('UPDATE predictions SET joker = 0 WHERE user_id = ? AND match_id IN (SELECT id FROM matches WHERE week = ?)').run(user.id, week);
        if (target) db.prepare('UPDATE predictions SET joker = 1 WHERE user_id = ? AND match_id = ?').run(user.id, target);
      }
    }
  });
  return { saved, skipped };
});

route('GET', '/api/matches/:id', ({ user, params }) => {
  const m = db.prepare(MATCH_SQL + ' WHERE m.id = ?').get(Number(params.id));
  if (!m) fail('Maç bulunamadı.', 404);
  const table = teamTable();
  const my = db.prepare('SELECT * FROM predictions WHERE user_id = ? AND match_id = ?').get(user.id, m.id);
  const locked = isLocked(m);
  const preds = locked ? db.prepare(`SELECT p.home, p.away, p.joker, p.points, p.kind, p.surprise, u.id user_id, u.display_name, u.color
    FROM predictions p JOIN users u ON u.id = p.user_id WHERE p.match_id = ?
    ORDER BY p.points DESC NULLS LAST, u.display_name`).all(m.id) : [];
  const meetings = db.prepare(MATCH_SQL + ` WHERE m.home_score IS NOT NULL AND m.id <> ?
    AND ((m.home_id = ? AND m.away_id = ?) OR (m.home_id = ? AND m.away_id = ?)) ORDER BY m.kickoff DESC`)
    .all(m.id, m.home_id, m.away_id, m.away_id, m.home_id);
  const lastOf = tid => db.prepare(MATCH_SQL + ' WHERE m.home_score IS NOT NULL AND (m.home_id = ? OR m.away_id = ?) ORDER BY m.kickoff DESC LIMIT 5').all(tid, tid);
  const comments = db.prepare(`SELECT c.id, c.body, c.created_at, u.id user_id, u.display_name, u.color
    FROM comments c JOIN users u ON u.id = c.user_id WHERE c.match_id = ? ORDER BY c.id DESC LIMIT 100`).all(m.id);
  const ht = table.get(m.home_id), at = table.get(m.away_id);
  const pos = new Map(sortedTable(table).map((t, i) => [t.id, i + 1]));
  return {
    match: shapeMatch(m, my, { dist: locked ? distribution(m.id) : { total: db.prepare('SELECT COUNT(*) c FROM predictions WHERE match_id = ?').get(m.id).c } }),
    suggest: suggestScore(table, m.home_id, m.away_id),
    teams: { home: { ...ht, pos: pos.get(m.home_id) }, away: { ...at, pos: pos.get(m.away_id) } },
    last: { home: lastOf(m.home_id), away: lastOf(m.away_id) },
    meetings, comments,
    preds: preds.map(p => ({ ...p, live: p.points == null ? livePoints(p, liveScores.get(m.id)) : null }))
  };
});

route('POST', '/api/matches/:id/comments', ({ user, params, body }) => {
  rateLimit('c:' + user.id, 6, 6e4);
  const text = String(body.body || '').trim();
  if (!text || text.length > 500) fail('Yorum 1-500 karakter olmalı.');
  if (!db.prepare('SELECT 1 FROM matches WHERE id = ?').get(Number(params.id))) fail('Maç bulunamadı.', 404);
  db.prepare('INSERT INTO comments(match_id, user_id, body) VALUES(?,?,?)').run(Number(params.id), user.id, text);
  return { ok: true };
});

route('GET', '/api/leaderboard', ({ user, query }) => {
  const scope = ['overall', 'week', 'month'].includes(query.scope) ? query.scope : 'overall';
  const league = query.league ? Number(query.league) : null;
  if (league && !db.prepare('SELECT 1 FROM league_members WHERE league_id = ? AND user_id = ?').get(league, user.id)) fail('Bu lige üye değilsiniz.', 403);
  const months = db.prepare("SELECT DISTINCT strftime('%Y-%m', kickoff, '+3 hours') m FROM matches WHERE home_score IS NOT NULL ORDER BY m").all().map(r => r.m);
  const lfw = lastFinishedWeek();
  const week = Number(query.week) || liveWeek() || lfw || 1;
  const month = query.month || months.at(-1) || '';
  const rows = leaderboard({ scope, week, month, league, live: true });
  return { scope, week, month, months, lastWeek: lfw, maxWeek: maxWeek(), leagues: myLeagues(user.id), rows, live: !!rows.live };
});

route('GET', '/api/standings', () => ({ table: sortedTable(teamTable()) }));

route('GET', '/api/users/:id', ({ user, params }) => {
  const id = params.id === 'me' ? user.id : Number(params.id);
  const u = db.prepare(`SELECT u.id, u.username, u.display_name, u.color, u.created_at, u.fav_team_id, t.name fav_team
    FROM users u LEFT JOIN teams t ON t.id = u.fav_team_id WHERE u.id = ?`).get(id);
  if (!u) fail('Kullanıcı bulunamadı.', 404);
  const preds = db.prepare(`SELECT p.*, m.week FROM predictions p JOIN matches m ON m.id = p.match_id
    WHERE p.user_id = ? AND p.points IS NOT NULL`).all(id);
  const board = leaderboard();
  const me = board.find(r => r.id === id);
  const winners = weekWinners();
  const st = {
    played: preds.length,
    exact: preds.filter(p => p.kind === 'exact').length,
    diff: preds.filter(p => p.kind === 'diff').length,
    result: preds.filter(p => p.kind === 'result').length,
    miss: preds.filter(p => p.kind === 'miss').length,
    total: me?.pts ?? 0, season: me?.season ?? 0,
    surprises: preds.reduce((a, p) => a + p.surprise, 0),
    jokerExact: preds.filter(p => p.joker && p.kind === 'exact').length,
    jokerPts: preds.filter(p => p.joker).reduce((a, p) => a + p.points, 0),
    weeksPlayed: new Set(preds.map(p => p.week)).size,
    weekWins: winners.filter(w => w.users.some(x => x.id === id)).length,
    rank: me?.rank ?? null, players: board.length
  };
  st.accuracy = st.played ? Math.round((st.played - st.miss) / st.played * 100) : 0;
  st.avg = st.played ? +(preds.reduce((a, p) => a + p.points, 0) / st.played).toFixed(2) : 0;

  const lfw = lastFinishedWeek();
  const mine = db.prepare(`SELECT m.week, SUM(p.points) pts FROM predictions p JOIN matches m ON m.id = p.match_id
    WHERE p.user_id = ? AND p.points IS NOT NULL GROUP BY m.week`).all(id);
  const avgs = db.prepare(`SELECT week, AVG(pts) avg FROM (SELECT m.week, p.user_id, SUM(p.points) pts FROM predictions p
    JOIN matches m ON m.id = p.match_id WHERE p.points IS NOT NULL GROUP BY m.week, p.user_id) GROUP BY week`).all();
  const mm = new Map(mine.map(r => [r.week, r.pts])), am = new Map(avgs.map(r => [r.week, r.avg]));
  const series = [];
  for (let w = 1; w <= lfw; w++) series.push({ week: w, pts: mm.get(w) || 0, avg: +(am.get(w) || 0).toFixed(1) });

  const recent = db.prepare(MATCH_SQL.replace('SELECT ', 'SELECT p.home ph, p.away pa, p.joker, p.points, p.kind, p.surprise, ') +
    ' JOIN predictions p ON p.match_id = m.id AND p.user_id = ? WHERE m.kickoff <= ? ORDER BY m.kickoff DESC LIMIT 20').all(id, nowIso());

  let h2h = null;
  if (id !== user.id) {
    const r = db.prepare(`SELECT SUM(a.points) me, SUM(b.points) them, SUM(a.points > b.points) w, SUM(a.points < b.points) l, COUNT(*) n
      FROM predictions a JOIN predictions b ON a.match_id = b.match_id
      WHERE a.user_id = ? AND b.user_id = ? AND a.points IS NOT NULL`).get(user.id, id);
    h2h = { me: r.me || 0, them: r.them || 0, w: r.w || 0, l: r.l || 0, n: r.n || 0 };
  }
  const leagues = db.prepare(`SELECT l.id, l.name FROM leagues l JOIN league_members a ON a.league_id = l.id AND a.user_id = ?
    JOIN league_members b ON b.league_id = l.id AND b.user_id = ?`).all(id, user.id);

  return {
    user: u, stats: st, series, recent, h2h, sharedLeagues: leagues, self: id === user.id,
    badges: BADGES.map(([key, name, desc, ok, prog]) => ({ key, name, desc, earned: !!ok(st), progress: prog ? prog(st) : null }))
  };
});

// Özel ligler
const genCode = () => { let c; do { c = crypto.randomBytes(4).toString('base64url').replace(/[-_]/g, 'X').slice(0, 6).toUpperCase(); }
  while (db.prepare('SELECT 1 FROM leagues WHERE code = ?').get(c)); return c; };

route('GET', '/api/leagues', ({ user }) => ({
  leagues: myLeagues(user.id).map(l => {
    const lb = leaderboard({ league: l.id });
    return { ...l, rank: lb.find(r => r.id === user.id)?.rank ?? null, leader: lb[0] ? { name: lb[0].display_name, pts: lb[0].pts } : null };
  })
}));

route('POST', '/api/leagues', ({ user, body }) => {
  const name = String(body.name || '').trim();
  if (name.length < 3 || name.length > 40) fail('Lig adı 3-40 karakter olmalı.');
  if (db.prepare('SELECT COUNT(*) c FROM leagues WHERE owner_id = ?').get(user.id).c >= 10) fail('En fazla 10 lig kurabilirsiniz.');
  return tx(() => {
    const id = Number(db.prepare('INSERT INTO leagues(name, code, owner_id) VALUES(?,?,?)').run(name, genCode(), user.id).lastInsertRowid);
    db.prepare('INSERT INTO league_members(league_id, user_id) VALUES(?,?)').run(id, user.id);
    return { id };
  });
});

route('POST', '/api/leagues/join', ({ user, body }) => {
  const l = db.prepare('SELECT * FROM leagues WHERE code = ?').get(String(body.code || '').trim().toUpperCase());
  if (!l) fail('Bu davet koduyla lig bulunamadı.', 404);
  db.prepare('INSERT OR IGNORE INTO league_members(league_id, user_id) VALUES(?,?)').run(l.id, user.id);
  return { id: l.id };
});

route('GET', '/api/leagues/:id', ({ user, params, query }) => {
  const l = db.prepare('SELECT l.*, u.display_name owner FROM leagues l JOIN users u ON u.id = l.owner_id WHERE l.id = ?').get(Number(params.id));
  if (!l) fail('Lig bulunamadı.', 404);
  const isMember = !!db.prepare('SELECT 1 FROM league_members WHERE league_id = ? AND user_id = ?').get(l.id, user.id);
  if (!isMember && !user.is_admin) fail('Bu lige üye değilsiniz.', 403); // yönetici tüm ligleri görebilir
  const scope = query.scope === 'week' ? 'week' : 'overall';
  const week = Number(query.week) || liveWeek() || lastFinishedWeek() || 1;
  const rows = leaderboard({ scope, week, league: l.id, live: true });
  return { league: l, isOwner: l.owner_id === user.id, isMember, scope, week, maxWeek: maxWeek(), rows, live: !!rows.live };
});

route('POST', '/api/leagues/:id/leave', ({ user, params }) => {
  const l = db.prepare('SELECT * FROM leagues WHERE id = ?').get(Number(params.id));
  if (!l) fail('Lig bulunamadı.', 404);
  if (l.owner_id === user.id) db.prepare('DELETE FROM leagues WHERE id = ?').run(l.id);
  else db.prepare('DELETE FROM league_members WHERE league_id = ? AND user_id = ?').run(l.id, user.id);
  return { ok: true, deleted: l.owner_id === user.id };
});

route('POST', '/api/leagues/:id/kick', ({ user, params, body }) => {
  const l = db.prepare('SELECT * FROM leagues WHERE id = ?').get(Number(params.id));
  if (!l || l.owner_id !== user.id) fail('Yetkiniz yok.', 403);
  if (Number(body.user_id) === user.id) fail('Kendinizi çıkaramazsınız.');
  db.prepare('DELETE FROM league_members WHERE league_id = ? AND user_id = ?').run(l.id, Number(body.user_id));
  return { ok: true };
});

// Sezon tahmini
route('GET', '/api/season', ({ user }) => {
  const s = getSettings();
  const locked = s.season_lock ? Date.now() >= Date.parse(s.season_lock) : false;
  const bet = db.prepare('SELECT * FROM season_bets WHERE user_id = ?').get(user.id) || null;
  return {
    teams: db.prepare('SELECT * FROM teams ORDER BY name').all(),
    bet, locked, lock: s.season_lock, season: s.season_name,
    points: { champion: s.season_champion, topscorer: s.season_topscorer },
    result: { champion: s.result_champion ? Number(s.result_champion) : null, topscorer: s.result_topscorer || null },
    myPoints: seasonPoints(bet, s),
    picks: db.prepare(`SELECT t.id, t.name, t.short, t.color, t.color2, t.badge, COUNT(*) n FROM season_bets b JOIN teams t ON t.id = b.champion_id
      GROUP BY t.id ORDER BY n DESC`).all(),
    scorers: db.prepare(`SELECT top_scorer name, COUNT(*) n FROM season_bets WHERE top_scorer IS NOT NULL AND top_scorer <> ''
      GROUP BY lower(top_scorer) ORDER BY n DESC LIMIT 8`).all(),
    total: db.prepare('SELECT COUNT(*) c FROM season_bets').get().c
  };
});

route('POST', '/api/season', ({ user, body }) => {
  const s = getSettings();
  if (s.season_lock && Date.now() >= Date.parse(s.season_lock)) fail('Sezon tahminleri kilitlendi.');
  const champ = body.champion_id ? Number(body.champion_id) : null;
  const scorer = String(body.top_scorer || '').trim().slice(0, 40);
  if (champ && !db.prepare('SELECT 1 FROM teams WHERE id = ?').get(champ)) fail('Geçersiz takım.');
  db.prepare(`INSERT INTO season_bets(user_id, champion_id, top_scorer, updated_at) VALUES(?,?,?,datetime('now'))
    ON CONFLICT(user_id) DO UPDATE SET champion_id = excluded.champion_id, top_scorer = excluded.top_scorer, updated_at = excluded.updated_at`)
    .run(user.id, champ, scorer || null);
  return { ok: true };
});

// Yönetim
const A = { admin: true };
route('GET', '/api/admin/overview', () => ({
  settings: getSettings(),
  teams: db.prepare('SELECT * FROM teams ORDER BY name').all(),
  users: db.prepare(`SELECT u.id, u.username, u.display_name, u.is_admin, u.created_at, (SELECT COUNT(*) FROM predictions WHERE user_id = u.id) preds
    FROM users u ORDER BY u.id`).all(),
  maxWeek: maxWeek(), current: currentWeek(), sync: { ...syncState, lastFull: getSettings().sync_last_full || null, season: seasonName(), disabled: process.env.SYNC === '0' },
  live: { ...liveState, count: liveScores.size }
}), A);

route('GET', '/api/admin/sync', () => ({ ...syncState, lastFull: getSettings().sync_last_full || null }), A);
route('POST', '/api/admin/sync', ({ body }) => {
  if (process.env.SYNC === '0') fail('Eşitleme kapalı (SYNC=0).');
  if (syncState.running) fail('Eşitleme zaten çalışıyor.');
  (body.full ? fullSync : quickSync)();
  return { started: true };
}, A);

route('GET', '/api/admin/week/:w', ({ params }) => ({
  matches: db.prepare(MATCH_SQL + ' WHERE m.week = ? ORDER BY m.kickoff, m.id').all(Number(params.w))
    .map(m => ({ ...m, preds: db.prepare('SELECT COUNT(*) c FROM predictions WHERE match_id = ?').get(m.id).c }))
}), A);

route('POST', '/api/admin/matches/:id', ({ params, body }) => {
  const m = db.prepare('SELECT * FROM matches WHERE id = ?').get(Number(params.id));
  if (!m) fail('Maç bulunamadı.', 404);
  tx(() => {
    if ('kickoff' in body) {
      const t = Date.parse(body.kickoff);
      if (Number.isNaN(t)) fail('Geçersiz tarih.');
      db.prepare('UPDATE matches SET kickoff = ? WHERE id = ?').run(new Date(t).toISOString(), m.id);
    }
    if ('home_score' in body) {
      if (body.home_score === null || body.home_score === '') {
        db.prepare('UPDATE matches SET home_score = NULL, away_score = NULL WHERE id = ?').run(m.id);
      } else {
        const h = Number(body.home_score), a = Number(body.away_score);
        if (!intIn(h, 0, 30) || !intIn(a, 0, 30)) fail('Geçersiz skor.');
        db.prepare('UPDATE matches SET home_score = ?, away_score = ? WHERE id = ?').run(h, a, m.id);
      }
      recalcMatch(m.id);
    }
  });
  return { ok: true };
}, A);

route('POST', '/api/admin/matches', ({ body }) => {
  const w = Number(body.week), h = Number(body.home_id), a = Number(body.away_id), t = Date.parse(body.kickoff);
  if (!intIn(w, 1, 99) || !h || !a || h === a || Number.isNaN(t)) fail('Eksik veya geçersiz bilgi.');
  const id = db.prepare('INSERT INTO matches(week, home_id, away_id, kickoff) VALUES(?,?,?,?)').run(w, h, a, new Date(t).toISOString()).lastInsertRowid;
  return { id: Number(id) };
}, A);

route('DELETE', '/api/admin/matches/:id', ({ params }) => {
  db.prepare('DELETE FROM matches WHERE id = ?').run(Number(params.id));
  return { ok: true };
}, A);

route('POST', '/api/admin/settings', ({ body }) => {
  tx(() => {
    for (const k of NUMERIC_SETTINGS) if (k in body) {
      const v = Number(body[k]);
      if (!Number.isFinite(v) || v < 0 || v > 100) fail(`Geçersiz değer: ${k}`);
      setSetting(k, v);
    }
    for (const k of TEXT_SETTINGS) if (k in body) {
      let v = String(body[k] ?? '').trim().slice(0, 60);
      if (k === 'season_lock' && v) { const t = Date.parse(v); if (Number.isNaN(t)) fail('Geçersiz kilit tarihi.'); v = new Date(t).toISOString(); }
      setSetting(k, v);
    }
  });
  recalcAll();
  return { ok: true };
}, A);

route('POST', '/api/admin/teams/:id', ({ params, body }) => {
  const name = String(body.name || '').trim(), short = String(body.short || '').trim().toUpperCase();
  if (!name || name.length > 30 || !short || short.length > 5) fail('Geçersiz takım adı/kısaltma.');
  if (!HEX.test(body.color) || !HEX.test(body.color2)) fail('Geçersiz renk.');
  db.prepare('UPDATE teams SET name = ?, short = ?, color = ?, color2 = ? WHERE id = ?').run(name, short, body.color, body.color2, Number(params.id));
  return { ok: true };
}, A);

route('POST', '/api/admin/users/:id/admin', ({ user, params, body }) => {
  if (Number(params.id) === user.id) fail('Kendi yetkinizi değiştiremezsiniz.');
  db.prepare('UPDATE users SET is_admin = ? WHERE id = ?').run(body.is_admin ? 1 : 0, Number(params.id));
  return { ok: true };
}, A);

const targetUser = params => db.prepare('SELECT * FROM users WHERE id = ?').get(Number(params.id)) || fail('Kullanıcı bulunamadı.', 404);

route('POST', '/api/admin/users/:id/name', ({ params, body }) => {
  const u = targetUser(params), display = String(body.display_name || '').trim();
  if (display.length < 2 || display.length > 30) fail('Görünen ad 2-30 karakter olmalı.');
  db.prepare('UPDATE users SET display_name = ? WHERE id = ?').run(display, u.id);
  return { ok: true };
}, A);

// Geçici şifre üretir (yalnızca bu yanıtta görünür) ve üyenin açık oturumlarını kapatır
route('POST', '/api/admin/users/:id/password', ({ user, params }) => {
  const u = targetUser(params);
  if (u.id === user.id) fail('Kendi şifrenizi profil sayfanızdan değiştirin.');
  const abc = 'abcdefghjkmnpqrstuvwxyz23456789'; // karışan karakterler (0/o, 1/l/i) yok
  const password = Array.from({ length: 10 }, () => abc[crypto.randomInt(abc.length)]).join('');
  const { salt, hash } = hashPw(password);
  tx(() => {
    db.prepare('UPDATE users SET pass_hash = ?, salt = ? WHERE id = ?').run(hash, salt, u.id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id);
  });
  return { password };
}, A);

// Üyeyi tüm kayıtlarıyla siler; kurduğu ligler en eski üyeye devredilir, başka üyesi yoksa silinir
route('DELETE', '/api/admin/users/:id', ({ user, params }) => {
  const u = targetUser(params);
  if (u.id === user.id) fail('Kendi hesabınızı silemezsiniz.');
  if (u.is_admin) fail('Yönetici silinemez; önce yöneticilikten alın.');
  tx(() => {
    for (const l of db.prepare('SELECT id FROM leagues WHERE owner_id = ?').all(u.id)) {
      const heir = db.prepare('SELECT user_id FROM league_members WHERE league_id = ? AND user_id <> ? ORDER BY joined_at, rowid LIMIT 1').get(l.id, u.id);
      if (heir) db.prepare('UPDATE leagues SET owner_id = ? WHERE id = ?').run(heir.user_id, l.id);
    }
    db.prepare('DELETE FROM users WHERE id = ?').run(u.id);
  });
  return { ok: true };
}, A);

route('GET', '/api/admin/leagues', () => ({
  leagues: db.prepare(`SELECT l.id, l.name, l.code, l.created_at, l.owner_id, u.display_name owner,
    (SELECT COUNT(*) FROM league_members WHERE league_id = l.id) members
    FROM leagues l JOIN users u ON u.id = l.owner_id ORDER BY l.name`).all().map(l => {
    const top = leaderboard({ league: l.id })[0];
    return { ...l, leader: top ? { name: top.display_name, pts: top.pts } : null };
  })
}), A);

route('POST', '/api/admin/recalc', () => { recalcAll(); return { ok: true }; }, A);

// ---------- sunucu ----------
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > 100_000) { reject(new HttpError(413, 'İstek çok büyük.')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(new HttpError(400, 'Geçersiz JSON.')); }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, obj) {
  const data = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(data);
}

function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || !path.extname(rel)) rel = '/index.html';
  const file = path.normalize(path.join(PUB, rel));
  if (!file.startsWith(PUB + path.sep)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Bulunamadı'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'X-Content-Type-Options': 'nosniff' });
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  let url;
  try {
    url = new URL('http://localhost' + req.url);
    decodeURIComponent(url.pathname);
  } catch { res.writeHead(400); return res.end(); }
  res.setHeader('X-Frame-Options', 'DENY');
  if (!url.pathname.startsWith('/api/')) return serveStatic(req, res, url.pathname);
  try {
    for (const r of routes) {
      if (r.method !== req.method) continue;
      const mt = r.re.exec(url.pathname);
      if (!mt) continue;
      const user = currentUser(req);
      if (r.opt.auth && !user) fail('Giriş yapmalısınız.', 401);
      if (r.opt.admin && !user?.is_admin) fail('Yönetici yetkisi gerekli.', 403);
      if (req.method !== 'GET' && req.headers['content-type'] && !req.headers['content-type'].startsWith('application/json')) fail('JSON bekleniyor.', 415);
      const body = req.method === 'GET' ? {} : await readBody(req);
      const out = await r.handler({ req, res, user, body, params: mt.groups || {}, query: Object.fromEntries(url.searchParams) });
      if (req.method !== 'GET') {
        try { await flush(); }
        catch (e) { console.error('Turso kayıt hatası:', e.message); fail('Şu anda kaydedilemedi, birazdan tekrar deneyin.', 503); }
      }
      return sendJson(res, 200, out);
    }
    fail('Bulunamadı.', 404);
  } catch (e) {
    if (!(e instanceof HttpError)) console.error(e);
    sendJson(res, e.status || 500, { error: e instanceof HttpError ? e.message : 'Sunucu hatası.' });
  }
});

// Yayındaki ilk yönetici
if (cloudEnabled && !db.prepare('SELECT 1 FROM users WHERE is_admin = 1').get()) {
  const name = process.env.ADMIN_USERNAME || 'yonetici', pw = process.env.ADMIN_PASSWORD || '';
  if (pw.length < 12) throw new Error('ADMIN_PASSWORD en az 12 karakter olmalı.');
  const { salt, hash } = hashPw(pw);
  db.prepare('INSERT INTO users(username, display_name, pass_hash, salt, is_admin, color) VALUES(?,?,?,?,1,?)').run(name, 'Yönetici', hash, salt, randomColor());
  await flush();
}

// Sunucu kapatılırken bekleyen kayıtları yaz
process.on('SIGTERM', () => flush().catch(e => console.error(e.message)).finally(() => process.exit(0)));

server.listen(PORT, () => { console.log(`TahminLigi çalışıyor → http://localhost:${PORT}`); startSync(); startLive(); });
