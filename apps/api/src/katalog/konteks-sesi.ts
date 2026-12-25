// Konteks harga katalog per sesi (T-064, KP-01 DIPUTUSKAN 2026-12-24 sementara): kartu & detail memakai
// harga grup (+ coret harga satuan) HANYA bila sesi punya TEPAT SATU grup berjalan (U-03: tombol tambah
// langsung masuk ke grup itu), grup itu di gudang yang sama dengan zona katalog, dan syaratnya terpenuhi.
// Selain itu konteks KATALOG (harga satuan + chip "Harga Belanja Bareng"). > 1 grup → KATALOG (KP-03:
// tidak jelas grup mana; barang dipilih lewat lembar "Masukkan ke mana?").
//
// Tidak pernah menolak permintaan katalog: sesi tidak ada / ditolak (CSRF tidak relevan untuk GET, akun
// beku/dihapus) = tamu (null). Galat grup dibiarkan naik → rute katalog jatuh ke KATALOG + log.
import type { FastifyRequest } from "fastify";
import type { AutentikasiPembeli } from "../pembeli/autentikasi.js";
import type { KonteksGrup } from "../grup/layanan.js";
import type { KonteksHargaKatalog, PenentuKonteksHarga } from "./rute.js";

export interface OpsiKonteksSesi {
  readonly autentikasi: AutentikasiPembeli;
  /** `LayananGrup.grupSaya`: grup tahap pengumpulan (DIBUKA/AKTIF, tagihan belum terbit) milik akun. */
  readonly grupSaya: (akunId: string) => Promise<readonly KonteksGrup[]>;
}

const POLA_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Keputusan murni dari daftar grup berjalan (diuji terpisah). */
export function konteksDariGrup(
  grup: readonly Pick<KonteksGrup, "keadaan" | "syarat">[],
  gudangId: string,
): KonteksHargaKatalog {
  const satu = grup.length === 1 ? grup[0] : undefined;
  if (!satu) return { grupBerlaku: false };
  const g = satu.keadaan.grup;
  const berjalan =
    (g.status === "DIBUKA" || g.status === "AKTIF") && g.tagihanDiterbitkanPada === null;
  return { grupBerlaku: berjalan && g.gudangId === gudangId && satu.syarat.terpenuhi };
}

export function buatKonteksHargaSesi(o: OpsiKonteksSesi): PenentuKonteksHarga {
  return async (req: FastifyRequest, gudangId: string) => {
    // Tanpa cookie sama sekali → tamu tanpa menyentuh DB sesi.
    if (!req.headers.cookie) return null;
    const sesi = await o.autentikasi(req);
    if (sesi === null || "tolak" in sesi) return null;
    const akunId = typeof sesi.akunId === "string" ? sesi.akunId.toLowerCase() : "";
    if (!POLA_UUID.test(akunId)) return null;
    return konteksDariGrup(await o.grupSaya(akunId), gudangId);
  };
}
