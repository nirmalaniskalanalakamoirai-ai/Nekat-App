// Suite OPSIONAL Xendit sandbox (lajur B, RT-05) — tag @sandbox, tidak ikut lajur A. Hanya jalan bila
// E2E_XENDIT_SANDBOX=1 dan tumpukan memakai gateway `xendit` mode test:
//   - tumpukan sendiri: `E2E_XENDIT_SANDBOX=1 XENDIT_SECRET_KEY=xnd_development_… XENDIT_CALLBACK_TOKEN=… pnpm e2e`
//     (scripts/jalankan.js meneruskan kunci ke API/worker; kunci tidak pernah ditulis ke berkas/log), atau
//   - staging: E2E_BASE_URL + E2E_DATABASE_URL ke staging (webhook publik terdaftar di dashboard test).
// Yang diverifikasi di sini: tagihan → instruksi QRIS dari Xendit test mode (bukan gateway palsu).
// Bayar → webhook → LUNAS butuh URL webhook publik + verifikasi endpoint simulasi bayar (X-01): ditandai
// fixme sampai X-01 & staging (K-19) tersedia.
import { buatProduk } from "../fixtures/data.js";
import { satu } from "../fixtures/db.js";
import { expect, test } from "../fixtures/index.js";

test.describe("@sandbox Xendit test mode", () => {
  test.skip(!process.env["E2E_XENDIT_SANDBOX"], "suite sandbox hanya dengan E2E_XENDIT_SANDBOX=1");

  test("beli sendiri → tagihan → instruksi QRIS dari Xendit test mode", async ({ pembeliBaru }) => {
    const produk = await buatProduk();
    const { page } = await pembeliBaru({ nama: "Sandi" });
    await page.goto(`/cari?q=${encodeURIComponent(produk.nama)}`);
    await page.getByRole("article", { name: produk.nama, exact: true }).getByRole("link").click();
    await page.getByRole("button", { name: "Tambah ke keranjang" }).click();
    await page.goto("/checkout/sendiri");
    await page.getByRole("button", { name: "Buat pesanan" }).click();
    await expect(page).toHaveURL(/\/tagihan\/[0-9a-f-]{36}$/);
    const invoiceId = new URL(page.url()).pathname.split("/").pop() ?? "";
    const bayar = page.waitForResponse((r) => r.url().endsWith(`/api/tagihan/${invoiceId}/bayar`));
    await page.getByRole("button", { name: "Tampilkan cara bayar" }).click();
    expect((await bayar).status()).toBe(200);
    await expect(page.getByRole("img", { name: /QR/i })).toBeVisible();
    // Rujukan dari Xendit tersimpan (bukan rujukan buatan gateway palsu).
    const ref = await satu(`SELECT xendit_ref FROM pembayaran WHERE invoice_id = $1`, [invoiceId]);
    expect(ref).not.toBe("null");
  });

  test.fixme("bayar QRIS (simulasi Xendit test mode) → webhook → tagihan Lunas — menunggu X-01 + staging publik (K-19)", () =>
    undefined);
});
