// Tes aturan diskon & gratis ongkir (T-032). SEMUA ANGKA FIKTIF untuk uji (bukan diskon, modal, harga,
// tarif PPN, atau batas bawah NEKAT yang nyata). β uji = 500 bp hanya contoh bentuk K-16.
import { describe, expect, it } from "vitest";
import {
  alokasiSisaTerbesar,
  cekAturanDiskonAdmin,
  cekAturanGratisOngkirAdmin,
  evaluasiDiskon,
  evaluasiGratisOngkir,
  lantaiPagarPromo,
  levelDariJenisPelanggan,
  lolosPagarPromo,
  pengurangMaksPagar,
  pratinjauDampakDiskon,
  promoUntukProduk,
  type AturanDiskon,
  type AturanGratisOngkir,
  type BarisPromo,
  type KonfigurasiPromo,
  type KonteksPromo,
  type SatuanDampak,
} from "../index.js";

const BETA = 500; // fiktif
const KONFIG: KonfigurasiPromo = { batasBawahBp: BETA };
const SEKARANG = new Date("2026-12-10T05:00:00Z");
const KTX: KonteksPromo = { sekarang: SEKARANG, zonaId: "zona-a", levelAkun: "SATUAN" };
const PHI1 = { pembilang: 1, penyebut: 1 };
const PHI_PPN = { pembilang: 111, penyebut: 100 }; // fiktif

function diskon(ubah: Partial<AturanDiskon> = {}): AturanDiskon {
  return {
    id: "d-1",
    nama: "Uji",
    labelTampil: null,
    jenis: "PERSEN",
    nilaiBp: 1_000,
    nilaiRp: null,
    cakupanJenis: "SEMUA",
    cakupanIds: [],
    level: null,
    minimalBelanjaRp: null,
    berlakuMulai: new Date("2026-12-01T00:00:00Z"),
    berlakuSampai: new Date("2026-12-31T00:00:00Z"),
    kuota: null,
    terpakai: 0,
    maksPerAkun: null,
    aktif: true,
    ...ubah,
  };
}

function ongkirGratis(ubah: Partial<AturanGratisOngkir> = {}): AturanGratisOngkir {
  return {
    id: "g-1",
    nama: "Uji ongkir",
    minimalBelanjaRp: null,
    zonaId: null,
    level: null,
    berlakuMulai: new Date("2026-12-01T00:00:00Z"),
    berlakuSampai: new Date("2026-12-31T00:00:00Z"),
    subsidiJenis: "PENUH",
    subsidiMaksRp: null,
    kuota: null,
    terpakai: 0,
    maksPerAkun: null,
    aktif: true,
    ...ubah,
  };
}

function baris(
  id: string,
  hargaRp: number,
  qty: number,
  modalRp: number,
  ubah: Partial<BarisPromo> = {},
): BarisPromo {
  return {
    idBaris: id,
    idSatuanJual: `sj-${id}`,
    idProduk: `p-${id}`,
    kategoriIds: ["kat-sub", "kat-akar"],
    hargaRp,
    qty,
    modalRp,
    phi: PHI1,
    ...ubah,
  };
}

