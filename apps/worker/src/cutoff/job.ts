// Job J-05 `slot-cutoff` (T-023): cut-off per slot, kunci harga final, grup gagal → batal/refund,
// selisih & refund alokasi → saldo. Spesifikasi: docs/spec/T-023-cutoff-grup.md; T-010 §4.3 J-05;
// group-order.md §6.
//
// Alur per slot jatuh tempo: ambil lease `job_run(cutoff:{slot_id})` → per grup (urut id, mulai setelah
// kursor `job_run.cursor`): evaluasi tanpa kunci → (bila perlu) InventorySource & harga cut-off DI LUAR
// transaksi → SATU transaksi berkunci yang membaca ulang & mengevaluasi ulang lalu menerapkan efek
// → perpanjang lease (heartbeat) → simpan kursor → setelah semua grup final: tutup slot + job_run SELESAI.
// Efek ganda (job ganda, dua worker, lease diambil alih) dicegah status grup sebagai checkpoint +
// kunci unik ledger/outbox, bukan oleh lease.
import {
  kunciJobCutoff,
  kunciKonfirmasiStokCutoff,
  LEASE_CUTOFF_MS,
  MAKS_GRUP_PER_PUTARAN,
  putaranKonfirmasi,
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
/**
 * Percobaan gagal (lintas putaran, cron tiap menit ≈ backoff 60 dtk) sebelum grup DITAHAN:
 * konfirmasi stok sementara gagal (T-009 §4: 5×) dan galat berulang (audit T-023 butir 7).
 */
export const BATAS_PERCOBAAN_GAGAL = 5;

/**
 * SQLSTATE sementara (balapan/beban, bukan cacat data): tidak dihitung ke batas percobaan.
 * 40001 serialisasi, 40P01 deadlock, 55P03 lock_timeout, 57014 statement_timeout, 57P01/08xxx koneksi.
 */
const SQLSTATE_SEMENTARA = /^(40001|40P01|55P03|57014|57P0[1-3]|08\w{3})$/;
/** Galat jaringan tanpa SQLSTATE (driver pg / Node): juga sementara (putaran 2 N4). */
const KODE_JARINGAN =
  /^(ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE|EHOSTUNREACH|ENETUNREACH|EAI_AGAIN)$/;
const PESAN_JARINGAN =
  /connection terminated|connection ended|timeout exceeded when trying to connect/i;
/** Toleransi jam: `dataPada` di masa depan lebih dari ini dianggap tidak sah (SEMENTARA). */
const TOLERANSI_JAM_MS = 60_000;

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
  readonly batasPercobaanGagal?: number;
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

/**
 * Galat sementara (balapan/beban DB atau jaringan) di rantai `cause` (drizzle membungkus galat pg):
 * tidak dihitung ke batas percobaan karena bukan cacat data grup.
 */
function galatSementara(e: unknown): boolean {
  let x: unknown = e;
  for (let i = 0; i < 5 && x instanceof Error; i++) {
    const kode = (x as Error & { code?: unknown }).code;
    if (typeof kode === "string" && (SQLSTATE_SEMENTARA.test(kode) || KODE_JARINGAN.test(kode))) {
      return true;
    }
    if (PESAN_JARINGAN.test(x.message)) return true;
    x = x.cause;
  }
  return false;
}

async function prosesGrup(
  o: OpsiCutoff,
  g: { readonly id: string; readonly gudangId: string },
  cutOffPada: Date,
  sekarang: () => Date,
  batasGagal: number,
): Promise<HasilTerapkanCutoff> {
  const awal = await o.repo.evaluasi(g.id, sekarang());
  if (awal.jenis !== "BUTUH_EKSTERNAL") {
    return o.repo.terapkan({ grupId: g.id, sekarang: sekarang() });
  }
  // Data luar DI LUAR transaksi (tidak ada HTTP sambil memegang kunci).
  const stok = await o.stok({
    grupId: g.id,
    gudangId: g.gudangId,
    kebutuhan: awal.kebutuhanStok,
    cutOffPada,
    sekarang: sekarang(),
  });
  if (stok === "SEMENTARA") {
    // T-009 §4: diulang putaran berikutnya; setelah batas percobaan → DITAHAN.
    const r = await o.repo.catatPercobaanGagal({
      grupId: g.id,
      jenis: "STOK_SEMENTARA",
      kelas: "STOK_SEMENTARA",
      batas: batasGagal,
      sekarang: sekarang(),
    });
    return r.ditahan ? { jenis: "DITAHAN", alasan: r.ditahan } : { jenis: "BUTUH_EKSTERNAL" };
  }
  const harga = await o.harga({
    gudangId: g.gudangId,
    satuanJualIds: awal.satuanJualIds,
    sekarang: sekarang(),
  });
  const h = await o.repo.terapkan({
    grupId: g.id,
    eksternal: { stok, harga: harga.harga, ppnFaktor: harga.ppnFaktor },
    sekarang: sekarang(),
  });
  if (h.jenis !== "BUTUH_EKSTERNAL") return h;
  // Data luar terus tidak mencakup kebutuhan (data berubah tiap putaran) → ikut batas percobaan.
  const r = await o.repo.catatPercobaanGagal({
    grupId: g.id,
    jenis: "GALAT",
    kelas: "BUTUH_EKSTERNAL",
    batas: batasGagal,
    sekarang: sekarang(),
  });
  return r.ditahan ? { jenis: "DITAHAN", alasan: r.ditahan } : h;
}

/** Satu putaran J-05 (cron tiap menit). */
export async function jalankanCutoff(o: OpsiCutoff): Promise<HasilPutaranCutoff> {
  const sekarang = o.sekarang ?? (() => new Date());
  const leaseMs = o.leaseMs ?? LEASE_CUTOFF_MS;
  const batasGrup = o.batasGrup ?? MAKS_GRUP_PER_PUTARAN;
  const batasGagal = o.batasPercobaanGagal ?? BATAS_PERCOBAAN_GAGAL;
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
    const lease = await o.repo.ambilLease(kunci, o.pemegang, sekarang(), leaseMs);
    if (!lease) {
      slotDilewati++;
      continue;
    }
    slotDiproses++;
    if (sekarang().getTime() - slot.cutOffPada.getTime() > AMBANG_TERLAMBAT_MS) {
      catat({ kode: "CUTOFF_TERLAMBAT", slotId: slot.id });
    }
    // Kursor: lanjut setelah grup terakhir putaran sebelumnya; habis → kembali ke awal.
    let grup = await o.repo.daftarGrup(slot.id, batasGrup, lease.cursor);
    let dariAwal = lease.cursor === null;
    if (grup.length === 0 && !dariAwal) {
      grup = await o.repo.daftarGrup(slot.id, batasGrup, null);
      dariAwal = true;
    }
    let leaseHilang = false;
    for (const g of grup) {
      let jenis: JenisHasilGrup;
      try {
        jenis = (await prosesGrup(o, g, slot.cutOffPada, sekarang, batasGagal)).jenis;
      } catch (e) {
        // Satu grup gagal tidak menghentikan grup lain; transaksi grup itu sudah rollback.
        jenis = "GALAT";
        catat({ kode: "CUTOFF_GALAT", slotId: slot.id, grupId: g.id, keterangan: kelasGalat(e) });
        // Galat berulang yang bukan balapan/beban → setelah batas → DITAHAN + tinjauan (butir 7).
        if (!galatSementara(e)) {
          try {
            const r = await o.repo.catatPercobaanGagal({
              grupId: g.id,
              jenis: "GALAT",
              kelas: kelasGalat(e),
              batas: batasGagal,
              sekarang: sekarang(),
            });
            if (r.ditahan) jenis = "DITAHAN";
          } catch (e2) {
            catat({
              kode: "CUTOFF_GALAT",
              slotId: slot.id,
              grupId: g.id,
              keterangan: kelasGalat(e2),
            });
          }
        }
      }
      // Kemajuan (menunggu J-01 tanpa galat) → hitungan percobaan gagal berturut-turut direset.
      if (jenis === "MENUNGGU_TAGIHAN") {
        try {
          await o.repo.resetPercobaanGagal(g.id);
        } catch (e) {
          catat({ kode: "CUTOFF_GALAT", slotId: slot.id, grupId: g.id, keterangan: kelasGalat(e) });
        }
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
    if (leaseHilang) continue;
    const penuh = grup.length >= batasGrup;
    await o.repo.simpanCursor(kunci, o.pemegang, penuh ? (grup.at(-1)?.id ?? null) : null);
    // Masih ada grup di depan kursor yang belum dilihat putaran ini → jangan tutup dulu.
    if (penuh || !dariAwal) continue;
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
  /**
   * Umur maksimum `dataPada` hasil konfirmasi (P-10, `INVENTORY_MAKS_UMUR_DATA_MENIT`). Hasil lebih tua
   * (mis. replay kunci idempotensi lama) tidak dipakai → SEMENTARA, dicoba putaran berikutnya.
   */
  readonly maksUmurDataMenit: number;
  /** Percobaan per SKU DI DALAM satu putaran untuk galat sementara (bawaan 1; lintas putaran: job). */
  readonly percobaan?: number;
  readonly tidur?: (ms: number) => Promise<void>;
}

/**
 * PortStokCutoff dengan InventorySource (F-20: stok cabang penerima).
 * - Kunci `konfirmasi:{grup}:v{putaran×1000+n}`: berganti tiap menit sejak cut-off, sehingga putaran
 *   berikutnya selalu mengonfirmasi ulang (tidak memakai ulang hasil lama, audit butir 4).
 * - Galat permanen / jawaban tidak cocok → null (DITAHAN `STOK_TIDAK_TERKONFIRMASI`).
 * - Galat sementara / data lebih tua dari batas umur → "SEMENTARA" (T-009 §4: diulang, lalu DITAHAN).
 * - Klaim grup lain dikurangkan (CO-06), tidak pernah di bawah 0.
 */
export function buatPortStokCutoff(o: OpsiPortStok): PortStokCutoff {
  const percobaan = Math.max(1, o.percobaan ?? 1);
  const maksUmurMs = o.maksUmurDataMenit * 60_000;
  const tidur = o.tidur ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  return async ({ grupId, gudangId, kebutuhan, cutOffPada, sekarang }) => {
    const putaran = putaranKonfirmasi(cutOffPada, sekarang);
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
            kunciIdempotensi: kunciKonfirmasiStokCutoff(grupId, kebutuhan, k.skuId, putaran),
          });
          if (r.grupId !== grupId || r.skuId !== k.skuId) return null;
          const umur = sekarang.getTime() - new Date(r.dataPada).getTime();
          // Terlalu tua (replay basi) atau di masa depan (jam sumber salah) → tidak dipakai.
          if (!Number.isFinite(umur) || umur > maksUmurMs || umur < -TOLERANSI_JAM_MS) {
            return "SEMENTARA";
          }
          tersedia = r.qtyTersedia;
        } catch (e) {
          if (e instanceof InventoryError && !e.bolehRetry) return null;
          if (i + 1 < percobaan) await tidur(Math.min(60_000, 1_000 * 2 ** i));
        }
      }
      if (tersedia === null) return "SEMENTARA";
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
