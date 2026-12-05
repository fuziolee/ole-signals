# R103b-fix14 plan: batalkan order Binance salinan belum terisi saat sinyal berakhir

## 0. Latar (fakta, bukan opini)

Bukti live V8 (2026-12-05 14:00-14:03 WIB, browser perangkat, dilaporkan agen V8):
- Trader membatalkan sinyal SELL PENDING BTCUSDT lewat UI app pukul ~14:00:30.
- App mengonfirmasi salinan DIBATALKAN, kuota BTCUSDT 0/2, tidak ada sinyal terbuka.
- Di Binance (dicek 14:01 dan 14:03:38, sesudah 2+ menit / beberapa siklus sync) kedua order salinan MASIH LIVE: Take Profit Market Buy 148,662.06 USDT trigger Mark <=44,600.40 dan Stop Market Sell 148,712.06 USDT trigger Mark <=44,615.40, keduanya 13:46:38, GTC. Posisi 0. Mark saat itu ~44,934.
- Order yatim ini bisa terisi bila harga turun ~$319 ke 44,615.40 dan membuka short yang tidak dilacak app (tanpa kaki SL).
- Persyaratan desain yang dilanggar: Q9, "sinyal trader berakhir: order follower belum terisi DIBATALKAN".

Keadaan baris salinan V8 saat dibatalkan (dari laporan agen V8):
- order_status 'sent', status 'copied' (bukan 'revoked').
- entryOrderId = entry Stop Sell (algo, NEW), slOrderId = NULL (kaki SL ditolak -2021 saat kirim lalu di-null-kan oleh verifikasi F-06 fix13, jadi hanya 2 order yang live), tpOrderId = TP Buy (algo, NEW).
- Sinyal berstatus CANCELLED sesudah cancel_signal.

Jalur batal yang dirancang (bukan ditebak): cancel_signal TIDAK menyentuh baris copies sama sekali (sql/39, hanya flip sinyal + audit + notifikasi). Pembatalan order Binance diserahkan ke pass async: primer = cancel pass Q6 di settle-signals (dipanggil fetch-binance-prices tiap harga baru masuk), backstop = cabang (3) di binance-sync-orders (pg_cron tiap menit). Kedua pass memanggil helper bersama cancelOrdersForEndedSignals di _shared/binance-orders.ts.

Batasan ronde ini: JANGAN commit, JANGAN deploy, JANGAN ubah apa pun di live (uji V8 sedang berjalan). JANGAN batalkan dua order yatim live itu (sudah diurus tugas V8; user memilih batal manual). Tidak ada perubahan klien (js/css/index.html, ?v tetap 129). Tidak ada migrasi SQL (tidak ada perubahan skema/RPC).

## 1. Diagnosis (berbasis baris kode)

### D1. Starvation seleksi: baris 'sent' yang baru berakhir bisa tidak pernah masuk pass (penjelasan utama yang konsisten dengan bukti V8)

Settle-signals, supabase/functions/settle-signals/index.ts:69-78:
- Query memilih copies dengan order_status IN ('sent','partial','filled','replacing','tp_hit','sl_hit'), binance_order_id NOT NULL, signals.status IN ('WIN','LOSS','CANCELLED','EXPIRED'), .limit(50), TANPA order apa pun.
- Himpunan hasil TIDAK PERNAH menyusut: baris tp_hit/sl_hit yang kaki lawannya sudah dibersihkan tetap cocok dengan query (status ditulis kembali apa adanya oleh onUpdate cabang tp_hit/sl_hit; ID kaki null tidak memengaruhi filter). Setiap sinyal WIN/LOSS yang punya salinan menambah satu baris permanen ke himpunan ini.
- Tanpa ORDER BY, 50 baris yang dikembalikan tidak ditentukan; baris 'sent' yang PALING BARU (salinan V8) adalah yang paling mungkin terpotong bila himpunan sudah melewati 50.

Sync-orders, supabase/functions/binance-sync-orders/index.ts:151-155 + :59:
- Batch memilih order_status IN (7 status yang sama), .order("synced_at", {ascending: true, nullsFirst: true}), .limit(BATCH_LIMIT), BATCH_LIMIT = 50 (baris 59).
- Baris segar (synced_at = now, baru dikirim) terurut PALING AKHIR.
- Baris tp_hit/sl_hit yang ID kaki lawannya sudah null tidak melakukan apa pun di cabang (2c) (baris 395-419: oppositeId null berarti tidak ada updateCopy), sehingga synced_at-nya BEKU dan baris itu jongkok di depan batch selamanya. Bila baris beku >= 50, baris segar tidak pernah masuk batch.
- updateCopy selalu menulis synced_at = now, jadi baris yang DIPROSES berotasi ke belakang; baris beku tidak pernah berotasi.

