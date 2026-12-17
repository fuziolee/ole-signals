// OLE Signals — semua akses data lewat klien Supabase.
// TULIS sinyal HANYA lewat RPC (create/update/cancel_signal,
// setup_trader_identity). Tidak ada insert/update/delete langsung ke
// signals / trader_progress / audit_log dari client mana pun.

import { supabase } from './supabase.js';

// ---------------------------------------------------------------- auth ---
export async function getSession() {
  const { data, error } = await supabase.auth.getSession();
  if (error) throw error;
  return data.session;
}

export function onAuthChange(cb) {
  // Teruskan jenis event ke pemanggil: TOKEN_REFRESHED (refresh token
  // otomatis) tidak boleh memindahkan tampilan pengguna (C-01).
  return supabase.auth.onAuthStateChange((event, session) => cb(event, session));
}

export async function signUp(email, password, region) {
  // Arahkan link konfirmasi kembali ke asal pendaftaran (produksi maupun
  // localhost) — tanpa ini Supabase selalu memakai Site URL.
  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: { emailRedirectTo: window.location.origin, data: { region } },
  });
  if (error) throw error;
  return data; // data.session null bila konfirmasi email diwajibkan
}

export async function signIn(email, password) {
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) throw error;
  return data;
}

export async function signOut() {
  const { error } = await supabase.auth.signOut();
  if (error) throw error;
}

// R141: segarkan sesi ini sesudah email berubah supaya JWT dan
// tampilan memakai email baru, sesi ini tetap masuk.
export async function refreshSession() {
  const { data, error } = await supabase.auth.refreshSession();
  if (error) throw error;
  return data;
}

export async function updatePassword(password) {
  const { data, error } = await supabase.auth.updateUser({ password });
  if (error) throw error;
  return data;
}

// Ronde 63: minta link atur ulang kata sandi lewat email. Redirect ke
// produksi (bukan origin) supaya tautan selalu kembali ke web live;
// Supabase tidak membocorkan apakah email terdaftar (anti-enumerasi
// ditegakkan juga di UI: pesan yang sama untuk sukses/gagal).
export async function requestPasswordReset(email) {
  const { data, error } = await supabase.auth.resetPasswordForEmail(email, {
    redirectTo: 'https://olesignals.onrender.com/',
  });
  if (error) throw error;
  return data;
}

// Ronde 64: tukar token hash recovery menjadi sesi. Dipanggil boot setelah
// membaca URL sendiri (klien tidak lagi memproses URL otomatis).
export async function setSession({ access_token, refresh_token }) {
  const { data, error } = await supabase.auth.setSession({ access_token, refresh_token });
  if (error) throw error;
  return data;
}

// Ronde 64: tukar ?code= (PKCE) menjadi sesi. Hanya dipakai bila URL
// membawa code. Di aplikasi ini hanya link reset email yang memakai PKCE.
export async function exchangeCodeForSession(code) {
  const { data, error } = await supabase.auth.exchangeCodeForSession(code);
  if (error) throw error;
  return data;
}

// ---------------------------------------------------------------- profil ---
export async function getMyProfile(userId) {
  const { data, error } = await supabase
    .from('profiles')
    .select('id, username, display_name, avatar_url, region, kyc_status, kyc_full_name, kyc_reference, kyc_reject_reason, display_name_changed_at, username_changed_at, follower_ref_balance_usd, created_at')
    .eq('id', userId)
    .maybeSingle();
  if (error) throw error;
  return data;
}

export async function getMyTrader(userId) {
  const { data, error } = await supabase
    .from('traders')
    .select('profile_id, username, username_changed_at, trader_display_name, trader_avatar_url, is_demo, subscription_price_usd, subscription_price_changed_at, trader_progress(level, balance_usd, level_ref_balance, r_since_level, trades_since_level, max_drawdown_usd, max_drawdown_pct, last_reset_at, reset_cooldown_until, updated_at)')
    .eq('profile_id', userId)
    .maybeSingle();
  if (error) throw error;
  return data;
}

// ------------------------------------------------------- identitas trader ---
// Jawaban RPC: {ok, code, message, ...}. Bila ok=false, kembalikan apa adanya
// supaya UI menampilkan pesan server (bukan menebak).
export async function setupTraderIdentity(username, displayName) {
  const { data, error } = await supabase.rpc('setup_trader_identity', {
    p_username: username,
    p_display_name: displayName,
  });
  if (error) throw error;
  return data;
}

// ---------------------------------------------------------------- sinyal ---
// R61 (T-2): SEMUA daftar sinyal dibaca dari VIEW signals_public, BUKAN
// tabel signals - view me-NULL-kan entry/SL/TP/notional/leverage/margin/
// entry_type untuk sinyal terkunci L5+ (baca tabel mentah dicabut untuk
// anon/authenticated). Ronde 99: lot_size diganti kolom crypto.
// Kolom view memirror tabel persis, jadi select + embed traders(...) ini
// tidak berubah.
function signalSelect() {
  // Embed username TRADER (traders.username, ronde 6b) supaya kartu sinyal
  // publik bisa tampil @username tanpa menunggu S.traders dimuat (ronde 5).
  // Username follower (profiles.username) TIDAK diambil di sini — tidak
  // dipakai permukaan trader mana pun.
  return '*, traders(username, trader_display_name, trader_avatar_url, trader_progress(level, balance_usd))';
}

export async function listPublicSignals(limit = 50) {
  const { data, error } = await supabase
    .from('signals_public')
    .select(signalSelect())
    .neq('status', 'CANCELLED')
    .neq('status', 'EXPIRED')
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) throw error;
  return data || [];
}

