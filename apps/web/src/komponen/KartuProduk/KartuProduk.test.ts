// Tes komponen KartuProduk & Harga lewat render statis (react-dom/server, lingkungan node). Kasus dari
// T-008 §1.11. Angka FIKTIF.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import type { ChipProgres } from "../../grup/progres";
import { tampilanDariKatalog, type TampilanHargaKartu } from "../../harga/format";
import {
  keDetail,
  keKartu,
  tampilanSatuan,
  type KartuProdukApi,
  type SatuanKartu,
} from "../../katalog/api";
import { Harga } from "../Harga/Harga";
import { KartuProduk, type KartuProdukProps } from "./KartuProduk";

const satuan: SatuanKartu = {
  id: "sj-1",
  kode: "PCS_1",
  isi: 1,
  harga: { hargaSatuan: 2222, hargaBelanjaBareng: 1111 },
  tersedia: true,
  statusStok: "TERSEDIA",
  labelStok: null,
};
const data: KartuProdukApi = {
  id: "p-1",
  slug: null,
  nama: "Minyak Contoh 1 L",
  gambarUrl: null,
  kategori: { kode: "sembako", nama: "Sembako" },
  subkategori: null,
  satuan,
  jumlahPilihanSatuan: 1,
  tersedia: true,
  statusStok: "TERSEDIA",
  labelStok: null,
  promo: null,
};

function render(p: Partial<KartuProdukProps> = {}) {
  const props: KartuProdukProps = {
    data,
    qty: 0,
    online: true,
    alasanHalaman: null,
    onTambah: () => undefined,
    onUbahQty: () => undefined,
    sekarangMs: Date.parse("2030-01-09T03:00:00Z"),
    ...p,
  };
  return renderToStaticMarkup(createElement(MemoryRouter, null, createElement(KartuProduk, props)));
}

const habis = (s: "HABIS" | "TIDAK_DIKETAHUI", label: string): KartuProdukApi => ({
  ...data,
  tersedia: false,
  statusStok: s,
  labelStok: label,
  satuan: { ...satuan, tersedia: false, statusStok: s, labelStok: label },
});

