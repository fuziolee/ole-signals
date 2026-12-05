# R103b-fix14 Defect Report - batalkan order Binance salinan belum terisi saat sinyal berakhir

## 1. Ringkasan

Bug live V8 (2026-12-05 14:00-14:03 WIB): trader membatalkan sinyal SELL PENDING lewat app; app mengonfirmasi salinan DIBATALKAN, tapi kedua order salinan di Binance tetap live (entry Stop Sell + TP Buy) sesudah 2+ menit / beberapa siklus sync. Order yatim bisa terisi dan membuka short tanpa SL yang tidak dilacak app. Persyaratan Q9 yang dilanggar: order follower yang belum terisi DIBATALKAN saat sinyal trader berakhir.

Akar ganda, keduanya terbukti dari kode (bukan tebakan):
- D1, starvation seleksi: himpunan baris yang dipilih cancel pass TIDAK PERNAH menyusut (baris tp_hit/sl_hit yang sudah bersih tetap cocok), limit tetap 50, baris segar terurut terakhir (sync) atau tanpa order sama sekali (settle). Baris 'sent' yang baru berakhir bisa tidak pernah masuk pass.
- D2, batal tanpa verifikasi: cabang fall-through cancelOrdersForEndedSignals membatalkan SL/TP/entry tanpa memverifikasi satu pun, lalu menandai 'cancelled_signal' tanpa syarat; satu -2011 dari kaki mana pun menandai SELURUH paket selesai tanpa menyentuh order lain. Kelas yang sama dengan false-clean V4-2, yang fix8-A perbaiki hanya di cabang kaki lawan.

Perbaikan (3 file fungsi, tanpa SQL, tanpa klien, ?v tetap 129):
- F1: cabang fall-through ditulis ulang menjadi batal TERVERIFIKASI (cancelCloseLeg untuk kaki, helper baru cancelEntryOrderVerified untuk entry) + pre-check keadaan entry (terisi berarti dirutekan ke jalur filled/partial, kaki tidak dibatalkan).
- F2: seleksi settle dua fase (baris live dulu, baris tertutup kemudian), masing-masing limit 50 + order synced_at ASC.
- F3: cancel pass settle tetap jalan bila RPC settle_signals error.
- F4: batch sync tiga seleksi (kerja live + tp_hit berkaki SL + sl_hit berkaki TP).

Harness visual-diff/r103b-fix14-verify.mjs: 19/19 PASS (E1 0 em dash baru, S1 statis, N1-N7 + N5b + R1-R3 Node, B1-B5 SQL scratch PG16 sistem). JANGAN commit, JANGAN deploy, JANGAN ubah live di ronde ini (uji V8 sedang berjalan). Dua order yatim live TIDAK disentuh ronde ini (diurus tugas V8; user memilih batal manual).

## 2. Bukti dan akar masalah (sebelum perbaikan)

### Bukti live (laporan agen V8, 2026-12-05)

- Sinyal SELL PENDING BTCUSDT dibatalkan trader lewat UI app ~14:00:30. App: salinan DIBATALKAN, kuota BTCUSDT 0/2, tidak ada sinyal terbuka.
- Binance 14:01 dan 14:03:38: Take Profit Market Buy 148,662.06 USDT trigger Mark <=44,600.40 dan Stop Market Sell 148,712.06 USDT trigger Mark <=44,615.40, keduanya 13:46:38, GTC, MASIH LIVE. Posisi 0. Mark ~44,934.
- Keadaan baris salinan: order_status 'sent', status 'copied', entryOrderId = entry Stop Sell (algo NEW), slOrderId = NULL (kaki SL ditolak -2021 saat kirim lalu di-null-kan verifikasi F-06 fix13), tpOrderId = TP Buy (algo NEW).
- cancel_signal (sql/39) hanya flip sinyal ke CANCELLED + audit + notifikasi; TIDAK menyentuh baris copies. Pembatalan order diserahkan ke pass async (primer settle Q6, backstop sync cabang (3)).

### D1. Starvation seleksi (penjelasan utama yang konsisten dengan bukti V8)

