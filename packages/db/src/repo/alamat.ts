// Repositori alamat pembeli (T-052a): daftar, tambah, hapus (soft delete `dihapus_pada`) untuk akun sesi.
//
// - Semua operasi selalu dibatasi `akun_id` sesi (anti-IDOR): alamat akun lain = tidak ada.
// - Zona ditentukan PEMANGGIL dari koordinat + config/lokasi.json (M7; koordinat zona tidak ada di DB);
//   repo hanya memetakan `kode_konfig` zona AKTIF → id. Zona tidak dikenal / nonaktif → ditolak.
// - Batas jumlah alamat aktif per akun dicek di bawah kunci advisory transaksi per akun, sehingga dua
//   permintaan bersamaan tidak bisa melewati batas.
// - Kolom [PII] (teks alamat, patokan, catatan, koordinat) hanya dikembalikan ke pemiliknya; koordinat
//   TIDAK pernah dikembalikan (cukup `adaTitik`).
import { STATUS_GRUP_AKHIR } from "@nekat/domain";
import { and, asc, eq, isNull, notInArray, sql } from "drizzle-orm";
import type { Db } from "../koneksi.js";
import { alamat, grup, pesertaGrup, STATUS_PESERTA_NONAKTIF, zona } from "../skema/index.js";

export interface AlamatPembeli {
  readonly id: string;
  readonly label: string | null;
  readonly alamatTeks: string;
  readonly patokan: string | null;
  readonly catatanKurir: string | null;
  /** null = di luar zona / zona tidak aktif lagi (tidak bisa dipakai untuk antar rumah). */
  readonly zonaKode: string | null;
  /** Koordinat rumah sudah dipin (wajib untuk ongkir antar rumah). */
  readonly adaTitik: boolean;
  readonly dibuatPada: Date;
}

export interface DataAlamatBaru {
  readonly label: string | null;
  readonly alamatTeks: string;
  readonly patokan: string | null;
  readonly catatanKurir: string | null;
  readonly lat: number;
  readonly lng: number;
  /** kode_konfig zona hasil penentuan zona dari koordinat (oleh pemanggil). */
  readonly zonaKode: string;
}

export type HasilTambahAlamat =
  | { readonly jenis: "OK"; readonly alamat: AlamatPembeli }
  | { readonly jenis: "ZONA_TIDAK_AKTIF" }
  | { readonly jenis: "PENUH" };

export type HasilHapusAlamat = "DIHAPUS" | "TIDAK_ADA" | "DIPAKAI";

export interface RepoAlamat {
  /** Alamat aktif milik akun (urut dibuat). */
  daftar(akunId: string): Promise<AlamatPembeli[]>;
  tambah(akunId: string, data: DataAlamatBaru, maksPerAkun: number): Promise<HasilTambahAlamat>;
  /**
   * DIHAPUS; TIDAK_ADA = tidak ada / bukan milik akun / sudah dihapus (tidak dibedakan); DIPAKAI = masih
   * menjadi tujuan peserta aktif di grup yang tagihannya belum terbit (alamat belum disalin ke snapshot).
   */
  hapus(akunId: string, alamatId: string): Promise<HasilHapusAlamat>;
}

const kolom = {
  id: alamat.id,
  label: alamat.label,
  alamatTeks: alamat.alamatTeks,
  patokan: alamat.patokan,
  catatanKurir: alamat.catatanKurir,
  zonaKode: zona.kodeKonfig,
  zonaAktif: zona.aktif,
  lat: alamat.lat,
  lng: alamat.lng,
  dibuatPada: alamat.dibuatPada,
};

interface Baris {
  id: string;
  label: string | null;
  alamatTeks: string | null;
  patokan: string | null;
  catatanKurir: string | null;
  zonaKode: string | null;
  zonaAktif: boolean | null;
  lat: string | null;
  lng: string | null;
  dibuatPada: Date;
}

const keAlamat = (b: Baris): AlamatPembeli => ({
  id: b.id,
  label: b.label,
  alamatTeks: b.alamatTeks ?? "",
  patokan: b.patokan,
  catatanKurir: b.catatanKurir,
  zonaKode: b.zonaAktif === true ? b.zonaKode : null,
  adaTitik: b.lat !== null && b.lng !== null,
  dibuatPada: b.dibuatPada,
});