describe("KartuProduk", () => {
  it("default: harga server, chip Harga Belanja Bareng, tombol + berlabel lengkap", () => {
    const html = render();
    expect(html).toContain("Rp2.222");
    expect(html).toContain("/pcs");
    expect(html).toContain("Harga Belanja Bareng Rp1.111");
    expect(html).toContain('aria-label="Tambah 1 pcs Minyak Contoh 1 L ke keranjang"');
    expect(html).toContain("per 1 pcs");
  });

  it("harga dibaca sekali: satu .sr-only kalimat, angka visual aria-hidden (TC-UI-12h)", () => {
    const html = render();
    expect(html).toContain(
      '<span class="sr-only">Rp2.222 per pcs, Harga Belanja Bareng Rp1.111.</span>',
    );
    expect(html).toMatch(/<span class="price price--card" aria-hidden="true">Rp2\.222/);
  });

  it("katalog tanpa harga coret (TC-UI-04) & tanpa promo (TC-UI-02)", () => {
    const html = render();
    expect(html).not.toMatch(/<s[\s>]/);
    expect(html).not.toContain("chip--promo");
  });

  it("tanpa harga grup → tidak ada teks Belanja Bareng (TC-UI-07)", () => {
    const html = render({
      data: {
        ...data,
        satuan: { ...satuan, harga: { hargaSatuan: 2222, hargaBelanjaBareng: null } },
      },
    });
    expect(html).not.toContain("Belanja Bareng");
  });

  it("tidak memuat kata terlarang (TC-UI-08)", () => {
    expect(render()).not.toMatch(/Mitra|drop point|modal|tier|MOQ/i);
  });

  it("stok habis, belum di keranjang: label K-20, tanpa <button> tambah (TC-UI-06)", () => {
    const html = render({ data: habis("HABIS", "Stok habis, segera distok") });
    expect(html).toContain("Stok habis, segera distok");
    expect(html).toContain('<p class="kartu__habis">Stok habis</p>');
    expect(html).not.toContain("<button");
    expect(html).not.toContain("aria-disabled");
    expect(html).toContain("kartu__foto--habis");
  });

  it("stok habis, sudah di keranjang: + disabled, − (hapus) aktif (TC-UI-06b)", () => {
    const html = render({ data: habis("HABIS", "Stok habis, segera distok"), qty: 2 });
    expect(html).toMatch(/aria-label="Kurangi 1 Minyak Contoh 1 L"(?![^>]*disabled)/);
    expect(html).toMatch(/aria-label="Tambah 1 Minyak Contoh 1 L" disabled=""/);
  });

  it("stok tidak diketahui (IG-02 DEFAULT): label 'Stok sedang dicek…', tombol beli disabled, foto tidak diabukan", () => {
    const html = render({
      data: habis("TIDAK_DIKETAHUI", "Stok sedang dicek, coba lagi sebentar"),
    });
    expect(html).toContain("Stok sedang dicek, coba lagi sebentar");
    expect(html).toMatch(/<button[^>]*class="kartu__tambah"[^>]*disabled=""/);
    expect(html).not.toContain("kartu__foto--habis");
    expect(html).not.toContain("Stok habis");
  });

  it("offline: harga '—', chip disembunyikan, + disabled merujuk pita offline (TC-UI-10)", () => {
    const html = render({ online: false });
    expect(html).not.toContain("Rp");
    expect(html).toContain("—");
    expect(html).toMatch(/disabled="" aria-describedby="pita-offline"/);
  });

  it("zona belum dipilih: + disabled merujuk catatan halaman", () => {
    const html = render({ alasanHalaman: "catatan-zona" });
    expect(html).toMatch(/disabled="" aria-describedby="catatan-zona"/);
  });

  it("qty > 0: stepper role=group berlabel, '−' di qty 1 = hapus", () => {
    const html = render({ qty: 1 });
    expect(html).toContain('role="group" aria-label="Jumlah Minyak Contoh 1 L"');
    expect(html).toContain('aria-label="Hapus Minyak Contoh 1 L dari keranjang"');
    expect(html).not.toContain("kartu__tambah");
  });

  it("tombol + tidak bersarang di dalam tautan", () => {
    const html = render();
    const tautan = /<a [^>]*class="kartu__tautan"[^>]*>([\s\S]*?)<\/a>/.exec(html)?.[1] ?? "";
    expect(tautan).not.toContain("<button");
    expect(tautan).toContain("Minyak Contoh 1 L");
  });
});

describe("Harga", () => {
  it("harga kartu = harga baris = harga detail untuk satuan yang sama (PG-6)", () => {
    const teks = (varian: "kartu" | "baris" | "detail") =>
      renderToStaticMarkup(
        createElement(Harga, { tampilan: tampilanSatuan(satuan), kode: "PCS_1", varian }),
      )
        .replace(/<[^>]+>/g, "|")
        .split("|")
        .filter(Boolean);
    expect(teks("kartu")).toEqual(teks("baris"));
    expect(teks("kartu")).toEqual(teks("detail"));
  });

  it("chip Belanja Bareng: label & nominal dua span (tidak patah di tengah frasa)", () => {
    const html = renderToStaticMarkup(
      createElement(Harga, { tampilan: tampilanSatuan(satuan), kode: "PCS_1", varian: "kartu" }),
    );
    expect(html).toContain(
      '<span class="chip chip--group harga__grup" aria-hidden="true"><span class="harga__grup-label">Harga Belanja Bareng</span> <span class="harga__grup-nominal">Rp1.111</span></span>',
    );
  });

  it("nominal besar tidak disingkat (TC-UI-11)", () => {
    const html = renderToStaticMarkup(
      createElement(Harga, {
        tampilan: tampilanDariKatalog({ hargaSatuan: 9999999, hargaBelanjaBareng: null }),
        kode: "DUS",
        varian: "kartu",
      }),
    );
    expect(html).toContain("Rp9.999.999");
    expect(html).toContain("/dus");
  });
});

// ---- T-027 ----

/** Teks sr-only pertama di dalam blok `.harga` (kalimat harga yang dibaca pembaca layar). */
function kalimatHarga(html: string): string | undefined {
  return /<div class="harga[^"]*"><span class="sr-only">([^<]*)<\/span>/.exec(html)?.[1];
}

