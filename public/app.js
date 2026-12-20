// TahminLigi — istemci (tek sayfa uygulama, bağımlılıksız)
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
let view = $('#view');
const TZ = 'Europe/Istanbul';
let ME = null;
let timers = [];

// ---------- yardımcılar ----------
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
async function api(url, { method = 'GET', body } = {}) {
  const r = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const d = await r.json().catch(() => ({}));
  if (r.status === 401 && ME && !url.includes('/login')) { ME = null; renderChrome(); location.hash = '#/giris'; }
  if (!r.ok) throw new Error(d.error || 'Bir hata oluştu.');
  return d;
}
function toast(msg, type = 'ok') {
  const el = document.createElement('div');
  el.className = 't ' + type; el.textContent = msg;
  $('#toast').append(el); setTimeout(() => el.remove(), 3200);
}
const fmt = (iso, o) => new Date(iso).toLocaleString('tr-TR', { timeZone: TZ, ...o });
const fmtDT = iso => fmt(iso, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const fmtDay = iso => fmt(iso, { weekday: 'long', day: 'numeric', month: 'long' });
const fmtTime = iso => fmt(iso, { hour: '2-digit', minute: '2-digit' });
const fmtAgo = sqlUtc => {
  const s = (Date.now() - Date.parse(sqlUtc.replace(' ', 'T') + 'Z')) / 1000;
  if (s < 60) return 'az önce'; if (s < 3600) return Math.floor(s / 60) + ' dk önce';
  if (s < 86400) return Math.floor(s / 3600) + ' sa önce'; return Math.floor(s / 86400) + ' gün önce';
};
const MONTHS = ['Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran', 'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık'];
const fmtMonth = ym => { const [y, m] = ym.split('-'); return `${MONTHS[+m - 1]} ${y}`; };
function countdown(iso) {
  const ms = Date.parse(iso) - Date.now();
  if (ms <= 0) return 'Kilitlendi';
  const d = Math.floor(ms / 864e5), h = Math.floor(ms % 864e5 / 36e5), m = Math.floor(ms % 36e5 / 6e4);
  return d ? `${d}g ${h}sa` : h ? `${h}sa ${m}dk` : `${m}dk`;
}
const initials = n => String(n).split(/\s+/).filter(Boolean).map(x => x[0]).join('').slice(0, 2).toLocaleUpperCase('tr');
const av = (u, cls = '') => `<span class="av ${cls}" style="background:${esc(u.color)}">${esc(initials(u.display_name))}</span>`;
const userLink = u => `<span class="uc">${av(u)}<a href="#/profil/${u.id}">${esc(u.display_name)}</a></span>`;
const tb = (short, c1, c2, size = '', badge = null) => `<span class="tb ${size} ${badge ? 'img' : ''}" style="--c1:${esc(c1)};--c2:${esc(c2)}">${badge
  ? `<img src="${esc(badge)}/tiny" alt="" loading="lazy" onerror="this.parentNode.classList.remove('img');this.remove()">` : ''}<b>${esc(short)}</b></span>`;
const tbT = (t, size) => tb(t.short, t.color, t.color2, size, t.badge);
const tbH = (m, size) => tb(m.home_short, m.home_c1, m.home_c2, size, m.home_badge);
const tbA = (m, size) => tb(m.away_short, m.away_c1, m.away_c2, size, m.away_badge);
const LIVE = new Set(['1H', 'HT', '2H', 'ET', 'BT', 'P', 'LIVE']);
const liveMin = l => l.ht ? 'Devre arası' : `CANLI ${esc(l.minute)}`;
const awaitingLive = m => m.home_score == null && !m.live && m.status !== 'PST' && Date.now() >= Date.parse(m.kickoff) - 6e4 && Date.now() < Date.parse(m.kickoff) + 3 * 36e5;
const statusChip = m => (awaitingLive(m) ? '<span data-live hidden></span>' : '') + (m.live ? `<span class="chip onair"><i></i>${liveMin(m.live)}</span>`
  : m.status === 'PST' ? '<span class="chip" style="color:var(--amber)">Ertelendi</span>'
  : m.status === 'CANC' ? '<span class="chip" style="color:var(--red)">İptal</span>'
  : LIVE.has(m.status) && !m.finished ? `<span class="chip live">${m.status === 'HT' ? 'Devre arası' : 'Canlı'}</span>` : '');
const KIND = { exact: 'Tam skor', diff: 'Gol farkı', result: 'Sonuç', miss: 'Bilemedi' };
// Canlı maçta tahminin şu anki puanı (maç bitince kesinleşir)
const liveChip = p => p && p.live ? `<span class="chip k-${p.live.kind} lp" title="Maç şu an böyle biterse (sürpriz bonusu hariç)">Şu an ${p.live.points > 0 ? '+' : ''}${p.live.points}</span>` : '';
const ptsChip = p => p && p.points == null && p.live ? liveChip(p) : p && p.points != null
  ? `<span class="chip k-${p.kind}" title="${KIND[p.kind]}${p.surprise ? ' + sürpriz bonusu' : ''}${p.joker ? ' · joker ×2' : ''}">${KIND[p.kind]} ${p.points > 0 ? '+' : ''}${p.points}${p.joker ? ' ×2' : ''}${p.surprise ? ' ★' : ''}</span>` : '';
const formDots = f => `<span class="form-dots">${(f || []).map(x => `<i class="${x}" title="${{ G: 'Galibiyet', B: 'Beraberlik', M: 'Mağlubiyet' }[x]}">${x}</i>`).join('')}</span>`;
const scoreTxt = m => (m.live || awaitingLive(m) ? '<span data-live hidden></span>' : '') + (m.home_score != null ? `${m.home_score} - ${m.away_score}` : m.live ? `<span class="lsc">${m.live.home} - ${m.live.away}</span>` : fmtTime(m.kickoff));
const moveTxt = mv => mv == null ? '<span class="mv eq">yeni</span>' : mv > 0 ? `<span class="mv up">▲${mv}</span>` : mv < 0 ? `<span class="mv dn">▼${-mv}</span>` : '<span class="mv eq">–</span>';
function distBar(d) {
  if (!d || !d.total || d.home == null) return '';
  const p = x => Math.round(x / d.total * 100);
  return `<div class="dist"><i class="h" style="width:${p(d.home)}%"></i><i class="d" style="width:${p(d.draw)}%"></i><i class="a" style="width:${p(d.away)}%"></i></div>
    <div class="dist-l"><span>1: %${p(d.home)}</span><span>X: %${p(d.draw)}</span><span>2: %${p(d.away)}</span></div>`;
}
const setTitle = t => { document.title = t ? `${t} · TahminLigi` : 'TahminLigi — Skor Tahmin Oyunu'; };

// ---------- iskelet ----------
const NAV = [['', 'Ana Sayfa'], ['tahmin', 'Tahminler'], ['puan', 'Sıralama'], ['lig-tablosu', 'Puan Durumu'], ['ligler', 'Özel Ligler'], ['sezon', 'Sezon Tahmini'], ['kurallar', 'Kurallar']];
function renderChrome() {
  const items = ME ? [...NAV, ...(ME.is_admin ? [['admin', 'Yönetim']] : [])] : [['kurallar', 'Kurallar']];
  $('#nav').innerHTML = items.map(([h, t]) => `<a href="#/${h}" data-r="${h}">${t}</a>`).join('');
  $('#userbox').innerHTML = ME
    ? `<a class="me" href="#/profil/${ME.id}">${av(ME)}<span class="n">${esc(ME.display_name)}</span></a><button class="icon-btn" id="logoutBtn" title="Çıkış" aria-label="Çıkış">⎋</button>`
    : `<a class="btn sm pri" href="#/giris">Giriş yap</a>`;
  $('#logoutBtn')?.addEventListener('click', async () => { await api('/api/logout', { method: 'POST' }); ME = null; renderChrome(); location.hash = '#/giris'; });
}
function applyTheme() { document.documentElement.dataset.theme = localStorage.getItem('theme') || 'dark'; }
$('#themeBtn').addEventListener('click', () => {
  localStorage.setItem('theme', document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'); applyTheme();
});
$('#menuBtn').addEventListener('click', () => document.body.classList.toggle('menu-open'));

const routes = { '': pHome, tahmin: pPredict, puan: pBoard, 'lig-tablosu': pStandings, ligler: pLeagues, lig: pLeague,
  profil: pProfile, mac: pMatch, sezon: pSeason, kurallar: pRules, admin: pAdmin, giris: pAuth };
let leaveGuard = null, lastHash = location.hash, suppress = false;
async function router() {
  timers.forEach(clearInterval); timers = [];
  const [r = '', ...args] = location.hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent);
  if (!ME && !['giris', 'kurallar'].includes(r)) { location.hash = '#/giris'; return; }
  $$('#nav a').forEach(a => a.classList.toggle('on', a.dataset.r === r));
  document.body.classList.remove('menu-open');
  const nv = view.cloneNode(false); view.replaceWith(nv); view = nv; // önceki sayfanın dinleyicilerini temizle
  view.innerHTML = '<div class="loading">Yükleniyor…</div>';
  try { await (routes[r] || pNotFound)(...args); window.scrollTo(0, 0); }
  catch (e) { view.innerHTML = `<div class="card err">${esc(e.message)}</div>`; }
  watchLive();
}

// Sayfada canlı (ya da az önce başlamış, sonucu gelmemiş) maç varsa sayfayı dakikada bir sessizce yenile
let liveTimer = null;
function watchLive() {
  clearInterval(liveTimer); liveTimer = null;
  if (/^#\/?admin/.test(location.hash) || !$('.onair, [data-live]', view)) return; // yönetimde yazılan sonuçlar silinmesin
  liveTimer = setInterval(async () => {
    if (document.hidden || (leaveGuard && leaveGuard()) || document.activeElement?.matches('input, textarea, select')) return;
    const [r = '', ...args] = location.hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent);
    const y = window.scrollY;
    timers.forEach(clearInterval); timers = [];
    const nv = view.cloneNode(true); // içerik kalır, eski dinleyiciler düşer
    view.replaceWith(nv); view = nv;
    try { await (routes[r] || pNotFound)(...args); window.scrollTo(0, y); } catch { /* bir sonraki turda tekrar dener */ }
    if (!$('.onair, [data-live]', view)) { clearInterval(liveTimer); liveTimer = null; }
  }, 60000);
}
window.addEventListener('hashchange', () => {
  if (suppress) { suppress = false; return; }
  if (leaveGuard && leaveGuard() && !confirm('Kaydedilmemiş tahminleriniz var. Sayfadan çıkılsın mı?')) {
    suppress = true; location.hash = lastHash; return;
  }
  leaveGuard = null; lastHash = location.hash; router();
});
window.addEventListener('beforeunload', e => { if (leaveGuard && leaveGuard()) { e.preventDefault(); e.returnValue = ''; } });

// ---------- Giriş / Kayıt ----------
async function pAuth(mode = 'giris') {
  if (ME) { location.hash = '#/'; return; }
  setTitle('Giriş');
  const reg = mode === 'kayit';
  view.innerHTML = `<div class="auth card">
    <div style="text-align:center"><div class="logo">TL</div><h1>Tahmin<span style="color:var(--ac)">Ligi</span></h1>
    <p class="sub">Maç skorlarını tahmin et, puan topla, arkadaşlarınla yarış.</p></div>
    <div class="tabs" style="width:100%;margin-bottom:16px"><a href="#/giris" class="${reg ? '' : 'on'}" style="flex:1;text-align:center">Giriş</a><a href="#/giris/kayit" class="${reg ? 'on' : ''}" style="flex:1;text-align:center">Kayıt ol</a></div>
    <form class="form" id="af">
      <label class="f">Kullanıcı adı<input type="text" name="username" autocomplete="username" required></label>
      ${reg ? '<label class="f">Görünen ad<input type="text" name="display_name" maxlength="30" placeholder="Örn. Ahmet Y."></label>' : ''}
      <label class="f">Şifre<input type="password" name="password" autocomplete="${reg ? 'new-password' : 'current-password'}" required></label>
      <button class="btn pri">${reg ? 'Hesap oluştur' : 'Giriş yap'}</button>
    </form>
    <p class="muted" style="font-size:13px;margin-top:14px">İlk kayıt olan kullanıcı otomatik olarak yönetici olur.</p></div>`;
  $('#af').addEventListener('submit', async e => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.target));
    try {
      ME = (await api(reg ? '/api/register' : '/api/login', { method: 'POST', body })).user;
      renderChrome(); toast(reg ? 'Hoş geldin!' : 'Giriş yapıldı'); location.hash = '#/';
    } catch (err) { toast(err.message, 'err'); }
  });
}

