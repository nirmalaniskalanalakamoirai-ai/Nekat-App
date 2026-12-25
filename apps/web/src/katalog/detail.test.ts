// Logika murni detail produk H-03 (T-028). Data FIKTIF.
import { describe, expect, it } from "vitest";
import { bacaTunggu, GalatApi } from "../api/klien";
import { keDetail, type DetailProdukApi, type SatuanKartu } from "./api";
import {
  alasanBeliNonaktif,
  alasanStok,
  bolehUlang,
  kodeDariTempelan,
  kunciProdukDariSlug,
  labelStokProduk,
  langkahBelanjaBareng,
  opsiSatuan,
  pathDetail,
  pathKanonis,
  putuskanKeadaan,
  satuanAwal,
  satuanTerpilih,
  teksAlasanStok,
  type MasukanBelanjaBareng,
} from "./detail";

const ID = "0b9c3a52-1111-4222-8333-444455556666";

const sat = (
  id: string,
  kode: SatuanKartu["kode"],
  status: SatuanKartu["statusStok"] = "TERSEDIA",
): SatuanKartu => ({
  id,
  kode,
  isi: kode === "DUS" ? 24 : kode === "KOLI" ? 6 : kode === "LUSIN" ? 12 : 1,
  harga: { hargaSatuan: 2222, hargaBelanjaBareng: null },
  // IG-02: "sedang dicek" tetap bisa dibeli (server `tersedia` true); hanya HABIS yang tidak.
  tersedia: status !== "HABIS",
  statusStok: status,
  labelStok: null,
});

const detail = (satuan: SatuanKartu[], extra: Partial<DetailProdukApi> = {}): DetailProdukApi => ({
  id: ID,
  slug: null,
  nama: "Produk Fiktif",
  gambarUrl: null,
  tersedia: true,
  statusStok: "TERSEDIA",
  labelStok: null,
  satuan,
  deskripsi: null,
  kategori: null,
  satuanUtamaId: satuan[0]?.id ?? null,
  namaVarian: Object.fromEntries(satuan.map((s) => [s.id, null])),
  promo: null,
  ...extra,
});

describe("slug & path (DP-01)", () => {
  it("UUID & slug diterima (huruf besar/spasi dinormalkan); lainnya null tanpa memanggil API", () => {
    expect(kunciProdukDariSlug(ID)).toBe(ID);
    expect(kunciProdukDariSlug(` ${ID.toUpperCase()} `)).toBe(ID);
    expect(kunciProdukDariSlug("minyak-goreng-1l")).toBe("minyak-goreng-1l");
    expect(kunciProdukDariSlug("Minyak-Goreng-1L")).toBe("minyak-goreng-1l");
    for (const x of [undefined, "", "../admin", "a--b", "-a", "a b", "%2e%2e", "x".repeat(101)]) {
      expect(kunciProdukDariSlug(x)).toBeNull();
    }
  });
  it("pathDetail: slug bila ada, id bila tidak; selalu di-encode", () => {
    expect(pathDetail(ID)).toBe(`/p/${ID}`);
    expect(pathDetail("a/b")).toBe("/p/a%2Fb");
    expect(pathDetail({ id: ID, slug: "minyak-goreng-1l" })).toBe("/p/minyak-goreng-1l");
    expect(pathDetail({ id: ID, slug: null })).toBe(`/p/${ID}`);
  });
  it("pathKanonis: link id / beda huruf → URL slug; sudah kanonis / tanpa slug → null", () => {
    expect(pathKanonis(ID, { slug: "minyak-goreng-1l" })).toBe("/p/minyak-goreng-1l");
    expect(pathKanonis("Minyak-Goreng-1L", { slug: "minyak-goreng-1l" })).toBe(
      "/p/minyak-goreng-1l",
    );
    expect(pathKanonis("minyak-goreng-1l", { slug: "minyak-goreng-1l" })).toBeNull();
    expect(pathKanonis(ID, { slug: null })).toBeNull();
  });
});

