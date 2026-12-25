// E2E-35 COD / bayar di tempat (T-051, T-052b; T-058): akun LAYAK (jalur job KPI mingguan, fixture RT-03) melihat
// opsi "Bayar di tempat" hanya untuk antar ke rumah; akun belum layak tidak melihat apa pun soal COD. Pesanan COD
// tanpa batas bayar. Penyelesaian di panel: admin A mencatat tunai (nomor bukti + TOTP), admin B (four-eyes K-60,
// ambang kosong = semua) menyetujui → LUNAS. Cabang penolakan: ditolak saat diantar → DIBATALKAN, saldo kembali.
import type { Page } from "@playwright/test";
import {
  adminMasuk,
  contextAdmin,
  jumlahLogAdmin,
  kodeTotp,
  type AdminUji,
} from "../fixtures/admin.js";
import { buatProduk, isiSaldo, jadikanLayakCod } from "../fixtures/data.js";
import { angka, satu } from "../fixtures/db.js";
import { buatAlamat } from "../fixtures/grup.js";
import { expect, test, type Pembeli } from "../fixtures/index.js";

const ALAMAT = "Jalan Uji Tunai Nomor 9, RT 05/RW 01";

async function keBeliSendiri(page: Page, namaProduk: string): Promise<void> {
  await page.goto(`/cari?q=${encodeURIComponent(namaProduk)}`);
  await page.getByRole("article", { name: namaProduk, exact: true }).getByRole("link").click();
  await page.getByRole("button", { name: "Tambah ke keranjang" }).click();
  await page.getByRole("banner").getByRole("link", { name: "Keranjang" }).click();
  await page.getByRole("link", { name: "Beli sendiri (harga satuan)" }).click();
  await expect(page.getByRole("heading", { name: "Beli sendiri", level: 1 })).toBeVisible();
}

const opsiCod = (page: Page) => page.getByRole("radio", { name: /^Bayar di tempat \(tunai\)/ });

/**
 * Di halaman Beli sendiri: pembeli layak COD memilih antar ke rumah + bayar di tempat lalu membuat pesanan.
 * Mengembalikan nomor pesanan, sisa bayar tunai, dan id tagihan.
 */
async function pesanCod(p: Pembeli, o: { pakaiSaldo?: boolean } = {}) {
  const { page } = p;
  await page.getByRole("radio", { name: /^Antar ke rumah/ }).check();
  await page
    .getByRole("list", { name: "Alamat antar" })
    .getByRole("radio", { name: ALAMAT })
    .check();
  await expect(opsiCod(page)).toBeVisible();
  await opsiCod(page).check();
  if (o.pakaiSaldo) await page.getByRole("checkbox", { name: /^Pakai Saldo NEKAT/ }).check();
  await page.getByRole("button", { name: "Buat pesanan" }).click();
  const status = page.getByRole("status");
  await expect(status).toHaveText(
    /^Pesanan \S+ dibuat\. Siapkan uang tunai Rp[\d.]+ saat barang diterima\.$/,
  );
  const teks = (await status.textContent()) ?? "";
  const nomor = /^Pesanan (\S+) dibuat/.exec(teks)?.[1] ?? "";
  const sisa = /tunai (Rp[\d.]+) saat/.exec(teks)?.[1] ?? "";
  // Pesanan COD tanpa batas bayar: tidak ada tagihan/timer, langsung "Bayar tunai saat diterima" di /pesanan.
  await page.getByRole("link", { name: "Lihat pesanan" }).click();
  const daftar = page.getByRole("region", { name: "Beli sendiri" }).getByRole("listitem");
  await expect(daftar).toHaveCount(1);
  await expect(daftar).toContainText("Bayar tunai saat diterima");
  await expect(page.getByRole("timer")).toHaveCount(0);
  const invoiceId = await satu(
    `SELECT i.id FROM invoice i JOIN pesanan_individu pi ON pi.invoice_id = i.id WHERE i.nomor = $1`,
    [nomor],
  );
  return { nomor, sisa, invoiceId };
}

/** Admin membuka detail pesanan COD dari daftar "Penyelesaian COD". */
async function bukaDetailCod(page: Page, nomor: string): Promise<void> {
  await page.goto("/admin/cod/pesanan");
  await page.getByRole("searchbox", { name: "Cari nomor pesanan" }).fill(nomor);
  await page.getByRole("link", { name: nomor, exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: `Pesanan ${nomor}` })).toBeVisible();
}

