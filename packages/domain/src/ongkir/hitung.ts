// T-031 kalkulator ongkir (fungsi murni). Rumus & pemilihan armada: docs/flow/ongkir-slot.md §3.2–§4.3.
//
// Aritmetika uang memakai BigInt: berat (gram) × tarif/kg bisa melewati 2^53 sebelum dibagi 1000.
// Hasil akhir wajib bilangan bulat aman (Rupiah, ADR-0001 §5.1); bila tidak → ONGKIR_TERLALU_BESAR.
//
// Pecahan rupiah (H6/K-28: tanpa pembulatan ke ratusan/ribuan): ongkir dihitung EKSAK sebagai
// pembilang/1000; sisa < Rp1 dibuang (floor) dan dikembalikan sebagai `sisaPecahanPer1000` untuk dicatat
// (O-01 DEFAULT SEMENTARA: pembeli diuntungkan, NEKAT menanggung < Rp1 per unit armada).
import type {
  HasilOngkir,
  KandidatArmada,
  KodeGalatOngkir,
  KonfigArmada,
  MasukanOngkir,
  MuatanArmada,
  TarifArmada,
} from "./tipe.js";

const MAKS_AMAN = BigInt(Number.MAX_SAFE_INTEGER);

const bulatAman = (n: number) => Number.isSafeInteger(n) && n >= 0;

/**
 * Validasi konfigurasi armada → kandidat. Gagal tertutup:
 * - tidak ada armada aktif → ARMADA_KOSONG;
 * - ada armada AKTIF dengan kapasitas/tarif kosong → ONGKIR_TIDAK_TERSEDIA (tidak dilewati diam-diam,
 *   agar ongkir tidak tiba-tiba memakai armada yang lebih besar/mahal karena salah atur; ONG-03);
 * - angka negatif/pecahan/tidak aman → TARIF_TIDAK_VALID.
 * Armada nonaktif diabaikan apa pun isinya.
 */
export function siapkanKandidat(
  armada: readonly KonfigArmada[],
): { ok: true; kandidat: KandidatArmada[] } | { ok: false; kode: KodeGalatOngkir } {
  const aktif = armada.filter((a) => a.aktif);
  if (aktif.length === 0) return { ok: false, kode: "ARMADA_KOSONG" };
  const kode = new Set<string>();
  const kandidat: KandidatArmada[] = [];
  for (const a of aktif) {
    if (kode.has(a.kode)) return { ok: false, kode: "TARIF_TIDAK_VALID" };
    kode.add(a.kode);
    const dasarRp = a.tarif?.dasarRp ?? null;
    const perKgRp = a.tarif?.perKgRp ?? null;
    const perKmRp = a.tarif?.perKmRp ?? null;
    if (a.kapasitasGram === null || dasarRp === null || perKgRp === null || perKmRp === null) {
      return { ok: false, kode: "ONGKIR_TIDAK_TERSEDIA" };
    }
    if (
      !bulatAman(a.kapasitasGram) ||
      a.kapasitasGram === 0 ||
      !bulatAman(dasarRp) ||
      !bulatAman(perKgRp) ||
      !bulatAman(perKmRp)
    ) {
      return { ok: false, kode: "TARIF_TIDAK_VALID" };
    }
    kandidat.push({
      kode: a.kode,
      kapasitasGram: a.kapasitasGram,
      tarif: { dasarRp, perKgRp, perKmRp },
    });
  }
  return { ok: true, kandidat };
}

/**
 * Ongkir satu unit armada (§3.2, §3.4): pembilang = 1000×T0 + B×Tkg + J×Tkm; ongkir = ⌊pembilang/1000⌋.
 * Input divalidasi pemanggil (integer aman ≥ 0). Hasil BigInt (pemanggil memeriksa batas aman).
 */
export function hitungOngkirUnit(
  beratGram: number,
  jarakMeter: number,
  t: TarifArmada,
): { ongkirRp: bigint; sisaPecahanPer1000: bigint } {
  const pembilang =
    1000n * BigInt(t.dasarRp) +
    BigInt(beratGram) * BigInt(t.perKgRp) +
    BigInt(jarakMeter) * BigInt(t.perKmRp);
  return { ongkirRp: pembilang / 1000n, sisaPecahanPer1000: pembilang % 1000n };
}

/** Urutan deterministik: kapasitas naik, seri → ongkir untuk muatan itu lebih kecil, seri → kode. */
function bandingkan(beratGram: number, jarakMeter: number) {
  return (a: KandidatArmada, b: KandidatArmada): number => {
    if (a.kapasitasGram !== b.kapasitasGram) return a.kapasitasGram - b.kapasitasGram;
    const oa = hitungOngkirUnit(beratGram, jarakMeter, a.tarif).ongkirRp;
    const ob = hitungOngkirUnit(beratGram, jarakMeter, b.tarif).ongkirRp;
    if (oa !== ob) return oa < ob ? -1 : 1;
    return a.kode < b.kode ? -1 : a.kode > b.kode ? 1 : 0;
  };
}