describe("opsiSatuan (T-008 §2)", () => {
  it("urut tetap kecil → besar walau respons acak (TC-UI-20), label kapital", () => {
    const o = opsiSatuan(detail([sat("k", "KOLI"), sat("p", "PCS_1"), sat("d", "DUS")]));
    expect(o.map((x) => x.label)).toEqual(["1 pcs", "Dus (isi 24)", "Koli (isi 6)"]);
  });
  it("satuan habis → opsi nonaktif; 'sedang dicek' tetap bisa dipilih", () => {
    const o = opsiSatuan(
      detail([sat("p", "PCS_1", "HABIS"), sat("t", "PCS_3", "TIDAK_DIKETAHUI")]),
    );
    expect(o.map((x) => x.nonaktif)).toEqual([true, false]);
  });
  it("> 1 varian bernama → label diberi nama varian, dikelompokkan per varian", () => {
    const d = detail([sat("a2", "DUS"), sat("a1", "PCS_1"), sat("b1", "PCS_1")], {
      namaVarian: { a1: "Pedas", a2: "Pedas", b1: "Original" },
    });
    expect(opsiSatuan(d).map((x) => x.label)).toEqual([
      "1 pcs · Pedas",
      "Dus (isi 24) · Pedas",
      "1 pcs · Original",
    ]);
  });
});

describe("satuan bawaan & terpilih", () => {
  const o = opsiSatuan(detail([sat("p", "PCS_1", "HABIS"), sat("t", "PCS_3"), sat("d", "DUS")]));

  it("bawaan = satuan kartu (satuanUtamaId) agar harga sama dengan kartu (DP-03)", () => {
    expect(satuanAwal(o, "d")).toBe("d");
  });
  it("utama HABIS tetap dipakai apa adanya (server sudah memilih; kartu = detail, PG-6)", () => {
    expect(satuanAwal(o, "p")).toBe("p");
  });
  it("cadangan HANYA tanpa utama / utama tidak ada di daftar → terkecil tidak habis (TC-UI-21)", () => {
    expect(satuanAwal(o, null)).toBe("t");
    expect(satuanAwal(o, "tidak-ada")).toBe("t");
  });
  it("semua habis → utama tetap ditampilkan (harga terlihat, beli nonaktif)", () => {
    const habis = opsiSatuan(detail([sat("p", "PCS_1", "HABIS"), sat("d", "DUS", "HABIS")]));
    expect(satuanAwal(habis, "d")).toBe("d");
    expect(satuanAwal(habis, null)).toBe("p");
    expect(satuanAwal([], null)).toBeNull();
  });
  it("pilihan habis & bawaan juga habis → tanpa pesan 'diganti'", () => {
    const habis = opsiSatuan(detail([sat("p", "PCS_1", "HABIS"), sat("d", "DUS", "HABIS")]));
    expect(satuanTerpilih(habis, "d", "p")).toEqual({ id: "p", diganti: null });
  });
  it("alasanStok: HABIS / DICEK / null (IG-02: sedang dicek tetap bisa dibeli)", () => {
    expect(alasanStok(sat("a", "PCS_1", "HABIS"))).toBe("HABIS");
    expect(alasanStok(sat("a", "PCS_1", "TIDAK_DIKETAHUI"))).toBeNull();
    expect(alasanStok({ ...sat("a", "PCS_1", "TIDAK_DIKETAHUI"), tersedia: false })).toBe("DICEK");
    expect(alasanStok(sat("a", "PCS_1"))).toBeNull();
    expect(alasanStok(null)).toBe("HABIS");
  });
  it("teksAlasanStok (U-07): label K-20 hanya bila semua satuan habis", () => {
    expect(teksAlasanStok("HABIS", true)).toBe("Stok habis, segera distok");
    expect(teksAlasanStok("HABIS", false)).toBe("Stok habis");
    expect(teksAlasanStok("DICEK", false)).toBe("Stok sedang dicek");
    expect(teksAlasanStok(null, true)).toBeNull();
  });
  it("pilihan pengguna dipakai; jadi habis → diganti ke bawaan + pesan", () => {
    expect(satuanTerpilih(o, "d", "t")).toEqual({ id: "d", diganti: null });
    expect(satuanTerpilih(o, null, "t")).toEqual({ id: "t", diganti: null });
    expect(satuanTerpilih(o, "p", "t")).toEqual({
      id: "t",
      diganti: { dari: "1 pcs", ke: "3 pcs" },
    });
    expect(satuanTerpilih(o, "hilang", "t")).toEqual({ id: "t", diganti: null });
  });
});