// ---------- Ana sayfa ----------
async function pHome() {
  setTitle('');
  const d = await api('/api/dashboard');
  const me = d.me;
  const done = d.open - d.missing;
  view.innerHTML = `
  ${d.missing ? `<div class="alert"><b>${d.missing} maç</b> için henüz tahmin yapmadın. İlk kilit: <b data-cd="${d.nextDeadline}">${countdown(d.nextDeadline)}</b>
     <a class="btn sm pri" style="margin-left:auto" href="#/tahmin/${d.week}">Tahmin yap</a></div>`
    : d.open ? `<div class="alert ok">Bu haftanın tüm açık maçları için tahminin hazır. Değiştirmek için maç başlangıcına kadar vaktin var.</div>` : ''}
  <div class="grid main-side">
    <div>
      <div class="card hero">
        <div class="row between">
          <div><div class="muted" style="font-weight:600">${d.week}. HAFTA</div>
            <div class="big">${d.open ? `${done}/${d.open} tahmin hazır` : 'Hafta oynanıyor'}</div>
            <div class="muted">${d.nextDeadline ? `Sıradaki maç: ${fmtDT(d.nextDeadline)}` : 'Açık maç yok'}</div></div>
          <a class="btn pri" href="#/tahmin/${d.week}">Tahminlere git →</a>
        </div>
      </div>
      <div class="stats" style="margin-top:16px">
        <div class="stat"><div class="l">Genel sıra</div><div class="v">${me ? me.rank + '.' : '–'}</div><div class="s">${d.players} oyuncu ${me?.move ? '· ' + moveTxt(me.move) : ''}</div></div>
        <div class="stat"><div class="l">Toplam puan</div><div class="v">${me?.pts ?? 0}</div><div class="s">${me?.played ?? 0} sonuçlanan tahmin</div></div>
        <div class="stat"><div class="l">Bu hafta</div><div class="v">${d.meWeek?.pts ?? 0}</div><div class="s">${d.meWeek ? d.meWeek.rank + '. sırada' : 'henüz puan yok'}</div></div>
        <div class="stat"><div class="l">Tam skor</div><div class="v">${me?.exact ?? 0}</div><div class="s">${me?.diff ?? 0} gol farkı · ${me?.res ?? 0} sonuç</div></div>
      </div>
      <div class="card" style="margin-top:16px">
        <div class="row between"><h2>${d.week}. hafta maçları</h2><a class="muted" href="#/tahmin/${d.week}">Tümü ›</a></div>
        ${d.matches.map(m => `<a class="mini-match" href="#/mac/${m.id}">
          <span class="h">${esc(m.home_name)} ${tbH(m, 'sm')}</span>
          <span class="sc">${scoreTxt(m)}</span>
          <span class="a">${tbA(m, 'sm')} ${esc(m.away_name)}
            <span style="margin-left:auto" class="muted">${m.my ? `Tahmin: <b>${m.my.home}-${m.my.away}</b>${m.my.joker ? ' <span class="chip" style="color:var(--gold)">J</span>' : ''}` : m.locked ? '–' : '<span style="color:var(--amber)">tahmin yok</span>'}</span>
            ${ptsChip(m.my)}</span></a>`).join('') || '<div class="empty">Maç yok</div>'}
      </div>
      <div class="card">
        <h2>Son sonuçlar</h2>
        ${d.recent.map(m => `<a class="mini-match" href="#/mac/${m.id}">
          <span class="h">${esc(m.home_name)} ${tbH(m, 'sm')}</span><span class="sc">${scoreTxt(m)}</span>
          <span class="a">${tbA(m, 'sm')} ${esc(m.away_name)} <span style="margin-left:auto">${m.my ? `<span class="muted">${m.my.home}-${m.my.away}</span> ${ptsChip(m.my)}` : ''}</span></span></a>`).join('') || '<div class="empty">Henüz sonuçlanan maç yok</div>'}
      </div>
    </div>
    <div>
      <div class="card">
        <div class="row between"><h2>Genel sıralama ${d.live ? '<span class="chip onair"><i></i>CANLI</span>' : ''}</h2><a class="muted" href="#/puan">Tümü ›</a></div>
        <div class="list">${d.top.map(r => `<div class="li"><span class="rk r${r.rank}">${r.rank}</span>${av(r)}
          <a class="grow" href="#/profil/${r.id}" ${r.id === ME.id ? 'style="color:var(--ac);font-weight:700"' : ''}>${esc(r.display_name)}</a>${mvOf(r, d.live)}<span class="pts">${r.pts}${livePts(r)}</span></div>`).join('') || '<div class="empty">Henüz puan yok</div>'}</div>
      </div>
      <div class="card">
        <h2>Haftanın birincileri</h2>
        <div class="list">${d.winners.map(w => `<div class="li"><span class="chip">${w.week}. hf</span><span class="grow">${w.users.map(u => `<a href="#/profil/${u.id}">${esc(u.display_name)}</a>`).join(', ')}</span><span class="pts">${w.pts}</span></div>`).join('') || '<div class="empty">Henüz tamamlanan hafta yok</div>'}</div>
      </div>
      <div class="card">
        <div class="row between"><h2>Özel liglerim</h2><a class="muted" href="#/ligler">Yönet ›</a></div>
        <div class="list">${d.leagues.map(l => `<a class="li" href="#/lig/${l.id}"><span class="grow"><b>${esc(l.name)}</b><br><span class="muted" style="font-size:13px">${l.members} üye · lider: ${esc(l.leader || '–')}</span></span><span class="chip">${l.rank ?? '–'}. sıra</span></a>`).join('') || '<div class="empty">Henüz bir lige katılmadın. <a href="#/ligler" style="color:var(--ac)">Lig kur ya da katıl</a></div>'}</div>
      </div>
    </div>
  </div>`;
  timers.push(setInterval(() => $$('[data-cd]').forEach(el => el.textContent = countdown(el.dataset.cd)), 30000));
}

