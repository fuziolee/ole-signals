# Laporan cacat ronde fantom WIN V8 (R103b-phantom)

Perintah parent 2026-12-05 20:23 WIB. Ronde perbaikan untuk cacat yang
terbukti live V8 (2026-12-05 14:38-14:39 WIB). JANGAN commit, JANGAN
deploy, JANGAN ubah live. JANGAN sentuh file fix14 (commit 36d7b25).

## 1. Ringkasan

Salinan SELL pengganti (copies id 032aee6a-cfb0-4838-a961-82800b7f7624,
binance_order_id 1000000315821286) GAGAL kirim (order_status 'failed',
order_error 'unknown'; Binance tidak mencatat trade apa pun), tapi app
menampilkan salinan itu di riwayat Follower sebagai "WIN +$150, +36 poin,
+3R, TP tersentuh 14.39" dan notifikasi "BTCUSDT SELL mencapai Take Profit:
+$150,00 (+3,00R)" ikut terkirim. Sinyal itu sendiri settle WIN dari
sampling harga (sql/57), itu desain fix8-B, bukan cacat. Kelas yang sama
dengan fantom V6 (WIN tanpa order) dan ghost settle V4-1, tapi lebih
parah karena notifikasi ikut terkirim.

Perbaikan (tiga lapis, pertahanan berlapis):
- SQL sql/59: guard never_sent diperluas ke salinan order_status
  'failed' apa pun binance_order_id-nya; notifikasi tp_sl penyalin
  mengecualikan salinan 'failed'.
- Klien js/app.js: helper baru copyJournalOutcome; baris riwayat salinan
  gagal menampilkan "Pengiriman gagal" (netral, tanpa $/poin/R, tanpa
  label "TP/SL tersentuh").
- index.html: ?v 129 ke 130 (kedua link, mengikuti pola ronde).

## 2. Diagnosis

Rantai penyebab, tiga mata rantai (detail lengkap + bukti kode di plan
visual-diff/r103b-phantom-plan.md pasal 1):

- D1. Guard never_sent fix13-B (sql/57 baris 216-235) mengunci
  `binance_order_id IS NULL`. Baris fantom V8 punya binance_order_id
  NON-NULL karena ID ditulis sebelum penempatan (pola tulis-dulu fix6
  D2), jadi guard melewatinya dan update tutup umum menutupnya seperti
  salinan yang berdagang. Keadaan akhir baris sudah benar (closed /
  failed / 'unknown'); yang salah adalah perlakuan hilir.
- D2. Notifikasi tp_sl penyalin (sql/57 baris 266-272) tidak punya
  filter order_status sama sekali: semua salinan sinyal kecuali trader
  mendapat notifikasi hasil trading.
- D3. Baris riwayat follower (js/app.js journalRowHtml ~4195-4225)
  memakai profit sinyal untuk semua salinan pada sinyal tertutup,
  tanpa memeriksa order_status. Overlay detail TIDAK kena (sudah
  menampilkan "Pengiriman gagal").

Invarian yang dipakai: order_status 'failed' berarti TIDAK ADA paket
live di Binance (dibuktikan dari jalur send-order markFailed dan
perilaku sync yang sengaja tidak menulis 'failed' bila paket lama
masih live; lihat plan pasal 0).

Asal ID pada baris 'failed' BELUM TERBUKTI dari kode saja. Hipotesis
terbaik: replace ganda (klien + sync), run pertama menempatkan
entry+TP dan menulis ID + 'sent', run kedua gagal -2021 sesudah
membatalkan paket lama, lalu markFailed menulis 'failed' tanpa
menyentuh kolom ID; -2021 tidak ada di BINANCE_CODE_MAP sehingga
mapBinanceCode mengembalikan 'unknown', cocok persis dengan
order_error baris. Pembuktian pasti butuh Edge Logs send-order/sync
~07:38 UTC (tugas browser parent, di luar ronde ini). Perbaikan tidak
bergantung pada hipotesis ini: penentunya order_status, bukan ID.