describe("putuskanKeadaan", () => {
  const dasar = {
    idValid: true,
    adaData: false,
    isPending: true,
    fetchStatus: "fetching" as const,
    error: null,
  };
  it("slug tidak valid → tidak ditemukan", () => {
    expect(putuskanKeadaan({ ...dasar, idValid: false }).jenis).toBe("TIDAK_DITEMUKAN");
  });
  it("memuat / offline tanpa data", () => {
    expect(putuskanKeadaan(dasar).jenis).toBe("MEMUAT");
    expect(putuskanKeadaan({ ...dasar, fetchStatus: "paused" }).jenis).toBe("OFFLINE");
  });
  it("ada data → DATA walau muat ulang gagal", () => {
    expect(
      putuskanKeadaan({ ...dasar, adaData: true, error: new GalatApi("X", "x", 503) }).jenis,
    ).toBe("DATA");
  });
  it("404 / 400 → tidak ditemukan; ZONA_TIDAK_DIKENAL → pilih zona", () => {
    const e = (kode: string, st: number) =>
      putuskanKeadaan({ ...dasar, isPending: false, error: new GalatApi(kode, "x", st) });
    expect(e("PRODUK_TIDAK_ADA", 404).jenis).toBe("TIDAK_DITEMUKAN");
    expect(e("INPUT_TIDAK_VALID", 400).jenis).toBe("TIDAK_DITEMUKAN");
    expect(e("ZONA_TIDAK_DIKENAL", 400).jenis).toBe("ZONA");
  });
  it("429 → terlalu sering + Retry-After; 503 → pesan server + Retry-After", () => {
    expect(putuskanKeadaan({ ...dasar, error: new GalatApi("HTTP_429", "x", 429, 12) })).toEqual({
      jenis: "TERLALU_SERING",
      tungguDetik: 12,
    });
    expect(
      putuskanKeadaan({
        ...dasar,
        error: new GalatApi("KATALOG_TIDAK_TERSEDIA", "Katalog sedang tidak bisa dimuat.", 503),
      }),
    ).toEqual({ jenis: "SIBUK", pesan: "Katalog sedang tidak bisa dimuat.", tungguDetik: null });
  });
  it("jaringan / 500 / galat lain → pesan umum (tanpa detail internal)", () => {
    for (const err of [
      new GalatApi("JARINGAN", "x", 0),
      new GalatApi("GALAT_INTERNAL", "rahasia", 500),
      new Error("x"),
    ]) {
      const k = putuskanKeadaan({ ...dasar, error: err });
      expect(k).toEqual({ jenis: "GALAT", pesan: "Gagal memuat. Periksa sinyal lalu coba lagi." });
    }
  });
  it("ulang otomatis: tidak untuk 400/404/429, maks 1× lainnya", () => {
    for (const st of [400, 404, 429]) expect(bolehUlang(0, new GalatApi("x", "x", st))).toBe(false);
    expect(bolehUlang(0, new GalatApi("x", "x", 503))).toBe(true);
    expect(bolehUlang(1, new GalatApi("x", "x", 503))).toBe(false);
  });
  it("bacaTunggu: hanya detik bulat 1–600", () => {
    expect(bacaTunggu("30")).toBe(30);
    expect(bacaTunggu("9999")).toBe(600);
    for (const x of [null, "0", "-1", "1.5", "Wed, 21 Oct 2015 07:28:00 GMT"]) {
      expect(bacaTunggu(x)).toBeNull();
    }
  });
});

