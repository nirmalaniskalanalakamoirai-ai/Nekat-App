// J-04 batas terbit tagihan (K-39, T-069). Spesifikasi: docs/spec/T-010-notifikasi-job.md §4.2–§4.3 J-04.
//
// Tiap menit (antrean `singleton`): sapu grup DIBUKA/AKTIF tanpa tagihan dengan `batas − 5 mnt ≤ sekarang <
// cut_off` (batas = cut_off − TTL, A-04):
//   1. Sebelum batas → WA-06c ke akun berbarang belum Siap (sekali per akun; CK-12 dilindungi tidak diperingatkan).
//   2. Pada/sesudah batas → lease `job_run(terbit-otomatis:{grup}:{slot})` lalu `LayananCheckout.terbitkanOtomatis`
//      (paket `@nekat/aplikasi`, transaksi penerbitan yang SAMA dengan tombol host): keluarkan yang belum Siap
//      (WA-06d), host pengganti N-06, terbit otomatis (WA-04/04c) atau BATAL (WA-08b) + alert N-07.
// Idempoten: status grup = checkpoint (TAGIHAN_TERBIT / BATAL), tagihan unik per peserta, kunci outbox tetap.
// Log hanya kode & ID (tanpa PII/nominal).
import type { HasilTerbitOtomatis, OpsiTerbitOtomatis } from "@nekat/aplikasi";
import type { RepoJobTerbitOtomatis } from "@nekat/db";
import { jamWibAlert, kunciJobTerbitOtomatis, type PencatatAlert } from "@nekat/domain";

/** Antrean pg-boss J-04 (T-010 §4.2). */
export const ANTREAN_BATAS_TERBIT = "grup-batas-terbit";

/** Lease per grup (T-010 §4.1: lease 5 menit; satu run ≤ 60 dtk retry per grup, N-07). */
export const LEASE_TERBIT_OTOMATIS_MS = 5 * 60_000;

/** `job_terlambat_detik > 300` → alert JOB_TERLAMBAT (T-010 §4.3 J-01, dipakai sama untuk J-04). */
export const AMBANG_TERLAMBAT_MS = 300_000;

export type PeristiwaJ04 =
  | { readonly kode: "J04_TTL_KOSONG" }
  | { readonly kode: "J04_PERINGATAN"; readonly grupId: string; readonly akun: number }
  | {
      readonly kode: "J04_HASIL";
      readonly grupId: string;
      readonly hasil: HasilTerbitOtomatis["jenis"];
      readonly keterangan: string;
    }
  | { readonly kode: "J04_DIPEGANG"; readonly grupId: string }
  | { readonly kode: "J04_GALAT"; readonly grupId: string; readonly keterangan: string };

export interface DepsBatasTerbit {
  readonly repo: RepoJobTerbitOtomatis;
  readonly checkout: {
    terbitkanOtomatis(
      grupId: string,
      slotId: string,
      o?: OpsiTerbitOtomatis,
    ): Promise<HasilTerbitOtomatis>;
  };
  readonly pemegang: string;
  readonly alert: PencatatAlert;
  readonly jam?: () => Date;
  readonly catat?: (p: PeristiwaJ04) => void;
  readonly opsiTerbit?: OpsiTerbitOtomatis;
}

export interface RingkasanBatasTerbit {
  readonly grup: number;
  readonly peringatan: number;
  readonly terbit: number;
  readonly batal: number;
  readonly dilewati: number;
  readonly galat: number;
}

/** DILEWATI yang berarti keadaan final bagi kunci (grup, slot) ini → lease SELESAI. */
const SEBAB_FINAL = new Set([
  "SUDAH_TERBIT",
  "BUKAN_PENGUMPULAN",
  "GRUP_TIDAK_ADA",
  "LEWAT_CUTOFF",
  "SLOT_BERUBAH",
  "GRUP_TUTUP",
  "SLOT_DITUTUP",
  "MELEWATI_BATAS_TERBIT",
  "TAGIHAN_SUDAH_TERBIT",
]);