Batas kejujuran diagnosis: jumlah baris live yang persis cocok dengan kedua query TIDAK bisa diverifikasi dari VM ini tanpa akses DB live (di luar lingkup ronde ini; uji V8 sedang berjalan). Yang terbukti dari kode adalah cacat STRUKTURALNYA (himpunan tak menyusut + limit tetap + baris segar terakhir). Perbaikan di bawah menghilangkan starvation struktural itu, jadi kebenaran perbaikan tidak bergantung pada hitungan baris live. Bila sesudah deploy bukti live menunjukkan pass tetap tidak menyentuh baris segar, D1 gugur dan penyelidikan lanjut ke log Edge Function (settle cancel + sync summary) pada jendela waktu kejadian.

### D2. Batal tanpa verifikasi di cabang fall-through + jebakan -2011 (cacat laten terbukti, kelas yang sama dengan V4-2)

_shared/binance-orders.ts:1646-1650 (cabang fall-through untuk orderStatus 'sent'/'replacing' di cancelOrdersForEndedSignals):
- `if (row.slOrderId) await client.cancelAlgoOrder(row.slOrderId);` lalu TP yang sama, lalu `await cancelEntryOrder(...)`, lalu `await onUpdate(... 'cancelled_signal')` tanpa syarat.
- TIDAK ADA satu pun pemanggilan verifyAlgoOrderStatus di cabang ini (bandingkan cancelCloseLeg :1085-1108 yang memverifikasi; cabang tp_hit/sl_hit memakai cancelCloseLeg sejak fix8-A).
- cancelEntryOrder (:1110-1157) menelan -2011 sebagai "sudah tiada" tanpa memeriksa daftar open.
- Catch luar (:1651-1658): -2011 dari KAKI MANA PUN menandai SELURUH paket 'cancelled_signal' ("already gone (-2011)") padahal order lain mungkin belum pernah dicoba. Sekali ditandai, baris keluar dari kedua seleksi selamanya (daftar status di D1 tidak memuat 'cancelled_signal').

Mengapa D2 saja TIDAK menjelaskan V8: kedua order V8 masih live, jadi tidak ada -2011 yang bisa terlempar untuk keduanya dan tidak ada DELETE yang bisa sukses-lalu-berbohong untuk algo order NEW. D2 adalah cacat laten yang menghasilkan yatim yang persis sama pada run berikutnya (dan sudah menghasilkan V4-2 di cabang tetangga sebelum fix8-A). D1 adalah mekanisme yang konsisten dengan keadaan teramati V8 (kedua order masih live sesudah 3 tick). Perbaikan menutup keduanya sekaligus.

### D3. Kerapuhan urutan: RPC settle gagal berarti pass batal dilewati (kecil, terbukti dari kode)

settle-signals/index.ts:60-62: bila RPC settle_signals error, fungsi return 500 SEBELUM cancel pass. Satu error RPC melewatkan seluruh pass pada tick itu. fetch-binance-prices memanggil settle awaited dengan timeout (AbortSignal.timeout), jadi settle yang lambat pun melewatkan pass. Cancel pass adalah jalur primer Q6; ia tidak boleh bergantung pada suksesnya RPC settle.

### Yang BUKAN akar (diperiksa, ditolak dengan alasan kode)

- cancel_signal (sql/39) tidak menyentuh copies: benar, tapi itu DESAIN (pass async yang menangani), bukan bug. Mengubah SQL untuk menandai copies 'cancelled' justru akan MENGELUARKAN baris dari batch sync (filter batch tidak memuat 'cancelled') dan dari seleksi settle, yaitu jebakan yang sama. Tidak ada perubahan SQL di ronde ini.
- Sync melewatkan baris 'cancelled': benar (index.ts:644), tapi baris V8 ber-order_status 'sent', bukan 'cancelled', jadi bukan penjelas.
- Cabang (4) revoked: baris V8 ber-status 'copied', bukan 'revoked'; tidak relevan.
- Cabang (3) backstop sync: kondisi (index.ts:431-433) cocok untuk baris V8 (sinyal CANCELLED + order_status 'sent') dan mendorong ke endedRows; alur ini benar BILA baris masuk batch (lihat D1).
- read_binance_key / koneksi test: terbukti jalan (V7 memakai kunci yang sama). Bukan penjelas.

