// J-04 `grup-batas-terbit` (T-069; T-010 §4.3 J-04, K-39). Sapu tiap menit (antrean `singleton`):
//   batas − 5 mnt ≤ sekarang < batas  → peringatan WA-06c + buka pilihan K-11 (CO-01)       [repo.peringatan]
//   batas ≤ sekarang < cut-off        → lease `job_run(terbit-otomatis:{grup})` (singleton per grup), lalu
//                                       persiapan (keluarkan belum Siap, host pindah, GR-02, K-11) → terbit otomatis
//                                       dengan use case yang SAMA dengan tombol host (`LayananCheckout`).
// N-07 (SEMENTARA): galat SEMENTARA diulang di dalam satu run maks 3 percobaan dalam `maksDetik` (DEFAULT teknis 60)
// sejak percobaan pertama; masih gagal (atau galat FINAL) → BATAL `TERBIT_OTOMATIS_GAGAL` + WA-08b + alert. Tanpa
// retry lintas run: `job_run` SELESAI/GAGAL tidak diambil lagi; lease habis (worker mati) diambil alih dengan jendela
// yang sama. Galat TUTUP (host/cut-off/admin lebih dulu) → tanpa efek.
// Log hanya kode, ID, hitungan (tanpa PII/nominal).
import {
  GalatKatalogCheckout,
  type HasilTerbitOtomatis,
  type KandidatTerbitOtomatis,
  type RepoTerbitOtomatis,
} from "@nekat/db";
import {
  bolehUlangTerbitOtomatis,
  GalatCheckout,
  kelasGalatTerbitOtomatis,
  type HasilPersiapan,
} from "@nekat/domain";

/** Lease per grup (ms). Satu run J-04 dibatasi timeout 120 dtk (T-010 §4.2). */
export const LEASE_TERBIT_OTOMATIS_MS = 120_000;
/** Batas grup per putaran (teknis; sisa diproses putaran berikutnya). */
export const MAKS_GRUP_TERBIT_OTOMATIS = 200;
/** N-07 `grup.terbit_otomatis_maks_detik` DEFAULT teknis (T-010 J-04 langkah 5). */
export const MAKS_DETIK_TERBIT_OTOMATIS_BAWAAN = 60;

export type PeristiwaTerbitOtomatis =
  | { readonly kode: "J04_TTL_KOSONG" }
  | { readonly kode: "J04_PERLINDUNGAN_RUSAK" }
  | {
      readonly kode: "J04_PERINGATAN";
      readonly grupId: string;
      readonly peringatan: number;
      readonly pilihanGagalDibuka: boolean;
    }
  | { readonly kode: "J04_LEASE_DIPEGANG"; readonly grupId: string; readonly status: string }
  | {
      readonly kode: "J04_PERSIAPAN";
      readonly grupId: string;
      readonly hasil: HasilPersiapan["jenis"];
      readonly dikeluarkan: number;
      readonly batalK11: number;
      readonly hostDipindah: boolean;
    }
  | { readonly kode: "J04_TUTUP"; readonly grupId: string; readonly alasan: string }
  | {
      readonly kode: "J04_TERBIT";
      readonly grupId: string;
      readonly percobaan: number;
      readonly jumlahTagihan: number;
      readonly jenisHargaGrup: string;
      readonly pesertaDialihkan: number;
    }
  | {
      readonly kode: "J04_ULANG";
      readonly grupId: string;
      readonly percobaan: number;
      readonly kodeGalat: string;
    }
  | {
      /** Alert NG-12 (log level error di pemanggil). */
      readonly kode: "J04_GAGAL_BATAL";
      readonly grupId: string;
      readonly percobaan: number;
      readonly kodeGalat: string;
    }
  | { readonly kode: "J04_GALAT"; readonly grupId: string; readonly kelas: string };

export interface DepsTerbitOtomatis {
  readonly repo: RepoTerbitOtomatis;
  /** `LayananCheckout.terbitkanOtomatis` (use case tombol host, aktor SISTEM). */
  readonly terbitkan: (
    grupId: string,
    p: { readonly hargaSatuanPaksa: boolean },
  ) => Promise<HasilTerbitOtomatis>;
  readonly pemegang: string;
  readonly sekarang?: () => Date;
  readonly maksDetik?: number;
  /** Jeda sebelum percobaan ke-n (ms). Bawaan 5 dtk × (n − 1). Tes memakai 0. */
  readonly jedaMs?: (percobaan: number) => number;
  readonly tidur?: (ms: number) => Promise<void>;
  readonly catat?: (p: PeristiwaTerbitOtomatis) => void;
}

