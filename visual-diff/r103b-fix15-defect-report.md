# Laporan cacat ronde R103b-fix15: -2021 dipetakan ke `trigger_passed`

Perintah parent 2026-12-05 23:09 WIB. User memilih opsi 1 (diputuskan
2026-12-05 23:08 WIB): petakan error Binance -2021 ke kode yang bisa
dibaca manusia. JANGAN commit, JANGAN deploy, JANGAN sentuh live.
Plan: `visual-diff/r103b-fix15-plan.md`.
Harness: `visual-diff/r103b-fix15-verify.mjs`.

## 1. Latar

Penyebab 'Pengiriman gagal' V8 TERBUKTI (phantom report §12): replace
kedua dieksekusi 07:39:02 UTC 2026-12-05, POST entry baru ditolak
Binance -2021 ("Order would immediately trigger", mark sudah jatuh di
bawah entry 45.063,20 dalam 2,5 menit), lalu markFailed menulis
order_status 'failed' + order_error 'unknown'. 'unknown' muncul karena
-2021 tidak ada di BINANCE_CODE_MAP, jadi tidak ada yang tahu dari
catatan itu kenapa kirim gagal. Ronde ini hanya memetakan kodenya ke
kata yang bisa dibaca manusia. Tanpa perubahan perilaku eksekusi:
tanpa market fallback, tanpa ubah alur replace/kirim, tanpa SQL.

## 2. Diagnosis

Rantai penyebab, satu mata rantai:

- D1. `mapBinanceCode` (binance-orders.ts:123-125) mengembalikan
  `BINANCE_CODE_MAP[code] ?? "unknown"`. Peta (baris 106-121) berisi
  14 kode, -2021 tidak ada di dalamnya. Setiap jalur yang memakai
  mapBinanceCode untuk -2021 menghasilkan 'unknown'.

Audit semua call site mapBinanceCode (lengkap di plan §1): hanya DUA
tempat yang bisa menerima -2021, keduanya placement ENTRY:

- binance-orders.ts:1409, performReplaceCopyOrders langkah 5b: entry
  POST gagal -> `{ ok:false, code: mapBinanceCode, stage:"post_cancel" }`.
  Ini jalur V8. Call site sync (index.ts ~580) post_cancel ->
  updateCopy `{ order_status:"failed", order_error: res.code }`.
- binance-send-order/index.ts:470, kirim langsung langkah 12: entry
  POST gagal -> markFailed(code). Terjadi bila mark bergerak melewati
  trigger antara dialog dibuka dan kirim dieksekusi.

Semua call site lain tidak bisa menerima -2021: kaki SL/TP di
placeCloseLegsBestEffort menunda -2021 (baris 667/687) dan di
placeMissingCloseLegs mencabangkan -2021 ke market-close SEBELUM
mapBinanceCode (baris 850/873); preFail replace, batal, getAccount,
dan batal kaki lawan bukan placement. Jadi kode baru hanya akan
muncul untuk kegagalan entry, dan wording klien hanya perlu benar
untuk kasus itu.

Batas jujur: klien hari ini TIDAK PERNAH merender string order_error
dari DB (grep `order_error` di js/app.js: 0 hasil). Baris riwayat
salinan gagal menampilkan status "Pengiriman gagal" saja
(copyOrderStatusText, status-only). Ronde ini tidak mengubah baris
itu. Yang berubah: nilai yang tersimpan di DB menjadi 'trigger_passed'
(bukan 'unknown'), dan jalur dialog salin + toast kirim/ulang yang
menerima hasil kirim langsung menampilkan kalimat baru.

## 3. Rencana

- Nama kode: `trigger_passed` (plan §2). Pendek, snake_case seperti
  kode lain, generik (trigger terlewat, bukan khusus entry), cocok
  dengan pesan Binance "Order would immediately trigger".
  Alternatif yang ditolak: `trigger_crossed` (lebih panjang, "crossed"
  ambigu arah), `entry_triggered` dan `already_triggered` (menyesatkan:
  order TIDAK terpicu, order DITOLAK karena trigger sudah terlewat).