Selisih statistik +$150 (masuk saldo simulasi tapi tidak ke akumulasi
profit/Total R/profit Des/profit BTCUSDT) kemungkinan staleness UI:
saldo dihitung server (recalc_trader_progress, replay penuh), angka
lain dihitung klien (js/stats.js computeStats) dari daftar sinyal yang
diambil sebelum 14:39. Ronde ini tidak mengubah stats.js maupun
recalc. Verifikasi saat uji live: refresh dulu sebelum membaca
statistik; bila +$150 muncul, selesai (bukan cacat).

## 3. Perubahan

File ronde (satu-satunya yang berubah):
- visual-diff/r103b-phantom-plan.md (baru): diagnosis + desain + opsi
  baris fantom + celah tetangga.
- sql/59_r103b_phantom_settle_guard.sql (baru): badan settle_signals()
  disalin dari sql/57; IDENTIK kecuali header + 2 blok bertanda
  R103b-phantom (guard WHERE diperluas + predikat notifikasi).
  Grant ditegaskan ulang seperti sql/57 (hanya service_role). Tidak
  ada tabel/indeks/kolom baru. Tidak ada file .ts yang disentuh.
- sql/tests/59_r103b_phantom_settle_guard_tests.sql (baru): 5 kasus
  P1-P5, 28 cek (cermin tests/57).
- js/app.js: helper copyJournalOutcome (baru, 8 baris) + 3 titik pakai
  di journalRowHtml (failedOutcome, resCls, res, closedLbl). Tidak ada
  kunci i18n baru (pakai ulang cpOrderFailed). Overlay detail dan
  seksi "Salinan saya" tidak diubah (sudah benar).
- index.html: ?v 129 ke 130 (kedua link).
- visual-diff/r103b-phantom-verify.mjs (baru) + laporan ini.

Di luar lingkup (dicatat di plan pasal 4, tidak dibangun): salinan
'sent'/'cancelled_signal' yang tidak terisi tetap menampilkan profit
sinyal (butuh keputusan model hasil); balapan notifikasi bila salinan
menjadi 'failed' SESUDAH settle; asal ID baris 'failed' (butuh Edge
Logs). Aturan paywall, level, duplikat tidak diubah.

Baris fantom yang sudah ada: REKOMENDASI BIARKAN (plan pasal 3,
opsi A). Baris salinannya sudah benar (closed/failed/'unknown');
sinyal WIN adalah settlement harga yang dirancang; notifikasi yang
salah tidak punya jalur hapus di app. Perbaikan klien membuat baris
itu tampil benar ("Pengiriman gagal") tanpa menyentuh data. Opsi B
(hapus notifikasi lewat SQL manual) hanya bila user memerintahkan.

## 4. Verifikasi

Harness visual-diff/r103b-phantom-verify.mjs (node langsung jalan):
- E1: 0 em dash baru (byte-level chr(0x2014) pada baris added + isi
  penuh file baru).
- S1a: hanya 7 file ronde yang berubah; sql hanya [59, tests/59];
  js hanya [js/app.js]; index.html tersentuh; fungsi Edge + file
  fix14 + sql lain beku.
- S1b: node --check harness; ?v=130 di kedua link; sql/59 berisi
  kedua predikat baru + grant service_role, tanpa tabel/indeks baru;
  badan sql/59 identik sql/57 kecuali 2 blok bertanda (dibuktikan
  dengan normalisasi lalu bandingkan).
- N1-N8: extract-and-eval sumber ASLI (copyJournalOutcome +
  copyOrderStatusText dari js/app.js, STR + t dari js/i18n.js):
  failed (ber-ID cermin V8, tanpa ID, gagal+dicabut) -> override
  gagal; sent/tp_hit/null/tanpa order_status -> null.
- N9 (statis): 3 titik pakai helper ada di journalRowHtml; overlay
  detail tetap pakai cpOrderFailed/copyOrderStatusText.
