// Lintas halaman (T-058): E2E-30 lebar 320 px (setara zoom 400% di 1280 px / 200% di 640 px, reflow WCAG
// 1.4.10) tanpa gulir horizontal + target sentuh "+" ≥ 48 px (T-007); E2E-31 offline: pita offline, harga
// disembunyikan, tombol beli nonaktif, kembali normal saat online. Grup & tagihan disiapkan lewat API.
import type { Page } from "@playwright/test";
import { buatProduk, kodeUnik } from "../fixtures/data.js";
import { satu } from "../fixtures/db.js";
import { grupDenganBarang, pratinjau } from "../fixtures/grup.js";
import { expect, test } from "../fixtures/index.js";

/** Halaman tidak melebar melewati viewport (tanpa gulir horizontal). */
async function tanpaGulirHorizontal(page: Page, nama: string): Promise<void> {
  // Ekspresi string: tsconfig e2e tanpa lib DOM (kode ini berjalan di browser).
  const [lebarGulir, lebarKlien] = await page.evaluate<[number, number]>(
    "[document.documentElement.scrollWidth, document.documentElement.clientWidth]",
  );
  expect(lebarGulir, `${nama}: scrollWidth ≤ clientWidth`).toBeLessThanOrEqual(lebarKlien);
}

test("E2E-30: lebar 320 px — katalog, detail, checkout, tagihan tanpa gulir horizontal; tombol + ≥ 48 px", async ({
  pembeliBaru,
  slot,
  zona,
}) => {
  const produk = await buatProduk({ nama: `Gula Uji Nama Produk Sangat Panjang ${kodeUnik()}` });
  const host = await pembeliBaru({ nama: "Hana" });
  const ani = await pembeliBaru({ nama: "Ani" });
  const budi = await pembeliBaru({ nama: "Budi" });
  const kode = await grupDenganBarang({
    zona,
    slot,
    host,
    anggota: [ani, budi],
    satuanJualId: produk.satuan[0]?.id ?? "",
    qty: 3,
  });
  const { page } = ani;
  await page.setViewportSize({ width: 320, height: 640 });

  await page.goto(`/cari?q=${encodeURIComponent(produk.nama)}`);
  const kartu = page.getByRole("article", { name: produk.nama, exact: true });
  await expect(kartu).toContainText("Rp1.200");
  await tanpaGulirHorizontal(page, "katalog");
  const tambah = kartu.getByRole("button", { name: new RegExp(`^Tambah 1 pcs`) });
  const kotak = await tambah.boundingBox();
  expect(kotak?.width ?? 0).toBeGreaterThanOrEqual(48);
  expect(kotak?.height ?? 0).toBeGreaterThanOrEqual(48);

  await kartu.getByRole("link").click();
  await expect(page.getByRole("heading", { level: 1, name: produk.nama })).toBeVisible();
  await tanpaGulirHorizontal(page, "detail produk");

  await page.goto(`/checkout/${kode}`);
  await expect(page.getByRole("button", { name: "Siap · Rp3.300" })).toBeVisible();
  await tanpaGulirHorizontal(page, "checkout");

  for (const a of [ani, budi]) {
    const p = await pratinjau(a, kode);
    await a.api.kirim("PUT", `/api/grup/${kode}/siap`, {
      siap: true,
      totalDilihatRp: p.tagihanSaya?.totalRp ?? 0,
    });
  }
  await host.api.kirim("POST", `/api/grup/${kode}/tagihan`, {
    caraBayar: "SENDIRI",
    pakaiSaldo: false,
  });
  const tagihan = await satu(
    `SELECT i.id FROM invoice i JOIN grup g ON g.id = i.grup_id WHERE g.kode_link = $1 AND i.pembayar_akun_id = $2`,
    [kode, ani.id],
  );
  await page.goto(`/tagihan/${tagihan}`);
  await expect(page.getByRole("timer")).toContainText("Bayar sebelum");
  await page.getByRole("button", { name: "Tampilkan cara bayar" }).click();
  await expect(page.getByRole("img", { name: /QR/i })).toBeVisible();
  await tanpaGulirHorizontal(page, "tagihan");
});

test("E2E-31: offline → pita offline, harga disembunyikan, tombol beli nonaktif; online lagi → normal", async ({
  pembeliBaru,
}) => {
  const produk = await buatProduk();
  const { page, context } = await pembeliBaru({ nama: "Oki" });
  await page.goto(`/cari?q=${encodeURIComponent(produk.nama)}`);
  const kartu = page.getByRole("article", { name: produk.nama, exact: true });
  const tambah = kartu.getByRole("button", { name: `Tambah 1 pcs ${produk.nama} ke keranjang` });
  await expect(kartu).toContainText("Rp1.200");
  await expect(tambah).toBeEnabled();

  await context.setOffline(true);
  const pita = page.getByRole("status").filter({ hasText: "Kamu sedang offline." });
  await expect(pita).toHaveText("Kamu sedang offline. Harga akan muncul lagi saat tersambung.");
  await expect(kartu).not.toContainText("Rp1.200");
  await expect(tambah).toBeDisabled();
  await expect(tambah).toHaveAttribute("aria-describedby", "pita-offline");

  await context.setOffline(false);
  await expect(pita).toHaveCount(0);
  await expect(kartu).toContainText("Rp1.200");
  await expect(tambah).toBeEnabled();

  // Beli sendiri: "Buat pesanan" nonaktif selama offline (merujuk pita offline).
  await tambah.click();
  await page
    .getByRole("banner")
    .getByRole("link", { name: /^Keranjang/ })
    .click();
  await page.getByRole("link", { name: "Beli sendiri (harga satuan)" }).click();
  const buat = page.getByRole("button", { name: "Buat pesanan" });
  await expect(buat).toBeEnabled();
  await context.setOffline(true);
  await expect(buat).toBeDisabled();
  await expect(buat).toHaveAttribute("aria-describedby", "pita-offline");
  await context.setOffline(false);
  await expect(buat).toBeEnabled();
});