- Kunci i18n baru: `cpErrSendTriggerPassed` (pola `cpErrSend*`).
- Wording final (plan §3): ID "Harga sudah melewati trigger saat
  order dikirim." EN "The price had already passed the trigger when
  the order was sent." Benar untuk kedua tempat yang bisa
  menghasilkannya (entry replace + entry kirim langsung).
- Anti-slop Delivery Gate (satu kalimat UI): tujuan teknik tertulis
  (kalimat menjelaskan kenapa kirim gagal, bukan generik); tanpa
  angka/statistik palsu; tanpa tombol mati (pemetaan saja, bukan
  tombol); tanpa em dash baru (harness E1); teks jujur, tidak
  menyamar sebagai status final.

## 4. Perubahan (4 file, 5 baris tambah + 2 baris ?v)

1. `supabase/functions/_shared/binance-orders.ts`: satu baris di
   BINANCE_CODE_MAP, `[-2021]: "trigger_passed",`, sesudah
   `[-2022]: "reduce_only_rejected",`. Tidak ada baris lain yang
   berubah di file ini. mapBinanceCode tidak disentuh.
2. `js/app.js`, map `sendErrorMessage` (baris 2433): satu baris,
   `trigger_passed: 'cpErrSendTriggerPassed',`, sesudah baris
   `insufficient_balance` / `margin_insufficient`.
3. `js/i18n.js`: satu baris di `STR.id` sesudah `cpErrSendBalance`
   (baris 261) dan satu baris di `STR.en` sesudah `cpErrSendBalance`
   (baris 1162), dengan kalimat final §3.
4. `index.html`: ?v 130 ke 131 pada kedua link (style.css:32,
   app.js:272). i18n.js dimuat sebagai modul dari app.js (app.js:8),
   jadi ikut terbit bersama app.js?v=131.

Tidak ada file lain yang disentuh. Tidak ada SQL. Tidak ada kunci
i18n lain. Tidak ada perubahan map lain.

## 5. Bukti perilaku baru

- Kirim langsung entry Stop yang trigger-nya sudah terlewat:
  send-order langkah 12 gagal -> markFailed('trigger_passed') ->
  dialog salin menampilkan "Harga sudah melewati trigger saat order
  dikirim." (bukan 'unknown' / bukan binErrUnknown generik).
- Replace entry yang trigger-nya terlewat saat eksekusi (skenario
  V8): sync post_cancel -> baris copies order_error 'trigger_passed'
  (bukan 'unknown'); status tetap 'failed', ID lama tetap dipertahankan
  (perilaku lama, tidak diubah ronde ini).
- Kaki SL/TP yang -2021: tetap ditunda (send) atau market-close
  (sync posisi terisi); kode baru tidak pernah dihasilkan di sana,
  sesuai audit §2.
- Semua kode lama tidak berubah; kode tak dikenal tetap "unknown".

## 6. Hasil harness

`node visual-diff/r103b-fix15-verify.mjs`: **13 PASS, 0 FAIL**
(dijalankan builder, 2026-12-05 ~23:13 WIB).

- S1: mapBinanceCode(-2021) = 'trigger_passed' (ekstrak dari file
  asli, bukan salinan).
- S2: 14 pemetaan lama utuh + kasus khusus -2010 dengan pesan
  "insufficient balance" tetap 'insufficient_balance', -2010 tanpa
  pesan tetap 'order_rejected'.
- S3: kode tak dikenal (-9999, -2020, -2000, 0, 12345) tetap
  "unknown".
- S1b: entri peta 14 ke 15.
- S4: map sendErrorMessage di app.js asli memuat trigger_passed ->
  cpErrSendTriggerPassed; 31 kunci lama utuh; kunci + kalimat ada di
  STR.id DAN STR.en; kunci lama (cpErrSendBalance, cpErrSendRejected,
  cpErrSendReduceOnly, cpErrSendNotConnected, binErrUnknown,
  cpErrSendLeverageRejected) tetap ada di kedua locale.
