# TahminLigi

Futbol skor tahmin oyunu. Bağımlılık yok: Node.js (≥ 22.13) yerleşik `http` + `node:sqlite` ile çalışır.

## Çalıştırma

```bash
cd tahminligi
npm run demo     # (isteğe bağlı) örnek kullanıcı/sonuç/tahmin yükler — mevcut verileri SİLER
npm start        # http://localhost:3000
```

Demo girişleri: `yonetici / demo1234` (yönetici), `ahmet / demo1234` (oyuncu).
Demo olmadan başlatırsanız ilk kayıt olan kullanıcı yönetici olur.
Port: `PORT=8080 npm start`. Veritabanı: `data/tahminligi.db` (`DB_PATH` ile değiştirilebilir).

## Özellikler

- **Skor tahmini**: 34 haftalık fikstür (18 takım), maç başlayana kadar değiştirilebilir, başlayınca kilitlenir.
- **Puanlama** (yönetimden değiştirilebilir): tam skor 5, gol farkı 3, sonuç 2.
- **Joker ×2**: haftada bir maçın puanı ikiye katlanır.
- **Sürpriz bonusu**: oyuncuların %20'sinden azının bildiği sonucu bilene +1.
- **Sıralamalar**: genel (sıra değişimi oklarıyla), haftalık, aylık, özel lig bazında; podyum.
- **Özel ligler**: davet kodu, kurucu üye çıkarabilir, davet mesajı kopyalama.
- **Sezon tahmini**: şampiyon + gol kralı, kilit tarihi, topluluk favorileri.
- **Maç detayı**: topluluk 1/X/2 dağılımı ve popüler skorlar (maç başlayınca açılır), tüm tahminler, yorumlar, son 5 maç, bu sezonki karşılaşmalar.
- **İstatistik önerisi**: Poisson modeliyle beklenen gol, en olası skor ve 1/X/2 olasılıkları; "boşları öneriyle doldur".
- **Puan durumu**: sonuçlardan otomatik lig tablosu ve form.
- **Profil**: haftalık puan grafiği (ortalamaya karşı), tahmin dağılımı, rozetler, kafa kafaya karşılaştırma.
- **Yönetim**: sonuç girişi (puanlar anında hesaplanır), maç saati değiştirme/ekleme/silme, puan ayarları, sezon sonucu, takım adları/renkleri, yönetici atama, üyenin görünen adını değiştirme, şifre sıfırlama, üye silme, tüm özel ligleri ve sıralamalarını görme.
- Açık/koyu tema, mobil uyumlu, kaydedilmemiş tahmin uyarısı, geri sayımlar.

## Gerçek fikstür (otomatik)

Süper Lig fikstürü, maç saatleri, stadyumlar, takım logoları ve sonuçlar TheSportsDB'den çekilir (`sync.js`):
- İlk açılışta ve günde bir **tam eşitleme** (~4 dk; ücretsiz anahtar dakikada ~10 istek kabul ediyor).
- 10 dakikada bir **güncel haftalar** yenilenir; maç bitince skor gelir ve puanlar otomatik hesaplanır.
- **Canlı skor** (`live.js`): maç oynanırken ESPN'in açık skor tablosundan dakikada bir skor ve dakika alınır. Kartlarda kırmızı CANLI rozeti ve tahminin "şu an" kaç puan getirdiği görünür, açık sayfa kendini yeniler. Maç bitince son skor yazılır, puanlar hemen hesaplanır (TheSportsDB farklı sonuç getirirse onunki geçerli olur). Kapatmak için `LIVE=0`.
- **Canlı sıralama**: maç oynanırken genel, haftalık, aylık ve özel lig sıralamaları geçici puanlarla yeniden dizilir (kırmızı "+N", canlı yer değişimi okları). Maç bitince puanlar kesinleşir.
- Ertelenen/saati değişen maçlar otomatik güncellenir. Yönetim → Sonuçlar'dan elle tetiklenebilir.
- Ayarlar (ortam değişkeni): `SYNC=0` (kapat, örnek fikstür), `TSDB_KEY` (premium anahtar), `TSDB_SEASON` (ör. `2026-2027`), `SYNC_INTERVAL_MIN`.
- `--use-system-ca` bayrağı, HTTPS trafiğini denetleyen antivirüs/proxy sertifikalarına güvenmek için gereklidir (npm betikleri ve `baslat.bat` içinde var).

## Notlar

- `npm run demo` gerçek sonuçlara dokunmaz; sadece örnek kullanıcı ve tahminleri yeniden oluşturur (önce fikstür yüklenmiş olmalı).
## Yayına alma (Render + Turso, ücretsiz)

- Render ücretsiz planda diski sildiği için veriler Turso'da saklanır (`cloud.js`). `TURSO_DATABASE_URL` tanımlıysa uygulama bellekte çalışır, her değişikliği Turso'ya yazar ve açılışta geri yükler. Yerelde tanımlı değildir, `data/` kullanılır.
- Render → New → Blueprint ile depo seçilir; `render.yaml` ayarları getirir. `TURSO_DATABASE_URL` ve `TURSO_AUTH_TOKEN` elle girilir.
- Yönetici: kullanıcı adı `yonetici`, şifre Render → Environment → `ADMIN_PASSWORD`. Yayında ilk kayıt olan yönetici **olmaz**.
- Aynı Turso veritabanına aynı anda tek sunucu bağlanabilir; yenisi açılınca eskisi kapanır.
- Başka bir HTTPS vekili arkasında: `TRUST_PROXY=1`.
