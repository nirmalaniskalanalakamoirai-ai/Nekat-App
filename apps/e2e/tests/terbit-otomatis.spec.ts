// T-069 J-04 terbit otomatis (K-39), waktu dikendalikan sesuai RT-02 opsi (a): cut-off slot tes digeser lalu job
// `grup-batas-terbit` dipicu sekali. TTL uji 60 menit (konfigurasi global fixture, FIKTIF) → batas = cut-off − 60.
//   E2E-J04a: di batas anggota belum Siap dikeluarkan (WA-06d), tagihan terbit otomatis untuk yang Siap; anggota
//             melihat "Tagihan sudah terbit" dan tagihannya kedaluwarsa tepat di cut-off (N-07).
//   E2E-J04b: grup < 3 akun → pilihan K-11 dibuka sebelum batas (WA-08c); anggota memilih "Lanjut dengan harga
//             satuan" di halaman checkout; di batas tagihan harga satuan terbit untuknya, yang tidak memilih batal.
import { buatProduk, statusGrup, type SlotUji } from "../fixtures/data.js";
import { angka, q, satu } from "../fixtures/db.js";
import { grupDenganBarang, pratinjau } from "../fixtures/grup.js";
import { expect, test } from "../fixtures/index.js";
import { ANTREAN, picuJob } from "../fixtures/pekerja.js";
import { templateWa } from "../fixtures/wa.js";

/** Cut-off slot tes = sekarang + menit (tetap sebelum jam mulai slot). */
async function cutOffDalam(slot: SlotUji, menit: number): Promise<void> {
  await q(`UPDATE slot_kirim SET cut_off_pada = now() + make_interval(mins => $2) WHERE id = $1`, [
    slot.id,
    menit,
  ]);
}

test("E2E-J04a: di batas terbit → belum Siap dikeluarkan, tagihan terbit otomatis kedaluwarsa di cut-off", async ({
  pembeliBaru,
  slot,
  zona,
}) => {
  const produk = await buatProduk();
  const satuanJualId = produk.satuan[0]?.id ?? "";
  const host = await pembeliBaru({ nama: "Hesti", waOptin: true });
  const ani = await pembeliBaru({ nama: "Ani", waOptin: true });
  const budi = await pembeliBaru({ nama: "Budi", waOptin: true });
  const cici = await pembeliBaru({ nama: "Cici", waOptin: true });
  const kode = await grupDenganBarang({
    zona,
    slot,
    host,
    anggota: [ani, budi, cici],
    satuanJualId,
    qty: 3,
  });
  // Host juga menekan Siap (N-06: host berbarang yang belum Siap ikut dikeluarkan); Cici tidak.
  for (const a of [host, ani, budi]) {
    const p = await pratinjau(a, kode);
    await a.api.kirim("PUT", `/api/grup/${kode}/siap`, {
      siap: true,
      totalDilihatRp: p.tagihanSaya?.totalRp ?? 0,
    });
  }

  // Batas sudah lewat 1 menit (cut-off 59 menit lagi).
  await cutOffDalam(slot, 59);
  await picuJob(ANTREAN.terbitOtomatis);
  await expect.poll(() => statusGrup(kode), { timeout: 30_000 }).toBe("TAGIHAN_TERBIT");

  const status = async (akunId: string) =>
    satu(
      `SELECT p.status AS id FROM peserta_grup p JOIN grup g ON g.id = p.grup_id
        WHERE g.kode_link = $1 AND p.akun_id = $2`,
      [kode, akunId],
    );
  expect(await status(cici.id)).toBe("DIKELUARKAN");
  expect(await templateWa(cici.id)).toContain("grup_dikeluarkan_belum_siap");
  // Tagihan terbit otomatis: kedaluwarsa = cut-off (bukan terbit + 60 menit); presisi milidetik (jam JS), tidak
  // pernah melewati cut-off (A-04).
  expect(
    await angka(
      `SELECT count(*) FROM invoice i JOIN grup g ON g.id = i.grup_id JOIN slot_kirim s ON s.id = g.slot_kirim_id
        WHERE g.kode_link = $1 AND i.terbit_otomatis AND i.kedaluwarsa_pada <= s.cut_off_pada
          AND s.cut_off_pada - i.kedaluwarsa_pada < interval '1 millisecond'`,
      [kode],
    ),
  ).toBe(3);

  await ani.page.goto(`/checkout/${kode}`);
  await expect(
    ani.page.getByRole("heading", { name: "Tagihan sudah terbit", level: 1 }),
  ).toBeVisible();
  // Isi grup dibekukan setelah batas: keranjang tidak bisa diubah lagi.
  const ubah = await cici.api.mentah("PUT", `/api/grup/${kode}/keranjang/${satuanJualId}`, {
    qty: 1,
  });
  expect(ubah.status).toBe(404);
});

