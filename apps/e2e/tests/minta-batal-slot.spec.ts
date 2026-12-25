// E2E T-067 (AG-09, F-21 langkah 4): admin membatalkan slot setelah harga terkunci → grup pindah ke slot pengganti
// (API admin + TOTP), anggota membuka halaman pesanan (tujuan tombol WA-16) dan membatalkan pesanannya: seluruh
// dana tersisa kembali ke Poin NEKAT (saldo kembali tepat ke saldo awal), anggota lain memilih "Tetap kirim", dan
// picking hanya membuat paket untuk anggota yang tetap kirim.
//
// Setup lewat API/fixture: grup 3 akun lunas dengan saldo (alur UI-nya di alur-grup.spec.ts), cut-off dimajukan
// (RT-02 a). Semua rupiah FIKTIF.
import { adminMasuk, apiAdmin, contextAdmin, kodeTotp } from "../fixtures/admin.js";
import { buatProduk, buatSlot, isiSaldo } from "../fixtures/data.js";
import { angka, q, satu } from "../fixtures/db.js";
import { grupTerkunci } from "../fixtures/grup.js";
import { expect, test, type Pembeli } from "../fixtures/index.js";
import { ANTREAN, picuJob } from "../fixtures/pekerja.js";

const SALDO_AWAL = 30_000; // FIKTIF

async function bukaPesanan(p: Pembeli): Promise<void> {
  await p.page.goto("/pesanan");
  await p.page
    .getByRole("link", { name: /^Belanja Bareng/ })
    .first()
    .click();
  await expect(p.page).toHaveURL(/\/pesanan\/[0-9a-f-]{36}$/);
}

const saldo = (akunId: string) =>
  angka(`SELECT COALESCE((SELECT saldo_rp FROM akun_saldo WHERE akun_id = $1), 0)`, [akunId]);

