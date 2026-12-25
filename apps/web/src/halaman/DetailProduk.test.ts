// Detail produk H-03 (T-028) lewat render statis (react-dom/server) dengan cache TanStack Query terisi,
// mengikuti pola Katalog.test.ts. Data FIKTIF (bukan harga sungguhan). Lingkungan node: zona belum
// dipilih & keranjang kosong (snapshot server), online = true.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Route, Routes } from "react-router";
import { describe, expect, it } from "vitest";
import { GalatApi } from "../api/klien";
import type { GrupSaya } from "../grup/api";
import { KUNCI_GRUP_SAYA } from "../grup/sesi";
import { keDetail, keKartu, kunciDetail } from "../katalog/api";
import { DetailProduk } from "./DetailProduk";
import { Katalog } from "./Katalog";

const ID = "0b9c3a52-1111-4222-8333-444455556666";

const satuanApi = (
  id: string,
  kode: string,
  satuanRp: number,
  grupRp: number | null,
  statusStok = "TERSEDIA",
) => ({
  id,
  kode,
  label: kode,
  isi: kode === "DUS" ? 24 : kode === "LUSIN" ? 12 : 1,
  harga: { hargaSatuan: satuanRp, hargaBelanjaBareng: grupRp },
  tersedia: statusStok === "TERSEDIA",
  statusStok,
  labelStok: statusStok === "HABIS" ? "Stok habis, segera distok" : null,
});

/** Respons mentah GET /api/katalog/produk/:id (bentuk T-025, + promo PR #52 bila diisi). */
function detailMentah(
  satuan: ReturnType<typeof satuanApi>[],
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  const habis = satuan.every((s) => s.statusStok === "HABIS");
  return {
    id: ID,
    nama: "Minyak Goreng Fiktif 1 L",
    deskripsi: "Keterangan fiktif untuk uji.",
    gambarUrl: null,
    kategori: { kode: "sembako", nama: "Sembako" },
    subkategori: null,
    satuanUtamaId: (satuan.find((s) => s.tersedia) ?? satuan[0])?.id,
    tersedia: !habis,
    statusStok: habis ? "HABIS" : "TERSEDIA",
    labelStok: habis ? "Stok habis, segera distok" : null,
    varian: [{ skuId: "sku-f", nama: null, satuanDasar: "pcs", satuan }],
    promo: null,
    ...extra,
  };
}

const grup = (): GrupSaya => ({
  kode: "QW7RTY",
  pathLink: "/g/QW7RTY",
  zonaKode: "zona-uji",
  status: "DIBUKA",
  tagihanTerbit: false,
  peranSaya: "HOST",
  slot: {
    id: "s",
    tanggal: "2030-01-10",
    mulai: "09:00:00",
    selesai: "12:00:00",
    cutOffPada: "2030-01-09T13:00:00Z",
  },
  syarat: {
    akunBerbarang: 2,
    minAkun: 3,
    kurangAkun: 1,
    totalGrup: 4444,
    totalJenuh: false,
    minTotal: 5000,
    kurangRupiah: 556,
    terpenuhi: false,
  },
});

interface Opsi {
  readonly slug?: string;
  readonly mentah?: Record<string, unknown>;
  readonly galat?: GalatApi;
  readonly grupSaya?: readonly GrupSaya[] | null;
}

function siapkanQc(o: Opsi): QueryClient {
  const qc = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity, retry: false, retryOnMount: false } },
  });
  if (o.mentah) qc.setQueryData(kunciDetail(ID, undefined), keDetail(o.mentah));
  if (o.galat) {
    qc.getQueryCache()
      .build(qc, { queryKey: kunciDetail(ID, undefined) })
      .setState({ status: "error", error: o.galat, fetchStatus: "idle", errorUpdatedAt: 1 });
  }
  if (o.grupSaya !== undefined) qc.setQueryData(KUNCI_GRUP_SAYA, o.grupSaya);
  return qc;
}

function render(o: Opsi): string {
  const qc = siapkanQc(o);
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client: qc },
      createElement(
        MemoryRouter,
        { initialEntries: [`/p/${o.slug ?? ID}`] },
        createElement(
          Routes,
          null,
          createElement(Route, { path: "/p/:slug", element: createElement(DetailProduk) }),
        ),
      ),
    ),
  );
}

const TIGA = [
  satuanApi("sj-dus", "DUS", 44444, null),
  satuanApi("sj-pcs", "PCS_1", 2222, 1111),
  satuanApi("sj-lusin", "LUSIN", 25555, 24444),
];

