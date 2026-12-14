-- =====================================================================
-- OLE Signals: 79_r150_fix1_service_role_profiles.sql
-- Perbaikan R150: Edge Function withdrawal-send memeriksa admin
-- langsung ke public.profiles memakai klien service_role. Rantai
-- migrasi hanya memberi SELECT profiles ke anon/authenticated
-- (sql/02, lalu anon dicabut sql/17); tidak ada grant profiles ke
-- service_role, dan BYPASSRLS tidak menggantikan grant tabel.
-- Akibatnya select is_admin gagal permission denied, profile null,
-- admin sah menerima 403 sebelum attempt kirim tercatat.
--
-- Grant paling sempit untuk query itu: kolom id (WHERE) dan
-- is_admin saja. Kolom profil lain tetap tidak terbaca service_role
-- lewat grant ini. Idempoten, aman dijalankan ulang.
-- =====================================================================

grant select (id, is_admin) on public.profiles to service_role;
