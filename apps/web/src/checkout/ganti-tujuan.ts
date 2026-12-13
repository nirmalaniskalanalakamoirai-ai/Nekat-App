// Ganti tempat ambil di checkout (T-033c putaran 2, WCAG 3.2.2). Murni / tanpa React agar bisa dites.
// Memilih radio TIDAK langsung menyimpan: pilihan disimpan lokal sebagai draf, lalu dikirim lewat tombol
// "Simpan tempat ambil". Server mencabut Siap SEMUA anggota saat tujuan diganti (T-033b §3a), jadi bila ada
// yang sudah Siap (termasuk diri sendiri) pengguna diminta konfirmasi dulu.
import type { Pratinjau } from "./api";
import { T } from "./teks";

// ---- Draf pilihan ----

export interface DrafTujuan {
  /** Kode drop point yang dipilih tetapi belum disimpan; null = ikuti server. */
  readonly kode: string | null;
  /** Konfirmasi "membatalkan tanda Siap" sedang tampil. */
  readonly konfirmasi: boolean;
}

export const DRAF_TUJUAN_AWAL: DrafTujuan = { kode: null, konfirmasi: false };

export type AksiDrafTujuan =
  | { readonly jenis: "PILIH"; readonly kode: string }
  | { readonly jenis: "MINTA_KONFIRMASI" }
  | { readonly jenis: "TUTUP_KONFIRMASI" }
  /** Batalkan perubahan / tersimpan / server sudah sama dengan draf → kembali mengikuti server. */
  | { readonly jenis: "SELESAI" };

export function reduksiDrafTujuan(s: DrafTujuan, a: AksiDrafTujuan): DrafTujuan {
  switch (a.jenis) {
    case "PILIH":
      // Memilih opsi lain selalu menutup konfirmasi (konfirmasi terikat pada pilihan tertentu).
      return s.kode === a.kode ? s : { kode: a.kode, konfirmasi: false };
    case "MINTA_KONFIRMASI":
      return s.kode === null ? s : { ...s, konfirmasi: true };
    case "TUTUP_KONFIRMASI":
      return s.konfirmasi ? { ...s, konfirmasi: false } : s;
    case "SELESAI":
      return DRAF_TUJUAN_AWAL;
  }
}

/** Draf berbeda dari tujuan tersimpan di server = ada perubahan yang belum disimpan. */
export function tujuanBelumDisimpan(d: DrafTujuan, kodeServer: string | null): boolean {
  return d.kode !== null && d.kode !== kodeServer;
}

// ---- Siapa yang Siap-nya akan dicabut ----

export interface RisikoGantiTujuan {
  /** Akun sesi sendiri sudah Siap. */
  readonly saya: boolean;
  /** Jumlah anggota LAIN yang sudah Siap; null = mungkin ada, jumlah pastinya tidak diketahui klien. */
  readonly lain: number | null;
}

/**
 * Perkiraan Siap yang dicabut bila tujuan diganti; null = tidak ada yang Siap (simpan tanpa konfirmasi).
 * Pratinjau hanya memuat `akunBerbarang` (A, termasuk host bila berbarang) dan `belumSiap` (B = anggota
 * non-host berbarang yang belum Siap). Host tahu dirinya berbarang (`tagihanSaya`), jadi jumlah anggota
 * lain yang Siap = A − hostBerbarang − B (pasti). Anggota tidak tahu apakah host berbarang, jadi jumlahnya
 * hanya pasti bila hasilnya 0; selebihnya "mungkin ada" (teks tanpa angka). Tanpa `syarat` (pratinjau
 * bermasalah) → anggap mungkin ada.
 */
export function risikoGantiTujuan(p: Pratinjau): RisikoGantiTujuan | null {
  const saya = p.siap.saya;
  const s = p.syarat;
  let lain: number | null;
  if (!s) {
    lain = null;
  } else if (p.grup.peranSaya === "HOST") {
    lain = Math.max(0, s.akunBerbarang - (p.tagihanSaya ? 1 : 0) - p.siap.belumSiap);
  } else {
    // Batas atas: host dianggap tidak berbarang.
    const palingBanyak = s.akunBerbarang - p.siap.belumSiap - (saya ? 1 : 0);
    lain = palingBanyak <= 0 ? 0 : null;
  }
  if (!saya && lain === 0) return null;
  return { saya, lain };
}

export function teksKonfirmasiTujuan(r: RisikoGantiTujuan): string {
  if (r.lain === null) return T.konfirmasiTujuanTanpaAngka(r.saya);
  if (r.saya && r.lain === 0) return T.konfirmasiTujuanSaya;
  return T.konfirmasiTujuan(r.lain, r.saya);
}

/** Akibat tombol "Simpan tempat ambil". */
export type HasilSimpanTujuan = "KIRIM" | "KONFIRMASI" | "ABAIKAN";

export function tekanSimpanTujuan(
  d: DrafTujuan,
  kodeServer: string | null,
  risiko: RisikoGantiTujuan | null,
): HasilSimpanTujuan {
  if (!tujuanBelumDisimpan(d, kodeServer)) return "ABAIKAN";
  // Server mencabut Siap semua setiap nilai tujuan berubah (termasuk pilihan pertama dari kosong).
  return risiko ? "KONFIRMASI" : "KIRIM";
}

// ---- Model tampilan ----

export interface ModelTujuan {
  /** Radio yang tercentang: kode yang sedang dikirim, draf, lalu server. */
  readonly terpilih: string | null;
  readonly belumDisimpan: boolean;
  /** Tombol simpan (null = tidak ada perubahan). */
  readonly simpan: null | { readonly aktif: boolean; readonly alasan: string | null };
  /** Teks konfirmasi (null = tidak tampil). */
  readonly konfirmasi: string | null;
}

export function modelTujuan(m: {
  readonly draf: DrafTujuan;
  readonly kodeServer: string | null;
  /** Kode yang sedang dikirim (`PUT tujuan` berjalan) atau null. */
  readonly kodeDikirim: string | null;
  readonly sibuk: boolean;
  readonly online: boolean;
  readonly risiko: RisikoGantiTujuan | null;
}): ModelTujuan {
  const belum = tujuanBelumDisimpan(m.draf, m.kodeServer);
  const terpilih = m.kodeDikirim ?? (belum ? m.draf.kode : m.kodeServer);
  if (!belum && m.kodeDikirim === null) {
    return { terpilih, belumDisimpan: false, simpan: null, konfirmasi: null };
  }
  return {
    terpilih,
    belumDisimpan: belum,
    simpan: {
      aktif: m.online && !m.sibuk,
      alasan: m.online ? null : T.offlineAksi,
    },
    konfirmasi:
      m.draf.konfirmasi && belum
        ? teksKonfirmasiTujuan(m.risiko ?? { saya: false, lain: null })
        : null,
  };
}
