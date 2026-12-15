-- R169 inventaris izin (Fase 7 NV1)
-- OLE Signals: 87_r169_grant_binance_connections.sql
-- Grant ini diberikan manual di dashboard pada 2026-12-04 dan
-- belum tercatat di rantai migrasi: binance-refresh-brackets
-- membaca binance_connections langsung sebagai service_role dan
-- gagal permission denied tanpanya. BYPASSRLS tidak mengganti
-- grant tabel. Idempoten, aman dijalankan ulang.

grant select on public.binance_connections to service_role;