describe("pagar PG-3 (K-16, K-28)", () => {
  it("lantai = ⌈M × q × φ × (1+β)⌉, dibanding nilai tanpa PPN", () => {
    expect(lantaiPagarPromo({ hargaRp: 20_000, qty: 2, modalRp: 10_000, phi: PHI1 }, BETA)).toBe(
      21_000n,
    );
    // φ 111/100: lantai termasuk PPN = 10.000 × 1,11 × 1,05 = 11.655
    expect(lantaiPagarPromo({ hargaRp: 20_000, qty: 1, modalRp: 10_000, phi: PHI_PPN }, BETA)).toBe(
      11_655n,
    );
    // pecahan dibulatkan ke atas: 333 × 1,05 = 349,65 → 350
    expect(lantaiPagarPromo({ hargaRp: 400, qty: 1, modalRp: 333, phi: PHI1 }, BETA)).toBe(350n);
  });

  it("pengurang maks 0 bila sudah di bawah batas, masukan rusak, atau β kosong", () => {
    expect(pengurangMaksPagar({ hargaRp: 10_400, qty: 1, modalRp: 10_000, phi: PHI1 }, BETA)).toBe(
      0n,
    );
    expect(pengurangMaksPagar({ hargaRp: 1.5, qty: 1, modalRp: 1, phi: PHI1 }, BETA)).toBe(0n);
    expect(pengurangMaksPagar({ hargaRp: 20_000, qty: 1, modalRp: 10_000, phi: PHI1 }, null)).toBe(
      0n,
    );
    expect(pengurangMaksPagar({ hargaRp: 20_000, qty: 1, modalRp: 10_000, phi: PHI1 }, -1)).toBe(
      0n,
    );
  });

  it("alokasi sisa terbesar: Σ = total persis, seri → id terkecil (TC-HE-24)", () => {
    const m = alokasiSisaTerbesar(100n, [
      { id: "c", w: 1n },
      { id: "a", w: 1n },
      { id: "b", w: 1n },
    ]);
    expect([m.get("a"), m.get("b"), m.get("c")]).toEqual([34n, 33n, 33n]);
    expect(alokasiSisaTerbesar(0n, [{ id: "a", w: 5n }]).get("a")).toBe(0n);
  });
});

