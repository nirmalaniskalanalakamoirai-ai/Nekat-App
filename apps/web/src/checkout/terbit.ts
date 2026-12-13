// Alur penerbitan & persetujuan ulang di checkout (T-033c putaran 1). Murni / tanpa React agar bisa dites:
// - `NiatTerbit`: SATU kunci idempotensi per niat terbit; dipakai ulang setelah galat (jaringan, 409, 503)
//   agar percobaan ulang tidak pernah menerbitkan dua kali, dan dibuang setelah sukses.
// - `reduksiPilihanHost`: cara bayar / saldo / konfirmasi; setiap pilihan berubah → konfirmasi dibatalkan.
//   Konfirmasi terikat pada total saat "Terbitkan" ditekan (`konfirmasiBerlaku`, putaran 2).
// - `keadaanKartuBerubah`: total yang dipakai kartu "Total berubah" setelah 409.
// - `modelCta`: isi bilah CTA lengket (termasuk konfirmasi terbit di dalam bilah).
import type { GalatRingkas } from "../grup/tampilan";
import type { BodyTerbit, CaraBayar } from "./api";
import {
  bodyTerbit,
  kunciIdempotensiBaru,
  pesanGalatCheckout,
  totalBerubahDari,
  type AksiAnggota,
  type PesanGalatCheckout,
  type StatusTerbit,
  type TotalBerubah,
} from "./logika";
import { T } from "./teks";

// ---- Kunci idempotensi ----

export class NiatTerbit {
  #kunci: string | null = null;
  readonly #acak: (n: number) => Uint8Array;

  constructor(acak: (n: number) => Uint8Array) {
    this.#acak = acak;
  }

  /** Kunci niat yang sedang berjalan (dibuat sekali). */
  kunci(): string {
    this.#kunci ??= kunciIdempotensiBaru(this.#acak);
    return this.#kunci;
  }

  /** Setelah tagihan terbit (201/200 ulang): niat berikutnya memakai kunci baru. */
  selesai(): void {
    this.#kunci = null;
  }
}

export type HasilSiapkanTerbit =
  | { readonly jenis: "KIRIM"; readonly body: BodyTerbit; readonly dilihatRp: number | null }
  | { readonly jenis: "GALAT"; readonly pesan: PesanGalatCheckout };

/** Body POST tagihan memakai kunci niat (tidak berganti saat dicoba ulang). */
export function siapkanTerbit(
  niat: NiatTerbit,
  caraBayar: CaraBayar,
  pakaiSaldo: boolean,
  totalRp: number | null,
): HasilSiapkanTerbit {
  const body = bodyTerbit(caraBayar, pakaiSaldo, niat.kunci(), totalRp);
  if (!body) {
    return {
      jenis: "GALAT",
      pesan: { pesan: T.totalBelumTersedia, aksi: "MUAT_ULANG", detik: null },
    };
  }
  return { jenis: "KIRIM", body, dilihatRp: totalRp };
}

export type HasilGalatAksi =
  | { readonly jenis: "BERUBAH"; readonly berubah: TotalBerubah; readonly segarkan: true }
  | { readonly jenis: "PESAN"; readonly pesan: PesanGalatCheckout; readonly segarkan: boolean };

/**
 * Galat Siap / terbit → kartu "Total berubah" (409 CHECKOUT_BERUBAH, dengan waktu 409 `padaMs`) atau
 * pesan. Kunci niat TIDAK dibuang di sini (dipakai ulang saat dicoba lagi).
 */
export function tanganiGalatAksi(
  g: GalatRingkas & { rincian?: Readonly<Record<string, unknown>> | null },
  aksi: TotalBerubah["aksi"],
  dilihatRp: number | null,
  padaMs: number,
): HasilGalatAksi {
  const ub = dilihatRp !== null ? totalBerubahDari(g, aksi, dilihatRp, padaMs) : null;
  if (ub) return { jenis: "BERUBAH", berubah: ub, segarkan: true };
  return {
    jenis: "PESAN",
    pesan: pesanGalatCheckout(g),
    segarkan: g.kode === "TAGIHAN_SUDAH_TERBIT" || g.kode === "GRUP_TUTUP",
  };
}

// ---- Pilihan host ----

export interface PilihanHost {
  readonly caraBayar: CaraBayar;
  /** null = ikuti pilihan tersimpan di server (CK-03). */
  readonly pakaiSaldo: boolean | null;
  /** Konfirmasi terbit yang sedang tampil + total saat "Terbitkan" ditekan (null = tanpa nominal). */
  readonly konfirmasi: KonfirmasiTerbit | null;
  /** Jam HP saat cara bayar terakhir diganti: data `?mode=HOST` lebih tua dari ini = basi. */
  readonly modeDigantiPada: number;
}

export interface KonfirmasiTerbit {
  readonly totalRp: number | null;
}

export type AksiPilihanHost =
  | { readonly jenis: "CARA_BAYAR"; readonly nilai: CaraBayar; readonly padaMs: number }
  | { readonly jenis: "SALDO"; readonly nilai: boolean }
  | { readonly jenis: "MINTA_KONFIRMASI"; readonly totalRp: number | null }
  | { readonly jenis: "BATAL_KONFIRMASI" }
  /** Setelah Siap / terbit tersimpan: kembali mengikuti server. */
  | { readonly jenis: "SELESAI" };

export const PILIHAN_HOST_AWAL: PilihanHost = {
  caraBayar: "SENDIRI",
  pakaiSaldo: null,
  konfirmasi: null,
  modeDigantiPada: 0,
};

