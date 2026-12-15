// OLE Signals - CORS terkunci + timeout fetch keluar (R165, audit
// Fase 7 E7). Dulu Access-Control-Allow-Origin "*" di semua Edge
// Function dan fetch keluar tanpa batas waktu bisa menggantung.
// Sekarang hanya origin situs kita yang diterima; permintaan tanpa
// header Origin (pg_cron, panggilan antar-fungsi) tetap jalan dan
// gerbang autentikasinya masing-masing yang menilai. Origin asing
// ditolak 403 sebelum kerja apa pun.

export const ALLOWED_ORIGIN = "https://olesignals.onrender.com";

export function foreignOriginResponse(req: Request): Response | null {
  const origin = req.headers.get("Origin");
  if (!origin || origin === ALLOWED_ORIGIN) return null;
  return new Response(
    JSON.stringify({ ok: false, code: "origin", error: "origin tidak diizinkan" }),
    { status: 403, headers: { "Content-Type": "application/json", "Vary": "Origin" } },
  );
}

// Fetch dengan batas waktu. Signal pemanggil (bila ada) digabung
// supaya pembatalan dari pemanggil tetap bekerja.
export function fetchWithTimeout(
  input: string | URL | Request,
  init: RequestInit = {},
  timeoutMs = 10_000,
): Promise<Response> {
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
  return fetch(input, { ...init, signal });
}

// Bentuk typeof fetch supaya bisa di-inject menggantikan fetch
// mentah (BinanceClient, scanner, sender, klien Supabase).
export const timedFetch: typeof fetch = (input, init) =>
  fetchWithTimeout(input as string | URL | Request, init);

// Klien Supabase boleh lebih lama dari panggilan luar biasa:
// query/RPC berat cron tidak boleh dipotong 10 detik.
export const supabaseFetch: typeof fetch = (input, init) =>
  fetchWithTimeout(input as string | URL | Request, init, 30_000);
