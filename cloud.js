// Kalıcı kayıt: ücretsiz sunucularda disk silindiği için veriler Turso'da (uzak SQLite) saklanır.
// Uygulama bellekteki veritabanıyla çalışır; tetikleyiciler değişen satırları işaretler, flush()
// bunları tek işlemde Turso'ya yazar, açılışta restore() hepsini geri yükler.
// TURSO_DATABASE_URL tanımlı değilse bu dosya devre dışıdır (yerel kullanım değişmez).
const URL_ = (process.env.TURSO_DATABASE_URL || '').trim().replace(/^libsql:/, 'https:').replace(/\/+$/, '');
const TOKEN = (process.env.TURSO_AUTH_TOKEN || '').trim();
export const cloudEnabled = !!URL_;

if (!cloudEnabled && process.env.RENDER) {
  throw new Error('TURSO_DATABASE_URL tanımlı değil. Render diski kalıcı olmadığı için veriler silinirdi; sunucu başlatılmadı.');
}

const TABLES = ['settings', 'teams', 'users', 'matches', 'sessions', 'predictions', 'leagues', 'league_members', 'season_bets', 'comments'];
const CHUNK = 2000;
let db = null, epoch = 0, fenced = false;

const arg = v => (v === null ? { type: 'null' } : typeof v === 'number' ? { type: 'integer', value: String(v) } : { type: 'text', value: String(v) });
const cell = c => (c.type === 'null' ? null : c.type === 'integer' ? Number(c.value) : c.value);

