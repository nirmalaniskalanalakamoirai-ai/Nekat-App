// E2E J-04 batas terbit tagihan (K-39, T-069; TC-NJ-17/18). Waktu dikendalikan RT-02 opsi (a): cut-off slot MILIK
// TES digeser sehingga batas terbit (cut-off − TTL 60 menit, fixture FIKTIF) sudah lewat, lalu job J-04 dipicu
// sekali. Host tidak menekan "Terbitkan tagihan".
//   - Anggota yang belum Siap dikeluarkan (WA-06d), sisanya menerima tagihan terbit otomatis (WA-04) yang
//     kedaluwarsa tepat di cut-off (N-07(b)); setelah batas Siap/keranjang ditolak (MELEWATI_BATAS_TERBIT).
import { buatProduk, statusGrup } from "../fixtures/data.js";
import { q, satu } from "../fixtures/db.js";
import { grupDenganBarang, pratinjau } from "../fixtures/grup.js";
import { expect, test } from "../fixtures/index.js";
import { ANTREAN, picuJob } from "../fixtures/pekerja.js";

test("E2E J-04: host diam sampai batas → belum Siap dikeluarkan, tagihan terbit otomatis untuk yang Siap", async ({
  pembeliBaru,
  slot,
  zona,
}) => {
  const produk = await buatProduk();
  const host = await pembeliBaru({ nama: "Hadi" });
  const ani = await pembeliBaru({ nama: "Ani", waOptin: true });
  const budi = await pembeliBaru({ nama: "Budi" });
  const cici = await pembeliBaru({ nama: "Cici", waOptin: true });
  const kode = await grupDenganBarang({
    zona,
    slot,
    host,
    anggota: [ani, budi, cici],
    satuanJualId: produk.satuan[0]?.id ?? "",
    qty: 3,
  });
  // Host menandai Siap lewat kartu "Pesananmu sendiri" di checkout (N-06: host yang belum Siap ikut
  // dikeluarkan). Cici tidak pernah Siap.
  await host.page.goto(`/checkout/${kode}`);
  await expect(host.page.getByText(/tetap ikut bila tagihan terbit otomatis pukul/)).toBeVisible();
  const siapHost = host.page.waitForResponse(
    (x) => x.url().endsWith(`/api/grup/${kode}/siap`) && x.request().method() === "PUT",
  );
  await host.page.getByRole("button", { name: "Tandai Siap · Rp3.300" }).click();
  expect((await siapHost).status()).toBe(204);
  await expect(
    host.page.getByText(/Terbitkan tagihan sebelum .* WIB\. Bila belum, tagihan terbit otomatis/),
  ).toBeVisible();
  for (const a of [ani, budi]) {
    const total = (await pratinjau(a, kode)).tagihanSaya?.totalRp;
    await a.api.kirim("PUT", `/api/grup/${kode}/siap`, {
      siap: true,
      pakaiSaldo: false,
      totalDilihatRp: total,
    });
  }

  // Batas terbit lewat (cut-off 59 menit lagi, TTL 60): perubahan keranjang/Siap ditolak server.
  await q(
    `UPDATE slot_kirim SET cut_off_pada = date_trunc('second', now() + interval '59 minutes') WHERE id = $1`,
    [slot.id],
  );
  const telat = await cici.api.mentah("PUT", `/api/grup/${kode}/siap`, {
    siap: true,
    pakaiSaldo: false,
    totalDilihatRp: 3_300,
  });
  expect(telat).toMatchObject({ status: 409, json: { kode: "MELEWATI_BATAS_TERBIT" } });

  await picuJob(ANTREAN.batasTerbit);
  await expect.poll(() => statusGrup(kode), { timeout: 30_000 }).toBe("TAGIHAN_TERBIT");

  const peserta = await q(
    `SELECT p.akun_id, p.status FROM peserta_grup p JOIN grup g ON g.id = p.grup_id WHERE g.kode_link = $1`,
    [kode],
  );
  const status = new Map(peserta.map((x) => [String(x["akun_id"]), String(x["status"])]));
  expect(status.get(cici.id)).toBe("DIKELUARKAN");
  for (const a of [host, ani, budi]) expect(status.get(a.id)).toBe("MENUNGGU_BAYAR");
  expect(
    await satu(
      `SELECT count(*)::text AS id FROM invoice i JOIN grup g ON g.id = i.grup_id JOIN slot_kirim s ON s.id = g.slot_kirim_id
        WHERE g.kode_link = $1 AND i.terbit_otomatis AND i.kedaluwarsa_pada = s.cut_off_pada`,
      [kode],
    ),
  ).toBe("3");
  const wa = await q(`SELECT payload->>'template' AS t FROM outbox WHERE akun_id = $1`, [cici.id]);
  expect(wa.map((x) => x["t"])).toContain("grup_dikeluarkan_belum_siap");

  // Anggota yang Siap melihat tagihannya di aplikasi (UI yang sama dengan terbit manual).
  const invoiceId = await satu(`SELECT id FROM invoice WHERE pembayar_akun_id = $1`, [ani.id]);
  await ani.page.goto(`/tagihan/${invoiceId}`);
  await expect(ani.page.getByRole("timer")).toContainText("Bayar sebelum");
});
