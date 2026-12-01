// Port harga cut-off J-05 (T-023, engine-harga §5.4): harga sel per level + modal TERKINI per satuan
// jual dari engine harga atas snapshot katalog yang SAMA dengan kartu/detail (PG-6, `susunKatalog`).
// Modal kosong/kedaluwarsa (P-10) atau satuan tidak tayang → modal null → grup DITAHAN
// `HARGA_TIDAK_TERSEDIA` bila baris itu mendapat alokasi (gagal tertutup, tidak menjual di bawah modal).
//
// Catatan: pemuatan snapshot sama dengan `LayananKatalog#susun` (apps/api); menyatukan keduanya ke
// satu modul bersama dicatat sebagai utang teknis di spes T-023 §9 (CO-08).
import {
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
}

export function buatPortHargaCutoff(o: OpsiPortHarga): PortHargaCutoff {
  return async ({ gudangId, satuanJualIds, sekarang }) => {
    const ppnFaktor = o.konfigurasiHarga.ppnFaktor;
    try {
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
          const nilai =
            x.modalRp !== null && isRupiah(x.modalRp) && x.modalRp > 0 ? x.modalRp : null;
          modal.set(kunciModal(x.skuId, x.jenis), { modal: nilai, dataPada: x.dataPada });
        }
      }
      const snapshot = susunKatalog({
        data,
        stok,
        modal,
        reservasi: new Map(),
        sumber: o.sumber,
        maksUmurDataMenit: o.maksUmurDataMenit,
        konfigurasiHarga: o.konfigurasiHarga,
        sekarang,
      });
      const harga = new Map<string, HargaCutoffSatuan>();
      for (const id of satuanJualIds) {
        const t = snapshot.satuanPerId.get(id)?.tabel;
        if (!t?.tayang) {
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