test("E2E-J04b: grup < 3 akun → pilihan K-11 di checkout; lanjut harga satuan → tagihan harga satuan di batas", async ({
  pembeliBaru,
  slot,
  zona,
}) => {
  const produk = await buatProduk(); // satuan 1.200, Belanja Bareng 1.100 (FIKTIF)
  const satuanJualId = produk.satuan[0]?.id ?? "";
  const host = await pembeliBaru({ nama: "Rina", waOptin: true });
  const ani = await pembeliBaru({ nama: "Sari", waOptin: true });
  const kode = await grupDenganBarang({
    zona,
    slot,
    host,
    anggota: [ani],
    satuanJualId,
    qty: 2,
  });

  // Jendela peringatan: batas 2 menit lagi (cut-off 62 menit lagi).
  await cutOffDalam(slot, 62);
  await picuJob(ANTREAN.terbitOtomatis);
  await expect
    .poll(
      async () =>
        angka(
          `SELECT count(*) FROM grup WHERE kode_link = $1 AND pilihan_gagal_dibuka_pada IS NOT NULL`,
          [kode],
        ),
      { timeout: 30_000 },
    )
    .toBe(1);
  expect(await templateWa(ani.id)).toContain("grup_gagal_pilih");

  const { page } = ani;
  await page.goto(`/checkout/${kode}`);
  const kartu = page.getByRole("region", { name: "Grup belum memenuhi syarat" });
  await expect(kartu).toBeVisible();
  await expect(kartu.getByText("Perkiraan tagihanmu dengan harga satuan: Rp2.400.")).toBeVisible();
  await kartu.getByRole("button", { name: "Lanjut dengan harga satuan" }).click();
  await expect(
    kartu.getByText("Pilihanmu: lanjut dengan harga satuan bila grup tidak memenuhi syarat."),
  ).toBeVisible();
  await expect(kartu.getByRole("button", { name: "Lanjut dengan harga satuan" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  // Batas lewat → grup < minimum: tidak ada yang dikeluarkan BELUM_SIAP; host (tidak memilih lanjut) BATAL K-11 +
  // WA-08b, Sari ditagih harga satuan.
  await cutOffDalam(slot, 59);
  await picuJob(ANTREAN.terbitOtomatis);
  await expect.poll(() => statusGrup(kode), { timeout: 30_000 }).toBe("TAGIHAN_TERBIT");
  expect(
    await angka(
      `SELECT count(*) FROM grup WHERE kode_link = $1 AND lanjut_satuan AND host_akun_id = $2`,
      [kode, ani.id],
    ),
  ).toBe(1);
  expect(
    await angka(
      `SELECT i.total_rp FROM invoice i JOIN grup g ON g.id = i.grup_id
        WHERE g.kode_link = $1 AND i.pembayar_akun_id = $2`,
      [kode, ani.id],
    ),
  ).toBe(2_400);
  const wa = await templateWa(host.id);
  expect(wa).toContain("grup_batal");
  expect(wa).not.toContain("grup_dikeluarkan_belum_siap");
  await page.reload();
  await expect(page.getByRole("heading", { name: "Tagihan sudah terbit", level: 1 })).toBeVisible();
});
