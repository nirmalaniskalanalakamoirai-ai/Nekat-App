// Keputusan murni layar H-08 (T-017), dipisah dari komponen agar bisa dites tanpa DOM.
import type { JenisLegal } from "@nekat/shared";

/** Teks yang SUDAH dimuat & bisa dibaca (dari `GET /api/legal/:jenis?versi=`). */
export interface TeksTampil {
  readonly jenis: JenisLegal;
  readonly versi: string;
  readonly hashIsi: string;
}

export interface DokumenDikirim {
  readonly jenis: JenisLegal;
  readonly versi: string;
  readonly hashIsi: string;
}

export type AlasanBelumSiap =
  /** Permintaan setuju sedang berjalan. */
  | "SIBUK"
  /** Teks salah satu dokumen belum termuat: belum bisa dibaca → belum boleh disetujui. */
  | "TEKS_DIMUAT"
  /** Teks gagal dimuat (jaringan / server): tidak bisa dibaca → tidak boleh disetujui. */
  | "TEKS_GAGAL"
  /** Teks yang termuat bukan versi yang diminta status (versi berganti di tengah jalan). */
  | "VERSI_BEDA"
  | "BELUM_CENTANG";

export type KesiapanSetuju =
  | { readonly siap: true; readonly dikirim: DokumenDikirim[] }
  | { readonly siap: false; readonly alasan: AlasanBelumSiap };

export const PESAN_BELUM_SIAP: Record<AlasanBelumSiap, string> = {
  SIBUK: "Sedang menyimpan…",
  TEKS_DIMUAT: "Memuat dokumen…",
  TEKS_GAGAL: "Dokumen gagal dimuat. Coba lagi sebelum menyetujui.",
  VERSI_BEDA: "Dokumen baru saja diperbarui. Muat ulang untuk versi terbaru.",
  BELUM_CENTANG: "Centang persetujuan untuk lanjut.",
};

/**
 * Tombol "Setuju & lanjut" hanya aktif bila: tidak sibuk, teks SEMUA dokumen yang diminta sudah
 * termuat dengan versi yang sama persis dengan status, dan kotak wajib dicentang. Yang dikirim =
 * versi + hash teks yang termuat (server menolak 409 bila bukan versi/hash berlaku).
 */
export function kesiapanSetuju(i: {
  readonly centang: boolean;
  readonly sibuk: boolean;
  readonly status: readonly { readonly jenis: JenisLegal; readonly versiBerlaku: string | null }[];
  readonly teks: readonly (TeksTampil | undefined)[];
  /** Ada permintaan teks yang gagal (bukan sedang dimuat). */
  readonly teksGagal?: boolean;
}): KesiapanSetuju {
  if (i.sibuk) return { siap: false, alasan: "SIBUK" };
  if (i.teksGagal) return { siap: false, alasan: "TEKS_GAGAL" };
  const dikirim: DokumenDikirim[] = [];
  let beda = false;
  for (const s of i.status) {
    if (s.versiBerlaku === null) continue;
    const t = i.teks.find((x) => x?.jenis === s.jenis);
    if (!t) return { siap: false, alasan: "TEKS_DIMUAT" };
    if (t.versi !== s.versiBerlaku) beda = true;
    dikirim.push({ jenis: s.jenis, versi: t.versi, hashIsi: t.hashIsi });
  }
  if (beda) return { siap: false, alasan: "VERSI_BEDA" };
  if (dikirim.length === 0) return { siap: false, alasan: "TEKS_DIMUAT" };
  if (!i.centang) return { siap: false, alasan: "BELUM_CENTANG" };
  return { siap: true, dikirim };
}

export type TindakanGagal = "MASUK" | "MUAT_ULANG" | "AKUN_TIDAK_AKTIF" | "JARINGAN" | "GALAT";

/** Kode 403 T-016c: akun dibekukan / dihapus (bukan masalah dokumen). */
export function akunTidakAktif(kode: string): boolean {
  return kode === "AKUN_DIBEKUKAN" || kode === "AKUN_DIHAPUS";
}

export const PESAN_AKUN_TIDAK_AKTIF =
  "Akunmu tidak bisa ikut grup saat ini, jadi persetujuan belum bisa disimpan. Hubungi CS NEKAT.";

/** Tindakan setelah POST persetujuan gagal (status HTTP 0 = jaringan). */
export function tindakanSetelahGagal(e: {
  readonly status: number;
  readonly kode: string;
}): TindakanGagal {
  if (e.status === 401) return "MASUK";
  if (akunTidakAktif(e.kode)) return "AKUN_TIDAK_AKTIF";
  if (e.status === 409 || e.kode === "VERSI_BERUBAH") return "MUAT_ULANG";
  if (e.status === 0) return "JARINGAN";
  return "GALAT";
}