export async function listMySignals(userId) {
  const { data, error } = await supabase
    .from('signals_public')
    .select(signalSelect())
    .eq('trader_id', userId)
    .order('created_at', { ascending: false });
  if (error) throw error;
  return data || [];
}

// R104f (F-02): baca satu sinyal segar dari signals_public untuk
// dialog detail, cache lokal bisa basi 2-4 menit sesudah aktivasi
// server-side. Tanpa filter CANCELLED/EXPIRED supaya dialog riwayat
// tetap bisa dibuka; pemanggil fallback ke cache bila baca gagal.
export async function getSignalById(signalId) {
  const { data, error } = await supabase
    .from('signals_public')
    .select(signalSelect())
    .eq('id', signalId)
    .maybeSingle();
  if (error) throw error;
  return data || null;
}

// Ronde 95: ambil SEMUA baris tanpa batas. PostgREST membatasi tiap respons
// ke max 1000 baris, jadi satu permintaan tidak pernah cukup untuk grafik
// profil. Ambil halaman demi halaman dengan .range() sampai satu halaman
// mengembalikan 0 baris (bukti tidak ada lagi). Batas aman 100 halaman
// supaya loop tidak berjalan tanpa akhir bila server bertingkah. `build`
// menerima (from, to) dan mengembalikan query builder untuk satu halaman.
const ALL_PAGE = 1000;
const ALL_MAX_PAGES = 100;
async function fetchAllPages(build) {
  const rows = [];
  let from = 0;
  for (let page = 0; page < ALL_MAX_PAGES; page++) {
    const { data, error } = await build(from, from + ALL_PAGE - 1);
    if (error) throw error;
    const got = data || [];
    rows.push(...got);
    if (got.length === 0) break;
    from += got.length;
  }
  return rows;
}

export async function listTraderSignals(traderId) {
  return fetchAllPages((from, to) => supabase
    .from('signals_public')
    .select(signalSelect())
    .eq('trader_id', traderId)
    .neq('status', 'CANCELLED')
    .neq('status', 'EXPIRED')
    .order('created_at', { ascending: false })
    .range(from, to));
}

export async function createSignal({ pair, direction, entry, sl, tp, notional, leverage, entryType }) {
  const { data, error } = await supabase.rpc('create_signal', {
    p_pair: pair,
    p_direction: direction,
    p_entry: entry,
    p_stop_loss: sl,
    p_take_profit: tp,
    p_notional_usdt: notional,
    p_leverage: leverage,
    p_entry_type: entryType,
    p_idempotency_key: crypto.randomUUID(),
  });
  if (error) throw error;
  return data;
}

export async function updateSignal({ id, pair, direction, entry, sl, tp, notional, leverage, entryType, version }) {
  const { data, error } = await supabase.rpc('update_signal', {
    p_signal_id: id,
    p_pair: pair,
    p_direction: direction,
    p_entry: entry,
    p_stop_loss: sl,
    p_take_profit: tp,
    p_notional_usdt: notional,
    p_leverage: leverage,
    p_entry_type: entryType,
    p_version: version,
  });
  if (error) throw error;
  return data;
}

export async function cancelSignal(id) {
  const { data, error } = await supabase.rpc('cancel_signal', { p_signal_id: id });
  if (error) throw error;
  return data;
}

// Ronde 35: reset statistik trader (sql/23). Jawaban RPC:
// {ok, deleted, paused, cooldown_until, prorata_refund_usdt}.
// Sisa langganan kembali prorata ke Dompet pelanggan (R149).
// hanya penanda jujur — tidak ada dana yang ditulis ke dompet mana pun).
export async function resetTraderStats() {
  const { data, error } = await supabase.rpc('reset_trader_stats');
  if (error) throw error;
  return data;
}

// R9-4: tandai sinyal sebagai sudah dibagikan (set shared_at). Dipanggil
// best-effort dari downloadShareCard — kegagalan RPC tidak merusak bagikan.
export async function markSignalShared(signalId) {
  const { data, error } = await supabase.rpc('mark_signal_shared', { p_signal_id: signalId });
  if (error) throw error;
  return data;
}

// ---------------------------------------------------------------- trader ---
export async function listTraders() {
  const { data, error } = await supabase
    .from('traders')
    .select('profile_id, username, trader_display_name, trader_avatar_url, subscription_price_usd, created_at, trader_progress(level, balance_usd, r_since_level, trades_since_level)')
    .order('created_at', { ascending: false });
  if (error) throw error;
  return data || [];
}

// R113: riwayat skor trader per bulan (sql/68, dibaca publik).
// Urut terbaru dulu; baris pertama = skor berlaku.
export async function listTraderScores(traderId) {
  const { data, error } = await supabase
    .from('trader_scores')
    .select('period_month, score, level, level_points, total_r, total_r_points, profit_factor, profit_factor_points, recovery_factor, recovery_factor_points, drawdown_pct, drawdown_points, trades_6m, validity, price_min_usd, price_max_usd, computed_at')
    .eq('trader_id', traderId)
    .order('period_month', { ascending: false })
    .limit(12);
  if (error) throw error;
  return data || [];
}

// R113: pasang harga langganan (sql/68). price null = gratis.
// Jawaban {ok, code, message, ...}; server memeriksa gerbang Level 5,
// kisaran skor terakhir, dan cooldown sebulan.
export async function setSubscriptionPrice(price) {
  const { data, error } = await supabase.rpc('set_subscription_price', {
    p_price: price,
  });
  if (error) throw error;
  return data;
}

