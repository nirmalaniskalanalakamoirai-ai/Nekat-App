// E2E-24 (T-058): harga Belanja Bareng diubah admin lewat panel "Harga & Margin" (alasan + kode authenticator)
// SETELAH anggota membuka checkout → "Siap · RpA" ditolak 409 CHECKOUT_BERUBAH → kartu "Total berubah"
// (role=alert, terfokus) → "Setuju & Siap · RpB" (probe R4, T-033c §3).
//
// Determinisme: checkout mem-polling pratinjau tiap 30 dtk; selama admin mengubah harga, tampilan anggota dibekukan
// pada pratinjau pertama sampai PUT /siap dikirim (fixtures/jaringan.ts). Tanpa ini hasil tes bergantung pada
// kapan polling jatuh.
import { adminMasuk, contextAdmin, jumlahLogAdmin, kodeTotp } from "../fixtures/admin.js";
import { buatProduk } from "../fixtures/data.js";
import { angka } from "../fixtures/db.js";
import { grupDenganBarang } from "../fixtures/grup.js";
import { bekukanPratinjauSampai } from "../fixtures/jaringan.js";
import { expect, test } from "../fixtures/index.js";

const QTY = 3;

test("E2E-24: admin menaikkan harga saat anggota di checkout → 409 → kartu Total berubah → Setuju & Siap", async ({
  browser,
  pembeliBaru,
  slot,
  zona,
}) => {
  test.setTimeout(150_000);
  const produk = await buatProduk(); // satuan 1.200, Belanja Bareng 1.100, modal 1.000 (FIKTIF)
  const satuanJualId = produk.satuan[0]?.id ?? "";
  const host = await pembeliBaru({ nama: "Hana" });
  const ani = await pembeliBaru({ nama: "Ani" });
  const budi = await pembeliBaru({ nama: "Budi" });
  const kode = await grupDenganBarang({
    zona,
    slot,
    host,
    anggota: [ani, budi],
    satuanJualId,
    qty: QTY,
  });

  // Anggota membuka checkout dan melihat total RpA (3 × 1.100).
  const { page } = ani;
  await bekukanPratinjauSampai(page, kode, { metode: "PUT", akhiran: "siap" });
  await page.goto(`/checkout/${kode}`);
  await expect(page.getByRole("heading", { name: "Checkout Belanja Bareng" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Siap · Rp3.300" })).toBeVisible();

  // Admin menaikkan Harga Mitra Grosir (Belanja Bareng) 1.100 → 1.150 lewat panel (TOTP ulang).
  const ctx = await contextAdmin(browser);
  try {
    const a = await adminMasuk(ctx, { nama: "Admin Harga Uji" });
    await a.page.goto(`/admin/harga/${produk.id}`);
    await expect(a.page.getByRole("heading", { level: 1, name: produk.nama })).toBeVisible();
    const kartu = a.page.getByRole("article", { name: /^Satuan / });
    await kartu
      .getByRole("textbox", { name: "Nilai Harga Mitra Grosir (Belanja Bareng)" })
      .fill("1150");
    await a.page.getByRole("button", { name: "Pratinjau harga" }).click();
    await expect(kartu).toContainText("Harga Belanja Bareng Rp1.150");
    const form = a.page.getByRole("form", { name: "Simpan harga" });
    // Kenaikan harga tanpa peringatan & tanpa perubahan tayang: tidak ada centang konfirmasi tambahan.
    await expect(form.getByRole("checkbox")).toHaveCount(0);
    await form.getByRole("textbox", { name: "Alasan perubahan" }).fill("Uji E2E: harga beli naik");
    await form
      .getByRole("textbox", { name: "Kode authenticator (6 digit)" })
      .fill(await kodeTotp(a.admin));
    const simpan = a.page.waitForResponse(
      (r) =>
        r.url().endsWith(`/api/admin/harga/produk/${produk.id}`) && r.request().method() === "PUT",
    );
    await form.getByRole("button", { name: "Simpan harga" }).click();
    expect((await simpan).status()).toBe(200);
    expect(
      await angka(
        `SELECT harga_jual_rp FROM harga_level WHERE satuan_jual_id = $1 AND level = 'MITRA_GROSIR'`,
        [satuanJualId],
      ),
    ).toBe(1_150);
    expect(await jumlahLogAdmin(a.admin.id, "harga.ubah")).toBeGreaterThan(0);
  } finally {
    await ctx.close();
  }

  // Anggota menekan Siap dengan total lama → 409 → kartu "Total berubah" terfokus, total terbaru 3 × 1.150.
  const siapLama = page.waitForResponse(
    (r) => r.url().endsWith(`/api/grup/${kode}/siap`) && r.request().method() === "PUT",
  );
  await page.getByRole("button", { name: "Siap · Rp3.300" }).click();
  const r409 = await siapLama;
  expect(r409.status()).toBe(409);
  expect(((await r409.json()) as { kode: string }).kode).toBe("CHECKOUT_BERUBAH");
  const kartuBerubah = page.getByRole("alert").filter({ hasText: "Total berubah" });
  await expect(kartuBerubah).toBeFocused();
  await expect(kartuBerubah).toContainText("Tadi kamu melihat Rp3.300. Total terbaru Rp3.450.");

  const siapBaru = page.waitForResponse(
    (r) => r.url().endsWith(`/api/grup/${kode}/siap`) && r.request().method() === "PUT",
  );
  await kartuBerubah.getByRole("button", { name: "Setuju & Siap · Rp3.450" }).click();
  expect((await siapBaru).status()).toBe(204);
  await expect(kartuBerubah).toHaveCount(0);
  // Siap tercatat dengan total yang DISETUJUI (CK-11), bukan total lama.
  expect(
    await angka(
      `SELECT k.siap_total_rp FROM keranjang k JOIN grup g ON g.id = k.grup_id
        WHERE g.kode_link = $1 AND k.akun_id = $2 AND k.siap_pada IS NOT NULL`,
      [kode, ani.id],
    ),
  ).toBe(3_450);
});
