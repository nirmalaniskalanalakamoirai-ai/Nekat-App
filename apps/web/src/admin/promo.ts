// Logika form "Diskon & Gratis Ongkir" (T-032). Isian KOSONG = null (belum diisi), BUKAN 0: panel tidak
// pernah mengisi angka bawaan. Server memvalidasi ulang (domain + DB).
import { bacaAngkaAtauKosong, type HasilIsian } from "./ongkir";

/**
 * Persen dengan koma/titik desimal maks. 2 angka ("12", "12,5", "12.25") → basis poin (1250).
 * "" → null. Lebih dari 2 desimal, ≤ 0, atau ≥ 100 ditolak (diskon < 100 %, CHECK DB).
 */
export function persenKeBp(teks: string): HasilIsian {
  const t = teks.trim();
  if (t === "") return { ok: true, nilai: null };
  const m = /^(\d{1,2})(?:[.,](\d{1,2}))?$/.exec(t);
  if (!m)
    return { ok: false, pesan: "Isi persen 0,01–99,99 (maks. 2 angka desimal), atau kosongkan." };
  const bp = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
  if (bp < 1 || bp > 9_999) return { ok: false, pesan: "Persen harus 0,01–99,99." };
  return { ok: true, nilai: bp };
}

/**
 * Batas bawah margin promo β (K-16) dalam persen → basis poin. BOLEH 0 (= cukup ≥ modal). "" → null
 * (belum diatur). Maks. 2 desimal; batas atas teknis 10.000 % (server memvalidasi ulang).
 */
export function persenKeBpBatas(teks: string): HasilIsian {
  const t = teks.trim();
  if (t === "") return { ok: true, nilai: null };
  const m = /^(\d{1,5})(?:[.,](\d{1,2}))?$/.exec(t);
  if (!m) return { ok: false, pesan: "Isi persen (maks. 2 angka desimal), atau kosongkan." };
  const bp = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
  if (bp > 1_000_000) return { ok: false, pesan: "Persen terlalu besar." };
  return { ok: true, nilai: bp };
}

/** Basis poin → teks persen Indonesia ("12,5"). */
export function bpKeTeks(bp: number | null): string {
  if (bp === null) return "";
  const bulat = Math.trunc(bp / 100);
  const sisa = bp % 100;
  return sisa === 0
    ? String(bulat)
    : `${String(bulat)},${String(sisa).padStart(2, "0").replace(/0$/, "")}`;
}

/** `datetime-local` (dianggap WIB, UTC+7 tanpa DST) → ISO dengan offset; "" → null. */
export function wibKeIso(nilai: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(nilai)) return null;
  return `${nilai}:00+07:00`;
}

/** ISO → nilai `datetime-local` dalam WIB. */
export function isoKeWib(iso: string): string {
  const d = new Date(new Date(iso).getTime() + 7 * 3_600_000);
  return d.toISOString().slice(0, 16);
}

/** Daftar uuid dipisah koma/baris → array unik (validasi format di server). */
export function bacaDaftarId(teks: string): string[] {
  return [
    ...new Set(
      teks
        .split(/[\s,]+/)
        .map((x) => x.trim().toLowerCase())
        .filter((x) => x !== ""),
    ),
  ];
}

/** Angka rupiah/jumlah ≥ 1 atau kosong. */
export const bacaPositifAtauKosong = (teks: string, maks: number): HasilIsian =>
  bacaAngkaAtauKosong(teks, maks, 1);

export const LABEL_CAKUPAN: Record<string, string> = {
  SEMUA: "Semua barang",
  PRODUK: "Produk tertentu",
  KATEGORI: "Kategori tertentu",
  LEVEL: "Level member tertentu",
  ZONA: "Zona tertentu",
};

export const LABEL_LEVEL_MEMBER: Record<string, string> = {
  SATUAN: "Perorangan",
  MITRA_GROSIR: "Mitra Grosir",
  FRANCHISE: "Franchise",
};

export const LABEL_STATUS_DAMPAK: Record<string, string> = {
  AMAN: "Aman",
  DIBATASI: "Dipotong pagar modal",
  TERBLOKIR: "Tidak dapat diskon (sudah di batas)",
};
