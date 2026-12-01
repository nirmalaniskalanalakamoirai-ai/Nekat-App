// Job J-05 `slot-cutoff` (T-023): cut-off per slot, kunci harga final, grup gagal → batal/refund,
// selisih & refund alokasi → saldo. Spesifikasi: docs/spec/T-023-cutoff-grup.md; T-010 §4.3 J-05;
// group-order.md §6.
//
// Alur per slot jatuh tempo: ambil lease `job_run(cutoff:{slot_id})` → per grup (urut id):
//   evaluasi tanpa kunci → (bila perlu) InventorySource & harga cut-off DI LUAR transaksi →
//   SATU transaksi berkunci yang membaca ulang & mengevaluasi ulang lalu menerapkan efek
//   → perpanjang lease (heartbeat) → setelah semua grup final: tutup slot + job_run SELESAI.
// Efek ganda (job ganda, dua worker, lease diambil alih) dicegah status grup sebagai checkpoint +
// kunci unik ledger/outbox, bukan oleh lease.
import {
  kunciJobCutoff,
  kunciKonfirmasiStokCutoff,
  LEASE_CUTOFF_MS,
  MAKS_GRUP_PER_PUTARAN,
  type HasilTerapkanCutoff,
  type InventorySource,
  type PortHargaCutoff,
  type PortStokCutoff,
  type RepoCutoff,
} from "@nekat/domain";
import { InventoryError } from "@nekat/shared";

/** Batas slot per putaran (sisanya putaran berikutnya, cron tiap menit). */
export const BATAS_SLOT_PER_PUTARAN = 50;
/** Run pertama > 2 menit setelah cut-off → peringatan `CUTOFF_TERLAMBAT` (T-010 J-05). */
const AMBANG_TERLAMBAT_MS = 2 * 60_000;

export type JenisHasilGrup = HasilTerapkanCutoff["jenis"] | "GALAT";

export interface PeristiwaCutoff {
  readonly kode:
    | "CUTOFF_TERLAMBAT"
    | "CUTOFF_GRUP"
    | "CUTOFF_GALAT"
    | "CUTOFF_LEASE_HILANG"
    | "CUTOFF_SLOT_DITUTUP";
  /** Hanya ID & kode (tanpa PII, tanpa nominal per orang). */
  readonly slotId: string;
  readonly grupId?: string;
  readonly hasil?: JenisHasilGrup;
  readonly keterangan?: string;
}

export interface OpsiCutoff {
  readonly repo: RepoCutoff;
  readonly stok: PortStokCutoff;
  readonly harga: PortHargaCutoff;
  /** Identitas worker pemegang lease (unik per proses). */
  readonly pemegang: string;
  readonly sekarang?: () => Date;
  readonly leaseMs?: number;
  readonly batasSlot?: number;
  readonly batasGrup?: number;
  readonly catat?: (p: PeristiwaCutoff) => void;
}

export interface HasilPutaranCutoff {
  readonly slotDiproses: number;
  readonly slotDitutup: number;
  /** Slot yang lease-nya dipegang worker lain. */
  readonly slotDilewati: number;
  readonly grup: Readonly<Partial<Record<JenisHasilGrup, number>>>;
}

/** Nama kelas galat saja (pesan bisa memuat data). */
const kelasGalat = (e: unknown) => (e instanceof Error ? e.name : "GalatLain");

async function prosesGrup(
  o: OpsiCutoff,
  g: { readonly id: string; readonly gudangId: string },
  sekarang: () => Date,
): Promise<HasilTerapkanCutoff> {
  const awal = await o.repo.evaluasi(g.id, sekarang());
  if (awal.jenis !== "BUTUH_EKSTERNAL") {
    return o.repo.terapkan({ grupId: g.id, sekarang: sekarang() });
  }
  // Data luar DI LUAR transaksi (tidak ada HTTP sambil memegang kunci).
  const stok = await o.stok({ grupId: g.id, gudangId: g.gudangId, kebutuhan: awal.kebutuhanStok });
  const harga = await o.harga({
    gudangId: g.gudangId,
    satuanJualIds: awal.satuanJualIds,
    sekarang: sekarang(),
  });
  return o.repo.terapkan({
    grupId: g.id,
    eksternal: { stok, harga: harga.harga, ppnFaktor: harga.ppnFaktor },
    sekarang: sekarang(),
  });
}