// ---------- Tahminler ----------
async function pPredict(weekArg) {
  const d = await api('/api/weeks/' + (weekArg || 'current'));
  setTitle(`${d.week}. Hafta Tahminleri`);
  let joker = d.matches.find(m => m.my?.joker)?.id ?? null;
  const jokerLocked = joker && d.matches.find(m => m.id === joker).locked;
  const initialJoker = joker;
  const dirty = new Set();
  const byDay = [];
  for (const m of d.matches) {
    const day = fmtDay(m.kickoff);
    if (!byDay.length || byDay.at(-1).day !== day) byDay.push({ day, ms: [] });
    byDay.at(-1).ms.push(m);
  }
  const openCount = d.matches.filter(m => !m.locked).length;

  const card = m => {
    const s = m.suggest;
    const scoreUi = m.locked
      ? `<div class="locked-score">${m.my ? `${m.my.home} - ${m.my.away}` : '–'}</div>`
      : `<div class="score-in">${['home', 'away'].map((side, i) => `${i ? '<span class="sep">:</span>' : ''}<div class="step">
          <button type="button" data-st="${side}" data-d="1" aria-label="Artır">+</button>
          <input type="number" min="0" max="20" inputmode="numeric" data-s="${side}" value="${m.my ? m.my[side] : ''}" aria-label="${side === 'home' ? m.home_name : m.away_name} golü">
          <button type="button" data-st="${side}" data-d="-1" aria-label="Azalt">−</button></div>`).join('')}</div>`;
    return `<div class="mcard ${joker === m.id ? 'joker' : ''}" data-id="${m.id}">
      <div class="mtop"><span>${fmtTime(m.kickoff)} ${statusChip(m)} · ${m.finished ? `<b style="color:var(--tx)">MS ${m.home_score}-${m.away_score}</b>` : m.live ? `<b class="lsc">${m.live.home}-${m.live.away}</b>` : m.locked ? '<span class="chip lock">Kilitli</span>' : `<span class="chip live" data-cd="${m.kickoff}">${countdown(m.kickoff)}</span>`}</span>
        <a href="#/mac/${m.id}">${m.dist.total} tahmin · Detay ›</a></div>
      <div class="mrow">
        <div class="team">${tbH(m)}<span class="nm">${esc(m.home_name)}</span>${formDots(m.form.home)}</div>
        ${scoreUi}
        <div class="team">${tbA(m)}<span class="nm">${esc(m.away_name)}</span>${formDots(m.form.away)}</div>
      </div>
      <div class="mbot">
        <button class="jbtn ${joker === m.id ? 'on' : ''}" data-j="${m.id}" ${m.locked || jokerLocked ? 'disabled' : ''} title="Joker: bu maçtan alacağın puan 2 katına çıkar (haftada 1)">JOKER ×2</button>
        ${!m.locked && s ? `<button class="sugg" data-sg="${s.home}-${s.away}" title="Beklenen gol ${s.xh} - ${s.xa} (Poisson modeli)">İstatistik önerisi: ${s.home}-${s.away} · %${s.p.h}/%${s.p.d}/%${s.p.a}</button>` : ''}
        ${ptsChip(m.my)}
      </div>
      ${m.locked ? distBar(m.dist) : ''}
    </div>`;
  };

  view.innerHTML = `
    <div class="weekbar">
      <div><h1>${d.week}. Hafta</h1><div class="muted">${d.week === d.current ? 'Güncel hafta' : d.week < d.current ? 'Geçmiş hafta' : 'Gelecek hafta'}
        ${d.weekRank ? ` · Haftalık ${d.weekPoints} puan, ${d.weekRank}/${d.weekPlayers}. sıra` : ''}</div></div>
      <div class="row">
        <a class="btn sm" href="#/tahmin/${Math.max(1, d.week - 1)}" ${d.week <= 1 ? 'style="pointer-events:none;opacity:.4"' : ''}>‹ Önceki</a>
        <select id="wsel">${Array.from({ length: d.maxWeek }, (_, i) => `<option value="${i + 1}" ${i + 1 === d.week ? 'selected' : ''}>${i + 1}. Hafta${i + 1 === d.current ? ' (güncel)' : ''}</option>`).join('')}</select>
        <a class="btn sm" href="#/tahmin/${Math.min(d.maxWeek, d.week + 1)}" ${d.week >= d.maxWeek ? 'style="pointer-events:none;opacity:.4"' : ''}>Sonraki ›</a>
      </div>
    </div>
    ${byDay.map(g => `<div class="day">${g.day}</div><div class="mcards">${g.ms.map(card).join('')}</div>`).join('')}
    ${openCount ? `<div class="savebar">
      <div class="row"><button class="btn sm ghost" id="fillSug">Boşları öneriyle doldur</button><button class="btn sm ghost" id="fillRnd">Boşları rastgele doldur</button></div>
      <div class="row"><span class="muted" id="dirtyInfo">Değişiklik yok</span><button class="btn pri" id="saveBtn">Tahminleri kaydet</button></div>
    </div>` : ''}`;

  const cardOf = id => $(`.mcard[data-id="${id}"]`);
  const updateInfo = () => {
    const n = dirty.size + (joker !== initialJoker ? 1 : 0);
    const info = $('#dirtyInfo');
    if (info) info.textContent = n ? `${dirty.size} maç değişti${joker !== initialJoker ? ' · joker değişti' : ''}` : 'Değişiklik yok';
  };
  const markDirty = id => { dirty.add(id); cardOf(id).classList.add('dirty'); updateInfo(); };
  const setScore = (id, h, a) => {
    const c = cardOf(id);
    $('[data-s=home]', c).value = h; $('[data-s=away]', c).value = a; markDirty(id);
  };
  leaveGuard = () => dirty.size > 0 || joker !== initialJoker;

  view.addEventListener('input', e => { const c = e.target.closest('.mcard'); if (c && e.target.dataset.s) markDirty(+c.dataset.id); });
  view.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    const c = b.closest('.mcard');
    if (b.dataset.st) {
      const inp = $(`input[data-s=${b.dataset.st}]`, c);
      const other = $(`input[data-s=${b.dataset.st === 'home' ? 'away' : 'home'}]`, c);
      inp.value = Math.max(0, Math.min(20, (parseInt(inp.value) || 0) + +b.dataset.d));
      if (other.value === '') other.value = 0;
      markDirty(+c.dataset.id);
    } else if (b.dataset.sg) {
      const [h, a] = b.dataset.sg.split('-'); setScore(+c.dataset.id, h, a);
    } else if (b.dataset.j) {
      const id = +b.dataset.j;
      joker = joker === id ? null : id;
      $$('.mcard').forEach(x => { const on = +x.dataset.id === joker; x.classList.toggle('joker', on); $('.jbtn', x).classList.toggle('on', on); });
      updateInfo();
    }
  });
  $('#wsel').addEventListener('change', e => location.hash = '#/tahmin/' + e.target.value);
  const fillEmpty = fn => {
    let n = 0;
    for (const m of d.matches) {
      if (m.locked) continue;
      const c = cardOf(m.id);
      if ($('[data-s=home]', c).value === '' || $('[data-s=away]', c).value === '') { const [h, a] = fn(m); setScore(m.id, h, a); n++; }
    }
    toast(n ? `${n} maç dolduruldu — kaydetmeyi unutma` : 'Boş maç yok');
  };
  const rp = l => { let k = 0, p = 1; const L = Math.exp(-l); do { k++; p *= Math.random(); } while (p > L); return k - 1; };
  $('#fillSug')?.addEventListener('click', () => fillEmpty(m => m.suggest ? [m.suggest.home, m.suggest.away] : [1, 1]));
  $('#fillRnd')?.addEventListener('click', () => fillEmpty(() => [rp(1.4), rp(1.1)]));
  $('#saveBtn')?.addEventListener('click', async () => {
    const items = [];
    for (const id of dirty) {
      const c = cardOf(id);
      const h = $('[data-s=home]', c).value, a = $('[data-s=away]', c).value;
      if (h === '' || a === '') { toast('Her iki skoru da girin', 'err'); c.scrollIntoView({ block: 'center' }); return; }
      items.push({ match_id: id, home: +h, away: +a });
    }
    const body = { week: d.week, items };
    if (joker !== initialJoker) body.joker = joker;
    if (joker && joker !== initialJoker) {
      const c = cardOf(joker);
      if ($('[data-s=home]', c)?.value === '') { toast('Joker maçına önce skor girin', 'err'); return; }
    }
    try {
      const r = await api('/api/predictions', { method: 'POST', body });
      toast(`${r.saved} tahmin kaydedildi${r.skipped ? `, ${r.skipped} maç kilitlendiği için atlandı` : ''}`);
      dirty.clear(); leaveGuard = null; router();
    } catch (err) { toast(err.message, 'err'); }
  });
  timers.push(setInterval(() => $$('[data-cd]').forEach(el => el.textContent = countdown(el.dataset.cd)), 30000));
}