/** Armada terkecil yang kapasitasnya cukup untuk `beratGram` (§4.2), atau null. */
export function armadaTerkecilCukup(
  beratGram: number,
  jarakMeter: number,
  kandidat: readonly KandidatArmada[],
): KandidatArmada | null {
  const cukup = kandidat.filter((k) => k.kapasitasGram >= beratGram);
  if (cukup.length === 0) return null;
  return [...cukup].sort(bandingkan(beratGram, jarakMeter))[0] ?? null;
}

function muatan(
  a: KandidatArmada,
  jumlahUnit: number,
  beratGramPerUnit: number,
  jarakMeter: number,
): MuatanArmada & { ongkirBig: bigint; sisaBig: bigint } {
  const o = hitungOngkirUnit(beratGramPerUnit, jarakMeter, a.tarif);
  const n = BigInt(jumlahUnit);
  return {
    armadaKode: a.kode,
    jumlahUnit,
    beratGramPerUnit,
    // Diperiksa aman oleh pemanggil lewat total (total ≥ per unit).
    ongkirRpPerUnit: Number(o.ongkirRp),
    sisaPecahanPer1000PerUnit: Number(o.sisaPecahanPer1000),
    ongkirBig: o.ongkirRp * n,
    sisaBig: o.sisaPecahanPer1000 * n,
  };
}

/**
 * Kalkulator ongkir (keputusan §4, flow §3–§4):
 * - DROP_POINT → ongkir 0, tanpa armada (tidak butuh tarif sama sekali).
 * - ANTAR_RUMAH → armada terkecil yang cukup; berat > armada terbesar → dipecah: n × armada terbesar
 *   + armada terkecil yang cukup untuk sisanya (§4.3). Satu unit barang > armada terbesar →
 *   ARMADA_TIDAK_CUKUP.
 * Tidak pernah memakai angka bawaan: konfigurasi kosong → galat (gagal tertutup).
 */
export function hitungOngkir(m: MasukanOngkir): HasilOngkir {
  if (m.caraKirim === "DROP_POINT") {
    return { ok: true, caraKirim: "DROP_POINT", ongkirRp: 0, muatan: [] };
  }
  const { beratGram, beratUnitTerberatGram, jarakMeter } = m;
  if (!bulatAman(beratGram) || !bulatAman(jarakMeter) || !bulatAman(beratUnitTerberatGram)) {
    return { ok: false, kode: "INPUT_TIDAK_VALID" };
  }
  if (beratGram === 0 || beratUnitTerberatGram === 0)
    return { ok: false, kode: "BERAT_BELUM_DIISI" };
  if (beratUnitTerberatGram > beratGram) return { ok: false, kode: "INPUT_TIDAK_VALID" };

  const siap = siapkanKandidat(m.armada);
  if (!siap.ok) return siap;
  const { kandidat } = siap;
  const kMaks = Math.max(...kandidat.map((k) => k.kapasitasGram));
  if (beratUnitTerberatGram > kMaks) return { ok: false, kode: "ARMADA_TIDAK_CUKUP" };

  const daftar: ReturnType<typeof muatan>[] = [];
  if (beratGram <= kMaks) {
    const a = armadaTerkecilCukup(beratGram, jarakMeter, kandidat);
    if (!a) return { ok: false, kode: "ARMADA_TIDAK_CUKUP" };
    daftar.push(muatan(a, 1, beratGram, jarakMeter));
  } else {
    // Pembagian bulat (bukan pembulatan rupiah). Semua nilai bilangan bulat aman.
    const nPenuh = Math.floor(beratGram / kMaks);
    const sisa = beratGram - nPenuh * kMaks;
    const terbesar = armadaTerkecilCukup(kMaks, jarakMeter, kandidat);
    if (!terbesar) return { ok: false, kode: "ARMADA_TIDAK_CUKUP" };
    daftar.push(muatan(terbesar, nPenuh, kMaks, jarakMeter));
    if (sisa > 0) {
      const a = armadaTerkecilCukup(sisa, jarakMeter, kandidat);
      if (!a) return { ok: false, kode: "ARMADA_TIDAK_CUKUP" };
      daftar.push(muatan(a, 1, sisa, jarakMeter));
    }
  }

  const total = daftar.reduce((s, d) => s + d.ongkirBig, 0n);
  if (total > MAKS_AMAN) return { ok: false, kode: "ONGKIR_TERLALU_BESAR" };
  const sisaPecahan = daftar.reduce((s, d) => s + d.sisaBig, 0n);
  return {
    ok: true,
    caraKirim: "ANTAR_RUMAH",
    ongkirRp: Number(total),
    beratGram,
    jarakMeter,
    muatan: daftar.map((d) => ({
      armadaKode: d.armadaKode,
      jumlahUnit: d.jumlahUnit,
      beratGramPerUnit: d.beratGramPerUnit,
      ongkirRpPerUnit: d.ongkirRpPerUnit,
      sisaPecahanPer1000PerUnit: d.sisaPecahanPer1000PerUnit,
    })),
    sisaPecahanPer1000: sisaPecahan,
  };
}

