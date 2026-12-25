// Alur utama Belanja Bareng (T-043): E2E-06 buat grup → E2E-07 ikut grup (3 HP) → E2E-08 barang (T-064 DP-04 /
// U-03: host lewat "Belanja Bareng" di detail, Ani lewat "+" kartu, Budi lewat API RT-06) → E2E-09 checkout Siap & terbit → E2E-11 bayar dengan saldo → E2E-12 cut-off: harga turun,
// selisih masuk saldo → E2E-27 akses lintas akun.
//
// Pembayaran lajur A memakai Saldo NEKAT (saldo awal fixture, RT-03) sehingga tagihan LUNAS tanpa gateway.
// Bayar QRIS sampai LUNAS butuh webhook Xendit → lajur B (xendit-sandbox.spec.ts, @sandbox).
import type { Page } from "@playwright/test";
import {
  aturHargaMitra,
  buatProduk,
  isiSaldo,
  majukanCutoff,
  statusGrup,
} from "../fixtures/data.js";
import { angka } from "../fixtures/db.js";
import { expect, test } from "../fixtures/index.js";
import { ANTREAN, picuJob } from "../fixtures/pekerja.js";

const SALDO_AWAL = 10_000; // FIKTIF
const QTY = 3;

/** Anggota membuka checkout, memakai saldo, lalu menekan Siap (menunggu PUT /siap selesai). */
async function siapPakaiSaldo(page: Page, kode: string): Promise<void> {
  await page.goto(`/checkout/${kode}`);
  await expect(page.getByRole("heading", { name: "Checkout Belanja Bareng" })).toBeVisible();
  await page.getByRole("switch", { name: /^Pakai Saldo NEKAT/ }).click();
  await expect(page.getByRole("switch", { name: /^Pakai Saldo NEKAT/ })).toBeChecked();
  const siap = page.waitForResponse(
    (r) => r.url().endsWith(`/api/grup/${kode}/siap`) && r.request().method() === "PUT",
  );
  await page.getByRole("button", { name: "Siap · Rp3.300" }).click();
  expect((await siap).status()).toBe(204);
}