// ID trader demo (kolom traders.is_demo, migrasi 09_demo_traders_migration).
// Best-effort: bila kolom belum diterapkan, kembalikan [] (bukan gagal).
export async function listDemoTraderIds() {
  try {
    const { data, error } = await supabase
      .from('traders')
      .select('profile_id')
      .eq('is_demo', true);
    if (error) throw error;
    return (data || []).map((r) => r.profile_id);
  } catch (e) {
    return [];
  }
}

// Jumlah pengikut satu trader (follows dibaca publik).
export async function countFollowers(traderId) {
  const { count, error } = await supabase
    .from('follows')
    .select('*', { count: 'exact', head: true })
    .eq('trader_id', traderId);
  if (error) throw error;
  return count || 0;
}

// ------------------------------------------------------- sinyal (statistik) ---
// Semua sinyal (kolom ringan) untuk statistik client-side: filter/urutan
// Cari, profil trader, statistik Ruang Kerja, dan peringkat komposit.
export async function listAllSignals() {
  return fetchAllPages((from, to) => supabase
    .from('signals_public')
    // B4-01: join traders agar halaman verifikasi /v/ bisa menampilkan
    // @username + level trader (sebelumnya S.traders kosong di jalur /v/).
    // Ronde 76: subscription_price_usd ditambahkan ke embed agar /v/
    // bisa menampilkan deskripsi terkunci dengan harga yang benar.
    // Kolom ini sudah bisa dibaca anon lewat listTraders, jadi tidak
    // ada paparan baru.
    // Ronde 96: duplicate_of/duplicate_flagged/duplicate_of_username
    // ditambahkan ke select eksplisit ini (signalSelect() memakai '*'
    // sehingga jalur lain otomatis mendapatkannya; jalur ini tidak).
    // Tanpa ketiganya, pengecualian statistik + label /v/ tidak jalan.
    .select('id, trader_id, pair, direction, entry, stop_loss, take_profit, notional_usdt, leverage, margin_usd, entry_type, status, version, shared_at, created_at, expires_at, activated_at, closed_at, close_price, profit_usd, profit_pips, r_value, holding_minutes, duplicate_of, duplicate_flagged, duplicate_of_username, traders(username, trader_display_name, trader_avatar_url, subscription_price_usd, trader_progress(level, balance_usd))')
    .neq('status', 'CANCELLED')
    .neq('status', 'EXPIRED')
    .order('created_at', { ascending: false })
    .range(from, to));
}

// ------------------------------------------------------------- pengikut ---
// Follows / salinan / langganan milik pemanggil (RLS owner-only). Semua
// dibaca nyata dari database; kosong sampai Fase 5 / pembayaran dibangun.
export async function listMyFollows(userId) {
  const { data, error } = await supabase
    .from('follows')
    .select('trader_id, created_at, traders!follows_trader_id_fkey(username, trader_display_name, trader_avatar_url, trader_progress(level, balance_usd))')
    .eq('follower_id', userId)
    .order('created_at', { ascending: false });
  if (error) throw error;
  return data || [];
}

// Ikuti / berhenti mengikuti trader (B2-05). RLS follows_insert_own /
// follows_delete_own mengizinkan pemilik; follows_not_self melarang
// mengikuti diri sendiri.
export async function followTrader(userId, traderId) {
  const { error } = await supabase
    .from('follows')
    .insert({ follower_id: userId, trader_id: traderId });
  if (error) throw error;
}

export async function unfollowTrader(userId, traderId) {
  const { error } = await supabase
    .from('follows')
    .delete()
    .eq('follower_id', userId)
    .eq('trader_id', traderId);
  if (error) throw error;
}

export async function listMyCopies(userId) {
  // R61 (T-2): embed signals!... TIDAK BISA lagi dipakai — embed itu
  // membaca tabel signals mentah (SELECT-nya dicabut untuk klien).
  // Dua kueri: (1) baris copies milik sendiri, (2) baris sinyalnya dari
  // VIEW signals_public (ter-redaksi bila terkunci), digabung di sini.
  // Bentuk hasil SAMA seperti sebelumnya (c.signals = objek sinyal atau
  // null) supaya semua pemanggil tidak berubah.
  const { data, error } = await supabase
    .from('copies')
    // R103b: kolom order pengiriman (sql/52) ikut dibaca supaya status
    // pengiriman di UI jujur (terkirim/gagal/menunggu, bukan tebakan).
    .select('id, signal_id, notional_usdt, leverage, ref_balance_usd, status, created_at, signal_snapshot, binance_order_id, binance_sl_order_id, binance_tp_order_id, order_status, binance_filled_qty, filled_at, synced_at, binance_liquidation_price, order_error')
    .eq('follower_id', userId)
    .order('created_at', { ascending: false });
  if (error) throw error;
  const rows = data || [];
  const ids = [...new Set(rows.map((c) => c.signal_id).filter(Boolean))];
  let byId = {};
  if (ids.length) {
    const { data: sigs, error: sigErr } = await supabase
      .from('signals_public')
      // Ronde 96: duplicate_of/duplicate_flagged/duplicate_of_username
      // untuk label duplikat di baris jurnal.
      .select('id, trader_id, pair, direction, entry, stop_loss, take_profit, notional_usdt, leverage, margin_usd, entry_type, status, created_at, expires_at, closed_at, close_price, profit_usd, profit_pips, r_value, duplicate_of, duplicate_flagged, duplicate_of_username, traders(username, trader_display_name)')
      .in('id', ids);
    if (sigErr) throw sigErr;
    byId = Object.fromEntries((sigs || []).map((s) => [s.id, s]));
  }
  return rows.map((c) => ({ ...c, signals: byId[c.signal_id] || null }));
}

