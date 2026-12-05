# Plan ronde R103b-fix15: petakan -2021 ke `trigger_passed`

Perintah parent 2026-12-05 23:09 WIB. User memilih opsi 1 (diputuskan
2026-12-05 23:08 WIB): petakan error Binance -2021 ke kode yang bisa
dibaca manusia. JANGAN commit, JANGAN deploy, JANGAN sentuh live.
Lingkup: `supabase/functions/_shared/binance-orders.ts`, `js/app.js`,
`js/i18n.js`, `index.html`, harness, plan, report. Tanpa SQL, tanpa
perubahan perilaku eksekusi, tanpa market fallback, tanpa ubah alur
replace/kirim.

## 0. Fakta awal (terverifikasi parent dari kode + log)

- Penyebab 'Pengiriman gagal' V8 TERBUKTI (phantom report §12): replace
  kedua dieksekusi 07:39:02 UTC, POST entry baru ditolak Binance -2021
  ("Order would immediately trigger", mark sudah jatuh di bawah entry
  45.063,20 dalam 2,5 menit), lalu markFailed menulis order_status
  'failed' + order_error 'unknown' tanpa menyentuh kolom ID.
- -2021 TIDAK ADA di BINANCE_CODE_MAP
  (binance-orders.ts:106-121); mapBinanceCode (baris 123-125)
  mengembalikan "unknown" untuk kode yang tidak ada di peta.
- Klien hari ini TIDAK PERNAH merender string order_error dari DB
  (grep `order_error` di js/app.js: 0 hasil). Satu-satunya pemetaan
  kode ke teks Indonesia adalah `sendErrorMessage(res)` (app.js:2428),
  dipakai dialog salin (2673, 2741) dan toast kirim/ulang/batal
  (2762, 2831, 2855, 4369). Baris riwayat salinan gagal menampilkan
  status "Pengiriman gagal" saja (copyOrderStatusText, status-only,
  app.js:2395); ronde ini TIDAK mengubah baris itu (di luar lingkup).

## 1. Audit call site mapBinanceCode (semua tempat yang bisa menerima -2021)

| Lokasi | Bisa terima -2021? | Alasan |
|---|---|---|
| binance-orders.ts:379 (setupErrorCode) | Tidak | Filter hanya -2014/-2015/-1021/-1022/-1003 |
| binance-orders.ts:850, 873 (placeMissingCloseLegs) | Tidak | -2021 dicabangkan ke marketClose SEBELUM mapBinanceCode |
| binance-orders.ts:1278, 1310, 1341 (replace preFail) | Tidak | getAccount / GET entry state / leverage POST, bukan placement |
| binance-orders.ts:1363 (replace, entry terisi, legs.failedErr) | Tidak | failedErr non--2021 menurut konstruksi placeCloseLegsBestEffort (-2021 ditunda) |
| binance-orders.ts:1409 (replace langkah 5b, entry POST gagal) | YA | Jalur V8. -2021 -> post_cancel -> sync tandai 'failed' + kode ini |
| binance-orders.ts:1434 (replace, legs.failedLeg) | Tidak | failedErr non--2021 menurut konstruksi |
| send-order:216 (batal), :382 (getAccount) | Tidak | Bukan placement |
| send-order:470 (entry POST) | YA | Kirim langsung entry Stop yang trigger-nya sudah terlewat (mark bergerak antara dialog dibuka dan kirim) -> markFailed(kode) |
| send-order:494 (legs.failedLeg) | Tidak | failedErr non--2021 menurut konstruksi |
| sync-orders:820, 837 (batal kaki lawan) | Tidak | Error batal, bukan placement |

Kesimpulan audit: hanya DUA tempat yang bisa menghasilkan kode baru,
keduanya placement ENTRY (replace langkah 5b + kirim langsung). Kaki
SL/TP sengaja tidak pernah menghasilkan -2021 sebagai kode gagal
(ditunda di placeCloseLegsBestEffort, market-close di
placeMissingCloseLegs). Jadi wording klien hanya perlu benar untuk
kasus entry, dan nama kode tetap generik karena -2021 secara
Binance berarti trigger terlewat, bukan khusus entry.

## 2. Keputusan nama kode: `trigger_passed`

- Dipilih `trigger_passed` (usulan parent). Alasan: pendek, snake_case
  seperti semua kode lain (`insufficient_balance`,
  `reduce_only_rejected`, `order_not_found`); generik (trigger
  terlewat, bukan "entry" atau "stop"); cocok dengan pesan Binance
  "Order would immediately trigger" (trigger sudah terlewat pasar).
- Alternatif yang ditolak: `trigger_crossed` (lebih panjang, "crossed"
  ambigu arah), `entry_triggered` (salah: kode ini juga arti umum
  -2021 di luar entry, dan secara Binance order TIDAK terpicu, justru
  ditolak karena SUDAH terlewat), `already_triggered` (menyesatkan
  dengan alasan yang sama: order tidak terpicu, order ditolak).
- Nilai lama tidak berubah; kode tak dikenal tetap "unknown"
  (mapBinanceCode baris 125 tidak disentuh).

## 3. Keputusan wording klien (final)

- Kunci i18n baru: `cpErrSendTriggerPassed` (mengikuti pola
  `cpErrSend*` yang sudah ada).
- ID (final): "Harga sudah melewati trigger saat order dikirim."
  Benar untuk kedua tempat yang bisa menghasilkannya (entry replace
  + entry kirim langsung): harga memang sudah melewati trigger pada
  saat pengiriman dicoba.