describe("aksi beli (K-20)", () => {
  it("prioritas offline → zona → stok", () => {
    const s = sat("p", "PCS_1");
    expect(alasanBeliNonaktif({ satuan: s, online: false, adaZona: false })).toBe("OFFLINE");
    expect(alasanBeliNonaktif({ satuan: s, online: true, adaZona: false })).toBe("ZONA");
    expect(alasanBeliNonaktif({ satuan: s, online: true, adaZona: true })).toBeNull();
    expect(
      alasanBeliNonaktif({ satuan: sat("h", "PCS_1", "HABIS"), online: true, adaZona: true }),
    ).toBe("HABIS");
    expect(
      alasanBeliNonaktif({
        satuan: sat("t", "PCS_1", "TIDAK_DIKETAHUI"),
        online: true,
        adaZona: true,
      }),
    ).toBeNull(); // IG-02: sedang dicek boleh masuk keranjang
    expect(alasanBeliNonaktif({ satuan: null, online: true, adaZona: true })).toBe("HABIS");
  });
  it("label stok produk: server lebih dulu, cadangan teks K-20 / IG-02", () => {
    expect(labelStokProduk(detail([]))).toBeNull();
    expect(labelStokProduk(detail([], { statusStok: "HABIS" }))).toBe("Stok habis, segera distok");
    expect(labelStokProduk(detail([], { statusStok: "TIDAK_DIKETAHUI", labelStok: "L" }))).toBe(
      "L",
    );
  });
});

describe("langkahBelanjaBareng (Ikut grup + cek S&K)", () => {
  const asal = `/p/${ID}`;
  const m = (x: Partial<MasukanBelanjaBareng>): MasukanBelanjaBareng => ({
    online: true,
    bisaDibeli: true,
    masuk: "MASUK",
    persetujuan: { perluSetuju: false, dokumen: [{ versiBerlaku: "1" }] },
    persetujuanMemuat: false,
    asal,
    ...x,
  });
  it("offline / habis / belum tahu → nonaktif", () => {
    expect(langkahBelanjaBareng(m({ online: false }))).toEqual({
      jenis: "NONAKTIF",
      alasan: "OFFLINE",
    });
    expect(langkahBelanjaBareng(m({ bisaDibeli: false }))).toEqual({
      jenis: "NONAKTIF",
      alasan: "HABIS",
    });
    expect(langkahBelanjaBareng(m({ masuk: "BELUM_TAHU" })).jenis).toBe("NONAKTIF");
    expect(langkahBelanjaBareng(m({ persetujuanMemuat: true })).jenis).toBe("NONAKTIF");
  });
  it("belum masuk → layar masuk dengan kembali ke detail", () => {
    expect(langkahBelanjaBareng(m({ masuk: "BELUM_MASUK" }))).toEqual({
      jenis: "MASUK",
      ke: `/masuk?kembali=${encodeURIComponent(asal)}`,
    });
  });
  it("perlu setuju S&K → layar persetujuan H-08 dengan kembali ke detail", () => {
    expect(
      langkahBelanjaBareng(
        m({ persetujuan: { perluSetuju: true, dokumen: [{ versiBerlaku: "2" }] } }),
      ),
    ).toEqual({ jenis: "SETUJU_SK", ke: `/persetujuan?kembali=${encodeURIComponent(asal)}` });
  });
  it("dokumen belum dimuat di server / status gagal dimuat → lembar (server tetap menggerbang)", () => {
    expect(
      langkahBelanjaBareng(
        m({ persetujuan: { perluSetuju: true, dokumen: [{ versiBerlaku: null }] } }),
      ),
    ).toEqual({ jenis: "LEMBAR" });
    expect(langkahBelanjaBareng(m({ persetujuan: null }))).toEqual({ jenis: "LEMBAR" });
  });
  it('status persetujuan "BELUM_MASUK" (cache bersama H-08) → layar masuk, gerbang S&K tidak terlewati', () => {
    expect(langkahBelanjaBareng(m({ persetujuan: "BELUM_MASUK" }))).toEqual({
      jenis: "MASUK",
      ke: `/masuk?kembali=${encodeURIComponent(asal)}`,
    });
  });
  it("sudah setuju → lembar", () => {
    expect(langkahBelanjaBareng(m({}))).toEqual({ jenis: "LEMBAR" });
  });
});