// Ronde 103b-fix6 (D3): baca SATU salinan segar dari DB untuk keputusan
// hapus (uncopyCopy). Daftar kolom SAMA seperti listMyCopies supaya
// pemanggil melihat semua kolom order. Kembalikan null bila baris
// tidak ada (sudah hilang).
export async function getCopyById(copyId) {
  const { data, error } = await supabase
    .from('copies')
    .select('id, signal_id, notional_usdt, leverage, ref_balance_usd, status, created_at, signal_snapshot, binance_order_id, binance_sl_order_id, binance_tp_order_id, order_status, binance_filled_qty, filled_at, synced_at, binance_liquidation_price, order_error')
    .eq('id', copyId)
    .maybeSingle();
  if (error) throw error;
  return data || null;
}

export async function listMySubscriptions(userId) {
  const { data, error } = await supabase
    .from('subscriptions')
    .select('id, trader_id, price_usd, status, started_at, ends_at, traders!subscriptions_trader_id_fkey(username, trader_display_name)')
    .eq('follower_id', userId)
    .order('created_at', { ascending: false });
  if (error) throw error;
  return data || [];
}

// Ronde R104c (auto salin): baca pengaturan auto salin milik sendiri
// (satu baris per trader). Tanpa argumen trader: seluruh baris dipakai
// daftar + editor.
export async function listAutoCopySettings(userId) {
  const { data, error } = await supabase
    .from('auto_copy_settings')
    .select('follower_id, trader_id, enabled, ref_balance_usd, risk_pct, ended_notified_at')
    .eq('follower_id', userId);
  if (error) throw error;
  return data || [];
}

// Ronde R104c: log sinyal dilewati auto salin (30 terbaru). Label
// pair + arah dari snapshot baris skip (sql/67, R112): join ke
// signals_public hanya untuk status, karena view itu menyembunyikan
// sinyal CANCELLED/EXPIRED bukan milik/penyalin sehingga label baris
// lama hilang. TANPA entry/SL/TP/notional/leverage, supaya detail
// sinyal berbayar tidak bocor lewat log (pola R103c).
export async function listAutoCopySkips(userId, limit = 30) {
  const { data, error } = await supabase
    .from('auto_copy_skips')
    .select('id, follower_id, trader_id, signal_id, reason_code, pair, direction, created_at')
    .eq('follower_id', userId)
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) throw error;
  const rows = data || [];
  const ids = [...new Set(rows.map((r) => r.signal_id).filter(Boolean))];
  let byId = {};
  if (ids.length) {
    const { data: sigs, error: sigErr } = await supabase
      .from('signals_public')
      .select('id, pair, direction, status')
      .in('id', ids);
    if (sigErr) throw sigErr;
    byId = Object.fromEntries((sigs || []).map((s) => [s.id, s]));
  }
  return rows.map((r) => ({ ...r, signal: byId[r.signal_id] || null }));
}

// Ronde R104c: toggle auto salin per trader. Jawaban RPC
// {ok, code, settings, message}; ok=false dikembalikan apa adanya
// supaya UI menampilkan pesan server (bukan menebak).
export async function setAutoCopyEnabled(traderId, enabled) {
  const { data, error } = await supabase.rpc('set_auto_copy_enabled', { p_trader_id: traderId, p_enabled: enabled });
  if (error) throw error;
  return data || {};
}

// Ronde R104c: atur saldo acuan + risiko per trader. riskPct dalam
// PERSEN (0,01 sampai 1,00); server menyimpan fraksi (sql/62).
export async function setAutoCopyRisk(traderId, refBalanceUsd, riskPct) {
  const { data, error } = await supabase.rpc('set_auto_copy_risk', { p_trader_id: traderId, p_ref_balance_usd: refBalanceUsd, p_risk_pct: riskPct });
  if (error) throw error;
  return data || {};
}

// ---------------------------------------------------------- notifikasi ---
// R81: lonceng hanya menampilkan notifikasi 30 hari terakhir (TAMPILAN saja;
// baris lama tetap tersimpan di database, tidak dihapus). Badge dihitung dari
// daftar yang sama (S.notifs), jadi ikut jendela ini. Batas 20 terbaru tetap.
const NOTIF_WINDOW_DAYS = 30;
export async function listMyNotifications(userId, limit = 20) {
  const cutoff = new Date(Date.now() - NOTIF_WINDOW_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const { data, error } = await supabase
    .from('notifications')
    .select('id, type, title, message, signal_id, payload, is_read, created_at')
    .eq('user_id', userId)
    .gte('created_at', cutoff)
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) throw error;
  return data || [];
}

// R175: tandai dibaca hanya notifikasi yang tampil (lolos saring
// toggle jenis), bukan semua baris termasuk yang disembunyikan.
export async function markNotificationsRead(ids) {
  if (!ids.length) return [];
  const { data, error } = await supabase
    .from('notifications')
    .update({ is_read: true })
    .in('id', ids)
    .eq('is_read', false)
    .select('id');
  if (error) throw error;
  return data || [];
}

// R175: langganan gratis trader gratis (sql/89).
export async function subscribeFree(traderId) {
  const { data, error } = await supabase.rpc('subscribe_free', {
    p_trader_id: traderId,
  });
  if (error) throw error;
  return data;
}

// B4-05: tandai SATU notifikasi sebagai dibaca saat diklik.
export async function markNotificationRead(notifId) {
  const { error } = await supabase
    .from('notifications')
    .update({ is_read: true })
    .eq('id', notifId);
  if (error) throw error;
}

