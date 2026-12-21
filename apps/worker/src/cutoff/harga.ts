// Port harga cut-off J-05 (T-023, engine-harga §5.4): harga sel per level + modal TERKINI per satuan
// jual dari engine harga atas snapshot katalog yang SAMA dengan kartu/detail (PG-6, `susunKatalog`).
// Modal kosong/kedaluwarsa (P-10) atau satuan tidak tayang → modal null → grup DITAHAN
// `HARGA_TIDAK_TERSEDIA` bila baris itu mendapat alokasi (gagal tertutup, tidak menjual di bawah modal).
// Kesegaran modal (T-023b, TEMUAN T-044 #1): batas diturunkan dari `sumber` + `maksUmurDataMenit` lewat
// `batasUsiaModalP10` — sumber yang SAMA dengan checkout (apps/api server.ts) — lalu diperiksa dengan
// `cekKesegaranModal`. Tidak bergantung pada `konfigurasiHarga.batasUsiaModalMenit` (bawaan null); bila
// keduanya terisi, dipakai yang lebih ketat. Konfigurasi P-10 tidak sah → setiap panggilan `harga: null`.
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
  type PortHargaCutoff,
  type RepoKatalog,
  type SnapshotKatalog,
  type StokKatalog,
} from "@nekat/domain";
import { isRupiah, type NamaSumberInventory } from "@nekat/shared";

export interface OpsiPortHarga {
  readonly repo: RepoKatalog;
  readonly snapshot: PembacaSnapshotInventori;
  readonly sumber: NamaSumberInventory;
  readonly konfigurasiHarga: KonfigurasiHarga;
  /** P-10 (INVENTORY_MAKS_UMUR_DATA_MENIT). */
  readonly maksUmurDataMenit: number;
  /**
   * Umur cache snapshot per gudang (ms; bawaan 30 dtk ≈ satu putaran cron). Banyak grup satu gudang dalam
   * satu putaran memakai satu penyusunan katalog. 0 = tanpa cache. Galat tidak di-cache.
   */
  readonly cacheMs?: number;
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
  const cache = new Map<string, { sampai: number; janji: Promise<SnapshotKatalog> }>();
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
  const ambil = (gudangId: string, sekarang: Date): Promise<SnapshotKatalog> => {
    const kini = sekarang.getTime();
    const ada = cache.get(gudangId);
    if (ada && ada.sampai > kini) return ada.janji;
    const janji = susun(gudangId, sekarang);
    if (cacheMs > 0) {
      cache.set(gudangId, { sampai: kini + cacheMs, janji });
      janji.catch(() => {
        if (cache.get(gudangId)?.janji === janji) cache.delete(gudangId);
      });
    }
    return janji;
  };
  return async ({ gudangId, satuanJualIds, sekarang }) => {
    const ppnFaktor = o.konfigurasiHarga.ppnFaktor;
    // P-10 tidak sah (mode non-local) → gagal tertutup: grup DITAHAN HARGA_TIDAK_TERSEDIA.
    if (batasModal === undefined) return { harga: null, ppnFaktor };
    try {
      const snapshot = await ambil(gudangId, sekarang);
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
    } catch {
      // Sumber gagal → null: grup DITAHAN HARGA_TIDAK_TERSEDIA (bila ada unit teralokasi).
      return { harga: null, ppnFaktor };
    }
  };
}
