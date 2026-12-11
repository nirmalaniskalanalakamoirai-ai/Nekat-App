// Pagar promo PG-3 (engine-harga §4.1; keputusan #4, P-07, K-16, K-28) dan alokasi sisa terbesar (§3.6).
// Semua hitungan BigInt; tidak ada float, tidak ada pembulatan diam-diam.
import type { Rasional } from "../harga/tipe.js";
import { BATAS_TEKNIS_PROMO } from "./tipe.js";

const BP = 10_000n;
const MAKS_AMAN = BigInt(Number.MAX_SAFE_INTEGER);

export interface NilaiBarisPagar {
  /** Harga dibayar per satuan jual (D, termasuk PPN). */
  readonly hargaRp: number;
  readonly qty: number;
  /** Modal per satuan jual (Mi). */
  readonly modalRp: number;
  readonly phi: Rasional;
}

const bulatPositif = (n: unknown): n is number =>
  typeof n === "number" && Number.isSafeInteger(n) && n > 0;

/** true bila β konfigurasi terpakai (integer aman 0..batas teknis). */
export function batasBawahValid(bp: number | null): bp is number {
  return (
    typeof bp === "number" &&
    Number.isSafeInteger(bp) &&
    bp >= 0 &&
    bp <= BATAS_TEKNIS_PROMO.batasBawahBpMaks
  );
}

/** Masukan baris layak dihitung (integer aman positif, φ ≥ 1). */
export function barisPagarValid(b: NilaiBarisPagar): boolean {
  return (
    bulatPositif(b.hargaRp) &&
    bulatPositif(b.qty) &&
    bulatPositif(b.modalRp) &&
    bulatPositif(b.phi.pembilang) &&
    bulatPositif(b.phi.penyebut) &&
    b.phi.pembilang >= b.phi.penyebut &&
    BigInt(b.hargaRp) * BigInt(b.qty) <= MAKS_AMAN
  );
}

/**
 * Nilai bersih terkecil yang boleh dibayar untuk baris (TERMASUK PPN), memenuhi PG-3:
 * `nilai × φ_penyebut × 10000 ≥ M × q × φ_pembilang × (10000 + β)`  (K-16: dari modal; K-28: tanpa PPN).
 * Hasil dibulatkan KE ATAS sehingga pagar tidak pernah terlewati.
 */
export function lantaiPagarPromo(b: NilaiBarisPagar, batasBawahBp: number): bigint {
  const kanan =
    BigInt(b.modalRp) * BigInt(b.qty) * BigInt(b.phi.pembilang) * (BP + BigInt(batasBawahBp));
  const f = BigInt(b.phi.penyebut) * BP;
  return (kanan + f - 1n) / f;
}

/**
 * Pengurangan total terbesar (potongan + subsidi ongkir) untuk baris yang masih lolos PG-3.
 * 0 bila baris sudah di bawah batas sebelum promo, atau masukan tidak valid (gagal tertutup).
 */
export function pengurangMaksPagar(b: NilaiBarisPagar, batasBawahBp: number | null): bigint {
  if (!batasBawahValid(batasBawahBp) || !barisPagarValid(b)) return 0n;
  const maks = BigInt(b.hargaRp) * BigInt(b.qty) - lantaiPagarPromo(b, batasBawahBp);
  return maks > 0n ? maks : 0n;
}

/**
 * true bila nilai bersih `D × q − pengurang` lolos PG-3. Dipakai tes properti & pertahanan berlapis.
 */
export function lolosPagarPromo(
  b: NilaiBarisPagar,
  pengurangRp: bigint,
  batasBawahBp: number,
): boolean {
  const bersih = BigInt(b.hargaRp) * BigInt(b.qty) - pengurangRp;
  return (
    bersih * BigInt(b.phi.penyebut) * BP >=
    BigInt(b.modalRp) * BigInt(b.qty) * BigInt(b.phi.pembilang) * (BP + BigInt(batasBawahBp))
  );
}

/**
 * Bagi `total` ke bobot secara proporsional, metode SISA TERBESAR (§3.6): Σ bagian = total persis,
 * bagian = ⌊total × w / W⌋ + (0 | 1). Seri sisa → id terkecil (deterministik). Σw = 0 → semua 0.
 */
export function alokasiSisaTerbesar(
  total: bigint,
  bobot: readonly { readonly id: string; readonly w: bigint }[],
): Map<string, bigint> {
  const hasil = new Map<string, bigint>();
  const W = bobot.reduce((s, x) => s + x.w, 0n);
  if (W <= 0n || total <= 0n) {
    for (const x of bobot) hasil.set(x.id, 0n);
    return hasil;
  }
  let terbagi = 0n;
  const sisa: { id: string; s: bigint }[] = [];
  for (const x of bobot) {
    const kali = total * x.w;
    const bagian = kali / W;
    hasil.set(x.id, bagian);
    terbagi += bagian;
    sisa.push({ id: x.id, s: kali % W });
  }
  sisa.sort((a, b) =>
    a.s === b.s ? (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : a.s > b.s ? -1 : 1,
  );
  let kurang = total - terbagi;
  for (const x of sisa) {
    if (kurang <= 0n) break;
    hasil.set(x.id, (hasil.get(x.id) ?? 0n) + 1n);
    kurang -= 1n;
  }
  return hasil;
}
