// Canlı skorlar: ESPN'in herkese açık skor tablosu (anahtar gerekmez).
// Oynanan maç varken dakikada bir yoklanır; canlı skor bellekte tutulur (veritabanına yazılmaz),
// maç bitince son skor veritabanına yazılır ve puanlar hemen hesaplanır.
// TheSportsDB (sync.js) yine resmi kaynak: farklı bir sonuç gelirse onunki geçerli olur.
import { db, tx } from './db.js';
import { recalcMatch } from './scoring.js';

const URL_ = 'https://site.api.espn.com/apis/site/v2/sports/soccer/' + (process.env.LIVE_LEAGUE || 'tur.1') + '/scoreboard';
const INTERVAL = (Number(process.env.LIVE_INTERVAL_SEC) || 60) * 1000;

/** matchId → { home, away, minute, ht, updated } */
export const liveScores = new Map();
export const liveState = { lastPoll: null, lastError: null, matched: 0 };

// Ad eşleştirme: Türkçe harfleri sadeleştir, kulüp eklerini at
const GENERIC = new Set(['fk', 'sk', 'sfk', 'jk', 'as', 'spor', 'kulubu', 'futbol', 'istanbul', 'caykur', 'fatih', 'esenler', 'bb', 'belediyespor']);
const norm = s => String(s || '').toLocaleLowerCase('tr')
  .replace(/[çğıöşüâî]/g, c => ({ ç: 'c', ğ: 'g', ı: 'i', ö: 'o', ş: 's', ü: 'u', â: 'a', î: 'i' }[c]))
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9 ]/g, ' ');
const tokens = s => norm(s).split(/\s+/).map(t => t.replace(/spor$/, '')).filter(t => t.length > 2 && !GENERIC.has(t));
function sameTeam(a, b) {
  const x = tokens(a), y = tokens(b);
  return x.some(p => y.some(q => p === q || (p.length >= 4 && q.length >= 4 && (p.startsWith(q) || q.startsWith(p)))));
}

const ymd = ms => new Date(ms).toISOString().slice(0, 10).replace(/-/g, '');

async function poll() {
  const now = Date.now();
  // Başlamış ya da 10 dk içinde başlayacak, sonucu girilmemiş maçlar (en çok 3 saat geriye)
  const due = db.prepare(`SELECT m.id, m.kickoff, h.name home_name, a.name away_name FROM matches m
    JOIN teams h ON h.id = m.home_id JOIN teams a ON a.id = m.away_id
    WHERE m.home_score IS NULL AND m.status NOT IN ('PST', 'CANC') AND m.kickoff BETWEEN ? AND ?`)
    .all(new Date(now - 3 * 36e5).toISOString(), new Date(now + 10 * 6e4).toISOString());
  for (const id of liveScores.keys()) if (!due.some(m => m.id === id)) liveScores.delete(id);
  if (!due.length) return;

  const events = [];
  for (const day of new Set(due.map(m => ymd(Date.parse(m.kickoff))))) {
    const r = await fetch(`${URL_}?dates=${day}`, { signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error('Canlı skor kaynağı HTTP ' + r.status);
    events.push(...((await r.json()).events || []));
  }

  let matched = 0;
  const finals = [];
  for (const m of due) {
    const ko = Date.parse(m.kickoff);
    const e = events.find(e => {
      const c = e.competitions?.[0]?.competitors || [];
      const h = c.find(x => x.homeAway === 'home'), a = c.find(x => x.homeAway === 'away');
      return h && a && Math.abs(Date.parse(e.date) - ko) < 6 * 36e5
        && sameTeam(h.team?.displayName, m.home_name) && sameTeam(a.team?.displayName, m.away_name);
    });
    if (!e) continue;
    matched++;
    const c = e.competitions[0].competitors;
    const hs = Number(c.find(x => x.homeAway === 'home').score), as = Number(c.find(x => x.homeAway === 'away').score);
    const st = e.status?.type || {};
    if (!Number.isInteger(hs) || !Number.isInteger(as)) continue;
    if (st.state === 'in') {
      liveScores.set(m.id, { home: hs, away: as, minute: e.status.displayClock || '', ht: st.name === 'STATUS_HALFTIME', updated: new Date().toISOString() });
    } else if (st.state === 'post' && st.completed && /FULL_TIME|FINAL/.test(st.name || '')) {
      finals.push([m.id, hs, as]);
    } else {
      liveScores.delete(m.id);
    }
  }
  if (finals.length) {
    tx(() => {
      for (const [id, h, a] of finals) {
        db.prepare("UPDATE matches SET home_score = ?, away_score = ?, status = 'FT' WHERE id = ? AND home_score IS NULL").run(h, a, id);
        recalcMatch(id);
        liveScores.delete(id);
      }
    });
    console.log(`Canlı skor: ${finals.length} maç bitti, puanlar hesaplandı.`);
  }
  liveState.matched = matched;
}

export function startLive() {
  if (process.env.LIVE === '0' || process.env.SYNC === '0') { console.log('Canlı skor kapalı.'); return; }
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try { await poll(); liveState.lastError = null; }
    catch (e) { liveState.lastError = e.cause?.code || e.message; }
    finally { busy = false; liveState.lastPoll = new Date().toISOString(); }
  };
  tick();
  setInterval(tick, INTERVAL).unref();
}
