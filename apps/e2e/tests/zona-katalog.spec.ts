// E2E-01 (pilih zona), E2E-02 (katalog), E2E-03 (detail = kartu, PG-6). docs/test/rencana-tes.md §2.1.
// Aturan harga sendiri dibuktikan di L1/L2 (KartuProduk.test.ts, harga.int.test.ts); di sini hanya
// sambungan UI ↔ API: harga yang tampil di kartu dan detail berasal dari respons yang sama nilainya.
import { buatProduk, HARGA_UJI_BAWAAN } from "../fixtures/data.js";
import { expect, test } from "../fixtures/index.js";

test.describe("E2E-01 pilih zona", () => {
  test("titik dalam radius → zona tersimpan dan tampil di kepala katalog", async ({ browser }) => {
    // Zona config uji `zona-pilot` (drop point -6.2, 106.6, radius 2,5 km); titik ±550 m dari drop point.
    const context = await browser.newContext({
      geolocation: { latitude: -6.205, longitude: 106.6 },
      permissions: ["geolocation"],
    });
    const page = await context.newPage();
    await page.goto("/zona");
    await page.getByRole("button", { name: "Pakai lokasiku sekarang" }).click();
    await expect(
      page.getByRole("link", { name: /^Zona Kelurahan Pilot\. Ketuk untuk ganti zona$/ }),
    ).toBeVisible();
    await expect(page.getByRole("heading", { name: "Belanja", level: 1 })).toBeVisible();
    // Tersimpan di perangkat: dimuat ulang tetap zona yang sama.
    await page.reload();
    await expect(page.getByRole("link", { name: /^Zona Kelurahan Pilot\./ })).toBeVisible();
    await context.close();
  });

  test("titik di luar semua zona → pesan luar zona, tanpa katalog berharga", async ({
    browser,
  }) => {
    const context = await browser.newContext({
      geolocation: { latitude: -7.8, longitude: 110.36 },
      permissions: ["geolocation"],
    });
    const page = await context.newPage();
    await page.goto("/zona");
    await page.getByRole("button", { name: "Pakai lokasiku sekarang" }).click();
    await expect(
      page.getByRole("heading", { name: "NEKAT belum melayani lokasimu", level: 1 }),
    ).toBeVisible();
    await expect(page.getByText(/Rp\s?\d/)).toHaveCount(0);
    await context.close();
  });
});

test("E2E-02 katalog: kartu, harga, stok habis, tanpa istilah internal", async ({
  pembeliBaru,
}) => {
  const tersedia = await buatProduk();
  const habis = await buatProduk({ nama: `${tersedia.nama} Kosong`, stok: 0 });
  const { page } = await pembeliBaru({ masuk: false });

  // Cari nama unik milik tes: katalog tumpukan yang dipakai ulang bisa berisi produk tes lain.
  await page.goto(`/cari?q=${encodeURIComponent(tersedia.nama)}`);
  const kartu = page.getByRole("article", { name: tersedia.nama, exact: true });
  await expect(kartu).toBeVisible();
  await expect(kartu).toContainText("Rp1.200 per pcs, Harga Belanja Bareng Rp1.100.");
  await expect(
    kartu.getByRole("button", { name: `Tambah 1 pcs ${tersedia.nama} ke keranjang` }),
  ).toBeEnabled();

  const kartuHabis = page.getByRole("article", { name: habis.nama, exact: true });
  await expect(kartuHabis).toBeVisible();
  await expect(kartuHabis).toContainText("Stok habis");
  await expect(kartuHabis.getByRole("button", { name: /^Tambah 1 pcs/ })).toHaveCount(0);

  // TC-HE-15 / TC-UI-08: istilah internal tidak pernah tampil ke pembeli.
  const teks = await page.getByRole("main").innerText();
  expect(teks).not.toMatch(/\bMitra\b|drop point|\bmodal\b|\btier\b|\bMOQ\b/i);
});