const ketHasil = (h: HasilTerbitOtomatis): string =>
  h.jenis === "TERBIT"
    ? `dikeluarkan=${String(h.dikeluarkan)} dialihkan=${String(h.dialihkanO08)} percobaan=${String(h.percobaan)}`
    : h.jenis === "BATAL"
      ? `alasan=${h.alasan} galat=${h.kodeGalat ?? "-"} dikeluarkan=${String(h.dikeluarkan)}`
      : `sebab=${h.sebab}`;

export async function jalankanBatasTerbit(d: DepsBatasTerbit): Promise<RingkasanBatasTerbit> {
  const jam = d.jam ?? (() => new Date());
  const catat = d.catat ?? (() => undefined);
  const r = { grup: 0, peringatan: 0, terbit: 0, batal: 0, dilewati: 0, galat: 0 };
  const k = await d.repo.konteks();
  if (k.ttlMenit === null) {
    // TTL kosong: batas tidak diketahui; penerbitan juga mustahil (KONFIGURASI_BELUM_SIAP). Gagal tertutup:
    // J-04 tidak mengeluarkan siapa pun; grup ditangani cut-off (G9).
    catat({ kode: "J04_TTL_KOSONG" });
    return r;
  }
  const daftar = await d.repo.daftarJatuhTempo(jam(), k.ttlMenit);
  for (const g of daftar) {
    r.grup++;
    const sekarang = jam();
    if (sekarang.getTime() < g.batas.getTime()) {
      try {
        const n = await d.repo.kirimPeringatan(g.grupId, sekarang);
        r.peringatan += n;
        if (n > 0) catat({ kode: "J04_PERINGATAN", grupId: g.grupId, akun: n });
      } catch (e) {
        r.galat++;
        catat({ kode: "J04_GALAT", grupId: g.grupId, keterangan: (e as Error).name });
      }
      continue;
    }
    const kunci = kunciJobTerbitOtomatis(g.grupId, g.slotId);
    if (!(await d.repo.ambilLease(kunci, d.pemegang, sekarang, LEASE_TERBIT_OTOMATIS_MS))) {
      r.dilewati++;
      catat({ kode: "J04_DIPEGANG", grupId: g.grupId });
      continue;
    }
    let final = false;
    try {
      if (sekarang.getTime() - g.batas.getTime() > AMBANG_TERLAMBAT_MS) {
        await d.alert({
          kode: "JOB_TERLAMBAT",
          refJenis: "grup",
          ref: g.grupId,
          jendela: jamWibAlert(sekarang),
          data: {
            job: ANTREAN_BATAS_TERBIT,
            terlambatDetik: Math.floor((sekarang.getTime() - g.batas.getTime()) / 1000),
          },
        });
      }
      const h = await d.checkout.terbitkanOtomatis(g.grupId, g.slotId, d.opsiTerbit);
      catat({ kode: "J04_HASIL", grupId: g.grupId, hasil: h.jenis, keterangan: ketHasil(h) });
      if (h.jenis === "TERBIT") {
        r.terbit++;
        final = true;
      } else if (h.jenis === "BATAL") {
        r.batal++;
        final = true;
        if (h.alasan === "TERBIT_OTOMATIS_GAGAL") {
          // N-07 / NG-12: alert P1; admin melihat daftar grup batal. Tidak ada retry lintas run.
          await d.alert({
            kode: "TERBIT_OTOMATIS_GAGAL",
            refJenis: "grup",
            ref: g.grupId,
            jendela: jamWibAlert(jam()),
            data: { kodeGalat: h.kodeGalat, percobaan: h.percobaan },
          });
        }
      } else {
        r.dilewati++;
        final = SEBAB_FINAL.has(h.sebab);
      }
    } catch (e) {
      // BATAL pun gagal ditulis (mis. DB putus): lease dibuka, run berikutnya mengulang dari awal.
      r.galat++;
      catat({ kode: "J04_GALAT", grupId: g.grupId, keterangan: (e as Error).name });
    } finally {
      await d.repo.akhiriLease(kunci, d.pemegang, jam(), final ? "SELESAI" : "BUKA");
    }
  }
  return r;
}
