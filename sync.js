// Gerçek Süper Lig fikstürü ve sonuçları: TheSportsDB (ücretsiz anahtar "123").
// Tam eşitleme ilk açılışta ve günde bir; kısa eşitleme 10 dakikada bir (güncel haftalar).
import { db, tx, getSettings, setSetting } from './db.js';
import { recalcMatch } from './scoring.js';

const KEY = process.env.TSDB_KEY || '123';
const LEAGUE = process.env.TSDB_LEAGUE || '4339'; // Turkish Super Lig
const BASE = `https://www.thesportsdb.com/api/v1/json/${KEY}`;
const PACE = Number(process.env.SYNC_PACE_MS) || 7000; // ücretsiz anahtar dakikada ~10 istek kabul ediyor
const sleep = ms => new Promise(r => setTimeout(r, ms));

export const syncState = { running: false, mode: null, progress: '', lastRun: null, lastError: null, lastChanges: 0 };

export function seasonName(d = new Date()) {
  if (process.env.TSDB_SEASON) return process.env.TSDB_SEASON;
  const y = d.getUTCFullYear();
  return d.getUTCMonth() >= 6 ? `${y}-${y + 1}` : `${y - 1}-${y}`;
}

// Bilinen takımlar: kısaltma + forma renkleri (ad küçük harf, Türkçe yerel ayarla)
const KNOWN = {
  'galatasaray': ['GS', '#a90432', '#fdb912'], 'fenerbahçe': ['FB', '#163962', '#ffed00'],
  'beşiktaş': ['BJK', '#111111', '#ffffff'], 'trabzonspor': ['TS', '#6d1a2f', '#43a1d5'],
  'istanbul başakşehir': ['İBFK', '#f26522', '#1a2d5a'], 'başakşehir': ['İBFK', '#f26522', '#1a2d5a'],
  'samsunspor': ['SAM', '#e30613', '#ffffff'], 'göztepe': ['GÖZ', '#f6c100', '#d50000'],
  'eyüpspor': ['EYP', '#6a1b9a', '#fdd835'], 'kasımpaşa': ['KSP', '#1d3c87', '#ffffff'],
  'kocaelispor': ['KOC', '#00843d', '#111111'], 'konyaspor': ['KON', '#00843d', '#ffffff'],
  'alanyaspor': ['ALN', '#f37021', '#00843d'], 'antalyaspor': ['ANT', '#e30613', '#ffffff'],
  'gaziantep': ['GFK', '#d71920', '#111111'], 'gaziantep fk': ['GFK', '#d71920', '#111111'],
  'kayserispor': ['KAY', '#fdd100', '#e30613'], 'rizespor': ['RİZ', '#00843d', '#1d4ea0'],
  'çaykur rizespor': ['RİZ', '#00843d', '#1d4ea0'], 'gençlerbirliği': ['GB', '#e30613', '#111111'],
  'fatih karagümrük': ['FKG', '#b71c1c', '#111111'], 'karagümrük': ['FKG', '#b71c1c', '#111111'],
  'çorum': ['ÇOR', '#d71920', '#111111'], 'çorum fk': ['ÇOR', '#d71920', '#111111'],
  'amed': ['AMD', '#00843d', '#d71920'], 'amedspor': ['AMD', '#00843d', '#d71920'],
  'erzurumspor': ['ERZ', '#1d4ea0', '#ffffff'], 'sivasspor': ['SVS', '#e30613', '#ffffff'],
  'hatayspor': ['HTY', '#7a1f2b', '#ffffff'], 'bodrumspor': ['BOD', '#00843d', '#ffffff'],
  'adana demirspor': ['ADS', '#1d4ea0', '#5bc0eb'], 'ankaragücü': ['AGÜ', '#1d3c87', '#fdd835'],
  'pendikspor': ['PEN', '#e30613', '#ffffff'], 'bandırmaspor': ['BAN', '#e30613', '#1d4ea0'],
  'iğdır': ['IĞD', '#1d4ea0', '#e30613'], 'esenler erokspor': ['ERO', '#f37021', '#111111']
};
const PALETTE = ['#1d4ea0', '#e30613', '#00843d', '#6a1b9a', '#f37021', '#0f766e', '#b45309', '#be185d'];