## 2. Desain perbaikan (minimal, pakai ulang pola fix8-A)

### F1. Batal TERVERIFIKASI di cabang fall-through (_shared/binance-orders.ts)

Helper baru `cancelEntryOrderVerified(client, symbol, orderId, entryType)` (di samping cancelEntryOrder, bukan menggantikannya; cancelEntryOrder dipakai 5+ tempat lain):
- Panggil cancelEntryOrder yang sudah ada, lalu verifikasi lewat fetchEntryState yang sudah ada (:993-1019, menormalisasi status entry Stop/Limit).
- Pemetaan: CANCELED/EXPIRED/REJECTED -> "gone"; NEW/PARTIALLY_FILLED -> "open"; FILLED -> "open" dengan detail "entry filled during cancel" (posisi sudah terbuka; JANGAN tandai selesai, biarkan tick berikut merutekan ke jalur filled yang menempatkan kaki); GET -2011 -> "gone"; galat lain -> "unknown".
- Bila cancelEntryOrder sendiri melempar (mis. network), tetap lanjut verifikasi; verifikasi yang berwenang, bukan hasil cancel.

Tulis ulang cabang fall-through (:1646-1650):
- SEBELUM membatalkan apa pun, baca keadaan entry lewat fetchEntryState. Bila FILLED, tulis order_status 'filled' + aksi "left_running" (posisi dibiarkan jalan, Q9.2; tick berikut merutekan ke jalur filled yang menempatkan kaki). Bila PARTIALLY_FILLED, tulis 'partial' (jalur partial menyesuaikan kaki). Ini mencegah kaki pelindung ikut terbatal saat entry terisi di antara seleksi dan batal. Bila GET -2011, entry sudah tiada, lanjut batal kaki.
- Kaki SL lewat cancelCloseLeg (terverifikasi), kaki TP lewat cancelCloseLeg (terverifikasi), entry lewat cancelEntryOrderVerified.
- Kumpulkan hasil per order (string "sl:gone", "tp:open", "entry:gone", ...).
- Hanya bila SEMUA order non-null terverifikasi "gone", tulis onUpdate 'cancelled_signal' + null-kan ID kaki (patch onUpdate sudah mendukung slOrderId/tpOrderId null) + aksi "cancelled".
- Bila ada yang "open"/"unknown", aksi "failed" dengan detail per order; onUpdate MEMPERTAHANKAN order_status (tetap 'sent'/'replacing', baris tetap masuk seleksi) + null-kan HANYA kaki yang terverifikasi gone (progres parsial tercatat). ID yang belum terverifikasi dipertahankan; retry menit berikut.
- TIDAK ADA jalan pintas -2011 di cabang ini: -2011 ditangani di DALAM cancelCloseLeg / cancelEntryOrderVerified sebagai "alreadyGone lalu verifikasi", tidak pernah menandai paket selesai sendirian.
- Catch luar (:1651-1658) TIDAK diubah (tetap berlaku untuk cabang 'partial'/'filled'; mencatatnya sebagai celah tetangga di pasal 6).

### F2. Seleksi dua fase di settle-signals (settle-signals/index.ts:69-78)

- Fase 1 (baris berbahaya dulu): order_status IN ('sent','partial','replacing') + binance_order_id NOT NULL + sinyal berakhir, .order("synced_at", {ascending: true, nullsFirst: true}), limit 50.
- Fase 2 (baris tertutup): order_status IN ('filled','tp_hit','sl_hit') + syarat yang sama, order + limit yang sama.
- Satu helper lokal `fetchEndedRows(statuses)` dipakai kedua fase supaya blok query+map tidak diduplikasi; pengelompokan per follower + pemrosesan tetap satu alur atas gabungan kedua fase (fase 1 dulu).
- Order synced_at ASC + onUpdate yang selalu menyentuh synced_at membuat baris fase 2 berotasi (tidak ada lagi baris yang jongkok selamanya di depan).
- Batas yang diakui: fase 2 masih bisa dipadati baris bersih (sweep yatim tertunda), tapi itu hanya menunda pembersihan kaki lawan posisi yang SUDAH tertutup, bukan order live yang bisa terisi. Risiko utama (order entry live) tertutup fase 1.

