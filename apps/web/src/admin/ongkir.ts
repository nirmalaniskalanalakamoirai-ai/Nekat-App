// Logika form armada & tarif ongkir (T-031). Isian KOSONG = null (belum diatur), BUKAN 0:
// panel tidak pernah mengisi angka bawaan. Server tetap memvalidasi ulang (integer ≥ 0, batas teknis).

export type HasilIsian = { ok: true; nilai: number | null } | { ok: false; pesan: string };

/** Teks isian → bilangan bulat ≥ `min` (bawaan 0); "" → null. Titik/spasi ribuan diterima. */
export function bacaAngkaAtauKosong(teks: string, maks: number, min = 0): HasilIsian {
  const bersih = teks.trim().replace(/[.\s]/g, "");
  if (bersih === "") return { ok: true, nilai: null };
  if (!/^\d+$/.test(bersih)) {
    return { ok: false, pesan: "Isi dengan angka bulat tanpa koma, atau kosongkan." };
  }
  const n = Number(bersih);
  if (!Number.isSafeInteger(n) || n < min || n > maks) {
    return { ok: false, pesan: `Angka harus ${String(min)}–${maks.toLocaleString("id-ID")}.` };
  }
  return { ok: true, nilai: n };
}

/** Tampilan nilai tersimpan: null → "Belum diatur". */
export function tampilAngka(n: number | null, satuan: string): string {
  return n === null ? "Belum diatur" : `${n.toLocaleString("id-ID")} ${satuan}`;
}