/** Teks yang terlihat di blok `.harga` (tanpa sr-only), untuk membandingkan kartu vs detail. */
function teksTerlihatHarga(html: string): string {
  const blok = /<div class="harga[^"]*">([\s\S]*?)<\/div>/.exec(html)?.[1] ?? "";
  return blok
    .replace(/<span class="sr-only">[^<]*<\/span>/, "")
    .replace(/<[^>]+>/g, "|")
    .split("|")
    .filter(Boolean)
    .join("|");
}

describe("PG-6: harga kartu = harga detail (respons API yang sama)", () => {
  // Satu entri satuan seperti dikirim API T-025, dipakai di respons daftar DAN detail. FIKTIF.
  const satuanApi = (id: string, kode: string, satuanRp: number, grupRp: number | null) => ({
    id,
    kode,
    label: kode,
    isi: kode === "DUS" ? 24 : 1,
    harga: { hargaSatuan: satuanRp, hargaBelanjaBareng: grupRp },
    tersedia: true,
    statusStok: "TERSEDIA",
    labelStok: null,
  });
  /** T-064 (KP-01): konteks harga per sesi dari server (sama di daftar & detail). */
  const sesi = (
    x: ReturnType<typeof satuanApi>,
    hargaAktif: number,
    hargaCoret: number | null,
    keteranganHarga: string,
  ) => ({ ...x, harga: { ...x.harga, hargaAktif, hargaCoret, keteranganHarga } });
  const kasus = [
    satuanApi("sj-a", "PCS_1", 2222, 1111),
    satuanApi("sj-b", "DUS", 9999999, null),
    satuanApi("sj-c", "PCS_3", 7777, 7000),
    sesi(satuanApi("sj-d", "PCS_1", 2222, 1111), 1111, 2222, "GRUP_BERLAKU"),
    sesi(satuanApi("sj-e", "DUS", 9999, null), 9999, null, "GROSIR_TIDAK_TERSEDIA"),
  ];

  it.each(kasus)("satuan $kode: kalimat sr & teks terlihat identik", (s) => {
    const kartu = keKartu({
      id: "p-x",
      nama: "Produk Fiktif",
      gambarUrl: null,
      kategori: { kode: "k", nama: "K" },
      subkategori: null,
      satuan: s,
      jumlahPilihanSatuan: 2,
      tersedia: true,
      statusStok: "TERSEDIA",
      labelStok: null,
      promo: null,
    });
    const detail = keDetail({
      id: "p-x",
      nama: "Produk Fiktif",
      gambarUrl: null,
      tersedia: true,
      statusStok: "TERSEDIA",
      labelStok: null,
      varian: [
        {
          skuId: "sku",
          nama: null,
          satuanDasar: "pcs",
          satuan: [satuanApi("lain", "LUSIN", 5, null), s],
        },
      ],
    });
    expect(kartu).not.toBeNull();
    const satuanDetail = detail.satuan.find((x) => x.id === s.id);
    expect(satuanDetail).toBeDefined();
    if (!kartu || !satuanDetail) return;

    const htmlKartu = render({ data: kartu });
    const htmlDetail = renderToStaticMarkup(
      createElement(Harga, {
        tampilan: tampilanSatuan(satuanDetail),
        kode: satuanDetail.kode,
        varian: "detail",
      }),
    );
    expect(tampilanSatuan(kartu.satuan)).toEqual(tampilanSatuan(satuanDetail));
    expect(kalimatHarga(htmlKartu)).toBeDefined();
    expect(kalimatHarga(htmlKartu)).toBe(kalimatHarga(htmlDetail));
    expect(teksTerlihatHarga(htmlKartu)).toBe(teksTerlihatHarga(htmlDetail));
  });

  it("promo tidak mengubah angka harga (TC-UI-03)", () => {
    const tanpa = render();
    const dengan = render({
      data: { ...data, promo: { label: "Promo Fiktif", berlakuSampai: null } },
    });
    expect(kalimatHarga(dengan)).toBe(kalimatHarga(tanpa));
    expect(teksTerlihatHarga(dengan)).toBe(teksTerlihatHarga(tanpa));
  });
});

