// J-04 batas terbit tagihan (K-39, T-069). Fungsi murni; spesifikasi: docs/spec/T-010-notifikasi-job.md §4.3
// J-04, keputusan K-39 (§15), N-06, N-07, CK-12, GR-02, GR-04, O-08 (keputusan.md §17, sementara).
//
// Ringkas:
// - `batas` = cut_off − TTL tagihan (A-04). Peringatan WA-06c pada `batas − 5 mnt` (K-39: 5 menit).
// - Di `batas`: akun berbarang (akun AKTIF) yang belum "Siap" dikeluarkan (DIKELUARKAN, WA-06d), KECUALI yang
//   dilindungi CK-12 (Siap-nya dicabut oleh perubahan ORANG LAIN / sistem). N kosong → perlindungan penuh.
// - N-06: host berbarang yang belum Siap (dan tidak dilindungi) dikeluarkan seperti anggota lain; peran host
//   pindah ke peserta sisa paling awal ber-akun AKTIF (pola K-33, GR-04). Tidak ada → grup BATAL
//   `TIDAK_ADA_HOST_AKTIF`. Tidak ada peserta sisa sama sekali → BATAL `TAGIHAN_TIDAK_TERBIT` (CO-01).
// - Syarat (K-17 minimal 3 akun berbarang, GR-02) dihitung ulang oleh penyusun tagihan dari peserta SISA.
// - Galat penerbitan dikelompokkan: SYARAT (grup BATAL `TAGIHAN_TIDAK_TERBIT`), SEMENTARA (diulang di dalam satu
//   run ≤ 60 dtk, N-07), PERMANEN / habis percobaan (BATAL `TERBIT_OTOMATIS_GAGAL` + alert), SELESAI (keadaan
//   sudah berubah: tagihan terbit manual / cut-off — tidak ada efek).
import type { GalatCheckout, PesertaCheckout } from "../checkout/tipe.js";
import { pilihHostPengganti } from "./aturan.js";

const MENIT_MS = 60_000;

/** K-39 (DIPUTUSKAN 19 Nov): peringatan 5 menit sebelum anggota yang belum Siap dikeluarkan. */
export const MENIT_PERINGATAN_KELUAR = 5;

/** N-07 (DIPUTUSKAN 24 Des, sementara): retry di dalam satu run paling lama 60 detik, maks 3 percobaan. */
export const TERBIT_OTOMATIS_MAKS_DETIK = 60;
export const TERBIT_OTOMATIS_MAKS_PERCOBAAN = 3;

/** Kunci konfigurasi N menit perlindungan Siap (CK-12). Angka pemilik; TIDAK di-seed. */
export const KUNCI_KONFIG_PERLINDUNGAN_SIAP = "grup.perlindungan_siap_menit";

/** Batas terbit tagihan = cut_off − TTL (A-04, K-39). */
export function batasTerbit(cutOffPada: Date, ttlMenit: number): Date {
  return new Date(cutOffPada.getTime() - ttlMenit * MENIT_MS);
}

export type FaseTerbitOtomatis =
  /** Lebih awal dari `batas − 5 mnt`: tidak ada tindakan. */
  | "BELUM"
  /** `batas − 5 mnt ≤ sekarang < batas`: WA-06c. */
  | "PERINGATAN"
  /** `batas ≤ sekarang < cut_off`: keluarkan yang belum Siap, lalu terbit otomatis / batal. */
  | "BATAS"
  /** Cut-off sudah lewat: urusan J-05 (G9), J-04 tidak menyentuh grup. */
  | "LEWAT_CUTOFF";

export function faseTerbitOtomatis(
  sekarang: Date,
  cutOffPada: Date,
  ttlMenit: number,
): FaseTerbitOtomatis {
  const t = sekarang.getTime();
  if (t >= cutOffPada.getTime()) return "LEWAT_CUTOFF";
  const batas = batasTerbit(cutOffPada, ttlMenit).getTime();
  if (t >= batas) return "BATAS";
  if (t >= batas - MENIT_PERINGATAN_KELUAR * MENIT_MS) return "PERINGATAN";
  return "BELUM";
}

/**
 * Nilai konfigurasi CK-12 → menit atau null. Kosong / rusak → null = perlindungan berlaku PENUH (gagal
 * tertutup: lebih baik tidak mengeluarkan siapa pun daripada mengeluarkan korban pencabutan massal).
 */
export function bacaMenitPerlindunganSiap(nilai: unknown): number | null {
  if (typeof nilai !== "number" || !Number.isSafeInteger(nilai) || nilai < 0) return null;
  return nilai;
}

/** Status "Siap" satu peserta + jejak pencabutannya (migrasi T-069: `keranjang.siap_dicabut_*`). */
export interface SiapPeserta {
  readonly akunId: string;
  readonly siap: boolean;
  /** Kapan Siap terakhir dicabut (null = belum pernah / Siap ditekan ulang sesudahnya). */
  readonly siapDicabutPada: Date | null;
  /** Akun yang perubahannya mencabut Siap; null = sistem (bukan pemilik keranjang). */
  readonly siapDicabutOlehAkunId: string | null;
}

