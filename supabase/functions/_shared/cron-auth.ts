// OLE Signals - autentikasi pemanggil cron (R158, audit Fase 7 E1).
// Fungsi cron dipanggil pg_cron lewat HTTP; anon key adalah JWT sah
// sehingga Verify JWT tidak membedakan cron kita dari orang luar.
// Gerbangnya secret bersama: pg_cron mengirim header x-cron-secret
// dari Vault (sql/81), fungsi membandingkannya dengan env CRON_SECRET
// (secret dashboard, nilai sama, diisi user, tidak pernah di repo).
// Fail-closed: env kosong/terlalu pendek atau header tidak cocok
// berarti ditolak. Perbandingan lewat digest SHA-256 kedua sisi
// supaya waktu banding tidak membocorkan panjang/isi secret.

export const CRON_SECRET_HEADER = "x-cron-secret";
const MIN_SECRET_LENGTH = 32;

async function sha256(text: string): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return new Uint8Array(digest);
}

export async function cronSecretOk(
  req: Request,
  envSecret: string | undefined = Deno.env.get("CRON_SECRET"),
): Promise<boolean> {
  if (!envSecret || envSecret.length < MIN_SECRET_LENGTH) return false;
  const given = req.headers.get(CRON_SECRET_HEADER);
  if (!given) return false;
  const [a, b] = await Promise.all([sha256(given), sha256(envSecret)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}