/** Blok `.harga--detail` utama (bukan harga di opsi). */
function blokHargaDetail(html: string): string {
  return /<div class="harga harga--detail">([\s\S]*?)<\/div>/.exec(html)?.[1] ?? "";
}

describe("DetailProduk: isi (T-028)", () => {
  it("nama, kategori, harga satuan kartu (bawaan), deskripsi, CTA", () => {
    const html = render({ mentah: detailMentah(TIGA) });
    expect(html).toContain("<h1");
    expect(html).toContain("Minyak Goreng Fiktif 1 L");
    expect(html).toContain('href="/k/sembako"');
    expect(blokHargaDetail(html)).toContain('<span class="sr-only">Rp44.444 per dus.</span>');
    expect(html).toContain("Keterangan fiktif untuk uji.");
    expect(html).toContain(">Tambah ke keranjang</button>");
    expect(html).toContain(">Belanja Bareng</button>");
    expect(html).toContain("l-cta-bar l-cta-bar--above-nav");
  });

  it("pilih satuan: radiogroup urut kecil → besar, satuan kartu terpilih (DP-03)", () => {
    const html = render({ mentah: detailMentah(TIGA) });
    // fieldset + legend + radio native = satu grup radio (tanpa role="radiogroup" ganda).
    expect(html).not.toContain('role="radiogroup"');
    expect(html).toContain('<fieldset class="pilih-satuan"><legend class="pilih-satuan__legend">');
    const urutan = [...html.matchAll(/<span class="opsi__nama">([^<]+)<\/span>/g)].map((m) => m[1]);
    expect(urutan).toEqual(["1 pcs", "Lusin (isi 12)", "Dus (isi 24)"]);
    expect(html).toMatch(/<label class="opsi opsi--dipilih"><input [^>]*checked="" value="sj-dus"/);
    expect(html.match(/checked=""/g)).toHaveLength(1);
  });

  it("tanpa promo (null) → tidak ada chip promo", () => {
    expect(render({ mentah: detailMentah(TIGA) })).not.toContain("chip--promo");
  });

  it("promo PR #52 → chip label terpisah DI LUAR Harga, angka harga tidak berubah", () => {
    const tanpa = render({ mentah: detailMentah(TIGA) });
    const dengan = render({
      mentah: detailMentah(TIGA, { promo: { label: "Gratis ongkir FIKTIF", berlakuSampai: null } }),
    });
    expect(dengan).toContain(
      '<p class="chip chip--promo detail__promo"><span class="sr-only">Promo: </span>Gratis ongkir FIKTIF</p>',
    );
    expect(blokHargaDetail(dengan)).not.toContain("FIKTIF");
    expect(blokHargaDetail(dengan)).toBe(blokHargaDetail(tanpa));
  });

  it("satu satuan → teks statis tanpa radiogroup (TC-UI-24)", () => {
    const html = render({ mentah: detailMentah([satuanApi("sj-1", "PCS_1", 2222, null)]) });
    expect(html).toContain("Dijual per 1 pcs");
    expect(html).not.toContain("<fieldset");
  });

  it("stok habis semua (K-20): label, fieldset nonaktif, kedua tombol nonaktif", () => {
    const html = render({
      mentah: detailMentah([
        satuanApi("a", "PCS_1", 2222, null, "HABIS"),
        satuanApi("b", "DUS", 44444, null, "HABIS"),
      ]),
    });
    expect(html).toContain("Stok habis, segera distok");
    expect(html).toMatch(/<fieldset class="pilih-satuan" disabled=""/);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Tambah ke keranjang<\/button>/);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Belanja Bareng<\/button>/);
    expect(html).toContain("detail__foto--habis");
  });

  it("zona belum dipilih: catatan + tombol tambah nonaktif merujuk catatan; kembali ke detail", () => {
    const html = render({ mentah: detailMentah(TIGA) });
    expect(html).toContain("Pilih zona pengiriman dulu");
    expect(html).toContain(`href="/zona?kembali=${encodeURIComponent(`/p/${ID}`)}"`);
    const id = /<div class="card l-stack l-stack--sm" id="([^"]+)"><p>Pilih zona/.exec(html)?.[1];
    expect(id).toBeDefined();
    expect(html).toMatch(
      new RegExp(`disabled="" aria-describedby="${String(id)}">Tambah ke keranjang`),
    );
  });

  it("tidak memuat kata terlarang (R2) dan tidak ada tangga 'grup 6+/12+' (G-01)", () => {
    const html = render({ mentah: detailMentah(TIGA), grupSaya: [grup()] });
    expect(html).not.toMatch(/Mitra|drop point|modal|MOQ|grup 6\+|grup 12\+/i);
  });

  it("K-27: satuan tanpa Harga Belanja Bareng diberi catatan", () => {
    const html = render({ mentah: detailMentah(TIGA) });
    expect(html).toContain("Satuan ini tidak dapat Harga Belanja Bareng");
  });
});

