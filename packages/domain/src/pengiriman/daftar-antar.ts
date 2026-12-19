// T-040 daftar antar per slot (H13, docs/flow/ongkir-slot.md §8): usulan muatan paket → unit armada dengan
// urutan SEDERHANA (bukan rute; rute nyata ditunda, ongkir-slot §1 "Optimasi rute kurir: manual oleh admin").
//
// Muatan fisik disusun first-fit-decreasing per PAKET (ongkir-slot §4.3 "Muatan nyata di daftar antar disusun
// first-fit-decreasing"; satu paket tidak dibelah antar unit, PK-05). Unit dibuka dengan armada terbesar lalu
// diperkecil ke armada terkecil yang cukup untuk muatannya (keputusan §4 "armada terkecil yang cukup").
// Kapasitas dari tabel `armada` (panel T-031); tidak ada angka bawaan di sini.
//
// Fungsi murni, tanpa PII: masukan hanya id paket, berat, cara kirim, drop point.

export interface PaketMuatan {
  readonly paketId: string;
  /** Kode tampilan `{kode_grup}-{nomor}`; juga kunci urutan deterministik. */
  readonly kode: string;
  readonly caraKirim: "ANTAR_RUMAH" | "DROP_POINT";
  /** Drop point tujuan (paket DROP_POINT); null untuk antar rumah. */
  readonly dropPointId: string | null;
  /** Gram, integer ≥ 0. 0 bisa berarti berat satuan belum diisi (`beratTidakLengkap`). */
  readonly beratGram: number;
  readonly beratTidakLengkap: boolean;
}

export interface ArmadaMuatan {
  readonly kode: string;
  readonly kapasitasGram: number;
}

export interface StopUsulan {
  readonly paketId: string;
  /** 1-based dalam unit. */
  readonly urutan: number;
}

export interface UnitUsulan {
  /** 1-based, urutan pembukaan unit. */
  readonly unitKe: number;
  readonly armadaKode: string;
  readonly kapasitasGram: number;
  readonly muatanGram: number;
  readonly stop: readonly StopUsulan[];
}

export type AlasanTanpaArmada =
  /** Tidak ada armada aktif berkapasitas (CG-03). */
  | "ARMADA_KOSONG"
  /** Satu paket lebih berat dari armada terbesar (CG-04): admin memecah / menambah armada. */
  | "ARMADA_TIDAK_CUKUP";

export interface UsulanDaftarAntar {
  readonly unit: readonly UnitUsulan[];
  /** Paket yang tidak bisa dimuat otomatis; tetap tampil di daftar dengan urutan sendiri. */
  readonly tanpaArmada: readonly { readonly paketId: string; readonly alasan: AlasanTanpaArmada }[];
  readonly totalBeratGram: number;
  readonly jumlahStopAntar: number;
  readonly jumlahPaketDropPoint: number;
  readonly jumlahDropPoint: number;
  /** Ada paket dengan berat belum lengkap → muatan & armada usulan bisa terlalu kecil (CG-08). */
  readonly beratTidakLengkap: boolean;
}

const banding = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const aman = (n: number) => Number.isSafeInteger(n) && n >= 0;

/** Urutan sederhana dalam unit: semua serah drop point dulu (dikelompokkan per drop point), lalu antar rumah. */
function urutkanStop(p: readonly PaketMuatan[]): PaketMuatan[] {
  return [...p].sort((a, b) => {
    if (a.caraKirim !== b.caraKirim) return a.caraKirim === "DROP_POINT" ? -1 : 1;
    return banding(a.dropPointId ?? "", b.dropPointId ?? "") || banding(a.kode, b.kode);
  });
}

export function susunDaftarAntar(
  paket: readonly PaketMuatan[],
  armada: readonly ArmadaMuatan[],
): UsulanDaftarAntar {
  for (const p of paket) {
    if (!aman(p.beratGram)) throw new RangeError("berat paket harus integer aman ≥ 0");
  }
  const kandidat = armada
    .filter((a) => aman(a.kapasitasGram) && a.kapasitasGram > 0)
    .sort((a, b) => a.kapasitasGram - b.kapasitasGram || banding(a.kode, b.kode));
  const terbesar = kandidat.at(-1) ?? null;
  const ringkas = {
    totalBeratGram: paket.reduce((s, p) => s + p.beratGram, 0),
    jumlahStopAntar: paket.filter((p) => p.caraKirim === "ANTAR_RUMAH").length,
    jumlahPaketDropPoint: paket.filter((p) => p.caraKirim === "DROP_POINT").length,
    jumlahDropPoint: new Set(paket.filter((p) => p.dropPointId !== null).map((p) => p.dropPointId))
      .size,
    beratTidakLengkap: paket.some((p) => p.beratTidakLengkap),
  };
  if (terbesar === null) {
    return {
      unit: [],
      tanpaArmada: urutkanStop(paket).map((p) => ({ paketId: p.paketId, alasan: "ARMADA_KOSONG" })),
      ...ringkas,
    };
  }

  // First-fit-decreasing: berat turun, seri → kode naik (deterministik).
  const urut = [...paket].sort((a, b) => b.beratGram - a.beratGram || banding(a.kode, b.kode));
  const bak: { muatan: number; isi: PaketMuatan[] }[] = [];
  const tanpaArmada: PaketMuatan[] = [];
  for (const p of urut) {
    if (p.beratGram > terbesar.kapasitasGram) {
      tanpaArmada.push(p);
      continue;
    }
    const b = bak.find((x) => terbesar.kapasitasGram - x.muatan >= p.beratGram);
    if (b) {
      b.muatan += p.beratGram;
      b.isi.push(p);
    } else {
      bak.push({ muatan: p.beratGram, isi: [p] });
    }
  }
  const unit: UnitUsulan[] = bak.map((b, i) => {
    // Perkecil ke armada terkecil yang cukup (selalu ada: `terbesar` cukup).
    const a = kandidat.find((k) => k.kapasitasGram >= b.muatan) ?? terbesar;
    return {
      unitKe: i + 1,
      armadaKode: a.kode,
      kapasitasGram: a.kapasitasGram,
      muatanGram: b.muatan,
      stop: urutkanStop(b.isi).map((p, j) => ({ paketId: p.paketId, urutan: j + 1 })),
    };
  });
  return {
    unit,
    tanpaArmada: urutkanStop(tanpaArmada).map((p) => ({
      paketId: p.paketId,
      alasan: "ARMADA_TIDAK_CUKUP",
    })),
    ...ringkas,
  };
}

/** Himpunan paket sama (urutan diabaikan) → versi daftar antar baru tidak perlu dibuat (idempoten). */
export function himpunanPaketSama(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const s = new Set(a);
  return s.size === a.length && b.every((x) => s.has(x));
}