describe("kodeDariTempelan", () => {
  it("link grup (dengan/tanpa ref, domain apa pun) atau kode saja", () => {
    expect(kodeDariTempelan("https://contoh.invalid/g/QW7RTY")).toBe("QW7RTY");
    expect(kodeDariTempelan("Yuk ikut! https://contoh.invalid/g/qw7rty?ref=ab_1")).toBe("QW7RTY");
    expect(kodeDariTempelan(" qw7rty ")).toBe("QW7RTY");
    expect(kodeDariTempelan("/g/QW7RTY/")).toBe("QW7RTY");
  });
  it("bentuk lain / huruf terlarang (I, O, 0, 1) → null", () => {
    for (const x of [
      "",
      "QW7RT",
      "QW7RTYZ",
      "https://x.invalid/g/QW7RTI",
      "javascript:alert(1)",
      "x".repeat(400),
    ]) {
      expect(kodeDariTempelan(x)).toBeNull();
    }
  });
});

describe("keDetail (T-028)", () => {
  const satuanApi = (id: string, kode: string) => ({
    id,
    kode,
    label: kode,
    isi: 1,
    harga: { hargaSatuan: 2222, hargaBelanjaBareng: 1111 },
    tersedia: true,
    statusStok: "TERSEDIA",
    labelStok: null,
  });
  const mentah = (extra: Record<string, unknown> = {}) => ({
    id: ID,
    nama: "Produk Fiktif",
    deskripsi: "Baris 1\nBaris 2",
    gambarUrl: null,
    kategori: { kode: "sembako", nama: "Sembako" },
    subkategori: null,
    satuanUtamaId: "s2",
    tersedia: true,
    statusStok: "TERSEDIA",
    labelStok: null,
    varian: [
      { skuId: "a", nama: "Pedas", satuanDasar: "pcs", satuan: [satuanApi("s1", "PCS_1")] },
      {
        skuId: "b",
        nama: "  ",
        satuanDasar: "pcs",
        satuan: [satuanApi("s2", "PCS_3"), satuanApi("s1", "DUS")],
      },
    ],
    promo: null,
    ...extra,
  });

  it("deskripsi, kategori, satuan utama, nama varian; id ganda dibuang", () => {
    const d = keDetail(mentah());
    expect(d.deskripsi).toBe("Baris 1\nBaris 2");
    expect(d.kategori).toEqual({ kode: "sembako", nama: "Sembako" });
    expect(d.satuanUtamaId).toBe("s2");
    expect(d.satuan.map((s) => s.id)).toEqual(["s1", "s2"]);
    expect(d.namaVarian).toEqual({ s1: "Pedas", s2: null });
  });
  it("promo null (main) dan bentuk PR #52 { label, berlakuSampai } diterima; bentuk lain → null", () => {
    expect(keDetail(mentah()).promo).toBeNull();
    expect(
      keDetail(mentah({ promo: { label: "Promo Fiktif", berlakuSampai: "2030-01-10T16:00:00Z" } }))
        .promo,
    ).toEqual({ label: "Promo Fiktif", berlakuSampai: "2030-01-10T16:00:00Z" });
    expect(keDetail(mentah({ promo: { nilai: 5000 } })).promo).toBeNull();
  });
  it("field T-028 hilang (respons lama) → null, tidak gagal", () => {
    const lama: Record<string, unknown> = mentah();
    for (const k of ["deskripsi", "kategori", "satuanUtamaId", "promo"])
      Reflect.deleteProperty(lama, k);
    const d = keDetail(lama);
    expect([d.deskripsi, d.kategori, d.satuanUtamaId, d.promo]).toEqual([null, null, null, null]);
  });
});