export interface RingkasanTerbitOtomatis {
  readonly kandidat: number;
  readonly diperingatkan: number;
  readonly terbit: number;
  readonly batal: number;
  readonly tutup: number;
  readonly dilewati: number;
  readonly galat: number;
}

const PG_SEMENTARA = new Set(["40P01", "40001", "55P03", "57014", "53300", "57P01"]);

function kodePg(err: unknown): string | null {
  let e: unknown = err;
  for (let i = 0; i < 4 && typeof e === "object" && e !== null; i++) {
    const kode = (e as { code?: unknown }).code;
    if (typeof kode === "string" && /^[0-9A-Z]{5}$/.test(kode)) return kode;
    e = (e as { cause?: unknown }).cause;
  }
  return null;
}

/** Kode galat aman untuk log & audit (tanpa pesan mentah yang bisa memuat data). */
export function kodeGalatTerbit(e: unknown): string {
  if (e instanceof GalatCheckout) return e.kode;
  if (e instanceof GalatKatalogCheckout) return "KATALOG_TIDAK_TERSEDIA";
  const pg = kodePg(e);
  if (pg !== null && (PG_SEMENTARA.has(pg) || pg.startsWith("08"))) return "DB_SEMENTARA";
  if (
    e instanceof Error &&
    /ECONNREFUSED|ECONNRESET|ETIMEDOUT|Connection terminated/i.test(e.message)
  ) {
    return "DB_SEMENTARA";
  }
  return "GALAT_LAIN";
}

const tidurBawaan = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

type HasilGrup = "DIPERINGATKAN" | "TERBIT" | "BATAL" | "TUTUP" | "DILEWATI";

export async function jalankanTerbitOtomatis(
  d: DepsTerbitOtomatis,
): Promise<RingkasanTerbitOtomatis> {
  const sekarang = d.sekarang ?? (() => new Date());
  const catat = d.catat ?? (() => undefined);
  const ringkas = {
    kandidat: 0,
    diperingatkan: 0,
    terbit: 0,
    batal: 0,
    tutup: 0,
    dilewati: 0,
    galat: 0,
  };
  const k = await d.repo.konfig();
  if (k.perlindunganRusak) catat({ kode: "J04_PERLINDUNGAN_RUSAK" });
  // A-04: tanpa TTL batas terbit tidak diketahui → J-04 tidak berjalan; cut-off membatalkan (CO-01 default).
  if (k.ttlMenit === null) {
    catat({ kode: "J04_TTL_KOSONG" });
    return ringkas;
  }
  const kandidat = await d.repo.kandidat(sekarang(), k.ttlMenit, MAKS_GRUP_TERBIT_OTOMATIS);
  ringkas.kandidat = kandidat.length;
  for (const c of kandidat) {
    let h: HasilGrup;
    try {
      h = await prosesGrup(d, c, k.menitPerlindungan, sekarang, catat);
    } catch (e) {
      // Satu grup gagal tidak menghentikan grup lain; lease dibiarkan habis → diambil alih run berikutnya.
      ringkas.galat++;
      catat({
        kode: "J04_GALAT",
        grupId: c.grupId,
        kelas: e instanceof Error ? e.name : "unknown",
      });
      continue;
    }
    if (h === "DIPERINGATKAN") ringkas.diperingatkan++;
    else if (h === "TERBIT") ringkas.terbit++;
    else if (h === "BATAL") ringkas.batal++;
    else if (h === "TUTUP") ringkas.tutup++;
    else ringkas.dilewati++;
  }
  return ringkas;
}

