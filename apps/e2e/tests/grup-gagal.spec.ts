// Cabang gagal (docs/test/rencana-tes.md §2.2), waktu dikendalikan sesuai RT-02 opsi (a):
//   E2E-20a grup < 3 akun tanpa tagihan sampai cut-off → Grup batal.
//   E2E-20b grup dengan akun LUNAS < 3 (anggota ke-3 tidak bayar) → TTL lewat (E2E-21) → grup batal,
//           dana yang sudah dibayar kembali penuh sebagai Poin NEKAT.
//   E2E-10 (sebagian, lajur A): instruksi QRIS tampil dari gateway palsu sebelum TTL lewat.
//   E2E-13 (cabang batal/dikeluarkan, T-058): WA mode log per transisi, dicek lewat fixtures/wa.ts.
import type { Page } from "@playwright/test";
import {
  buatProduk,
  isiSaldo,
  lewatkanTtlTagihan,
  majukanCutoff,
  statusGrup,
} from "../fixtures/data.js";
import { angka, satu } from "../fixtures/db.js";
import { expect, test, type Pembeli } from "../fixtures/index.js";
import { ANTREAN, picuJob } from "../fixtures/pekerja.js";
import { templateWa, tungguWaTerkirim } from "../fixtures/wa.js";

test("E2E-20a: grup 2 akun tanpa tagihan sampai cut-off → Grup batal", async ({
  pembeliBaru,
  slot,
  zona,
}) => {
  const produk = await buatProduk();
  const host = await pembeliBaru({ nama: "Cici" });
  const anggota = await pembeliBaru({ nama: "Dodi" });
  const tujuan = { tujuan: { jenis: "DROP_POINT", dropPointKode: zona.dropPointKode } };

  // Setup lewat API (buat/ikut grup sudah diuji lewat UI di alur-grup.spec.ts).
  const g = (await host.api.kirim("POST", "/api/grup", { slotKirimId: slot.id, ...tujuan })) as {
    grup: { kode: string };
  };
  const kode = g.grup.kode;
  await anggota.api.kirim("POST", `/api/grup/${kode}/gabung`, tujuan);
  for (const p of [host, anggota]) {
    await p.api.kirim("PUT", `/api/grup/${kode}/keranjang/${produk.satuan[0]?.id ?? ""}`, {
      qty: 2,
    });
  }
  await anggota.page.goto(`/g/${kode}`);
  // U-08: status grup < minimum akun = "Kurang {x} orang".
  await expect(anggota.page.getByText("Kurang 1 orang", { exact: true })).toBeVisible();

  await majukanCutoff(slot);
  await picuJob(ANTREAN.cutoff);
  await expect.poll(() => statusGrup(kode), { timeout: 30_000 }).toBe("BATAL");

  await anggota.page.reload();
  await expect(anggota.page.getByText("Grup batal", { exact: true })).toBeVisible();
  await expect(anggota.page.getByText("Grup ini sudah tidak menerima anggota baru.")).toBeVisible();
  await expect(anggota.page.getByRole("button", { name: "Ikut grup" })).toHaveCount(0);
  // Tidak ada tagihan, jadi tidak ada uang yang bergerak.
  expect(
    await angka(
      `SELECT count(*) FROM invoice i JOIN grup g ON g.id = i.grup_id WHERE g.kode_link = $1`,
      [kode],
    ),
  ).toBe(0);
});

async function siap(page: Page, kode: string, pakaiSaldo: boolean): Promise<void> {
  await page.goto(`/checkout/${kode}`);
  if (pakaiSaldo) await page.getByRole("switch", { name: /^Pakai Saldo NEKAT/ }).click();
  const r = page.waitForResponse(
    (x) => x.url().endsWith(`/api/grup/${kode}/siap`) && x.request().method() === "PUT",
  );
  await page.getByRole("button", { name: "Siap · Rp3.300" }).click();
  expect((await r).status()).toBe(204);
}

