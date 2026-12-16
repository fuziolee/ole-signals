// R181: satu helper batas laju Edge Function, pola R163.
// Hitungan di RPC consume_rate_attempt (service_role saja),
// batas + jendela per action ditentukan server SQL:
// wallet/binance-connect 5/jam, binance-account 30/menit,
// binance-send-order 60/menit. Gagal hitung = gagal tertutup.

type RateClient = {
  rpc: (
    fn: string,
    args: Record<string, unknown>,
  ) => PromiseLike<{ data: unknown; error: unknown }>;
};

export type RateVerdict =
  | { ok: true }
  | { ok: false; status: 429 | 502; retryAfter: string | null };

export async function consumeRate(
  serviceClient: RateClient,
  userId: string,
  action: string,
): Promise<RateVerdict> {
  const { data, error } = await serviceClient.rpc(
    "consume_rate_attempt",
    { p_user_id: userId, p_action: action },
  );
  const rate = data as { ok?: unknown; retry_after?: unknown } | null;
  if (error || !rate || typeof rate.ok !== "boolean") {
    return { ok: false, status: 502, retryAfter: null };
  }
  if (!rate.ok) {
    return {
      ok: false,
      status: 429,
      retryAfter: typeof rate.retry_after === "string" ? rate.retry_after : null,
    };
  }
  return { ok: true };
}