- settle-signals/index.ts (lama): satu query, order_status IN (7 status) + binance_order_id NOT NULL + sinyal berakhir, .limit(50), TANPA order. Baris tp_hit/sl_hit yang kakinya sudah bersih tetap cocok selamanya (onUpdate menulis status yang sama kembali). Himpunan hanya tumbuh; baris 'sent' paling baru paling mungkin terpotong.
- sync-orders/index.ts (lama): batch satu query, 7 status yang sama, .order("synced_at", ASC), .limit(50). Baris segar (synced_at = now) terurut paling akhir. Baris tp_hit/sl_hit yang ID kaki lawannya null tidak melakukan apa pun di cabang (2c) sehingga synced_at-nya BEKU dan jongkok di depan batch selamanya. Bila baris beku >= 50, baris segar tidak pernah masuk.
- Batas kejujuran: jumlah baris live yang persis cocok TIDAK bisa diverifikasi tanpa akses DB live (di luar lingkup ronde ini). Yang terbukti adalah cacat strukturalnya; perbaikan menghilangkan starvation struktural sehingga kebenarannya tidak bergantung pada hitungan baris.

### D2. Batal tanpa verifikasi + jebakan -2011 (cacat laten terbukti)

- binance-orders.ts (lama, :1646-1650): fall-through orderStatus 'sent'/'replacing' memakai cancelAlgoOrder mentah untuk SL/TP + cancelEntryOrder untuk entry, lalu onUpdate 'cancelled_signal' tanpa syarat. Tidak ada verifyAlgoOrderStatus di cabang ini (bandingkan cancelCloseLeg yang memverifikasi; cabang tp_hit/sl_hit memakai cancelCloseLeg sejak fix8-A).
- Catch luar (:1651-1658): -2011 dari KAKI MANA PUN menandai seluruh paket 'cancelled_signal' ("already gone (-2011)") padahal order lain belum pernah dicoba. Sekali ditandai, baris keluar dari kedua seleksi selamanya.
- Mengapa D2 saja tidak menjelaskan V8: kedua order V8 masih live, jadi tidak ada -2011 yang bisa terlempar dan tidak ada DELETE yang bisa sukses-lalu-berbohong untuk algo order NEW. D1 konsisten dengan keadaan teramati; D2 adalah cacat laten yang menghasilkan yatim yang sama pada run berikut. Keduanya diperbaiki.

### D3. Kerapuhan urutan (kecil)

- settle-signals/index.ts (lama, :60-62): RPC settle_signals error berarti return 500 SEBELUM cancel pass. Satu error RPC melewatkan seluruh pass pada tick itu. fetch-binance-prices memanggil settle awaited dengan timeout, jadi settle yang lambat pun melewatkan pass.

### Yang bukan akar (diperiksa, ditolak dengan alasan kode)

- cancel_signal tidak menyentuh copies: DESAIN, bukan bug. Menandai copies 'cancelled' di SQL justru mengeluarkan baris dari batch sync dan seleksi settle (jebakan yang sama). Tidak ada perubahan SQL.
- Sync melewatkan baris 'cancelled' (:644): baris V8 ber-order_status 'sent', bukan 'cancelled'.
- Cabang (4) revoked: baris V8 ber-status 'copied'.
- Cabang (3) backstop: kondisinya cocok untuk baris V8 dan mendorong ke endedRows BILA baris masuk batch (lihat D1).
- read_binance_key / koneksi test: terbukti jalan (V7 memakai kunci yang sama).

## 3. Desain dan keputusan