/** İfadeleri tek işlem (transaction) olarak çalıştırır; her ifadenin satırlarını döndürür. */
async function remote(stmts) {
  const steps = [{ stmt: { sql: 'BEGIN IMMEDIATE' } }];
  for (const [sql, ...args] of stmts) steps.push({ condition: { type: 'ok', step: steps.length - 1 }, stmt: { sql, args: args.map(arg) } });
  steps.push({ condition: { type: 'ok', step: steps.length - 1 }, stmt: { sql: 'COMMIT' } });
  const commit = steps.length - 1;
  steps.push({ condition: { type: 'not', cond: { type: 'ok', step: commit } }, stmt: { sql: 'ROLLBACK' } });
  const r = await fetch(URL_ + '/v2/pipeline', {
    method: 'POST', signal: AbortSignal.timeout(20000),
    headers: { 'Content-Type': 'application/json', ...(TOKEN && { Authorization: 'Bearer ' + TOKEN }) },
    body: JSON.stringify({ requests: [{ type: 'batch', batch: { steps } }, { type: 'close' }] })
  });
  if (!r.ok) throw new Error(`Turso HTTP ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const res = (await r.json()).results[0];
  if (res.type !== 'ok') throw new Error('Turso: ' + res.error?.message);
  const { step_results: out, step_errors: err } = res.response.result;
  if (!out[commit]) throw new Error('Turso: ' + (err.find(Boolean)?.message || 'işlem tamamlanamadı'));
  return out.slice(1, 1 + stmts.length).map(s => s.rows.map(row => row.map(cell)));
}

async function retry(fn, n = 3) {
  for (let i = 1; ; i++) {
    try { return await fn(); }
    catch (e) { if (i >= n) throw e; await new Promise(r => setTimeout(r, 500 * i)); }
  }
}

/** Şema hazır olduktan sonra bir kez çağrılır: verileri yükler ve değişiklik takibini başlatır. */
export async function restore(database) {
  db = database;
  // Yazma sırasını devral: eski sunucu hâlâ açıksa (yeniden yayınlama anı) artık yazamaz.
  const r = await retry(() => remote([
    ['CREATE TABLE IF NOT EXISTS kayitlar(t TEXT NOT NULL, k INTEGER NOT NULL, d TEXT NOT NULL, PRIMARY KEY(t, k))'],
    ['CREATE TABLE IF NOT EXISTS durum(k TEXT PRIMARY KEY, v INTEGER NOT NULL)'],
    ["INSERT INTO durum(k, v) VALUES('epoch', 1) ON CONFLICT(k) DO UPDATE SET v = v + 1"],
    ["SELECT v FROM durum WHERE k = 'epoch'"]
  ]), 5);
  epoch = r[3][0][0];

  let n = 0;
  db.exec('PRAGMA foreign_keys = OFF; BEGIN');
  for (const t of TABLES) {
    const known = new Set(db.prepare(`PRAGMA table_info(${t})`).all().map(c => c.name));
    for (let last = 0; ;) {
      const [rows] = await retry(() => remote([['SELECT k, d FROM kayitlar WHERE t = ? AND k > ? ORDER BY k LIMIT ?', t, last, CHUNK]]), 5);
      for (const [k, d] of rows) {
        const o = JSON.parse(d), cols = Object.keys(o).filter(c => known.has(c));
        db.prepare(`INSERT INTO ${t}(rowid, ${cols.join(', ')}) VALUES(?${', ?'.repeat(cols.length)})`).run(k, ...cols.map(c => o[c]));
        last = k; n++;
      }
      if (rows.length < CHUNK) break;
    }
  }
  db.exec('COMMIT; PRAGMA foreign_keys = ON');

  db.exec('CREATE TEMP TABLE degisen(seq INTEGER PRIMARY KEY, t TEXT, k INTEGER)');
  for (const t of TABLES) for (const [op, ref] of [['INSERT', 'NEW'], ['UPDATE', 'NEW'], ['DELETE', 'OLD']]) {
    db.exec(`CREATE TEMP TRIGGER iz_${t}_${op} AFTER ${op} ON main.${t} BEGIN INSERT INTO degisen(t, k) VALUES('${t}', ${ref}.rowid); END`);
  }
  console.log(`Turso'dan ${n} kayıt yüklendi.`);
  setInterval(() => flush().catch(e => console.error('Turso kayıt hatası (tekrar denenecek):', e.message)), 3000).unref();
}

async function doFlush() {
  if (fenced) throw new Error('Bu sunucunun yerini yenisi aldı.');
  const max = db.prepare('SELECT MAX(seq) m FROM degisen').get().m;
  if (max === null) return;
  const put = [], del = [];
  for (const { t, k } of db.prepare('SELECT DISTINCT t, k FROM degisen WHERE seq <= ?').all(max)) {
    const row = db.prepare(`SELECT * FROM ${t} WHERE rowid = ?`).get(k);
    if (row) put.push([t, k, JSON.stringify(row)]); else del.push([t, k]);
  }
  const mine = "(SELECT v FROM durum WHERE k = 'epoch') = ?";
  const stmts = [];
  for (let i = 0; i < del.length; i += CHUNK) stmts.push([`DELETE FROM kayitlar WHERE (t, k) IN
    (SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?)) AND ${mine}`, JSON.stringify(del.slice(i, i + CHUNK)), epoch]);
  for (let i = 0; i < put.length; i += CHUNK) stmts.push([`INSERT OR REPLACE INTO kayitlar(t, k, d)
    SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]') FROM json_each(?) WHERE ${mine}`, JSON.stringify(put.slice(i, i + CHUNK)), epoch]);
  stmts.push(["SELECT v FROM durum WHERE k = 'epoch'"]);
  const out = await retry(() => remote(stmts));
  if (out.at(-1)[0][0] !== epoch) {
    fenced = true;
    console.error('Yeni bir sunucu devraldı; bu sunucu kapanıyor.');
    setTimeout(() => process.exit(1), 1000);
    throw new Error('Bu sunucunun yerini yenisi aldı.');
  }
  db.prepare('DELETE FROM degisen WHERE seq <= ?').run(max);
}

let chain = Promise.resolve();
/** Bekleyen değişiklikleri Turso'ya yazar; tamamlanınca çözülür. */
export function flush() {
  if (!cloudEnabled || !db) return Promise.resolve();
  return (chain = chain.catch(() => {}).then(doFlush));
}
