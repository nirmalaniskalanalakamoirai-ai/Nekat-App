// Tes unit panel admin harga (T-037). SEMUA ANGKA = CONTOH FIKTIF untuk menguji aturan, bukan harga/margin
// produk (CLAUDE.md: agen tidak mengisi harga).
import { describe, expect, it } from "vitest";
import { KONFIGURASI_HARGA_BAWAAN } from "../harga/hitung.js";
import type { KonfigurasiHarga } from "../harga/tipe.js";
import { susunKatalog, tampilanHargaKatalog } from "../katalog/susun.js";
import type { AturanDiskon } from "../promo/tipe.js";
import {
  barisKeIsian,
  dampakPromoBaru,
  dampakPromoHarga,
  galatSimpanHarga,
  isianKeBaris,
  isianSatuan,
  markupBp,
  nilaiPanelHarga,
  normalisasiPersen,
  peringatanHarga,
  perubahanTayang,
  snapshotLogHarga,
  tandaKonfirmasi,
  terapkanUbahHarga,
  timpaanDiBawahModalGudang,
  type DataHargaProduk,
  type IsianSelAdmin,
  type SatuanHargaMentah,
  type UbahSatuanHarga,
} from "./harga.js";

const K: KonfigurasiHarga = KONFIGURASI_HARGA_BAWAAN;

function wajib<T>(x: T | null | undefined): T {
  if (x === null || x === undefined) throw new Error("nilai kosong");
  return x;
}
const KINI = new Date("2026-12-14T03:00:00Z");

function satuan(
  id: string,
  jenis: string,
  isi: number,
  modalRp: number | null,
  o: Partial<SatuanHargaMentah> = {},
): SatuanHargaMentah {
  return {
    id,
    jenis,
    isiSatuanDasar: isi,
    moqMitraGrosir: null,
    bolehGrup: true,
    harga: [],
    modal: { modalRp, sumber: modalRp === null ? null : "MANUAL", dataPada: KINI },
    timpaan: null,
    ...o,
  };
}

function data(s: SatuanHargaMentah[], o: Partial<DataHargaProduk["produk"]> = {}): DataHargaProduk {
  return {
    produk: {
      id: "p1",
      nama: "Gula Uji",
      aktif: true,
      bebasPpn: true,
      tinjauanKategori: "TIDAK_PERLU",
      ...o,
    },
    kategori: {
      id: "k-gula",
      kode: "gula",
      aktif: true,
      induk: { id: "k-sembako", kode: "sembako", aktif: true, berinduk: false },
    },
    sku: [{ id: "sku1", kodeSku: "GU-1", namaVarian: null, aktif: true, satuan: s }],
  };
}

const rp = (n: number): IsianSelAdmin => ({ mode: "RUPIAH", rupiah: n });
const persen = (p: string): IsianSelAdmin => ({ mode: "PERSEN", persen: p });
function ubah(
  id: string,
  sel: Partial<Record<"SATUAN" | "MITRA_GROSIR" | "FRANCHISE", IsianSelAdmin | null>>,
  o: Partial<UbahSatuanHarga> = {},
): UbahSatuanHarga {
  return {
    id,
    sel: { SATUAN: null, MITRA_GROSIR: null, FRANCHISE: null, ...sel },
    moqMitraGrosir: null,
    bolehGrup: true,
    ...o,
  };
}

function nilai(d: DataHargaProduk, u: UbahSatuanHarga[], sumber: "local" | "gudang" = "local") {
  const t = terapkanUbahHarga(d, { satuan: u }, sumber);
  if (!t.ok) throw new Error(JSON.stringify(t.galat));
  return { data: t.data, h: nilaiPanelHarga(t.data, K, KINI) };
}

