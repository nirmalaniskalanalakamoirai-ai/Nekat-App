// Port harga cut-off J-05 (T-023, engine-harga §5.4): harga sel per level + modal TERKINI per satuan
// jual dari engine harga atas snapshot katalog yang SAMA dengan kartu/detail (PG-6, `susunKatalog`).
// Modal kosong/kedaluwarsa (P-10) atau satuan tidak tayang → modal null → grup DITAHAN
// `HARGA_TIDAK_TERSEDIA` bila baris itu mendapat alokasi (gagal tertutup, tidak menjual di bawah modal).
// Kesegaran modal (T-023b, TEMUAN T-044 #1): batas diturunkan dari `sumber` + `maksUmurDataMenit` lewat
// `batasUsiaModalP10` — sumber yang SAMA dengan checkout (apps/api server.ts) — lalu diperiksa dengan
// `cekKesegaranModal`. Tidak bergantung pada `konfigurasiHarga.batasUsiaModalMenit` (bawaan null); bila
// keduanya terisi, dipakai yang lebih ketat. Konfigurasi P-10 tidak sah → setiap panggilan `harga: null`.
//
// Cache (T-054): snapshot per gudang boleh dipakai ulang HANYA bila sidik versi masukan harga (sku,
// produk, kategori, satuan jual, harga level, modal, timpaan — `PembacaVersiHarga`) untuk SKU yang diminta,
// dibaca SEGAR pada setiap panggilan, sama dengan versi saat snapshot disusun. Dulu cache murni berbasis
// waktu (30 dtk) sehingga cut-off bisa mengunci harga/modal hingga 30 dtk basi: penurunan harga sesaat
// sebelum cut-off tidak sampai ke pembeli, barang yang baru diberi harga → DITAHAN HARGA_TIDAK_TERSEDIA,
// dan kenaikan modal di jendela itu tidak terlihat oleh pagar PG-1 (harga bisa terkunci di bawah modal
// terkini; pemeriksaan USIA modal P-10 tidak menangkapnya karena modal lama masih "segar"). Tanpa
// pembaca versi → tanpa cache (setiap panggilan menyusun ulang).
// INVARIAN: setiap masukan harga baru yang dibaca dari DB/konfigurasi atau bergantung waktu (harga
// terjadwal, jendela promo, PPN dari DB/konfigurasi per K-46, dsb.) WAJIB ikut sidik `PembacaVersiHarga`
// (atau membuat cache tidak dipakai), kalau tidak cache bisa kembali menyajikan harga basi.
// Celah antara port ini dan transaksi cut-off ditutup repo: modal efektif dibaca ulang FOR SHARE di dalam
// kunci (`kunciTransaksiGrup` + `modalCutoffBasi`); beda → BUTUH_EKSTERNAL, diulang putaran berikutnya.
//
// Catatan: pemuatan snapshot sama dengan `LayananKatalog#susun` (apps/api); menyatukan keduanya ke
// satu modul bersama dicatat sebagai utang teknis di spes T-023 §9 (CO-08).
import {
  batasUsiaModalP10,
  cekKesegaranModal,
  kunciModal,
  LEVEL_HARGA,
  pecahBatch,
  susunKatalog,
  type HargaCutoffSatuan,
  type KonfigurasiHarga,
  type ModalKatalog,
  type PembacaSnapshotInventori,
  type PembacaVersiHarga,
  type PortHargaCutoff,
  type RepoKatalog,
  type SnapshotKatalog,
  type StokKatalog,
} from "@nekat/domain";
import { isRupiah, type NamaSumberInventory } from "@nekat/shared";
import { kodeGalatSementara } from "./galat-sementara.js";

export interface OpsiPortHarga {
  readonly repo: RepoKatalog;
  readonly snapshot: PembacaSnapshotInventori;
  readonly sumber: NamaSumberInventory;
  readonly konfigurasiHarga: KonfigurasiHarga;
  /** P-10 (INVENTORY_MAKS_UMUR_DATA_MENIT). */
  readonly maksUmurDataMenit: number;
  /**
   * Sidik versi masukan harga (T-054). Wajib untuk cache: tanpa ini setiap panggilan menyusun ulang.
   */
  readonly versi?: PembacaVersiHarga;
  /**
   * Umur maksimum cache snapshot per gudang (ms; bawaan 30 dtk ≈ satu putaran cron). Banyak grup satu
   * gudang dalam satu putaran memakai satu penyusunan katalog SELAMA versi harga SKU yang diminta tidak
   * berubah (diperiksa tiap panggilan). 0 = tanpa cache. Galat tidak di-cache.
   */
  readonly cacheMs?: number;
}

interface SnapshotBerversi {
  readonly snapshot: SnapshotKatalog;
  /** Versi per SKU yang PASTI tercermin di snapshot (sama sebelum & sesudah penyusunan). */
  readonly versi: ReadonlyMap<string, string>;
}