describe("DetailProduk: harga per sesi (T-064, KP-01)", () => {
  it("konteks GRUP: harga grup + coret; tombol keranjang biasa dijelaskan 'beli sendiri, harga satuan'", () => {
    const pcs = {
      ...satuanApi("sj-pcs", "PCS_1", 2222, 1111),
      harga: {
        hargaSatuan: 2222,
        hargaBelanjaBareng: 1111,
        hargaAktif: 1111,
        hargaCoret: 2222,
        keteranganHarga: "GRUP_BERLAKU",
      },
    };
    const html = render({ mentah: detailMentah([pcs]) });
    expect(html).toContain("Harga satuan Rp2.222, sekarang Rp1.111 per pcs, Harga Belanja Bareng.");
    expect(html).toContain(
      "&quot;Tambah ke keranjang&quot; = beli sendiri, harga satuan Rp2.222/pcs.",
    );
  });
  it("konteks KATALOG: tanpa catatan beli sendiri", () => {
    const html = render({ mentah: detailMentah([satuanApi("sj-pcs", "PCS_1", 2222, 1111)]) });
    expect(html).not.toContain("beli sendiri, harga satuan");
  });
});

describe("DetailProduk × grup (T-027 / T-024)", () => {
  it("punya satu grup berjalan: pita progres + tombol ajak tetangga + chip satuan ber-harga grup", () => {
    const pcs = detailMentah([satuanApi("sj-pcs", "PCS_1", 2222, 1111)]);
    const html = render({ mentah: pcs, grupSaya: [grup()] });
    expect(html).toContain('aria-label="Belanja Bareng kamu"');
    expect(html).toContain("Grupmu: 2/3 orang");
    expect(html).toContain("Ajak tetangga lewat WhatsApp");
    expect(html).toContain('<p class="chip chip--group chip-progres">Kurang 1 orang</p>');
  });

  it("belum masuk (null) / tanpa grup → tanpa pita & tanpa tombol ajak", () => {
    for (const g of [null, []] as const) {
      const html = render({ mentah: detailMentah(TIGA), grupSaya: g });
      expect(html).not.toContain("pita-grup");
      expect(html).not.toContain("Ajak tetangga lewat WhatsApp");
    }
  });

  it("belum masuk: tombol Belanja Bareng dijelaskan 'Masuk untuk Belanja Bareng'", () => {
    const html = render({ mentah: detailMentah(TIGA), grupSaya: null });
    expect(html).toContain('<span id="');
    expect(html).toContain("Masuk untuk Belanja Bareng</span>");
  });

  it("> 1 grup berjalan: tombol ajak tidak tampil di detail (DP-05)", () => {
    const g2 = { ...grup(), kode: "ZX8KLM", pathLink: "/g/ZX8KLM" };
    const html = render({ mentah: detailMentah(TIGA), grupSaya: [grup(), g2] });
    expect(html).not.toContain("Ajak tetangga lewat WhatsApp");
    expect(html.match(/pita-grup__item/g)).toHaveLength(2);
  });
});

