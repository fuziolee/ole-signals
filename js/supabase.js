// OLE Signals — klien Supabase (Auth + PostgREST + RPC).
// Satu-satunya jalan tulis sinyal dari client adalah RPC SECURITY DEFINER
// (create/update/cancel_signal, setup_trader_identity). Client TIDAK PERNAH
// menulis langsung ke tabel signals / trader_progress / audit_log.
// R161: supabase-js 2.120.0 di-vendor lokal (js/vendor/), tanpa CDN.
// Berkas resmi paket npm, sha256 41d8bb734a812c41b876a55beb410fe817b5f3910effa2c0cae5199efdd1e474.
const { createClient } = window.supabase;
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';

// Ronde 64: GoTrue TIDAK BOLEH memproses URL otomatis. Dulu (default
// detectSessionInUrl:true) klien mengonsumsi hash recovery saat init.
// Hash dibersihkan SEBELUM app.js sempat membacanya, sehingga sesi
// recovery menempuh jalur masuk normal (showApp) dan link reset malah
// masuk ke aplikasi. Sekarang boot app.js yang membaca URL recovery
// sendiri SEBELUM penanganan sesi apa pun (readRecoveryParams di app.js).
export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: { detectSessionInUrl: false },
});