### F3. Cancel pass tetap jalan bila RPC settle error (settle-signals/index.ts:60-62)

- Jangan early-return 500 saat RPC error. Catat error ke cancelSummary.errors + sertakan di respons, lanjutkan cancel pass dengan base = {}. Perubahan kecil, tidak mengubah kontrak sukses.

### F4. Batch sync tiga seleksi (binance-sync-orders/index.ts:151-155)

- Seleksi A (kerja live): order_status IN ('sending','sent','partial','filled','replacing'), order synced_at ASC nullsFirst, limit BATCH_LIMIT.
- Seleksi B1 (retry 2c, tp_hit): order_status = 'tp_hit' + binance_sl_order_id NOT NULL (kaki lawan untuk tp_hit adalah SL), limit BATCH_LIMIT.
- Seleksi B2 (retry 2c, sl_hit): order_status = 'sl_hit' + binance_tp_order_id NOT NULL, limit BATCH_LIMIT.
- rows = [...A, ...B1, ...B2]. Sisa loop tidak berubah: cabang (4) revoked untuk baris tp_hit/sl_hit yang ID lawannya null tidak melakukan apa pun, jadi mengeluarkannya dari batch tidak mengubah perilaku; cabang (3)/(2)/(2b) hanya menyentuh status di seleksi A.
- Hanya memakai filter dasar supabase-js (.in/.eq/.not/.order/.limit); tidak ada sintaks or() eksotis.

## 3. File yang diubah (lingkup akhir)

- supabase/functions/_shared/binance-orders.ts (F1: helper baru + tulis ulang fall-through)
- supabase/functions/settle-signals/index.ts (F2: seleksi dua fase; F3: pass tetap jalan saat RPC error)
- supabase/functions/binance-sync-orders/index.ts (F4: batch tiga seleksi)
- visual-diff/r103b-fix14-plan.md (file ini)
- visual-diff/r103b-fix14-verify.mjs (harness)
- visual-diff/r103b-fix14-defect-report.md (laporan)

TIDAK disentuh: js/, css/, index.html (?v tetap 129), sql/ apa pun (tidak ada migrasi), fungsi lain (binance-send-order, binance-connect, binance-account, binance-refresh-brackets, fetch-binance-prices, fetch-prices, fetch-gold).

## 4. Anti-duplikasi (cek sebelum tulis kode baru)

Dipakai ulang, bukan ditulis baru:
- cancelCloseLeg (:1085) untuk batal kaki SL/TP terverifikasi (pola fix8-A).
- verifyAlgoOrderStatus (:1047) lewat cancelCloseLeg; fetchEntryState (:993) untuk verifikasi entry.
- cancelEntryOrder (:1110) sebagai langkah batal di dalam wrapper terverifikasi.
- cancelOrdersForEndedSignals (:1488) tetap satu-satunya pass pembatalan; settle + sync tetap memanggilnya.
- onUpdate + mapPatch yang sudah ada untuk penulisan progres parsial (ID kaki null hanya bila terverifikasi gone).
- Pola harness fix13 (visual-diff/r103b-fix13-verify.mjs): stub fetch Binance + impor binance-orders.ts asli via type-stripping + bagian E1/S1/N/B.

Tidak dipakai (sengaja): findExistingLeg (sweep yatim hanya untuk cabang tp_hit/sl_hit, tidak berubah), marketClosePosition (tidak ada posisi untuk salinan belum terisi), placeMissingCloseLegs (hanya jalur filled/partial, tidak berubah).

Kode baru: satu wrapper ~25 baris + tulis ulang fall-through ~30 baris + helper fetch fase ~15 baris + restruktur RPC-error ~10 baris + batch tiga seleksi ~15 baris.

## 5. Verifikasi (harness visual-diff/r103b-fix14-verify.mjs)