// ---------- Sıralama ----------
const liveBanner = on => on ? '<div class="alert live-banner" data-live><span class="chip onair"><i></i>CANLI SIRALAMA</span> Oynanan maçların geçici puanları dahil (kırmızı). Maç bitince puanlar kesinleşir.</div>' : '';
const livePts = r => r.live ? ` <span class="lpts" title="Oynanan maçlardan geçici puan">+${r.live}</span>` : '';
const mvOf = (r, live) => live ? (r.liveMove == null ? (r.live ? '<span class="mv eq">yeni</span>' : '<span class="mv eq">–</span>') : moveTxt(r.liveMove)) : moveTxt(r.move);
function boardTable(rows, { showMove = false, showSeason = false, kick = null, live = false } = {}) {
  if (!rows.length) return '<div class="empty">Bu kapsamda henüz puan yok.</div>';
  showMove = showMove || live;
  return `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>#</th>${showMove ? '<th></th>' : ''}<th>Oyuncu</th>
    <th class="num">Puan</th><th class="num" title="Tam skor">TS</th><th class="num" title="Gol farkı">GF</th><th class="num" title="Sadece sonuç">S</th>
    <th class="num" title="Sürpriz bonusu">★</th>${showSeason ? '<th class="num" title="Sezon tahmini puanı">Sezon</th>' : ''}<th class="num">Tahmin</th><th class="num">Ort.</th>${kick ? '<th></th>' : ''}</tr></thead>
    <tbody>${rows.map(r => `<tr class="${r.id === ME.id ? 'me' : ''}"><td><span class="rk r${r.rank}">${r.rank}</span></td>${showMove ? `<td>${mvOf(r, live)}</td>` : ''}
      <td>${userLink(r)}</td><td class="num pts">${r.pts}${livePts(r)}</td><td class="num">${r.exact}</td><td class="num">${r.diff}</td><td class="num">${r.res}</td><td class="num">${r.sur}</td>
      ${showSeason ? `<td class="num">${r.season || 0}</td>` : ''}<td class="num">${r.played}</td><td class="num">${r.played ? ((r.pts - (r.season || 0) - (r.live || 0)) / r.played).toFixed(2) : '–'}</td>
      ${kick ? `<td>${kick(r)}</td>` : ''}</tr>`).join('')}</tbody></table></div>`;
}
function podium(rows) {
  if (rows.length < 3) return '';
  const p = (r, i) => `<a class="pod p${i}" href="#/profil/${r.id}">${av(r)}<div style="font-weight:700">${esc(r.display_name)}</div><div class="p">${r.pts}</div><div class="medal">${i}. sıra</div></a>`;
  return `<div class="podium">${p(rows[1], 2)}${p(rows[0], 1)}${p(rows[2], 3)}</div>`;
}
async function pBoard(scope = 'overall', val = '', league = '') {
  setTitle('Sıralama');
  const q = new URLSearchParams({ scope });
  if (scope === 'week' && val) q.set('week', val);
  if (scope === 'month' && val) q.set('month', val);
  if (league) q.set('league', league);
  const d = await api('/api/leaderboard?' + q);
  const link = (s, v = '', l = league) => `#/puan/${s}/${v}${l ? '/' + l : ''}`;
  view.innerHTML = `<h1>Sıralama</h1><p class="sub">Puan eşitliğinde tam skor, sonra gol farkı sayısı belirleyicidir.</p>
    <div class="row between" style="margin-bottom:16px">
      <div class="tabs"><a href="${link('overall')}" class="${d.scope === 'overall' ? 'on' : ''}">Genel</a>
        <a href="${link('week', d.week)}" class="${d.scope === 'week' ? 'on' : ''}">Haftalık</a>
        <a href="${link('month', d.month)}" class="${d.scope === 'month' ? 'on' : ''}">Aylık</a></div>
      <div class="row">
        ${d.scope === 'week' ? `<select id="sv">${Array.from({ length: d.maxWeek }, (_, i) => `<option value="${i + 1}" ${i + 1 === d.week ? 'selected' : ''}>${i + 1}. Hafta</option>`).join('')}</select>` : ''}
        ${d.scope === 'month' ? `<select id="sv">${d.months.map(m => `<option value="${m}" ${m === d.month ? 'selected' : ''}>${fmtMonth(m)}</option>`).join('')}</select>` : ''}
        <select id="lsel"><option value="">Tüm oyuncular</option>${d.leagues.map(l => `<option value="${l.id}" ${String(l.id) === league ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</select>
      </div>
    </div>
    ${liveBanner(d.live)}
    ${podium(d.rows)}
    <div class="card">${boardTable(d.rows, { showMove: d.scope === 'overall', showSeason: d.scope === 'overall', live: d.live })}</div>`;
  $('#sv')?.addEventListener('change', e => location.hash = link(d.scope, e.target.value));
  $('#lsel').addEventListener('change', e => location.hash = link(d.scope, d.scope === 'week' ? d.week : d.scope === 'month' ? d.month : '', e.target.value));
}

// ---------- Lig puan durumu ----------
async function pStandings() {
  setTitle('Puan Durumu');
  const { table } = await api('/api/standings');
  const n = table.length;
  view.innerHTML = `<h1>Puan Durumu</h1><p class="sub">Girilen maç sonuçlarından otomatik hesaplanır.</p>
    <div class="card"><div class="tbl-wrap"><table class="tbl"><thead><tr><th>#</th><th>Takım</th><th class="num">O</th><th class="num">G</th><th class="num">B</th><th class="num">M</th>
    <th class="num">A</th><th class="num">Y</th><th class="num">Av</th><th class="num">P</th><th>Form</th></tr></thead><tbody>
    ${table.map((t, i) => `<tr class="${i === 0 ? 'zone-top' : i < 4 ? 'zone-eu' : i >= n - 4 ? 'zone-down' : ''}"><td>${i + 1}</td>
      <td><span class="uc">${tbT(t, 'sm')} ${esc(t.name)}</span></td>
      <td class="num">${t.p}</td><td class="num">${t.w}</td><td class="num">${t.d}</td><td class="num">${t.l}</td><td class="num">${t.gf}</td><td class="num">${t.ga}</td>
      <td class="num">${t.gf - t.ga > 0 ? '+' : ''}${t.gf - t.ga}</td><td class="num pts">${t.pts}</td><td>${formDots(t.form)}</td></tr>`).join('')}
    </tbody></table></div>
    <div class="legend"><span style="--c:var(--ac)">Şampiyonluk</span><span style="--c:var(--blue)">Avrupa kupaları</span><span style="--c:var(--red)">Küme düşme</span></div></div>`;
}

// ---------- Özel ligler ----------
async function pLeagues() {
  setTitle('Özel Ligler');
  const { leagues } = await api('/api/leagues');
  view.innerHTML = `<h1>Özel Ligler</h1><p class="sub">Arkadaşların, iş yerin ya da ailenle kendi ligini kur; davet koduyla katılsınlar.</p>
  <div class="grid main-side"><div class="card">
    <h2>Liglerim</h2>
    <div class="list">${leagues.map(l => `<a class="li" href="#/lig/${l.id}"><span class="grow"><b>${esc(l.name)}</b><br>
      <span class="muted" style="font-size:13px">${l.members} üye · Lider: ${l.leader ? `${esc(l.leader.name)} (${l.leader.pts})` : '–'}${l.owner_id === ME.id ? ' · Kurucusun' : ''}</span></span>
      <span class="chip">${l.rank ?? '–'}. sıra</span></a>`).join('') || '<div class="empty">Henüz bir lige üye değilsin.</div>'}</div>
  </div><div>
    <div class="card"><h2>Yeni lig kur</h2><form class="form" id="cf"><label class="f">Lig adı<input type="text" name="name" maxlength="40" required placeholder="Örn. Ofis Ligi"></label><button class="btn pri">Lig oluştur</button></form></div>
    <div class="card"><h2>Lige katıl</h2><form class="form" id="jf"><label class="f">Davet kodu<input type="text" name="code" maxlength="10" required placeholder="ABC123" style="text-transform:uppercase"></label><button class="btn">Katıl</button></form></div>
  </div></div>`;
  $('#cf').addEventListener('submit', async e => {
    e.preventDefault();
    try { const r = await api('/api/leagues', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) }); toast('Lig oluşturuldu'); location.hash = '#/lig/' + r.id; }
    catch (err) { toast(err.message, 'err'); }
  });
  $('#jf').addEventListener('submit', async e => {
    e.preventDefault();
    try { const r = await api('/api/leagues/join', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) }); toast('Lige katıldın'); location.hash = '#/lig/' + r.id; }
    catch (err) { toast(err.message, 'err'); }
  });
}

async function pLeague(id, scope = 'overall', week = '') {
  const d = await api(`/api/leagues/${id}?scope=${scope}${week ? '&week=' + week : ''}`);
  setTitle(d.league.name);
  const inviteUrl = `${location.origin}/#/ligler`;
  view.innerHTML = `<div class="row between"><div><h1>${esc(d.league.name)}</h1><p class="sub">Kurucu: ${esc(d.league.owner)} · ${d.rows.length} üye</p></div>
    ${d.isMember ? `<button class="btn sm danger" id="leave">${d.isOwner ? 'Ligi sil' : 'Ligden ayrıl'}</button>` : '<a class="btn sm" href="#/admin/ligler">‹ Tüm ligler</a>'}</div>
    ${d.isMember ? '' : '<div class="alert ok">Bu ligi yönetici olarak görüntülüyorsun; üyesi değilsin.</div>'}
    <div class="card" style="margin-bottom:16px"><div class="row between"><div class="row"><span class="muted">Davet kodu</span><span class="code">${esc(d.league.code)}</span></div>
      <button class="btn sm" id="copy">Davet mesajını kopyala</button></div></div>
    <div class="row between" style="margin-bottom:12px"><div class="tabs"><a href="#/lig/${id}" class="${d.scope === 'overall' ? 'on' : ''}">Genel</a><a href="#/lig/${id}/week/${d.week}" class="${d.scope === 'week' ? 'on' : ''}">Haftalık</a></div>
      ${d.scope === 'week' ? `<select id="wk">${Array.from({ length: d.maxWeek }, (_, i) => `<option value="${i + 1}" ${i + 1 === d.week ? 'selected' : ''}>${i + 1}. Hafta</option>`).join('')}</select>` : ''}</div>
    ${liveBanner(d.live)}
    ${podium(d.rows.filter(r => r.played || r.live))}
    <div class="card">${boardTable(d.rows, { showMove: d.scope === 'overall', live: d.live, kick: d.isOwner ? r => r.id !== ME.id ? `<button class="btn sm ghost danger" data-kick="${r.id}">Çıkar</button>` : '' : null })}</div>`;
  $('#wk')?.addEventListener('change', e => location.hash = `#/lig/${id}/week/${e.target.value}`);
  $('#copy').addEventListener('click', async () => {
    const msg = `"${d.league.name}" tahmin ligine katıl! ${inviteUrl} adresinden giriş yap, Özel Ligler sayfasında şu kodu gir: ${d.league.code}`;
    try { await navigator.clipboard.writeText(msg); toast('Davet mesajı kopyalandı'); } catch { prompt('Kopyalayın:', msg); }
  });
  $('#leave')?.addEventListener('click', async () => {
    if (!confirm(d.isOwner ? 'Lig tamamen silinecek. Emin misin?' : 'Ligden ayrılmak istediğine emin misin?')) return;
    await api(`/api/leagues/${id}/leave`, { method: 'POST' }); toast(d.isOwner ? 'Lig silindi' : 'Ligden ayrıldın'); location.hash = '#/ligler';
  });
  view.addEventListener('click', async e => {
    const b = e.target.closest('[data-kick]'); if (!b) return;
    if (!confirm('Bu üyeyi ligden çıkarmak istiyor musun?')) return;
    try { await api(`/api/leagues/${id}/kick`, { method: 'POST', body: { user_id: +b.dataset.kick } }); router(); } catch (err) { toast(err.message, 'err'); }
  });
}

// ---------- Profil ----------
function weekChart(series) {
  if (!series.length) return '<div class="empty">Henüz sonuçlanan hafta yok.</div>';
  const W = 720, H = 200, L = 28, B = 22, T = 10, R = 6;
  const max = Math.max(5, ...series.map(s => Math.max(s.pts, s.avg)));
  const step = (W - L - R) / series.length, bw = Math.max(3, step * 0.64);
  const y = v => T + (H - T - B) * (1 - v / max);
  const best = Math.max(...series.map(s => s.pts));
  const ticks = [0, Math.round(max / 2), Math.round(max)];
  const every = Math.ceil(series.length / 12);
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Haftalık puan grafiği">
    ${ticks.map(t => `<line class="gl" x1="${L}" x2="${W - R}" y1="${y(t)}" y2="${y(t)}"/><text x="${L - 6}" y="${y(t) + 4}" text-anchor="end">${t}</text>`).join('')}
    ${series.map((s, i) => `<rect class="bar ${s.pts === best && best > 0 ? 'best' : ''}" x="${L + i * step + (step - bw) / 2}" y="${y(s.pts)}" width="${bw}" height="${Math.max(0, H - B - y(s.pts))}" rx="2"><title>${s.week}. hafta: ${s.pts} puan (ortalama ${s.avg})</title></rect>
      ${i % every === 0 ? `<text x="${L + i * step + step / 2}" y="${H - 6}" text-anchor="middle">${s.week}</text>` : ''}`).join('')}
    <polyline class="avgl" points="${series.map((s, i) => `${L + i * step + step / 2},${y(s.avg)}`).join(' ')}"/>
  </svg><div class="legend"><span style="--c:var(--ac)">Haftalık puanın</span><span style="--c:var(--gold)">En iyi haftan</span><span style="--c:var(--tx2)">Oyuncu ortalaması (kesikli)</span></div>`;
}
async function pProfile(id = 'me') {
  const d = await api('/api/users/' + id);
  const u = d.user, s = d.stats;
  setTitle(u.display_name);
  const pct = x => s.played ? (x / s.played * 100).toFixed(1) : 0;
  view.innerHTML = `
  <div class="card"><div class="prof">${av(u, 'lg')}<div style="flex:1;min-width:200px"><h1>${esc(u.display_name)}</h1>
    <div class="muted">@${esc(u.username)}${u.fav_team ? ` · ${esc(u.fav_team)} taraftarı` : ''} · Üyelik: ${new Date(u.created_at.replace(' ', 'T') + 'Z').toLocaleDateString('tr-TR')}</div></div>
    ${d.self ? '<button class="btn sm" id="editBtn">Profili düzenle</button>' : ''}</div>
    <div id="editBox"></div></div>
  <div class="stats" style="margin-top:16px">
    <div class="stat"><div class="l">Genel sıra</div><div class="v">${s.rank ?? '–'}${s.rank ? '.' : ''}</div><div class="s">${s.players} oyuncu arasında</div></div>
    <div class="stat"><div class="l">Toplam puan</div><div class="v">${s.total}</div><div class="s">maç başı ${s.avg}${s.season ? ` · sezon +${s.season}` : ''}</div></div>
    <div class="stat"><div class="l">İsabet oranı</div><div class="v">%${s.accuracy}</div><div class="s">${s.played} sonuçlanan tahmin</div></div>
    <div class="stat"><div class="l">Haftalık birincilik</div><div class="v">${s.weekWins}</div><div class="s">joker puanı ${s.jokerPts} · sürpriz ${s.surprises}</div></div>
  </div>
  ${d.h2h ? `<div class="card" style="margin-top:16px"><h2>Sen vs ${esc(u.display_name)}</h2>
    <div class="row between"><div><div class="muted">Ortak ${d.h2h.n} maçta</div><div style="font-size:28px;font-weight:800">${d.h2h.me} <span class="muted">-</span> ${d.h2h.them}</div></div>
    <div class="muted">${d.h2h.w} maçta sen, ${d.h2h.l} maçta o daha çok puan aldı.${d.sharedLeagues.length ? `<br>Ortak ligler: ${d.sharedLeagues.map(l => `<a href="#/lig/${l.id}" style="color:var(--ac)">${esc(l.name)}</a>`).join(', ')}` : ''}</div></div></div>` : ''}
  <div class="grid g2" style="margin-top:16px">
    <div class="card"><h2>Haftalık performans</h2>${weekChart(d.series)}</div>
    <div class="card"><h2>Tahmin dağılımı</h2>
      <div class="split">${[['exact', '#22c55e'], ['diff', '#3b82f6'], ['result', '#f59e0b'], ['miss', '#ef4444']].map(([k, c]) => `<i style="width:${pct(s[k])}%;background:${c}" title="${KIND[k]}: ${s[k]}"></i>`).join('')}</div>
      <div class="legend"><span style="--c:#22c55e">Tam skor ${s.exact} (%${pct(s.exact)})</span><span style="--c:#3b82f6">Gol farkı ${s.diff} (%${pct(s.diff)})</span>
        <span style="--c:#f59e0b">Sonuç ${s.result} (%${pct(s.result)})</span><span style="--c:#ef4444">Bilemedi ${s.miss} (%${pct(s.miss)})</span></div>
      <h2 style="margin-top:20px">Rozetler</h2>
      <div class="badges">${d.badges.map(b => `<div class="badge ${b.earned ? '' : 'off'}"><div class="bi">${b.earned ? '✓' : '?'}</div><div class="bn">${b.name}</div><div class="bd">${b.desc}</div>
        ${b.progress && !b.earned ? `<div class="prog"><i style="width:${Math.min(100, b.progress[0] / b.progress[1] * 100)}%"></i></div><div class="bd">${b.progress[0]}/${b.progress[1]}</div>` : ''}</div>`).join('')}</div>
    </div>
  </div>
  <div class="card" style="margin-top:16px"><h2>Son tahminler</h2>
    <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Hf</th><th>Maç</th><th class="num">Sonuç</th><th class="num">Tahmin</th><th>Puan</th></tr></thead><tbody>
    ${d.recent.map(m => `<tr><td>${m.week}</td><td><a href="#/mac/${m.id}" class="uc">${tbH(m, 'sm')} ${esc(m.home_name)} – ${esc(m.away_name)} ${tbA(m, 'sm')}</a></td>
      <td class="num"><b>${m.home_score != null ? `${m.home_score}-${m.away_score}` : 'oynanıyor'}</b></td><td class="num">${m.ph}-${m.pa}${m.joker ? ' <span style="color:var(--gold)">J</span>' : ''}</td>
      <td>${ptsChip({ points: m.points, kind: m.kind, joker: m.joker, surprise: m.surprise })}</td></tr>`).join('') || '<tr><td colspan="5" class="empty">Henüz tahmin yok</td></tr>'}
    </tbody></table></div></div>`;
  $('#editBtn')?.addEventListener('click', async () => {
    const { teams } = await api('/api/teams');
    $('#editBox').innerHTML = `<div class="grid g2" style="margin-top:16px">
      <form class="form" id="pf"><h3>Profil</h3>
        <label class="f">Görünen ad<input type="text" name="display_name" value="${esc(ME.display_name)}" maxlength="30"></label>
        <label class="f">Tuttuğun takım<select name="fav_team_id"><option value="">Seçilmedi</option>${teams.map(t => `<option value="${t.id}" ${t.id === ME.fav_team_id ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select></label>
        <label class="f">Avatar rengi<input type="color" name="color" value="${esc(ME.color)}"></label>
        <button class="btn pri">Kaydet</button></form>
      <form class="form" id="pw"><h3>Şifre değiştir</h3>
        <label class="f">Mevcut şifre<input type="password" name="old" autocomplete="current-password" required></label>
        <label class="f">Yeni şifre<input type="password" name="new" autocomplete="new-password" minlength="6" required></label>
        <button class="btn">Şifreyi güncelle</button></form></div>`;
    $('#pf').addEventListener('submit', async e => {
      e.preventDefault();
      try { ME = (await api('/api/me', { method: 'PUT', body: Object.fromEntries(new FormData(e.target)) })).user; renderChrome(); toast('Profil güncellendi'); router(); }
      catch (err) { toast(err.message, 'err'); }
    });
    $('#pw').addEventListener('submit', async e => {
      e.preventDefault();
      try { await api('/api/me/password', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) }); toast('Şifre değiştirildi'); e.target.reset(); }
      catch (err) { toast(err.message, 'err'); }
    });
  });
}

