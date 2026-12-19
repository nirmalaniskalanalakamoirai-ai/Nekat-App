// Tes unit rencana impor CSV (T-038): validasi per baris memakai domain panel T-036/T-037 (tanpa aturan baru).
// SEMUA ANGKA = CONTOH FIKTIF untuk menguji aturan, bukan harga/margin/modal produk.
import { describe, expect, it } from "vitest";

// Domain dikompilasi tanpa lib DOM/Node; TextEncoder tersedia global di Node & peramban.
declare const TextEncoder: new () => { encode(s: string): Uint8Array };
import { KONFIGURASI_HARGA_BAWAAN } from "../harga/hitung.js";
import type { DataHargaProduk, SatuanHargaMentah } from "./harga.js";
import { bacaBerkasImpor, KOLOM_IMPOR, uraiBarisImpor, type BarisImpor } from "./impor-csv.js";
import {
  cariKategoriImpor,
  daftarNomorBaris,
  rencanakanImpor,
  type KategoriImpor,
  type KonteksRencanaImpor,
} from "./impor-rencana.js";

const KINI = new Date("2026-12-19T03:00:00Z");
const KAT: KategoriImpor[] = [
  { id: "k-sembako", kode: "sembako", nama: "Sembako", aktif: true, induk: null },
  {
    id: "k-gula",
    kode: "gula",
    nama: "Gula",
    aktif: true,
    induk: { id: "k-sembako", kode: "sembako", nama: "Sembako", aktif: true, berinduk: false },
  },
  {
    id: "k-beras",
    kode: "beras",
    nama: "Beras",
    aktif: true,
    induk: { id: "k-sembako", kode: "sembako", nama: "Sembako", aktif: true, berinduk: false },
  },
  { id: "k-minuman", kode: "minuman", nama: "Minuman", aktif: true, induk: null },
];

function baris(...data: Record<string, string>[]): BarisImpor[] {
  const isi = [
    KOLOM_IMPOR.join(","),
    ...data.map((d) => KOLOM_IMPOR.map((k) => d[k] ?? "").join(",")),
  ].join("\n");
  const h = bacaBerkasImpor(new TextEncoder().encode(isi));
  if (!h.ok) throw new Error(JSON.stringify(h.galat));
  return h.baris.map(uraiBarisImpor);
}

function satuan(
  id: string,
  jenis: string,
  isi: number,
  o: Partial<SatuanHargaMentah> = {},
): SatuanHargaMentah {
  return {
    id,
    jenis,
    isiSatuanDasar: isi,
    moqMitraGrosir: null,
    bolehGrup: true,
    harga: [],
    modal: { modalRp: null, sumber: null, dataPada: null },
    timpaan: null,
    ...o,
  };
}

/** Produk lama fiktif: SKU "LAMA-1" dengan PCS_1 (modal 1000) & DUS isi 10 (modal 9000). */
function produkLama(
  o: { pcs?: Partial<SatuanHargaMentah>; dus?: Partial<SatuanHargaMentah> } = {},
): DataHargaProduk {
  return {
    produk: {
      id: "p-lama",
      nama: "Gula Lama",
      aktif: true,
      bebasPpn: true,
      tinjauanKategori: "TIDAK_PERLU",
    },
    kategori: {
      id: "k-gula",
      kode: "gula",
      aktif: true,
      induk: { id: "k-sembako", kode: "sembako", aktif: true, berinduk: false },
    },
    sku: [
      {
        id: "sku-lama",
        kodeSku: "LAMA-1",
        namaVarian: null,
        aktif: true,
        satuan: [
          satuan("sj-pcs", "PCS_1", 1, {
            modal: { modalRp: 1000, sumber: "MANUAL", dataPada: KINI },
            harga: [
              {
                satuanJualId: "sj-pcs",
                level: "SATUAN",
                mode: "RUPIAH",
                marginPersen: null,
                hargaJualRp: 1200,
              },
            ],
            ...o.pcs,
          }),
          satuan("sj-dus", "DUS", 10, {
            modal: { modalRp: 9000, sumber: "MANUAL", dataPada: KINI },
            ...o.dus,
          }),
        ],
      },
    ],
  };
}