// ----------------------------------------------------------------- foto ---
// Upload avatar ke bucket Storage 'avatars' (migrasi 08_storage_avatars).
// target 'profile' -> profiles.avatar_url; 'trader' -> traders.trader_avatar_url.
// Gagal dengan pesan jelas bila bucket belum diterapkan di dashboard.
// Jalur file Storage dari URL publik avatar
// (.../storage/v1/object/public/avatars/<userId>/avatar-<ts>.<ext>).
function avatarPathFromUrl(url) {
  const m = String(url || '').match(/\/avatars\/(.+)$/);
  return m ? decodeURIComponent(m[1]) : null;
}

export async function uploadAvatar(file, userId, { target = 'profile', oldUrl = null } = {}) {
  if (!file || !userId) throw new Error('avatar-missing');
  const ext = (file.name.split('.').pop() || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '') || 'jpg';
  const path = `${userId}/avatar-${Date.now()}.${ext}`;
  const { error: upErr } = await supabase.storage
    .from('avatars')
    .upload(path, file, { cacheControl: '3600', upsert: false, contentType: file.type || undefined });
  if (upErr) throw new Error('avatar-upload:' + (upErr.message || 'gagal'));
  const { data: pub } = supabase.storage.from('avatars').getPublicUrl(path);
  const url = pub?.publicUrl;
  if (!url) throw new Error('avatar-url');
  if (target === 'trader') {
    const { error: trErr } = await supabase
      .from('traders')
      .update({ trader_avatar_url: url })
      .eq('profile_id', userId);
    if (trErr) throw trErr;
  } else {
    const { error: profErr } = await supabase
      .from('profiles')
      .update({ avatar_url: url })
      .eq('id', userId);
    if (profErr) throw profErr;
  }
  // A-05: hapus file avatar lama (best effort) agar tidak yatim di
  // Storage — baru dihapus SETELAH unggahan + DB berhasil, supaya foto
  // lama tetap ada bila unggahan gagal.
  const oldPath = avatarPathFromUrl(oldUrl);
  if (oldPath && oldPath !== path) {
    try { await supabase.storage.from('avatars').remove([oldPath]); } catch (e) { /* abaikan */ }
  }
  return url;
}


// ------------------------------------------------------- username (D05) ---
// Cek ketersediaan username (dipakai debounce 250 ms di form). RPC
// check_username mengembalikan {ok, code} — code: ok|empty|format|
// banned|reserved|taken|cooldown. Validasi format/reserved/taken
// ditegakkan server-side; klien hanya menampilkan hasilnya.
export async function checkUsername(kind, username) {
  const { data, error } = await supabase.rpc('check_username', {
    p_kind: kind,
    p_username: username,
  });
  if (error) throw error;
  return data;
}

// Ubah/tetapkan username FOLLOWER (profiles.username). Cooldown 1x/bulan
// ditegakkan server-side (kecuali akun demo — lihat sql/13).
export async function setFollowerUsername(username) {
  const { data, error } = await supabase.rpc('set_follower_username', {
    p_username: username,
  });
  if (error) throw error;
  return data;
}

// Ubah nama profil (profiles.display_name). Cooldown 1x/bulan ditegakkan
// server-side via RPC yang sama polanya (kecuali akun demo).
export async function setProfileName(displayName) {
  const { data, error } = await supabase.rpc('set_profile_name', {
    p_display_name: displayName,
  });
  if (error) throw error;
  return data;
}

// ----------------------------------------------------------------- foto ---
// Hapus avatar (D06): hapus file dari Storage 'avatars' lalu null-kan URL.
// Path file dipulihkan dari URL publik (…/avatars/<path>).
export async function deleteAvatar(userId, { target = 'profile' } = {}) {
  const { data: row, error: readErr } = await supabase
    .from(target === 'trader' ? 'traders' : 'profiles')
    .select(target === 'trader' ? 'trader_avatar_url' : 'avatar_url')
    .eq(target === 'trader' ? 'profile_id' : 'id', userId)
    .maybeSingle();
  if (readErr) throw readErr;
  const url = row ? (row.trader_avatar_url || row.avatar_url) : null;
  if (url) {
    const m = String(url).match(/\/avatars\/(.+)$/);
    if (m) {
      const { error: rmErr } = await supabase.storage.from('avatars').remove([decodeURIComponent(m[1])]);
      if (rmErr) throw new Error('avatar-delete:' + (rmErr.message || 'gagal'));
    }
  }
  if (target === 'trader') {
    const { error } = await supabase.from('traders').update({ trader_avatar_url: null }).eq('profile_id', userId);
    if (error) throw error;
  } else {
    const { error } = await supabase.from('profiles').update({ avatar_url: null }).eq('id', userId);
    if (error) throw error;
  }
}

// -------------------------------------------------------------- salinan ---
// Ronde 103b-fix6 (D3, §6.5): SATU-SATUNYA jalur hapus salinan untuk
// klien. DELETE langsung dicabut server (sql/56, revoke DELETE dari
// authenticated); RPC delete_copy menolak hapus bila salinan masih
// punya order Binance (kode 'has_order') atau sinyalnya AKTIF
// ('signal_active'). Jawaban: {ok:true} atau {ok:false, code, message}.
// Dipakai uncopyCopy untuk salinan tanpa order (yang ber-order lewat
// cancelCopyOrder dulu).
export async function deleteCopy(copyId) {
  const { data, error } = await supabase.rpc('delete_copy', { p_copy_id: copyId });
  if (error) throw error;
  return data || {};
}