export function buatPortHargaCutoff(o: OpsiPortHarga): PortHargaCutoff {
  const cacheMs = o.cacheMs ?? 30_000;
  const batasP10 = batasUsiaModalP10(o.sumber, o.maksUmurDataMenit);
  const batasKonfig = o.konfigurasiHarga.batasUsiaModalMenit;
  const batasModal =
    batasP10 === undefined
      ? undefined
      : batasP10 === null
        ? batasKonfig
        : batasKonfig === null
          ? batasP10
          : Math.min(batasP10, batasKonfig);
  const konfigKesegaran: KonfigurasiHarga | null =
    batasModal === undefined || batasModal === null
      ? null
      : { ...o.konfigurasiHarga, batasUsiaModalMenit: batasModal };
  const susun = async (gudangId: string, sekarang: Date): Promise<SnapshotKatalog> => {
    const data = await o.repo.muatData();
    const skuIds = data.sku.map((s) => s.id);
    const stok = new Map<string, StokKatalog>();
    const modal = new Map<string, ModalKatalog>();
    for (const batch of pecahBatch(skuIds)) {
      for (const s of await o.snapshot.stok(batch, gudangId)) {
        if (s.gudangId !== gudangId) continue;
        stok.set(s.skuId, { tersedia: Math.max(0, s.tersedia), dataPada: s.dataPada });
      }
      for (const x of await o.snapshot.modal(batch)) {
        const nilai = x.modalRp !== null && isRupiah(x.modalRp) && x.modalRp > 0 ? x.modalRp : null;
        modal.set(kunciModal(x.skuId, x.jenis), { modal: nilai, dataPada: x.dataPada });
      }
    }
    return susunKatalog({
      data,
      stok,
      modal,
      reservasi: new Map(),
      sumber: o.sumber,
      maksUmurDataMenit: o.maksUmurDataMenit,
      konfigurasiHarga: o.konfigurasiHarga,
      sekarang,
    });
  };
  const versi = o.versi;
  const cache = new Map<string, { sampai: number; janji: Promise<SnapshotBerversi> }>();
  // Versi dibaca sebelum DAN sesudah penyusunan; SKU yang berubah di tengah penyusunan tidak dianggap
  // tercermin (panggilan berikutnya untuk SKU itu menyusun ulang).
  const susunBerversi = async (
    pv: PembacaVersiHarga,
    gudangId: string,
    sekarang: Date,
  ): Promise<SnapshotBerversi> => {
    const sebelum = await pv.versiPerSku(null);
    const snapshot = await susun(gudangId, sekarang);
    const sesudah = await pv.versiPerSku(null);
    const tetap = new Map<string, string>();
    for (const [sku, v] of sesudah) if (sebelum.get(sku) === v) tetap.set(sku, v);
    return { snapshot, versi: tetap };
  };
  /** Snapshot cache masih sama dengan DB saat ini untuk satuan yang diminta? */
  const masihSama = (
    e: SnapshotBerversi,
    kini: ReadonlyMap<string, string>,
    satuanJualIds: readonly string[],
  ): boolean => {
    for (const [sku, v] of kini) if (e.versi.get(sku) !== v) return false;
    // Satuan yang ada di snapshot tetapi SKU-nya tidak lagi ditemukan → anggap berubah.
    for (const id of satuanJualIds) {
      const sku = e.snapshot.satuanPerId.get(id)?.satuan.skuId;
      if (sku !== undefined && !kini.has(sku)) return false;
    }
    return true;
  };
  const ambil = async (
    gudangId: string,
    satuanJualIds: readonly string[],
    sekarang: Date,
  ): Promise<SnapshotKatalog> => {
    if (!versi || cacheMs <= 0) return susun(gudangId, sekarang);
    // Versi TERKINI dibaca pada setiap panggilan (murah: hanya SKU yang diminta).
    const kini = await versi.versiPerSku(satuanJualIds);
    const t = sekarang.getTime();
    const ada = cache.get(gudangId);
    if (ada && ada.sampai > t) {
      const e = await ada.janji.catch(() => null);
      if (e && masihSama(e, kini, satuanJualIds)) return e.snapshot;
    }
    const janji = susunBerversi(versi, gudangId, sekarang);
    cache.set(gudangId, { sampai: t + cacheMs, janji });
    janji.catch(() => {
      if (cache.get(gudangId)?.janji === janji) cache.delete(gudangId);
    });
    // Disusun SETELAH `kini` dibaca → tidak lebih tua dari awal panggilan (sama dengan tanpa cache).
    return (await janji).snapshot;
  };
  return async ({ gudangId, satuanJualIds, sekarang }) => {
    const ppnFaktor = o.konfigurasiHarga.ppnFaktor;
    // P-10 tidak sah (mode non-local) → gagal tertutup: grup DITAHAN HARGA_TIDAK_TERSEDIA.
    if (batasModal === undefined) return { harga: null, ppnFaktor };
    try {
      const snapshot = await ambil(gudangId, satuanJualIds, sekarang);
      const harga = new Map<string, HargaCutoffSatuan>();
      for (const id of satuanJualIds) {
        const t = snapshot.satuanPerId.get(id)?.tabel;
        if (!t?.tayang) {
          harga.set(id, { modalRp: null, hargaPerLevel: {} });
          continue;
        }
        // Modal lebih tua dari P-10 / waktu data kosong / di masa depan → modal null (H14).
        if (konfigKesegaran && cekKesegaranModal(t, konfigKesegaran, sekarang).length > 0) {
          harga.set(id, { modalRp: null, hargaPerLevel: {} });
          continue;
        }
        const hargaPerLevel: Record<string, number | null> = {};
        for (const level of LEVEL_HARGA) {
          const sel = t.sel[level];
          hargaPerLevel[level] = sel.valid && sel.aktif ? sel.harga : null;
        }
        harga.set(id, { modalRp: t.modal, hargaPerLevel });
      }
      return { harga, ppnFaktor };
    } catch (e) {
      // T-055: galat sementara (SQLSTATE/jaringan, `galatSementara` — klasifikasi SAMA dengan job J-05) →
      // SEMENTARA: diulang putaran berikutnya. Galat lain → null (gagal tertutup): grup DITAHAN
      // HARGA_TIDAK_TERSEDIA (bila ada unit teralokasi).
      const kode = kodeGalatSementara(e);
      if (kode !== null) return { harga: "SEMENTARA", ppnFaktor, galat: kode };
      return { harga: null, ppnFaktor };
    }
  };
}
