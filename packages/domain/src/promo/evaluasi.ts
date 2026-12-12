// Evaluasi aturan diskon & gratis ongkir terhadap tagihan (T-032). Fungsi murni, deterministik,
// waktu sebagai argumen. Spesifikasi: docs/spec/T-032-diskon-gratis-ongkir.md §3–§4.
//
// Urutan (engine-harga §6, keputusan):
//   1. Diskon: kumpulkan aturan berlaku → per aturan: subtotal cakupan, minimal belanja (DS-02),
//      potongan atas TOTAL cakupan (K-21) dengan pecahan dibuang (K-28), alokasi sisa terbesar ke
//      baris, potong per baris sampai pagar PG-3 (P-07, K-16) tanpa memindah sisa ke baris lain.
//      TIDAK menumpuk (P-15): dipakai satu aturan dengan potongan terbesar setelah pagar.
//   2. Gratis ongkir: minimal belanja SESUDAH diskon (P-13), subsidi dibagi ke baris menurut harga
//      barang (P-20), pagar PG-3 atas potongan + subsidi; gagal → TIDAK_MEMENUHI_SYARAT + alasan +
//      jalan keluar (P-27), pesanan tidak dibatalkan. Satu aturan gratis ongkir per tagihan.
//   Diskon dan gratis ongkir adalah dua jenis promo berbeda; keduanya boleh ada di satu tagihan
//   asal pagar gabungannya lolos (DS-01).
import { keRupiah, type Rupiah } from "@nekat/shared";
import type { LevelHarga } from "../harga/tipe.js";
import {
  alokasiSisaTerbesar,
  barisPagarValid,
  batasBawahValid,
  pengurangMaksPagar,
} from "./pagar.js";
import {
  BATAS_TEKNIS_PROMO,
  type AlasanGratisOngkir,
  type AlasanTidakBerlaku,
  type AturanDiskon,
  type AturanGratisOngkir,
  type BarisPromo,
  type HasilDiskon,
  type HasilGratisOngkir,
  type KandidatPromo,
  type KonfigurasiPromo,
  type KonteksPromo,
  type PeringatanPromo,
} from "./tipe.js";

const BP = 10_000n;
const NOL = keRupiah(0);

const bulatPositif = (n: unknown): n is number =>
  typeof n === "number" && Number.isSafeInteger(n) && n > 0;
const banding = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const rp = (n: bigint): Rupiah => keRupiah(Number(n));

/** DS-03: level aturan = level member akun. `PERORANGAN` (pembeli biasa) = level harga SATUAN. */
export function levelDariJenisPelanggan(jenis: string): LevelHarga | null {
  if (jenis === "PERORANGAN") return "SATUAN";
  if (jenis === "MITRA_GROSIR" || jenis === "FRANCHISE") return jenis;
  return null;
}

export const PESAN_BATAS_BELUM_DIATUR =
  "Batas bawah margin promo (K-16) belum diatur pemilik. Diskon & gratis ongkir tidak diterapkan.";

function dalamPeriode(mulai: Date, sampai: Date, sekarang: Date): boolean {
  const t = sekarang.getTime();
  return mulai.getTime() <= t && t < sampai.getTime();
}

interface SyaratUmum {
  readonly id: string;
  readonly aktif: boolean;
  readonly berlakuMulai: Date;
  readonly berlakuSampai: Date;
  readonly level: LevelHarga | null;
  readonly kuota: number | null;
  readonly terpakai: number;
  readonly maksPerAkun: number | null;
}