describe("isian ↔ baris (tanpa angka bawaan)", () => {
  it("persen dinormalisasi tanpa float; koma/titik; maks 2 desimal", () => {
    expect(normalisasiPersen("12,5")).toBe("12.50");
    expect(normalisasiPersen("7")).toBe("7.00");
    expect(normalisasiPersen("007.05")).toBe("7.05");
    expect(normalisasiPersen("1.234")).toBeNull();
    expect(normalisasiPersen("-5")).toBeNull();
    expect(normalisasiPersen("")).toBeNull();
    expect(normalisasiPersen("1e3")).toBeNull();
  });

  it("baris → isian → baris setara", () => {
    const b = isianKeBaris("s1", "SATUAN", persen("12,5"));
    expect(b).toEqual({
      satuanJualId: "s1",
      level: "SATUAN",
      mode: "PERSEN",
      marginPersen: "12.50",
      hargaJualRp: null,
    });
    expect(barisKeIsian({ ...wajib(b), marginPersen: "12.5000" })).toEqual(persen("12,5"));
    expect(barisKeIsian({ ...wajib(b), marginPersen: "12.0500" })).toEqual(persen("12,05"));
    expect(barisKeIsian({ ...wajib(b), marginPersen: "3.0000" })).toEqual(persen("3"));
    expect(isianKeBaris("s1", "FRANCHISE", rp(5))?.hargaJualRp).toBe(5);
  });

  it("satuan tanpa baris harga = semua sel KOSONG (null), tidak pernah 0", () => {
    expect(isianSatuan(satuan("s1", "PCS_1", 1, null))).toEqual({
      SATUAN: null,
      MITRA_GROSIR: null,
      FRANCHISE: null,
    });
  });
});

describe("field kosong → tidak tayang (PG-5)", () => {
  it("modal & sel kosong: tidak tayang, boleh disimpan (bukan galat)", () => {
    const d = data([satuan("s1", "PCS_1", 1, null)]);
    const h = nilaiPanelHarga(d, K, KINI);
    expect(h.ringkas.status).toBe("TIDAK_TAYANG");
    expect(h.sku[0]?.satuan[0]?.tayang).toBe(false);
    expect(h.sku[0]?.satuan[0]?.tabel.alasanTidakTayang.map((m) => m.kode)).toContain(
      "MODAL_KOSONG",
    );
    expect(galatSimpanHarga(h)).toEqual([]);
  });

  it("modal ada tetapi Harga Satuan kosong → SEL_KOSONG, tidak tayang, bukan galat", () => {
    const { h } = nilai(data([satuan("s1", "PCS_1", 1, 1000)]), [ubah("s1", {})]);
    expect(h.sku[0]?.satuan[0]?.tabel.alasanTidakTayang.map((m) => m.kode)).toEqual(["SEL_KOSONG"]);
    expect(galatSimpanHarga(h)).toEqual([]);
  });

  it("Harga Satuan valid → tayang; Mitra kosong → KURANG_LENGKAP (K-27)", () => {
    const { h } = nilai(data([satuan("s1", "PCS_1", 1, 1000)]), [ubah("s1", { SATUAN: rp(1200) })]);
    const s = h.sku[0]?.satuan[0];
    expect(s?.tayang).toBe(true);
    expect(s?.tampilan).toEqual({ hargaSatuan: 1200, hargaBelanjaBareng: null });
    expect(h.ringkas.status).toBe("KURANG_LENGKAP");
    expect(peringatanHarga(h).info.map((x) => x.kode)).toContain("GROSIR_TIDAK_TERSEDIA");
  });
});

