import { db, getSettings, tx } from './db.js';

export const outcome = (h, a) => Math.sign(h - a);

export function basePoints(p, r, s) {
  if (p.home === r.home && p.away === r.away) return { pts: s.exact, kind: 'exact' };
  if (p.home - p.away === r.home - r.away) return { pts: s.diff, kind: 'diff' };
  if (outcome(p.home, p.away) === outcome(r.home, r.away)) return { pts: s.result, kind: 'result' };
  return { pts: 0, kind: 'miss' };
}

/** Bir maçın tüm tahminlerini yeniden puanlar. */
export function recalcMatch(id, s = getSettings()) {
  const m = db.prepare('SELECT * FROM matches WHERE id = ?').get(id);
  if (!m) return;
  if (m.home_score === null) {
    db.prepare('UPDATE predictions SET points = NULL, kind = NULL, surprise = 0 WHERE match_id = ?').run(id);
    return;
  }
  const preds = db.prepare('SELECT id, home, away, joker FROM predictions WHERE match_id = ?').all(id);
  const ro = outcome(m.home_score, m.away_score);
  const same = preds.filter(p => outcome(p.home, p.away) === ro).length;
  // Sürpriz bonusu: sonucu bilenler tahmin yapanların %X'inden azsa (en az 5 tahmin)
  const surpriseOn = preds.length >= 5 && (same / preds.length) * 100 < s.surprise_pct;
  const upd = db.prepare('UPDATE predictions SET points = ?, kind = ?, surprise = ? WHERE id = ?');
  for (const p of preds) {
    const b = basePoints(p, { home: m.home_score, away: m.away_score }, s);
    const sur = surpriseOn && b.pts > 0 ? 1 : 0;
    let pts = b.pts + (sur ? s.surprise : 0);
    if (p.joker) pts *= 2;
    upd.run(pts, b.kind, sur, p.id);
  }
}

export function recalcAll() {
  const s = getSettings();
  tx(() => {
    for (const { id } of db.prepare('SELECT id FROM matches').all()) recalcMatch(id, s);
  });
}

const norm = v => String(v || '').toLocaleLowerCase('tr').replace(/\s+/g, ' ').trim();

export function seasonPoints(bet, s) {
  if (!bet) return 0;
  let pts = 0;
  if (s.result_champion && Number(bet.champion_id) === Number(s.result_champion)) pts += s.season_champion;
  if (s.result_topscorer && bet.top_scorer && norm(bet.top_scorer) === norm(s.result_topscorer)) pts += s.season_topscorer;
  return pts;
}
