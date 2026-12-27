// Panel admin pasca cut-off (T-058): E2E-14 picking & daftar antar (masuk kata sandi + TOTP lewat form, unduh
// kontak hanya dengan TOTP ulang), E2E-15 status paket maju (drop point diserahkan dengan kode ambil T-062) &
// pembeli melihat "Diterima", E2E-16 tidak diambil
// (F-28: TOTP, peserta diterima, tanpa WA & tanpa uang), E2E-13 WA mode log sesuai transisi + garis waktu H-11.
//
// Setup lewat API/fixture: grup 3 akun lunas dengan saldo (alur UI-nya di alur-grup.spec.ts), cut-off slot tes
// dimajukan (RT-02 a), job picking & daftar antar dipicu sekali. Admin dibuat lewat CLI (fixtures/admin.ts).
import type { Download, Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { apiAdmin, buatAdmin, contextAdmin, jumlahLogAdmin, kodeTotp } from "../fixtures/admin.js";
import { buatProduk, isiSaldo } from "../fixtures/data.js";
import { angka, q } from "../fixtures/db.js";
import { buatAlamat, grupTerkunci } from "../fixtures/grup.js";
import { expect, test, type Pembeli } from "../fixtures/index.js";
import { ANTREAN, picuJob } from "../fixtures/pekerja.js";
import { templateWa, tungguWaTerkirim } from "../fixtures/wa.js";

const SALDO_AWAL = 30_000; // FIKTIF
const QTY = 3;

async function isiCsv(d: Download): Promise<string> {
  const p = await d.path();
  return readFile(p, "utf8");
}

/** Admin mengubah status satu paket lewat form "Ubah status" (alasan wajib; TOTP bila diminta). */
async function ubahStatus(
  page: Page,
  kodePaket: string,
  statusBaru: string,
  o: { kodeTotp?: string } = {},
): Promise<void> {
  const tabel = page.getByRole("region", { name: "Status kirim paket" });
  const baris = tabel.getByRole("row").filter({ hasText: kodePaket });
  await baris.getByRole("button", { name: "Ubah status" }).click();
  const form = page.getByRole("form", { name: `Ubah status paket ${kodePaket}` });
  await form.getByRole("combobox", { name: "Status baru (hanya maju)" }).selectOption({
    label: statusBaru,
  });
  await form
    .getByRole("textbox", { name: "Alasan / catatan (wajib, tercatat di log)" })
    .fill("Uji E2E: status kirim sesuai catatan kurir");
  if (o.kodeTotp !== undefined) {
    await form
      .getByRole("textbox", { name: "Kode authenticator (6 digit, kode baru)" })
      .fill(o.kodeTotp);
  }
  const simpan = page.waitForResponse((r) =>
    /\/api\/admin\/pengiriman\/slot\/[^/]+\/paket\/[^/]+\/status$/.test(r.url()),
  );
  await form.getByRole("button", { name: "Simpan status" }).click();
  expect((await simpan).status()).toBe(200);
  await expect(form).toHaveCount(0);
  await expect(baris.getByRole("cell").nth(3)).toHaveText(statusBaru);
}

/** T-062: operator mengetik kode ambil dari layar pembeli lewat form "Serah dengan kode". */
async function serahDenganKode(
  page: Page,
  kodePaket: string,
  kodeAmbil: string,
  statusHarap: 200 | 422,
): Promise<void> {
  const tabel = page.getByRole("region", { name: "Status kirim paket" });
  const baris = tabel.getByRole("row").filter({ hasText: kodePaket });
  const form = page.getByRole("form", { name: `Serah paket ${kodePaket} dengan kode ambil` });
  if ((await form.count()) === 0) {
    await baris.getByRole("button", { name: "Serah dengan kode" }).click();
  }
  await form.getByRole("textbox", { name: "Kode ambil (6 huruf/angka)" }).fill(kodeAmbil);
  const kirim = page.waitForResponse((r) =>
    /\/api\/admin\/pengiriman\/slot\/[^/]+\/paket\/[^/]+\/serah-kode$/.test(r.url()),
  );
  await form.getByRole("button", { name: "Cocokkan & serahkan" }).click();
  expect((await kirim).status()).toBe(statusHarap);
  if (statusHarap === 200) {
    await expect(form).toHaveCount(0);
    await expect(baris.getByRole("cell").nth(3)).toHaveText("Diterima");
  }
}

/** Pembeli membuka detail pesanan Belanja Bareng dari /pesanan (tab Berjalan atau Selesai). */
async function bukaPesanan(p: Pembeli, tab: "Berjalan" | "Selesai"): Promise<void> {
  await p.page.goto("/pesanan");
  await p.page.getByRole("tab", { name: tab }).click();
  await p.page
    .getByRole("link", { name: /^Belanja Bareng/ })
    .first()
    .click();
  await expect(p.page).toHaveURL(/\/pesanan\/[0-9a-f-]{36}$/);
}

test("E2E-13–16: picking & daftar antar, status paket maju, tidak diambil, WA log sesuai transisi", async ({
  browser,
  pembeliBaru,
  slot,
  zona,
}) => {
  // Satu admin memakai hingga 4 langkah TOTP (buat, masuk, unduh kontak, tidak diambil): bisa menunggu satu
  // jendela 30 dtk (fixtures/admin.ts).
  test.setTimeout(180_000);
  const produk = await buatProduk(); // satuan 1.200, Belanja Bareng 1.100 (FIKTIF)
  const satuanJualId = produk.satuan[0]?.id ?? "";
  const hana = await pembeliBaru({ nama: "Hana", waOptin: true });
  const ani = await pembeliBaru({ nama: "Ani", waOptin: true });
  const budi = await pembeliBaru({ nama: "Budi", waOptin: true });
  for (const p of [hana, ani, budi]) await isiSaldo(p.id, SALDO_AWAL);
  const alamatAni = await buatAlamat(ani, zona, "Jalan Uji Kurir Nomor 7, RT 03/RW 04");
  const kode = await grupTerkunci({
    zona,
    slot,
    host: hana,
    anggota: [ani, budi],
    satuanJualId,
    qty: QTY,
    antarRumah: { akunId: ani.id, alamatId: alamatAni },
  });
  // Picking (LocalInventory) diterima → paket per peserta (G12); lalu daftar antar J-08.
  await picuJob(ANTREAN.kirimPicking);
  await expect
    .poll(
      () =>
        angka(
          `SELECT count(*) FROM paket WHERE grup_id = (SELECT id FROM grup WHERE kode_link = $1)`,
          [kode],
        ),
      {
        timeout: 30_000,
      },
    )
    .toBe(3);
  await picuJob(ANTREAN.daftarAntar);
  await expect
    .poll(() => angka(`SELECT count(*) FROM daftar_antar WHERE slot_kirim_id = $1`, [slot.id]), {
      timeout: 30_000,
    })
    .toBeGreaterThan(0);

  // --- E2E-13 (bagian 1): WA "grup dikunci" ke ketiga akun; garis waktu "Harga final dikunci" ----------------
  for (const p of [hana, ani, budi])
    await tungguWaTerkirim(p.id, "grup_dikunci", { kritis: false });
  await bukaPesanan(hana, "Berjalan");
  await expect(hana.page.getByRole("status")).toHaveText(/^Harga final dikunci · sedang disiapkan/);
  const urlPesananHana = hana.page.url();

  // --- E2E-14: admin masuk lewat form (kata sandi → kode authenticator) ---------------------------------------
  const admin = await buatAdmin({ nama: "Admin Kirim Uji" });
  const ctxAdmin = await contextAdmin(browser);
  try {
    const page = await ctxAdmin.newPage();
    await page.goto("/admin");
    await expect(page.getByRole("heading", { name: "Masuk panel admin" })).toBeVisible();
    await page.getByRole("textbox", { name: "Nomor HP" }).fill(admin.nomorHp);
    await page.getByLabel("Kata sandi").fill(admin.kataSandi);
    await page.getByRole("button", { name: "Lanjut" }).click();
    await page.getByRole("textbox", { name: "Kode authenticator" }).fill(await kodeTotp(admin));
    await page.getByRole("button", { name: "Masuk" }).click();
    await page
      .getByRole("navigation", { name: "Menu admin" })
      .getByRole("link", { name: "Picking & antar" })
      .click();
    await expect(page.getByRole("heading", { name: "Picking & antar", level: 1 })).toBeVisible();

    await page.goto(`/admin/pengiriman/${slot.id}`);
    await expect(page.getByRole("heading", { level: 1, name: /^Slot / })).toBeVisible();
    // Daftar picking per barang: total 3 akun × 3 pcs, rincian per kode paket; TANPA nama/HP/alamat pembeli.
    const picking = page.getByRole("region", { name: "Daftar picking gudang" });
    const barisBarang = picking.getByRole("row").filter({ hasText: produk.nama });
    await expect(barisBarang).toContainText("9 pcs");
    await expect(barisBarang).toContainText(`${kode}-1 × 3`);
    const layar = page.getByRole("main");
    for (const teks of ["Hana", "Ani", "Budi", "Jalan Uji Kurir", ani.nomorHp.slice(1)]) {
      await expect(layar).not.toContainText(teks);
    }

    // Daftar antar tanpa kontak: unduh langsung, tanpa kolom HP/alamat.
    const antar = page.getByRole("region", { name: /^Daftar antar/ });
    const unduhPolos = page.waitForEvent("download");
    await antar.getByRole("button", { name: "Unduh CSV" }).click();
    const csvPolos = await isiCsv(await unduhPolos);
    expect(csvPolos).toContain(`${kode}-2`);
    expect(csvPolos).not.toContain("Jalan Uji Kurir");
    expect(csvPolos).not.toContain(ani.nomorHp.slice(1));

    // Kontak & alamat: tombol terkunci sampai kode authenticator BARU diisi; tanpa kode via API → TOTP_WAJIB.
    const tanpaKode = await apiAdmin(ctxAdmin.request).kirim(
      "POST",
      `/api/admin/pengiriman/slot/${slot.id}/antar/unduh`,
      { format: "csv", kontak: true },
    );
    expect(tanpaKode).toMatchObject({ status: 403, json: { kode: "TOTP_WAJIB" } });
    await antar.getByRole("checkbox", { name: /^Sertakan nama, nomor HP & alamat/ }).check();
    await expect(antar.getByRole("button", { name: "Unduh CSV" })).toBeDisabled();
    await antar
      .getByRole("textbox", {
        name: /^Kode authenticator \(6 digit, kode baru untuk setiap unduhan/,
      })
      .fill(await kodeTotp(admin));
    const unduhKontak = page.waitForEvent("download");
    await antar.getByRole("button", { name: "Unduh CSV" }).click();
    const csvKontak = await isiCsv(await unduhKontak);
    expect(csvKontak).toContain("Jalan Uji Kurir Nomor 7");
    expect(csvKontak).toContain(ani.nomorHp.slice(1));
    // T-072: unduh massal berkontak tercatat dengan izin pengiriman.unduh_kontak (+ pii.lihat dicek).
    expect(await jumlahLogAdmin(admin.id, "pengiriman.unduh_kontak")).toBe(1);

    // --- E2E-15: status paket maju; mundur ditolak; pembeli melihat "Diterima"; WA-12/13/14 -----------------
    // Nomor paket = urutan bergabung: 1 Hana (drop point), 2 Ani (antar rumah), 3 Budi (drop point).
    await ubahStatus(page, `${kode}-1`, "Siap diambil");
    // T-062 (PK-11): serah di drop point dengan kode ambil. Pembeli membuka halaman pesanan → kode tampil;
    // operator mengetik kode itu di panel. Salah dulu sekali (sisa percobaan), lalu benar → Diterima.
    await hana.page.goto(urlPesananHana);
    const kartuKode = hana.page.getByRole("region", { name: "Kode ambil" });
    await expect(kartuKode).toContainText("Tunjukkan kode ini ke petugas");
    const teksKode = (await hana.page.locator(".kode-ambil__kode").textContent()) ?? "";
    expect(teksKode).toMatch(
      /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{3}-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{3}$/,
    );
    // Pembeli lain tidak melihat kode Hana (404 identik), dan halaman admin tidak pernah memuat kode.
    const idPesananHana = new URL(urlPesananHana).pathname.split("/").pop() ?? "";
    const intip = await budi.page.request.get(`/api/pesanan/${idPesananHana}/kode-ambil`);
    expect(intip.status()).toBe(404);
    await serahDenganKode(
      page,
      `${kode}-1`,
      teksKode.startsWith("2") ? "3" + teksKode.slice(1) : "2" + teksKode.slice(1),
      422,
    );
    await expect(page.getByRole("alert")).toContainText("Sisa 4 percobaan");
    await serahDenganKode(page, `${kode}-1`, teksKode.toLowerCase(), 200);
    await expect(page.getByRole("main")).not.toContainText(teksKode);
    await ubahStatus(page, `${kode}-2`, "Diantar");
    await ubahStatus(page, `${kode}-2`, "Diterima");
    const detail = await apiAdmin(ctxAdmin.request).get(`/api/admin/pengiriman/slot/${slot.id}`);
    const paketHana = (detail.json["paket"] as { id: string; kode: string; versi: string }[]).find(
      (p) => p.kode === `${kode}-1`,
    );
    const mundur = await apiAdmin(ctxAdmin.request).kirim(
      "POST",
      `/api/admin/pengiriman/slot/${slot.id}/paket/${paketHana?.id ?? ""}/status`,
      { ke: "SIAP_DIAMBIL", versiSebelum: paketHana?.versi, alasan: "Uji mundur status" },
    );
    expect(mundur).toMatchObject({ status: 422, json: { kode: "DITOLAK" } });

    await hana.page.goto(urlPesananHana);
    await expect(hana.page.getByRole("status")).toHaveText("Pesanan diterima");
    const garis = hana.page.getByRole("region", { name: "Garis waktu" });
    await expect(garis).toContainText("Siap diambil");
    await expect(garis).toContainText("Diterima");
    await tungguWaTerkirim(hana.id, "pesanan_siap_diambil", { kritis: true });
    await tungguWaTerkirim(hana.id, "pesanan_diterima", { kritis: false });
    await tungguWaTerkirim(ani.id, "pesanan_diantar", { kritis: true });
    await tungguWaTerkirim(ani.id, "pesanan_diterima", { kritis: false });

    // --- E2E-16: tidak diambil di drop point (F-28): wajib TOTP; peserta diterima; tanpa WA & tanpa uang ------
    const saldoBudiSebelum = await angka(`SELECT saldo_rp FROM akun_saldo WHERE akun_id = $1`, [
      budi.id,
    ]);
    await ubahStatus(page, `${kode}-3`, "Siap diambil");
    await ubahStatus(page, `${kode}-3`, "Tidak diambil", { kodeTotp: await kodeTotp(admin) });
    await tungguWaTerkirim(budi.id, "pesanan_siap_diambil", { kritis: true });
    // WA Budi persis: dikunci + siap diambil (tidak ada WA untuk "tidak diambil" maupun "diterima").
    expect(await templateWa(budi.id)).toEqual(["grup_dikunci", "pesanan_siap_diambil"]);
    expect(await angka(`SELECT saldo_rp FROM akun_saldo WHERE akun_id = $1`, [budi.id])).toBe(
      saldoBudiSebelum,
    );
    expect(
      await q(
        `SELECT p.status FROM peserta_grup p JOIN grup g ON g.id = p.grup_id WHERE g.kode_link = $1 AND p.akun_id = $2`,
        [kode, budi.id],
      ),
    ).toEqual([{ status: "DITERIMA" }]);
    await bukaPesanan(budi, "Selesai");
    await expect(budi.page.getByRole("status")).toHaveText("Pesanan diterima");

    // --- E2E-13 (bagian 2): urutan WA lengkap Hana & Ani sesuai transisi ---------------------------------------
    expect(await templateWa(hana.id)).toEqual([
      "grup_dikunci",
      "pesanan_siap_diambil",
      "pesanan_diterima",
    ]);
    expect(await templateWa(ani.id)).toEqual([
      "grup_dikunci",
      "pesanan_diantar",
      "pesanan_diterima",
    ]);
    expect(await jumlahLogAdmin(admin.id, "pengiriman.ubah_status")).toBe(5);
    // Serah dengan kode: satu percobaan salah + satu serah (log tanpa kode).
    expect(await jumlahLogAdmin(admin.id, "pengiriman.serah_kode")).toBe(2);
  } finally {
    await ctxAdmin.close();
  }
});