describe("validasi simpan: ≥ modal, pagar KETAT, tanpa pembulatan", () => {
  const d = data([satuan("s1", "PCS_1", 1, 1000)]);

  it("di bawah modal / sama modal ditolak (P-16)", () => {
    for (const [isi, kode] of [
      [rp(999), "MARGIN_NEGATIF"],
      [rp(1000), "MARGIN_NOL"],
    ] as const) {
      const { h } = nilai(d, [ubah("s1", { SATUAN: isi })]);
      const g = galatSimpanHarga(h);
      expect(g.map((x) => x.kode)).toEqual([kode]);
      expect(g[0]).toMatchObject({ satuanJualId: "s1", level: "SATUAN", bidang: "sel" });
    }
  });

  it("Mitra Grosir & Franchise di bawah modal juga ditolak", () => {
    const { h } = nilai(d, [
      ubah("s1", { SATUAN: rp(1200), MITRA_GROSIR: rp(900), FRANCHISE: rp(800) }),
    ]);
    const g = galatSimpanHarga(h);
    expect(g.map((x) => `${String(x.level)}:${x.kode}`).sort()).toEqual([
      "FRANCHISE:MARGIN_NEGATIF",
      "MITRA_GROSIR:MARGIN_NEGATIF",
    ]);
  });

  it("pagar Satuan ≥ Mitra Grosir ditolak; sama besar boleh (K-14)", () => {
    const tolak = nilai(d, [ubah("s1", { SATUAN: rp(1100), MITRA_GROSIR: rp(1200) })]).h;
    expect(galatSimpanHarga(tolak).map((x) => x.kode)).toContain("PAGAR_LEVEL_DILANGGAR");
    expect(tolak.sku[0]?.satuan[0]?.tayang).toBe(false);
    const sama = nilai(d, [ubah("s1", { SATUAN: rp(1200), MITRA_GROSIR: rp(1200) })]).h;
    expect(galatSimpanHarga(sama)).toEqual([]);
    expect(sama.sku[0]?.satuan[0]?.tampilan).toEqual({
      hargaSatuan: 1200,
      hargaBelanjaBareng: 1200,
    });
  });

  it("pagar Mitra ≥ Franchise (level belum aktif) tetap DITOLAK di panel (P-22 ketat, AH-02)", () => {
    const h = nilai(d, [
      ubah("s1", { SATUAN: rp(1300), MITRA_GROSIR: rp(1100), FRANCHISE: rp(1200) }),
    ]).h;
    expect(galatSimpanHarga(h).map((x) => x.kode)).toEqual(["PAGAR_LEVEL_NONAKTIF"]);
    expect(peringatanHarga(h).konfirmasi.map((x) => x.kode)).not.toContain("PAGAR_LEVEL_NONAKTIF");
    const ok = nilai(d, [
      ubah("s1", { SATUAN: rp(1300), MITRA_GROSIR: rp(1200), FRANCHISE: rp(1200) }),
    ]).h;
    expect(galatSimpanHarga(ok)).toEqual([]);
  });

  it("persen menghasilkan pecahan → HARGA_PECAHAN ditolak, tidak dibulatkan (H6/K-28)", () => {
    const d3 = data([satuan("s1", "PCS_1", 1, 333)]);
    const h = nilai(d3, [ubah("s1", { SATUAN: persen("10") })]).h;
    expect(galatSimpanHarga(h).map((x) => x.kode)).toEqual(["HARGA_PECAHAN"]);
    const ok = nilai(data([satuan("s1", "PCS_1", 1, 1000)]), [
      ubah("s1", { SATUAN: persen("12,5") }),
    ]).h;
    expect(ok.sku[0]?.satuan[0]?.tampilan?.hargaSatuan).toBe(1125);
  });

  it("persen salah format → galat struktural FORMAT_PERSEN per isian", () => {
    const t = terapkanUbahHarga(d, { satuan: [ubah("s1", { SATUAN: persen("1,234") })] }, "local");
    expect(t.ok).toBe(false);
    if (!t.ok) expect(t.galat[0]).toMatchObject({ kode: "FORMAT_PERSEN", level: "SATUAN" });
  });

  it("modal kosong + isian RUPIAH melanggar pagar level tetap ditolak", () => {
    const d0 = data([satuan("s1", "PCS_1", 1, null)]);
    const h = nilai(d0, [ubah("s1", { SATUAN: rp(1000), MITRA_GROSIR: rp(2000) })]).h;
    expect(galatSimpanHarga(h)).toEqual([
      expect.objectContaining({ kode: "PAGAR_LEVEL_DILANGGAR", level: "MITRA_GROSIR" }),
    ]);
  });

  it("pagar kemasan (P-14): per pcs dus lebih mahal dari 1 pcs ditolak", () => {
    const d2 = data([satuan("s1", "PCS_1", 1, 1000), satuan("s2", "LUSIN", 12, 11000)]);
    const h = nilai(d2, [ubah("s1", { SATUAN: rp(1100) }), ubah("s2", { SATUAN: rp(14000) })]).h;
    expect(galatSimpanHarga(h).map((x) => x.kode)).toContain("PAGAR_KEMASAN_DILANGGAR");
  });

  it("PPN belum dikonfigurasi (K-46): produk kena PPN tidak tayang, bukan galat simpan", () => {
    const d4 = data([satuan("s1", "PCS_1", 1, 1000)], { bebasPpn: false });
    const h = nilai(d4, [ubah("s1", { SATUAN: rp(1200) })]).h;
    expect(h.sku[0]?.satuan[0]?.tayang).toBe(false);
    expect(galatSimpanHarga(h)).toEqual([]);
  });
});