- Prinsip: pakai ulang pola fix8-A (batal + VERIFIKASI hilang; null-kan ID hanya bila terverifikasi gone; gagal berarti retry, bukan false-clean). Tidak ada helper baru yang menduplikasi cancelCloseLeg / fetchEntryState / cancelEntryOrder.
- F1, helper baru cancelEntryOrderVerified: panggil cancelEntryOrder yang sudah ada, lalu verifikasi lewat fetchEntryState yang sudah ada. CANCELED/EXPIRED/REJECTED -> "gone"; NEW/PARTIALLY_FILLED -> "open"; FILLED -> "open" detail "entry filled during cancel" (posisi sudah terbuka; JANGAN tandai selesai); GET -2011 -> "gone"; galat lain -> "unknown". Bila cancel sendiri melempar, verifikasi tetap jalan (verifikasi yang berwenang).
- F1, tulis ulang fall-through: (a) pre-check fetchEntryState SEBELUM membatalkan apa pun: FILLED berarti tulis order_status 'filled' + aksi "left_running" (Q9.2, posisi dibiarkan jalan berpelindung; tick berikut merutekan ke jalur filled yang menempatkan kaki); PARTIALLY_FILLED berarti tulis 'partial'; GET -2011 berarti lanjut batal kaki. (b) SL/TP lewat cancelCloseLeg, entry lewat cancelEntryOrderVerified; kumpulkan hasil per order. (c) Hanya bila SEMUA order non-null terverifikasi gone, tulis 'cancelled_signal' + null-kan ID kaki. (d) Bila ada yang open/unknown, aksi "failed" + detail per order, onUpdate mempertahankan order_status + null-kan hanya kaki yang gone (progres parsial). (e) Tidak ada jalan pintas -2011 di cabang ini.
- F2, settle dua fase: fase 1 order_status IN ('sent','partial','replacing'), fase 2 IN ('filled','tp_hit','sl_hit'), masing-masing limit 50 + order synced_at ASC nullsFirst, lewat satu helper lokal fetchEndedPhase (tanpa duplikasi blok query). Order + onUpdate yang menyentuh synced_at membuat baris berotasi.
- F3: RPC settle error dicatat ke cancelSummary.errors + settle_error di respons, pass tetap jalan (base kosong bila RPC gagal).
- F4, sync tiga seleksi: A = status live ('sending','sent','partial','filled','replacing'); B1 = 'tp_hit' + binance_sl_order_id NOT NULL; B2 = 'sl_hit' + binance_tp_order_id NOT NULL; masing-masing limit 50 + order synced_at ASC. Hanya memakai filter dasar supabase-js (.in/.eq/.not/.order/.limit); cabang (4) revoked untuk baris yang ID lawannya null tidak melakukan apa pun, jadi mengeluarkannya dari batch tidak mengubah perilaku.
- Diputuskan TIDAK dilakukan ronde ini: perubahan SQL apa pun; menyentuh catch luar -2011 (tetap berlaku untuk cabang 'partial'/'filled', lihat pasal 6); drain filter fase 2 (hanya menunda sweep yatim posisi tertutup); mengubah cabang 'partial' yang memakai cancel mentah (lihat pasal 6).

## 4. Perubahan kode (ringkas)

3 file fungsi, 170 insertions, 21 deletions (git diff HEAD --stat):
- supabase/functions/_shared/binance-orders.ts (+116/-~10): helper baru cancelEntryOrderVerified + tipe EntryCancelOutcome; tulis ulang cabang fall-through di cancelOrdersForEndedSignals (pre-check entry + batal terverifikasi + progres parsial).
- supabase/functions/settle-signals/index.ts (+46/-~14): F2 helper fetchEndedPhase + dua fase; F3 RPC error tidak early-return + settle_error di respons.
- supabase/functions/binance-sync-orders/index.ts (+29/-~9): F4 batch tiga seleksi (selA/selB1/selB2 digabung).
- visual-diff/r103b-fix14-plan.md (152 baris, baru), visual-diff/r103b-fix14-verify.mjs (437 baris, baru), visual-diff/r103b-fix14-defect-report.md (file ini).
- TIDAK disentuh: js/, css/, index.html (?v tetap 129), sql/ apa pun, fungsi lain (binance-send-order, binance-connect, binance-account, binance-refresh-brackets, fetch-binance-prices, fetch-prices, fetch-gold).

## 5. Verifikasi - harness (ringkas)