describe("evaluasiDiskon", () => {
  it("persen atas TOTAL cakupan (K-21), pecahan dibuang (K-28), dibagi proporsional", () => {
    const b = [baris("1", 10_005, 1, 5_000), baris("2", 20_000, 2, 10_000)];
    const h = evaluasiDiskon(b, [diskon({ nilaiBp: 1_000 })], KTX, KONFIG);
    // S = 50.005 → 10% = 5.000,5 → 5.000
    expect(h.subtotalRp).toBe(50_005);
    expect(h.totalPotonganRp).toBe(5_000);
    expect(h.aturanId).toBe("d-1");
    expect(h.baris.reduce((s, x) => s + x.potonganRp, 0)).toBe(5_000);
    expect(h.baris.map((x) => x.potonganRp)).toEqual([1_000, 4_000]);
  });

  it("nominal tidak melebihi subtotal cakupan; cakupan PRODUK hanya baris produk itu", () => {
    const b = [baris("1", 30_000, 1, 10_000), baris("2", 30_000, 1, 10_000)];
    const h = evaluasiDiskon(
      b,
      [
        diskon({
          jenis: "NOMINAL",
          nilaiBp: null,
          nilaiRp: 5_000,
          cakupanJenis: "PRODUK",
          cakupanIds: ["p-2"],
        }),
      ],
      KTX,
      KONFIG,
    );
    expect(h.baris.map((x) => x.potonganRp)).toEqual([0, 5_000]);
  });

  it("cakupan KATEGORI cocok dengan kategori induk", () => {
    const b = [
      baris("1", 30_000, 1, 10_000, { kategoriIds: ["lain"] }),
      baris("2", 30_000, 1, 10_000),
    ];
    const h = evaluasiDiskon(
      b,
      [diskon({ cakupanJenis: "KATEGORI", cakupanIds: ["kat-akar"] })],
      KTX,
      KONFIG,
    );
    expect(h.baris.map((x) => x.potonganRp)).toEqual([0, 3_000]);
  });

  it("dibatasi sampai pagar per baris; sisa TIDAK dipindah (TC-HE-23)", () => {
    // baris 1: harga 10.600, modal 10.000 → lantai 10.500 → maks 100
    const b = [baris("1", 10_600, 1, 10_000), baris("2", 10_600, 1, 1_000)];
    const h = evaluasiDiskon(b, [diskon({ nilaiBp: 5_000 })], KTX, KONFIG);
    expect(h.baris[0]).toEqual({ idBaris: "1", potonganRp: 100, dibatasiPagar: true });
    expect(h.baris[1]).toEqual({ idBaris: "2", potonganRp: 5_300, dibatasiPagar: false });
    expect(h.totalPotonganRp).toBe(5_400);
    expect(h.peringatanAdmin).toEqual([
      expect.objectContaining({ kode: "PROMO_DIBATASI", idSatuanJual: "sj-1", aturanId: "d-1" }),
    ]);
  });

  it("semua baris di batas → TERBLOKIR, tanpa potongan, peringatan admin", () => {
    const h = evaluasiDiskon([baris("1", 10_400, 1, 10_000)], [diskon()], KTX, KONFIG);
    expect(h.aturanId).toBeNull();
    expect(h.kandidat[0]).toMatchObject({
      status: "TIDAK_BERLAKU",
      alasan: "TERBLOKIR_PAGAR_MODAL",
    });
    expect(h.peringatanAdmin[0]?.kode).toBe("PROMO_TERBLOKIR");
  });

  it("tidak menumpuk (P-15, TC-HE-22): satu aturan dengan potongan terbesar SETELAH pagar", () => {
    const b = [baris("1", 10_600, 1, 10_000), baris("2", 20_000, 1, 1_000, { idProduk: "p-x" })];
    const besarTapiTerpotong = diskon({
      id: "d-a",
      nilaiBp: 9_000,
      cakupanJenis: "PRODUK",
      cakupanIds: ["p-1"],
    });
    const kecil = diskon({ id: "d-b", nilaiBp: 1_000 });
    const h = evaluasiDiskon(b, [besarTapiTerpotong, kecil], KTX, KONFIG);
    expect(h.aturanId).toBe("d-b");
    expect(h.kandidat.find((k) => k.aturanId === "d-a")).toMatchObject({
      status: "KALAH",
      nilaiRp: 100,
    });
    // seri → id terkecil
    const seri = evaluasiDiskon(b, [kecil, { ...kecil, id: "d-0" }], KTX, KONFIG);
    expect(seri.aturanId).toBe("d-0");
  });

  it("syarat: nonaktif, periode [mulai, sampai), level, zona, kuota, per akun, minimal belanja", () => {
    const b = [baris("1", 30_000, 1, 10_000)];
    const alasan = (a: AturanDiskon, k: KonteksPromo = KTX) =>
      evaluasiDiskon(b, [a], k, KONFIG).kandidat[0]?.alasan;
    expect(alasan(diskon({ aktif: false }))).toBe("NONAKTIF");
    expect(alasan(diskon({ berlakuSampai: SEKARANG }))).toBe("DI_LUAR_PERIODE");
    expect(alasan(diskon({ berlakuMulai: SEKARANG }))).toBeNull();
    expect(alasan(diskon({ level: "MITRA_GROSIR" }))).toBe("LEVEL_TIDAK_COCOK");
    expect(alasan(diskon({ cakupanJenis: "LEVEL", level: "SATUAN" }))).toBeNull();
    expect(alasan(diskon({ cakupanJenis: "ZONA", cakupanIds: ["zona-b"] }))).toBe(
      "ZONA_TIDAK_COCOK",
    );
    expect(alasan(diskon({ cakupanJenis: "ZONA", cakupanIds: ["zona-a"] }))).toBeNull();
    expect(alasan(diskon({ kuota: 3, terpakai: 3 }))).toBe("KUOTA_HABIS");
    expect(alasan(diskon({ kuota: 3, terpakai: 2 }))).toBeNull();
    expect(
      alasan(diskon({ maksPerAkun: 1 }), { ...KTX, pemakaianAkun: new Map([["d-1", 1]]) }),
    ).toBe("BATAS_PER_AKUN_TERCAPAI");
    expect(alasan(diskon({ minimalBelanjaRp: 30_001 }))).toBe("MINIMAL_BELANJA_BELUM_TERCAPAI");
    expect(alasan(diskon({ minimalBelanjaRp: 30_000 }))).toBeNull();
    expect(alasan(diskon({ nilaiBp: null }))).toBe("NILAI_TIDAK_VALID");
    expect(alasan(diskon({ nilaiBp: 10_000 }))).toBe("NILAI_TIDAK_VALID");
    expect(alasan(diskon({ jenis: "NOMINAL", nilaiBp: null, nilaiRp: 0.5 }))).toBe(
      "NILAI_TIDAK_VALID",
    );
    expect(alasan(diskon({ cakupanJenis: "PRODUK", cakupanIds: ["lain"] }))).toBe(
      "TIDAK_ADA_BARANG_DALAM_CAKUPAN",
    );
    expect(alasan(diskon({ nilaiBp: 1 }), KTX)).toBeNull();
    expect(
      evaluasiDiskon([baris("1", 50, 1, 10)], [diskon({ nilaiBp: 1 })], KTX, KONFIG).kandidat[0]
        ?.alasan,
    ).toBe("POTONGAN_NOL");
  });

  it("β belum diatur → gagal tertutup: tanpa potongan + peringatan admin", () => {
    const h = evaluasiDiskon([baris("1", 30_000, 1, 10_000)], [diskon()], KTX, {
      batasBawahBp: null,
    });
    expect(h.totalPotonganRp).toBe(0);
    expect(h.kandidat[0]?.alasan).toBe("BATAS_PROMO_BELUM_DIATUR");
    expect(h.peringatanAdmin[0]?.kode).toBe("BATAS_PROMO_BELUM_DIATUR");
  });

  it("baris rusak / idBaris ganda → tanpa potongan", () => {
    const h = evaluasiDiskon(
      [baris("1", 30_000, 1, 10_000), baris("1", 30_000, 1, 10_000)],
      [diskon()],
      KTX,
      KONFIG,
    );
    expect(h.totalPotonganRp).toBe(0);
    expect(
      evaluasiDiskon([baris("1", 30_000, 0, 10_000)], [diskon()], KTX, KONFIG).totalPotonganRp,
    ).toBe(0);
  });

  it("level member dari jenis pelanggan (DS-03)", () => {
    expect(levelDariJenisPelanggan("PERORANGAN")).toBe("SATUAN");
    expect(levelDariJenisPelanggan("MITRA_GROSIR")).toBe("MITRA_GROSIR");
    expect(levelDariJenisPelanggan("lain")).toBeNull();
  });
});