/** Pemeriksaan bersama diskon & gratis ongkir. null = lolos. */
function cekSyaratUmum(a: SyaratUmum, k: KonteksPromo): AlasanTidakBerlaku | null {
  if (!a.aktif) return "NONAKTIF";
  if (!dalamPeriode(a.berlakuMulai, a.berlakuSampai, k.sekarang)) return "DI_LUAR_PERIODE";
  if (a.level !== null && a.level !== k.levelAkun) return "LEVEL_TIDAK_COCOK";
  if (a.kuota !== null) {
    if (!bulatPositif(a.kuota) || !Number.isSafeInteger(a.terpakai) || a.terpakai < 0) {
      return "NILAI_TIDAK_VALID";
    }
    if (a.terpakai >= a.kuota) return "KUOTA_HABIS";
  }
  if (a.maksPerAkun !== null) {
    if (!bulatPositif(a.maksPerAkun)) return "NILAI_TIDAK_VALID";
    if ((k.pemakaianAkun?.get(a.id) ?? 0) >= a.maksPerAkun) return "BATAS_PER_AKUN_TERCAPAI";
  }
  return null;
}

/** Nilai diskon valid sesuai jenis (CHECK DB `diskon_nilai_sesuai_jenis` + batas teknis). */
export function nilaiDiskonValid(a: Pick<AturanDiskon, "jenis" | "nilaiBp" | "nilaiRp">): boolean {
  if (a.jenis === "PERSEN") {
    return a.nilaiRp === null && bulatPositif(a.nilaiBp) && a.nilaiBp < 10_000;
  }
  // NOMINAL (jenis lain ditolak CHECK DB `diskon_jenis` dan skema API).
  return (
    a.nilaiBp === null && bulatPositif(a.nilaiRp) && a.nilaiRp <= BATAS_TEKNIS_PROMO.nominalRpMaks
  );
}

/** Barang masuk cakupan aturan (zona & level dicek terpisah). */
export function barisDalamCakupan(
  a: Pick<AturanDiskon, "cakupanJenis" | "cakupanIds">,
  b: Pick<BarisPromo, "idProduk" | "kategoriIds">,
): boolean {
  switch (a.cakupanJenis) {
    case "SEMUA":
    case "LEVEL":
    case "ZONA":
      return true;
    case "PRODUK":
      return a.cakupanIds.includes(b.idProduk);
    case "KATEGORI":
      return b.kategoriIds.some((x) => a.cakupanIds.includes(x));
    default:
      return false;
  }
}

/** Syarat aturan diskon yang tidak bergantung pada isi keranjang. null = lolos. */
export function cekAturanDiskonBerlaku(
  a: AturanDiskon,
  k: KonteksPromo,
): AlasanTidakBerlaku | null {
  const umum = cekSyaratUmum(a, k);
  if (umum) return umum;
  if (!nilaiDiskonValid(a)) return "NILAI_TIDAK_VALID";
  if (a.minimalBelanjaRp !== null && !bulatPositif(a.minimalBelanjaRp)) return "NILAI_TIDAK_VALID";
  if (a.cakupanJenis === "LEVEL" && (a.level === null || a.level !== k.levelAkun)) {
    return "LEVEL_TIDAK_COCOK";
  }
  if (a.cakupanJenis === "ZONA" && (k.zonaId === null || !a.cakupanIds.includes(k.zonaId))) {
    return "ZONA_TIDAK_COCOK";
  }
  if (
    (a.cakupanJenis === "PRODUK" || a.cakupanJenis === "KATEGORI" || a.cakupanJenis === "ZONA") &&
    a.cakupanIds.length === 0
  ) {
    return "NILAI_TIDAK_VALID";
  }
  return null;
}

/** Potongan kotor atas subtotal cakupan S (K-21); pecahan persen dibuang (K-28). */
export function potonganKotor(a: Pick<AturanDiskon, "jenis" | "nilaiBp" | "nilaiRp">, S: bigint) {
  if (a.jenis === "PERSEN") return (S * BigInt(a.nilaiBp ?? 0)) / BP;
  const n = BigInt(a.nilaiRp ?? 0);
  return n < S ? n : S;
}

interface HitungSatuAturan {
  readonly alasan: AlasanTidakBerlaku | null;
  readonly total: bigint;
  readonly perBaris: Map<string, { potongan: bigint; dibatasi: boolean }>;
}