describe("DetailProduk: aksesibilitas & gerbang S&K (putaran 1)", () => {
  /** Setiap id di aria-describedby/aria-labelledby ada di dokumen (kecuali pita offline AppShell). */
  function rujukanHilang(html: string): string[] {
    const ids = new Set([...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]));
    return [...html.matchAll(/aria-(?:describedby|labelledby)="([^"]+)"/g)]
      .flatMap((m) => (m[1] ?? "").split(" "))
      .filter((x) => x !== "pita-offline" && !ids.has(x));
  }

  it.each([
    [
      "semua habis",
      detailMentah([
        satuanApi("a", "PCS_1", 1, null, "HABIS"),
        satuanApi("b", "DUS", 2, null, "HABIS"),
      ]),
    ],
    ["sedang dicek", detailMentah([satuanApi("a", "PCS_1", 1, null, "TIDAK_DIKETAHUI")])],
    ["tersedia", detailMentah(TIGA)],
  ])("%s: aria-describedby tidak menunjuk elemen yang tidak ada", (_n, mentah) => {
    for (const grupSaya of [null, [grup()]]) {
      expect(rujukanHilang(render({ mentah, grupSaya }))).toEqual([]);
    }
  });

  it("semua habis: kartu Belanja Bareng menjelaskan produk habis", () => {
    const html = render({
      mentah: detailMentah([satuanApi("a", "PCS_1", 1, 1, "HABIS")]),
    });
    expect(html).toContain("Produk ini sedang habis, jadi belum bisa masuk grup.");
    expect(html).not.toContain("Satuan ini dapat Harga Belanja Bareng");
  });

  it('cache ["persetujuan"] = "BELUM_MASUK" (dari H-08) → Belanja Bareng ke layar masuk, bukan lolos', () => {
    const qc = siapkanQc({ mentah: detailMentah(TIGA), grupSaya: [] });
    qc.setQueryData(["persetujuan"], "BELUM_MASUK");
    const html = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client: qc },
        createElement(
          MemoryRouter,
          { initialEntries: [`/p/${ID}`] },
          createElement(
            Routes,
            null,
            createElement(Route, { path: "/p/:slug", element: createElement(DetailProduk) }),
          ),
        ),
      ),
    );
    expect(html).toContain("Masuk untuk Belanja Bareng</span>");
  });
});

describe("DetailProduk: keadaan", () => {
  it("slug tidak sah (bukan id / slug) → 'Produk ini sudah tidak tersedia' + ke katalog", () => {
    const html = render({ slug: "minyak--goreng" });
    expect(html).toContain("Produk ini sudah tidak tersedia");
    expect(html).toContain('href="/"');
  });
  it("404 dari API → tidak ditemukan", () => {
    const html = render({
      galat: new GalatApi("PRODUK_TIDAK_ADA", "Produk tidak ditemukan.", 404),
    });
    expect(html).toContain("Produk ini sudah tidak tersedia");
  });
  it("429 → Retry-After diumumkan sekali bersama galat; angka berjalan di luar live region; tombol aria-disabled (fokus tetap)", () => {
    const html = render({ galat: new GalatApi("HTTP_429", "x", 429, 20) });
    const alert = /<div role="alert">([\s\S]*?)<\/div>/.exec(html)?.[1] ?? "";
    expect(alert).toContain("Terlalu banyak permintaan");
    expect(alert).toContain('<p class="sr-only">Coba lagi dalam 20 detik</p>');
    expect(html).toContain(
      '<p class="detail__catatan" aria-hidden="true">Coba lagi dalam 20 detik</p>',
    );
    // Live region kosong selama hitungan; diisi "Sekarang bisa coba lagi." saat tombol aktif.
    expect(html).toContain('<p class="sr-only" aria-live="polite"></p>');
    expect(html).toMatch(
      /<button type="button" class="btn btn--secondary btn--block" aria-disabled="true">Coba lagi<\/button>/,
    );
    expect(html).not.toMatch(/<button[^>]*disabled=""[^>]*>Coba lagi/);
  });
  it("503 → pesan server katalog + Coba lagi aktif", () => {
    const html = render({
      galat: new GalatApi(
        "KATALOG_TIDAK_TERSEDIA",
        "Katalog sedang tidak bisa dimuat. Coba lagi sebentar lagi.",
        503,
      ),
    });
    expect(html).toContain('role="alert"');
    expect(html).toContain("Katalog sedang tidak bisa dimuat.");
    expect(html).toMatch(/<button type="button" class="btn btn--secondary btn--block">Coba lagi/);
  });
  it("memuat → aria-busy + status", () => {
    const html = render({});
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain("Memuat produk…");
  });
});

// ---- Kesetaraan end-to-end kartu vs detail (CLAUDE.md, PG-6) ----

/** Kalimat sr & teks terlihat blok `.harga` pertama yang cocok dengan kelas varian. */
function hargaDari(html: string, varian: "kartu" | "detail"): { sr: string; terlihat: string } {
  const blok = new RegExp(`<div class="harga harga--${varian}">([\\s\\S]*?)</div>`).exec(html)?.[1];
  if (blok === undefined) throw new Error(`blok harga ${varian} tidak ada`);
  const sr = /<span class="sr-only">([^<]*)<\/span>/.exec(blok)?.[1] ?? "";
  const terlihat = blok
    .replace(/<span class="sr-only">[^<]*<\/span>/, "")
    .replace(/<[^>]+>/g, "|")
    .split("|")
    .filter(Boolean)
    .join("|");
  return { sr, terlihat };
}

