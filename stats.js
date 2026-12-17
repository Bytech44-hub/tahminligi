import { db } from './db.js';

/** Sonuçlanan maçlardan gerçek lig puan durumu (form dahil). */
export function teamTable() {
  const map = new Map();
  for (const t of db.prepare('SELECT * FROM teams').all()) {
    map.set(t.id, { id: t.id, name: t.name, short: t.short, color: t.color, color2: t.color2, badge: t.badge,
      p: 0, w: 0, d: 0, l: 0, gf: 0, ga: 0, pts: 0, form: [] });
  }
  const ms = db.prepare('SELECT * FROM matches WHERE home_score IS NOT NULL ORDER BY kickoff').all();
  for (const m of ms) {
    const h = map.get(m.home_id), a = map.get(m.away_id);
    if (!h || !a) continue;
    h.p++; a.p++;
    h.gf += m.home_score; h.ga += m.away_score;
    a.gf += m.away_score; a.ga += m.home_score;
    if (m.home_score > m.away_score) { h.w++; a.l++; h.pts += 3; h.form.push('G'); a.form.push('M'); }
    else if (m.home_score < m.away_score) { a.w++; h.l++; a.pts += 3; a.form.push('G'); h.form.push('M'); }
    else { h.d++; a.d++; h.pts++; a.pts++; h.form.push('B'); a.form.push('B'); }
  }
  for (const t of map.values()) t.form = t.form.slice(-5);
  return map;
}

export function sortedTable(map) {
  return [...map.values()].sort((x, y) =>
    y.pts - x.pts || (y.gf - y.ga) - (x.gf - x.ga) || y.gf - x.gf || x.name.localeCompare(y.name, 'tr'));
}

const fact = n => (n <= 1 ? 1 : n * fact(n - 1));
const pois = (k, l) => Math.exp(-l) * l ** k / fact(k);

/** Poisson modeliyle beklenen gol, en olası skor ve 1/X/2 olasılıkları. */
export function suggestScore(map, hid, aid) {
  const h = map.get(hid), a = map.get(aid);
  let goals = 0, games = 0;
  for (const t of map.values()) { goals += t.gf; games += t.p; }
  const avg = games ? goals / games : 1.35;
  if (!h || !a || h.p < 2 || a.p < 2) return null;
  const xh = Math.max(0.2, avg * ((h.gf / h.p) / avg) * ((a.ga / a.p) / avg) * 1.12);
  const xa = Math.max(0.2, avg * ((a.gf / a.p) / avg) * ((h.ga / h.p) / avg) * 0.88);
  let best = { p: -1 }, ph = 0, pd = 0, pa = 0;
  for (let i = 0; i <= 7; i++) for (let j = 0; j <= 7; j++) {
    const p = pois(i, xh) * pois(j, xa);
    if (i > j) ph += p; else if (i === j) pd += p; else pa += p;
    if (p > best.p) best = { p, i, j };
  }
  const tot = ph + pd + pa;
  return {
    home: best.i, away: best.j,
    xh: +xh.toFixed(2), xa: +xa.toFixed(2),
    p: { h: Math.round(ph / tot * 100), d: Math.round(pd / tot * 100), a: Math.round(pa / tot * 100) }
  };
}