function hitungSatuDiskon(
  a: AturanDiskon,
  baris: readonly BarisPromo[],
  k: KonteksPromo,
  beta: number,
): HitungSatuAturan {
  const kosong = new Map<string, { potongan: bigint; dibatasi: boolean }>();
  const syarat = cekAturanDiskonBerlaku(a, k);
  if (syarat) return { alasan: syarat, total: 0n, perBaris: kosong };
  const cakupan = baris.filter((b) => barisDalamCakupan(a, b));
  if (cakupan.length === 0) {
    return { alasan: "TIDAK_ADA_BARANG_DALAM_CAKUPAN", total: 0n, perBaris: kosong };
  }
  const nilai = cakupan.map((b) => ({ id: b.idBaris, w: BigInt(b.hargaRp) * BigInt(b.qty) }));
  const S = nilai.reduce((s, x) => s + x.w, 0n);
  if (a.minimalBelanjaRp !== null && S < BigInt(a.minimalBelanjaRp)) {
    return { alasan: "MINIMAL_BELANJA_BELUM_TERCAPAI", total: 0n, perBaris: kosong };
  }
  const kotor = potonganKotor(a, S);
  if (kotor <= 0n) return { alasan: "POTONGAN_NOL", total: 0n, perBaris: kosong };
  const alok = alokasiSisaTerbesar(kotor, nilai);
  const perBaris = new Map<string, { potongan: bigint; dibatasi: boolean }>();
  let total = 0n;
  for (const b of cakupan) {
    const bagian = alok.get(b.idBaris) ?? 0n;
    const maks = pengurangMaksPagar(b, beta);
    // P-07/K-16: dibatasi sampai pagar; sisa TIDAK dipindah ke baris lain (engine-harga §6.1.4).
    const p = bagian < maks ? bagian : maks;
    perBaris.set(b.idBaris, { potongan: p, dibatasi: p < bagian });
    total += p;
  }
  if (total === 0n) return { alasan: "TERBLOKIR_PAGAR_MODAL", total: 0n, perBaris };
  return { alasan: null, total, perBaris };
}

/** Baris masukan wajib valid & idBaris unik; selain itu gagal tertutup (tanpa promo). */
function barisLayak(baris: readonly BarisPromo[]): boolean {
  const id = new Set(baris.map((b) => b.idBaris));
  return id.size === baris.length && baris.every(barisPagarValid);
}

function nilaiBarang(baris: readonly BarisPromo[]): bigint {
  return baris.reduce((s, b) => s + BigInt(b.hargaRp) * BigInt(b.qty), 0n);
}

/**
 * Evaluasi diskon untuk SATU tagihan akun (mode host: per akun, engine-harga §6.1.5).
 * Hasil: satu aturan terpilih (P-15), potongan per baris, peringatan admin untuk baris yang dipotong pagar.
 */