export function buatRepoAlamat(db: Db): RepoAlamat {
  return {
    async daftar(akunId) {
      const baris = await db
        .select(kolom)
        .from(alamat)
        .leftJoin(zona, eq(zona.id, alamat.zonaId))
        .where(and(eq(alamat.akunId, akunId), isNull(alamat.dihapusPada)))
        .orderBy(asc(alamat.dibuatPada), asc(alamat.id));
      return baris.map(keAlamat);
    },

    tambah(akunId, d, maksPerAkun) {
      return db.transaction(async (tx): Promise<HasilTambahAlamat> => {
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtextextended(${"alamat:" + akunId}, 0))`,
        );
        const [z] = await tx
          .select({ id: zona.id })
          .from(zona)
          .where(and(eq(zona.kodeKonfig, d.zonaKode), eq(zona.aktif, true)));
        if (!z) return { jenis: "ZONA_TIDAK_AKTIF" };
        const [hitung] = await tx
          .select({ n: sql<number>`count(*)::int` })
          .from(alamat)
          .where(and(eq(alamat.akunId, akunId), isNull(alamat.dihapusPada)));
        if ((hitung?.n ?? 0) >= maksPerAkun) return { jenis: "PENUH" };
        const [baru] = await tx
          .insert(alamat)
          .values({
            akunId,
            zonaId: z.id,
            label: d.label,
            alamatTeks: d.alamatTeks,
            patokan: d.patokan,
            catatanKurir: d.catatanKurir,
            lat: d.lat.toFixed(6),
            lng: d.lng.toFixed(6),
          })
          .returning({
            id: alamat.id,
            label: alamat.label,
            alamatTeks: alamat.alamatTeks,
            patokan: alamat.patokan,
            catatanKurir: alamat.catatanKurir,
            lat: alamat.lat,
            lng: alamat.lng,
            dibuatPada: alamat.dibuatPada,
          });
        if (!baru) throw new Error("insert alamat tanpa hasil");
        return {
          jenis: "OK",
          alamat: keAlamat({ ...baru, zonaKode: d.zonaKode, zonaAktif: true }),
        };
      });
    },

    // Urutan kunci: transaksi ini HANYA mengunci baris `alamat` (FOR UPDATE); peserta/grup dibaca tanpa
    // kunci. Transaksi grup (buat/gabung/ubah tujuan) membaca alamat FOR SHARE di dalam kuncinya sendiri
    // (`selesaikanTujuan`), jadi keduanya berurutan tanpa siklus: hapus menunggu tujuan grup COMMIT lalu
    // melihat peserta yang baru (READ COMMITTED, pernyataan baru), atau tujuan grup menunggu hapus COMMIT
    // lalu FOR SHARE mengevaluasi ulang `dihapus_pada IS NULL` → TUJUAN_TIDAK_VALID.
    hapus(akunId, alamatId) {
      return db.transaction(async (tx): Promise<HasilHapusAlamat> => {
        const [a] = await tx
          .select({ id: alamat.id })
          .from(alamat)
          .where(
            and(eq(alamat.id, alamatId), eq(alamat.akunId, akunId), isNull(alamat.dihapusPada)),
          )
          .for("update");
        if (!a) return "TIDAK_ADA";
        // Checkout grup membaca alamat hidup (ongkir, snapshot saat terbit). Setelah tagihan terbit alamat
        // sudah disalin (F-25), jadi boleh dihapus; grup akhir (batal/gagal/selesai) juga tidak memakainya.
        const [dipakai] = await tx
          .select({ id: pesertaGrup.id })
          .from(pesertaGrup)
          .innerJoin(grup, eq(grup.id, pesertaGrup.grupId))
          .where(
            and(
              eq(pesertaGrup.alamatId, alamatId),
              notInArray(pesertaGrup.status, [...STATUS_PESERTA_NONAKTIF]),
              isNull(grup.tagihanDiterbitkanPada),
              notInArray(grup.status, [...STATUS_GRUP_AKHIR]),
            ),
          )
          .limit(1);
        if (dipakai) return "DIPAKAI";
        await tx
          .update(alamat)
          .set({ dihapusPada: sql`now()`, diubahPada: sql`now()` })
          .where(eq(alamat.id, alamatId));
        return "DIHAPUS";
      });
    },
  };
}