// Catat salinan sinyal follower (B2-01, Ronde 73: RPC copy_signal sql/35).
// Insert langsung ke copies dicabut server (revoke), satu-satunya jalan
// tulis adalah RPC SECURITY DEFINER yang memakai auth.uid(), jadi userId
// di sini hanya dipertahankan supaya tanda tangan pemanggil tidak berubah.
// Ronde 103a (dialog Salin, sql/50): parameter leverage + saldo acuan
// follower (keduanya null = nilai sumber / tersimpan). Jawaban RPC:
// {ok, code, duplicate, copy, effective_notional_usd, ref_balance_usd,
// message}. Kembalikan objek copy bentuk {id, ...} seperti sebelumnya +
// teruskan ok/code/duplicate/message + effectiveNotionalUsd/refBalanceUsd.
export async function copySignal(userId, signalId, notionalUsdt, leverage, refBalanceUsd) {
  const { data, error } = await supabase.rpc('copy_signal', { p_signal_id: signalId, p_notional_usdt: notionalUsdt ?? null, p_leverage: leverage ?? null, p_ref_balance_usd: refBalanceUsd ?? null });
  if (error) throw error;
  const res = data || {};
  return { ...(res.copy || {}), ok: res.ok, code: res.code, duplicate: !!res.duplicate, message: res.message, effectiveNotionalUsd: res.effective_notional_usd ?? res.copy?.notional_usdt ?? null, refBalanceUsd: res.ref_balance_usd ?? res.copy?.ref_balance_usd ?? null };
}

// Ronde 103a-fix1 (ubah risiko salinan PENDING, sql/51): parameter
// null = pertahankan nilai tersimpan. Jawaban RPC sama seperti
// copySignal: {ok, code, copy, effective_notional_usd, ref_balance_usd,
// message}. Kembalikan objek copy bentuk {id, ...} + teruskan
// ok/code/message + effectiveNotionalUsd/refBalanceUsd.
export async function updateCopy(copyId, notionalUsdt, leverage, refBalanceUsd) {
  const { data, error } = await supabase.rpc('update_copy', { p_copy_id: copyId, p_notional_usdt: notionalUsdt ?? null, p_leverage: leverage ?? null, p_ref_balance_usd: refBalanceUsd ?? null });
  if (error) throw error;
  const res = data || {};
  // R103b (Q2): update_copy mengembalikan replace_required bila salinan
  // punya order 'sent', teruskan supaya dialog bisa memanggil
  // sendCopyOrder({replace:true}).
  return { ...(res.copy || {}), ok: res.ok, code: res.code, message: res.message, replaceRequired: res.replace_required === true, effectiveNotionalUsd: res.effective_notional_usd ?? res.copy?.notional_usdt ?? null, refBalanceUsd: res.ref_balance_usd ?? res.copy?.ref_balance_usd ?? null };
}

// Ronde 103b: panggil Edge Function binance-send-order. Pola baca body
// galat sama seperti connectBinance (R102-fix5): invoke() melempar
// FunctionsHttpError untuk semua respons non-2xx; body JSON (dengan
// code function) dibaca dari error.context/response supaya kode sampai
// ke UI, bukan semuanya jadi 'network'.
async function invokeSendOrder(body) {
  const { data, error, response } = await supabase.functions.invoke('binance-send-order', { body });
  if (error) {
    const res = (error && error.context) || response;
    if (res && typeof res.json === 'function') {
      try {
        const parsed = await res.json();
        if (parsed && typeof parsed.code === 'string') return parsed;
      } catch {
        // Body bukan JSON / sudah dibaca - jatuh ke throw.
      }
    }
    throw error;
  }
  return data;
}

// Ronde 103b: kirim paket order salinan ke Binance testnet.
// opts.replace = true untuk pengiriman ulang sesudah edit (Q2).
// Jawaban: {ok, order_id, status, refExceedsBalance, availableBalance}
// atau {ok:false, code}. refExceedsBalance = peringatan Q9 (saldo acuan
// melebihi saldo Binance terhubung), TIDAK memblokir pengiriman.
export async function sendCopyOrder(copyId, opts = {}) {
  return invokeSendOrder({ copy_id: copyId, ...(opts.replace ? { action: 'replace' } : {}) });
}

// Ronde 103b: batalkan order Binance + hapus salinan (Q9.1: salinan
// AKTIF tidak bisa dibatalkan, function menolak 'signal_active').
// Dipakai uncopyCopy; salinan tanpa order memakai api.deleteCopy
// (RPC sql/56, Ronde 103b-fix6).
export async function cancelCopyOrder(copyId) {
  return invokeSendOrder({ copy_id: copyId, action: 'cancel' });
}

// ----------------------------------------------------------------- harga ---
// Ronde 99: harga crypto = MARK price Binance dari tabel binance_prices
// (diisi Edge Function fetch-binance-prices tiap 1 menit, R98). Dipakai
// kalkulasi risiko client + ticker Beranda (R37). Registry pair dari
// tabel crypto_pairs (decimals, tick size, min notional, R98).
export async function getCryptoPrices() {
  const { data, error } = await supabase.from('binance_prices').select('pair, mark_price');
  if (error) throw error;
  const map = new Map();
  for (const row of data || []) map.set(row.pair, Number(row.mark_price));
  return map;
}

export async function getCryptoPairs() {
  const { data, error } = await supabase
    .from('crypto_pairs')
    .select('symbol, price_precision, tick_size, step_size, min_notional, max_leverage, leverage_brackets, brackets_updated_at, active')
    .eq('active', true)
    .order('symbol', { ascending: true });
  if (error) throw error;
  return data || [];
}

// R102: status koneksi Binance milik sendiri (tabel
// binance_connections, RLS owner-only). null bila belum terhubung.
// Nilai key/secret TIDAK PERNAH dikembalikan server.
export async function getBinanceStatus() {
  const { data, error } = await supabase.from('binance_connections')
    .select('environment, connected_at').maybeSingle();
  if (error) throw error;
  return data || null;
}