- EN (final): "The price had already passed the trigger when the order was sent."
- Penempatan: satu entri di map `sendErrorMessage` (app.js:2433,
  berdampingan dengan `insufficient_balance` /
  `margin_insufficient` karena sama-sama kode hasil kirim), satu
  baris di `STR.id` (i18n.js:261, sesudah `cpErrSendBalance`) dan
  satu baris di `STR.en` (i18n.js:1162, sesudah `cpErrSendBalance`).
  Tidak ada kunci i18n baru lain, tidak ada perubahan map lain.

## 4. Edit persis

1. `supabase/functions/_shared/binance-orders.ts`, BINANCE_CODE_MAP
   (baris 106-121): tambah satu baris `[-2021]: "trigger_passed",`
   sesudah `[-2022]: "reduce_only_rejected",` (mengelompokkan kode
   20xx bersama). Tidak ada baris lain yang berubah di file ini.
2. `js/app.js`, map `sendErrorMessage` (baris ~2433): tambah
   `trigger_passed: 'cpErrSendTriggerPassed',` sesudah baris
   `insufficient_balance: 'cpErrSendBalance', margin_insufficient: 'cpErrSendBalance',`.
3. `js/i18n.js`: tambah `cpErrSendTriggerPassed: 'Harga sudah melewati trigger saat order dikirim.',` sesudah baris 261 (id) dan
   `cpErrSendTriggerPassed: 'The price had already passed the trigger when the order was sent.',` sesudah baris 1162 (en).
4. `index.html`: ?v 130 ke 131 pada KEDUA link (style.css:32,
   app.js:272). i18n.js dimuat sebagai modul dari app.js (app.js:8),
   jadi ikut terbit bersama app.js?v=131; upload js/i18n.js WAJIB
   bersama js/app.js + index.html (pelajaran R101-fix5: file yang
   tertinggal membuat label tampil sebagai key mentah).

## 5. Harness `visual-diff/r103b-fix15-verify.mjs` (self-contained, node)

- S1: ekstrak BINANCE_CODE_MAP + mapBinanceCode dari file ASLI
  (regex, tanpa duplikasi logika ke harness) lalu eval:
  mapBinanceCode(-2021) === 'trigger_passed'.
- S2: semua pemetaan lama tidak berubah (14 entri lama, satu per
  satu) + kasus khusus -2010 + pesan "insufficient balance" ->
  'insufficient_balance'.
- S3: kode tak dikenal (mis. -9999, -2020, 0) tetap "unknown".
- S4: klien: map sendErrorMessage di app.js ASLI memuat
  `trigger_passed` -> `cpErrSendTriggerPassed`; kunci ada di
  STR.id DAN STR.en js/i18n.js ASLI, string tidak kosong; regresi:
  semua kunci cpErrSend*/binErr* lama tetap ada di kedua locale.
- E1: 0 em dash BARU di diff ronde: hitung byte-level chr(0x2014)
  pada baris yang ditambah di `git diff` yang dibatasi ke 4 file
  ronde (binance-orders.ts, app.js, i18n.js, index.html).
- N1: ?v di index.html = 131 pada kedua link.
- Semua pemeriksaan membaca file kerja repo (bukan salinan), tanpa
  server, tanpa browser, tanpa DB. Target: semua PASS.

## 6. Checklist deploy (untuk §7 defect report, parent yang eksekusi)

- GitHub upload, satu commit per direktori: js/ (app.js + i18n.js),
  root (index.html), supabase/functions/_shared (binance-orders.ts).
  Cek daftar grant vs `git diff --stat` SEBELUM grant (pelajaran
  R101-fix5); bump + commit SEBELUM grant (pelajaran R95).
- _shared/binance-orders.ts di-bundle oleh TIGA fungsi (send-order,
  sync-orders, settle-signals): ketiganya harus dipastikan salinan
  _shared-nya versi ronde ini saat deploy (pelajaran fix13/fix14:
  salinan _shared basi = BOOT_ERROR 503). Verifikasi: baris
  `[-2021]: "trigger_passed"` ada di salinan dashboard tiap fungsi
  + probe OPTIONS 204 tiap fungsi.
- Tanpa migrasi SQL. Tanpa perubahan dashboard selain tiga fungsi
  di atas (bila _shared-nya memang basi; bila sudah sinkron, tidak
  perlu redeploy fungsi yang tidak berubah perilakunya, tapi
  verifikasi tetap wajib).
- Verifikasi live: kirim salinan dengan entry Stop yang trigger-nya
  sudah terlewat (atau ulangi skenario V8) -> dialog/baris
  menampilkan kalimat baru, bukan 'unknown'; baseline restore exact
  sesudah uji (izin fixture demo saja).

## 7. Non-tujuan (tidak dibangun di ronde ini)

- Tanpa market fallback, tanpa ubah alur replace/kirim, tanpa ubah
  baris riwayat "Pengiriman gagal" (tidak menampilkan alasan untuk
  kode apa pun hari ini; menambahnya = perubahan UI terpisah, bukan
  perintah opsi 1), tanpa ubah SQL, tanpa tambah kunci i18n lain,
  tanpa ubah mapBinanceCode selain satu baris peta.
- Anti-slop Delivery Gate (satu kalimat UI): tujuan teknik tertulis
  (kalimat menjelaskan kenapa kirim gagal, bukan generik); tanpa
  angka/statistik palsu; tanpa tombol mati (pemetaan saja, bukan
  tombol); tanpa em dash baru (E1); teks jujur, tidak menyamar
  sebagai status final.