test("alur utama: buat grup → ikut → checkout → bayar saldo → cut-off → selisih ke saldo", async ({
  pembeliBaru,
  slot,
  zona,
}) => {
  const produk = await buatProduk(); // satuan 1.200, Belanja Bareng 1.100, modal 1.000 (FIKTIF)
  const satuanJualId = produk.satuan[0]?.id ?? "";
  const host = await pembeliBaru({ nama: "Hana" });
  const ani = await pembeliBaru({ nama: "Ani" });
  const budi = await pembeliBaru({ nama: "Budi" });
  for (const p of [host, ani, budi]) await isiSaldo(p.id, SALDO_AWAL);

  // --- E2E-06: buat grup di slot & drop point tes ---------------------------------------------------
  await host.page.goto("/grup/baru");
  await expect(host.page.getByRole("radio", { name: /09\.00–12\.00 WIB/ })).toBeChecked();
  await host.page
    .getByRole("group", { name: "Ambil sendiri di drop point" })
    .getByRole("radio", { name: new RegExp(`^${zona.dropPointNama}`) })
    .check();
  await host.page.getByRole("button", { name: "Buat grup & ajak tetangga" }).click();
  await expect(host.page).toHaveURL(/\/g\/[A-Z0-9]{6}$/);
  const kode = new URL(host.page.url()).pathname.split("/").pop() ?? "";
  await expect(host.page.getByRole("heading", { name: "Belanja Bareng", level: 1 })).toBeVisible();
  await expect(host.page.getByText("0 akun · syarat 3 akun")).toBeVisible();

  // --- E2E-07: akun ke-2 & ke-3 ikut dari link (context terpisah); gabung ulang tetap satu akun -------
  for (const anggota of [ani, budi]) {
    await anggota.page.goto(`/g/${kode}`);
    await anggota.page.getByRole("button", { name: "Ikut grup" }).click();
    await expect(anggota.page.getByRole("status")).toContainText("Kamu sudah ikut grup.");
  }
  const gabungUlang = await ani.api.mentah("POST", `/api/grup/${kode}/gabung`, {
    tujuan: { jenis: "DROP_POINT", dropPointKode: zona.dropPointKode },
  });
  expect(gabungUlang).toMatchObject({ status: 409, json: { kode: "SUDAH_ANGGOTA" } });
  await ani.page.reload();
  await expect(ani.page.getByRole("heading", { name: "Anggota (3 orang)" })).toBeVisible();
  await expect(ani.page.getByRole("button", { name: "Ikut grup" })).toHaveCount(0);

  // --- E2E-08 (T-064): tambah barang ke grup lewat UI (DP-04 / U-03: tepat satu grup → langsung masuk) ---
  // Host: detail produk (link id lama → URL slug kanonis, DP-01) → "Belanja Bareng" × QTY.
  await host.page.goto(`/p/${produk.id}`);
  await expect(host.page).toHaveURL(/\/p\/gula-uji-[a-z0-9-]+$/);
  const bb = host.page.getByRole("button", { name: "Belanja Bareng", exact: true });
  for (let i = 0; i < QTY; i++) {
    await bb.click();
    await expect(bb).toBeEnabled();
  }
  await expect(host.page.getByText("Masuk ke Grupmu", { exact: true })).toBeVisible();
  // Ani: "+" kartu katalog × QTY (U-03: satu grup → langsung ke Grupmu, tanpa stepper keranjang biasa).
  await ani.page.goto(`/cari?q=${encodeURIComponent(produk.nama)}`);
  const plus = ani.page
    .getByRole("article", { name: produk.nama, exact: true })
    .getByRole("button", { name: `Tambah 1 pcs ${produk.nama} ke Grupmu` });
  for (let i = 0; i < QTY; i++) {
    await plus.click();
    await expect(plus).toBeEnabled();
  }
  await expect(ani.page.getByText("Masuk ke Grupmu", { exact: true })).toBeVisible();
  // Budi: lewat API (RT-06, jalur API tetap diuji).
  await budi.api.kirim("PUT", `/api/grup/${kode}/keranjang/${satuanJualId}`, { qty: QTY });
  for (const p of [host, ani]) {
    const g = (await p.api.get(`/api/grup/${kode}`)) as {
      qtyDiKeranjang: Record<string, number>;
    };
    expect(g.qtyDiKeranjang[satuanJualId]).toBe(QTY);
  }

  // KP-01: syarat terpenuhi + tepat satu grup → kartu & detail menampilkan harga grup + coret (identik).
  const hargaGrup = "Harga satuan Rp1.200, sekarang Rp1.100 per pcs, Harga Belanja Bareng.";
  await expect
    .poll(
      async () => {
        await host.page.goto(`/cari?q=${encodeURIComponent(produk.nama)}`);
        return host.page.getByRole("article", { name: produk.nama, exact: true }).innerText();
      },
      { timeout: 15_000 },
    )
    .toContain("Rp1.100");
  await expect(host.page.getByRole("article", { name: produk.nama, exact: true })).toContainText(
    hargaGrup,
  );
  await host.page.goto(`/p/${produk.id}`);
  await expect(host.page.getByRole("main").getByText(hargaGrup).first()).toBeAttached();

  await host.page.goto(`/g/${kode}`);
  await expect(host.page.getByText("3 akun · syarat 3 akun")).toBeVisible();
  await expect(host.page.getByText("Harga Belanja Bareng berlaku")).toBeVisible();
  await expect(host.page.getByRole("list", { name: "Barang di keranjang grupmu" })).toContainText(
    produk.nama,
  );
  await expect(host.page.getByRole("paragraph").filter({ hasText: "Total kamu" })).toHaveText(
    /^Total kamu\s*Rp3\.300$/,
  );

  // --- E2E-09 + E2E-11: anggota Siap memakai saldo; host terbit (konfirmasi dua langkah) -------------
  await siapPakaiSaldo(ani.page, kode);
  await siapPakaiSaldo(budi.page, kode);

  await host.page.goto(`/checkout/${kode}`);
  await expect(host.page.getByText("Semua anggota yang berbelanja sudah Siap.")).toBeVisible();
  await expect(host.page.getByRole("radio", { name: "Tiap orang bayar sendiri" })).toBeChecked();
  await host.page.getByRole("switch", { name: /^Pakai Saldo NEKAT/ }).click();
  await host.page.getByRole("button", { name: "Terbitkan tagihan" }).click();
  const konfirmasi = host.page.getByRole("group", { name: "Terbitkan tagihan sekarang?" });
  await konfirmasi.getByRole("button", { name: "Ya, terbitkan · Rp3.300" }).click();
  await expect(host.page).toHaveURL(/\/tagihan\/[0-9a-f-]{36}$/);
  await expect(host.page.getByText("Pembayaran diterima")).toBeVisible();
  await expect(host.page.getByRole("definition").filter({ hasText: "−Rp3.300" })).toBeVisible();

  // Anggota: pesanan berjalan, sudah dibayar dengan saldo.
  await ani.page.goto("/pesanan");
  const kartuPesanan = ani.page.getByRole("link", { name: /^Belanja Bareng Rp3\.300/ });
  await expect(kartuPesanan).toContainText("Sudah dibayar");
  await kartuPesanan.click();
  await expect(ani.page).toHaveURL(/\/pesanan\/[0-9a-f-]{36}$/);
  const urlPesananAni = ani.page.url();
  const tagihan = ani.page.getByRole("region", { name: "Tagihan" });
  await expect(tagihan.getByRole("definition").first()).toHaveText("Lunas");
  const urlTagihanAni = new URL(
    (await tagihan.getByRole("link", { name: "Lihat tagihan" }).getAttribute("href")) ?? "",
    urlPesananAni,
  ).toString();

  // --- E2E-12: harga Belanja Bareng turun sebelum cut-off → harga final terkunci, selisih ke saldo -----
  await aturHargaMitra(satuanJualId, 1_050); // FIKTIF, tetap > modal 1.000
  await majukanCutoff(slot); // RT-02 (a): cut-off slot milik tes
  await picuJob(ANTREAN.cutoff);
  await expect.poll(() => statusGrup(kode), { timeout: 30_000 }).toBe("HARGA_TERKUNCI");

  await ani.page.reload();
  await expect(ani.page.getByRole("status")).toHaveText(
    "Harga final dikunci · sedang disiapkan · Rp150 masuk Poin NEKAT",
  );
  await expect(ani.page.getByRole("main")).toContainText(/Masuk Poin NEKAT\s*\+Rp150/);
  // Uang: selisih (1.100 − 1.050) × 3 = 150 per akun lewat ledger SELISIH_HARGA (bukan hanya teks).
  for (const p of [host, ani, budi]) {
    expect(
      await angka(
        `SELECT COALESCE(SUM(jumlah_rp), 0) FROM ledger_saldo WHERE akun_id = $1 AND jenis = 'SELISIH_HARGA'`,
        [p.id],
      ),
    ).toBe(150);
    expect(await angka(`SELECT saldo_rp FROM akun_saldo WHERE akun_id = $1`, [p.id])).toBe(
      SALDO_AWAL - 3_300 + 150,
    );
  }

  // --- E2E-27: akun lain membuka tagihan & pesanan Ani → tidak ditemukan, tanpa data Ani -------------
  const orangLain = await pembeliBaru({ nama: "Lain" });
  await orangLain.page.goto(urlTagihanAni);
  await expect(orangLain.page.getByText("Tagihan tidak ditemukan.")).toBeVisible();
  await expect(orangLain.page.getByText("Rp3.300")).toHaveCount(0);
  await orangLain.page.goto(urlPesananAni);
  await expect(orangLain.page.getByText("Pesanan tidak ditemukan.")).toBeVisible();
  await expect(orangLain.page.getByText(produk.nama)).toHaveCount(0);
});
