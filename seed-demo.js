// Demo verisi: örnek kullanıcılar, (gerçek sonuçlara göre) tahminler, ligler, yorumlar.
// Maç sonuçlarına dokunmaz. DİKKAT: Mevcut kullanıcıları ve tahminleri SİLER.
// Önce "npm start" ile fikstürün eşitlenmiş olması gerekir.
import { db, tx } from './db.js';
import { hashPw, PALETTE } from './auth.js';
import { recalcAll } from './scoring.js';
import { teamTable } from './stats.js';
import { cloudEnabled } from './cloud.js';

if (cloudEnabled) { console.error('Demo verisi yayındaki veritabanına yüklenemez.'); process.exit(1); }

if (!db.prepare('SELECT COUNT(*) c FROM matches').get().c) {
  console.error('Fikstür boş. Önce "npm start" ile sunucuyu açıp fikstürün yüklenmesini bekleyin.');
  process.exit(1);
}

let seed = 20262027;
const rnd = () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const poisson = l => { let k = 0, p = 1; const L = Math.exp(-l); do { k++; p *= rnd(); } while (p > L); return k - 1; };
const pick = a => a[Math.floor(rnd() * a.length)];

const NAMES = [
  ['yonetici', 'Yönetici', 1], ['ahmet', 'Ahmet Yılmaz'], ['elif', 'Elif Kaya'], ['mert', 'Mert Demir'], ['zeynep', 'Zeynep Arslan'],
  ['burak', 'Burak Tekin'], ['ceren', 'Ceren Şahin'], ['emre', 'Emre Bulut'], ['selin', 'Selin Öztürk'], ['kaan', 'Kaan Güneş'],
  ['deniz', 'Deniz Çelik'], ['oguz', 'Oğuz Erdem'], ['buse', 'Buse Nalbant'], ['hakan', 'Hakan Polat'], ['irem', 'İrem Uslu']
];
const SCORERS = ['Victor Osimhen', 'Youssef En-Nesyri', 'Ciro Immobile', 'Paul Onuachu', 'Mauro Icardi', 'Edin Džeko'];

const now = new Date().toISOString();
tx(() => {
  for (const t of ['comments', 'league_members', 'leagues', 'season_bets', 'predictions', 'sessions', 'users']) db.exec(`DELETE FROM ${t}`);

  // Takım güçleri: gerçek puan durumundan (maç başı puan)
  const table = [...teamTable().values()];
  const teams = table.map(t => ({ id: t.id, str: 0.7 + (t.p ? t.pts / t.p : 1.4) / 3 }))
    .sort((a, b) => b.str - a.str);
  const str = new Map(teams.map(t => [t.id, t.str]));

  const { salt, hash } = hashPw('demo1234');
  const insU = db.prepare('INSERT INTO users(username, display_name, pass_hash, salt, is_admin, color, fav_team_id) VALUES(?,?,?,?,?,?,?)');
  const users = NAMES.map(([u, d, admin], i) => ({
    id: Number(insU.run(u, d, hash, salt, admin ? 1 : 0, PALETTE[i % PALETTE.length], pick(teams).id).lastInsertRowid),
    skill: 0.25 + rnd() * 0.5, part: 0.8 + rnd() * 0.2
  }));

  const insP = db.prepare('INSERT INTO predictions(user_id, match_id, home, away, joker) VALUES(?,?,?,?,?)');
  const cw = db.prepare('SELECT week FROM matches WHERE kickoff > ? ORDER BY kickoff LIMIT 1').get(now)?.week ?? 99;
  const byWeek = new Map();
  for (const m of db.prepare('SELECT * FROM matches WHERE week <= ? ORDER BY kickoff').all(cw)) {
    if (!byWeek.has(m.week)) byWeek.set(m.week, []);
    byWeek.get(m.week).push(m);
  }
  for (const u of users) {
    for (const [week, ms] of byWeek) {
      const upcoming = week === cw;
      if (rnd() > (upcoming ? 0.5 : u.part)) continue;
      const jokerIdx = Math.floor(rnd() * ms.length);
      ms.forEach((m, i) => {
        let h, a;
        if (m.home_score !== null && rnd() < u.skill) {
          if (rnd() < 0.35) { h = m.home_score; a = m.away_score; }
          else { const d = Math.sign(m.home_score - m.away_score); h = poisson(1.3); a = poisson(1.0);
            if (Math.sign(h - a) !== d) { if (d > 0) h = a + 1; else if (d < 0) a = h + 1; else a = h; } }
        } else {
          const sh = str.get(m.home_id), sa = str.get(m.away_id);
          h = poisson(1.3 * sh / sa); a = poisson(1.0 * sa / sh);
        }
        insP.run(u.id, m.id, Math.min(h, 9), Math.min(a, 9), i === jokerIdx ? 1 : 0);
      });
    }
  }

  const insL = db.prepare('INSERT INTO leagues(name, code, owner_id) VALUES(?,?,?)');
  const insLM = db.prepare('INSERT INTO league_members(league_id, user_id) VALUES(?,?)');
  const l1 = Number(insL.run('Ofis Ligi', 'OFIS26', users[0].id).lastInsertRowid);
  users.slice(0, 8).forEach(u => insLM.run(l1, u.id));
  const l2 = Number(insL.run('Mahalle Kupası', 'MAHA26', users[3].id).lastInsertRowid);
  [0, 3, 5, 7, 9, 11, 13].forEach(i => insLM.run(l2, users[i].id));

  const insS = db.prepare('INSERT INTO season_bets(user_id, champion_id, top_scorer) VALUES(?,?,?)');
  users.forEach(u => { if (rnd() < 0.85) insS.run(u.id, teams[Math.floor(rnd() * 4)].id, pick(SCORERS)); });

  const insC = db.prepare("INSERT INTO comments(match_id, user_id, body, created_at) VALUES(?,?,?,datetime('now', ?))");
  const lines = ['Bu maç kesin gollü geçer.', 'Deplasman ekibi formda, sürpriz olabilir.', 'Jokerimi buraya bastım!', 'Beraberlik kokuyor.',
    'Hakem kararları çok tartışılır bu maçta.', 'Ev sahibi son 5 maçtır kaybetmiyor.', 'Tam skoru tutturdum, iyi geceler :)'];
  const recentIds = db.prepare('SELECT id FROM matches WHERE week IN (?, ?) ORDER BY kickoff').all(cw - 1, cw).map(r => r.id);
  for (const id of recentIds) for (let k = 0; k < 1 + Math.floor(rnd() * 3); k++)
    insC.run(id, pick(users).id, pick(lines), `-${Math.floor(rnd() * 3000)} minutes`);
});
recalcAll();

const n = db.prepare('SELECT COUNT(*) c FROM predictions').get().c;
console.log(`Demo hazır: ${NAMES.length} kullanıcı, ${n} tahmin. Giriş: yonetici / demo1234 (yönetici) veya ahmet / demo1234`);