- E1: NOL em dash baru di seluruh diff ronde (pola fix13: hitung chr(0x2014) pada baris added + isi file baru).
- S1: statis, hanya 3 file fungsi + 3 file visual-diff berubah; js/css/index.html/sql/ beku; strip-type check TS pada 3 file fungsi; node --check harness.
- N (Node, impor binance-orders.ts asli + stub fetch Binance pola fix13):
  - N1 (cermin V8): salinan 'sent' SELL, entry Stop Sell NEW, SL null, TP Buy NEW -> DELETE entry + TP, TIDAK ADA delete SL, onUpdate 'cancelled_signal', aksi "cancelled".
  - N2 (jebakan -2011): TP sudah tiada (DELETE -2011) -> TP terverifikasi gone lewat GET -2011, entry TETAP dibatalkan, aksi "cancelled" (perilaku lama: catch luar akan menandai selesai TANPA membatalkan entry).
  - N3 (batal no-op): DELETE entry sukses palsu (noopDelete) -> verifikasi bilang live -> aksi "failed", TIDAK ADA tulis 'cancelled_signal', ID dipertahankan.
  - N4 (batal gagal keras): DELETE -1003 -> aksi "failed", tidak ada tanda selesai.
  - N5 (entry terisi saat batal): fetchEntryState FILLED -> aksi "left_running" detail "entry filled, routed to filled", onUpdate order_status 'filled', TIDAK ADA DELETE kaki (posisi tetap berpelindung; tick berikut menempatkan kaki). N5b (unit helper): cancelEntryOrderVerified pada entry FILLED -> outcome "open" detail "entry filled during cancel" (backstop balapan ms antara pre-check dan verifikasi).
  - N6 (entry Limit): entryType 'limit', order biasa NEW -> cancelOrder + verifikasi gone, aksi "cancelled".
  - N7 (entry sudah tiada): GET entry -2011 -> "gone", aksi "cancelled".
  - R1-R3 (regresi helper): R1 cabang tp_hit batal kaki lawan terverifikasi (fix8-A); R2 batal lawan tak terverifikasi -> "failed" + ID dipertahankan; R3 cabang 'partial' menyesuaikan kaki untuk kuantitas terisi (backstop fix7).
- B (SQL scratch, pola fix13 bagian B): fixture 60 baris tp_hit beku (kedua ID kaki null, sinyal WIN) + 1 baris 'sent' segar (sinyal CANCELLED) + 1 baris 'partial' segar. REPRO: seleksi lama (satu query, limit 50, tanpa order) TIDAK mengembalikan baris segar. FIX: seleksi dua fase (fase 1 sent/partial/replacing limit 50; fase 2 sisanya limit 50, order synced_at) MENGEMBALIKAN baris segar. Uji setara untuk batch sync (lama: order synced_at ASC limit 50 -> segar hilang; baru: tiga seleksi -> segar ada).
- C (regresi): R1-R3 di atas + S1 membuktikan tidak ada file lain berubah. Tidak ada bagian browser (tidak ada perubahan klien).

## 6. Celah tetangga yang diketahui (TIDAK diperbaiki ronde ini)

- Cabang 'partial' di cancelOrdersForEndedSignals membatalkan kaki SL/TP lewat cancelAlgoOrder mentah (tanpa verifikasi) dan catch luar -2011-nya masih bisa menandai baris selesai selagi kaki hidup. Kelas yang sama dengan D2, untuk salinan TERISI SEBAGIAN. Di luar lingkup (salinan belum terisi); dicatat untuk ronde berikut bila parent memerintahkan.
- Fase 2 settle masih bisa dipadati baris bersih sehingga sweep yatim tertunda (lihat F2). Hanya menunda pembersihan posisi tertutup.
- Verifikasi live butuh deploy + fixture ulang alur V8 (posting SELL PENDING + salin + batal lewat app, lalu cek Binance 1-2 menit: entry + TP hilang; baris salinan 'cancelled_signal'; log "settle cancel" mencatat cancelled:1). Bukan bagian ronde ini; parent yang memerintahkan bila sudah waktunya.

## 7. Fixture uji live (bila parent meminta sesudah deploy)

- Sinyal SELL Stop BTCUSDT (risiko -$50, seperti standar fixture live), salin, batalkan sinyal lewat app, amati Binance: entry + TP harus hilang dalam 1-2 menit; baris copies order_status 'cancelled_signal'; tidak ada order yatim.
- Uji starvation: pass harus menyentuh baris segar walau riwayat tp_hit/sl_hit sudah puluhan baris (itulah kondisi live saat ini).

## 8. Defect report

visual-diff/r103b-fix14-defect-report.md §1-§7 (ringkasan, bukti + akar, desain, perubahan kode, verifikasi harness, regresi + catatan jujur, hasil harness). §8+ milik parent (review/deploy/live).
