// Wiring pita & chip progres grup di Katalog (T-027) lewat render statis (react-dom/server) dengan cache
// TanStack Query yang sudah diisi. Data FIKTIF. Lingkungan node: zona & keranjang = snapshot server.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import type { GrupSaya } from "../grup/api";
import { KUNCI_GRUP_SAYA } from "../grup/sesi";
import type { HalamanProduk, KartuProdukApi } from "../katalog/api";
import { Katalog } from "./Katalog";

const produk = (id: string, grupRp: number | null): KartuProdukApi => ({
  id,
  slug: null,
  nama: `Produk Fiktif ${id}`,
  gambarUrl: null,
  kategori: { kode: "k", nama: "K" },
  subkategori: null,
  satuan: {
    id: `sj-${id}`,
    kode: "PCS_1",
    isi: 1,
    harga: { hargaSatuan: 2222, hargaBelanjaBareng: grupRp },
    tersedia: true,
    statusStok: "TERSEDIA",
    labelStok: null,
  },
  jumlahPilihanSatuan: 1,
  tersedia: true,
  statusStok: "TERSEDIA",
  labelStok: null,
  promo: null,
});

const halaman: HalamanProduk = {
  produk: [produk("a", 1111), produk("b", null)],
  halaman: 1,
  perHalaman: 20,
  total: 2,
  totalHalaman: 1,
};

const grup = (terpenuhi: boolean): GrupSaya => ({
  kode: "QW7RTY",
  pathLink: "/g/QW7RTY",
  zonaKode: "zona-uji",
  status: terpenuhi ? "AKTIF" : "DIBUKA",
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
    akunBerbarang: terpenuhi ? 3 : 2,
    minAkun: 3,
    kurangAkun: terpenuhi ? 0 : 1,
    totalGrup: terpenuhi ? 6000 : 4444,
    totalJenuh: false,
    minTotal: 5000,
    kurangRupiah: terpenuhi ? 0 : 556,
    terpenuhi,
  },
});

function render(grupSaya: readonly GrupSaya[] | null | "tanpa-data"): string {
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
    { pages: [halaman], pageParams: [1] },
  );
  if (grupSaya !== "tanpa-data") qc.setQueryData(KUNCI_GRUP_SAYA, grupSaya);
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client: qc },
      createElement(MemoryRouter, { initialEntries: ["/"] }, createElement(Katalog)),
    ),
  );
}

describe("Katalog × progres grup (T-027)", () => {
  it("grup kurang orang: pita + chip netral HANYA di kartu yang punya Harga Belanja Bareng", () => {
    const html = render([grup(false)]);
    expect(html).toContain('aria-label="Belanja Bareng kamu"');
    expect(html).toContain("Grupmu: 2/3 orang");
    expect(html).toContain('href="/g/QW7RTY"');
    expect(html.match(/chip-progres/g)).toHaveLength(1);
    expect(html).toContain("Kurang 1 orang");
    expect(html.match(/<article/g)).toHaveLength(2);
  });

  it("grup terpenuhi: pita tampil, chip success TIDAK di kartu (KP-01)", () => {
    const html = render([grup(true)]);
    expect(html).toContain("Grupmu terbuka · Harga Belanja Bareng berlaku untuk barang bertanda");
    expect(html).not.toContain("chip-progres");
    expect(html).not.toContain("untuk semua barang");
  });

  it("tanpa login (null) / belum ada data / tanpa grup → netral", () => {
    for (const x of [null, "tanpa-data", []] as const) {
      const html = render(x);
      expect(html).not.toContain("pita-grup");
      expect(html).not.toContain("chip-progres");
      expect(html).toContain("Produk Fiktif a");
    }
  });
});
