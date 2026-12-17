// OLE Signals - Edge Function wallet-email (R117 + R141 + R146 + R150 + R163).
// Konfirmasi email tambah/hapus wallet + buka beku, email notifikasi
// tambah/hapus berisi tautan "Ini bukan saya", ubah email akun
// (kode ke email baru + kata sandi saat ini, R141), ubah kata
// sandi (kode ke email akun, tanpa kata sandi saat ini, R146), dan
// penarikan (kode ke email akun berisi jumlah + wallet tujuan,
// R150).
// Satu fungsi supaya
// pengirim Gmail SMTP dan secretnya tidak diduplikasi.
//
// KEAMANAN: identitas SELALU dari JWT (auth.getUser). Kode konfirmasi
// dibuat RPC service_role dan HANYA dikirim ke email akun lewat
// fungsi ini; klien tidak pernah menerima kode dari server.
// Pengiriman lewat Gmail SMTP yang sama dengan email akun Supabase
// Auth (aktif sejak 2026-11-28): smtp.gmail.com, username dan
// pengirim fuziole@gmail.com, nama pengirim ole-signals. Butuh satu
// secret dashboard: WALLET_SMTP_PASSWORD (App Password yang sama,
// dimasukkan user sendiri; pengaturan SMTP Auth tidak bisa dibaca
// ulang oleh fungsi ini). Tanpa secret itu fungsi menjawab jujur
// email_not_configured dan membatalkan permintaan, tidak pura-pura
// kode terkirim.
// Port 465 TLS implisit, BUKAN 587 STARTTLS: dokumentasi batas
// Supabase Edge Functions melarang koneksi keluar port 25 dan 587,
// sedangkan Gmail melayani akun yang sama di 465.
// Verify JWT: ON (default dashboard).

import { createClient } from "jsr:@supabase/supabase-js@2.120.0";
import { SMTPClient } from "https://deno.land/x/denomailer@1.6.0/mod.ts";
import { ALLOWED_ORIGIN, foreignOriginResponse, supabaseFetch } from "../_shared/http.ts";

const SITE_URL = "https://olesignals.onrender.com";
const SMTP_HOSTNAME = "smtp.gmail.com";
const SMTP_PORT = 465;
const SMTP_USERNAME = "fuziole@gmail.com";
const EMAIL_FROM = "ole-signals <fuziole@gmail.com>";
const SEND_TIMEOUT_MS = 20_000;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
    },
  });
}

async function sendEmail(
  password: string,
  to: string,
  subject: string,
  html: string,
): Promise<boolean> {
  const client = new SMTPClient({
    connection: {
      hostname: SMTP_HOSTNAME,
      port: SMTP_PORT,
      tls: true,
      auth: { username: SMTP_USERNAME, password },
    },
  });
  try {
    await Promise.race([
      client.send({ from: EMAIL_FROM, to, subject, html }),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error("smtp timeout")), SEND_TIMEOUT_MS)),
    ]);
    return true;
  } catch {
    return false;
  } finally {
    try {
      await client.close();
    } catch {
      // Koneksi yang sudah putus tidak mengubah hasil kirim.
    }
  }
}

// Verifikasi kata sandi saat ini lewat Auth API pada klien terisolasi.
// Sesi verifikasi langsung dikeluarkan; kata sandi tidak disimpan dan
// tidak dicatat. Gagal mengeluarkan sesi verifikasi dianggap gagal,
// supaya tidak ada sesi tambahan yang tertinggal.
async function verifyCurrentPassword(
  supabaseUrl: string,
  anonKey: string,
  userId: string,
  email: string,
  password: string,
): Promise<boolean> {
  const client = createClient(supabaseUrl, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: supabaseFetch },
  });
  const { data, error } = await client.auth.signInWithPassword({ email, password });
  if (error || !data?.user || data.user.id !== userId) return false;
  const { error: outError } = await client.auth.signOut({ scope: "local" });
  return !outError;
}