export function evaluasiDiskon(
  baris: readonly BarisPromo[],
  aturan: readonly AturanDiskon[],
  k: KonteksPromo,
  konfig: KonfigurasiPromo,
): HasilDiskon {
  const layak = barisLayak(baris);
  const subtotal = layak ? nilaiBarang(baris) : 0n;
  const tanpaPotongan = baris.map((b) => ({
    idBaris: b.idBaris,
    potonganRp: NOL,
    dibatasiPagar: false,
  }));
  const peringatan: PeringatanPromo[] = [];
  const beta = konfig.batasBawahBp;
  if (!batasBawahValid(beta) || !layak) {
    const alasan: AlasanTidakBerlaku = layak ? "BATAS_PROMO_BELUM_DIATUR" : "NILAI_TIDAK_VALID";
    if (layak && aturan.length > 0) {
      peringatan.push({
        kode: "BATAS_PROMO_BELUM_DIATUR",
        aturanId: null,
        idSatuanJual: null,
        pesan: PESAN_BATAS_BELUM_DIATUR,
      });
    }
    return {
      aturanId: null,
      subtotalRp: rp(subtotal),
      totalPotonganRp: NOL,
      baris: tanpaPotongan,
      kandidat: aturan.map((a) => ({
        aturanId: a.id,
        status: "TIDAK_BERLAKU",
        alasan,
        nilaiRp: NOL,
      })),
      peringatanAdmin: peringatan,
    };
  }

  const hasil = aturan.map((a) => ({ a, h: hitungSatuDiskon(a, baris, k, beta) }));
  const menang = hasil
    .filter((x) => x.h.alasan === null)
    .sort((x, y) =>
      x.h.total === y.h.total ? banding(x.a.id, y.a.id) : x.h.total > y.h.total ? -1 : 1,
    )[0];

  const kandidat: KandidatPromo[] = hasil.map(({ a, h }) => ({
    aturanId: a.id,
    status: h.alasan !== null ? "TIDAK_BERLAKU" : menang?.a.id === a.id ? "DIPAKAI" : "KALAH",
    alasan: h.alasan,
    nilaiRp: rp(h.total),
  }));
  for (const { a, h } of hasil) {
    if (h.alasan === "TERBLOKIR_PAGAR_MODAL") {
      peringatan.push({
        kode: "PROMO_TERBLOKIR",
        aturanId: a.id,
        idSatuanJual: null,
        pesan:
          "Diskon tidak diterapkan: semua barang dalam cakupan sudah di batas bawah margin promo.",
      });
    }
  }
  if (!menang) {
    return {
      aturanId: null,
      subtotalRp: rp(subtotal),
      totalPotonganRp: NOL,
      baris: tanpaPotongan,
      kandidat,
      peringatanAdmin: peringatan,
    };
  }
  for (const b of baris) {
    if (menang.h.perBaris.get(b.idBaris)?.dibatasi) {
      peringatan.push({
        kode: "PROMO_DIBATASI",
        aturanId: menang.a.id,
        idSatuanJual: b.idSatuanJual,
        pesan: "Potongan dikurangi sampai batas bawah margin promo (P-07, K-16).",
      });
    }
  }
  return {
    aturanId: menang.a.id,
    subtotalRp: rp(subtotal),
    totalPotonganRp: rp(menang.h.total),
    baris: baris.map((b) => {
      const x = menang.h.perBaris.get(b.idBaris);
      return {
        idBaris: b.idBaris,
        potonganRp: rp(x?.potongan ?? 0n),
        dibatasiPagar: x?.dibatasi ?? false,
      };
    }),
    kandidat,
    peringatanAdmin: peringatan,
  };
}

// ---------------------------------------------------------------- gratis ongkir

/** Syarat aturan gratis ongkir yang tidak bergantung pada keranjang. null = lolos. */
export function cekAturanGratisOngkirBerlaku(
  a: AturanGratisOngkir,
  k: KonteksPromo,
): AlasanTidakBerlaku | null {
  const umum = cekSyaratUmum(a, k);
  if (umum) return umum;
  if (a.zonaId !== null && a.zonaId !== k.zonaId) return "ZONA_TIDAK_COCOK";
  if (a.minimalBelanjaRp !== null && !bulatPositif(a.minimalBelanjaRp)) return "NILAI_TIDAK_VALID";
  if (a.subsidiJenis === "PENUH") {
    if (a.subsidiMaksRp !== null) return "NILAI_TIDAK_VALID";
  } else if (
    // MAKS (jenis lain ditolak CHECK DB `gratis_ongkir_subsidi_jenis` dan skema API).
    !bulatPositif(a.subsidiMaksRp) ||
    a.subsidiMaksRp > BATAS_TEKNIS_PROMO.nominalRpMaks
  ) {
    return "NILAI_TIDAK_VALID";
  }
  return null;
}

export const JALAN_KELUAR_GRATIS_ONGKIR = ["AMBIL_DI_DROP_POINT", "BAYAR_ONGKIR_NORMAL"] as const;

const PESAN_PEMBELI: Readonly<Partial<Record<AlasanTidakBerlaku, string>>> = {
  MINIMAL_BELANJA_BELUM_TERCAPAI: "Belanja (setelah diskon) belum mencapai minimal gratis ongkir.",
  TERBLOKIR_PAGAR_MODAL:
    "Barang ini sudah berharga sangat hemat, jadi gratis ongkir tidak bisa ditambahkan.",
  KUOTA_HABIS: "Kuota gratis ongkir sudah habis.",
  BATAS_PER_AKUN_TERCAPAI: "Kamu sudah memakai gratis ongkir ini sebanyak batasnya.",
};