// R102: hubungkan Binance testnet - panggil Edge Function
// binance-connect (verifikasi signed -> simpan ke Vault -> isi
// max_leverage). Key/secret dikirim lewat HTTPS sekali, tidak
// disimpan di browser (lihat renderBinanceTab).
export async function connectBinance(apiKey, apiSecret) {
  const { data, error, response } = await supabase.functions.invoke('binance-connect', {
    body: { api_key: apiKey, api_secret: apiSecret },
  });
  if (error) {
    // R102-fix5: invoke() (functions-js v2) melempar
    // FunctionsHttpError untuk SEMUA respons non-2xx;
    // error.context / response adalah Response mentah
    // (body belum dibaca). Baca body galat di sini
    // supaya kode function (invalid_key, dll) sampai
    // ke UI lewat binanceErrorText, bukan semuanya
    // jadi 'network'. Bila body tidak bisa dibaca /
    // tidak punya code (jaringan murni), tetap throw.
    const res = (error && error.context) || response;
    if (res && typeof res.json === 'function') {
      try {
        const body = await res.json();
        if (body && typeof body.code === 'string') return body;
      } catch {
        // Body bukan JSON / sudah dibaca - jatuh ke throw.
      }
    }
    throw error;
  }
  return data;
}

// R102: putuskan koneksi Binance (hapus secret Vault + baris status).
export async function disconnectBinance() {
  const { data, error } = await supabase.rpc('disconnect_binance');
  if (error) throw error;
  return data;
}

// R103b-fix11: saldo akun Binance MILIK pemanggil (untuk estimasi
// likuidasi cross di form + dialog Salin). Edge Function
// binance-account membaca key pemanggil sendiri (JWT) dan hanya
// mengembalikan dua saldo - tidak ada secret. Gagal apa pun
// (belum terhubung / jaringan / Binance galat) -> null, bukan
// throw, supaya UI menampilkan "\u2014" + hint, bukan crash.
export async function getBinanceAccountBalance() {
  try {
    const { data, error } = await supabase.functions.invoke('binance-account', { body: {} });
    if (error || !data || data.ok !== true) return null;
    const wb = Number(data.totalWalletBalance);
    const av = Number(data.availableBalance);
    if (!Number.isFinite(wb) || wb < 0) return null;
    return { totalWalletBalance: wb, availableBalance: Number.isFinite(av) && av >= 0 ? av : null };
  } catch {
    return null;
  }
}

// R117: wallet terdaftar. Mutasi tambah/hapus/buka beku lewat Edge
// Function wallet-email (kode konfirmasi hanya dikirim ke email akun,
// klien tidak pernah menerimanya). Ganti utama + ini-bukan-saya +
// batal buka beku langsung RPC. Jawaban {ok, code, message, ...}.
async function invokeFunction(name, body) {
  const { data, error, response } = await supabase.functions.invoke(name, { body });
  if (error) {
    const res = (error && error.context) || response;
    if (res && typeof res.json === 'function') {
      try {
        const parsed = await res.json();
        if (parsed && typeof parsed.code === 'string') return parsed;
      } catch {
        // Body bukan JSON: jatuh ke jawaban jaringan jujur di bawah.
      }
    }
    return { ok: false, code: 'network', message: '' };
  }
  return data;
}

export async function getMyWalletState() {
  const { data, error } = await supabase.rpc('get_my_wallet_state');
  if (error) throw error;
  return data;
}

export async function requestWalletChange(kind, { address = null, walletId = null } = {}) {
  return invokeFunction('wallet-email', { action: 'request', kind, address, wallet_id: walletId });
}

export async function confirmWalletChange(requestId, code) {
  return invokeFunction('wallet-email', { action: 'confirm', request_id: requestId, code });
}

// R141: ubah email lewat Edge Function yang sama. Kata sandi saat ini
// hanya diteruskan ke server untuk diverifikasi, tidak disimpan.
export async function requestEmailChange(newEmail, password) {
  return invokeFunction('wallet-email', { action: 'email_request', new_email: newEmail, password });
}

export async function confirmEmailChange(requestId, code, password) {
  return invokeFunction('wallet-email', { action: 'email_confirm', request_id: requestId, code, password });
}

// R146: ubah kata sandi lewat Edge Function yang sama, tanpa kata
// sandi saat ini. Kata sandi baru hanya diteruskan ke server untuk
// diganti, tidak disimpan di klien.
export async function requestPasswordChange() {
  return invokeFunction('wallet-email', { action: 'password_request' });
}

export async function confirmPasswordChange(requestId, code, newPassword) {
  return invokeFunction('wallet-email', {
    action: 'password_confirm', request_id: requestId, code,
    new_password: newPassword,
  });
}

export async function setMainWallet(walletId) {
  const { data, error } = await supabase.rpc('set_main_wallet', { p_wallet_id: walletId });
  if (error) throw error;
  return data;
}

export async function reportWalletNotMe(walletId) {
  const { data, error } = await supabase.rpc('report_wallet_not_me', { p_wallet_id: walletId });
  if (error) throw error;
  return data;
}

export async function cancelUnfreezeWallet() {
  const { data, error } = await supabase.rpc('cancel_unfreeze_wallet');
  if (error) throw error;
  return data;
}

// R128: tiket pembayaran + dompet. Jawaban RPC {ok, code, message, ...}.
export async function getPaymentState(traderId) {
  const { data, error } = await supabase.rpc('get_payment_state', {
    p_trader_id: traderId,
  });
  if (error) throw error;
  return data;
}