async function prosesGrup(
  d: DepsTerbitOtomatis,
  c: KandidatTerbitOtomatis,
  menitPerlindungan: number | null,
  sekarang: () => Date,
  catat: (p: PeristiwaTerbitOtomatis) => void,
): Promise<HasilGrup> {
  if (sekarang() < c.batas) {
    const p = await d.repo.peringatan(c.grupId, sekarang(), menitPerlindungan);
    if (p.jenis === "DILEWATI") return "DILEWATI";
    if (p.peringatan > 0 || p.pilihanGagalDibuka) {
      catat({
        kode: "J04_PERINGATAN",
        grupId: c.grupId,
        peringatan: p.peringatan,
        pilihanGagalDibuka: p.pilihanGagalDibuka,
      });
    }
    return "DIPERINGATKAN";
  }

  const lease = await d.repo.ambilLease(c.grupId, d.pemegang, sekarang(), LEASE_TERBIT_OTOMATIS_MS);
  if (!lease.boleh) {
    catat({ kode: "J04_LEASE_DIPEGANG", grupId: c.grupId, status: lease.status });
    return "DILEWATI";
  }
  const selesai = (status: "SELESAI" | "GAGAL", catatan: string) =>
    d.repo.selesaiLease(c.grupId, d.pemegang, status, sekarang(), catatan);

  const p = await d.repo.persiapan(c.grupId, sekarang(), menitPerlindungan);
  if (p.jenis === "TUTUP" || p.jenis === "BELUM_BATAS") {
    // Belum ada efek: lease dilepas (bukan SELESAI) agar grup yang kembali berlaku (mis. pindah slot F-21)
    // tetap diproses run berikutnya. Grup tutup sungguhan tidak lagi menjadi kandidat.
    await d.repo.lepasLease(c.grupId, d.pemegang);
    if (p.jenis === "BELUM_BATAS") return "DILEWATI";
    catat({ kode: "J04_TUTUP", grupId: c.grupId, alasan: p.alasan });
    return "TUTUP";
  }
  catat({
    kode: "J04_PERSIAPAN",
    grupId: c.grupId,
    hasil: p.hasil.jenis,
    dikeluarkan: p.dikeluarkan,
    batalK11: p.batalK11,
    hostDipindah: p.hostDipindah,
  });
  if (p.hasil.jenis === "BATAL") {
    await selesai("SELESAI", `BATAL:${p.hasil.alasan}`);
    return "BATAL";
  }

  const hargaSatuanPaksa = p.hasil.jenis === "TERBIT_SATUAN";
  const maksDetik = d.maksDetik ?? MAKS_DETIK_TERBIT_OTOMATIS_BAWAAN;
  const jeda = d.jedaMs ?? ((n: number) => 5_000 * (n - 1));
  const tidur = d.tidur ?? tidurBawaan;
  for (let percobaan = 1; ; percobaan++) {
    if (percobaan > 1) await tidur(jeda(percobaan));
    try {
      const h = await d.terbitkan(c.grupId, { hargaSatuanPaksa });
      await selesai("SELESAI", `TERBIT:${String(h.jumlahTagihan)}`);
      catat({
        kode: "J04_TERBIT",
        grupId: c.grupId,
        percobaan,
        jumlahTagihan: h.jumlahTagihan,
        jenisHargaGrup: h.jenisHargaGrup,
        pesertaDialihkan: h.pesertaDialihkan,
      });
      return "TERBIT";
    } catch (e) {
      const kodeGalat = kodeGalatTerbit(e);
      const kelas = kelasGalatTerbitOtomatis(kodeGalat);
      if (kelas === "TUTUP") {
        await selesai("SELESAI", `TUTUP:${kodeGalat}`);
        catat({ kode: "J04_TUTUP", grupId: c.grupId, alasan: kodeGalat });
        return "TUTUP";
      }
      if (
        kelas === "SEMENTARA" &&
        bolehUlangTerbitOtomatis({
          percobaan,
          mulai: lease.mulai,
          sekarang: sekarang(),
          maksDetik,
          cutOffPada: p.cutOffPada,
        })
      ) {
        catat({ kode: "J04_ULANG", grupId: c.grupId, percobaan, kodeGalat });
        continue;
      }
      // N-07: BATAL TERBIT_OTOMATIS_GAGAL (tanpa dana: penerbitan satu transaksi, tidak ada tagihan setengah jadi).
      const batal = await d.repo.batalkan(c.grupId, "TERBIT_OTOMATIS_GAGAL", sekarang(), {
        kodeGalat,
        percobaan,
      });
      await selesai("GAGAL", `GAGAL:${kodeGalat}`);
      if (!batal) {
        catat({ kode: "J04_TUTUP", grupId: c.grupId, alasan: kodeGalat });
        return "TUTUP";
      }
      catat({ kode: "J04_GAGAL_BATAL", grupId: c.grupId, percobaan, kodeGalat });
      return "BATAL";
    }
  }
}
