-- T-031 kalkulator ongkir, expand-only (docs/spec/T-031-kalkulator-ongkir.md §4):
--   `tarif_armada` = riwayat versi tarif (append-only, T-004 M5). Setiap perubahan tarif = baris baru;
--   UPDATE/DELETE ditolak DB untuk semua peran (jaring pengaman audit, temuan Security Auditor T-031).
--   Tidak ada jalur aplikasi yang sah meng-UPDATE/DELETE tarif, jadi tanpa pengecualian.
--   Fungsi tolak_ubah_append_only() dari 0002.
--
-- URUTAN: nomor 0012 karena T-023 (branch task/T-023-cutoff-grup) memakai 0010 & 0011. PR T-031
-- WAJIB di-merge SETELAH T-023. `when` jurnal 0012 > `when` 0011 T-023 (Drizzle hanya menjalankan
-- migrasi yang `when`-nya lebih baru dari migrasi terakhir yang tercatat). Konflik _journal.json saat
-- merge: pertahankan entri 10, 11, lalu 12 (urut `when`).
-- Tanpa snapshot meta 0012: hanya trigger (tidak tercatat di snapshot Drizzle).
CREATE TRIGGER "tarif_armada_append_only" BEFORE UPDATE OR DELETE ON "tarif_armada"
  FOR EACH ROW EXECUTE FUNCTION tolak_ubah_append_only();