export async function createPaymentTicket(traderId, useDompet) {
  const { data, error } = await supabase.rpc('create_payment_ticket', {
    p_trader_id: traderId, p_use_dompet: !!useDompet,
  });
  if (error) throw error;
  return data;
}

export async function paySubscriptionFromDompet(traderId) {
  const { data, error } = await supabase.rpc('pay_subscription_from_dompet', {
    p_trader_id: traderId,
  });
  if (error) throw error;
  return data;
}

export async function cancelPaymentTicket(ticketId) {
  const { data, error } = await supabase.rpc('cancel_payment_ticket', {
    p_ticket_id: ticketId,
  });
  if (error) throw error;
  return data;
}

export async function getMySubscribers() {
  const { data, error } = await supabase.rpc('get_my_subscribers');
  if (error) throw error;
  return data;
}

export async function getMyDompet() {
  const { data, error } = await supabase.rpc('get_my_dompet');
  if (error) throw error;
  return data;
}

// R150: penarikan. Keadaan + antrean admin lewat RPC, kode email
// lewat wallet-email, kirim lewat withdrawal-send (admin saja di
// server). Jumlah dikirim sebagai string desimal persis.
export async function getMyWithdrawalState() {
  const { data, error } = await supabase.rpc('get_my_withdrawal_state');
  if (error) throw error;
  return data;
}

export async function getAdminWithdrawals() {
  const { data, error } = await supabase.rpc('get_admin_withdrawals');
  if (error) throw error;
  return data;
}

export async function approveWithdrawal(withdrawalId) {
  const { data, error } = await supabase.rpc('approve_withdrawal', {
    p_withdrawal_id: withdrawalId,
  });
  if (error) throw error;
  return data;
}

export async function rejectWithdrawal(withdrawalId) {
  const { data, error } = await supabase.rpc('reject_withdrawal', {
    p_withdrawal_id: withdrawalId, p_reason: null,
  });
  if (error) throw error;
  return data;
}

export async function requestWithdrawalCode(amount) {
  return invokeFunction('wallet-email', {
    action: 'withdrawal_request', amount,
  });
}

export async function confirmWithdrawal(requestId, code) {
  return invokeFunction('wallet-email', {
    action: 'withdrawal_confirm', request_id: requestId, code,
  });
}

export async function sendWithdrawal(withdrawalId) {
  return invokeFunction('withdrawal-send', {
    action: 'send', withdrawal_id: withdrawalId,
  });
}

export async function checkHotWallet() {
  return invokeFunction('withdrawal-send', { action: 'check' });
}

// R188: laporan Bantuan sungguhan ke server (sql/95).
export async function submitReport(traderId, reason, description) {
  const { data, error } = await supabase.rpc('submit_report', {
    p_trader_id: traderId, p_reason: reason, p_description: description,
  });
  if (error) throw error;
  return data;
}
export async function listMyReports() {
  const { data, error } = await supabase.rpc('get_my_reports');
  if (error) throw error;
  return data || [];
}
export async function listAdminReports() {
  const { data, error } = await supabase.rpc('get_admin_reports');
  if (error) throw error;
  return data || { is_admin: false, reports: [] };
}
export async function adminUpdateReportStatus(reportId, status) {
  const { data, error } = await supabase.rpc('admin_update_report_status', {
    p_report_id: reportId, p_status: status,
  });
  if (error) throw error;
  return data;
}
export async function adminReplyReport(reportId, message) {
  const { data, error } = await supabase.rpc('admin_reply_report', {
    p_report_id: reportId, p_message: message,
  });
  if (error) throw error;
  return data;
}
export async function adminEditLastReportReply(reportId, message) {
  const { data, error } = await supabase.rpc('admin_edit_last_report_reply', {
    p_report_id: reportId, p_message: message,
  });
  if (error) throw error;
  return data;
}
export async function adminSanctionTrader(reportId, kind, days) {
  const { data, error } = await supabase.rpc('admin_sanction_trader', {
    p_report_id: reportId, p_kind: kind, p_days: days ?? null,
  });
  if (error) throw error;
  return data;
}
export async function adminSanctionTraderDirect(traderId, kind, days) {
  const { data, error } = await supabase.rpc('admin_sanction_trader_direct', {
    p_trader_id: traderId, p_kind: kind, p_days: days ?? null,
  });
  if (error) throw error;
  return data;
}

export async function claimAdminTask(taskType, taskId) {
  const { data, error } = await supabase.rpc('claim_admin_task', {
    p_task_type: taskType, p_task_id: taskId,
  });
  if (error) throw error;
  return data;
}
export async function releaseAdminTask(taskType, taskId) {
  const { data, error } = await supabase.rpc('release_admin_task', {
    p_task_type: taskType, p_task_id: taskId,
  });
  if (error) throw error;
  return data;
}
export async function listAdminRoles() {
  const { data, error } = await supabase.rpc('get_admin_roles');
  if (error) throw error;
  return data || { is_head: false, admins: [] };
}
export async function setAdminRole(username, role) {
  const { data, error } = await supabase.rpc('set_admin_role', {
    p_username: username, p_role: role || null,
  });
  if (error) throw error;
  return data;
}

export async function setMyAdminUsername(username) {
  const { data, error } = await supabase.rpc('set_my_admin_username', {
    p_username: username,
  });
  if (error) throw error;
  return data;
}
export async function getMyAdminRole() {
  const { data, error } = await supabase.rpc('get_my_admin_role');
  if (error) throw error;
  return data || { admin_role: null, admin_username: null, admin_username_custom: false };
}
export async function listAdminAudit() {
  const { data, error } = await supabase.rpc('get_admin_audit', { p_limit: 100 });
  if (error) throw error;
  return data || { is_head: false, entries: [] };
}