// Batas laju per akun: hitung percobaan di RPC service_role
// sebelum kerja apa pun. Mengembalikan Response penolakan, atau
// null bila boleh lanjut. Gagal hitung = gagal tertutup (502),
// bukan lolos tanpa rem.
async function consumeRate(
  serviceClient: ReturnType<typeof createClient<any>>,
  rpc: string,
  userId: string,
  action: string,
): Promise<Response | null> {
  const { data: rate, error: rateError } = await serviceClient.rpc(rpc, {
    p_user_id: userId,
    p_action: action,
  });
  if (rateError || !rate) {
    return json({ ok: false, code: "network",
      message: "Server tidak bisa memproses. Coba lagi nanti." }, 502);
  }
  if (!rate.ok) return json(rate, 429);
  return null;
}

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));
}

Deno.serve(async (req) => {
  const foreign = foreignOriginResponse(req);
  if (foreign) return foreign;
  if (req.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
      },
    });
  }
  if (req.method !== "POST") {
    return json({ ok: false, code: "method", message: "method harus POST" }, 405);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    return json({ ok: false, code: "config", message: "secret Supabase belum tersedia" }, 500);
  }
  const smtpPassword = Deno.env.get("WALLET_SMTP_PASSWORD");

  const authHeader = req.headers.get("Authorization") ?? "";
  const userClient = createClient(supabaseUrl, anonKey, {
    global: { fetch: supabaseFetch, headers: { Authorization: authHeader } },
  });
  const { data: { user }, error: authError } = await userClient.auth.getUser();
  if (authError || !user || !user.email) {
    return json({ ok: false, code: "notloggedin", message: "Anda harus masuk terlebih dahulu." }, 401);
  }
  const serviceClient = createClient<any>(supabaseUrl, serviceRoleKey, { global: { fetch: supabaseFetch } });

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json({ ok: false, code: "invalid", message: "Body tidak valid." }, 400);
  }

  // --- Minta kode konfirmasi (tambah / hapus / buka beku) ---
  if (body.action === "request") {
    const kind = String(body.kind ?? "");
    if (!["add", "remove", "unfreeze"].includes(kind)) {
      return json({ ok: false, code: "invalid", message: "Jenis permintaan tidak dikenal." }, 400);
    }
    if (!smtpPassword) {
      return json({
        ok: false, code: "email_not_configured",
        message: "Pengiriman email konfirmasi belum dikonfigurasi di server. Hubungi admin.",
      }, 503);
    }
    // R163: maks 5 ambil kode wallet per jam per akun.
    const limited = await consumeRate(
      serviceClient, "consume_rate_attempt", user.id, "wallet_request");
    if (limited) return limited;
    const { data, error } = await serviceClient.rpc("create_wallet_change_request", {
      p_user_id: user.id,
      p_action: kind,
      p_address: typeof body.address === "string" ? body.address : null,
      p_wallet_id: typeof body.wallet_id === "string" ? body.wallet_id : null,
    });
    if (error || !data) {
      return json({ ok: false, code: "network", message: "Server tidak bisa membuat permintaan." }, 502);
    }
    if (!data.ok) return json(data, 400);

    const what = kind === "add"
      ? `menambahkan wallet ${esc(String(body.address ?? ""))}`
      : kind === "remove"
      ? "menghapus wallet terdaftar"
      : "mengajukan buka beku penarikan";
    const sent = await sendEmail(
      smtpPassword, user.email,
      "Kode konfirmasi wallet OLE Signals",
      `<p>Anda meminta ${what} di OLE Signals.</p>` +
        `<p>Kode konfirmasi Anda: <b style="font-size:22px;letter-spacing:3px">${esc(String(data.confirm_code))}</b></p>` +
        `<p>Kode berlaku 15 menit dan hanya bisa dipakai sekali. ` +
        `Bila ini bukan Anda, abaikan email ini dan segera ganti kata sandi.</p>`,
    );
    if (!sent) {
      await serviceClient.rpc("cancel_wallet_change_request", {
        p_request_id: data.request_id,
      });
      return json({
        ok: false, code: "email_failed",
        message: "Email konfirmasi gagal terkirim. Coba lagi nanti.",
      }, 502);
    }
    return json({
      ok: true, code: "ok", request_id: data.request_id,
      expires_at: data.expires_at,
    });
  }

  // --- Konfirmasi kode ---
  if (body.action === "confirm") {
    // R163: maks 5 konfirmasi wallet per jam per akun, dihitung
    // sebelum kode dinilai supaya tebakan paralel ikut tertahan.
    const limited = await consumeRate(
      serviceClient, "consume_rate_attempt", user.id, "wallet_confirm");
    if (limited) return limited;
    const { data, error } = await userClient.rpc("confirm_wallet_change", {
      p_request_id: String(body.request_id ?? ""),
      p_code: String(body.code ?? ""),
    });
    if (error || !data) {
      return json({ ok: false, code: "network", message: "Server tidak bisa mengonfirmasi." }, 502);
    }
    if (!data.ok) return json(data, 400);

    // Email notifikasi tambah/hapus + tautan "Ini bukan saya".
    // Gagal kirim tidak membatalkan perubahan yang sudah terkonfirmasi.
    let emailNotification = false;
    if ((data.action === "add" || data.action === "remove") && smtpPassword) {
      const { data: tok } = await serviceClient.rpc("create_wallet_notme_token", {
        p_user_id: user.id,
        p_wallet_id: data.action === "add" ? data.wallet_id : null,
      });
      const link = tok?.ok
        ? `${SITE_URL}/#wallet-notme/${tok.request_id}.${tok.confirm_code}`
        : SITE_URL;
      emailNotification = await sendEmail(
        smtpPassword, user.email,
        data.action === "add" ? "Wallet ditambahkan di OLE Signals" : "Wallet dihapus di OLE Signals",
        `<p>Wallet ${esc(String(data.address_display ?? ""))} ` +
          `${data.action === "add" ? "ditambahkan" : "dihapus"} dari akun OLE Signals Anda. ` +
          `Penarikan terkunci 24 jam.</p>` +
          `<p>Bila ini bukan Anda, tekan tautan ini untuk membekukan penarikan: ` +
          `<a href="${esc(link)}">Ini bukan saya</a></p>`,
      );
    }
    return json({ ...data, email_notification: emailNotification });
  }

  // --- R141/R146: ubah email / ubah kata sandi ---
  // Preamble sama: SMTP siap + batas laju dihitung dulu. Ubah email
  // (R141) wajib kata sandi saat ini diverifikasi server; ubah kata
  // sandi (R146) tanpa kata sandi saat ini atas perintah user,
  // penjaganya kode email + batas laju + kunci penarikan 24 jam.
  // Kata sandi tidak disimpan/dicatat.
  if (["email_request", "email_confirm", "password_request", "password_confirm"]
    .includes(String(body.action))) {
    if (!smtpPassword) {
      return json({
        ok: false, code: "email_not_configured",
        message: "Pengiriman email belum dikonfigurasi di server. Hubungi admin.",
      }, 503);
    }
    const isPassword = String(body.action).startsWith("password_");
    const rateAction = String(body.action).endsWith("_request") ? "request" : "confirm";
    const limited = await consumeRate(
      serviceClient,
      isPassword ? "consume_password_change_attempt" : "consume_email_change_attempt",
      user.id, rateAction);
    if (limited) return limited;
    const newPassword = typeof body.new_password === "string" ? body.new_password : "";
    if (!isPassword) {
      const password = typeof body.password === "string" ? body.password : "";
      if (!password || password.length > 256
        || !await verifyCurrentPassword(
          supabaseUrl, anonKey, user.id, user.email, password)) {
        return json({ ok: false, code: "password_wrong",
          message: "Kata sandi saat ini salah." }, 400);
      }
    }

    if (body.action === "email_request") {
      const newEmail = typeof body.new_email === "string" ? body.new_email : "";
      const { data, error } = await serviceClient.rpc("create_email_change_request", {
        p_user_id: user.id,
        p_old_email: user.email,
        p_new_email: newEmail,
      });
      if (error || !data) {
        return json({ ok: false, code: "network",
          message: "Server tidak bisa membuat permintaan." }, 502);
      }
      if (!data.ok) return json(data, 400);
      const sent = await sendEmail(
        smtpPassword, String(data.new_email),
        "Kode verifikasi ubah email OLE Signals",
        `<p>Anda meminta mengubah email akun OLE Signals ke alamat ini.</p>` +
          `<p>Kode verifikasi Anda: <b style="font-size:22px;letter-spacing:3px">${esc(String(data.confirm_code))}</b></p>` +
          `<p>Kode berlaku 15 menit dan hanya bisa dipakai sekali. ` +
          `Bila ini bukan Anda, abaikan email ini.</p>`,
      );
      if (!sent) {
        await serviceClient.rpc("cancel_email_change_request", {
          p_request_id: data.request_id,
        });
        return json({ ok: false, code: "email_failed",
          message: "Email kode gagal terkirim. Coba lagi nanti." }, 502);
      }
      return json({ ok: true, code: "ok", request_id: data.request_id,
        expires_at: data.expires_at });
    }

    if (body.action === "email_confirm") {
      // --- R141: kirim (klaim kode, ubah email Auth, finalisasi) ---
      const requestId = typeof body.request_id === "string" ? body.request_id : "";
      const code = typeof body.code === "string" ? body.code : "";
      if (!/^[0-9a-f-]{36}$/i.test(requestId) || !/^\d{6}$/.test(code)) {
        return json({ ok: false, code: "codewrong",
          message: "Kode salah. Periksa email baru Anda dan coba lagi." }, 400);
      }
      const { data: claim, error: claimError } = await serviceClient.rpc(
        "claim_email_change_request",
        { p_user_id: user.id, p_request_id: requestId, p_code: code },
      );
      if (claimError || !claim) {
        return json({ ok: false, code: "network",
          message: "Server tidak bisa memproses. Coba lagi nanti." }, 502);
      }
      if (!claim.ok) return json(claim, 400);

      if (!claim.already_applied) {
        const { error: updateError } = await serviceClient.auth.admin.updateUserById(
          user.id, { email: String(claim.new_email), email_confirm: true });
        if (updateError) {
          await serviceClient.rpc("release_email_change_claim", {
            p_user_id: user.id, p_request_id: requestId,
          });
          return json({ ok: false, code: "email_change_failed",
            message: "Email belum berubah. Coba lagi nanti." }, 502);
        }
      }
      if (!claim.already_completed) {
        const accessToken = authHeader.replace(/^Bearer\s+/i, "");
        const { error: signOutError } = await serviceClient.auth.admin.signOut(
          accessToken, "others");
        if (signOutError) {
          return json({ ok: false, code: "network",
            message: "Email berubah tetapi sesi lain belum bisa dikeluarkan. Tekan Kirim lagi sebentar lagi." }, 502);
        }
      }
      const { data: fin, error: finError } = await serviceClient.rpc(
        "finalize_email_change_request",
        { p_user_id: user.id, p_request_id: requestId },
      );
      if (finError || !fin) {
        return json({ ok: false, code: "network",
          message: "Server tidak bisa menyelesaikan perubahan. Tekan Kirim lagi." }, 502);
      }
      if (!fin.ok) return json(fin, 400);

      // Notifikasi ke email LAMA + tautan Ini bukan saya pola wallet.
      // Gagal kirim tidak membatalkan perubahan yang sudah sah.
      const { data: tok } = await serviceClient.rpc("create_wallet_notme_token", {
        p_user_id: user.id,
        p_wallet_id: null,
      });
      const link = tok?.ok
        ? `${SITE_URL}/#wallet-notme/${tok.request_id}.${tok.confirm_code}`
        : SITE_URL;
      const emailNotification = await sendEmail(
        smtpPassword, String(fin.old_email),
        "Email akun OLE Signals berubah",
        `<p>Email akun OLE Signals Anda berubah dari ${esc(String(fin.old_email))} ` +
          `ke ${esc(String(fin.new_email))}. Penarikan terkunci 24 jam.</p>` +
          `<p>Bila ini bukan Anda, tekan tautan ini untuk membekukan penarikan: ` +
          `<a href="${esc(link)}">Ini bukan saya</a></p>`,
      );
      return json({ ok: true, code: "ok", new_email: fin.new_email,
        withdraw_locked_until: fin.withdraw_locked_until,
        email_notification: emailNotification });
    }

    // --- R146: ambil kode ubah kata sandi (kode ke email AKUN) ---
    if (body.action === "password_request") {
      const { data, error } = await serviceClient.rpc("create_password_change_request", {
        p_user_id: user.id,
      });
      if (error || !data) {
        return json({ ok: false, code: "network",
          message: "Server tidak bisa membuat permintaan." }, 502);
      }
      if (!data.ok) return json(data, 400);
      const sent = await sendEmail(
        smtpPassword, user.email,
        "Kode verifikasi ubah kata sandi OLE Signals",
        `<p>Anda meminta mengubah kata sandi akun OLE Signals.</p>` +
          `<p>Kode verifikasi Anda: <b style="font-size:22px;letter-spacing:3px">${esc(String(data.confirm_code))}</b></p>` +
          `<p>Kode berlaku 15 menit dan hanya bisa dipakai sekali. ` +
          `Bila ini bukan Anda, abaikan email ini dan segera periksa akun Anda.</p>`,
      );
      if (!sent) {
        await serviceClient.rpc("cancel_password_change_request", {
          p_request_id: data.request_id,
        });
        return json({ ok: false, code: "email_failed",
          message: "Email kode gagal terkirim. Coba lagi nanti." }, 502);
      }
      return json({ ok: true, code: "ok", request_id: data.request_id,
        expires_at: data.expires_at });
    }

    // --- R146: kirim (klaim kode, ubah kata sandi Auth, finalisasi) ---
    if (newPassword.length < 8 || newPassword.length > 256) {
      return json({ ok: false, code: "password_weak",
        message: "Kata sandi baru minimal 8 karakter." }, 400);
    }
    const requestId = typeof body.request_id === "string" ? body.request_id : "";
    const code = typeof body.code === "string" ? body.code : "";
    if (!/^[0-9a-f-]{36}$/i.test(requestId) || !/^\d{6}$/.test(code)) {
      return json({ ok: false, code: "codewrong",
        message: "Kode salah. Periksa email Anda dan coba lagi." }, 400);
    }
    const { data: claim, error: claimError } = await serviceClient.rpc(
      "claim_password_change_request",
      { p_user_id: user.id, p_request_id: requestId, p_code: code },
    );
    if (claimError || !claim) {
      return json({ ok: false, code: "network",
        message: "Server tidak bisa memproses. Coba lagi nanti." }, 502);
    }
    if (!claim.ok) return json(claim, 400);

    if (!claim.already_applied) {
      // Kata sandi baru yang sama dengan kata sandi akun sekarang
      // ditolak. Dicek sesudah klaim supaya pengulangan
      // already_applied (kata sandi Auth telanjur berubah ke kata
      // sandi baru) tidak ikut tertolak; klaim dilepas supaya kode
      // yang sama bisa dipakai lagi dengan kata sandi yang beda.
      if (await verifyCurrentPassword(
        supabaseUrl, anonKey, user.id, user.email, newPassword)) {
        await serviceClient.rpc("release_password_change_claim", {
          p_user_id: user.id, p_request_id: requestId,
        });
        return json({ ok: false, code: "password_same",
          message: "Kata sandi baru sama dengan kata sandi saat ini." }, 400);
      }
      const { error: updateError } = await serviceClient.auth.admin.updateUserById(
        user.id, { password: newPassword });
      if (updateError) {
        await serviceClient.rpc("release_password_change_claim", {
          p_user_id: user.id, p_request_id: requestId,
        });
        return json({ ok: false, code: "password_change_failed",
          message: "Kata sandi belum berubah. Coba lagi nanti." }, 502);
      }
    }
    if (!claim.already_completed) {
      const accessToken = authHeader.replace(/^Bearer\s+/i, "");
      const { error: signOutError } = await serviceClient.auth.admin.signOut(
        accessToken, "others");
      if (signOutError) {
        return json({ ok: false, code: "network",
          message: "Kata sandi berubah tetapi sesi lain belum bisa dikeluarkan. Tekan Kirim lagi sebentar lagi." }, 502);
      }
    }
    const { data: fin, error: finError } = await serviceClient.rpc(
      "finalize_password_change_request",
      { p_user_id: user.id, p_request_id: requestId },
    );
    if (finError || !fin) {
      return json({ ok: false, code: "network",
        message: "Server tidak bisa menyelesaikan perubahan. Tekan Kirim lagi." }, 502);
    }
    if (!fin.ok) return json(fin, 400);

    // Notifikasi ke email akun + tautan Ini bukan saya pola wallet.
    // Gagal kirim tidak membatalkan perubahan yang sudah sah.
    const { data: tok } = await serviceClient.rpc("create_wallet_notme_token", {
      p_user_id: user.id,
      p_wallet_id: null,
    });
    const link = tok?.ok
      ? `${SITE_URL}/#wallet-notme/${tok.request_id}.${tok.confirm_code}`
      : SITE_URL;
    const emailNotification = await sendEmail(
      smtpPassword, user.email,
      "Kata sandi akun OLE Signals berubah",
      `<p>Kata sandi akun OLE Signals Anda berubah. Penarikan terkunci 24 jam.</p>` +
        `<p>Bila ini bukan Anda, tekan tautan ini untuk membekukan penarikan: ` +
        `<a href="${esc(link)}">Ini bukan saya</a></p>`,
    );
    return json({ ok: true, code: "ok",
      withdraw_locked_until: fin.withdraw_locked_until,
      email_notification: emailNotification });
  }

  // --- R150: penarikan (kode ke email AKUN, jumlah + tujuan di email
  // supaya kode tidak bisa dialihkan ke jumlah atau wallet lain).
  // Syarat penarikan dinilai RPC sebelum kode dibuat dan dinilai
  // ulang saat konfirmasi; saldo dikunci atomik di RPC konfirmasi.
  if (body.action === "withdrawal_request"
    || body.action === "withdrawal_confirm") {
    if (!smtpPassword) {
      return json({
        ok: false, code: "email_not_configured",
        message: "Pengiriman email belum dikonfigurasi di server. Hubungi admin.",
      }, 503);
    }
    const rateAction = body.action === "withdrawal_request"
      ? "request" : "confirm";
    const limited = await consumeRate(
      serviceClient, "consume_withdrawal_attempt", user.id, rateAction);
    if (limited) return limited;

    if (body.action === "withdrawal_request") {
      // Jumlah sebagai string desimal persis, tidak lewat float.
      const amount = typeof body.amount === "string" ? body.amount.trim() : "";
      if (!/^\d+(\.\d{1,6})?$/.test(amount)) {
        return json({ ok: false, code: "invalid_amount",
          message: "Jumlah penarikan tidak valid." }, 400);
      }
      const { data, error } = await serviceClient.rpc(
        "create_withdrawal_code_request",
        { p_user_id: user.id, p_amount_usdt: amount },
      );
      if (error || !data) {
        return json({ ok: false, code: "network",
          message: "Server tidak bisa membuat permintaan." }, 502);
      }
      if (!data.ok) return json(data, 400);
      const sent = await sendEmail(
        smtpPassword, user.email,
        "Kode konfirmasi penarikan OLE Signals",
        `<p>Anda meminta penarikan <b>${esc(amount)} USDT</b> ke wallet ` +
          `${esc(String(data.destination_display))} di OLE Signals.</p>` +
          `<p>Kode konfirmasi Anda: <b style="font-size:22px;letter-spacing:3px">${esc(String(data.confirm_code))}</b></p>` +
          `<p>Kode berlaku 15 menit dan hanya bisa dipakai sekali. ` +
          `Bila ini bukan Anda, abaikan email ini dan segera periksa akun Anda.</p>`,
      );
      if (!sent) {
        await serviceClient.rpc("cancel_withdrawal_code_request", {
          p_request_id: data.request_id,
        });
        return json({ ok: false, code: "email_failed",
          message: "Email kode gagal terkirim. Coba lagi nanti." }, 502);
      }
      return json({ ok: true, code: "ok", request_id: data.request_id,
        expires_at: data.expires_at });
    }

    const requestId = typeof body.request_id === "string" ? body.request_id : "";
    const code = typeof body.code === "string" ? body.code : "";
    if (!/^[0-9a-f-]{36}$/i.test(requestId) || !/^\d{6}$/.test(code)) {
      return json({ ok: false, code: "codewrong",
        message: "Kode salah. Periksa email Anda dan coba lagi." }, 400);
    }
    const { data, error } = await serviceClient.rpc(
      "confirm_withdrawal_request",
      { p_user_id: user.id, p_request_id: requestId, p_code: code },
    );
    if (error || !data) {
      return json({ ok: false, code: "network",
        message: "Server tidak bisa memproses. Coba lagi nanti." }, 502);
    }
    if (!data.ok) return json(data, 400);
    return json(data);
  }

  return json({ ok: false, code: "invalid", message: "Aksi tidak dikenal." }, 400);
});