describe("evaluasiGratisOngkir", () => {
  const b = [baris("1", 20_000, 1, 10_000), baris("2", 10_000, 2, 5_000)];
  const tanpaDiskon = b.map((x) => ({ idBaris: x.idBaris, potonganRp: 0 }));

  it("PENUH: subsidi = ongkir, dibagi menurut harga barang (P-20)", () => {
    const h = evaluasiGratisOngkir(b, tanpaDiskon, 9_001, [ongkirGratis()], KTX, KONFIG);
    expect(h.status).toBe("BERLAKU");
    expect(h.subsidiRp).toBe(9_001);
    expect(h.totalOngkirRp).toBe(0);
    expect(h.baris.reduce((s, x) => s + x.subsidiRp, 0)).toBe(9_001);
  });

  it("MAKS: subsidi = min(ongkir, maks)", () => {
    const h = evaluasiGratisOngkir(
      b,
      tanpaDiskon,
      9_000,
      [ongkirGratis({ subsidiJenis: "MAKS", subsidiMaksRp: 4_000 })],
      KTX,
      KONFIG,
    );
    expect([h.subsidiRp, h.totalOngkirRp]).toEqual([4_000, 5_000]);
  });

  it("minimal belanja dihitung SESUDAH diskon (P-13, TC-HE-35)", () => {
    const a = [ongkirGratis({ minimalBelanjaRp: 40_000 })];
    expect(evaluasiGratisOngkir(b, tanpaDiskon, 5_000, a, KTX, KONFIG).status).toBe("BERLAKU");
    const dis = [
      { idBaris: "1", potonganRp: 1 },
      { idBaris: "2", potonganRp: 0 },
    ];
    const h = evaluasiGratisOngkir(b, dis, 5_000, a, KTX, KONFIG);
    expect(h.status).toBe("TIDAK_BERLAKU");
    expect(h.kandidat[0]?.alasan).toBe("MINIMAL_BELANJA_BELUM_TERCAPAI");
  });

  it("pagar gagal → TIDAK_MEMENUHI_SYARAT + alasan + jalan keluar, ongkir normal (P-27, TC-HE-36)", () => {
    const tipis = [baris("1", 10_600, 1, 10_000)];
    const h = evaluasiGratisOngkir(
      tipis,
      [{ idBaris: "1", potonganRp: 0 }],
      5_000,
      [ongkirGratis()],
      KTX,
      KONFIG,
    );
    expect(h.status).toBe("TIDAK_MEMENUHI_SYARAT");
    expect(h.totalOngkirRp).toBe(5_000);
    expect(h.alasan).toEqual([
      expect.objectContaining({ kode: "TERBLOKIR_PAGAR_MODAL", idBaris: "1" }),
    ]);
    expect(h.jalanKeluar).toEqual(["AMBIL_DI_DROP_POINT", "BAYAR_ONGKIR_NORMAL"]);
    expect(h.peringatanAdmin[0]?.kode).toBe("GRATIS_ONGKIR_TIDAK_MEMENUHI_SYARAT");
  });

  it("pagar memakai potongan diskon + subsidi bersama", () => {
    const x = [baris("1", 11_000, 1, 10_000)]; // lantai 10.500 → ruang 500
    const a = [ongkirGratis({ subsidiJenis: "MAKS", subsidiMaksRp: 300 })];
    expect(
      evaluasiGratisOngkir(x, [{ idBaris: "1", potonganRp: 200 }], 1_000, a, KTX, KONFIG).status,
    ).toBe("BERLAKU");
    expect(
      evaluasiGratisOngkir(x, [{ idBaris: "1", potonganRp: 201 }], 1_000, a, KTX, KONFIG).status,
    ).toBe("TIDAK_MEMENUHI_SYARAT");
  });

  it("drop point (ongkir 0), zona, β kosong, satu aturan terbesar dipakai", () => {
    expect(evaluasiGratisOngkir(b, tanpaDiskon, 0, [ongkirGratis()], KTX, KONFIG).status).toBe(
      "TIDAK_BERLAKU",
    );
    expect(
      evaluasiGratisOngkir(b, tanpaDiskon, 5_000, [ongkirGratis({ zonaId: "zona-b" })], KTX, KONFIG)
        .kandidat[0]?.alasan,
    ).toBe("ZONA_TIDAK_COCOK");
    const beta = evaluasiGratisOngkir(b, tanpaDiskon, 5_000, [ongkirGratis()], KTX, {
      batasBawahBp: null,
    });
    expect([beta.status, beta.peringatanAdmin[0]?.kode]).toEqual([
      "TIDAK_BERLAKU",
      "BATAS_PROMO_BELUM_DIATUR",
    ]);
    const dua = evaluasiGratisOngkir(
      b,
      tanpaDiskon,
      5_000,
      [
        ongkirGratis({ id: "g-kecil", subsidiJenis: "MAKS", subsidiMaksRp: 1_000 }),
        ongkirGratis({ id: "g-penuh" }),
      ],
      KTX,
      KONFIG,
    );
    expect([dua.aturanId, dua.subsidiRp]).toEqual(["g-penuh", 5_000]);
  });

  it("potongan tidak cocok dengan baris → tanpa subsidi (gagal tertutup)", () => {
    expect(evaluasiGratisOngkir(b, [], 5_000, [ongkirGratis()], KTX, KONFIG).status).toBe(
      "TIDAK_BERLAKU",
    );
    expect(
      evaluasiGratisOngkir(
        b,
        [
          { idBaris: "1", potonganRp: 999_999 },
          { idBaris: "2", potonganRp: 0 },
        ],
        5_000,
        [ongkirGratis()],
        KTX,
        KONFIG,
      ).status,
    ).toBe("TIDAK_BERLAKU");
  });
});

