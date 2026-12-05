# Plan ronde fantom WIN V8 (R103b-phantom)

Perintah parent 2026-12-05 20:23 WIB. Cacat terbukti live V8 (14:38-14:39 WIB):
salinan SELL pengganti (copies id 032aee6a-cfb0-4838-a961-82800b7f7624,
binance_order_id 1000000315821286) gagal kirim (order_status 'failed',
order_error 'unknown'; Binance tidak mencatat trade apa pun), tapi app
menampilkan salinan itu di riwayat Follower sebagai "WIN +$150, +36 poin,
+3R, TP tersentuh 14.39" dan notifikasi "BTCUSDT SELL mencapai Take Profit:
+$150,00 (+3,00R)" ikut terkirim. Sinyal itu sendiri settle WIN dari
sampling harga (sql/57). Kelas yang sama dengan fantom V6 (WIN tanpa order)
dan ghost settle V4-1, tapi lebih parah karena notifikasi ikut terkirim.

JANGAN commit, JANGAN deploy, JANGAN ubah live. JANGAN sentuh file fix14
(3 file fungsi + 3 file visual-diff fix14, commit 36d7b25). Ronde ini hanya:
sql/59 (+ tests/59), js/app.js, index.html (?v 129 ke 130), plan, harness,
laporan. Tanpa perubahan fungsi Edge apa pun (settle/sync index.ts adalah
file fix14; perbaikan server dikerjakan di SQL, bukan di fungsi).

## 0. Batasan lingkup (dibaca dulu sebelum membangun)

- Yang diperbaiki: salinan yang TIDAK PERNAH berdagang tidak dibukukan WIN
  dan tidak mendapat notifikasi tp_sl. Kriteria persis: order_status =
  'failed' (apa pun binance_order_id-nya) ATAU binance_order_id NULL
  (tidak pernah terkirim). Sinyal itu sendiri TETAP settle dari harga
  (keputusan desain fix8-B, tidak diubah).
- Yang TIDAK diubah ronde ini: aturan paywall, level/R/statistik, deteksi
  duplikat, jalur kirim/sync (F-06, gap-close, fix12), cabang 'partial',
  dan hasil salinan 'sent'/'cancelled_signal' yang tidak terisi (lihat
  pasal 4: celah tetangga yang butuh keputusan produk, bukan bug yang
  sama persis).