const FINISHED = new Set(['FT', 'AET', 'PEN', 'AP', 'Match Finished']);
const safeUrl = u => (typeof u === 'string' && /^https:\/\/[\w.-]+\.thesportsdb\.com\//.test(u) ? u : null);

async function getJson(url) {
  for (let i = 0; i < 4; i++) {
    let r;
    try { r = await fetch(url, { signal: AbortSignal.timeout(20000) }); }
    catch (e) {
      const c = e.cause?.code || '';
      if (/CERT|SELF_SIGNED|UNABLE_TO/.test(c)) throw new Error(`SSL sertifika hatası (${c}). Sunucuyu "node --use-system-ca server.js" ile başlatın.`);
      if (i === 3) throw new Error('Fikstür kaynağına bağlanılamadı: ' + (c || e.message));
      await sleep(10000); continue;
    }
    if (r.status === 429 || r.status >= 500) { syncState.progress = 'API istek sınırı, 65 sn bekleniyor…'; await sleep(65000); continue; }
    if (!r.ok) throw new Error('Fikstür kaynağı HTTP ' + r.status);
    const t = await r.text();
    try { return JSON.parse(t); } catch { await sleep(65000); }
  }
  throw new Error('Fikstür kaynağı yanıt vermiyor (istek sınırı).');
}

function upsertTeam(extId, name, badge) {
  const t = db.prepare('SELECT id, badge FROM teams WHERE ext_id = ?').get(String(extId));
  const b = safeUrl(badge);
  if (t) { if (b && b !== t.badge) db.prepare('UPDATE teams SET badge = ? WHERE id = ?').run(b, t.id); return t.id; }
  const k = KNOWN[name.toLocaleLowerCase('tr')];
  const n = db.prepare('SELECT COUNT(*) c FROM teams').get().c;
  const [short, c1, c2] = k || [name.replace(/\s+/g, '').slice(0, 3).toLocaleUpperCase('tr'), PALETTE[n % PALETTE.length], '#ffffff'];
  return Number(db.prepare('INSERT INTO teams(name, short, color, color2, ext_id, badge) VALUES(?,?,?,?,?,?)')
    .run(name, short, c1, c2, String(extId), b).lastInsertRowid);
}

/** Yerel (örnek) fikstürü kaldırır — gerçek veri ilk kez geldiğinde bir kez çalışır. */
function dropLocalFixtures() {
  const n = db.prepare('SELECT COUNT(*) c FROM matches WHERE ext_id IS NULL').get().c;
  const t = db.prepare('SELECT COUNT(*) c FROM teams WHERE ext_id IS NULL').get().c;
  if (!n && !t) return;
  tx(() => {
    db.exec('DELETE FROM matches WHERE ext_id IS NULL');
    db.exec('UPDATE users SET fav_team_id = NULL WHERE fav_team_id IN (SELECT id FROM teams WHERE ext_id IS NULL)');
    db.exec('UPDATE season_bets SET champion_id = NULL WHERE champion_id IN (SELECT id FROM teams WHERE ext_id IS NULL)');
    db.exec('DELETE FROM teams WHERE ext_id IS NULL');
    setSetting('result_champion', '');
  });
  console.log(`Örnek fikstür kaldırıldı (${n} maç, ${t} takım); gerçek fikstür yükleniyor.`);
}

function applyEvents(events) {
  let changes = 0;
  tx(() => {
    const getM = db.prepare('SELECT * FROM matches WHERE ext_id = ?');
    for (const e of events) {
      if (!e.idEvent || !e.intRound || !e.strTimestamp || !e.idHomeTeam || !e.idAwayTeam) continue;
      const h = upsertTeam(e.idHomeTeam, e.strHomeTeam, e.strHomeTeamBadge);
      const a = upsertTeam(e.idAwayTeam, e.strAwayTeam, e.strAwayTeamBadge);
      const ts = Date.parse(/Z|[+-]\d\d:?\d\d$/.test(e.strTimestamp) ? e.strTimestamp : e.strTimestamp + 'Z');
      if (Number.isNaN(ts)) continue;
      const kickoff = new Date(ts).toISOString();
      const fin = FINISHED.has(e.strStatus) && e.intHomeScore != null && e.intAwayScore != null;
      const status = e.strPostponed === 'yes' ? 'PST' : (e.strStatus || 'NS').slice(0, 20);
      const venue = (e.strVenue || '').slice(0, 80) || null;
      const week = Number(e.intRound);
      const ex = getM.get(String(e.idEvent));
      if (!ex) {
        db.prepare(`INSERT INTO matches(week, home_id, away_id, kickoff, home_score, away_score, status, venue, ext_id)
          VALUES(?,?,?,?,?,?,?,?,?)`).run(week, h, a, kickoff, fin ? Number(e.intHomeScore) : null, fin ? Number(e.intAwayScore) : null, status, venue, String(e.idEvent));
        changes++;
        continue;
      }
      if (ex.week !== week || ex.home_id !== h || ex.away_id !== a || ex.kickoff !== kickoff || ex.status !== status || ex.venue !== venue) {
        db.prepare('UPDATE matches SET week = ?, home_id = ?, away_id = ?, kickoff = ?, status = ?, venue = ? WHERE id = ?')
          .run(week, h, a, kickoff, status, venue, ex.id);
        changes++;
      }
      if (fin && (ex.home_score !== Number(e.intHomeScore) || ex.away_score !== Number(e.intAwayScore))) {
        db.prepare('UPDATE matches SET home_score = ?, away_score = ? WHERE id = ?').run(Number(e.intHomeScore), Number(e.intAwayScore), ex.id);
        recalcMatch(ex.id);
        changes++;
      }
    }
  });
  return changes;
}

const roundUrl = r => `${BASE}/eventsround.php?id=${LEAGUE}&r=${r}&s=${seasonName()}`;

async function run(mode, fn) {
  if (syncState.running) return false;
  Object.assign(syncState, { running: true, mode, lastError: null, lastChanges: 0 });
  try { await fn(); }
  catch (e) { syncState.lastError = e.message; console.error('Fikstür eşitleme hatası:', e.message); }
  finally { Object.assign(syncState, { running: false, progress: '', lastRun: new Date().toISOString() }); }
  return true;
}

export const fullSync = () => run('full', async () => {
  let got = false, lastRound = 0;
  for (let r = 1; r <= 50; r++) {
    syncState.progress = `${r}. hafta alınıyor…`;
    const ev = (await getJson(roundUrl(r))).events || [];
    if (!ev.length) { if (got && r > lastRound + 1) break; if (!got && r >= 3) break; await sleep(PACE); continue; }
    if (!got) { dropLocalFixtures(); got = true; }
    lastRound = r;
    syncState.lastChanges += applyEvents(ev);
    await sleep(PACE);
  }
  if (!got) throw new Error(`${seasonName()} sezonu için fikstür bulunamadı.`);
  setSetting('sync_last_full', new Date().toISOString());
  const s = getSettings();
  if (!s.season_lock) {
    const k = db.prepare('SELECT MIN(kickoff) k FROM matches WHERE week = ?').get(Math.floor(lastRound / 2) + 1)?.k;
    if (k) setSetting('season_lock', k);
  }
  if (!s.season_name || s.season_name === '2026-27') setSetting('season_name', seasonName());
  console.log(`Fikstür eşitlendi: ${lastRound} hafta, ${syncState.lastChanges} değişiklik.`);
});

/** Güncel ve yakın haftaları yeniler (sonuçlar, saat değişiklikleri). */
export const quickSync = () => run('quick', async () => {
  const now = Date.now(), iso = ms => new Date(ms).toISOString();
  const weeks = db.prepare(`SELECT DISTINCT week FROM matches WHERE
      (kickoff BETWEEN ? AND ?) OR (home_score IS NULL AND kickoff BETWEEN ? AND ?)
      ORDER BY week LIMIT 4`).all(iso(now - 3 * 864e5), iso(now + 2 * 864e5), iso(now - 14 * 864e5), iso(now)).map(r => r.week);
  for (const w of weeks) {
    syncState.progress = `${w}. hafta yenileniyor…`;
    syncState.lastChanges += applyEvents((await getJson(roundUrl(w))).events || []);
    await sleep(PACE);
  }
});

export function startSync() {
  if (process.env.SYNC === '0') { console.log('Fikstür eşitleme kapalı (SYNC=0).'); return; }
  const due = () => {
    const last = getSettings().sync_last_full;
    const hasExt = db.prepare('SELECT COUNT(*) c FROM matches WHERE ext_id IS NOT NULL').get().c;
    return !hasExt || !last || Date.now() - Date.parse(last) > 24 * 36e5;
  };
  const tick = () => (due() ? fullSync() : quickSync());
  tick();
  setInterval(tick, (Number(process.env.SYNC_INTERVAL_MIN) || 10) * 6e4).unref();
}