export function reduksiPilihanHost(s: PilihanHost, a: AksiPilihanHost): PilihanHost {
  switch (a.jenis) {
    case "CARA_BAYAR":
      return a.nilai === s.caraBayar
        ? s
        : { ...s, caraBayar: a.nilai, konfirmasi: null, modeDigantiPada: a.padaMs };
    case "SALDO":
      return { ...s, pakaiSaldo: a.nilai, konfirmasi: null };
    case "MINTA_KONFIRMASI":
      return { ...s, konfirmasi: { totalRp: a.totalRp } };
    case "BATAL_KONFIRMASI":
      return s.konfirmasi === null ? s : { ...s, konfirmasi: null };
    case "SELESAI":
      return { ...s, pakaiSaldo: null, konfirmasi: null };
  }
}

/**
 * Konfirmasi hanya berlaku selama status masih boleh terbit DAN total sama dengan total saat "Terbitkan"
 * ditekan. Total berubah (polling) atau status jadi tidak boleh → konfirmasi harus dibatalkan (halaman
 * mengirim BATAL_KONFIRMASI agar konfirmasi tidak hidup lagi bila total kembali ke angka semula).
 */
export function konfirmasiBerlaku(k: KonfirmasiTerbit | null, st: StatusTerbit): boolean {
  return k !== null && st.boleh && st.totalRp === k.totalRp;
}

/**
 * Data `?mode=HOST` boleh dipakai (diklik) hanya bila diterima SETELAH mode terakhir diganti; selama
 * memuat ulang setelah ganti mode → undefined (skeleton, tombol terbitkan tertahan).
 */
export function dataHostSegar<T>(
  data: T | undefined,
  dataPada: number,
  modeDigantiPada: number,
): T | undefined {
  return data !== undefined && dataPada >= modeDigantiPada ? data : undefined;
}

// ---- Kartu "Total berubah" ----

export type KeadaanKartuBerubah =
  | { readonly jenis: "MEMUAT" }
  | { readonly jenis: "SIAP"; readonly totalRp: number }
  /** Total tetap tidak tersedia setelah dimuat (mis. pratinjau ada `masalah`): kartu ditutup. */
  | { readonly jenis: "TUTUP" };

/**
 * Data pratinjau dipakai hanya bila lebih baru dari waktu 409; sebelum itu `terbaruRp` server.
 * Selama memuat ulang, tombol setuju belum tampil. TUTUP hanya bila data SETELAH 409 tetap tanpa total.
 */
export function keadaanKartuBerubah(
  b: TotalBerubah,
  m: { readonly memuat: boolean; readonly totalSekarang: number | null; readonly dataPada: number },
): KeadaanKartuBerubah {
  if (m.memuat) return { jenis: "MEMUAT" };
  const segar = m.dataPada > b.padaMs;
  const total = segar ? m.totalSekarang : b.terbaruRp;
  if (total !== null) return { jenis: "SIAP", totalRp: total };
  // Belum ada data setelah 409 (muat ulang belum mulai / gagal): tunggu; Batal selalu tersedia.
  return segar ? { jenis: "TUTUP" } : { jenis: "MEMUAT" };
}

// ---- Bilah CTA ----

export type ModelCta =
  | null
  | {
      readonly jenis: "TOMBOL";
      readonly label: string;
      readonly aktif: boolean;
      readonly alasan: string | null;
      readonly aksi: "SIAP" | "MINTA_KONFIRMASI";
      readonly totalRp: number | null;
    }
  | {
      readonly jenis: "KONFIRMASI";
      readonly judul: string;
      readonly labelYa: string;
      readonly totalRp: number | null;
    };

export function modelCta(m: {
  readonly host: boolean;
  readonly st: StatusTerbit;
  readonly aksi: AksiAnggota;
  readonly konfirmasi: KonfirmasiTerbit | null;
  readonly online: boolean;
  /** Ada pilihan tempat ambil yang belum disimpan: Siap / terbit ditahan sampai disimpan. */
  readonly tujuanBelumDisimpan?: boolean;
}): ModelCta {
  const alasanOffline = m.online ? null : T.offlineAksi;
  const alasanTujuan = m.tujuanBelumDisimpan ? T.simpanTujuanDulu : null;
  if (m.host) {
    if (konfirmasiBerlaku(m.konfirmasi, m.st) && m.st.boleh && !alasanTujuan) {
      return {
        jenis: "KONFIRMASI",
        judul: T.konfirmasiTerbitJudul,
        labelYa: m.st.totalRp !== null ? T.yaTerbitkanTotal(m.st.totalRp) : T.yaTerbitkan,
        totalRp: m.st.totalRp,
      };
    }
    return {
      jenis: "TOMBOL",
      label: m.st.boleh && m.st.totalRp !== null ? T.terbitkanTotal(m.st.totalRp) : T.terbitkan,
      aktif: m.st.boleh && m.online && !alasanTujuan,
      alasan: alasanOffline ?? alasanTujuan ?? (m.st.boleh ? null : m.st.alasan),
      aksi: "MINTA_KONFIRMASI",
      totalRp: m.st.boleh ? m.st.totalRp : null,
    };
  }
  if (m.aksi.jenis !== "BISA_SIAP") return null;
  return {
    jenis: "TOMBOL",
    label: T.tombolSiap(m.aksi.totalRp),
    aktif: m.online && !alasanTujuan,
    alasan: alasanOffline ?? alasanTujuan,
    aksi: "SIAP",
    totalRp: m.aksi.totalRp,
  };
}