/** Satu putaran J-05 (cron tiap menit). */
export async function jalankanCutoff(o: OpsiCutoff): Promise<HasilPutaranCutoff> {
  const sekarang = o.sekarang ?? (() => new Date());
  const leaseMs = o.leaseMs ?? LEASE_CUTOFF_MS;
  const batasGrup = o.batasGrup ?? MAKS_GRUP_PER_PUTARAN;
  const catat = o.catat ?? (() => undefined);
  const hitung: Partial<Record<JenisHasilGrup, number>> = {};
  let slotDiproses = 0;
  let slotDitutup = 0;
  let slotDilewati = 0;

  for (const slot of await o.repo.slotJatuhTempo(
    sekarang(),
    o.batasSlot ?? BATAS_SLOT_PER_PUTARAN,
  )) {
    const kunci = kunciJobCutoff(slot.id);
    if (!(await o.repo.ambilLease(kunci, o.pemegang, sekarang(), leaseMs))) {
      slotDilewati++;
      continue;
    }
    slotDiproses++;
    if (sekarang().getTime() - slot.cutOffPada.getTime() > AMBANG_TERLAMBAT_MS) {
      catat({ kode: "CUTOFF_TERLAMBAT", slotId: slot.id });
    }
    const grup = await o.repo.daftarGrup(slot.id, batasGrup);
    let leaseHilang = false;
    for (const g of grup) {
      let jenis: JenisHasilGrup;
      try {
        jenis = (await prosesGrup(o, g, sekarang)).jenis;
      } catch (e) {
        // Satu grup gagal tidak menghentikan grup lain; transaksi grup itu sudah rollback.
        jenis = "GALAT";
        catat({ kode: "CUTOFF_GALAT", slotId: slot.id, grupId: g.id, keterangan: kelasGalat(e) });
      }
      hitung[jenis] = (hitung[jenis] ?? 0) + 1;
      catat({ kode: "CUTOFF_GRUP", slotId: slot.id, grupId: g.id, hasil: jenis });
      // Heartbeat: perpanjang lease; hilang (diambil alih) → berhenti, worker lain melanjutkan.
      if (!(await o.repo.ambilLease(kunci, o.pemegang, sekarang(), leaseMs))) {
        leaseHilang = true;
        catat({ kode: "CUTOFF_LEASE_HILANG", slotId: slot.id });
        break;
      }
    }
    if (leaseHilang || grup.length >= batasGrup) continue;
    // Ditutup hanya bila tidak ada grup yang masih ditangani (diperiksa ulang di dalam kunci).
    if (await o.repo.tutupSlot(slot.id, kunci, o.pemegang, sekarang())) {
      slotDitutup++;
      catat({ kode: "CUTOFF_SLOT_DITUTUP", slotId: slot.id });
    }
  }
  return { slotDiproses, slotDitutup, slotDilewati, grup: hitung };
}

export interface OpsiPortStok {
  readonly inventory: Pick<InventorySource, "konfirmasiStok">;
  readonly repo: Pick<RepoCutoff, "klaimStokGrupLain">;
  /** Percobaan per SKU untuk galat yang boleh diulang (T-009 §4: retry lalu DITAHAN). */
  readonly percobaan?: number;
  readonly tidur?: (ms: number) => Promise<void>;
}

/**
 * PortStokCutoff dengan InventorySource (F-20: stok cabang penerima). Gagal permanen / habis retry /
 * jawaban tidak cocok → null (grup DITAHAN `STOK_TIDAK_TERKONFIRMASI`). Klaim grup lain dikurangkan
 * (CO-06), tidak pernah di bawah 0.
 */
export function buatPortStokCutoff(o: OpsiPortStok): PortStokCutoff {
  const percobaan = Math.max(1, o.percobaan ?? 3);
  const tidur = o.tidur ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  return async ({ grupId, gudangId, kebutuhan }) => {
    const hasil = new Map<string, number>();
    for (const k of kebutuhan) {
      let tersedia: number | null = null;
      for (let i = 0; i < percobaan && tersedia === null; i++) {
        try {
          const r = await o.inventory.konfirmasiStok({
            grupId,
            skuId: k.skuId,
            lokasiId: gudangId,
            qtyDibutuhkan: k.qtySatuanDasar,
            kunciIdempotensi: kunciKonfirmasiStokCutoff(grupId, kebutuhan, k.skuId),
          });
          if (r.grupId !== grupId || r.skuId !== k.skuId) return null;
          tersedia = r.qtyTersedia;
        } catch (e) {
          if (e instanceof InventoryError && !e.bolehRetry) return null;
          if (i + 1 < percobaan) await tidur(1_000 * 2 ** i);
        }
      }
      if (tersedia === null) return null;
      hasil.set(k.skuId, tersedia);
    }
    const klaim = await o.repo.klaimStokGrupLain(grupId, gudangId, [...hasil.keys()]);
    for (const [sku, n] of hasil) {
      const sisa = n - (klaim.get(sku) ?? 0);
      // NaN (angka di luar batas aman) / negatif → 0: lebih baik refund daripada menjual stok ganda.
      hasil.set(sku, Number.isSafeInteger(sisa) && sisa > 0 ? sisa : 0);
    }
    return hasil;
  };
}