test("E2E-03 detail: harga satuan default sama dengan kartu; pilih satuan jual", async ({
  pembeliBaru,
}) => {
  const produk = await buatProduk({
    satuan: [
      { jenis: "PCS_1", harga: HARGA_UJI_BAWAAN },
      { jenis: "PCS_3", harga: { modalRp: 3_000, satuanRp: 3_450, mitraRp: 3_150 } },
    ],
  });
  const { page } = await pembeliBaru({ masuk: false });

  // Kedua respons didengar sebelum navigasi: detail bisa sudah diambil lebih dulu (prefetch kartu).
  const daftar = page.waitForResponse(
    (r) => new URL(r.url()).pathname === "/api/katalog/produk" && r.ok(),
  );
  // T-064 (DP-01): kartu menautkan slug → detail diminta lewat slug.
  const detail = page.waitForResponse(
    (r) => new URL(r.url()).pathname.startsWith("/api/katalog/produk/") && r.ok(),
  );
  await page.goto(`/cari?q=${encodeURIComponent(produk.nama)}`);
  const kartuJson = ((await (await daftar).json()) as { produk: ProdukRingkas[] }).produk.find(
    (p) => p.id === produk.id,
  );
  expect(kartuJson).toBeDefined();
  const kartu = page.getByRole("article", { name: produk.nama, exact: true });
  const teksHargaKartu = await kartu.getByText(/^Rp[\d.]+ per pcs/).innerText();

  await kartu.getByRole("link", { name: produk.nama }).click();
  const detailJson = (await (await detail).json()) as ProdukDetail;
  await expect(page.getByRole("heading", { name: produk.nama, level: 1 })).toBeVisible();
  expect(kartuJson?.slug).toMatch(/^gula-uji-[a-z0-9-]+$/);
  expect(detailJson.id).toBe(produk.id);
  await expect(page).toHaveURL(new RegExp(`/p/${kartuJson?.slug ?? "-"}$`));

  // PG-6: satuan default detail = satuan kartu, harga & promo identik.
  expect(detailJson.satuanUtamaId).toBe(kartuJson?.satuan.id);
  const satuanDefault = detailJson.varian
    .flatMap((v) => v.satuan)
    .find((s) => s.id === detailJson.satuanUtamaId);
  expect(satuanDefault?.harga).toEqual(kartuJson?.satuan.harga);
  expect(detailJson.promo ?? null).toEqual(kartuJson?.promo ?? null);
  await expect(
    page.getByRole("main").getByText(teksHargaKartu, { exact: true }).first(),
  ).toBeVisible();

  // Pilih satuan jual lain → harga mengikuti satuan itu.
  const pilihan = page.getByRole("group", { name: "Pilih satuan" });
  await pilihan.getByText("3 pcs", { exact: true }).click();
  await expect(pilihan.getByRole("radio", { name: /^3 pcs Rp3\.450 per 3 pcs/ })).toBeChecked();
  await expect(
    page.getByRole("main").getByText("Rp3.450 per 3 pcs, Harga Belanja Bareng Rp3.150.").first(),
  ).toBeVisible();

  // DP-01: link lama /p/{id} tetap berlaku dan diganti ke URL slug kanonis.
  await page.goto(`/p/${produk.id}`);
  await expect(page).toHaveURL(new RegExp(`/p/${kartuJson?.slug ?? "-"}$`));
  await expect(page.getByRole("heading", { name: produk.nama, level: 1 })).toBeVisible();
});

interface HargaRingkas {
  hargaSatuan: number;
  hargaBelanjaBareng: number | null;
}
interface ProdukRingkas {
  id: string;
  slug: string | null;
  satuan: { id: string; harga: HargaRingkas };
  promo: unknown;
}
interface ProdukDetail {
  id: string;
  satuanUtamaId: string;
  varian: { satuan: { id: string; harga: HargaRingkas }[] }[];
  promo?: unknown;
}
