// Kontrak API status COD pembeli (T-034): GET /api/cod/saya. Hanya untuk tampilan opsi "Bayar di tempat";
// penerbitan pesanan COD selalu dicek ulang server di dalam transaksi (docs/flow/pembayaran.md §10.2).
import { z } from "zod";

export const statusCodSayaSchema = z.object({
  /** true hanya bila akun layak (lolos KPI 3 minggu berturut-turut) dan COD sedang tersedia. */
  tersedia: z.boolean(),
  /** Batas per pesanan (rupiah, sebelum saldo, P-18); null bila tidak tersedia. */
  batasRp: z.number().int().positive().nullable(),
});
export type StatusCodSaya = z.infer<typeof statusCodSayaSchema>;