function konteks(o: Partial<KonteksRencanaImpor> = {}, lama = produkLama()): KonteksRencanaImpor {
  let n = 0;
  return {
    sumber: "local",
    konfigurasiHarga: KONFIGURASI_HARGA_BAWAAN,
    sekarang: KINI,
    bolehUbahHarga: true,
    bolehUbahProduk: true,
    kategori: KAT,
    skuAda: new Map([["LAMA-1", { skuId: "sku-lama", produkId: "p-lama" }]]),
    produkAda: new Map([["p-lama", lama]]),
    beratSatuan: new Map([
      ["sj-pcs", 1000],
      ["sj-dus", 10000],
    ]),
    promo: { aturan: [], batasBawahBp: null },
    buatId: () => `id-${String(++n)}`,
    ...o,
  };
}

const kodeGalat = (r: ReturnType<typeof rencanakanImpor>, nomor: number) =>
  r.baris.find((x) => x.nomor === nomor)?.galat.map((g) => g.kode) ?? [];

describe("produk baru", () => {
  it("isian harga/modal kosong → BARU, tidak tayang (agen tidak mengisi angka)", () => {
    const r = rencanakanImpor(
      baris(
        {
          sku_sumber: "BARU-1",
          kode_satuan: "PCS_1",
          nama: "Teh Celup",
          kategori: "Sembako",
          subkategori: "gula",
          berat_gram: "50",
        },
        { sku_sumber: "baru-1", kode_satuan: "DUS", isi: "24", berat_gram: "1300" },
      ),
      konteks(),
    );
    expect(r.ringkas).toMatchObject({ total: 2, baru: 2, galat: 0 });
    expect(r.baris.every((b) => b.tayang === false && b.produkBaru)).toBe(true);
    expect(r.baris[0]?.alasanTidakTayang).toContain("MODAL_KOSONG");
    expect(r.produk).toHaveLength(1);
    const p = r.produk[0];
    expect(p?.skuBaru).toEqual([{ id: "id-2", kodeSku: "BARU-1" }]);
    expect(p?.satuanBaru.map((s) => [s.jenis, s.isiSatuanDasar, s.beratGram])).toEqual([
      ["PCS_1", 1, 50],
      ["DUS", 24, 1300],
    ]);
    expect(
      p?.sesudah.sku[0]?.satuan.every((s) => s.harga.length === 0 && s.modal.modalRp === null),
    ).toBe(true);
    expect(p?.produkBaru).toMatchObject({ nama: "Teh Celup", kategoriId: "k-gula", aktif: true });
  });

  it("nama/kategori/berat wajib untuk produk & satuan baru; isi kanonik P-03", () => {
    const r = rencanakanImpor(
      baris(
        { sku_sumber: "B-1", kode_satuan: "PCS_1" },
        {
          sku_sumber: "B-2",
          kode_satuan: "DUS",
          nama: "X",
          kategori: "sembako",
          subkategori: "gula",
        },
        {
          sku_sumber: "B-3",
          kode_satuan: "LUSIN",
          nama: "Y",
          kategori: "sembako",
          subkategori: "gula",
          isi: "10",
          berat_gram: "1",
        },
      ),
      konteks(),
    );
    expect(kodeGalat(r, 2)).toEqual(["WAJIB_DIISI", "WAJIB_DIISI"]);
    expect(kodeGalat(r, 3)).toEqual(["ISI_TIDAK_VALID", "WAJIB_DIISI"]);
    expect(kodeGalat(r, 4)).toEqual(["ISI_TIDAK_VALID"]);
    expect(r.produk).toHaveLength(0);
  });

  it("kategori rokok/bir DITOLAK (P-24), walau kategori tidak ada di DB", () => {
    const r = rencanakanImpor(
      baris(
        {
          sku_sumber: "R-1",
          kode_satuan: "PCS_1",
          nama: "Kretek",
          kategori: "Rokok",
          subkategori: "Kretek",
          berat_gram: "10",
        },
        {
          sku_sumber: "R-2",
          kode_satuan: "PCS_1",
          nama: "Lager",
          kategori: "minuman",
          subkategori: "bir",
          berat_gram: "10",
        },
        {
          sku_sumber: "R-3",
          kode_satuan: "PCS_1",
          nama: "X",
          kategori: "sembako",
          subkategori: "tidak-ada",
          berat_gram: "10",
        },
      ),
      konteks(),
    );
    expect(kodeGalat(r, 2)).toEqual(["KATEGORI_TERLARANG"]);
    expect(kodeGalat(r, 3)).toEqual(["KATEGORI_TERLARANG"]);
    expect(kodeGalat(r, 4)).toEqual(["KATEGORI_TIDAK_ADA"]);
  });

  it("nama mencurigakan di kategori lain → BARU + tinjauan kategori (tidak tayang), bukan ditolak", () => {
    const r = rencanakanImpor(
      baris({
        sku_sumber: "N-1",
        kode_satuan: "PCS_1",
        nama: "Bir Pletok Uji",
        kategori: "sembako",
        subkategori: "gula",
        berat_gram: "10",
      }),
      konteks(),
    );
    expect(r.baris[0]?.aksi).toBe("BARU");
    expect(r.baris[0]?.peringatan.map((p) => p.kode)).toContain("PERLU_TINJAUAN_KATEGORI");
    expect(r.produk[0]?.produkBaru?.tinjauanKategori).toBe("MENUNGGU");
    expect(r.produk[0]?.kataMencurigakan).toEqual(["bir"]);
  });

  it("mode Gudang: SKU baru ditolak (harus dari Gudang)", () => {
    const r = rencanakanImpor(
      baris({
        sku_sumber: "G-1",
        kode_satuan: "PCS_1",
        nama: "X",
        kategori: "sembako",
        subkategori: "gula",
        berat_gram: "1",
      }),
      konteks({ sumber: "gudang", skuAda: new Map() }),
    );
    expect(kodeGalat(r, 2)).toEqual(["SKU_DARI_GUDANG"]);
  });
});