Harness visual-diff/r103b-fix14-verify.mjs (jalan: node visual-diff/r103b-fix14-verify.mjs):
- E1: 0 em dash baru di seluruh diff ronde (chr(0x2014) pada baris added + isi penuh file baru).
- S1: hanya 3 file fungsi berubah + 3 file visual-diff ronde; marker "R103b-fix14" ada di ketiganya; js/css/index.html/sql/ beku; strip-type check TS ketiga file fungsi + node --check harness.
- N (Node, impor binance-orders.ts asli + stub fetch Binance pola fix13; cermin V8: entry Stop Sell NEW, SL null, TP Buy NEW): N1 semua terverifikasi gone -> cancelled_signal, tepat 2 DELETE; N2 TP -2011 -> entry TETAP dibatalkan (jebakan lama tertutup); N3 DELETE entry sukses palsu -> failed, status tetap sent, TP gone di-null-kan; N4 DELETE -1003 -> failed tanpa onUpdate; N5 entry FILLED -> left_running 'entry filled, routed to filled', status filled, 0 DELETE kaki; N5b unit cancelEntryOrderVerified pada entry FILLED -> open 'entry filled during cancel'; N6 entry Limit -> gone + cancelled_signal; N7 entry GET -2011 -> gone + cancelled_signal; R1 fix8-A tp_hit cleaned; R2 fix8-A retry failed + ID dipertahankan; R3 fix7 backstop partial adjusted filled=0.04 + 2 kaki baru.
- B (SQL scratch, PostgreSQL 16 sistem port 5432, database scratch ole_fix14_scratch dibuat lalu dihapus; fixture 60 baris tp_hit beku + baris segar sent/partial/filled/tp_hit/sl_hit): B1 REPRO seleksi settle lama melewatkan baris segar (50 baris, sent+partial absen); B2 FIX fase 1 mengembalikan baris segar; B3 REPRO batch sync lama melewatkan baris segar; B4 FIX seleksi A mengembalikan baris segar; B5 FIX B1/B2 hanya berisi baris berkaki lawan (60 beku terbuang).
- Tanpa bagian browser (tidak ada perubahan klien) dan tanpa kontrol worktree (perubahan terbatas pada jalur batal; regresi cabang lain helper dicakup R1-R3; S1 membuktikan tidak ada file lain berubah).

Pelajaran saat harnessing (dicatat jujur, bukan disembunyikan):
- N5 pertama gagal dan mengungkap cacat desain draf pertama: entry yang terisi saat batal akan loop "failed" selamanya tanpa perlindungan (cabang (3) sync tidak merutekan 'sent' ke jalur filled). Diperbaiki dengan pre-check entry (F1a) SEBELUM membatalkan kaki; N5 kini membuktikan rute ke 'filled' + 0 DELETE kaki.
- B1 pertama gagal dan mengungkap join order menentukan keluaran query lama tanpa ORDER BY (nested loop atas sinyal CANCELLED dulu mengembalikan baris segar duluan). Fixture diperbaiki meniru urutan umur produksi (sinyal WIN lama dulu, sinyal CANCELLED baru terakhir) + SET enable_hashjoin/mergejoin off untuk rencana heap-order yang deterministik. Pelajarannya memperkuat D1: tanpa ORDER BY, nasib baris segar bergantung pada rencana planner, bukan pada logika.

## 6. Regresi dan catatan jujur

- Regresi helper: R1 (fix8-A cleaned), R2 (fix8-A retry failed + ID dipertahankan), R3 (fix7 backstop partial adjusted). Cabang tp_hit/sl_hit, 'filled', dan 'partial' tidak diubah kecuali fall-through; S1 membuktikan binance-send-order dan fungsi lain tidak tersentuh, jadi F-06, gap-close, dan fix12 tidak terpengaruh (tidak ada jalur kode bersama yang diubah).
- Yang TIDAK dibuktikan ronde ini: hitungan baris live yang persis (D1 struktural, bukan hitungan); perilaku di Binance sungguhan (butuh deploy + fixture ulang alur V8; bukan bagian ronde ini); sintaks supabase-js .not()/.eq() di F4 terhadap PostgREST live (hanya filter dasar yang sudah dipakai di tempat lain; verifikasi akhir tetap uji live pasca-deploy).
- Celah tetangga yang diketahui, TIDAK diperbaiki ronde ini: (a) cabang 'partial' masih membatalkan kaki SL/TP lewat cancelAlgoOrder mentah dan catch luar -2011-nya masih bisa menandai baris selesai selagi kaki hidup (kelas D2, untuk salinan terisi sebagian); (b) fase 2 settle masih bisa dipadati baris bersih sehingga sweep yatim tertunda (hanya menunda pembersihan posisi tertutup); (c) verifikasi entry di pre-check menambah 1 GET per baris fall-through per tick (murah, satu panggilan baca).
- Batas harness B: REPRO B1 bergantung pada rencana heap-order (SET enable_hashjoin/mergejoin off + urutan umur fixture); di produksi rencana bisa berbeda, tapi justru itulah inti D1 (tanpa ORDER BY tidak ada jaminan). B2/B4/B5 deterministik karena ORDER BY + filter.
- Scratch PG: cluster 16/main sistem dipakai (port 5432, database scratch dibuat lalu dihapus tiap run); cluster dinyalakan harness bila mati. Tidak ada data live yang disentuh; tidak ada file live yang diubah.