/**
 * Evaluasi gratis ongkir untuk satu tagihan. `potonganRp` per baris = hasil `evaluasiDiskon` (urutan &
 * idBaris sama). `ongkirRp` = ongkir jadi dari kalkulator T-031 (drop point = 0 → TIDAK_BERLAKU).
 */
export function evaluasiGratisOngkir(
  baris: readonly BarisPromo[],
  potongan: readonly { readonly idBaris: string; readonly potonganRp: number }[],
  ongkirRp: number,
  aturan: readonly AturanGratisOngkir[],
  k: KonteksPromo,
  konfig: KonfigurasiPromo,
): HasilGratisOngkir {
  const ongkir = Number.isSafeInteger(ongkirRp) && ongkirRp >= 0 ? BigInt(ongkirRp) : -1n;
  const potPerBaris = new Map(potongan.map((p) => [p.idBaris, p.potonganRp]));
  const layak =
    barisLayak(baris) &&
    ongkir >= 0n &&
    potongan.length === baris.length &&
    baris.every((b) => {
      const p = potPerBaris.get(b.idBaris);
      return (
        p !== undefined &&
        Number.isSafeInteger(p) &&
        p >= 0 &&
        BigInt(p) <= BigInt(b.hargaRp) * BigInt(b.qty)
      );
    });
  const nolBaris = baris.map((b) => ({ idBaris: b.idBaris, subsidiRp: NOL }));
  const ongkirTampil = ongkir >= 0n ? rp(ongkir) : NOL;
  const tanpa = (
    status: HasilGratisOngkir["status"],
    alasanKandidat: AlasanTidakBerlaku,
    peringatan: PeringatanPromo[] = [],
  ): HasilGratisOngkir => ({
    status,
    aturanId: null,
    ongkirRp: ongkirTampil,
    subsidiRp: NOL,
    totalOngkirRp: ongkirTampil,
    baris: nolBaris,
    alasan: [],
    jalanKeluar: [],
    kandidat: aturan.map((a) => ({
      aturanId: a.id,
      status: "TIDAK_BERLAKU",
      alasan: alasanKandidat,
      nilaiRp: NOL,
    })),
    peringatanAdmin: peringatan,
  });

  if (!layak) return tanpa("TIDAK_BERLAKU", "NILAI_TIDAK_VALID");
  if (ongkir === 0n) return tanpa("TIDAK_BERLAKU", "TIDAK_ADA_ONGKIR");
  const beta = konfig.batasBawahBp;
  if (!batasBawahValid(beta)) {
    return tanpa(
      "TIDAK_BERLAKU",
      "BATAS_PROMO_BELUM_DIATUR",
      aturan.length > 0
        ? [
            {
              kode: "BATAS_PROMO_BELUM_DIATUR",
              aturanId: null,
              idSatuanJual: null,
              pesan: PESAN_BATAS_BELUM_DIATUR,
            },
          ]
        : [],
    );
  }

  const bersih = baris.reduce(
    (s, b) => s + BigInt(b.hargaRp) * BigInt(b.qty) - BigInt(potPerBaris.get(b.idBaris) ?? 0),
    0n,
  );
  // P-20: subsidi dibagi menurut harga barang (D × q).
  const bobot = baris.map((b) => ({ id: b.idBaris, w: BigInt(b.hargaRp) * BigInt(b.qty) }));

  interface Hitung {
    a: AturanGratisOngkir;
    alasan: AlasanTidakBerlaku | null;
    subsidi: bigint;
    alok: Map<string, bigint>;
    gagal: string[];
  }
  const hitung: Hitung[] = aturan.map((a) => {
    const kosong = { a, subsidi: 0n, alok: new Map<string, bigint>(), gagal: [] as string[] };
    const syarat = cekAturanGratisOngkirBerlaku(a, k);
    if (syarat) return { ...kosong, alasan: syarat };
    if (a.minimalBelanjaRp !== null && bersih < BigInt(a.minimalBelanjaRp)) {
      return { ...kosong, alasan: "MINIMAL_BELANJA_BELUM_TERCAPAI" };
    }
    const maks = a.subsidiJenis === "MAKS" ? BigInt(a.subsidiMaksRp ?? 0) : ongkir;
    const subsidi = maks < ongkir ? maks : ongkir;
    const alok = alokasiSisaTerbesar(subsidi, bobot);
    const gagal = baris
      .filter((b) => {
        const total = BigInt(potPerBaris.get(b.idBaris) ?? 0) + (alok.get(b.idBaris) ?? 0n);
        return total > pengurangMaksPagar(b, beta);
      })
      .map((b) => b.idBaris);
    return { a, subsidi, alok, gagal, alasan: gagal.length > 0 ? "TERBLOKIR_PAGAR_MODAL" : null };
  });

  const urutSubsidi = (x: Hitung, y: Hitung) =>
    x.subsidi === y.subsidi ? banding(x.a.id, y.a.id) : x.subsidi > y.subsidi ? -1 : 1;
  const menang = hitung.filter((x) => x.alasan === null).sort(urutSubsidi)[0];
  const gagalPagar = hitung
    .filter((x) => x.alasan === "TERBLOKIR_PAGAR_MODAL")
    .sort(urutSubsidi)[0];

  const kandidat: KandidatPromo[] = hitung.map((x) => ({
    aturanId: x.a.id,
    status:
      x.alasan === "TERBLOKIR_PAGAR_MODAL"
        ? "TIDAK_MEMENUHI_SYARAT"
        : x.alasan !== null
          ? "TIDAK_BERLAKU"
          : menang?.a.id === x.a.id
            ? "DIPAKAI"
            : "KALAH",
    alasan: x.alasan,
    nilaiRp: x.alasan === null ? rp(x.subsidi) : NOL,
  }));

  if (menang) {
    return {
      status: "BERLAKU",
      aturanId: menang.a.id,
      ongkirRp: rp(ongkir),
      subsidiRp: rp(menang.subsidi),
      totalOngkirRp: rp(ongkir - menang.subsidi),
      baris: baris.map((b) => ({
        idBaris: b.idBaris,
        subsidiRp: rp(menang.alok.get(b.idBaris) ?? 0n),
      })),
      alasan: [],
      jalanKeluar: [],
      kandidat,
      peringatanAdmin: [],
    };
  }
  if (gagalPagar) {
    // P-27: tidak memenuhi syarat, pesanan TIDAK dibatalkan; ongkir normal ditagih kecuali pembeli
    // memilih jalan keluar lain.
    const alasan: AlasanGratisOngkir[] = gagalPagar.gagal.map((idBaris) => ({
      kode: "TERBLOKIR_PAGAR_MODAL",
      idBaris,
      pesan: PESAN_PEMBELI.TERBLOKIR_PAGAR_MODAL ?? "",
    }));
    return {
      status: "TIDAK_MEMENUHI_SYARAT",
      aturanId: null,
      ongkirRp: rp(ongkir),
      subsidiRp: NOL,
      totalOngkirRp: rp(ongkir),
      baris: nolBaris,
      alasan,
      jalanKeluar: [...JALAN_KELUAR_GRATIS_ONGKIR],
      kandidat,
      peringatanAdmin: [
        {
          kode: "GRATIS_ONGKIR_TIDAK_MEMENUHI_SYARAT",
          aturanId: gagalPagar.a.id,
          idSatuanJual: null,
          pesan:
            "Gratis ongkir tidak memenuhi syarat karena pagar batas bawah margin promo (P-27).",
        },
      ],
    };
  }
  return { ...tanpa("TIDAK_BERLAKU", "NONAKTIF"), kandidat };
}

/** Pesan pembeli untuk alasan gratis ongkir (UI checkout T-033). */
export function pesanAlasanGratisOngkir(kode: AlasanTidakBerlaku): string | null {
  return PESAN_PEMBELI[kode] ?? null;
}