function renderKatalog(kartuMentah: Record<string, unknown>): string {
  const kartu = keKartu(kartuMentah);
  if (!kartu) throw new Error("kartu tidak valid");
  const qc = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity, retry: false } },
  });
  qc.setQueryData(["katalog", "kategori", null], []);
  qc.setQueryData(
    [
      "katalog",
      "produk",
      { zona: undefined, kategori: undefined, subkategori: undefined, q: undefined },
    ],
    {
      pages: [{ produk: [kartu], halaman: 1, perHalaman: 20, total: 1, totalHalaman: 1 }],
      pageParams: [1],
    },
  );
  qc.setQueryData(KUNCI_GRUP_SAYA, null);
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client: qc },
      createElement(MemoryRouter, { initialEntries: ["/"] }, createElement(Katalog)),
    ),
  );
}

describe("PG-6 end-to-end: halaman katalog vs halaman detail dari respons API yang sama", () => {
  const kasus = [
    {
      nama: "pcs + harga grup",
      satuan: [satuanApi("u", "PCS_1", 2222, 1111), satuanApi("x", "DUS", 5, null)],
    },
    { nama: "dus tanpa harga grup, nominal besar", satuan: [satuanApi("u", "DUS", 9999999, null)] },
    {
      nama: "satuan pertama habis → utama = lusin",
      satuan: [satuanApi("h", "PCS_1", 1, 1, "HABIS"), satuanApi("u", "LUSIN", 25555, 24444)],
    },
    {
      // Server: tidak ada yang tersedia → utama = satuan pertama (HABIS); detail memakainya apa adanya.
      nama: "[A: HABIS, B: TIDAK_DIKETAHUI] → utama = A",
      satuan: [
        satuanApi("a", "PCS_1", 3333, 3000, "HABIS"),
        satuanApi("b", "DUS", 66666, null, "TIDAK_DIKETAHUI"),
      ],
    },
  ];

  it.each(kasus)("$nama: kalimat pembaca layar & teks harga identik", ({ satuan }) => {
    for (const promo of [
      null,
      { label: "Promo FIKTIF", berlakuSampai: null },
      { label: "Promo FIKTIF", berlakuSampai: "2099-06-30T16:00:00Z" },
    ]) {
      const d = detailMentah(satuan, { promo });
      const utama = satuan.find((s) => s.id === d["satuanUtamaId"]);
      // Kartu daftar memakai entri satuan utama yang SAMA (rute.ts keKartu: p.utama).
      const htmlKatalog = renderKatalog({
        id: ID,
        nama: d["nama"],
        gambarUrl: null,
        kategori: d["kategori"],
        subkategori: null,
        satuan: utama,
        jumlahPilihanSatuan: satuan.length,
        tersedia: d["tersedia"],
        statusStok: d["statusStok"],
        labelStok: d["labelStok"],
        promo,
      });
      const htmlDetail = render({ mentah: d, grupSaya: null });
      const kartu = hargaDari(htmlKatalog, "kartu");
      const detail = hargaDari(htmlDetail, "detail");
      expect(kartu.sr.length).toBeGreaterThan(0);
      expect(detail.sr).toBe(kartu.sr);
      expect(detail.terlihat).toBe(kartu.terlihat);
      // Promo tampil di keduanya, terpisah dari blok harga.
      const chipPromo = (html: string) =>
        /<p class="chip chip--promo [^"]*">([\s\S]*?)<\/p>/.exec(html)?.[1] ?? null;
      if (promo) {
        expect(chipPromo(htmlKatalog)).toContain("Promo FIKTIF");
        // Teks chip (termasuk "s.d. {tanggal}") sama di kartu & detail.
        expect(chipPromo(htmlDetail)).toBe(chipPromo(htmlKatalog));
        if (promo.berlakuSampai !== null)
          expect(chipPromo(htmlDetail)).toContain("s.d. Selasa, 30 Jun");
        expect(kartu.terlihat).not.toContain("FIKTIF");
      } else {
        expect(chipPromo(htmlDetail)).toBeNull();
      }
      // Satuan yang terpilih di detail = satuan kartu.
      expect(htmlDetail).toMatch(
        new RegExp(`<input [^>]*checked="" [^>]*value="${String(d["satuanUtamaId"])}"|Dijual per`),
      );
    }
  });
});
