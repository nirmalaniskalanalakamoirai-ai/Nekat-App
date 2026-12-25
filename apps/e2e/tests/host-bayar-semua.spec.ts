// E2E-28 host bayar semua (T-058, TC-GO-07/12/58, TC-PAY-19): host memilih "Saya bayar untuk semua", rincian
// anggota hanya nama samaran (K-32), lunas dengan Saldo NEKAT; anggota melihat "Tagihanmu dibayar oleh host"
// tanpa tombol bayar; harga turun sebelum cut-off → seluruh selisih masuk saldo HOST (pembayar), bukan anggota.
// Barang & Siap anggota lewat API (alur UI di alur-grup.spec.ts); pilihan host & terbit lewat UI.
import {
  aturHargaMitra,
  buatProduk,
  isiSaldo,
  majukanCutoff,
  statusGrup,
} from "../fixtures/data.js";
import { angka } from "../fixtures/db.js";
import { grupDenganBarang, pratinjau } from "../fixtures/grup.js";
import { expect, test } from "../fixtures/index.js";
import { ANTREAN, picuJob } from "../fixtures/pekerja.js";

const SALDO_HOST = 20_000; // FIKTIF

test("E2E-28: host bayar semua dengan saldo → anggota tanpa tombol bayar → selisih cut-off ke saldo host", async ({
  pembeliBaru,
  slot,
  zona,
}) => {
  const produk = await buatProduk(); // satuan 1.200, Belanja Bareng 1.100, modal 1.000 (FIKTIF)
  const satuanJualId = produk.satuan[0]?.id ?? "";
  const host = await pembeliBaru({ nama: "Hana" });
  const ani = await pembeliBaru({ nama: "Ani" });
  const budi = await pembeliBaru({ nama: "Budi" });
  await isiSaldo(host.id, SALDO_HOST);
  const kode = await grupDenganBarang({
    zona,
    slot,
    host,
    anggota: [ani, budi],
    satuanJualId,
    qty: 3,
  });
  for (const a of [ani, budi]) {
    const p = await pratinjau(a, kode);
    await a.api.kirim("PUT", `/api/grup/${kode}/siap`, {
      siap: true,
      totalDilihatRp: p.tagihanSaya?.totalRp ?? 0,
    });
  }

  const { page } = host;
  await page.goto(`/checkout/${kode}`);
  await expect(page.getByText("Semua anggota yang berbelanja sudah Siap.")).toBeVisible();
  // Radio kustom (input tersembunyi di balik label): klik teks pilihan seperti pengguna.
  await page.getByText("Saya bayar untuk semua (3 orang)").click();
  await expect(page.getByRole("radio", { name: "Saya bayar untuk semua (3 orang)" })).toBeChecked();
  const rincian = page.getByRole("list", { name: "Tagihan per anggota" });
  await expect(rincian.getByRole("listitem")).toHaveCount(3);
  await expect(rincian).toContainText("(kamu)");
  for (const teks of ["Ani", "Budi", ani.nomorHp.slice(1), budi.nomorHp.slice(1)]) {
    await expect(rincian).not.toContainText(teks);
  }
  await expect(page.getByText("Selisih harga nanti masuk Saldo NEKAT kamu.")).toBeVisible();
  await page.getByRole("switch", { name: /^Pakai Saldo NEKAT/ }).click();
  await page.getByRole("button", { name: /^Terbitkan tagihan/ }).click();
  await page
    .getByRole("group", { name: "Terbitkan tagihan sekarang?" })
    .getByRole("button", { name: "Ya, terbitkan · Rp9.900" })
    .click();
  await expect(page).toHaveURL(/\/tagihan\/[0-9a-f-]{36}$/);
  await expect(page.getByText("Pembayaran diterima")).toBeVisible();
  expect(await angka(`SELECT saldo_rp FROM akun_saldo WHERE akun_id = $1`, [host.id])).toBe(
    SALDO_HOST - 9_900,
  );

  // Anggota: tanpa tagihan sendiri, tanpa tombol bayar.
  await ani.page.goto(`/checkout/${kode}`);
  await expect(
    ani.page.getByRole("heading", { name: "Tagihan sudah terbit", level: 1 }),
  ).toBeVisible();
  await expect(ani.page.getByText("Tagihanmu dibayar oleh host.")).toBeVisible();
  await expect(ani.page.getByRole("link", { name: /^Bayar/ })).toHaveCount(0);
  await expect(ani.page.getByRole("link", { name: "Lihat tagihan" })).toHaveCount(0);

  // Harga turun sebelum cut-off → selisih (1.100 − 1.050) × 9 pcs = 450 ke HOST.
  await aturHargaMitra(satuanJualId, 1_050); // FIKTIF, tetap > modal
  await majukanCutoff(slot);
  await picuJob(ANTREAN.cutoff);
  await expect.poll(() => statusGrup(kode), { timeout: 30_000 }).toBe("HARGA_TERKUNCI");
  const selisih = (akunId: string) =>
    angka(
      `SELECT COALESCE(SUM(jumlah_rp), 0) FROM ledger_saldo WHERE akun_id = $1 AND jenis = 'SELISIH_HARGA'`,
      [akunId],
    );
  expect(await selisih(host.id)).toBe(450);
  expect(await selisih(ani.id)).toBe(0);
  expect(await selisih(budi.id)).toBe(0);
  await page.goto("/pesanan");
  await page.getByRole("link", { name: /^Belanja Bareng/ }).click();
  await expect(page.getByRole("status")).toHaveText(
    "Harga final dikunci · sedang disiapkan · Rp450 masuk Poin NEKAT",
  );
});