describe("produk lama (P-11: kosong = tidak berubah)", () => {
  it("baris hanya kunci → TETAP; tanpa rencana tulis", () => {
    const r = rencanakanImpor(baris({ sku_sumber: "lama-1", kode_satuan: "PCS_1" }), konteks());
    expect(r.baris[0]).toMatchObject({ aksi: "TETAP", kolomBerubah: [] });
    expect(r.produk).toHaveLength(0);
  });

  it("isi harga Mitra saja: Harga Satuan tersimpan dipertahankan (tidak disalin/dikosongkan)", () => {
    const r = rencanakanImpor(
      baris({ sku_sumber: "LAMA-1", kode_satuan: "PCS_1", harga_mitra_grosir: "Rp1.100" }),
      konteks(),
    );
    expect(r.baris[0]).toMatchObject({ aksi: "UBAH", kolomBerubah: ["harga_mitra_grosir"] });
    const s = r.produk[0]?.sesudah.sku[0]?.satuan.find((x) => x.id === "sj-pcs");
    expect(s?.harga.map((h) => [h.level, h.hargaJualRp])).toEqual([
      ["SATUAN", 1200],
      ["MITRA_GROSIR", 1100],
    ]);
  });

  it("HAPUS mengosongkan; modal HAPUS → modal kosong (tidak pernah 0)", () => {
    const r = rencanakanImpor(
      baris({
        sku_sumber: "LAMA-1",
        kode_satuan: "PCS_1",
        harga_individu: "HAPUS",
        modal: "HAPUS",
      }),
      konteks(),
    );
    const s = r.produk[0]?.sesudah.sku[0]?.satuan.find((x) => x.id === "sj-pcs");
    expect(s?.harga).toEqual([]);
    expect(s?.modal.modalRp).toBeNull();
    expect(r.baris[0]?.kolomBerubah).toEqual(["harga_individu", "modal"]);
    expect(r.baris[0]?.peringatan.map((p) => p.kode)).toContain("BERHENTI_TAYANG");
  });

  it("pagar harga TIDAK bisa dilewati: ≤ modal, urutan level, kemasan → semua baris produk ditolak", () => {
    const r1 = rencanakanImpor(
      baris({ sku_sumber: "LAMA-1", kode_satuan: "PCS_1", harga_individu: "Rp1.000" }),
      konteks(),
    );
    expect(kodeGalat(r1, 2)).toContain("MARGIN_NOL");
    expect(r1.produk).toHaveLength(0);

    const r2 = rencanakanImpor(
      baris({ sku_sumber: "LAMA-1", kode_satuan: "PCS_1", harga_mitra_grosir: "Rp1.300" }),
      konteks(),
    );
    expect(kodeGalat(r2, 2)).toContain("PAGAR_LEVEL_DILANGGAR");

    // Franchise (belum aktif) > Mitra tetap ditolak (P-22 ketat, AH-02).
    const r3 = rencanakanImpor(
      baris({
        sku_sumber: "LAMA-1",
        kode_satuan: "PCS_1",
        harga_mitra_grosir: "Rp1.100",
        harga_franchise: "Rp1.150",
      }),
      konteks(),
    );
    expect(kodeGalat(r3, 2)).toContain("PAGAR_LEVEL_NONAKTIF");

    // Baris DUS sah, baris PCS melanggar → kedua baris produk ditolak (IC-03); produk lain tidak terpengaruh.
    const r4 = rencanakanImpor(
      baris(
        { sku_sumber: "LAMA-1", kode_satuan: "DUS", harga_individu: "Rp9.500" },
        { sku_sumber: "LAMA-1", kode_satuan: "PCS_1", harga_individu: "Rp900" },
        {
          sku_sumber: "LAIN-1",
          kode_satuan: "PCS_1",
          nama: "Lain",
          kategori: "sembako",
          subkategori: "beras",
          berat_gram: "5",
        },
      ),
      konteks(),
    );
    expect(kodeGalat(r4, 2)).toEqual(["BARIS_LAIN_GALAT"]);
    expect(kodeGalat(r4, 3)).toContain("MARGIN_NEGATIF");
    expect(r4.baris[2]?.aksi).toBe("BARU");
    expect(r4.produk.map((p) => p.produkId)).not.toContain("p-lama");
  });

  it("pagar kemasan P-14: dus lebih mahal per pcs dari pcs → ditolak", () => {
    const r = rencanakanImpor(
      baris({ sku_sumber: "LAMA-1", kode_satuan: "DUS", harga_individu: "Rp13.000" }),
      konteks(),
    );
    expect(kodeGalat(r, 2)).toContain("PAGAR_KEMASAN_DILANGGAR");
  });

  it("persen menghasilkan pecahan (H6/K-28) → ditolak, tanpa pembulatan", () => {
    const r = rencanakanImpor(
      baris({ sku_sumber: "LAMA-1", kode_satuan: "PCS_1", harga_individu: "12.34%" }),
      konteks(),
    );
    expect(kodeGalat(r, 2)).toContain("HARGA_PECAHAN");
  });

  it("isi satuan lama tidak diubah lewat impor; berat boleh", () => {
    const r = rencanakanImpor(
      baris(
        { sku_sumber: "LAMA-1", kode_satuan: "DUS", isi: "12" },
        { sku_sumber: "LAMA-1", kode_satuan: "PCS_1", isi: "1", berat_gram: "1100" },
      ),
      konteks(),
    );
    expect(kodeGalat(r, 2)).toEqual(["ISI_TIDAK_BISA_DIUBAH"]);
    expect(kodeGalat(r, 3)).toEqual(["BARIS_LAIN_GALAT"]);
    const r2 = rencanakanImpor(
      baris({ sku_sumber: "LAMA-1", kode_satuan: "PCS_1", berat_gram: "1100" }),
      konteks(),
    );
    expect(r2.baris[0]).toMatchObject({ aksi: "UBAH", kolomBerubah: ["berat_gram"] });
    expect(r2.produk[0]?.ubahBerat).toEqual([{ satuanJualId: "sj-pcs", beratGram: 1100 }]);
  });

  it("nilai produk berbeda antar baris produk yang sama → KONFLIK_ANTAR_BARIS", () => {
    const r = rencanakanImpor(
      baris(
        { sku_sumber: "LAMA-1", kode_satuan: "PCS_1", bebas_ppn: "ya" },
        { sku_sumber: "LAMA-1", kode_satuan: "DUS", bebas_ppn: "tidak" },
      ),
      konteks(),
    );
    expect(kodeGalat(r, 2)).toEqual(["KONFLIK_ANTAR_BARIS"]);
  });

  it("baris ganda (sku_sumber + kode_satuan) → semua salinan ditolak", () => {
    const r = rencanakanImpor(
      baris(
        { sku_sumber: "LAMA-1", kode_satuan: "PCS_1" },
        { sku_sumber: "lama-1", kode_satuan: "pcs_1" },
      ),
      konteks(),
    );
    expect(kodeGalat(r, 2)).toEqual(["BARIS_GANDA"]);
    expect(kodeGalat(r, 3)).toEqual(["BARIS_GANDA"]);
  });
});

