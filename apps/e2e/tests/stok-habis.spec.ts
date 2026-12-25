// E2E-23 stok habis (T-058). (a) kartu/detail "Stok habis" tanpa tombol tambah sudah diuji di E2E-02
// (zona-katalog.spec.ts). Di sini:
//   (b) stok turun setelah host membuka checkout → "Terbitkan tagihan" ditolak 422 STOK_KURANG → pesan + "Lihat
//       grup", tanpa tagihan;
//   (c) stok turun setelah semua lunas → cut-off mengalokasikan FIFO → baris yang tidak kebagian dikembalikan
//       ke saldo (REFUND), pembeli melihat "N dari M tersedia" + kredit Poin NEKAT, WA alokasi parsial.
// Stok lokal diubah lewat fixture (pengganti panel Stok & Gudang; RT-03), harga & stok FIKTIF.
import { buatProduk, isiSaldo, majukanCutoff, statusGrup } from "../fixtures/data.js";
import { angka, q } from "../fixtures/db.js";
import { grupDenganBarang, siapSaldo, terbitSendiriSaldo } from "../fixtures/grup.js";
import { expect, test, type Pembeli } from "../fixtures/index.js";
import { bekukanPratinjauSampai } from "../fixtures/jaringan.js";
import { ANTREAN, picuJob } from "../fixtures/pekerja.js";
import { tungguWaTerkirim } from "../fixtures/wa.js";

const QTY = 3;
const HARGA_GRUP = 1_100; // HARGA_UJI_BAWAAN.mitraRp (FIKTIF)

async function aturStok(skuId: string, tersedia: number): Promise<void> {
  await q(`UPDATE stok_lokasi SET tersedia = $2, data_pada = now() WHERE sku_id = $1`, [
    skuId,
    tersedia,
  ]);
}

test("E2E-23b: stok turun setelah checkout dibuka → terbit ditolak STOK_KURANG, tanpa tagihan", async ({
  pembeliBaru,
  slot,
  zona,
}) => {
  const produk = await buatProduk();
  const host = await pembeliBaru({ nama: "Hana" });
  const ani = await pembeliBaru({ nama: "Ani" });
  const budi = await pembeliBaru({ nama: "Budi" });
  const kode = await grupDenganBarang({
    zona,
    slot,
    host,
    anggota: [ani, budi],
    satuanJualId: produk.satuan[0]?.id ?? "",
    qty: QTY,
  });
  for (const a of [ani, budi]) {
    const p = (await a.api.get(`/api/grup/${kode}/checkout`)) as {
      tagihanSaya: { totalRp: number };
    };
    await a.api.kirim("PUT", `/api/grup/${kode}/siap`, {
      siap: true,
      totalDilihatRp: p.tagihanSaya.totalRp,
    });
  }

  const { page } = host;
  await bekukanPratinjauSampai(page, kode, { metode: "POST", akhiran: "tagihan" });
  await page.goto(`/checkout/${kode}`);
  await expect(page.getByText("Semua anggota yang berbelanja sudah Siap.")).toBeVisible();
  await aturStok(produk.skuId, 5); // < 3 akun × 3 pcs

  await page.getByRole("button", { name: "Terbitkan tagihan" }).click();
  const terbit = page.waitForResponse(
    (r) => r.url().endsWith(`/api/grup/${kode}/tagihan`) && r.request().method() === "POST",
  );
  await page
    .getByRole("group", { name: "Terbitkan tagihan sekarang?" })
    .getByRole("button", { name: /^Ya, terbitkan/ })
    .click();
  const r = await terbit;
  expect(r.status()).toBe(422);
  expect(((await r.json()) as { kode: string }).kode).toBe("STOK_KURANG");
  await expect(page.getByRole("alert")).toContainText(
    "Stok beberapa barang tidak cukup. Sesuaikan keranjang lalu coba lagi.",
  );
  await expect(page.getByRole("link", { name: "Lihat grup" }).first()).toHaveAttribute(
    "href",
    `/g/${kode}`,
  );
  await expect(page).toHaveURL(new RegExp(`/checkout/${kode}$`));
  expect(
    await angka(
      `SELECT count(*) FROM invoice i JOIN grup g ON g.id = i.grup_id WHERE g.kode_link = $1`,
      [kode],
    ),
  ).toBe(0);
});