## 7. Hasil harness

R103b-fix14 verify: 19/19 PASS (1,3 detik, 2026-12-05):
- E1 PASS (em dash baru 0)
- S1a PASS, S1b PASS
- N1, N2, N3, N4, N5, N5b, N6, N7, R1, R2, R3 PASS (11/11)
- B1, B2, B3, B4, B5 PASS (5/5)

## 8. Review parent: LULUS (2026-12-05, sebelum deploy)

Parent membaca plan + laporan §1-§7, membaca diff lengkap 3 file fungsi baris demi baris (170 insertions, 21 deletions, cocok dengan klaim builder), dan menjalankan ulang harness: 19/19 PASS (1,2 detik), E1 0 em dash baru. Perilaku catch luar diverifikasi langsung di kode: error non-2011 berarti aksi "failed" tanpa onUpdate (fail-closed, retry tick berikut); -2011 di catch luar tetap berlaku untuk cabang 'partial'/'filled' dan dicatat sebagai celah tetangga di §6, bukan diubah ronde ini. Lingkup bersih: hanya 3 file fungsi berubah, tanpa SQL, tanpa klien, ?v tetap 129. Exec exit 1 di handoff builder adalah kegagalan harness perantara N5/B1 yang didokumentasikan di §5 dan sudah diperbaiki; run ulang parent 19/19.

Deploy DITAHAN sampai uji live V8 selesai. Deploy di tengah uji akan mencemari bukti V8 (order baru dua arah sedang berjalan di kode fix13). Langkah berikut sesudah V8 selesai: commit lokal, deploy via GitHub + redeploy settle-signals dan binance-sync-orders (dengan verifikasi salinan _shared, pelajaran fix13), lalu uji live fixture ulang alur V8 (posting SELL PENDING + salin + batal lewat app, cek Binance 1-2 menit: entry + TP hilang, baris 'cancelled_signal').

Batas yang dibawa ke deploy: hitungan baris live tidak terverifikasi (D1 struktural); sintaks supabase-js .not() di F4 butuh bukti live; celah tetangga §6 (cabang 'partial' batal mentah + catch luar -2011; fase 2 bisa dipadati) tetap terbuka untuk ronde berikut bila diperintahkan.

## 9. Deploy (2026-12-05, selesai 21:20 WIB)

Langkah 1 GitHub selesai ~15:00 WIB, HEAD 32ce081 (4 commit, satu per direktori; parent verifikasi lewat shallow clone: HEAD + jumlah baris + jangkar cocok).

Langkah 2 redeploy dashboard memakan 5 kali percobaan dan selesai hanya lewat tab user sendiri:
- Paste otomatis MATI di ketiga browser (cloud Env 1, cloud Env 2, device): Ctrl+V ditolak tool browser, Paste menu konteks Monaco no-op (bukti same-origin TESTPASTE123 di device).
- Editor dashboard TIDAK menyimpan edit yang belum disimpan di sisi server: menutup tab membuang tempelan (terbukti di 3 jendela terpisah, hasil identik). Tempel + Deploy harus dalam satu sesi.
- Pelajaran baru ronde ini: tempelan user bersifat lokal per tab. Agent yang membuka fungsi yang sama di jendela/tab lain hanya melihat konten DEPLOYED terakhir, bukan tempelan user. Verifikasi tempelan manual HARUS dilakukan di tab user sendiri yang dibagikan lewat kontrol (bukti: agent settle-signals memeriksa sync-orders dari jendelanya sendiri dan melihat konten lama 1662/953, padahal tempelan fix14 sudah ada di tab user adfbe1a0).
- settle-signals Deploy #13 (21:12-21:16 WIB): diverifikasi di tab user (binance-orders.ts 1768 baris + cancelEntryOrderVerified 3 hasil, index.ts 185 baris + fetchEndedPhase 3 hasil, impor line 28 tetap ../_shared/binance-orders.ts), klik Deploy tanpa error, Overview "Last deployed a few seconds ago", DEPLOYMENTS 13.
- binance-sync-orders Deploy #10 (21:16-21:20 WIB): diverifikasi di tab user (binance-orders.ts 1768 baris + cancelEntryOrderVerified di line 1169, index.ts 974 baris + selB1 line 163 + selB2 line 170), klik Deploy tanpa error, Overview "Last deployed a minute ago", deployment 5 Des 21:18 WIB, DEPLOYMENTS 10, 2 invocations sejak deploy terakhir, tanpa error.
- Probe parent pasca-deploy (curl OPTIONS, 21:20 WIB): settle-signals 204, binance-sync-orders 204, binance-send-order 204 (tidak berubah).
- Selisih nomor deployment TERSELESAIKAN: angka #20/#24 yang dilaporkan agent sebelumnya adalah salah baca. Angka benar #13/#10 konsisten dengan fix13 (#12/#9), masing-masing naik 1.