async function isiFormUang(page: Page, nama: string, admin: AdminUji, alasan: string) {
  const form = page.getByRole("form", { name: nama });
  await form.getByRole("textbox", { name: "Alasan (wajib, tercatat di log)" }).fill(alasan);
  await form
    .getByRole("textbox", { name: "Kode authenticator (6 digit, kode baru)" })
    .fill(await kodeTotp(admin));
  await form.getByRole("checkbox", { name: "Saya sudah memeriksa data di atas" }).check();
  return form;
}

test("E2E-35: akun layak COD → bayar di tempat (antar rumah) → admin A catat tunai, admin B setujui → lunas", async ({
  browser,
  pembeliBaru,
  zona,
}) => {
  test.setTimeout(150_000);
  const produk = await buatProduk(); // harga satuan 1.200 (FIKTIF)
  const layak = await pembeliBaru({ nama: "Wati" });
  const belum = await pembeliBaru({ nama: "Yudi" });
  await jadikanLayakCod(layak.id);
  for (const p of [layak, belum]) await buatAlamat(p, zona, ALAMAT);

  // Akun belum layak: tanpa kartu COD di /pesanan dan tanpa opsi bayar di tempat, walau antar ke rumah.
  await belum.page.goto("/pesanan");
  await expect(belum.page.getByRole("heading", { name: "Pesanan", level: 1 })).toBeVisible();
  await expect(
    belum.page.getByRole("heading", { name: "Bayar di tempat tersedia untukmu" }),
  ).toHaveCount(0);
  await keBeliSendiri(belum.page, produk.nama);
  await belum.page.getByRole("radio", { name: /^Antar ke rumah/ }).check();
  await belum.page
    .getByRole("list", { name: "Alamat antar" })
    .getByRole("radio", { name: ALAMAT })
    .check();
  await expect(belum.page.getByRole("radio", { name: /^QRIS \/ Virtual Account/ })).toBeChecked();
  await expect(opsiCod(belum.page)).toHaveCount(0);
  await expect(belum.page.getByRole("main")).not.toContainText(/bayar di tempat/i);

  // Akun layak: kartu COD tampil; ambil di drop point → tanpa opsi COD (hanya antar rumah, K-59).
  await layak.page.goto("/pesanan");
  await expect(
    layak.page.getByRole("heading", { name: "Bayar di tempat tersedia untukmu" }),
  ).toBeVisible();
  await keBeliSendiri(layak.page, produk.nama);
  await expect(
    layak.page.getByRole("radio", { name: /^Ambil sendiri di drop point/ }),
  ).toBeChecked();
  await expect(opsiCod(layak.page)).toHaveCount(0);
  const { nomor, sisa, invoiceId } = await pesanCod(layak);
  expect(sisa).toMatch(/^Rp[1-9]/);

  // --- Admin A mencatat tunai (nomor bukti + TOTP) → menunggu persetujuan admin kedua ------------------------
  const ctxA = await contextAdmin(browser);
  const ctxB = await contextAdmin(browser);
  try {
    const a = await adminMasuk(ctxA, { nama: "Admin Kasir Uji" });
    await bukaDetailCod(a.page, nomor);
    await expect(a.page.getByRole("main")).toContainText(
      new RegExp(`Sisa bayar tunai\\s*${sisa.replace(".", "\\.")}`),
    );
    const formTunai = a.page.getByRole("form", { name: "Tunai diterima" });
    await formTunai
      .getByRole("textbox", { name: "Jumlah tunai diterima (Rp)" })
      .fill(sisa.replace(/\D/g, ""));
    await formTunai
      .getByRole("textbox", { name: "Nomor nota / bukti serah terima" })
      .fill("NOTA-UJI-001");
    await isiFormUang(a.page, "Tunai diterima", a.admin, "Uji E2E: tunai diterima kurir");
    await formTunai.getByRole("button", { name: "Catat tunai diterima" }).click();
    await expect(a.page.getByRole("status").filter({ hasText: "Tunai tercatat" })).toHaveText(
      "Tunai tercatat. Menunggu persetujuan admin kedua sebelum pesanan lunas.",
    );
    // Chip di judul (baris tabel konfirmasi ada di <details> tertutup).
    await expect(
      a.page
        .getByText("Menunggu persetujuan admin kedua", { exact: true })
        .filter({ visible: true }),
    ).toHaveCount(1);
    // Pencatat tidak bisa memutus catatannya sendiri (form persetujuan tidak tampil untuknya).
    await expect(a.page.getByRole("button", { name: "Setujui" })).toHaveCount(0);
    expect(await satu(`SELECT status FROM invoice WHERE id = $1`, [invoiceId])).toBe("DITERBITKAN");

    // --- Admin B (admin lain) menyetujui → LUNAS --------------------------------------------------------------
    const b = await adminMasuk(ctxB, { nama: "Admin Pemeriksa Uji" });
    await bukaDetailCod(b.page, nomor);
    await expect(b.page.getByRole("heading", { name: "Persetujuan admin kedua" })).toBeVisible();
    await expect(
      b.page.getByText(/^Dicatat Admin Kasir Uji pada .*, bukti NOTA-UJI-001\.$/),
    ).toBeVisible();
    await b.page.getByRole("button", { name: "Setujui" }).click();
    const formSetuju = await isiFormUang(
      b.page,
      "Setujui konfirmasi tunai",
      b.admin,
      "Uji E2E: nota cocok",
    );
    await formSetuju.getByRole("button", { name: "Setujui & tandai lunas" }).click();
    await expect(b.page.getByRole("status").filter({ hasText: "Pesanan lunas." })).toBeVisible();
    await expect(b.page.getByText("Lunas", { exact: true })).toBeVisible();
    expect(await satu(`SELECT status FROM invoice WHERE id = $1`, [invoiceId])).toBe("LUNAS");
    expect(await jumlahLogAdmin(a.admin.id, "cod.tunai_catat")).toBe(1);
    expect(await jumlahLogAdmin(b.admin.id, "cod.tunai_setujui")).toBe(1);

    await layak.page.goto("/pesanan");
    await expect(
      layak.page.getByRole("region", { name: "Beli sendiri" }).getByRole("listitem"),
    ).toContainText("Lunas");
  } finally {
    await ctxA.close();
    await ctxB.close();
  }
});