/**
 * CK-12: peserta yang belum Siap TIDAK dikeluarkan otomatis bila Siap-nya dicabut oleh perubahan orang lain
 * (atau sistem) dalam N menit terakhir sebelum `batas`. N null (kosong) → setiap pencabutan oleh orang lain
 * melindungi, berapa pun umurnya. Pencabutan oleh akun itu sendiri (batal Siap, ubah keranjang/tujuan sendiri)
 * tidak melindungi.
 */
export function terlindungCk12(p: SiapPeserta, batas: Date, nMenit: number | null): boolean {
  if (p.siap || p.siapDicabutPada === null) return false;
  if (p.siapDicabutOlehAkunId === p.akunId) return false;
  if (nMenit === null) return true;
  return p.siapDicabutPada.getTime() >= batas.getTime() - nMenit * MENIT_MS;
}

export interface PesertaBatasTerbit extends SiapPeserta {
  readonly pesertaId: string;
  readonly peran: "HOST" | "ANGGOTA";
  readonly bergabungPada: Date;
  /** `akun.status = 'AKTIF'`. Akun beku tidak dihitung, tidak ditagih, dan tidak dikeluarkan di sini. */
  readonly akunAktif: boolean;
  /** Punya baris keranjang dengan qty > 0. */
  readonly berbarang: boolean;
}

export type RencanaBatasTerbit =
  | {
      readonly jenis: "LANJUT";
      /** Peserta yang dikeluarkan (urut id), termasuk host bila N-06 berlaku. */
      readonly dikeluarkan: readonly PesertaBatasTerbit[];
      /** Peserta belum Siap yang dilindungi CK-12 (tidak dikeluarkan; ikut ditagih tanpa saldo). */
      readonly terlindung: readonly string[];
      /** Host pengganti (N-06/K-33) bila host dikeluarkan; null = host tetap. */
      readonly hostBaru: PesertaBatasTerbit | null;
    }
  | {
      readonly jenis: "BATAL";
      readonly alasan: "TIDAK_ADA_HOST_AKTIF" | "TAGIHAN_TIDAK_TERBIT";
      readonly dikeluarkan: readonly PesertaBatasTerbit[];
    };

const urutId = <T extends { readonly pesertaId: string }>(xs: readonly T[]): T[] =>
  [...xs].sort((a, b) => (a.pesertaId < b.pesertaId ? -1 : a.pesertaId > b.pesertaId ? 1 : 0));

/**
 * Keputusan di `batas` (K-39 + N-06 + CK-12 + GR-04) atas peserta HIDUP grup. Murni & deterministik: dipakai
 * pratinjau di luar transaksi DAN pemeriksaan ulang di dalam kunci grup (hasil wajib sama).
 */
export function rencanaBatasTerbit(
  peserta: readonly PesertaBatasTerbit[],
  batas: Date,
  nMenit: number | null,
): RencanaBatasTerbit {
  const dikeluarkan: PesertaBatasTerbit[] = [];
  const terlindung: string[] = [];
  for (const p of urutId(peserta)) {
    if (!p.akunAktif || !p.berbarang || p.siap) continue;
    if (terlindungCk12(p, batas, nMenit)) terlindung.push(p.pesertaId);
    else dikeluarkan.push(p);
  }
  const keluar = new Set(dikeluarkan.map((p) => p.pesertaId));
  const sisa = peserta.filter((p) => !keluar.has(p.pesertaId));
  if (sisa.length === 0) return { jenis: "BATAL", alasan: "TAGIHAN_TIDAK_TERBIT", dikeluarkan };
  const host = peserta.find((p) => p.peran === "HOST");
  if (host && !keluar.has(host.pesertaId)) {
    return { jenis: "LANJUT", dikeluarkan, terlindung, hostBaru: null };
  }
  // N-06 (atau grup tanpa host hidup — tidak mungkin oleh UK, tetap ditangani): pola K-33 + GR-04.
  const baru = pilihHostPengganti(sisa.map((p) => ({ ...p, id: p.pesertaId })));
  if (!baru) return { jenis: "BATAL", alasan: "TIDAK_ADA_HOST_AKTIF", dikeluarkan };
  return { jenis: "LANJUT", dikeluarkan, terlindung, hostBaru: baru };
}

/** Sidik keputusan batas (ikut dibandingkan di dalam kunci bersama sidik checkout). */
export function sidikRencanaBatas(r: RencanaBatasTerbit): string {
  return JSON.stringify([
    r.jenis,
    r.jenis === "BATAL" ? r.alasan : (r.hostBaru?.pesertaId ?? null),
    r.dikeluarkan.map((p) => p.pesertaId),
    r.jenis === "LANJUT" ? r.terlindung : [],
  ]);
}

/**
 * Peserta checkout SETELAH keputusan batas: yang dikeluarkan dihapus, host pengganti (N-06) menjadi HOST dan host
 * lama (dikeluarkan) tidak ada lagi. Dipakai menyusun tagihan dari peserta sisa (GR-02: syarat dihitung ulang).
 */