describe("pratinjau dampak & promo kartu (§6.4, U-09)", () => {
  const satuan: SatuanDampak[] = [
    {
      idSatuanJual: "s-aman",
      idProduk: "p-1",
      kategoriIds: ["k1"],
      modalRp: 1_000,
      phi: PHI1,
      harga: [{ level: "SATUAN", hargaRp: 2_000 }],
    },
    {
      idSatuanJual: "s-batas",
      idProduk: "p-2",
      kategoriIds: ["k1"],
      modalRp: 10_000,
      phi: PHI1,
      harga: [{ level: "SATUAN", hargaRp: 10_600 }],
    },
    {
      idSatuanJual: "s-blok",
      idProduk: "p-3",
      kategoriIds: ["k2"],
      modalRp: 10_000,
      phi: PHI1,
      harga: [{ level: "MITRA_GROSIR", hargaRp: 10_400 }],
    },
  ];

  it("AMAN / DIBATASI / TERBLOKIR per satuan & level", () => {
    const h = pratinjauDampakDiskon(diskon({ nilaiBp: 1_000 }), satuan, KONFIG);
    expect([h.aman, h.dibatasi, h.terblokir, h.tolak]).toEqual([1, 1, 1, false]);
    expect(h.peringatan.map((x) => [x.idSatuanJual, x.status])).toEqual([
      ["s-batas", "DIBATASI"],
      ["s-blok", "TERBLOKIR"],
    ]);
  });

  it("semua terdampak terblokir → tolak; β kosong → tolak; tanpa terdampak → tidak tolak", () => {
    expect(
      pratinjauDampakDiskon(
        diskon({ cakupanJenis: "KATEGORI", cakupanIds: ["k2"] }),
        satuan,
        KONFIG,
      ).tolak,
    ).toBe(true);
    expect(pratinjauDampakDiskon(diskon(), satuan, { batasBawahBp: null })).toMatchObject({
      tolak: true,
      batasBawahDiatur: false,
    });
    expect(
      pratinjauDampakDiskon(
        diskon({ cakupanJenis: "PRODUK", cakupanIds: ["p-x"] }),
        satuan,
        KONFIG,
      ),
    ).toMatchObject({
      tolak: false,
      jumlahTerdampak: 0,
    });
  });

  it("promo kartu: label saja (bawaan 'Promo'), berakhir paling awal, tanpa aturan terblokir/zona lain", () => {
    const k = { sekarang: SEKARANG, zonaId: null };
    const p1 = { idProduk: "p-1", kategoriIds: ["k1"], satuan: satuan.slice(0, 1) };
    const awal = diskon({
      id: "d-z",
      labelTampil: "Hemat Akhir Tahun",
      berlakuSampai: new Date("2026-12-20T00:00:00Z"),
    });
    expect(promoUntukProduk([diskon(), awal], p1, k, KONFIG)).toEqual({
      aturanId: "d-z",
      label: "Hemat Akhir Tahun",
      berlakuSampai: new Date("2026-12-20T00:00:00Z"),
    });
    expect(promoUntukProduk([diskon()], p1, k, KONFIG)?.label).toBe("Promo");
    const p3 = { idProduk: "p-3", kategoriIds: ["k2"], satuan: satuan.slice(2, 3) };
    expect(promoUntukProduk([diskon()], p3, k, KONFIG)).toBeNull();
    expect(
      promoUntukProduk([diskon({ cakupanJenis: "ZONA", cakupanIds: ["zona-a"] })], p1, k, KONFIG),
    ).toBeNull();
    expect(
      promoUntukProduk(
        [diskon({ cakupanJenis: "ZONA", cakupanIds: ["zona-a"] })],
        p1,
        { ...k, zonaId: "zona-a" },
        KONFIG,
      ),
    ).not.toBeNull();
    expect(promoUntukProduk([diskon({ level: "MITRA_GROSIR" })], p1, k, KONFIG)).toBeNull();
    expect(promoUntukProduk([diskon({ kuota: 1, terpakai: 1 })], p1, k, KONFIG)).toBeNull();
    expect(promoUntukProduk([diskon()], p1, k, { batasBawahBp: null })).toBeNull();
  });
});