describe("mode sumber modal", () => {
  it("modal hanya mode lokal; timpaan hanya mode Gudang (P-25)", () => {
    const d = data([satuan("s1", "PCS_1", 1, null)]);
    const a = terapkanUbahHarga(d, { satuan: [ubah("s1", {}, { modalRp: 1000 })] }, "gudang");
    expect(!a.ok && a.galat[0]?.kode).toBe("MODAL_DARI_GUDANG");
    const b = terapkanUbahHarga(
      d,
      {
        satuan: [
          ubah("s1", {}, { timpaan: { modalRp: 1, catatan: "uji", kedaluwarsaPada: null } }),
        ],
      },
      "local",
    );
    expect(!b.ok && b.galat[0]?.kode).toBe("TIMPAAN_HANYA_GUDANG");
  });

  it("timpaan menggantikan modal Gudang (sama dengan katalog)", () => {
    const d = data([
      satuan("s1", "PCS_1", 1, 1000, {
        modal: { modalRp: 1000, sumber: "GUDANG", dataPada: KINI },
      }),
    ]);
    const h = nilai(
      d,
      [
        ubah(
          "s1",
          { SATUAN: rp(1100) },
          { timpaan: { modalRp: 1150, catatan: "uji", kedaluwarsaPada: null } },
        ),
      ],
      "gudang",
    ).h;
    expect(h.sku[0]?.satuan[0]?.sumberModal).toBe("TIMPAAN");
    expect(galatSimpanHarga(h).map((x) => x.kode)).toEqual(["MARGIN_NEGATIF"]);
  });

  it("satuan bukan milik produk / ganda ditolak", () => {
    const d = data([satuan("s1", "PCS_1", 1, null)]);
    const t = terapkanUbahHarga(
      d,
      { satuan: [ubah("x", {}), ubah("s1", {}), ubah("s1", {})] },
      "local",
    );
    expect(!t.ok && t.galat.map((g) => g.kode).sort()).toEqual([
      "SATUAN_BUKAN_MILIK",
      "SATUAN_GANDA",
    ]);
  });
});