test("E2E-35 (penolakan): COD ditolak pembeli saat diantar → dibatalkan, saldo yang dipakai kembali", async ({
  browser,
  pembeliBaru,
  zona,
}) => {
  test.setTimeout(150_000);
  const produk = await buatProduk({
    satuan: [{ jenis: "PCS_1", harga: { modalRp: 4_000, satuanRp: 5_000, mitraRp: 4_500 } }], // FIKTIF
  });
  const p = await pembeliBaru({ nama: "Rina" });
  await jadikanLayakCod(p.id);
  await isiSaldo(p.id, 1_000); // FIKTIF: sebagian kecil total, sisanya tunai
  await buatAlamat(p, zona, ALAMAT);
  await keBeliSendiri(p.page, produk.nama);
  const { nomor, invoiceId } = await pesanCod(p, { pakaiSaldo: true });
  expect(await angka(`SELECT saldo_rp FROM akun_saldo WHERE akun_id = $1`, [p.id])).toBe(0);

  const ctx = await contextAdmin(browser);
  try {
    const a = await adminMasuk(ctx, { nama: "Admin Antar Uji" });
    await bukaDetailCod(a.page, nomor);
    const form = a.page.getByRole("form", { name: "Catat gagal antar / penolakan" });
    await form.getByRole("radio", { name: "Ditolak pembeli saat diantar" }).check();
    await expect(form).toContainText(
      "pesanan DIBATALKAN, stok dilepas. Saldo Rp1.000 yang dipakai dikembalikan.",
    );
    await isiFormUang(
      a.page,
      "Catat gagal antar / penolakan",
      a.admin,
      "Uji E2E: pembeli menolak barang",
    );
    await form.getByRole("button", { name: "Catat & batalkan pesanan" }).click();
    await expect(a.page.getByRole("status").filter({ hasText: "Pesanan dibatalkan." })).toHaveText(
      "Pesanan dibatalkan. Saldo Rp1.000 dikembalikan ke pembeli.",
    );
    expect(await satu(`SELECT status FROM invoice WHERE id = $1`, [invoiceId])).toBe("DIBATALKAN");
    expect(await angka(`SELECT saldo_rp FROM akun_saldo WHERE akun_id = $1`, [p.id])).toBe(1_000);
    expect(await jumlahLogAdmin(a.admin.id, "cod.antar_catat")).toBe(1);

    await p.page.goto("/pesanan");
    await expect(
      p.page.getByRole("region", { name: "Beli sendiri" }).getByRole("listitem"),
    ).toContainText("Dibatalkan");
  } finally {
    await ctx.close();
  }
});
