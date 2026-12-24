// E2E-04 (masuk OTP → sesi → kembali ke halaman asal) + E2E-05 (S&K wajib sebelum buat/ikut grup).
// Satu-satunya tes yang masuk lewat form /masuk; tes lain masuk lewat API (fixtures/akun.ts).
import { kodeOtpTerakhir, nomorHpAcak } from "../fixtures/akun.js";
import { angka } from "../fixtures/db.js";
import { expect, test } from "../fixtures/index.js";

test("E2E-04 + E2E-05: masuk dari Buat grup → OTP → S&K → kembali ke Buat grup", async ({
  pembeliBaru,
}) => {
  const { page, context } = await pembeliBaru({ masuk: false });
  const nomorHp = nomorHpAcak();

  await page.goto("/grup/baru");
  await page.getByRole("link", { name: "Masuk untuk buat grup" }).click();
  await expect(page).toHaveURL(/\/masuk\?kembali=%2Fgrup%2Fbaru$/);

  await page.getByRole("textbox", { name: "Nomor WhatsApp" }).fill(nomorHp.slice(1));
  const otpTerkirim = page.waitForResponse((r) => r.url().endsWith("/api/masuk/otp"));
  await page.getByRole("button", { name: "Kirim kode lewat WhatsApp" }).click();
  expect((await otpTerkirim).status()).toBe(200);
  await expect(page.getByRole("heading", { name: "Masukkan kode", level: 1 })).toBeVisible();

  // Lajur A: WA_MODE=log, kode dibaca dari endpoint dev (bukan dari WhatsApp).
  const kode = await kodeOtpTerakhir(context.request, nomorHp);
  await page.getByRole("textbox", { name: "Kode 6 angka" }).fill(kode);
  await page.getByRole("button", { name: "Masuk", exact: true }).click();

  // E2E-05: akun baru belum menyetujui S&K → diarahkan ke /persetujuan, membawa tujuan asal.
  await expect(page).toHaveURL(/\/persetujuan\?kembali=%2Fgrup%2Fbaru$/);
  const setuju = page.getByRole("button", { name: "Setuju & lanjut" });
  await expect(setuju).toBeDisabled();
  await page
    .getByRole("checkbox", { name: /Saya telah membaca dan menyetujui Syarat & Ketentuan/ })
    .check();
  await setuju.click();

  // Kembali ke halaman asal dalam keadaan berlogin: layar Buat grup menampilkan slot, bukan ajakan masuk.
  await expect(page).toHaveURL(/\/grup\/baru$/);
  await expect(page.getByRole("group", { name: "Jadwal kirim" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Buat grup & ajak tetangga" })).toBeEnabled();

  // Sesi tetap ada setelah muat ulang (cookie sesi, bukan state memori), dan persetujuan tercatat.
  await page.goto("/pesanan");
  await expect(page.getByRole("heading", { name: "Pesanan", level: 1 })).toBeVisible();
  await expect(page).toHaveURL(/\/pesanan$/);
  expect(
    await angka(
      `SELECT count(*) FROM persetujuan_legal p JOIN akun a ON a.id = p.akun_id WHERE a.nomor_hp_e164 = $1`,
      [`+62${nomorHp.slice(1)}`],
    ),
  ).toBe(2);
});