test("E2E-20b + E2E-21: anggota tidak bayar sampai TTL → dikeluarkan; lunas < 3 → grup batal, dana kembali ke saldo", async ({
  pembeliBaru,
  slot,
  zona,
}) => {
  const produk = await buatProduk();
  const host = await pembeliBaru({ nama: "Eko" });
  // Opt-in WA: E2E-13 (cabang batal/dikeluarkan) memeriksa outbox WA kedua akun ini.
  const ani = await pembeliBaru({ nama: "Fani", waOptin: true });
  const tidakBayar = await pembeliBaru({ nama: "Gita", waOptin: true });
  const tujuan = { tujuan: { jenis: "DROP_POINT", dropPointKode: zona.dropPointKode } };
  const pembayar: Pembeli[] = [host, ani];
  for (const p of pembayar) await isiSaldo(p.id, 10_000); // FIKTIF

  const g = (await host.api.kirim("POST", "/api/grup", { slotKirimId: slot.id, ...tujuan })) as {
    grup: { kode: string };
  };
  const kode = g.grup.kode;
  for (const p of [ani, tidakBayar]) await p.api.kirim("POST", `/api/grup/${kode}/gabung`, tujuan);
  for (const p of [host, ani, tidakBayar]) {
    await p.api.kirim("PUT", `/api/grup/${kode}/keranjang/${produk.satuan[0]?.id ?? ""}`, {
      qty: 3,
    });
  }
  await siap(ani.page, kode, true);
  await siap(tidakBayar.page, kode, false);
  await host.page.goto(`/checkout/${kode}`);
  await host.page.getByRole("switch", { name: /^Pakai Saldo NEKAT/ }).click();
  await host.page.getByRole("button", { name: "Terbitkan tagihan" }).click();
  await host.page.getByRole("button", { name: "Ya, terbitkan · Rp3.300" }).click();
  await expect(host.page.getByText("Pembayaran diterima")).toBeVisible();

  // E2E-10 (lajur A, sebagian): anggota tanpa saldo melihat tagihan & instruksi QRIS (gateway palsu).
  const invoiceId = await satu(`SELECT id FROM invoice WHERE pembayar_akun_id = $1`, [
    tidakBayar.id,
  ]);
  await tidakBayar.page.goto(`/tagihan/${invoiceId}`);
  await expect(tidakBayar.page.getByRole("timer")).toContainText("Bayar sebelum");
  await expect(
    tidakBayar.page.getByRole("radio", { name: "QRIS (semua bank & e-wallet)" }),
  ).toBeChecked();
  const bayar = tidakBayar.page.waitForResponse(
    (r) => r.url().endsWith(`/api/tagihan/${invoiceId}/bayar`) && r.request().method() === "POST",
  );
  await tidakBayar.page.getByRole("button", { name: "Tampilkan cara bayar" }).click();
  expect((await bayar).status()).toBe(200);
  await expect(tidakBayar.page.getByRole("img", { name: /QR/i })).toBeVisible();

  // E2E-21: TTL tagihan anggota lewat (RT-02 a) → J-01 → KEDALUWARSA, peserta dikeluarkan.
  await lewatkanTtlTagihan(invoiceId);
  await picuJob(ANTREAN.ttlSapu);
  await expect
    .poll(() => satu(`SELECT status FROM invoice WHERE id = $1`, [invoiceId]), { timeout: 30_000 })
    .toBe("KEDALUWARSA");
  await tidakBayar.page.reload();
  await expect(tidakBayar.page.getByRole("status")).toContainText(
    "Waktu bayar habis. Kamu dikeluarkan dari grup.",
  );
  await expect(tidakBayar.page.getByRole("button", { name: "Tampilkan cara bayar" })).toHaveCount(
    0,
  );

  // E2E-20b: akun lunas 2 < 3 → grup batal (cut-off/TTL), dana lunas kembali penuh ke saldo.
  await majukanCutoff(slot);
  await picuJob(ANTREAN.cutoff);
  await expect.poll(() => statusGrup(kode), { timeout: 30_000 }).toBe("BATAL");

  await ani.page.goto("/pesanan");
  await ani.page.getByRole("tab", { name: /^Batal/ }).click();
  const kartu = ani.page.getByRole("link", { name: /^Belanja Bareng Rp3\.300/ });
  await expect(kartu).toContainText("Grup batal");
  await kartu.click();
  await expect(ani.page.getByRole("status")).toHaveText("Grup batal · Rp3.300 masuk Poin NEKAT");
  await expect(ani.page.getByRole("main")).toContainText(/Masuk Poin NEKAT\s*\+Rp3\.300/);
  for (const p of pembayar) {
    expect(await angka(`SELECT saldo_rp FROM akun_saldo WHERE akun_id = $1`, [p.id])).toBe(10_000);
  }

  // E2E-13 (cabang batal): WA mode log sesuai transisi. Fani (lunas pakai saldo) hanya "grup batal, dana
  // kembali"; Gita: tagihan terbit → kedaluwarsa (dikeluarkan) → grup batal tanpa dana. Semua kritis → LOG.
  await tungguWaTerkirim(ani.id, "grup_batal_dana", { kritis: true });
  for (const t of ["tagihan_terbit", "tagihan_kedaluwarsa", "grup_batal"]) {
    await tungguWaTerkirim(tidakBayar.id, t, { kritis: true });
  }
  expect(await templateWa(ani.id)).toEqual(["grup_batal_dana"]);
  expect(await templateWa(tidakBayar.id)).toEqual([
    "tagihan_terbit",
    "tagihan_kedaluwarsa",
    "grup_batal",
  ]);
});
