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
import { InventoryError, type NamaSumberInventory } from "@nekat/shared";
import { galatSementara } from "./galat-sementara.js";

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
 * T-055: batas putaran berturut-turut (sejak kemajuan terakhir) dengan harga cut-off SEMENTARA (galat DB
 * sementara di port harga) sebelum grup DITAHAN HARGA_TIDAK_TERSEDIA + tinjauan `HARGA_SEMENTARA_BERULANG`.
 * Konstanta teknis (bukan angka bisnis): cron tiap menit → ±30 menit gangguan DB sebelum eskalasi. Lebih
 * longgar dari BATAS_PERCOBAAN_GAGAL karena galat sementara bukan cacat data grup.
 */
export const BATAS_PERCOBAAN_HARGA_SEMENTARA = 30;

/** Toleransi jam: `dataPada` di masa depan lebih dari ini dianggap tidak sah (SEMENTARA). */
const TOLERANSI_JAM_MS = 60_000;

export type JenisHasilGrup = HasilTerapkanCutoff["jenis"] | "GALAT";

export interface PeristiwaCutoff {
  readonly kode:
    | "CUTOFF_TERLAMBAT"
    | "CUTOFF_GRUP"
    | "CUTOFF_GALAT"
    | "CUTOFF_LEASE_HILANG"
    | "CUTOFF_SLOT_DITUTUP"
    /** T-055: port harga SEMENTARA (tiap kejadian; `keterangan` = kode galat, mis. SQLSTATE). */
    | "CUTOFF_HARGA_SEMENTARA"
    /** T-055: batas `BATAS_PERCOBAAN_HARGA_SEMENTARA` tercapai → grup DITAHAN (alert operasional). */
    | "CUTOFF_HARGA_SEMENTARA_DITAHAN";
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
  /** Batas putaran harga SEMENTARA sebelum DITAHAN (bawaan `BATAS_PERCOBAAN_HARGA_SEMENTARA`). */
  readonly batasHargaSementara?: number;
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
  slot: { readonly id: string; readonly cutOffPada: Date },
  sekarang: () => Date,
  batasGagal: number,
  catat: (p: PeristiwaCutoff) => void,
): Promise<HasilTerapkanCutoff> {
  const cutOffPada = slot.cutOffPada;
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
  // T-055: galat sementara port harga (DB sibuk/putus, `SQLSTATE_SEMENTARA`) → tanpa transaksi, diulang
  // putaran berikutnya (bukan langsung DITAHAN HARGA_TIDAK_TERSEDIA). Setiap kejadian dicatat dengan kode
  // galatnya; hitungan TERPISAH (jenis HARGA_SEMENTARA, batas `BATAS_PERCOBAAN_HARGA_SEMENTARA`) agar tidak
  // berulang tanpa akhir: batas tercapai → DITAHAN HARGA_TIDAK_TERSEDIA + tinjauan HARGA_SEMENTARA_BERULANG.
  // Harga yang memang tidak ada tetap gagal tertutup (`harga: null`).
  if (harga.harga === "SEMENTARA") {
    const kelas = harga.galat ?? "TIDAK_DIKETAHUI";
    catat({ kode: "CUTOFF_HARGA_SEMENTARA", slotId: slot.id, grupId: g.id, keterangan: kelas });
    const r = await o.repo.catatPercobaanGagal({
      grupId: g.id,
      jenis: "HARGA_SEMENTARA",
      kelas,
      batas: o.batasHargaSementara ?? BATAS_PERCOBAAN_HARGA_SEMENTARA,
      sekarang: sekarang(),
    });
    if (!r.ditahan) return { jenis: "BUTUH_EKSTERNAL" };
    catat({
      kode: "CUTOFF_HARGA_SEMENTARA_DITAHAN",
      slotId: slot.id,
      grupId: g.id,
      keterangan: kelas,
    });
    return { jenis: "DITAHAN", alasan: r.ditahan };
  }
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
        jenis = (await prosesGrup(o, g, slot, sekarang, batasGagal, catat)).jenis;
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
  readonly repo: Pick<RepoCutoff, "klaimStokGrupLain"> &
    Partial<Pick<RepoCutoff, "stokLokalDanKlaim">>;
  /**
   * INVENTORY_SOURCE aktif (T-066). `local` → stok bebas = min(konfirmasi, `tersedia` snapshot) − klaim, dengan
   * `tersedia` & klaim dibaca dalam SATU pernyataan (`stokLokalDanKlaim`, wajib ada). `gudang` → konfirmasi
   * Gudang − klaim (CO-06).
   */
  readonly sumberStok: NamaSumberInventory;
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
 * - T-066 mode lokal: picking yang commit di antara konfirmasi dan pembacaan klaim mengurangi `tersedia` DAN
 *   menghapus klaimnya. Karena itu `tersedia` & klaim dibaca ulang dalam satu snapshot dan konfirmasi hanya
 *   menjadi batas atas (min) — termasuk hasil konfirmasi replay yang lebih tua dari snapshot. Paling buruk
 *   alokasi kurang (refund), tidak pernah berlebih.
 */
export function buatPortStokCutoff(o: OpsiPortStok): PortStokCutoff {
  const stokLokalDanKlaim = o.repo.stokLokalDanKlaim?.bind(o.repo);
  if (o.sumberStok === "local" && !stokLokalDanKlaim) {
    throw new Error("buatPortStokCutoff: mode local wajib repo.stokLokalDanKlaim");
  }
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
    if (stokLokalDanKlaim && o.sumberStok === "local") {
      const snap = await stokLokalDanKlaim(grupId, gudangId, [...hasil.keys()]);
      for (const [sku, n] of hasil) {
        const s = snap.get(sku);
        const sisa = Math.min(n, s?.tersedia ?? 0) - (s?.klaim ?? 0);
        hasil.set(sku, Number.isSafeInteger(sisa) && sisa > 0 ? sisa : 0);
      }
      return hasil;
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