- N1: style.css?v=131 dan app.js?v=131.
- E1: 0 em dash baru (byte-level chr(0x2014) pada baris yang
  ditambah di git diff 4 file ronde + isi penuh file baru ronde).
- Sintaks: `node --check` pada salinan .mjs dari js/app.js dan
  js/i18n.js: OK. Diff ronde: tepat 4 file (index.html 4 baris,
  app.js 1 baris, i18n.js 2 baris, binance-orders.ts 1 baris);
  perubahan lain di working tree adalah edit laporan ronde lama yang
  sudah ada sebelum ronde ini, bukan bagian diff ronde.

## 7. Catatan deploy (parent yang eksekusi)

CHECKLIST DEPLOY:

- GitHub upload, satu commit per direktori: js/ (app.js + i18n.js),
  root (index.html), supabase/functions/_shared (binance-orders.ts).
  Cek daftar grant vs `git diff --stat` SEBELUM grant (pelajaran
  R101-fix5); bump + commit SEBELUM grant (pelajaran R95). Perhatian:
  `git status` repo saat ini memuat banyak edit laporan ronde lama
  yang belum commit; yang di-commit untuk ronde ini HANYA 4 file di
  atas + file ronde (plan, harness, report).
- _shared/binance-orders.ts di-bundle oleh TIGA fungsi (send-order,
  sync-orders, settle-signals): ketiganya harus dipastikan salinan
  _shared-nya versi ronde ini saat deploy (pelajaran fix13/fix14:
  salinan _shared basi = BOOT_ERROR 503). Verifikasi: baris
  `[-2021]: "trigger_passed"` ada di salinan dashboard tiap fungsi +
  probe OPTIONS 204 tiap fungsi. Bila salinan _shared ketiga fungsi
  sudah sinkron dengan repo, tidak perlu redeploy fungsi yang tidak
  berubah perilakunya, tapi verifikasi tetap wajib. Rute deploy yang
  jalan: user tempel di tab editornya sendiri + agent verifikasi dan
  Deploy di tab itu (paste otomatis mati di semua browser).
- Tanpa migrasi SQL. Tidak ada perubahan dashboard selain tiga fungsi
  di atas.
- Verifikasi live (izin fixture demo saja, baseline restore exact
  sesudah uji): salin sinyal dengan entry Stop yang trigger-nya sudah
  terlewat saat kirim -> dialog menampilkan kalimat baru, bukan
  'unknown' dan bukan pesan generik; ulangi skenario replace V8
  (edit entry dekat mark yang jatuh) -> baris copies order_error
  'trigger_passed'.

## 8. Review parent

LULUS 2026-12-05 ~23:14 WIB.

- Diff: tepat 4 file ronde (6 insertions, 2 deletions ?v), 0 em dash baru di baris tambah (dihitung ulang parent sesudah review).
- Harness di-run ulang parent: 13 PASS, 0 FAIL. node --check app.js + i18n.js: OK.
- Audit diverifikasi independen dari kode: kaki SL/TP menunda -2021 (667/687) dan mencabangkan -2021 ke marketClose sebelum mapBinanceCode (850/873); dua jalur yang bisa menghasilkan kode baru hanya placement entry (replace 5b, send-order langkah 12, markFailed(mapBinanceCode)); klien tidak pernah merender order_error dari DB (grep 0 di app.js); sendErrorMessage dipakai dialog salin (2674, 2742) + toast (2763, 2832, 2856, 4370) dengan fallback binErrUnknown.
- Wording disetujui: ID "Harga sudah melewati trigger saat order dikirim." / EN "The price had already passed the trigger when the order was sent." Benar untuk kedua jalur entry.
- Batas yang dibawa ke user: baris riwayat salinan gagal tetap "Pengiriman gagal" saja (tidak menampilkan alasan, untuk kode apa pun); kalimat baru tampil di dialog salin + toast jalur kirim langsung, dan nilai DB menjadi 'trigger_passed' untuk jalur replace.
- Commit lokal: (diisi saat commit).
