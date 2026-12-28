// Kontrak autentikasi pembeli untuk semua rute pembeli (T-016c): SATU-SATUNYA sumber tipe
// `AutentikasiPembeli`, bawaan `tolakSemuaSampaiT016`, dan hook `hookAutentikasi`. Modul lain
// (`masuk/autentikasi.ts`, `saldo/rute.ts`) hanya me-re-export dari sini agar pemakai lama tidak putus.
//
// - Bawaan menolak SEMUA permintaan dengan 401 di onRequest (sebelum validasi & sebelum DB disentuh):
//   login tidak dikonfigurasi = gagal tertutup.
// - Implementasi dari sesi login OTP: `buatAutentikasiPembeli` di `masuk/autentikasi.ts` (T-016).
// - `akunId` TIDAK PERNAH dibaca dari query/body/header buatan klien.
// - Penolakan eksplisit (`{ tolak }`) → 403 dengan kode jelas: CSRF gagal pada mutasi, akun DIBEKUKAN,
//   akun DIHAPUS. Belum masuk / sesi tidak berlaku → 401.
import type { FastifyReply, FastifyRequest } from "fastify";

/** Alasan sesi yang sah tetap ditolak (→ 403). */
export type PenolakanSesi = "CSRF" | "AKUN_DIBEKUKAN" | "AKUN_DIHAPUS";

/**
 * Hasil autentikasi: akun sesi, penolakan eksplisit, atau null (belum masuk → 401).
 * Fungsi lama yang hanya mengembalikan `{ akunId } | null` tetap kompatibel.
 */
export type HasilAutentikasiPembeli =
  | { readonly akunId: string }
  // C16-01: penolakan AKUN_DIBEKUKAN membawa akunId sesi agar rute baca (saldo, status tagihan) yang memilih
  // `bekuBolehBaca` tetap bisa melayani GET; semua rute lain tetap menolak 403.
  | { readonly tolak: PenolakanSesi; readonly akunId?: string }
  | null;

export type AutentikasiPembeli = (req: FastifyRequest) => Promise<HasilAutentikasiPembeli>;

/** Bawaan bila login pembeli (T-016) tidak dikonfigurasi: tidak ada sesi → selalu 401. */
export const tolakSemuaSampaiT016: AutentikasiPembeli = () => Promise.resolve(null);

declare module "fastify" {
  interface FastifyRequest {
    /** `hanyaBaca` = akun DIBEKUKAN yang lolos lewat `bekuBolehBaca` (C16-01): rute tidak menawarkan bayar. */
    akunSesi?: { akunId: string; hanyaBaca?: boolean };
  }
}

const POLA_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Isi respons 403 per alasan. Kode stabil; dipakai juga oleh web untuk memilih pesan. */
export const GALAT_TOLAK_SESI = {
  CSRF: {
    kode: "CSRF_TIDAK_VALID",
    pesan: "Permintaan ditolak. Muat ulang halaman lalu coba lagi.",
  },
  AKUN_DIBEKUKAN: {
    kode: "AKUN_DIBEKUKAN",
    pesan: "Akunmu sedang dibekukan. Hubungi admin NEKAT untuk bantuan.",
  },
  AKUN_DIHAPUS: {
    kode: "AKUN_DIHAPUS",
    pesan: "Akun ini sudah dihapus dan tidak bisa dipakai lagi.",
  },
} as const satisfies Record<PenolakanSesi, { kode: string; pesan: string }>;

const GALAT_AKSES_DITOLAK = { kode: "AKSES_DITOLAK", pesan: "Akses ditolak." } as const;

export const GALAT_BELUM_MASUK = {
  kode: "BELUM_MASUK",
  pesan: "Silakan masuk dulu untuk melihat tagihan.",
} as const;

/**
 * Buat hook onRequest. Sesi dengan akunId rusak diperlakukan sebagai tidak masuk (401), bukan 500.
 * `galat` = isi respons 401 (pesan per fitur; bawaan pesan tagihan untuk kompatibilitas T-021/T-029).
 */
export interface OpsiHookAutentikasi {
  /**
   * C16-01 (DIPUTUSKAN 2026-12-24 sementara): akun DIBEKUKAN boleh GET/HEAD (baca saldo & status tagihan).
   * Mutasi tetap 403 AKUN_DIBEKUKAN. Akun DIHAPUS & CSRF tidak terpengaruh.
   */
  readonly bekuBolehBaca?: boolean;
  /**
   * T-075a (H-B03): mutasi tertentu yang tetap boleh untuk akun DIBEKUKAN (keluar lingkaran = hak penarikan
   * persetujuan, UU PDP). CSRF tetap diperiksa lebih dulu oleh autentikasi; akun DIHAPUS tidak terpengaruh.
   */
  readonly bekuBolehMutasi?: (req: FastifyRequest) => boolean;
}

export function hookAutentikasi(
  autentikasi: AutentikasiPembeli,
  galat: { readonly kode: string; readonly pesan: string } = GALAT_BELUM_MASUK,
  opsi: OpsiHookAutentikasi = {},
) {
  return async (req: FastifyRequest, reply: FastifyReply): Promise<void> => {
    let sesi = await autentikasi(req);
    let hanyaBaca = false;
    const baca = req.method === "GET" || req.method === "HEAD";
    if (
      sesi !== null &&
      "tolak" in sesi &&
      sesi.tolak === "AKUN_DIBEKUKAN" &&
      typeof sesi.akunId === "string" &&
      (baca ? opsi.bekuBolehBaca === true : opsi.bekuBolehMutasi?.(req) === true)
    ) {
      sesi = { akunId: sesi.akunId };
      hanyaBaca = true;
    }
    // T-016c: penolakan eksplisit (CSRF / akun dibekukan / dihapus) → 403, bukan 401.
    if (sesi !== null && "tolak" in sesi) {
      // Alasan tak dikenal (mis. implementasi lain) tetap ditolak: gagal tertutup.
      const isi = GALAT_TOLAK_SESI[sesi.tolak] as
        (typeof GALAT_TOLAK_SESI)[PenolakanSesi] | undefined;
      await reply
        .code(403)
        .header("cache-control", "no-store")
        .send(isi ?? GALAT_AKSES_DITOLAK);
      return;
    }
    const akunId = typeof sesi?.akunId === "string" ? sesi.akunId.toLowerCase() : undefined;
    if (akunId === undefined || !POLA_UUID.test(akunId)) {
      await reply.code(401).header("cache-control", "no-store").send(galat);
      return;
    }
    req.akunSesi = hanyaBaca ? { akunId, hanyaBaca: true } : { akunId };
  };
}