/**
 * Pembagian ongkir rata ke peserta antar rumah (K-25, K-44; flow §6.2), integer tanpa pembulatan:
 * q = ⌊ongkir/n⌋ untuk semua, sisa r (< n) ke `penerimaSisaId`. Σ bagian = ongkir (invarian).
 * Peserta kosong → Map kosong (pemanggil tidak membuat kuotasi).
 */
export function bagiOngkir(
  ongkirRp: number,
  pesertaAntar: readonly string[],
  penerimaSisaId: string | null,
): { ok: true; bagian: Map<string, number> } | { ok: false; kode: KodeGalatOngkir } {
  if (!bulatAman(ongkirRp)) return { ok: false, kode: "INPUT_TIDAK_VALID" };
  if (new Set(pesertaAntar).size !== pesertaAntar.length) {
    return { ok: false, kode: "INPUT_TIDAK_VALID" };
  }
  const bagian = new Map<string, number>();
  if (pesertaAntar.length === 0) return { ok: true, bagian };
  if (penerimaSisaId === null || !pesertaAntar.includes(penerimaSisaId)) {
    return { ok: false, kode: "PENERIMA_SISA_TIDAK_VALID" };
  }
  const n = pesertaAntar.length;
  const q = Math.floor(ongkirRp / n);
  const r = ongkirRp - q * n;
  for (const p of pesertaAntar) bagian.set(p, q);
  bagian.set(penerimaSisaId, q + r);
  return { ok: true, bagian };
}

/**
 * Penerima sisa pembagian (DIPUTUSKAN 24 Des 2026 sementara, keputusan.md §17 — K-44: host; O-04: host ambil
 * di drop point → peserta antar rumah yang paling awal bergabung; seri → id terkecil). Ongkir hanya dibagi ke
 * peserta antar rumah (K-44); peserta drop point 0. Tanpa peserta antar → null.
 */
export function tentukanPenerimaSisa(
  hostId: string,
  pesertaAntar: readonly { readonly pesertaId: string; readonly bergabungPada: Date }[],
): string | null {
  if (pesertaAntar.some((p) => p.pesertaId === hostId)) return hostId;
  const urut = [...pesertaAntar].sort(
    (a, b) =>
      a.bergabungPada.getTime() - b.bergabungPada.getTime() ||
      (a.pesertaId < b.pesertaId ? -1 : a.pesertaId > b.pesertaId ? 1 : 0),
  );
  return urut[0]?.pesertaId ?? null;
}

/**
 * AL-02 (DIPUTUSKAN 24 Des 2026 sementara, keputusan.md §17): ongkir minimum per zona untuk antar rumah, agar
 * titik yang digeser mendekati gudang tidak menurunkan ongkir di bawah batas zona. Angka DIISI PEMILIK
 * (`zona.ongkir_minimum_rp`); null = belum diisi → `ONGKIR_MINIMUM_KOSONG` (antar rumah zona itu tidak
 * tersedia, gagal tertutup). 0 = diisi tanpa batas bawah. Hasil = max(ongkir, minimum); `tambahanRp` dicatat.
 * Untuk grup: diterapkan pada ongkir satu kiriman grup (O-03) sebelum dibagi (K-44).
 */
export function terapkanOngkirMinimum(
  ongkirRp: number,
  minimumRp: number | null,
):
  | { readonly ok: true; readonly ongkirRp: number; readonly tambahanRp: number }
  | { readonly ok: false; readonly kode: KodeGalatOngkir } {
  if (minimumRp === null) return { ok: false, kode: "ONGKIR_MINIMUM_KOSONG" };
  if (!bulatAman(minimumRp)) return { ok: false, kode: "TARIF_TIDAK_VALID" };
  if (!bulatAman(ongkirRp)) return { ok: false, kode: "INPUT_TIDAK_VALID" };
  const hasil = Math.max(ongkirRp, minimumRp);
  return { ok: true, ongkirRp: hasil, tambahanRp: hasil - ongkirRp };
}