describe("izin & mode modal", () => {
  it("tanpa harga.ubah: kolom harga/modal/MOQ/bebas PPN ditolak per baris; kolom produk tetap boleh", () => {
    const r = rencanakanImpor(
      baris(
        { sku_sumber: "LAMA-1", kode_satuan: "PCS_1", harga_individu: "Rp1.300" },
        { sku_sumber: "LAMA-1", kode_satuan: "DUS", berat_gram: "10500" },
      ),
      konteks({ bolehUbahHarga: false }),
    );
    expect(kodeGalat(r, 2)).toEqual(["IZIN_HARGA_DIPERLUKAN"]);
    // IC-03: baris lain produk yang sama ikut tidak diterapkan; produk lain tetap boleh.
    expect(kodeGalat(r, 3)).toEqual(["BARIS_LAIN_GALAT"]);
    const r2 = rencanakanImpor(
      baris({ sku_sumber: "LAMA-1", kode_satuan: "DUS", berat_gram: "10500" }),
      konteks({ bolehUbahHarga: false }),
    );
    expect(r2.baris[0]?.aksi).toBe("UBAH");
  });

  it("mode lokal: timpaan ditolak; mode Gudang: modal = timpaan + alasan wajib (P-25)", () => {
    const r1 = rencanakanImpor(
      baris({ sku_sumber: "LAMA-1", kode_satuan: "PCS_1", modal: "1100", alasan_timpaan: "uji" }),
      konteks(),
    );
    expect(kodeGalat(r1, 2)).toEqual(["TIMPAAN_HANYA_GUDANG"]);
    const g = konteks({ sumber: "gudang" });
    expect(
      kodeGalat(
        rencanakanImpor(baris({ sku_sumber: "LAMA-1", kode_satuan: "PCS_1", modal: "1100" }), g),
        2,
      ),
    ).toEqual(["ALASAN_TIMPAAN_WAJIB"]);
    const r3 = rencanakanImpor(
      baris({
        sku_sumber: "LAMA-1",
        kode_satuan: "PCS_1",
        modal: "1100",
        alasan_timpaan: "Harga pemasok naik (uji)",
        kedaluwarsa_timpaan: "2027-01-31",
      }),
      g,
    );
    expect(r3.baris[0]?.aksi).toBe("UBAH");
    const s = r3.produk[0]?.sesudah.sku[0]?.satuan.find((x) => x.id === "sj-pcs");
    expect(s?.timpaan).toEqual({
      modalRp: 1100,
      catatan: "Harga pemasok naik (uji)",
      kedaluwarsaPada: "2027-01-31",
    });
    // Timpaan 1300 > harga 1200 → harga di bawah modal → ditolak (pagar tetap berlaku untuk timpaan).
    const r4 = rencanakanImpor(
      baris({
        sku_sumber: "LAMA-1",
        kode_satuan: "PCS_1",
        modal: "1300",
        alasan_timpaan: "uji uji",
      }),
      g,
    );
    expect(
      kodeGalat(r4, 2).some((k) => k === "MARGIN_NEGATIF" || k === "HARGA_DI_BAWAH_MODAL"),
    ).toBe(true);
  });
});