describe("cek simpan admin", () => {
  const dasar = {
    nama: "Uji",
    labelTampil: null,
    jenis: "PERSEN" as const,
    nilaiBp: null,
    nilaiRp: null,
    cakupanJenis: "SEMUA" as const,
    cakupanIds: [],
    level: null,
    minimalBelanjaRp: null,
    berlakuMulai: new Date("2026-12-01T00:00:00Z"),
    berlakuSampai: new Date("2026-12-02T00:00:00Z"),
    kuota: null,
    maksPerAkun: null,
    aktif: false,
  };
  it("nonaktif boleh kosong; aktif wajib nilai; cakupan & periode & kuota", () => {
    expect(cekAturanDiskonAdmin(dasar).ok).toBe(true);
    expect(cekAturanDiskonAdmin({ ...dasar, aktif: true }).ok).toBe(false);
    expect(cekAturanDiskonAdmin({ ...dasar, aktif: true, nilaiBp: 100 }).ok).toBe(true);
    expect(cekAturanDiskonAdmin({ ...dasar, nilaiRp: 100 }).ok).toBe(false);
    expect(cekAturanDiskonAdmin({ ...dasar, cakupanJenis: "PRODUK" }).ok).toBe(false);
    expect(cekAturanDiskonAdmin({ ...dasar, cakupanIds: ["x"] }).ok).toBe(false);
    expect(
      cekAturanDiskonAdmin({ ...dasar, cakupanJenis: "PRODUK", cakupanIds: ["x", "x"] }).ok,
    ).toBe(false);
    expect(cekAturanDiskonAdmin({ ...dasar, cakupanJenis: "LEVEL" }).ok).toBe(false);
    expect(cekAturanDiskonAdmin({ ...dasar, berlakuSampai: dasar.berlakuMulai }).ok).toBe(false);
    expect(cekAturanDiskonAdmin({ ...dasar, kuota: 2 }, 3).ok).toBe(false);
    const g = {
      nama: "g",
      minimalBelanjaRp: null,
      zonaId: null,
      level: null,
      berlakuMulai: dasar.berlakuMulai,
      berlakuSampai: dasar.berlakuSampai,
      subsidiJenis: "MAKS" as const,
      subsidiMaksRp: null,
      kuota: null,
      maksPerAkun: null,
      aktif: true,
    };
    expect(cekAturanGratisOngkirAdmin(g).ok).toBe(false);
    expect(cekAturanGratisOngkirAdmin({ ...g, aktif: false }).ok).toBe(true);
    expect(cekAturanGratisOngkirAdmin({ ...g, subsidiJenis: "PENUH", subsidiMaksRp: 5 }).ok).toBe(
      false,
    );
  });
});