export function pesertaSetelahBatas(
  peserta: readonly PesertaCheckout[],
  r: Extract<RencanaBatasTerbit, { jenis: "LANJUT" }>,
): PesertaCheckout[] {
  const keluar = new Set(r.dikeluarkan.map((p) => p.pesertaId));
  return peserta
    .filter((p) => !keluar.has(p.pesertaId))
    .map((p) =>
      r.hostBaru === null
        ? p
        : { ...p, peran: p.pesertaId === r.hostBaru.pesertaId ? "HOST" : "ANGGOTA" },
    );
}

/** O-08: peserta antar rumah yang dialihkan → ambil di drop point (tujuan = drop point pengganti). */
export function alihkanKeDropPoint(
  peserta: readonly PesertaCheckout[],
  pengalihan: ReadonlyMap<string, string>,
): PesertaCheckout[] {
  return peserta.map((p) => {
    const dp = pengalihan.get(p.pesertaId);
    return dp === undefined ? p : { ...p, caraKirim: "DROP_POINT", tujuanId: dp };
  });
}

export type KelasGalatTerbitOtomatis = "SYARAT" | "SEMENTARA" | "PERMANEN" | "SELESAI";

/**
 * Kelas galat penerbitan otomatis. SEMENTARA = layak diulang di dalam run yang sama (data Gudang basi H14 / P-10,
 * isi grup berubah di tengah, katalog/DB tidak terjangkau). SYARAT = grup tidak memenuhi syarat (K-17) →
 * BATAL `TAGIHAN_TIDAK_TERBIT`. SELESAI = keadaan grup sudah berubah (sudah terbit / cut-off) → tanpa efek.
 * Selain itu PERMANEN (stok kurang, slot penuh O-09, produk tidak tayang, …) → BATAL `TERBIT_OTOMATIS_GAGAL`.
 */
export function kelasGalatCheckoutOtomatis(g: GalatCheckout): KelasGalatTerbitOtomatis {
  switch (g.kode) {
    case "KURANG_AKUN":
      return "SYARAT";
    case "STOK_SEDANG_DICEK":
    case "CHECKOUT_BERUBAH":
      return "SEMENTARA";
    case "GRUP_TUTUP":
    case "SLOT_DITUTUP":
    case "MELEWATI_BATAS_TERBIT":
    case "TAGIHAN_SUDAH_TERBIT":
      return "SELESAI";
    default:
      return "PERMANEN";
  }
}

/** Kunci outbox WA-06c (T-010 §2.1). */
export const kunciWaPeringatanKeluar = (grupId: string, akunId: string) =>
  `wa:grup_peringatan_keluar:grup:${grupId}:${akunId}`;

/** Kunci outbox WA-06d (T-010 §2.1). */
export const kunciWaDikeluarkanBelumSiap = (grupId: string, akunId: string) =>
  `wa:grup_dikeluarkan_belum_siap:grup:${grupId}:${akunId}`;

/** Kunci outbox WA-04c (O-08, T-010 §2.1). */
export const kunciWaKirimDialihkan = (invoiceId: string, akunId: string) =>
  `wa:tagihan_kirim_dialihkan:invoice:${invoiceId}:${akunId}`;

/**
 * Kunci `job_run` J-04 per grup PER SLOT. T-010 menulis `terbit-otomatis:{grup_id}`; slot ditambahkan agar grup
 * yang dipindah host ke slot lain (O-09) setelah run DILEWATI tetap diproses di batas slot barunya.
 */
export const kunciJobTerbitOtomatis = (grupId: string, slotId: string) =>
  `terbit-otomatis:${grupId}:${slotId}`;

/** Drop point kandidat O-08 (aktif, zona grup) dengan koordinat config lokasi (null = tidak ada di config). */
export interface DropPointPengalihan {
  readonly id: string;
  readonly kode: string;
  readonly titik: { readonly lat: number; readonly lng: number } | null;
}

/**
 * O-08: drop point pengganti untuk peserta antar rumah. Terdekat (garis lurus, tanpa sumber jarak luar yang
 * mungkin justru sedang mati) dari titik alamat; tanpa titik / tanpa koordinat → kode terkecil. Seri → kode.
 * null = zona tanpa drop point aktif (pengalihan tidak mungkin → galat permanen).
 */
export function pilihDropPointPengalihan(
  titik: { readonly lat: number; readonly lng: number } | null,
  kandidat: readonly DropPointPengalihan[],
  jarak: (a: { lat: number; lng: number }, b: { lat: number; lng: number }) => number,
): DropPointPengalihan | null {
  let terbaik: { dp: DropPointPengalihan; d: number } | null = null;
  for (const dp of kandidat) {
    const d =
      titik !== null && dp.titik !== null ? jarak(titik, dp.titik) : Number.POSITIVE_INFINITY;
    const dd = Number.isFinite(d) ? d : Number.POSITIVE_INFINITY;
    if (terbaik === null || dd < terbaik.d || (dd === terbaik.d && dp.kode < terbaik.dp.kode)) {
      terbaik = { dp, d: dd };
    }
  }
  return terbaik?.dp ?? null;
}
