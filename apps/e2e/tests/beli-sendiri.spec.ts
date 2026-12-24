// "Beli sendiri" / pesanan individu (T-051, PR #69) + alamat antar (T-052a, PR #71): E2E-33/34
// (docs/test/rencana-tes.md §2.2b, ditambahkan T-043).
// Keranjang diisi lewat UI (katalog → detail → keranjang), karena alur ini memang dimulai di sana.
import type { Page } from "@playwright/test";
import { buatProduk, isiSaldo } from "../fixtures/data.js";
import { angka } from "../fixtures/db.js";
import { expect, test } from "../fixtures/index.js";

async function isiKeranjangLaluBeliSendiri(page: Page, namaProduk: string): Promise<void> {
  await page.goto(`/cari?q=${encodeURIComponent(namaProduk)}`);
  await page.getByRole("article", { name: namaProduk, exact: true }).getByRole("link").click();
  await page.getByRole("button", { name: "Tambah ke keranjang" }).click();
  await page.getByRole("banner").getByRole("link", { name: "Keranjang" }).click();
  await expect(page.getByRole("list", { name: "Barang di keranjang" })).toContainText(namaProduk);
  await page.getByRole("link", { name: "Beli sendiri (harga satuan)" }).click();
  await expect(page.getByRole("heading", { name: "Beli sendiri", level: 1 })).toBeVisible();
  await expect(page.getByRole("button", { name: "Buat pesanan" })).toBeVisible();
}

test("E2E-33: beli sendiri, ambil di drop point, lunas dengan Saldo NEKAT", async ({
  pembeliBaru,
  zona,
}) => {
  const produk = await buatProduk();
  const pembeli = await pembeliBaru({ nama: "Indah" });
  await isiSaldo(pembeli.id, 50_000); // FIKTIF
  const { page } = pembeli;

  await isiKeranjangLaluBeliSendiri(page, produk.nama);
  await expect(
    page.getByRole("radio", {
      name: new RegExp(`^Ambil sendiri di drop point ${zona.dropPointNama}`),
    }),
  ).toBeChecked();
  const barang = page.getByRole("region", { name: "Barang" });
  await expect(barang).toContainText(`${produk.nama} · 1 pcs — 1 × Rp1.200 = Rp1.200`);
  await expect(barang.getByRole("definition").last()).toHaveText("Rp1.200");

  await page.getByRole("checkbox", { name: /^Pakai Saldo NEKAT/ }).check();
  await page.getByRole("button", { name: "Buat pesanan" }).click();
  await expect(page.getByRole("status")).toContainText(
    /dibuat dan sudah dibayar dengan Saldo NEKAT/,
  );

  await page.getByRole("link", { name: "Lihat pesanan" }).click();
  const daftar = page.getByRole("region", { name: "Beli sendiri" }).getByRole("listitem");
  await expect(daftar).toHaveCount(1);
  await expect(daftar).toContainText(/Rp1\.200.*Lunas/);
  await expect(daftar.getByRole("link", { name: "Lihat detail" })).toBeVisible();
  expect(await angka(`SELECT saldo_rp FROM akun_saldo WHERE akun_id = $1`, [pembeli.id])).toBe(
    50_000 - 1_200,
  );
});

test("E2E-34: beli sendiri, antar ke rumah: tambah alamat (titik GPS) → ongkir → tagihan QRIS", async ({
  pembeliBaru,
  zona,
}) => {
  const produk = await buatProduk();
  const pembeli = await pembeliBaru({ nama: "Joko" });
  const { page, context } = pembeli;
  // Titik "rumah" uji ±330 m dari drop point zona tes (di dalam radius zona).
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({
    latitude: zona.titik.latitude + 0.003,
    longitude: zona.titik.longitude,
  });

  await isiKeranjangLaluBeliSendiri(page, produk.nama);
  await page.getByRole("radio", { name: /^Antar ke rumah/ }).check();
  const form = page.getByRole("form", { name: "Tambah alamat baru" });
  await form
    .getByRole("textbox", { name: "Alamat lengkap" })
    .fill("Jalan Uji Nomor 1, RT 01/RW 02");
  await form.getByRole("button", { name: "Pakai lokasiku sekarang" }).click();
  await expect(form.getByRole("status")).toHaveText("Titik lokasi sudah diambil.");
  await form.getByRole("button", { name: "Simpan alamat" }).click();

  const daftarAlamat = page.getByRole("list", { name: "Alamat antar" });
  await expect(
    daftarAlamat.getByRole("radio", { name: "Jalan Uji Nomor 1, RT 01/RW 02" }),
  ).toBeChecked();
  // Ongkir dihitung server dari tarif armada uji; nilainya tidak diuji di sini (L1/L3), hanya muncul > 0.
  const barang = page.getByRole("region", { name: "Barang" });
  await expect(barang.getByRole("definition").nth(1)).toHaveText(/^Rp[1-9][\d.]*$/);
  await expect(page.getByRole("region", { name: "Diantar ke" })).toContainText(
    "Jalan Uji Nomor 1, RT 01/RW 02",
  );

  // Tanpa saldo → bayar QRIS/VA: tagihan terbit dan instruksi bayar tampil (gateway palsu, lajur A).
  await page.getByRole("button", { name: "Buat pesanan" }).click();
  await expect(page).toHaveURL(/\/tagihan\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("timer")).toContainText("Bayar sebelum");
  await page.getByRole("button", { name: "Tampilkan cara bayar" }).click();
  await expect(page.getByRole("img", { name: /QR/i })).toBeVisible();
  expect(
    await angka(`SELECT count(*) FROM alamat WHERE akun_id = $1 AND zona_id = $2`, [
      pembeli.id,
      zona.id,
    ]),
  ).toBe(1);
});