describe("tanda & sifat", () => {
  it("tanda deterministik (tidak bergantung id baru) dan berubah bila data DB berubah", () => {
    const d = baris(
      {
        sku_sumber: "BARU-9",
        kode_satuan: "PCS_1",
        nama: "X",
        kategori: "sembako",
        subkategori: "gula",
        berat_gram: "1",
      },
      { sku_sumber: "LAMA-1", kode_satuan: "PCS_1", harga_individu: "Rp1.250" },
    );
    let n = 1000;
    const a = rencanakanImpor(d, konteks());
    const b = rencanakanImpor(d, konteks({ buatId: () => `lain-${String(++n)}` }));
    expect(a.tanda).toBe(b.tanda);
    // Setelah diterapkan, data DB = isi CSV → baris lama TETAP → tanda beda (konfirmasi kedua ditolak).
    const setelah = produkLama({
      pcs: {
        modal: { modalRp: 1000, sumber: "MANUAL", dataPada: KINI },
        harga: [
          {
            satuanJualId: "sj-pcs",
            level: "SATUAN",
            mode: "RUPIAH",
            marginPersen: null,
            hargaJualRp: 1250,
          },
        ],
      },
    });
    expect(rencanakanImpor(d, konteks({}, setelah)).tanda).not.toBe(a.tanda);
  });

  it("cari kategori: kode atau nama, tanpa beda huruf besar/kecil", () => {
    expect(cariKategoriImpor(KAT, "SEMBAKO", "Gula")).toMatchObject({
      ok: true,
      k: { id: "k-gula" },
    });
    expect(cariKategoriImpor(KAT, "minuman", "gula")).toMatchObject({
      ok: false,
      kode: "KATEGORI_TIDAK_ADA",
    });
  });

  it("properti (2.000 kombinasi acak): rencana yang lolos tidak pernah punya harga ≤ modal atau urutan salah", () => {
    let a = 38 >>> 0;
    const acak = () => {
      a = (a * 1664525 + 1013904223) >>> 0;
      return a / 4294967296;
    };
    const sel = () => {
      const x = acak();
      if (x < 0.25) return "";
      if (x < 0.35) return "HAPUS";
      if (x < 0.7) return `Rp${String(800 + Math.floor(acak() * 800))}`;
      return `${String(1 + Math.floor(acak() * 40))}%`;
    };
    for (let i = 0; i < 2_000; i++) {
      const modal = acak() < 0.2 ? "" : String(500 + Math.floor(acak() * 1000));
      const r = rencanakanImpor(
        baris({
          sku_sumber: "LAMA-1",
          kode_satuan: "PCS_1",
          modal,
          harga_individu: sel(),
          harga_mitra_grosir: sel(),
          harga_franchise: sel(),
        }),
        konteks(),
      );
      for (const p of r.produk) {
        for (const k of p.sesudah.sku) {
          for (const s of k.satuan) {
            const m = s.modal.modalRp;
            const rp = new Map(s.harga.map((h) => [h.level, h]));
            for (const h of s.harga) {
              if (m !== null && h.mode === "RUPIAH") expect(h.hargaJualRp ?? 0).toBeGreaterThan(m);
            }
            const sa = rp.get("SATUAN");
            const mg = rp.get("MITRA_GROSIR");
            if (sa?.mode === "RUPIAH" && mg?.mode === "RUPIAH") {
              expect(sa.hargaJualRp ?? 0).toBeGreaterThanOrEqual(mg.hargaJualRp ?? 0);
            }
          }
        }
      }
    }
  });
});