test("E2E-17: jadwal kirim dipindah F-21 → anggota membatalkan pesanan dari H-11, dana kembali ke Poin NEKAT", async ({
  browser,
  pembeliBaru,
  slot,
  zona,
}) => {
  test.setTimeout(120_000);
  const produk = await buatProduk();
  const satuanJualId = produk.satuan[0]?.id ?? "";
  const hana = await pembeliBaru({ nama: "Hana" });
  const ani = await pembeliBaru({ nama: "Ani" });
  const budi = await pembeliBaru({ nama: "Budi" });
  for (const p of [hana, ani, budi]) await isiSaldo(p.id, SALDO_AWAL);
  // Tes lain yang berjalan paralel memicu job picking global (fixtures/pekerja.ts): picking grup ini yang langsung
  // diterima membuat grup DIPROSES (di luar F-21). Picking grup ini ditunda seperti Gudang yang belum menerima;
  // bila tetap kalah balapan (sangat jarang), ulangi dengan slot baru (maks. 3×).
  let slotAsal = slot;
  let grupId: string;
  let saldoAniAwal: number;
  for (let coba = 0; ; coba++) {
    saldoAniAwal = await saldo(ani.id);
    const kode = await grupTerkunci({
      zona,
      slot: slotAsal,
      host: hana,
      anggota: [ani, budi],
      satuanJualId,
      qty: 2,
    });
    grupId = await satu(`SELECT id FROM grup WHERE kode_link = $1`, [kode]);
    const tunda = await q(
      `UPDATE outbox SET kirim_setelah = now() + interval '1 day'
        WHERE grup_id = $1 AND jenis = 'PICKING' AND status = 'MENUNGGU' RETURNING id`,
      [grupId],
    );
    const st = await satu(`SELECT status FROM grup WHERE id = $1`, [grupId]);
    if (tunda.length === 1 && st === "HARGA_TERKUNCI") break;
    if (coba >= 2) throw new Error("picking grup uji selalu diterima sebelum bisa ditunda");
    slotAsal = await buatSlot(zona);
  }

  // --- Admin: batalkan slot (TOTP ulang), grup pindah ke slot pengganti di zona yang sama -------------------
  const tujuan = await buatSlot(zona);
  const ctxAdmin = await contextAdmin(browser);
  try {
    const { admin } = await adminMasuk(ctxAdmin);
    const versi = await satu(
      `SELECT (extract(epoch from diubah_pada) * 1000000)::bigint::text AS id FROM slot_kirim WHERE id = $1`,
      [slotAsal.id],
    );
    const r = await apiAdmin(ctxAdmin.request).kirim(
      "POST",
      `/api/admin/slot/${slotAsal.id}/batalkan`,
      {
        slotTujuanId: tujuan.id,
        versiSebelum: versi,
        alasan: "Uji E2E: armada rusak",
        kodeTotp: await kodeTotp(admin),
      },
    );
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(r.json["dipindah"]).toEqual([grupId]);
  } finally {
    await ctxAdmin.close();
  }

  // --- Ani: kartu "Jadwal kirim dipindah" → Batalkan pesanan → konfirmasi ----------------------------------
  await bukaPesanan(ani);
  const kartu = ani.page.getByRole("region", { name: "Jadwal kirim dipindah" });
  await expect(kartu).toContainText("Harga tidak berubah");
  await expect(kartu).toContainText(/Bila dibatalkan: Rp[\d.]+ kembali ke Poin NEKAT kamu\./);
  await kartu.getByRole("button", { name: "Batalkan pesanan" }).click();
  await expect(kartu.getByRole("heading", { name: "Batalkan pesanan ini?" })).toBeVisible();
  const kirim = ani.page.waitForResponse((x) =>
    /\/api\/pesanan\/[^/]+\/minta-batal$/.test(x.url()),
  );
  await kartu.getByRole("button", { name: "Ya, batalkan" }).click();
  expect((await kirim).status()).toBe(200);
  await expect(ani.page.getByRole("region", { name: "Pesanan kamu dibatalkan" })).toContainText(
    /Rp[\d.]+ sudah masuk Poin NEKAT kamu\./,
  );
  await expect(ani.page.getByText("Pesanan dibatalkan", { exact: true }).first()).toBeVisible();
  // Seluruh dana tersisa kembali: saldo Ani tepat kembali ke saldo sebelum belanja (bayar penuh dari saldo).
  expect(await saldo(ani.id)).toBe(saldoAniAwal);
  const ledger = await q(
    `SELECT kunci_idempotensi FROM ledger_saldo WHERE akun_id = $1 AND kunci_idempotensi LIKE 'refund:%:SLOT_BATAL:%'`,
    [ani.id],
  );
  expect(ledger).toEqual([
    { kunci_idempotensi: expect.stringMatching(new RegExp(`:SLOT_BATAL:${slotAsal.id}$`)) },
  ]);

  // --- Budi: Tetap kirim (tanpa panggilan server) -----------------------------------------------------------
  await bukaPesanan(budi);
  const kartuBudi = budi.page.getByRole("region", { name: "Jadwal kirim dipindah" });
  await kartuBudi.getByRole("button", { name: "Tetap kirim" }).click();
  await expect(kartuBudi).toContainText("Pesananmu tetap dikirim di jadwal baru.");
  expect(await saldo(budi.id)).toBeLessThan(SALDO_AWAL);

  // --- Picking diterima → paket hanya untuk Hana & Budi ------------------------------------------------------
  await q(`UPDATE outbox SET kirim_setelah = now() WHERE grup_id = $1 AND jenis = 'PICKING'`, [
    grupId,
  ]);
  await picuJob(ANTREAN.kirimPicking);
  await expect
    .poll(() => angka(`SELECT count(*) FROM paket WHERE grup_id = $1`, [grupId]), {
      timeout: 30_000,
    })
    .toBe(2);
  expect(
    await angka(
      `SELECT count(*) FROM paket pk JOIN peserta_grup p ON p.id = pk.peserta_id WHERE p.akun_id = $1`,
      [ani.id],
    ),
  ).toBe(0);
});