Menunggu: uji live fixture ulang alur V8 (posting SELL PENDING + salin + batal lewat app, cek Binance 1-2 menit: entry + TP hilang, baris 'cancelled_signal'). Uji itu sekaligus bukti live sintaks .not() F4.

## 10. Uji live pasca-deploy: LULUS (2026-12-05 21:29-21:38 WIB, browser perangkat, task 516a3c1d)

Fixture (akun tes @trader_tes, BTCUSDT SELL Stop, RR 1:3, risiko $50,00): mark live saat posting 43.475,80 (mark persiapan 43.645,38 sudah basi, dihitung ulang dengan rumus fixture). Entry 43.325,80 / SL 43.340,80 / TP 43.280,80 / notional 144.419,33 / leverage 40x / qty 3,3333 / margin 3.610,48 / jarak entry ke mark 150 USD (125 poin). Baseline: app 0 sinyal terbuka (kuota 0/2), Total sinyal 21, WR 52,4%, profit bersih $70,78, Total R 3,20, saldo simulasi $10.070,78; Binance demo saldo 4.565,1315 USDT, 0 posisi, 0 open order, Cross 40x.
- 21:31 sinyal diposting (validasi form lolos). 21:32 disalin (notional + leverage sama, saldo acuan 10.000). Binance 21:32:15: entry Stop Market Sell trigger Mark <= 43.325,80 (144.417,89 USDT, ID 1000000316304074) + TP Market Buy trigger Mark <= 43.280,80 (144.267,90 USDT, ID 1000000316304081), keduanya live di Open Orders.
- 21:34 sinyal dibatalkan lewat UI app ("Dibatalkan pada 5 Des 2026, 21.34", kuota kembali 0/2).
- 21:36 (~2 menit sesudah batal) Binance: Open Orders 0, Positions 0. Conditional Order History (USD-M, Bersyarat) menunjukkan KEDUA order "Dibatalkan", keduanya ditempatkan 21:32:15. Tidak ada pembatalan manual di Binance pada titik mana pun.
- 21:37 baris copy di app berubah ke "Order dibatalkan - sinyal berakhir" (order_status 'cancelled_signal'). Tepat sesudah batal label sempat masih menampilkan "Order terkirim - menunggu entry" (display lag satu siklus sync; pembatalan Binance sendiri sudah selesai).
- 21:38 snapshot akhir: saldo Binance 4.565,1315 USDT (tidak berubah), 0 posisi, 0 open order, Cross 40x; statistik app tidak berubah. Bukti penentu tambahan: pada 21:38 mark Binance sudah turun ke 43.257,3 (di bawah kedua trigger 43.325,80 dan 43.280,80) namun tidak ada posisi yang terbuka, membuktikan order sudah dibatalkan sebelum harga melewati trigger.

Verifikasi independen parent lewat REST (akun tes): copy f4e2c0b7-d9ee-4f89-9c99-7c0207f89f4f order_status 'cancelled_signal', order_error null, binance_sl_order_id null, binance_tp_order_id null (kedua kaki terverifikasi hilang lalu di-nulled), binance_filled_qty null, created_at 14:32:13Z. Sinyal 26ea6d7c-2bac-47ca-a87a-07ce4c606973 status CANCELLED, entry 43325,8 / SL 43340,8 / TP 43280,8, closed_at 14:34:05Z. Dua sumber sepakat (Binance Conditional History + baris DB). Bug V8 TERTUTUP. Sintaks .not() F4 ikut terbukti live lewat seleksi fase yang mengembalikan baris segar ini.