describe("putaran 1 review", () => {
  it("IC-03: PCS sah + DUS FORMAT_HARGA (galat baris sendiri) → seluruh produk tidak diterapkan", () => {
    const r = rencanakanImpor(
      baris(
        { sku_sumber: "LAMA-1", kode_satuan: "PCS_1", harga_individu: "Rp1.250" },
        { sku_sumber: "LAMA-1", kode_satuan: "DUS", harga_individu: "11000" },
      ),
      konteks(),
    );
    expect(kodeGalat(r, 3)).toEqual(["FORMAT_HARGA"]);
    expect(kodeGalat(r, 2)).toEqual(["BARIS_LAIN_GALAT"]);
    expect(r.produk).toHaveLength(0);
    // Produk baru: baris DUS dengan formula ikut menggagalkan baris PCS produk yang sama.
    const r2 = rencanakanImpor(
      baris(
        {
          sku_sumber: "N-9",
          kode_satuan: "PCS_1",
          nama: "X",
          kategori: "sembako",
          subkategori: "gula",
          berat_gram: "1",
        },
        { sku_sumber: "N-9", kode_satuan: "DUS", isi: "10", berat_gram: "x" },
      ),
      konteks(),
    );
    expect(kodeGalat(r2, 2)).toEqual(["BARIS_LAIN_GALAT"]);
    expect(r2.produk).toHaveLength(0);
  });

  it("CWE-770: pesan nomor baris dibatasi 10 nomor + 'dan N lainnya'", () => {
    expect(daftarNomorBaris([2, 3])).toBe("2, 3");
    const n = Array.from({ length: 5_000 }, (_, i) => i + 2);
    expect(daftarNomorBaris(n)).toBe("2, 3, 4, 5, 6, 7, 8, 9, 10, 11 dan 4.990 lainnya");
    const d = Array.from({ length: 5_000 }, () => ({ sku_sumber: "LAMA-1", kode_satuan: "PCS_1" }));
    const r = rencanakanImpor(baris(...d), konteks());
    expect(r.ringkas.galat).toBe(5_000);
    expect(JSON.stringify(r.baris).length).toBeLessThan(2 * 1024 * 1024);
  });

  it("tanpa produk.ubah: kolom produk/satuan ditolak per baris (IC-08); kolom harga saja boleh", () => {
    const r = rencanakanImpor(
      baris(
        { sku_sumber: "LAMA-1", kode_satuan: "PCS_1", berat_gram: "1100" },
        { sku_sumber: "LAMA-1", kode_satuan: "DUS", harga_individu: "Rp11.000" },
      ),
      konteks({ bolehUbahProduk: false }),
    );
    expect(kodeGalat(r, 2)).toEqual(["IZIN_PRODUK_DIPERLUKAN"]);
    const r2 = rencanakanImpor(
      baris({ sku_sumber: "LAMA-1", kode_satuan: "DUS", harga_individu: "Rp11.000" }),
      konteks({ bolehUbahProduk: false }),
    );
    expect(r2.baris[0]?.aksi).toBe("UBAH");
  });

  it("perubahan sebelum → sesudah per kolom (teks tampilan, tanpa pembulatan)", () => {
    const r = rencanakanImpor(
      baris({
        sku_sumber: "LAMA-1",
        kode_satuan: "PCS_1",
        harga_individu: "12.5%",
        berat_gram: "1100",
      }),
      konteks(),
    );
    expect(r.baris[0]?.perubahan).toEqual([
      { kolom: "harga_individu", sebelum: "Rp1.200", sesudah: "12,5%" },
      { kolom: "berat_gram", sebelum: "1000", sesudah: "1100" },
    ]);
  });

  it("IC-03: kode_satuan tidak sah (BOX) atau kosong → seluruh produk tidak diterapkan", () => {
    for (const kode of ["BOX", ""]) {
      const r = rencanakanImpor(
        baris(
          { sku_sumber: "LAMA-1", kode_satuan: "PCS_1", harga_individu: "Rp1.250" },
          { sku_sumber: "LAMA-1", kode_satuan: kode, harga_individu: "Rp11.000" },
        ),
        konteks(),
      );
      expect(kodeGalat(r, 3)).toEqual([kode === "" ? "WAJIB_DIISI" : "SATUAN_TIDAK_VALID"]);
      expect(kodeGalat(r, 2)).toEqual(["BARIS_LAIN_GALAT"]);
      expect(r.produk).toHaveLength(0);
    }
  });
});
