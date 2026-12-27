// Klien & fungsi murni panel COD (T-034). Server menegakkan semua aturan (izin, TOTP sekali pakai, versi,
// alasan, batas isian); fungsi di sini hanya format & pengurai isian form.
import { minta, qs, type TindakanUangGrup } from "./api";

export const KATEGORI_COD_WEB = [
  "LAYAK",
  "BERJALAN",
  "DIBLOKIR",
  "DICABUT_MANUAL",
  "BELUM_LAYAK",
] as const;
export type KategoriCodWeb = (typeof KATEGORI_COD_WEB)[number];

export const LABEL_KATEGORI_COD: Record<KategoriCodWeb, string> = {
  LAYAK: "Layak COD",
  BERJALAN: "Sedang dihitung",
  // T-072 K-53.
  DIBLOKIR: "Diblokir COD",
  DICABUT_MANUAL: "Dicabut manual",
  BELUM_LAYAK: "Belum layak",
};

export const LABEL_LOG_COD: Record<string, string> = {
  EVALUASI_MINGGUAN: "Evaluasi mingguan",
  CABUT_MANUAL: "Cabut manual",
  BLOKIR: "Blokir COD",
  BUKA_BLOKIR: "Blokir COD dilepas",
};

export interface BarisCodWeb {
  akunId: string;
  hpSamar: string | null;
  statusAkun: string;
  kategori: KategoriCodWeb;
  aktif: boolean;
  mingguLolosBerturut: number;
  dicabutManualPada: string | null;
  /** K-53 (T-072). */
  blokirCod: boolean;
  versi: string;
  diubahPada: string | null;
}

export interface LogCodWeb {
  id: number;
  jenis: string;
  aktifSebelum: boolean;
  aktifSesudah: boolean;
  mingguSebelum: number;
  mingguSesudah: number;
  mingguMulai: string | null;
  adminNama: string | null;
  alasan: string | null;
  dibuatPada: string;
}

export interface DetailCodWeb extends BarisCodWeb {
  alasanCabut: string | null;
  dicabutOlehNama: string | null;
  blokirDiubahPada: string | null;
  blokirOlehNama: string | null;
  alasanBlokir: string | null;
  log: LogCodWeb[];
}

export interface NilaiKpiCodWeb {
  minPesananSelesai: number;
  minSuksesBp: number;
  maksPenolakan: number;
  maksBatalSetelahKirim: number;
}

export interface AmbangCodWeb extends NilaiKpiCodWeb {
  id: string;
  sumber: "ADMIN" | "BAWAAN_KEPUTUSAN";
  berlakuMulai: string;
  dibuatOlehNama: string | null;
  alasan: string | null;
}

export const apiCod = {
  daftar: (f: { kategori?: string; halaman: number }) =>
    minta<{ total: number; akun: BarisCodWeb[]; bolehCariHp: boolean }>("GET", `/cod${qs(f)}`),
  /** Cari HP persis lewat body (bukan URL, CWE-598); butuh izin pii.lihat. */
  cari: (hp: string, halaman: number) =>
    minta<{ total: number; akun: BarisCodWeb[]; bolehCariHp: boolean }>("POST", "/cod/cari", {
      hp,
      halaman,
    }),
  detail: (akunId: string) =>
    minta<{ akun: DetailCodWeb; bolehCabut: boolean; bolehBlokir: boolean }>(
      "GET",
      `/cod/akun/${akunId}`,
    ),
  /** K-53 (T-072): tandai / lepas "blokir COD" (alasan + kode authenticator baru). */
  blokir: (akunId: string, d: TindakanUangGrup & { blokir: boolean }) =>
    minta<{ aktif: boolean; mingguLolosBerturut: number; blokirCod: boolean; versi: string }>(
      "POST",
      `/cod/akun/${akunId}/blokir`,
      d,
    ),
  cabut: (akunId: string, d: TindakanUangGrup) =>
    minta<{ aktif: boolean; mingguLolosBerturut: number; versi: string }>(
      "POST",
      `/cod/akun/${akunId}/cabut`,
      d,
    ),
  ambang: () =>
    minta<{
      berlaku: AmbangCodWeb | null;
      riwayat: AmbangCodWeb[];
      batasRp: number | null;
      usulan: NilaiKpiCodWeb;
      bolehUbah: boolean;
    }>("GET", "/cod/ambang"),
  simpanAmbang: (
    d: NilaiKpiCodWeb & { versiSebelumId: string | null; alasan: string; kodeTotp: string },
  ) => minta<AmbangCodWeb>("POST", "/cod/ambang", d),
};

/** Basis poin → "95%" / "95,5%" / "95,55%" (tanpa float). */
export function persenTampil(bp: number): string {
  if (!Number.isSafeInteger(bp) || bp < 0) return "—";
  const bulat = Math.trunc(bp / 100);
  const sisa = bp % 100;
  if (sisa === 0) return `${String(bulat)}%`;
  const pecahan = String(sisa).padStart(2, "0").replace(/0$/, "");
  return `${String(bulat)},${pecahan}%`;
}

/** Isian persen "95", "95,5", "95.25" → basis poin; selain itu (termasuk > 100) → null. */
export function bpDariIsian(teks: string): number | null {
  const m = /^(\d{1,3})(?:[.,](\d{1,2}))?$/.exec(teks.trim());
  if (!m) return null;
  const bp = Number(m[1]) * 100 + Number((m[2] ?? "0").padEnd(2, "0"));
  return bp <= 10_000 ? bp : null;
}

/** Isian hitungan bilangan bulat 0..1000; selain itu null. */
export function hitunganDariIsian(teks: string): number | null {
  const t = teks.trim();
  if (!/^\d{1,4}$/.test(t)) return null;
  const n = Number(t);
  return n <= 1_000 ? n : null;
}