/** Detail pesanan Belanja Bareng pembeli (satu-satunya pesanan akun uji ini) dari tab daftar pesanan. */
async function bukaPesanan(p: Pembeli, tab: "Berjalan" | "Batal"): Promise<void> {
  await p.page.goto("/pesanan");
  await p.page.getByRole("tab", { name: new RegExp(`^${tab}`) }).click();
  await p.page.getByRole("link", { name: /^Belanja Bareng/ }).click();
  await expect(p.page.getByRole("region", { name: "Garis waktu" })).toBeVisible();
}

test("E2E-23c: stok turun setelah lunas → cut-off FIFO, baris tak kebagian dikembalikan ke saldo", async ({
  pembeliBaru,
  slot,
  zona,
}) => {
  const produk = await buatProduk();
  const host = await pembeliBaru({ nama: "Hana", waOptin: true });
  const ani = await pembeliBaru({ nama: "Ani", waOptin: true });
  const budi = await pembeliBaru({ nama: "Budi", waOptin: true });
  const semua = [host, ani, budi];
  for (const p of semua) await isiSaldo(p.id, 10_000); // FIKTIF
  const kode = await grupDenganBarang({
    zona,
    slot,
    host,
    anggota: [ani, budi],
    satuanJualId: produk.satuan[0]?.id ?? "",
    qty: QTY,
  });
  for (const a of [ani, budi]) await siapSaldo(a, kode);
  await terbitSendiriSaldo(host, kode);

  const STOK_SISA = 5; // < 9 pcs yang sudah dibayar
  await aturStok(produk.skuId, STOK_SISA);
  await majukanCutoff(slot);
  await picuJob(ANTREAN.cutoff);
  await expect.poll(() => statusGrup(kode), { timeout: 30_000 }).toBe("HARGA_TERKUNCI");

  // Uang: total refund = (9 − 5) pcs × harga grup, lewat ledger REFUND; urutan FIFO per pembayaran.
  const refund = new Map<string, number>();
  for (const p of semua) {
    refund.set(
      p.id,
      await angka(
        `SELECT COALESCE(SUM(jumlah_rp), 0) FROM ledger_saldo WHERE akun_id = $1 AND jenis = 'REFUND'`,
        [p.id],
      ),
    );
  }
  const total = [...refund.values()].reduce((a, b) => a + b, 0);
  expect(total).toBe((semua.length * QTY - STOK_SISA) * HARGA_GRUP);

  for (const p of semua) {
    const r = refund.get(p.id) ?? 0;
    const tersedia = QTY - r / HARGA_GRUP;
    await bukaPesanan(p, tersedia === 0 ? "Batal" : "Berjalan");
    const barang = p.page.getByRole("region", { name: "Barang" });
    if (r === 0) {
      await expect(barang).not.toContainText("tersedia");
      await expect(p.page.getByRole("status")).toHaveText("Harga final dikunci · sedang disiapkan");
      continue;
    }
    const rp = `Rp${new Intl.NumberFormat("id-ID").format(r)}`;
    await expect(barang).toContainText(`${String(tersedia)} dari ${String(QTY)} tersedia`);
    // Tidak kebagian sama sekali → pesanan akun ini berhenti (tab Batal; teks status saat ini "Grup batal · …",
    // lihat catatan temuan T-058 di rencana-tes §2.4); kebagian sebagian → tetap berjalan.
    await expect(p.page.getByRole("status")).toHaveText(
      tersedia === 0
        ? new RegExp(`· ${rp} masuk Poin NEKAT$`)
        : `Harga final dikunci · sedang disiapkan · ${rp} masuk Poin NEKAT`,
    );
    await expect(p.page.getByRole("main")).toContainText(
      new RegExp(`Masuk Poin NEKAT\\s*\\+${rp}`),
    );
    expect(await angka(`SELECT saldo_rp FROM akun_saldo WHERE akun_id = $1`, [p.id])).toBe(
      10_000 - QTY * HARGA_GRUP + r,
    );
    await tungguWaTerkirim(p.id, "alokasi_parsial", { kritis: false });
  }
});