describe("pratinjau = kartu = detail (PG-6)", () => {
  it("harga tampil panel identik dengan susunKatalog untuk data yang sama", () => {
    const { data: d, h } = nilai(data([satuan("s1", "PCS_1", 1, 1000)]), [
      ubah("s1", { SATUAN: persen("20"), MITRA_GROSIR: rp(1150) }),
    ]);
    const s0 = wajib(wajib(d.sku[0]).satuan[0]);
    const snap = susunKatalog({
      data: {
        kategori: [
          {
            id: "k-sembako",
            indukId: null,
            kode: "sembako",
            nama: "Sembako",
            urutan: 0,
            aktif: true,
          },
          {
            id: "k-gula",
            indukId: "k-sembako",
            kode: "gula",
            nama: "Gula",
            urutan: 0,
            aktif: true,
          },
        ],
        produk: [
          {
            id: "p1",
            kategoriId: "k-gula",
            nama: "Gula Uji",
            deskripsi: null,
            gambarUrl: null,
            bebasPpn: true,
            tinjauanKategori: "TIDAK_PERLU",
            aktif: true,
          },
        ],
        sku: [
          {
            id: "sku1",
            produkId: "p1",
            kodeSku: "GU-1",
            namaVarian: null,
            satuanDasar: "pcs",
            aktifDiSumber: true,
          },
        ],
        satuanJual: [
          {
            id: "s1",
            skuId: "sku1",
            jenis: "PCS_1",
            isiSatuanDasar: 1,
            moqMitraGrosir: null,
            bolehGrup: true,
          },
        ],
        hargaLevel: s0.harga,
        timpaanModal: [],
      },
      stok: new Map(),
      modal: new Map([["sku1\u0000PCS_1", { modal: 1000, dataPada: KINI }]]),
      reservasi: new Map(),
      sumber: "local",
      maksUmurDataMenit: 15,
      konfigurasiHarga: K,
      sekarang: KINI,
    });
    const kartu = snap.produk[0]?.utama.harga;
    const detail = snap.produkPerId.get("p1")?.varian[0]?.satuan[0]?.harga;
    expect(kartu).toEqual({ hargaSatuan: 1200, hargaBelanjaBareng: 1150 });
    expect(detail).toEqual(kartu);
    expect(h.sku[0]?.satuan[0]?.tampilan).toEqual(kartu);
    expect(tampilanHargaKatalog(wajib(wajib(h.sku[0]).satuan[0]).tabel)).toEqual(kartu);
    expect(h.sku[0]?.satuan[0]?.hematGrupRp).toBe(50);
  });
});

describe("peringatan & konfirmasi", () => {
  it("perubahan tayang terdeteksi dua arah", () => {
    const d = data([satuan("s1", "PCS_1", 1, 1000)]);
    const awal = nilai(d, [ubah("s1", { SATUAN: rp(1200) })]);
    const kosong = nilai(awal.data, [ubah("s1", {})]);
    expect(perubahanTayang(awal.h, kosong.h)).toEqual([
      expect.objectContaining({ satuanJualId: "s1", dari: true, ke: false }),
    ]);
    expect(perubahanTayang(kosong.h, awal.h)[0]).toMatchObject({ dari: false, ke: true });
  });

  it("tanda konfirmasi deterministik (urutan tidak berpengaruh)", () => {
    const t = [{ satuanJualId: "b", label: "", dari: true, ke: false }];
    const p = [{ satuanJualId: "a", level: null, kode: "MOQ_TIDAK_VALID", pesan: "" }];
    expect(tandaKonfirmasi(p, t, [])).toBe(tandaKonfirmasi([...p], [...t], []));
    expect(tandaKonfirmasi([], [], [])).toBe("");
  });

  it("dampak promo: harga turun membuat diskon aktif dibatasi/terblokir → peringatan baru", () => {
    const aturan: AturanDiskon = {
      id: "a1",
      nama: "Diskon uji",
      labelTampil: null,
      jenis: "PERSEN",
      nilaiBp: 1000,
      nilaiRp: null,
      cakupanJenis: "SEMUA",
      cakupanIds: [],
      level: null,
      minimalBelanjaRp: null,
      berlakuMulai: new Date("2026-01-01"),
      berlakuSampai: new Date("2027-01-01"),
      kuota: null,
      terpakai: 0,
      maksPerAkun: null,
      aktif: true,
    };
    const promo = { batasBawahBp: 500 };
    const d = data([satuan("s1", "PCS_1", 1, 1000)]);
    const lama = nilai(d, [ubah("s1", { SATUAN: rp(2000) })]).h;
    const baru = nilai(d, [ubah("s1", { SATUAN: rp(1050) })]).h;
    const dl = dampakPromoHarga(lama, [aturan], promo, K);
    const db = dampakPromoHarga(baru, [aturan], promo, K);
    expect(dl).toEqual([]);
    expect(db).toEqual([expect.objectContaining({ aturanId: "a1", status: "TERBLOKIR" })]);
    expect(dampakPromoBaru(dl, db)).toHaveLength(1);
    expect(dampakPromoBaru(db, db)).toHaveLength(0);
    expect(dampakPromoHarga(baru, [aturan], { batasBawahBp: null }, K)).toEqual([]);
  });

  it("markup tampilan dari modal", () => {
    expect(markupBp(1125, 1000)).toBe(1250);
    expect(markupBp(null, 1000)).toBeNull();
    expect(markupBp(1000, null)).toBeNull();
  });

  it("snapshot log memuat nilai sebelum/sesudah tanpa PII", () => {
    const d = data([satuan("s1", "PCS_1", 1, 1000)]);
    const s = snapshotLogHarga(nilai(d, [ubah("s1", { SATUAN: rp(1200) })]).data);
    expect(JSON.stringify(s)).toContain('"rupiah":1200');
    expect(s).toMatchObject({ bebasPpn: true });
  });
});