// ---------- Maç detayı ----------
async function pMatch(id) {
  const d = await api('/api/matches/' + id);
  const m = d.match, ds = m.dist, sg = d.suggest;
  setTitle(`${m.home_name} - ${m.away_name}`);
  const lastList = (arr, tid) => arr.map(x => {
    const home = x.home_id === tid, gf = home ? x.home_score : x.away_score, ga = home ? x.away_score : x.home_score;
    const r = gf > ga ? 'G' : gf < ga ? 'M' : 'B';
    return `<a class="li" href="#/mac/${x.id}"><span class="form-dots"><i class="${r}">${r}</i></span><span class="grow">${home ? 'vs' : '@'} ${esc(home ? x.away_name : x.home_name)}</span><b>${gf}-${ga}</b></a>`;
  }).join('') || '<div class="empty">Veri yok</div>';
  view.innerHTML = `
  <div class="card hero"><div class="muted" style="text-align:center;margin-bottom:10px">${m.week}. Hafta · ${fmtDT(m.kickoff)}${m.venue ? ' · ' + esc(m.venue) : ''} ${statusChip(m)}</div>
    <div class="mhead"><div>${tbH(m, 'lg')}<div class="tn">${esc(m.home_name)}</div><div class="muted">${d.teams.home.pos}. sıra · ${formDots(d.teams.home.form)}</div></div>
      <div><div class="sc">${m.finished ? `${m.home_score} - ${m.away_score}` : m.live ? `<span class="lsc">${m.live.home} - ${m.live.away}</span>` : 'vs'}</div>
        ${m.finished ? '<span class="chip">Maç sonu</span>' : m.live ? `<span class="chip onair"><i></i>${liveMin(m.live)}</span>` : m.locked ? '<span class="chip live">Oynanıyor</span>' : `<span class="chip live">Kilitlenmesine ${countdown(m.kickoff)}</span>`}</div>
      <div>${tbA(m, 'lg')}<div class="tn">${esc(m.away_name)}</div><div class="muted">${d.teams.away.pos}. sıra · ${formDots(d.teams.away.form)}</div></div></div>
    <div style="text-align:center;margin-top:14px">${m.my ? `Senin tahminin: <b>${m.my.home} - ${m.my.away}</b>${m.my.joker ? ' <span class="chip" style="color:var(--gold)">JOKER</span>' : ''} ${ptsChip(m.my)}`
      : m.locked ? '<span class="muted">Bu maça tahmin yapmadın.</span>' : `<a class="btn sm pri" href="#/tahmin/${m.week}">Tahmin yap</a>`}</div></div>
  <div class="grid g3" style="margin-top:16px">
    <div class="card"><h2>Topluluk tahmini</h2>
      ${m.locked ? (ds.total ? `${distBar(ds)}<p class="muted" style="margin:10px 0 6px">${ds.total} tahmin · ortalama ${ds.avgHome} - ${ds.avgAway}</p>
        <div class="list">${ds.top.map(t => `<div class="li"><b style="width:44px">${t.score}</b><span class="grow"><span class="prog"><i style="width:${t.n / ds.total * 100}%"></i></span></span><span class="muted">${t.n}</span></div>`).join('')}</div>`
        : '<div class="empty">Tahmin yok</div>') : `<p class="muted">${ds.total} kişi tahmin yaptı. Dağılım, sürü etkisini önlemek için maç başlayınca görünür.</p>`}
    </div>
    <div class="card"><h2>İstatistik modeli</h2>
      ${sg ? `<div class="kv"><span class="muted">Beklenen gol</span><b>${sg.xh} - ${sg.xa}</b><span class="muted">En olası skor</span><b>${sg.home} - ${sg.away}</b>
        <span class="muted">Ev sahibi</span><b>%${sg.p.h}</b><span class="muted">Beraberlik</span><b>%${sg.p.d}</b><span class="muted">Deplasman</span><b>%${sg.p.a}</b></div>
        <p class="muted" style="font-size:12px;margin-bottom:0">Sezonun hücum/savunma ortalamalarından Poisson modeliyle hesaplanır.</p>` : '<div class="empty">Yeterli veri yok</div>'}
      ${d.meetings.length ? `<h3 style="margin-top:14px">Bu sezon karşılaşmalar</h3>${d.meetings.map(x => `<a class="mini-match" href="#/mac/${x.id}"><span class="h">${esc(x.home_short)}</span><span class="sc">${x.home_score}-${x.away_score}</span><span class="a">${esc(x.away_short)}</span></a>`).join('')}` : ''}
    </div>
    <div class="card"><h2>Son maçlar</h2><h3>${esc(m.home_name)}</h3><div class="list">${lastList(d.last.home, m.home_id)}</div>
      <h3 style="margin-top:12px">${esc(m.away_name)}</h3><div class="list">${lastList(d.last.away, m.away_id)}</div></div>
  </div>
  <div class="grid g2" style="margin-top:16px">
    <div class="card"><h2>Tüm tahminler</h2>${m.locked ? (d.preds.length ? `<div class="tbl-wrap"><table class="tbl"><tbody>${d.preds.map(p => `<tr class="${p.user_id === ME.id ? 'me' : ''}">
      <td>${userLink({ id: p.user_id, display_name: p.display_name, color: p.color })}</td><td class="num"><b>${p.home}-${p.away}</b>${p.joker ? ' <span style="color:var(--gold)">J</span>' : ''}</td><td>${ptsChip(p)}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">Tahmin yok</div>')
      : '<p class="muted">Diğer oyuncuların tahminleri maç başladığında görünür.</p>'}</div>
    <div class="card"><h2>Yorumlar</h2>
      <form id="cmf" class="form" style="margin-bottom:10px"><textarea name="body" maxlength="500" placeholder="Maç hakkında ne düşünüyorsun?" required></textarea><div><button class="btn sm pri">Gönder</button></div></form>
      <div>${d.comments.map(c => `<div class="comment"><div class="row">${userLink({ id: c.user_id, display_name: c.display_name, color: c.color })}<span class="muted" style="font-size:12px">${fmtAgo(c.created_at)}</span></div><div class="t">${esc(c.body)}</div></div>`).join('') || '<div class="empty">İlk yorumu sen yaz.</div>'}</div></div>
  </div>`;
  $('#cmf').addEventListener('submit', async e => {
    e.preventDefault();
    try { await api(`/api/matches/${id}/comments`, { method: 'POST', body: Object.fromEntries(new FormData(e.target)) }); router(); }
    catch (err) { toast(err.message, 'err'); }
  });
}

// ---------- Sezon tahmini ----------
async function pSeason() {
  setTitle('Sezon Tahmini');
  const d = await api('/api/season');
  const team = id => d.teams.find(t => t.id === id);
  view.innerHTML = `<h1>${esc(d.season)} Sezon Tahmini</h1>
    <p class="sub">Şampiyonu doğru bilene <b>${d.points.champion}</b>, gol kralını doğru bilene <b>${d.points.topscorer}</b> puan. Puanlar sezon sonunda genel sıralamaya eklenir.</p>
    <div class="grid g2"><div class="card">
      <h2>Tahminin</h2>
      <p class="muted">${d.lock ? (d.locked ? `Tahminler ${fmtDT(d.lock)} itibarıyla kilitlendi.` : `Son değişiklik: <b>${fmtDT(d.lock)}</b> (${countdown(d.lock)} kaldı)`) : 'Kilit tarihi belirlenmedi.'}</p>
      <form class="form" id="sf">
        <label class="f">Şampiyon<select name="champion_id" ${d.locked ? 'disabled' : ''}><option value="">Seçiniz</option>${d.teams.map(t => `<option value="${t.id}" ${d.bet?.champion_id === t.id ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select></label>
        <label class="f">Gol kralı<input type="text" name="top_scorer" maxlength="40" value="${esc(d.bet?.top_scorer || '')}" placeholder="Oyuncu adı" ${d.locked ? 'disabled' : ''}></label>
        ${d.locked ? '' : '<button class="btn pri">Kaydet</button>'}
      </form>
      ${d.result.champion || d.result.topscorer ? `<div class="alert ok" style="margin:16px 0 0">Sonuç — Şampiyon: <b>${esc(team(d.result.champion)?.name || '–')}</b>, Gol kralı: <b>${esc(d.result.topscorer || '–')}</b>. Kazandığın: <b>${d.myPoints} puan</b></div>` : ''}
    </div><div class="card">
      <h2>Topluluk ne diyor? <span class="muted" style="font-size:13px;font-weight:400">${d.total} oyuncu</span></h2>
      <h3>Şampiyon favorileri</h3>
      <div class="list">${d.picks.map(p => `<div class="li">${tbT(p, 'sm')}<span style="width:130px">${esc(p.name)}</span><span class="grow"><span class="prog"><i style="width:${p.n / d.total * 100}%"></i></span></span><b>%${Math.round(p.n / d.total * 100)}</b></div>`).join('') || '<div class="empty">Henüz tahmin yok</div>'}</div>
      <h3 style="margin-top:14px">Gol kralı favorileri</h3>
      <div class="list">${d.scorers.map(p => `<div class="li"><span class="grow">${esc(p.name)}</span><b>${p.n}</b></div>`).join('') || '<div class="empty">Henüz tahmin yok</div>'}</div>
    </div></div>`;
  $('#sf').addEventListener('submit', async e => {
    e.preventDefault();
    try { await api('/api/season', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) }); toast('Sezon tahminin kaydedildi'); router(); }
    catch (err) { toast(err.message, 'err'); }
  });
}

// ---------- Kurallar ----------
async function pRules() {
  setTitle('Kurallar');
  const r = await api('/api/rules');
  view.innerHTML = `<h1>Nasıl oynanır?</h1><p class="sub">${esc(r.season_name)} sezonu · tamamen ücretsiz, eğlence amaçlı.</p>
  <div class="grid g2"><div class="card"><h2>Puanlama</h2>
    <table class="tbl"><thead><tr><th>Durum</th><th>Örnek (maç 2-1 bitti)</th><th class="num">Puan</th></tr></thead><tbody>
      <tr><td><span class="chip k-exact">Tam skor</span></td><td>Tahmin 2-1</td><td class="num pts">${r.exact}</td></tr>
      <tr><td><span class="chip k-diff">Gol farkı + sonuç</span></td><td>Tahmin 3-2 veya 1-0</td><td class="num pts">${r.diff}</td></tr>
      <tr><td><span class="chip k-result">Sadece sonuç</span></td><td>Tahmin 3-0</td><td class="num pts">${r.result}</td></tr>
      <tr><td><span class="chip k-miss">Bilemedi</span></td><td>Tahmin 1-1 veya 0-2</td><td class="num pts">0</td></tr>
    </tbody></table>
    <h2 style="margin-top:20px">Bonuslar</h2>
    <ul style="padding-left:18px;margin:0;display:grid;gap:8px">
      <li><b>Joker (×2):</b> Her hafta bir maçı joker seç; o maçtan aldığın puan iki katına çıkar. Joker maçı başladıktan sonra değiştirilemez.</li>
      <li><b>Sürpriz bonusu (+${r.surprise}):</b> Tahmin yapanların %${r.surprise_pct}'sinden azının bildiği sonucu bildiysen ek puan (en az 5 tahmin olan maçlarda). Joker ile birlikte o da ikiye katlanır.</li>
      <li><b>Sezon tahmini:</b> Şampiyon +${r.season_champion}, gol kralı +${r.season_topscorer} puan.${r.season_lock ? ` Son tarih: ${fmtDT(r.season_lock)}.` : ''}</li>
    </ul></div>
  <div class="card"><h2>Kurallar</h2>
    <ul style="padding-left:18px;margin:0;display:grid;gap:8px">
      <li>Tahminler her maçın başlama saatine kadar değiştirilebilir; maç başladığında o maç kilitlenir.</li>
      <li>Başkalarının tahminleri ve topluluk dağılımı yalnızca maç başladıktan sonra görünür.</li>
      <li>Sıralamada eşitlik olursa önce tam skor sayısı, sonra gol farkı sayısı belirleyicidir.</li>
      <li>Sıralamalar genel, haftalık, aylık ve özel lig bazında tutulur. Bir haftanın en yüksek puanını alan oyuncu "Haftanın Birincisi" olur.</li>
      <li>Özel lig kurup davet koduyla arkadaşlarını çağırabilirsin; özel lig puanları genel puanlarla aynıdır.</li>
      <li>Fikstür, maç saatleri ve sonuçlar Süper Lig resmi fikstürüne göre otomatik güncellenir (yaklaşık 10 dakikada bir); sonuç geldiği anda puanlar hesaplanır. Ertelenen maçın yeni saati belli olunca tahminler yeniden açılır.</li>
      <li>"İstatistik önerisi" yalnızca yardımcı bir tahmindir, kesinlik iddia etmez.</li>
    </ul></div></div>`;
}

// ---------- Yönetim ----------
async function pAdmin(tab = 'sonuclar', arg = '') {
  if (!ME?.is_admin) { view.innerHTML = '<div class="card err">Yönetici yetkisi gerekli.</div>'; return; }
  setTitle('Yönetim');
  const o = await api('/api/admin/overview');
  const T = [['sonuclar', 'Sonuçlar & Fikstür'], ['ayarlar', 'Puan & Sezon'], ['takimlar', 'Takımlar'], ['kullanicilar', 'Kullanıcılar'], ['ligler', 'Özel Ligler']];
  view.innerHTML = `<h1>Yönetim</h1><p class="sub">Sonuç girildiğinde puanlar anında yeniden hesaplanır.</p>
    <div class="tabs" style="margin-bottom:16px">${T.map(([k, t]) => `<a href="#/admin/${k}" class="${k === tab ? 'on' : ''}">${t}</a>`).join('')}</div><div id="adm"></div>`;
  const box = $('#adm');
  const toLocal = iso => { const d = new Date(iso); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); };

  if (tab === 'sonuclar') {
    const w = +arg || o.current;
    const { matches } = await api('/api/admin/week/' + w);
    const sy = o.sync;
    box.innerHTML = `<div class="card" style="margin-bottom:16px"><div class="row between"><div><h2 style="margin:0">Otomatik fikstür (${esc(sy.season)})</h2>
      <div class="muted" style="font-size:13px">${sy.disabled ? 'Kapalı (SYNC=0)' : sy.running ? 'Çalışıyor: ' + esc(sy.progress) : 'Son tam eşitleme: ' + (sy.lastFull ? fmtDT(sy.lastFull) : 'yok') + (sy.lastRun ? ' · son kontrol: ' + fmtDT(sy.lastRun) : '')}
      ${sy.lastError ? `<br><span style="color:var(--red)">Hata: ${esc(sy.lastError)}</span>` : ''}</div></div>
      <div class="row"><button class="btn sm" id="syQ" ${sy.running || sy.disabled ? 'disabled' : ''}>Güncel haftaları yenile</button><button class="btn sm" id="syF" ${sy.running || sy.disabled ? 'disabled' : ''}>Tüm fikstürü eşitle (~4 dk)</button></div></div>
      <p class="muted" style="font-size:12px;margin:8px 0 0">Kaynak: TheSportsDB. Elle girdiğiniz sonuçlar, kaynakta maç bitince oradaki skorla güncellenir.</p></div>
    <div class="card"><div class="row between" style="margin-bottom:8px"><h2>${w}. Hafta</h2>
      <select id="aw">${Array.from({ length: o.maxWeek }, (_, i) => `<option value="${i + 1}" ${i + 1 === w ? 'selected' : ''}>${i + 1}. Hafta${i + 1 === o.current ? ' (güncel)' : ''}</option>`).join('')}</select></div>
      ${matches.map(m => `<div class="admin-row" data-id="${m.id}"><div><div class="uc">${tbH(m, 'sm')} <b>${esc(m.home_name)} – ${esc(m.away_name)}</b> ${tbA(m, 'sm')}</div>
        <div class="muted" style="font-size:13px">${fmtDT(m.kickoff)} · ${m.preds} tahmin ${statusChip(m)}</div></div>
        <div class="ctl"><input type="datetime-local" data-k value="${toLocal(m.kickoff)}"><button class="btn sm" data-a="time">Saati kaydet</button>
          <input type="number" min="0" max="30" data-h value="${m.home_score ?? ''}"> - <input type="number" min="0" max="30" data-aw value="${m.away_score ?? ''}">
          <button class="btn sm pri" data-a="save">Sonuç kaydet</button><button class="btn sm ghost" data-a="clear" ${m.home_score == null ? 'disabled' : ''}>Temizle</button>
          <button class="btn sm ghost danger" data-a="del" title="Maçı sil">Sil</button></div></div>`).join('') || '<div class="empty">Bu haftada maç yok</div>'}
    </div>
    <div class="card"><h2>Maç ekle</h2><form class="row" id="addm">
      <input type="number" name="week" min="1" max="99" value="${w}" style="width:80px" title="Hafta">
      <select name="home_id">${o.teams.map(t => `<option value="${t.id}">${esc(t.name)}</option>`).join('')}</select>
      <select name="away_id">${o.teams.map((t, i) => `<option value="${t.id}" ${i === 1 ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select>
      <input type="datetime-local" name="kickoff" required><button class="btn pri">Ekle</button></form></div>`;
    $('#aw').addEventListener('change', e => location.hash = '#/admin/sonuclar/' + e.target.value);
    const startSync = async full => { try { await api('/api/admin/sync', { method: 'POST', body: { full } }); toast('Eşitleme başladı'); setTimeout(router, 1500); } catch (err) { toast(err.message, 'err'); } };
    $('#syQ')?.addEventListener('click', () => startSync(false));
    $('#syF')?.addEventListener('click', () => startSync(true));
    if (sy.running) timers.push(setInterval(async () => { const st = await api('/api/admin/sync'); if (!st.running) router(); }, 5000));
    box.addEventListener('click', async e => {
      const b = e.target.closest('[data-a]'); if (!b) return;
      const row = b.closest('.admin-row'), id = row.dataset.id;
      try {
        if (b.dataset.a === 'save') {
          const h = $('[data-h]', row).value, a = $('[data-aw]', row).value;
          if (h === '' || a === '') return toast('İki skoru da girin', 'err');
          await api('/api/admin/matches/' + id, { method: 'POST', body: { home_score: +h, away_score: +a } }); toast('Sonuç kaydedildi, puanlar güncellendi');
        } else if (b.dataset.a === 'clear') {
          await api('/api/admin/matches/' + id, { method: 'POST', body: { home_score: null } }); toast('Sonuç temizlendi');
        } else if (b.dataset.a === 'time') {
          await api('/api/admin/matches/' + id, { method: 'POST', body: { kickoff: new Date($('[data-k]', row).value).toISOString() } }); toast('Saat güncellendi');
        } else if (b.dataset.a === 'del') {
          if (!confirm('Maç ve tüm tahminleri silinecek. Emin misiniz?')) return;
          await api('/api/admin/matches/' + id, { method: 'DELETE' }); toast('Maç silindi');
        }
        router();
      } catch (err) { toast(err.message, 'err'); }
    });
    $('#addm').addEventListener('submit', async e => {
      e.preventDefault();
      const f = Object.fromEntries(new FormData(e.target));
      try { await api('/api/admin/matches', { method: 'POST', body: { ...f, kickoff: new Date(f.kickoff).toISOString() } }); toast('Maç eklendi'); location.hash = '#/admin/sonuclar/' + f.week; router(); }
      catch (err) { toast(err.message, 'err'); }
    });
  }

  if (tab === 'ayarlar') {
    const s = o.settings;
    const num = (k, l) => `<label class="f">${l}<input type="number" name="${k}" value="${s[k]}" min="0" max="100"></label>`;
    box.innerHTML = `<form id="setf" class="grid g2"><div class="card form"><h2>Puanlama</h2>
        ${num('exact', 'Tam skor')}${num('diff', 'Gol farkı + sonuç')}${num('result', 'Sadece sonuç')}${num('surprise', 'Sürpriz bonusu')}${num('surprise_pct', 'Sürpriz eşiği (%)')}</div>
      <div class="card form"><h2>Sezon</h2>
        <label class="f">Sezon adı<input type="text" name="season_name" value="${esc(s.season_name)}"></label>
        <label class="f">Sezon tahmini kilit zamanı<input type="datetime-local" name="season_lock" value="${s.season_lock ? toLocal(s.season_lock) : ''}"></label>
        ${num('season_champion', 'Şampiyon puanı')}${num('season_topscorer', 'Gol kralı puanı')}
        <label class="f">Gerçek şampiyon<select name="result_champion"><option value="">Belli değil</option>${o.teams.map(t => `<option value="${t.id}" ${String(t.id) === s.result_champion ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select></label>
        <label class="f">Gerçek gol kralı<input type="text" name="result_topscorer" value="${esc(s.result_topscorer)}"></label>
        <button class="btn pri">Kaydet ve tüm puanları yeniden hesapla</button></div></form>`;
    $('#setf').addEventListener('submit', async e => {
      e.preventDefault();
      const f = Object.fromEntries(new FormData(e.target));
      if (f.season_lock) f.season_lock = new Date(f.season_lock).toISOString();
      try { await api('/api/admin/settings', { method: 'POST', body: f }); toast('Ayarlar kaydedildi, puanlar yeniden hesaplandı'); }
      catch (err) { toast(err.message, 'err'); }
    });
  }

  if (tab === 'takimlar') {
    box.innerHTML = `<div class="card">${o.teams.map(t => `<form class="admin-row" data-id="${t.id}"><div class="uc">${tbT(t)} <b>${esc(t.name)}</b></div>
      <div class="ctl"><input type="text" name="name" value="${esc(t.name)}" maxlength="30" style="width:160px"><input type="text" name="short" value="${esc(t.short)}" maxlength="5" style="width:70px">
      <input type="color" name="color" value="${esc(t.color)}"><input type="color" name="color2" value="${esc(t.color2)}"><button class="btn sm">Kaydet</button></div></form>`).join('')}</div>`;
    box.addEventListener('submit', async e => {
      e.preventDefault();
      try { await api('/api/admin/teams/' + e.target.dataset.id, { method: 'POST', body: Object.fromEntries(new FormData(e.target)) }); toast('Takım güncellendi'); router(); }
      catch (err) { toast(err.message, 'err'); }
    });
  }

  if (tab === 'kullanicilar') {
    box.innerHTML = `<div id="pwbox"></div><div class="card"><div class="tbl-wrap"><table class="tbl"><thead><tr><th>Kullanıcı</th><th>Kayıt</th><th class="num">Tahmin</th><th>Rol</th><th></th></tr></thead><tbody>
      ${o.users.map(u => `<tr><td><a href="#/profil/${u.id}">${esc(u.display_name)}</a> <span class="muted">@${esc(u.username)}</span></td><td>${new Date(u.created_at.replace(' ', 'T') + 'Z').toLocaleDateString('tr-TR')}</td>
        <td class="num">${u.preds}</td><td>${u.is_admin ? '<span class="chip live">Yönetici</span>' : 'Oyuncu'}</td>
        <td><button class="btn sm ghost" data-act="name" data-id="${u.id}">Adı değiştir</button>${u.id === ME.id ? '' : `<button class="btn sm ghost" data-act="pw" data-id="${u.id}">Şifre sıfırla</button><button class="btn sm ghost" data-act="admin" data-id="${u.id}">${u.is_admin ? 'Yöneticilikten al' : 'Yönetici yap'}</button>${u.is_admin ? '' : `<button class="btn sm ghost danger" data-act="del" data-id="${u.id}">Üyeyi sil</button>`}`}</td></tr>`).join('')}
      </tbody></table></div></div>`;
    box.addEventListener('click', async e => {
      const b = e.target.closest('[data-act]'); if (!b) return;
      const u = o.users.find(x => x.id === +b.dataset.id), url = '/api/admin/users/' + u.id, who = `${u.display_name} (@${u.username})`;
      try {
        if (b.dataset.act === 'name') {
          const name = prompt(`@${u.username} için yeni görünen ad:`, u.display_name)?.trim();
          if (!name || name === u.display_name) return;
          await api(url + '/name', { method: 'POST', body: { display_name: name } });
          if (u.id === ME.id) { ME.display_name = name; renderChrome(); }
          toast('Ad değiştirildi'); router();
        } else if (b.dataset.act === 'pw') {
          if (!confirm(`${who} için yeni geçici şifre oluşturulacak. Eski şifresi geçersiz olacak ve açık oturumları kapanacak. Devam edilsin mi?`)) return;
          const { password } = await api(url + '/password', { method: 'POST' });
          $('#pwbox').innerHTML = `<div class="card" style="margin-bottom:16px"><h2>${esc(who)} için geçici şifre</h2>
            <div class="row"><span class="code" style="letter-spacing:.04em">${esc(password)}</span><button class="btn sm" id="pwcopy">Kopyala</button></div>
            <p class="muted" style="font-size:13px;margin:10px 0 0">Bu şifre bir daha gösterilmez. Üyeye ilet; girişten sonra profilinden kendi şifresini belirlesin.</p></div>`;
          $('#pwcopy').addEventListener('click', async () => { try { await navigator.clipboard.writeText(password); toast('Şifre kopyalandı'); } catch { prompt('Kopyalayın:', password); } });
          $('#pwbox').scrollIntoView({ block: 'center' });
        } else if (b.dataset.act === 'admin') {
          await api(url + '/admin', { method: 'POST', body: { is_admin: u.is_admin ? 0 : 1 } }); router();
        } else if (b.dataset.act === 'del') {
          if (!confirm(`${who} ve ${u.preds} tahmini, yorumları, sezon tahmini kalıcı olarak silinecek. Kurduğu ligler en eski üyeye devredilir; başka üyesi olmayan ligleri silinir. Bu işlem geri alınamaz. Emin misiniz?`)) return;
          await api(url, { method: 'DELETE' }); toast('Üye silindi'); router();
        }
      } catch (err) { toast(err.message, 'err'); }
    });
  }

  if (tab === 'ligler') {
    const { leagues } = await api('/api/admin/leagues');
    box.innerHTML = `<div class="card"><h2>Tüm özel ligler (${leagues.length})</h2><p class="muted" style="font-size:13px">Sıralamayı görmek için lige tıkla.</p>
      <div class="list">${leagues.map(l => `<a class="li" href="#/lig/${l.id}"><span class="grow"><b>${esc(l.name)}</b><br>
        <span class="muted" style="font-size:13px">Kurucu: ${esc(l.owner)} · ${l.members} üye · Lider: ${l.leader ? `${esc(l.leader.name)} (${l.leader.pts})` : '–'}</span></span>
        <span class="chip">${esc(l.code)}</span></a>`).join('') || '<div class="empty">Henüz özel lig kurulmamış.</div>'}</div></div>`;
  }
}

function pNotFound() { view.innerHTML = '<div class="card empty">Sayfa bulunamadı. <a href="#/" style="color:var(--ac)">Ana sayfaya dön</a></div>'; }

// ---------- başlat ----------
(async () => {
  applyTheme();
  try { ME = (await api('/api/me')).user; } catch { ME = null; }
  renderChrome();
  router();
})();