- B1/B2 (scratch PG 18.6 PyPI, port 5433): REPRO rantai+57 ->
  26 PASS / 2 FAIL (hanya P1-notif-copy + P2-notif-copy, bukti tes
  mendeteksi cacat); FIX rantai+57+59 -> 28 PASS / 0 FAIL.
  Kasus: P1 cermin V8 (SELL, failed ber-ID 1000000315821286,
  error 'unknown') -> tidak ada notifikasi penyalin; P2 failed
  tanpa ID + error 'risk' -> tidak ada notifikasi penyalin, error
  dipertahankan; P3 sent -> notifikasi tetap ada; P4 tp_hit -> WIN
  via fill-override + notifikasi tetap ada; P5 tanpa salinan ->
  WIN + notifikasi trader tetap ada. Semua sinyal tetap WIN
  (sinyal settle dari harga, tidak diubah).
- TIDAK ADA bagian browser: perubahan klien 5 baris di satu fungsi;
  perilaku render dibuktikan N + S1. Uji visual live menyusul
  pasca-deploy bila parent meminta.

## 5. Regresi

- Jalur normal dipertahankan (dibuktikan B): salinan 'sent' dan
  'tp_hit' tetap mendapat notifikasi tp_sl; sinyal tetap settle WIN
  dari harga; notifikasi trader tetap ada di semua kasus; ringkasan
  settle wins 5 / losses 0 / activated 0.
- Sinyal tanpa salinan (P5) ikut sampel seperti semula.
- Overlay detail tidak berubah (N9): ringkasan salinan dan seksi
  "Salinan saya" sudah menampilkan "Pengiriman gagal" sebelum ronde
  ini dan tetap begitu.
- Tidak ada perubahan pada fungsi Edge (settle/sync/send-order),
  pada sql/57, maupun pada aturan lain (paywall, level, duplikat).
- Regresi harness ronde lama TIDAK dijalankan: ronde ini tidak
  menyentuh fungsi Edge maupun sql/57 (badan sql/59 dibuktikan
  identik sql/57 kecuali 2 blok di S1b; kasus P3/P4/P5 adalah
  regresi langsung atas perilaku sql/57).

## 6. Hasil harness

Dijalankan 2026-12-05 (node visual-diff/r103b-phantom-verify.mjs):
**14/14 PASS, 0 FAIL** (2,3 detik).
- E1 PASS: 0 em dash baru di 7 file ronde.
- S1a PASS: hanya file ronde yang berubah; sql [59, tests/59];
  js [js/app.js]; index.html tersentuh; fungsi Edge + file fix14 +
  sql lain beku.
- S1b PASS: node --check harness OK; ?v=130 di kedua link; sql/59
  berisi kedua predikat baru + grant service_role, tanpa tabel/indeks
  baru; badan sql/59 identik sql/57 kecuali 2 blok bertanda.
- N1-N9 PASS: failed (ber-ID cermin V8, tanpa ID, gagal+dicabut) ->
  override gagal; sent/tp_hit/null/tanpa order_status -> null;
  3 titik pakai ada di journalRowHtml; overlay detail tidak berubah.
- B1 PASS (REPRO rantai+57): 26 PASS / 2 FAIL / 28 total, FAIL
  hanya P1-notif-copy + P2-notif-copy, bukti tes mendeteksi cacat.
- B2 PASS (FIX rantai+57+59): 28 PASS / 0 FAIL / 28 total.

Jejak perbaikan saat iterasi (jujur): run pertama 10/14, E1 gagal
(2 em dash di laporan ini), S1b gagal (normalisasi badan tidak
membuang baris komentar lanjutan bertanda), B1/B2 gagal (mark awal
sama dengan entry sehingga create_signal menolak semua sinyal).
Ketiganya diperbaiki (em dash dibersihkan, tiap baris komentar baru
diberi tag R103b-phantom, mark awal dipindah dari entry + insert
test_state diguard supaya satu setup gagal tidak menggugurkan
seluruh blok), lalu run kedua 13/14 dan run ketiga 14/14.