describe("status tayang di luar engine (sama dengan katalog)", () => {
  it("produk nonaktif / kategori terlarang → tidak tayang walau harga valid", () => {
    const d = data([satuan("s1", "PCS_1", 1, 1000)], { aktif: false });
    const h = nilai(d, [ubah("s1", { SATUAN: rp(1200) })]).h;
    expect(h.sku[0]?.satuan[0]?.alasanLuar).toEqual(["PRODUK_NONAKTIF"]);
    expect(h.sku[0]?.satuan[0]?.tayang).toBe(false);
    const rokok: DataHargaProduk = {
      ...data([satuan("s1", "PCS_1", 1, 1000)]),
      kategori: { id: "k", kode: "rokok-kretek", aktif: true, induk: null },
    };
    const h2 = nilai(rokok, [ubah("s1", { SATUAN: rp(1200) })]).h;
    expect(h2.sku[0]?.satuan[0]?.tayang).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------
// Tes properti (PRNG berbenih, tanpa dependensi baru): untuk isian ACAK apa pun, simpan yang LOLOS
// `galatSimpanHarga` tidak pernah punya harga ≤ modal dan selalu urut Satuan ≥ Mitra Grosir ≥ Franchise.
// ---------------------------------------------------------------------------------------------
describe("properti: tidak ada harga di bawah modal & pagar urut (T-037)", () => {
  function prng(benih: number) {
    let x = benih >>> 0 || 1;
    return () => {
      x ^= x << 13;
      x >>>= 0;
      x ^= x >>> 17;
      x ^= x << 5;
      x >>>= 0;
      return x / 0x100000000;
    };
  }
  const LEVEL = ["SATUAN", "MITRA_GROSIR", "FRANCHISE"] as const;

  it("2.000 kombinasi acak: lolos ⇒ semua harga > modal dan urut; kartu = harga Satuan/Mitra", () => {
    const acak = prng(20261219);
    const int = (a: number, b: number) => a + Math.floor(acak() * (b - a + 1));
    let lolos = 0;
    let ditolak = 0;
    for (let n = 0; n < 2000; n++) {
      const modal = acak() < 0.15 ? null : int(1, 50) * 100;
      const isian = (): IsianSelAdmin | null => {
        const r = acak();
        if (r < 0.25) return null;
        if (r < 0.6) return rp(int(1, 7000));
        const bulat = int(1, 80);
        const desimal = acak() < 0.5 ? "" : `,${String(int(0, 99)).padStart(2, "0")}`;
        return persen(`${String(bulat)}${desimal}`);
      };
      const sel = { SATUAN: isian(), MITRA_GROSIR: isian(), FRANCHISE: isian() };
      const t = terapkanUbahHarga(
        data([satuan("s1", "PCS_1", 1, modal)]),
        { satuan: [ubah("s1", sel)] },
        "local",
      );
      if (!t.ok) {
        ditolak++;
        continue;
      }
      const h = nilaiPanelHarga(t.data, K, KINI);
      if (galatSimpanHarga(h).length > 0) {
        ditolak++;
        continue;
      }
      lolos++;
      const s = wajib(h.sku[0]?.satuan[0]);
      const harga = LEVEL.map((l) => s.tabel.sel[l].hargaTerhitung);
      if (modal !== null) {
        for (const hl of harga) if (hl !== null) expect(hl).toBeGreaterThan(modal);
      }
      for (let i = 0; i < LEVEL.length; i++) {
        for (let j = i + 1; j < LEVEL.length; j++) {
          const a = harga[i];
          const b = harga[j];
          if (a != null && b != null) expect(a).toBeGreaterThanOrEqual(b);
        }
      }
      // Tanpa modal: isian sejenis tetap urut (sama dengan lapis DB 0018).
      if (modal === null) {
        const isi = LEVEL.map((l) => sel[l]);
        for (let i = 0; i < 3; i++) {
          for (let j = i + 1; j < 3; j++) {
            const a = isi[i];
            const b = isi[j];
            if (a?.mode === "RUPIAH" && b?.mode === "RUPIAH") {
              expect(a.rupiah).toBeGreaterThanOrEqual(b.rupiah);
            }
          }
        }
      }
      if (s.tampilan) {
        expect(modal).not.toBeNull();
        expect(s.tampilan.hargaSatuan).toBeGreaterThan(modal ?? Infinity);
        if (s.tampilan.hargaBelanjaBareng !== null) {
          expect(s.tampilan.hargaSatuan).toBeGreaterThanOrEqual(s.tampilan.hargaBelanjaBareng);
          expect(s.tampilan.hargaBelanjaBareng).toBeGreaterThan(modal ?? Infinity);
        }
      }
    }
    // Pastikan kedua cabang benar-benar teruji.
    expect(lolos).toBeGreaterThan(100);
    expect(ditolak).toBeGreaterThan(100);
  });

  it("modal kosong + dua PERSEN terbalik → ditolak (urutan persen tidak bergantung modal)", () => {
    const d0 = data([satuan("s1", "PCS_1", 1, null)]);
    const h = nilai(d0, [ubah("s1", { SATUAN: persen("5"), FRANCHISE: persen("8") })]).h;
    expect(galatSimpanHarga(h)).toEqual([
      expect.objectContaining({ kode: "PAGAR_LEVEL_DILANGGAR", level: "FRANCHISE" }),
    ]);
  });
});

describe("timpaanDiBawahModalGudang (T-059, audit T-046 #7)", () => {
  const gudang = (modalRp: number | null) => ({
    modalRp,
    sumber: "GUDANG" as const,
    dataPada: KINI,
  });
  const timpaan = (modalRp: number) => ({
    modalRp,
    catatan: "nego pemasok",
    kedaluwarsaPada: null,
  });

  it("timpaan aktif < modal Gudang → ditandai", () => {
    expect(
      timpaanDiBawahModalGudang(
        satuan("s1", "PCS_1", 1, null, { modal: gudang(10_000), timpaan: timpaan(9_000) }),
      ),
    ).toBe(true);
  });

  it("sama dengan / di atas modal Gudang, tanpa timpaan, modal Gudang kosong, atau modal MANUAL → tidak", () => {
    const kasus: SatuanHargaMentah[] = [
      satuan("s1", "PCS_1", 1, null, { modal: gudang(10_000), timpaan: timpaan(10_000) }),
      satuan("s2", "PCS_1", 1, null, { modal: gudang(10_000), timpaan: timpaan(11_000) }),
      satuan("s3", "PCS_1", 1, null, { modal: gudang(10_000) }),
      satuan("s4", "PCS_1", 1, null, { modal: gudang(null), timpaan: timpaan(9_000) }),
      satuan("s5", "PCS_1", 1, 10_000, { timpaan: timpaan(9_000) }),
    ];
    expect(kasus.map(timpaanDiBawahModalGudang)).toEqual([false, false, false, false, false]);
  });
});
