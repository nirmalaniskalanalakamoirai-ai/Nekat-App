// E2E-25 akun beku (T-058, TC-GO-48/49, TC-PAY-23): akun dibekukan setelah gabung → progres grup turun (akun beku
// tidak dihitung) dan /checkout/:kode menampilkan "Akun tidak aktif" tanpa tombol coba lagi; setelah tagihan
// terbit, /tagihan/:id akun beku menampilkan pesan server tanpa "Coba lagi". Pembekuan lewat fixture (RT-03:
// panel CS belum ada), dengan alasan wajib seperti CHECK `akun_dibekukan_alasan`.
import { buatProduk } from "../fixtures/data.js";
import { q, satu } from "../fixtures/db.js";
import { grupDenganBarang, pratinjau } from "../fixtures/grup.js";
import { expect, test } from "../fixtures/index.js";

async function bekukan(akunId: string): Promise<void> {
  await q(
    `UPDATE akun SET status = 'DIBEKUKAN', dibekukan_alasan = 'Uji E2E: dibekukan CS' WHERE id = $1`,
    [akunId],
  );
}

async function aktifkan(akunId: string): Promise<void> {
  await q(`UPDATE akun SET status = 'AKTIF', dibekukan_alasan = NULL WHERE id = $1`, [akunId]);
}

test("E2E-25: akun dibekukan setelah gabung → progres turun, checkout & tagihan menolak tanpa coba lagi", async ({
  pembeliBaru,
  slot,
  zona,
}) => {
  const produk = await buatProduk(); // satuan 1.200, Belanja Bareng 1.100 (FIKTIF)
  const host = await pembeliBaru({ nama: "Hana" });
  const ani = await pembeliBaru({ nama: "Ani" });
  const budi = await pembeliBaru({ nama: "Budi" });
  const kode = await grupDenganBarang({
    zona,
    slot,
    host,
    anggota: [ani, budi],
    satuanJualId: produk.satuan[0]?.id ?? "",
    qty: 3,
  });
  await host.page.goto(`/g/${kode}`);
  await expect(host.page.getByText("3 akun · syarat 3 akun")).toBeVisible();
  await expect(host.page.getByText("Harga Belanja Bareng berlaku")).toBeVisible();

  // Budi dibekukan: progres host turun ke 2 akun dan harga kembali ke harga satuan.
  await bekukan(budi.id);
  await host.page.reload();
  await expect(host.page.getByText("2 akun · syarat 3 akun")).toBeVisible();
  // U-08 (T-064): status grup < minimum akun = "Kurang {x} orang".
  await expect(host.page.getByText("Kurang 1 orang", { exact: true })).toBeVisible();
  await expect(host.page.getByRole("paragraph").filter({ hasText: "Total kamu" })).toHaveText(
    /^Total kamu\s*Rp3\.600$/,
  );

  await budi.page.goto(`/checkout/${kode}`);
  const kartu = budi.page.getByRole("region", { name: "Akun tidak aktif" });
  await expect(kartu.getByRole("alert")).toHaveText(
    /^Akunmu sedang dibekukan, jadi belum bisa ikut grup\. Hubungi CS NEKAT\./,
  );
  await expect(kartu.getByRole("link", { name: "Ke katalog" })).toBeVisible();
  await expect(budi.page.getByRole("button", { name: /coba lagi/i })).toHaveCount(0);
  await expect(budi.page.getByRole("button", { name: /^Siap/ })).toHaveCount(0);

  // Aktif lagi → ikut dihitung; tagihan terbit (QRIS/VA, tanpa saldo), lalu Budi dibekukan lagi.
  await aktifkan(budi.id);
  await host.page.reload();
  await expect(host.page.getByText("3 akun · syarat 3 akun")).toBeVisible();
  for (const a of [ani, budi]) {
    const p = await pratinjau(a, kode);
    await a.api.kirim("PUT", `/api/grup/${kode}/siap`, {
      siap: true,
      totalDilihatRp: p.tagihanSaya?.totalRp ?? 0,
    });
  }
  await host.api.kirim("POST", `/api/grup/${kode}/tagihan`, {
    caraBayar: "SENDIRI",
    pakaiSaldo: false,
  });
  const tagihanBudi = await satu(
    `SELECT i.id FROM invoice i JOIN grup g ON g.id = i.grup_id WHERE g.kode_link = $1 AND i.pembayar_akun_id = $2`,
    [kode, budi.id],
  );
  await bekukan(budi.id);
  await budi.page.goto(`/tagihan/${tagihanBudi}`);
  // C16-01: akun beku boleh MELIHAT status tagihan, tetapi tanpa jalan bayar dan tanpa "coba lagi".
  await expect(budi.page.getByRole("alert")).toContainText("dibekukan");
  await expect(budi.page.getByText("Pembayaran sedang gangguan")).toHaveCount(0);
  await expect(budi.page.getByRole("button", { name: "Coba lagi" })).toHaveCount(0);
  await expect(budi.page.getByRole("button", { name: "Tampilkan cara bayar" })).toHaveCount(0);
  await expect(budi.page.getByRole("button", { name: /QRIS|Virtual account|Bayar/i })).toHaveCount(
    0,
  );
});