## 7. Catatan jujur

- Asal ID baris 'failed' belum terbukti (pasal 2): hipotesis replace
  ganda + -2021 ke 'unknown' cocok dengan semua bukti, tapi
  pembuktian pasti butuh Edge Logs ~07:38 UTC. Bila ternyata ada
  jalur yang menulis ID tanpa menempatkan order, itu cacat tulis-dulu
  terpisah (ronde berikut).
- Selisih statistik +$150 kemungkinan staleness UI (pasal 2):
  verifikasi dengan refresh sebelum membaca statistik pada uji live.
- Notifikasi yang sudah terkirim tidak bisa ditarik; rekomendasi
  biarkan sebagai catatan historis bug (pasal 3, opsi A).
- Celah tetangga (pasal 3): salinan 'sent'/'cancelled_signal' yang
  tidak terisi masih menampilkan profit sinyal; itu keputusan model
  hasil, bukan bagian ronde ini.
- Deploy: sql/59 diterapkan lewat SQL Editor (satu run, file kecil);
  fungsi TIDAK di-redeploy ronde ini; klien di-upload via GitHub
  (js/app.js + index.html ?v=130). Uji live pasca-deploy: fixture
  cermin V8 (kirim SELL, gagalkan kirim, biarkan sinyal settle) +
  periksa riwayat follower + lonceng, bila parent memerintahkan.

## 8. Review parent (LULUS, 2026-12-05 20:40 WIB)

- Baca plan + laporan ini + diff scope baris-per-baris. Diff klien bersih dan minimal: helper baru copyJournalOutcome (memakai ulang copyOrderStatusText, tanpa kunci i18n baru) + 3 titik pakai di journalRowHtml; index.html hanya ?v 129 ke 130 di kedua link. Tidak ada perubahan lain di js/app.js.
- Harness dijalankan ulang parent: 14/14 PASS (2,1 detik), sama dengan klaim builder. B1 REPRO gagal tepat di P1-notif-copy + P2-notif-copy (tes mendeteksi cacat), B2 FIX 28/0.
- Verifikasi independen parent atas badan sql/59 (normalisasi komentar + spasi, buang baris bertanda R103b-phantom): diff terhadap sql/57 hanya 2 perubahan yang dimaksud, yaitu WHERE guard (binance_order_id is null ATAU order_status = 'failed') dan predikat notifikasi (c.order_status <> 'failed'). Grant ditegaskan ulang (revoke public, service_role), tanpa tabel/indeks baru. Klaim "identik kecuali 2 blok" terbukti benar.
- Scope bersih: file ronde hanya 7 (plan, sql/59, tests/59, harness, laporan, js/app.js, index.html); file fix14 tidak tersentuh (S1a + git status). Satu exec exitCode 1 di catatan runtime adalah run harness pertama builder (10/14), sudah didokumentasikan di §6 dan diperbaiki; run akhir parent 14/14.
- Diagnosis dinilai jujur: asal ID baris 'failed' dinyatakan belum terbukti (hipotesis replace ganda + -2021 ke 'unknown'), perbaikan tidak bergantung padanya; selisih statistik +$150 dinyatakan kemungkinan staleness UI dengan cara verifikasi (refresh) yang jelas; celah tetangga (a)-(d) dicatat tanpa dibangun.
- Keputusan baris fantom (opsi A BIARKAN, plan §3) dan deploy ronde ini BELUM diperintahkan user; deploy menunggu perintahnya. Urutan deploy aman terhadap fix14: fix14 tidak mengubah file klien (?v tetap 129), ronde ini menaikkan ?v ke 130; keduanya tidak bentrok. Langkah deploy bila diperintahkan: sql/59 lewat SQL Editor (satu run) + upload GitHub js/app.js + index.html, tanpa redeploy fungsi; uji live fixture cermin V8 sesudahnya bila diperintahkan.
- Status: build + review LULUS. Deploy menunggu perintah user.