// ---------------------------------------------------------------- properti (PRNG berbenih)

function prng(benih: number) {
  let s = benih >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("properti", () => {
  it("hasil tidak pernah di bawah modal (dan β bila ada promo); Σ potongan ≤ subtotal; Σ subsidi ≤ ongkir", () => {
    const acak = prng(32_032);
    const int = (a: number, b: number) => a + Math.floor(acak() * (b - a + 1));
    for (let kasus = 0; kasus < 2_000; kasus++) {
      const beta = int(0, 3_000);
      const n = int(1, 6);
      const daftar: BarisPromo[] = [];
      for (let i = 0; i < n; i++) {
        const modal = int(1, 2_000_000);
        const phi = acak() < 0.5 ? PHI1 : PHI_PPN;
        // harga > modal × φ (PG-1), kadang hanya sedikit di atasnya
        const minHarga = Math.ceil((modal * phi.pembilang) / phi.penyebut) + 1;
        const harga = acak() < 0.3 ? minHarga + int(0, 50) : minHarga + int(0, modal * 2);
        daftar.push(
          baris(String(i), harga, int(1, 500), modal, {
            phi,
            idProduk: `p-${String(int(0, 3))}`,
            kategoriIds: [`k-${String(int(0, 2))}`],
          }),
        );
      }
      const aturan: AturanDiskon[] = [];
      for (let j = 0; j < int(1, 3); j++) {
        const persen = acak() < 0.5;
        aturan.push(
          diskon({
            id: `d-${String(j)}`,
            jenis: persen ? "PERSEN" : "NOMINAL",
            nilaiBp: persen ? int(1, 9_999) : null,
            nilaiRp: persen ? null : int(1, 50_000_000),
            cakupanJenis: acak() < 0.5 ? "SEMUA" : "KATEGORI",
            cakupanIds: [],
            ...(acak() < 0.5
              ? {}
              : { cakupanJenis: "KATEGORI" as const, cakupanIds: [`k-${String(int(0, 2))}`] }),
            minimalBelanjaRp: acak() < 0.2 ? int(1, 10_000_000) : null,
          }),
        );
      }
      const konfig = { batasBawahBp: beta };
      const h = evaluasiDiskon(daftar, aturan, KTX, konfig);
      expect(h.totalPotonganRp).toBeLessThanOrEqual(h.subtotalRp);
      expect(h.baris.reduce((s, x) => s + x.potonganRp, 0)).toBe(h.totalPotonganRp);
      const ongkir = int(0, 200_000);
      const g = evaluasiGratisOngkir(
        daftar,
        h.baris,
        ongkir,
        [
          ongkirGratis({
            subsidiJenis: acak() < 0.5 ? "PENUH" : "MAKS",
            subsidiMaksRp: null,
            ...(acak() < 0.5
              ? { subsidiJenis: "MAKS" as const, subsidiMaksRp: int(1, 100_000) }
              : {}),
          }),
        ],
        KTX,
        konfig,
      );
      expect(g.subsidiRp).toBeLessThanOrEqual(ongkir);
      expect(g.baris.reduce((s, x) => s + x.subsidiRp, 0)).toBe(g.subsidiRp);
      expect(g.totalOngkirRp).toBe(ongkir - g.subsidiRp);
      daftar.forEach((b, i) => {
        const p = BigInt(h.baris[i]?.potonganRp ?? 0) + BigInt(g.baris[i]?.subsidiRp ?? 0);
        // Tidak pernah di bawah modal (tanpa PPN, K-28) …
        expect(lolosPagarPromo(b, p, 0)).toBe(true);
        // … dan bila ada promo, ≥ modal × (1 + β).
        if (p > 0n) expect(lolosPagarPromo(b, p, beta)).toBe(true);
        // Oracle INDEPENDEN (aritmetika rasional ditulis ulang di tes, bukan fungsi modul):
        // harga bersih tanpa PPN = (D·q − p)·φd/φn ; batas = M·q·(1 + β/10000).
        const bersih = BigInt(b.hargaRp) * BigInt(b.qty) - p;
        const kiri = bersih * BigInt(b.phi.penyebut) * 10_000n;
        const modalQ = BigInt(b.modalRp) * BigInt(b.qty) * BigInt(b.phi.pembilang);
        expect(kiri >= modalQ * 10_000n).toBe(true);
        if (p > 0n) expect(kiri >= modalQ * (10_000n + BigInt(beta))).toBe(true);
        // Baris yang SEBELUM promo sudah di bawah batas β tidak pernah mendapat promo.
        const kiriAwal = BigInt(b.hargaRp) * BigInt(b.qty) * BigInt(b.phi.penyebut) * 10_000n;
        if (kiriAwal < modalQ * (10_000n + BigInt(beta))) expect(p).toBe(0n);
      });
    }
  });

  it("alokasi: Σ bagian = total, tiap bagian ≤ ⌈proporsi⌉", () => {
    const acak = prng(7);
    for (let i = 0; i < 1_000; i++) {
      const bobot = Array.from({ length: 1 + Math.floor(acak() * 8) }, (_, j) => ({
        id: `b${String(j)}`,
        w: BigInt(Math.floor(acak() * 1e9)),
      }));
      const W = bobot.reduce((s, x) => s + x.w, 0n);
      const total = BigInt(Math.floor(acak() * 1e12));
      const m = alokasiSisaTerbesar(total, bobot);
      const sum = [...m.values()].reduce((s, x) => s + x, 0n);
      expect(sum).toBe(W === 0n ? 0n : total);
      if (W > 0n)
        for (const b of bobot) expect((m.get(b.id) ?? 0n) * W <= total * b.w + W).toBe(true);
    }
  });
});
