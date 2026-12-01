// Tes unit port harga cut-off (T-023): engine harga atas snapshot katalog yang sama dengan kartu/detail.
// Angka fiktif dari fixture katalog (bukan harga/modal NEKAT).
import { KONFIGURASI_HARGA_BAWAAN, type PembacaSnapshotInventori } from "@nekat/domain";
import { describe, expect, it } from "vitest";
// Fixture katalog khusus tes (tidak diekspor paket domain, tidak ikut build).
import {
  dataDari,
  produkSederhana,
  SEKARANG,
  uid,
} from "../../../../packages/domain/src/katalog/fixture.test-util.js";
import { buatPortHargaCutoff } from "./harga.js";

const GUDANG = uid(9);

function port(produk = [produkSederhana(1)], gagal = false) {
  const { data, stok, modal } = dataDari(produk);
  const snapshot: PembacaSnapshotInventori = {
    stok: (ids) =>
      Promise.resolve(
        ids.flatMap((id) => {
          const s = stok.get(id);
          return s
            ? [{ skuId: id, gudangId: GUDANG, tersedia: s.tersedia, dataPada: s.dataPada }]
            : [];
        }),
      ),
    modal: (ids) =>
      Promise.resolve(
        [...modal.entries()]
          .map(([k, m]) => {
            const [skuId = "", jenis = ""] = k.split("\u0000");
            return { skuId, jenis, modalRp: m.modal, dataPada: m.dataPada };
          })
          .filter((m) => ids.includes(m.skuId)),
      ),
  };
  return buatPortHargaCutoff({
    repo: {
      muatData: () => (gagal ? Promise.reject(new Error("db")) : Promise.resolve(data)),
      idGudang: () => Promise.resolve(GUDANG),
    },
    snapshot,
    sumber: "local",
    konfigurasiHarga: KONFIGURASI_HARGA_BAWAAN,
    maksUmurDataMenit: 15,
  });
}

describe("buatPortHargaCutoff", () => {
  it("satuan tayang → modal terkini + harga sel valid per level", async () => {
    const sj = uid(3001);
    const r = await port()({ gudangId: GUDANG, satuanJualIds: [sj], sekarang: SEKARANG });
    expect(r.harga?.get(sj)).toEqual({
      modalRp: 1_000,
      hargaPerLevel: { SATUAN: 1_200, MITRA_GROSIR: 1_100, FRANCHISE: null },
    });
    expect(r.ppnFaktor).toBeNull();
  });

  it("satuan tidak tayang / tidak dikenal → entri tetap ada dengan modal null (gagal tertutup)", async () => {
    const tanpaModal = produkSederhana(2, {
      sku: [
        {
          id: uid(2002),
          kodeSku: "UJI-2",
          stok: 10,
          satuan: [{ id: uid(3002), jenis: "PCS_1", isi: 1, modal: null, satuanRp: 1_200 }],
        },
      ],
    });
    const r = await port([tanpaModal])({
      gudangId: GUDANG,
      satuanJualIds: [uid(3002), uid(3999)],
      sekarang: SEKARANG,
    });
    expect(r.harga?.get(uid(3002))).toEqual({ modalRp: null, hargaPerLevel: {} });
    expect(r.harga?.get(uid(3999))).toEqual({ modalRp: null, hargaPerLevel: {} });
  });

  it("sumber gagal → harga null (grup DITAHAN HARGA_TIDAK_TERSEDIA bila ada alokasi)", async () => {
    const r = await port(
      undefined,
      true,
    )({
      gudangId: GUDANG,
      satuanJualIds: [uid(3001)],
      sekarang: SEKARANG,
    });
    expect(r.harga).toBeNull();
  });
});