- Invarian yang dipakai dan sudah dibuktikan dari kode (bukan asumsi):
  order_status 'failed' berarti TIDAK ADA paket live di Binance.
  Bukti: send-order markFailed hanya dipanggil sebelum penempatan entry
  atau sesudah paket lama dibatalkan (binance-send-order/index.ts:153-163,
  276, 339); sync sengaja TIDAK menulis 'failed' bila paket lama masih
  live (binance-sync-orders/index.ts:600-627, komentar "JANGAN 'failed':
  baris 'failed' keluar dari batch"); 'replacing' tanpa order id jadi
  'failed'/'no_order' (:488-490); 'sending' basi tanpa id jadi
  'failed'/'stale_sending' (:278-282). Baris 'failed' keluar dari batch
  sync (:665) dan dari kedua fase cancel pass settle (fix14: fase 1
  sent/partial/replacing, fase 2 filled/tp_hit/sl_hit), jadi penanda
  'failed' stabil sesudah ditulis.

## 1. Diagnosis (terbukti dari kode + keadaan baris live)

Rantai penyebab, tiga mata rantai (semuanya harus putus supaya fantom
tidak terulang):

### D1. Guard never_sent fix13-B buta terhadap ID tulis-dulu

sql/57 (settle_signals, langkah tutup, baris 216-235): guard menandai
salinan tanpa order sebagai closed + failed + never_sent HANYA bila
`binance_order_id IS NULL`. Baris fantom V8 punya binance_order_id
NON-NULL (1000000315821286, ditulis sebelum penempatan; pola tulis-dulu
fix6 D2), jadi guard melewatinya. Baris itu lalu ditutup oleh update
tutup umum (baris 236-239: semua salinan 'copied' jadi status 'closed')
tanpa membedakan pernah berdagang atau tidak. Keadaan akhir baris
(parent cek REST 14:44 WIB): status 'closed', order_status 'failed',
order_error 'unknown', barisnya sendiri sudah benar; yang salah adalah
perlakuan terhadapnya di hilir (notifikasi + tampilan).

Catatan asal ID (JUJUR: belum terpecahkan dari kode saja): ID
1000000315821286/296 adalah ID algo yang ditetapkan Binance saat POST,
tapi agen V8 tidak menemukannya di Conditional History dan tidak ada
fill sesudah 14:19:00. Jalur kode yang bisa menulis ID ke baris HANYA
jalur sukses (send-order :343-352, sync :630-640: tulis ID + 'sent'
bila res.ok). Jalur gagal (markFailed :153-163, sync :626-627) TIDAK
menulis ID. Hipotesis yang paling cocok dengan semua bukti: replace
berjalan DUA kali (klien + sync, balapan klaim 'replacing'); run pertama
menempatkan entry+TP dan menulis ID + 'sent'; run kedua membaca baris
lama, membatalkan paket lama, lalu POST entry baru ditolak -2021 (mark
sudah jatuh menembus trigger 45.063,20) dan markFailed. -2021 TIDAK ada
di BINANCE_CODE_MAP (binance-orders.ts:106-121), jadi mapBinanceCode
mengembalikan 'unknown', cocok persis dengan order_error baris.
Lalu entry+TP run pertama dibatalkan (oleh cancel pass settle saat
sinyal settle WIN 14:39, atau oleh pembersihan legs.failedLeg), sehingga
saat agen memeriksa (14:39-14:43) Open Orders 0 dan history tidak
menampilkannya (atau pencarian history melewatkannya). Pembuktian pasti
butuh Edge Logs send-order/sync ~07:38 UTC (tugas browser parent, di
luar ronde ini). Perbaikan di pasal 2 TIDAK bergantung pada hipotesis
ini: ia bekerja untuk kedua kemungkinan (ID basi dari order yang sudah
dibatalkan, maupun ID dari order yang tidak pernah ada), karena
penentunya adalah order_status 'failed', bukan ID.

### D2. Notifikasi tp_sl tanpa filter order_status

sql/57 baris 266-272: notifikasi penyalin dipilih dari SEMUA baris
copies sinyal itu (hanya mengecualikan trader sendiri). Tidak ada filter
order_status maupun binance_order_id. Guard never_sent berjalan SEBELUM
notifikasi di iterasi yang sama, jadi saat notifikasi ditulis, salinan
tidak-terkirim SUDAH ber-order_status 'failed', predikat
`c.order_status <> 'failed'` saja sudah cukup menutup keduanya
(never_sent lama + failed ber-ID baru). Notifikasi trader TIDAK diubah
(hasil WIN/LOSS tetap publik, keputusan user).

### D3. Baris riwayat follower memakai profit sinyal tanpa syarat

js/app.js journalRowHtml (baris ~4195-4225): untuk salinan pada sinyal
tertutup (WIN/LOSS), `res` selalu profit_usd + profit_pips + r_value
SINYAL, tanpa memeriksa order_status salinan. `cpStatusHtml` (status
pengiriman) hanya dirender bila sinyal PENDING/AKTIF (kecuali label
'revoked' dan perkiraan Q4). Jadi salinan gagal pada sinyal WIN tampil
"WIN +$150, +36 poin, +3R" dan label "TP tersentuh 14.39" (closedLbl
dtTP dari status sinyal). Overlay detail TIDAK kena: ringkasan salinan
(app.js:2730) memakai `failed ? t('cpOrderFailed') : ...` dan seksi
"Salinan saya" (app.js:3749) memakai copyOrderStatusText, keduanya
sudah menampilkan "Pengiriman gagal". Hanya baris jurnal yang salah.
Helper copyOrderStatusText (app.js:2395-2410) sudah memetakan 'failed'
ke kunci cpOrderFailed ('Pengiriman gagal', js/i18n.js:253), dipakai
ulang, tanpa kunci i18n baru.

### D4. Selisih statistik +$150 (bukan bug kedua, kemungkinan staleness)

Agen V8 mencatat +$150 masuk saldo simulasi ($10.070,78) tapi tidak ke
akumulasi profit (-$79,22), Total R, profit Des, profit BTCUSDT.
Penjelasan yang paling cocok: saldo (trader_progress.balance_usd)
dihitung server oleh recalc_trader_progress (sql/18: replay penuh
profit_usd semua sinyal WIN/LOSS, jadi +$150 ikut), sedangkan akumulasi
profit/Total R/profit bulanan dihitung KLIEN (js/stats.js computeStats)
dari daftar sinyal yang diambil browser, daftar itu diambil sebelum
14:39 sehingga +$150 belum ada di dalamnya. BUKTI TIDAK LANGSUNG:
trader_progress tidak punya kolom total profit (per summary parent),
jadi angka -$79,22 pasti dari klien. Verifikasi saat uji live: refresh
dulu sebelum membaca statistik; bila +$150 muncul, selesai (bukan
cacat). Ronde ini TIDAK mengubah stats.js maupun recalc. Bila refresh
tidak memperbaiki, itu ronde terpisah.

## 2. Desain perbaikan (tiga lapis, pertahanan berlapis)

### F1. SQL sql/59 (salin penuh badan sql/57 + dua blok bertanda)

File baru sql/59_r103b_phantom_settle_guard.sql: `create or replace
function public.settle_signals()` dengan isi IDENTIK sql/57 kecuali dua
blok bertanda "R103b-phantom". Grant ditegaskan ulang seperti sql/57
(hanya service_role). Tidak ada tabel/indeks/kolom baru.

- Blok 1, guard (sql/57 baris 216-235): perluas WHERE guard never_sent
  dari `binance_order_id is null` menjadi
  `(binance_order_id is null OR order_status = 'failed')`. Salinan yang
  kena: closed + failed + order_error dipertahankan
  (coalesce(nullif(order_error, ''), 'never_sent')). Untuk salinan
  'failed' ber-ID, order_error sudah berisi kode nyata ('unknown' di
  V8) dan dipertahankan; untuk salinan tanpa order dan tanpa error,
  'never_sent' seperti lama. Guard tetap berjalan SEBELUM update tutup
  umum dan SEBELUM notifikasi, dengan filter status='copied'.
- Blok 2, notifikasi penyalin (sql/57 baris 266-272): tambah predikat
  `and c.order_status <> 'failed'` pada select notifikasi penyalin.
  Satu predikat cukup karena guard sudah menandai semua salinan tidak
  berdagang sebagai 'failed' sebelum titik ini (D2). Salinan
  order_status NULL (tidak pernah dicoba kirim) ikut tersaring oleh
  `<> 'failed'` (NULL menghasilkan NULL, baris tidak terpilih), arah
  fail-closed yang benar: jangan beri notifikasi hasil trading kepada
  salinan yang tidak berdagang. Notifikasi trader TIDAK berubah.
- Yang TIDAK diubah di sql/59: rumus profit/R/poin, fill-override
  (guard arah), aktivasi, kedaluwarsa, audit, recalc level, dan sinyal
  tetap settle dari harga (WIN V8 +$150 pada sinyal dibiarkan berdiri,
  sesuai desain fix8-B; yang diperbaiki adalah perlakuan SALINAN).

### F2. Klien js/app.js (helper murni + tiga titik pakai)

Satu sumber kebenaran keputusan render, di dekat copyOrderStatusText
(app.js ~2412):
```js
// Ronde phantom (V8): salinan yang gagal kirim tidak punya hasil
// trading. Baris riwayatnya menampilkan status gagal, bukan profit
// sinyal. Mengembalikan override {res, resCls, closedLbl} atau null
// bila bukan salinan gagal (pemanggil memakai hasil sinyal biasa).
function copyJournalOutcome(copy) {
  if (!copy || copy.order_status !== 'failed') return null;
  return { res: copyOrderStatusText(copy), resCls: '', closedLbl: null };
}
```
Di journalRowHtml (~4195-4225), tiga titik pakai, tanpa mengubah jalur
lain:
- `const failedOutcome = opts.isCopy ? copyJournalOutcome(opts.copy) : null;`
  sebelum resCls.
- resCls: `failedOutcome ? failedOutcome.resCls : (sig.status === 'WIN'
  ? 'pips-pos' : sig.status === 'LOSS' ? 'pips-neg' : '')` (netral,
  bukan hijau WIN).
- res: cabang pertama `if (failedOutcome) { res = esc(failedOutcome.res); }`
  sebelum cabang PENDING/AKTIF, baris gagal menampilkan "Pengiriman
  gagal", tanpa $/poin/R.
- closedLbl: `failedOutcome ? failedOutcome.closedLbl : (sig.status ===
  'WIN' ? t('dtTP') : ...)`, label "TP tersentuh"/"SL tersentuh"
  dihilangkan untuk salinan gagal (salinan itu tidak punya hasil
  tutup); tanggal posting/aktivasi di timeline tetap (fakta sinyal).
- statusPill DIBIARKAN menampilkan status sinyal (WIN): pill itu status
  sinyal, dan memang benar sinyalnya WIN; yang diperbaiki adalah hasil
  SALINAN (res + label tutup). Preseden: salinan 'revoked' juga
  mempertahankan pill sinyal + label dicabut di sampingnya.
- Tidak ada kunci i18n baru (pakai ulang cpOrderFailed). Overlay detail
  dan seksi "Salinan saya" TIDAK diubah (sudah benar, D3).

### F3. ?v 129 ke 130 (index.html, kedua link, mengikuti pola ronde)

Pola ronde lalu: ?v naik satu angka per ronde dan diterapkan ke kedua
link (css + js) bersama (bukti: fix11 128 ke 129 di kedua link).
Ronde ini hanya app.js yang berubah, tapi ikuti pola yang sama:
style.css?v=130 dan app.js?v=130. Deploy meng-upload index.html
bersama js/app.js (pelajaran R52).

### Yang TIDAK dilakukan ronde ini (dicatat, bukan disembunyikan)

- Tidak menyentuh supabase/functions/ apa pun (settle/sync index.ts
  adalah file fix14). Sync tidak perlu diubah: ia tidak pernah
  membukukan WIN (tp_hit/sl_hit hanya dari fill yang terdeteksi) dan
  tidak mengirim notifikasi tp_sl; baris 'failed' keluar dari batch-nya.
- Tidak mengubah model hasil salinan 'sent'/'cancelled_signal' yang
  tidak terisi (lihat pasal 4).
- Tidak menambah kolom/prosedur/kunci i18n baru.

## 3. Baris fantom yang sudah ada (032aee6a): biarkan atau koreksi?

Fakta: baris salinan itu sendiri SUDAH benar (status 'closed',
order_status 'failed', order_error 'unknown'); tidak ada data salinan
yang salah. Sinyal WIN +$150 adalah settlement harga yang dirancang
(fix8-B) dan dibiarkan. Satu-satunya artefak yang salah dan tidak bisa
diperbaiki kode adalah baris notifikasi tp_sl (+$150) yang sudah
terkirim, notifikasi tidak punya jalur hapus/ubah di app (hanya
tandai-baca; preseden V6-B: riwayat tidak bisa dihapus lewat UI).

- Opsi A (REKOMENDASI): BIARKAN data apa adanya. Perbaikan F2 membuat
  baris itu tampil benar ("Pengiriman gagal") TANPA menyentuh data.
  Notifikasi yang salah tetap terlihat di lonceng sebagai catatan
  historis bug, preseden yang sama dengan data hantu V6 yang user
  perintahkan dibiarkan sebagai bukti (2026-12-04 23:18 WIB). Tanpa
  bedah data, tanpa risiko.
- Opsi B: KOREKSI lewat SQL manual (hapus baris notifikasi yang salah).
  Kontra: menghancurkan jejak bukti; penghapusan notifikasi tidak punya
  jalur produk; tidak ada yang didapat selain lonceng yang bersih
  (notifikasi lama tetap bisa dibaca user sebagai bukti). Hanya
  dilakukan bila user memerintahkan secara eksplisit.

Rekomendasi: opsi A. Bila user memilih B, itu satu DELETE manual, bukan
bagian ronde ini.

## 4. Celah tetangga (di luar lingkup, butuh keputusan produk)

- (a) Salinan 'sent' yang tidak pernah terisi pada sinyal yang settle:
  update tutup umum menutupnya (status 'closed', order_status tetap
  'sent') dan baris jurnal menampilkan profit sinyal, kelas yang sama
  dengan fantom ini (tidak pernah berdagang, dibukukan WIN). Bedanya:
  salinan itu PERNAH terkirim (order live lalu dibatalkan pass), jadi
  apakah hasilnya harus mengikuti sinyal atau kosong adalah keputusan
  MODEL HASIL, bukan bug kirim. tests/57 B6c/B7 sengaja mempertahankan
  perilaku ini (sent tanpa fill ikut sampel). JANGAN ubah ronde ini
  tanpa perintah.
- (b) Salinan 'cancelled_signal' (order dibatalkan pass saat sinyal
  berakhir): sama seperti (a), ikut tampil profit sinyal. Di luar
  lingkup.
- (c) Balapan notifikasi: salinan yang 'sent' saat settle lalu menjadi
  'failed' SESUDAH settle (hipotesis urutan kedua di D1) tetap mendapat
  notifikasi (tidak bisa ditarik). F1 menutup jalur yang teramati
  (failed SEBELUM settle); F2 menutup tampilan untuk semua kasus. Sisa
  risiko ini hanya hilang bila notifikasi dipindah ke sync (yang tahu
  fill), perubahan desain, bukan ronde ini.
- (d) Asal ID pada baris 'failed' (D1): butuh Edge Logs ~07:38 UTC
  untuk memastikan urutan replace ganda. Bila ternyata ada jalur yang
  menulis ID TANPA menempatkan order, itu cacat tulis-dulu terpisah
  (ronde berikut).

## 5. Rencana verifikasi (harness visual-diff/r103b-phantom-verify.mjs)

- E1: 0 em dash baru (byte-level chr(0x2014) pada baris added +
  isi penuh file baru).
- S1: hanya sql/59, sql/tests/59, js/app.js, index.html (?v 130),
  plan/harness/laporan yang berubah; file fix14 + fungsi lain + sql
  lain beku; node --check harness; TS tidak disentuh (tidak ada file
  .ts ronde ini).
- N (Node, tanpa browser): ekstrak copyJournalOutcome +
  copyOrderStatusText dari js/app.js asli + STR dari js/i18n.js asli,
  eval dengan stub minimal (copyDeliveryStatus, S); cek: failed ->
  {res 'Pengiriman gagal', resCls '', closedLbl null}; failed +
  revoked -> teks dicabut (preseden copyOrderStatusText); sent/tp_hit/
  null/undefined -> null (jalur sinyal biasa). S2 (statis): tiga titik
  pakai helper ada di journalRowHtml; overlay detail tidak diubah.
- B (SQL scratch PG, pola fix13): bangun rantai migrasi kanonis di
  scratch (PyPI postgresql-binaries, port 5433, seperti harness
  fix13; VM ini TIDAK punya psql sistem). REPRO = rantai + sql/57;
  FIX = rantai + sql/57 + sql/59. Kasus (satu sinyal per pair,
  cermin tests/57): P1 cermin V8 (SELL, salinan failed ber-ID
  1000000315821286 + error 'unknown') -> tidak ada notifikasi
  penyalin (REPRO: ada sehingga FAIL); P2 failed tanpa ID + error 'risk'
  -> tidak ada notifikasi penyalin, order_error 'risk' dipertahankan;
  P3 sent tanpa fill -> notifikasi penyalin TETAP ada (regresi jalur
  normal); P4 tp_hit -> sinyal WIN via fill-override + notifikasi
  TETAP ada; P5 tanpa salinan -> sinyal ikut sampel + notifikasi
  trader tetap ada. Semua sinyal tetap WIN (sinyal settle dari harga,
  tidak diubah). Assert juga baris salinan P1/P2: closed/failed +
  error dipertahankan.
- Tanpa bagian browser (perubahan klien 5 baris di satu fungsi;
  perilaku render dibuktikan N + S2; uji visual live menyusul di
  fixture pasca-deploy bila parent meminta).

## 6. Kejujuran dan pertanyaan terbuka

- Asal ID baris 'failed' belum terbukti (D1): hipotesis replace ganda
  + -2021 ke 'unknown' cocok dengan semua bukti, tapi pembuktian pasti
  butuh Edge Logs. Perbaikan tidak bergantung padanya.
- Selisih statistik +$150 kemungkinan staleness UI (D4): verifikasi
  dengan refresh sebelum membaca statistik pada uji live.
- Notifikasi yang sudah terkirim tidak bisa ditarik (pasal 3, opsi A).
- Deploy: sql/59 diterapkan lewat SQL Editor (satu run, file kecil);
  fungsi TIDAK di-redeploy ronde ini; klien di-upload via GitHub
  (js/app.js + index.html ?v=130). Uji live pasca-deploy: fixture
  cermin V8 (kirim SELL, gagalkan kirim, biarkan sinyal settle) +
  periksa riwayat follower + lonceng, bila parent memerintahkan.