describe("KartuProduk T-027: promo, progres grup, aksesibilitas", () => {
  it("promo = chip terpisah DI LUAR blok Harga, diawali 'Promo:' untuk pembaca layar", () => {
    const html = render({
      data: { ...data, promo: { label: "Gratis ongkir FIKTIF", berlakuSampai: null } },
    });
    expect(html).toContain(
      '<p class="chip chip--promo kartu__promo"><span class="sr-only">Promo: </span>Gratis ongkir FIKTIF</p>',
    );
    const blokHarga = /<div class="harga[^"]*">([\s\S]*?)<\/div>/.exec(html)?.[1] ?? "";
    expect(blokHarga).not.toContain("promo");
    expect(blokHarga).not.toContain("FIKTIF");
  });

  it("promo dengan batas tanggal → 's.d. {hari}'", () => {
    const sekarang = Date.parse("2030-01-09T03:00:00Z");
    const html = render({
      data: { ...data, promo: { label: "Promo Fiktif", berlakuSampai: "2030-01-10T16:00:00Z" } },
      sekarangMs: sekarang,
    });
    expect(html).toContain("Promo Fiktif · s.d. besok");
  });

  it("offline: promo & chip progres disembunyikan", () => {
    const html = render({
      online: false,
      data: { ...data, promo: { label: "Promo Fiktif", berlakuSampai: null } },
      chipProgres: { teks: "Kurang 1 orang", nada: "group" },
    });
    expect(html).not.toContain("Promo Fiktif");
    expect(html).not.toContain("Kurang 1 orang");
  });

  it("chip progres: teks terbaca (bukan aria-hidden), nada success memakai ikon + teks", () => {
    const kurang: ChipProgres = { teks: "Kurang 1 orang", nada: "group" };
    const html = render({ chipProgres: kurang });
    expect(html).toContain('<p class="chip chip--group chip-progres">Kurang 1 orang</p>');
    const ok = render({ chipProgres: { teks: "Harga Belanja Bareng berlaku", nada: "success" } });
    expect(ok).toMatch(/<p class="chip chip--success chip-progres"><svg[^>]*aria-hidden="true"/);
    expect(ok).toContain("Harga Belanja Bareng berlaku</p>");
  });

  it("tanpa chip progres (netral) → tidak ada elemen chip-progres", () => {
    expect(render()).not.toContain("chip-progres");
  });
});

describe("Harga: harga coret + keterangan server (T-008 §1.4)", () => {
  const h = (t: TampilanHargaKartu) =>
    renderToStaticMarkup(createElement(Harga, { tampilan: t, kode: "PCS_1", varian: "kartu" }));

  it("GRUP_BERLAKU: label, <s> harga satuan SEBELUM harga aktif, kalimat diawali 'Harga satuan' (TC-UI-05)", () => {
    const html = h({
      hargaAktif: 1111,
      hargaCoret: 2222,
      hargaGrup: null,
      keterangan: "GRUP_BERLAKU",
    });
    expect(html).toContain(
      '<span class="sr-only">Harga satuan Rp2.222, sekarang Rp1.111 per pcs, Harga Belanja Bareng.</span>',
    );
    expect(html).toMatch(
      /<s class="price--strike" aria-hidden="true">Rp2\.222<\/s><span class="price price--card"/,
    );
    expect(html).toContain(
      '<span class="harga__label-grup" aria-hidden="true">Harga Belanja Bareng</span>',
    );
    expect(html.match(/class="sr-only"/g)).toHaveLength(1);
  });

  it("GROSIR_TIDAK_TERSEDIA (K-27): catatan, tanpa <s>, tanpa label grup (TC-UI-12d)", () => {
    const html = h({
      hargaAktif: 2222,
      hargaCoret: 3333,
      hargaGrup: null,
      keterangan: "GROSIR_TIDAK_TERSEDIA",
    });
    expect(html).toContain("Tidak dapat Harga Belanja Bareng");
    expect(html).not.toMatch(/<s[\s>]/);
    expect(html).not.toContain("harga__label-grup");
  });

  it("varian detail memakai .price--detail", () => {
    const html = renderToStaticMarkup(
      createElement(Harga, {
        tampilan: tampilanDariKatalog({ hargaSatuan: 2222, hargaBelanjaBareng: null }),
        kode: "PCS_1",
        varian: "detail",
      }),
    );
    expect(html).toContain('class="price price--detail"');
  });
});
