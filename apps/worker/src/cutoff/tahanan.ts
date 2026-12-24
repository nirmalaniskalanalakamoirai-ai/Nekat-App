// Jalan keluar grup DITAHAN di worker (T-039): G7 lepas tahanan (permintaan admin) dan J-10 batas tahan
// F-13 (T-010 §4.3). Spesifikasi: docs/spec/T-039-admin-grup-pesanan.md §3.
//
// G7 memakai alur yang SAMA dengan J-05 (job.ts `prosesGrup`): evaluasi tanpa kunci → data luar
// (InventorySource + engine harga) DI LUAR transaksi → satu transaksi berkunci yang membaca ulang,
// mengevaluasi ulang, lalu menerapkan. Tidak ada HTTP sambil memegang kunci.
import type { PortHargaCutoff, PortStokCutoff } from "@nekat/domain";
import type { HasilBatalDitahan, HasilLepasTahan, RepoBatasTahan, RepoLepasTahan } from "@nekat/db";

/** Percobaan (lintas putaran, cron tiap menit) bila data luar sementara tidak tersedia (sama T-009 §4). */
export const BATAS_PERCOBAAN_LEPAS_TAHAN = 5;
/** Jeda percobaan ulang (≈ satu putaran cron). */
const JEDA_MS = 60_000;
/** Permintaan per putaran. */
const BATAS_PER_PUTARAN = 20;

export interface PeristiwaTahanan {
  readonly kode: "LEPAS_TAHAN" | "LEPAS_TAHAN_GALAT" | "BATAS_TAHAN" | "BATAS_TAHAN_GALAT";
  /** Hanya ID & kode (tanpa PII, tanpa nominal per orang). */
  readonly grupId: string;
  readonly hasil?: string;
  readonly keterangan?: string;
}

const kelasGalat = (e: unknown) => (e instanceof Error ? e.name : "GalatLain");

export interface OpsiLepasTahan {
  readonly repo: RepoLepasTahan;
  readonly stok: PortStokCutoff;
  readonly harga: PortHargaCutoff;
  readonly sekarang?: () => Date;
  readonly batasPercobaan?: number;
  readonly catat?: (p: PeristiwaTahanan) => void;
}

async function prosesSatu(
  o: OpsiLepasTahan,
  p: {
    readonly id: string;
    readonly grupId: string;
    readonly gudangId: string;
    readonly cutOffPada: Date;
  },
  sekarang: () => Date,
): Promise<HasilLepasTahan | { readonly jenis: "DITUNDA" | "GAGAL" }> {
  const awal = await o.repo.evaluasi(p.grupId);
  if (awal.jenis !== "BUTUH_EKSTERNAL") {
    return o.repo.terapkan({ permintaanId: p.id, grupId: p.grupId, sekarang: sekarang() });
  }
  const tunda = async (hasil: string) => {
    const r = await o.repo.tunda({
      permintaanId: p.id,
      hasil,
      batas: o.batasPercobaan ?? BATAS_PERCOBAAN_LEPAS_TAHAN,
      jedaMs: JEDA_MS,
      sekarang: sekarang(),
    });
    return { jenis: r.gagal ? ("GAGAL" as const) : ("DITUNDA" as const) };
  };
  const stok = await o.stok({
    grupId: p.grupId,
    gudangId: p.gudangId,
    kebutuhan: awal.kebutuhanStok,
    cutOffPada: p.cutOffPada,
    sekarang: sekarang(),
  });
  if (stok === "SEMENTARA") return tunda("STOK_SEMENTARA");
  const harga = await o.harga({
    gudangId: p.gudangId,
    satuanJualIds: awal.satuanJualIds,
    sekarang: sekarang(),
  });
  // T-055: galat sementara port harga → ditunda (dicoba lagi ≈ 1 menit, dihitung ke batas percobaan
  // permintaan seperti STOK_SEMENTARA), bukan TIDAK_LOLOS karena harga dianggap tidak tersedia.
  if (harga.harga === "SEMENTARA") return tunda("HARGA_SEMENTARA");
  const h = await o.repo.terapkan({
    permintaanId: p.id,
    grupId: p.grupId,
    eksternal: { stok, harga: harga.harga, ppnFaktor: harga.ppnFaktor },
    sekarang: sekarang(),
  });
  // Data luar tidak lagi mencakup kebutuhan (data berubah sejak dibaca) → putaran berikutnya.
  return h.jenis === "BUTUH_EKSTERNAL" ? tunda("BUTUH_EKSTERNAL") : h;
}

/** Satu putaran job `grup-lepas-tahan` (cron tiap menit). */
export async function jalankanLepasTahan(
  o: OpsiLepasTahan,
): Promise<Readonly<Partial<Record<string, number>>>> {
  const sekarang = o.sekarang ?? (() => new Date());
  const catat = o.catat ?? (() => undefined);
  const hitung: Partial<Record<string, number>> = {};
  for (const p of await o.repo.permintaanSiap(sekarang(), BATAS_PER_PUTARAN)) {
    let jenis: string;
    try {
      const h = await prosesSatu(o, p, sekarang);
      jenis = h.jenis;
      catat({
        kode: "LEPAS_TAHAN",
        grupId: p.grupId,
        hasil: h.jenis === "TIDAK_LOLOS" ? `TIDAK_LOLOS:${h.hasil}` : h.jenis,
      });
    } catch (e) {
      // Galat satu permintaan tidak menghentikan yang lain; transaksinya sudah rollback. Galat berulang
      // dihitung sebagai percobaan agar permintaan tidak macet selamanya.
      jenis = "GALAT";
      catat({ kode: "LEPAS_TAHAN_GALAT", grupId: p.grupId, keterangan: kelasGalat(e) });
      try {
        await o.repo.tunda({
          permintaanId: p.id,
          hasil: "GALAT",
          batas: o.batasPercobaan ?? BATAS_PERCOBAAN_LEPAS_TAHAN,
          jedaMs: JEDA_MS,
          sekarang: sekarang(),
        });
      } catch (e2) {
        catat({ kode: "LEPAS_TAHAN_GALAT", grupId: p.grupId, keterangan: kelasGalat(e2) });
      }
    }
    hitung[jenis] = (hitung[jenis] ?? 0) + 1;
  }
  return hitung;
}

export interface OpsiBatasTahan {
  readonly repo: RepoBatasTahan;
  readonly sekarang?: () => Date;
  readonly batas?: number;
  readonly catat?: (p: PeristiwaTahanan) => void;
}

/** Satu putaran J-10 `grup-ditahan-batas`: grup DITAHAN lewat batas tahan → BATAL + refund (G8). */
export async function jalankanBatasTahan(
  o: OpsiBatasTahan,
): Promise<Readonly<Partial<Record<HasilBatalDitahan["jenis"] | "GALAT", number>>>> {
  const sekarang = o.sekarang ?? (() => new Date());
  const catat = o.catat ?? (() => undefined);
  const hitung: Partial<Record<HasilBatalDitahan["jenis"] | "GALAT", number>> = {};
  for (const grupId of await o.repo.grupLewatBatas(sekarang(), o.batas ?? 100)) {
    let jenis: HasilBatalDitahan["jenis"] | "GALAT";
    try {
      jenis = (await o.repo.batalkan(grupId, sekarang())).jenis;
      catat({ kode: "BATAS_TAHAN", grupId, hasil: jenis });
    } catch (e) {
      jenis = "GALAT";
      catat({ kode: "BATAS_TAHAN_GALAT", grupId, keterangan: kelasGalat(e) });
    }
    hitung[jenis] = (hitung[jenis] ?? 0) + 1;
  }
  return hitung;
}
