// LB-E-01..13 Lingkaran Belanja (T-076; docs/spec/T-074-lingkaran-belanja.md §15.3). Web + API + PostgreSQL nyata.
// Flag `fitur.lingkaran` dan versi minimum Kebijakan Privasi diisi global-setup di DB UJI; batas env `LINGKARAN_MAKS_*`
// diisi scripts/jalankan.js dengan angka UJI (bukan production). LB-E-09 mematikan flag sementara, jadi semua tes di
// berkas ini berjalan BERURUTAN di satu worker (tes berkas lain tidak bergantung pada flag ini).
import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { buatAlamat, grupDenganBarang, siapSaldo, terbitSendiriSaldo } from "../fixtures/grup.js";
import { buatProduk, buatSlot, isiSaldo, sewaZona } from "../fixtures/data.js";
import { angka, q, transaksi } from "../fixtures/db.js";
import { expect, test } from "../fixtures/index.js";
import {
  aturFiturLingkaran,
  belanjaLagiApi,
  bekukan,
  grupBerhasil,
  jawab,
  jumlahAnggotaSetuju,
  kodeGrupUlang,
  lingkaranSiap,
  simpanLingkaran,
  tujuanDp,
} from "../fixtures/lingkaran.js";

test.describe.configure({ mode: "default" });

const NAMA = "Blok Melati";
const JUDUL = `Lingkaran ${NAMA}`;

const lembar = (p: Page) => p.getByRole("dialog", { name: "Belanja Bareng lagi" });
const lembarBagikan = (p: Page) => p.getByRole("dialog", { name: "Ajak tetangga" });

async function bukaLembar(p: Page): Promise<void> {
  await p.getByRole("button", { name: "Belanja Bareng lagi" }).click();
  await expect(lembar(p)).toBeVisible();
  // Tempat ambil termuat sebelum mengirim (tombol utama aria-disabled selama belum ada tujuan).
  await expect(lembar(p).getByRole("group", { name: "Ambil sendiri di drop point" })).toBeVisible();
}

async function axe(p: Page, ...selektor: string[]): Promise<void> {
  let b = new AxeBuilder({ page: p }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]);
  for (const s of selektor) b = b.include(s);
  const hasil = await b.analyze();
  expect(hasil.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

test("LB-E-01 + LB-E-13: host simpan → A Ya, B Tidak → B tidak diajak lagi, lalu Gabung dari 'Pernah kamu tolak'", async ({
  pembeliBaru,
  zona,
  slot,
}) => {
  const host = await pembeliBaru({ nama: "Hana" });
  const ani = await pembeliBaru({ nama: "Ani" });
  const budi = await pembeliBaru({ nama: "Budi" });
  const kode = await grupBerhasil({ zona, slot, host, anggota: [ani, budi] });

  await host.page.goto(`/g/${kode}`);
  await host.page.getByLabel("Nama lingkaran (opsional)").fill(NAMA);
  await host.page.getByRole("button", { name: "Simpan sebagai Lingkaran" }).click();
  await expect(host.page.getByText(`Tersimpan di ${JUDUL} · 0 anggota`)).toBeVisible();
  const lingkaranId = String(
    (await q(`SELECT id FROM lingkaran WHERE pemilik_akun_id = $1`, [host.id]))[0]?.["id"],
  );

  await ani.page.goto(`/g/${kode}`);
  const ajakanAni = ani.page.getByRole("region", { name: `Gabung ${JUDUL}?` });
  await expect(ajakanAni).toBeVisible();
  await expect(ajakanAni).toContainText("hitung dari zona belanja terakhirmu");
  await ajakanAni.getByRole("button", { name: "Ya", exact: true }).click();
  await expect(ani.page.getByText(`Kamu bergabung dengan ${JUDUL}.`)).toBeVisible();

  await budi.page.goto(`/g/${kode}`);
  await budi.page
    .getByRole("region", { name: `Gabung ${JUDUL}?` })
    .getByRole("button", { name: "Tidak", exact: true })
    .click();
  await expect(budi.page.getByText(/kamu tidak bergabung/)).toBeVisible();

  expect(await jumlahAnggotaSetuju(lingkaranId)).toBe(1);
  // B tidak melihat ajakan lagi setelah muat ulang (baris DITOLAK).
  const tawaran = budi.page.waitForResponse((r) => r.url().endsWith("/api/lingkaran/tawaran"));
  await budi.page.reload();
  await tawaran;
  await expect(budi.page.getByRole("heading", { name: /Anggota \(3 orang\)/ })).toBeVisible();
  await expect(budi.page.getByRole("heading", { name: `Gabung ${JUDUL}?` })).toHaveCount(0);

  // Pemilik membuka lingkaran: 1 anggota (samaran).
  await host.page.getByRole("link", { name: "Buka lingkaran" }).click();
  await expect(host.page.getByRole("heading", { name: "Anggota (1 orang)" })).toBeVisible();
  await expect(host.page.getByRole("list", { name: "Anggota lingkaran" })).toContainText("A***");

  // LB-E-13: B membuka "Pernah kamu tolak" → tampilan calon tanpa daftar anggota → Gabung berhasil.
  await budi.page.goto("/lingkaran");
  const tolak = budi.page.getByRole("region", { name: "Pernah kamu tolak" });
  await tolak.getByRole("link", { name: `Gabung ${JUDUL}` }).click();
  await expect(budi.page.getByRole("heading", { name: JUDUL, level: 1 })).toBeVisible();
  await expect(budi.page.getByText("1 anggota", { exact: true })).toBeVisible();
  await expect(budi.page.getByRole("list", { name: "Anggota lingkaran" })).toHaveCount(0);
  await budi.page.getByRole("button", { name: "Gabung", exact: true }).click();
  await expect(budi.page.getByRole("heading", { name: "Anggota (2 orang)" })).toBeVisible();
  expect(await jumlahAnggotaSetuju(lingkaranId)).toBe(2);
});

test("LB-E-02: Belanja Bareng lagi → lembar bagikan /g/{kode} baru → A terima dari kotak Undangan → ikut grup", async ({
  pembeliBaru,
  zona,
  slot,
}) => {
  const host = await pembeliBaru({ nama: "Hana" });
  const ani = await pembeliBaru({ nama: "Ani" });
  const budi = await pembeliBaru({ nama: "Budi" });
  const { id } = await lingkaranSiap({
    zona,
    slot,
    host,
    anggota: [ani, budi],
    setuju: [ani],
    nama: NAMA,
  });

  await host.page.goto(`/lingkaran/${id}`);
  await bukaLembar(host.page);
  await lembar(host.page).getByRole("button", { name: "Buat grup & undang anggota" }).click();
  await expect(
    host.page.getByText("1 diundang · 0 beda zona · 0 belum bisa diundang"),
  ).toBeVisible();
  const [kodeBaru] = await kodeGrupUlang(id);
  expect(kodeBaru).toBeTruthy();
  await expect(lembarBagikan(host.page)).toBeVisible();
  await expect(lembarBagikan(host.page).getByRole("textbox", { name: /Link grup/ })).toHaveValue(
    new RegExp(`/g/${kodeBaru ?? "-"}$`),
  );
  await lembarBagikan(host.page).getByRole("button", { name: "Tutup" }).click();

  // Lencana undangan di navigasi (tombol Akun) + kotak Undangan.
  await ani.page.goto("/");
  await expect(ani.page.getByRole("link", { name: /Akun.*1 undangan baru/ })).toBeVisible();
  await ani.page.goto("/undangan");
  const kartu = ani.page.getByRole("article", { name: JUDUL });
  await expect(kartu).toContainText("Dari H***");
  await kartu.getByRole("link", { name: "Lihat grup" }).click();
  await expect(ani.page).toHaveURL(new RegExp(`/g/${kodeBaru ?? "-"}$`));
  await ani.page.getByRole("button", { name: "Ikut grup" }).click();
  await expect(ani.page.getByText(/Kamu sudah ikut grup/)).toBeVisible();

  expect(
    await angka(
      `SELECT count(*) FROM peserta_grup p JOIN grup g ON g.id = p.grup_id
        WHERE g.kode_link = $1 AND p.akun_id = $2`,
      [kodeBaru, ani.id],
    ),
  ).toBe(1);
  await ani.page.goto("/undangan");
  await expect(ani.page.getByRole("article", { name: JUDUL })).toContainText("Kamu sudah ikut");
  // Budi menolak tawaran = tidak diundang.
  expect(await angka(`SELECT count(*) FROM undangan_grup WHERE akun_id = $1`, [budi.id])).toBe(0);
});

test("LB-E-03: A keluar dari Pengaturan → host melihat jumlah turun tanpa nama; undangan A hilang", async ({
  pembeliBaru,
  zona,
  slot,
}) => {
  const host = await pembeliBaru({ nama: "Hana" });
  const ani = await pembeliBaru({ nama: "Ani" });
  const budi = await pembeliBaru({ nama: "Budi" });
  const { id } = await lingkaranSiap({
    zona,
    slot,
    host,
    anggota: [ani, budi],
    setuju: [ani],
    nama: NAMA,
  });
  await belanjaLagiApi(host, id, zona);
  await ani.page.goto("/undangan");
  await expect(ani.page.getByRole("article", { name: JUDUL })).toBeVisible();

  await ani.page.goto("/akun");
  await ani.page.getByRole("link", { name: "Lingkaran Belanja" }).click();
  await ani.page
    .getByRole("region", { name: "Aku anggota" })
    .getByRole("link", { name: `Buka ${JUDUL}` })
    .click();
  await ani.page.getByRole("button", { name: "Keluar dari lingkaran" }).click();
  await ani.page.getByRole("button", { name: "Ya, keluar" }).click();
  await expect(ani.page.getByText("Kamu sudah keluar dari lingkaran.")).toBeVisible();

  await host.page.goto(`/lingkaran/${id}`);
  await expect(host.page.getByRole("heading", { name: "Anggota (0 orang)" })).toBeVisible();
  await expect(host.page.locator("main")).not.toContainText("A***");
  await ani.page.goto("/undangan");
  await expect(ani.page.getByText("Belum ada undangan")).toBeVisible();
});

test("LB-E-04: anggota beda zona → ringkasan '1 beda zona' tanpa samaran; tidak ada undangan", async ({
  pembeliBaru,
  zona,
  slot,
}) => {
  const host = await pembeliBaru({ nama: "Hana" });
  const ani = await pembeliBaru({ nama: "Ani" });
  const budi = await pembeliBaru({ nama: "Budi" });
  const { id } = await lingkaranSiap({
    zona,
    slot,
    host,
    anggota: [ani, budi],
    setuju: [ani, budi],
    nama: NAMA,
  });
  // Zona acuan Budi = keikutsertaan terakhirnya: grup baru di zona lain (riwayat belanja nyata).
  const zona2 = await sewaZona();
  try {
    const slot2 = await buatSlot(zona2);
    await budi.api.kirim("POST", "/api/grup", { slotKirimId: slot2.id, tujuan: tujuanDp(zona2) });
  } finally {
    await zona2.lepas();
  }

  await host.page.goto(`/lingkaran/${id}`);
  await bukaLembar(host.page);
  await lembar(host.page).getByRole("button", { name: "Buat grup & undang anggota" }).click();
  const ringkasan = host.page.getByText("1 diundang · 1 beda zona · 0 belum bisa diundang");
  await expect(ringkasan).toBeVisible();
  await lembarBagikan(host.page).getByRole("button", { name: "Tutup" }).click();
  const kartuHasil = host.page.locator(".card", { has: host.page.getByText("Grup baru siap") });
  await expect(kartuHasil).toContainText("Diundang: A***");
  await expect(kartuHasil).not.toContainText("B***");
  expect(await angka(`SELECT count(*) FROM undangan_grup WHERE akun_id = $1`, [budi.id])).toBe(0);
  expect(await angka(`SELECT count(*) FROM undangan_grup WHERE akun_id = $1`, [ani.id])).toBe(1);
});

test("LB-E-05: tidak ada slot terdekat / slot dipilih penuh → pesan khusus", async ({
  pembeliBaru,
  zona,
  slot,
}) => {
  const host = await pembeliBaru({ nama: "Hana" });
  const ani = await pembeliBaru({ nama: "Ani" });
  const budi = await pembeliBaru({ nama: "Budi" });
  const { id, slotBaru } = await lingkaranSiap({
    zona,
    slot,
    host,
    anggota: [ani, budi],
    setuju: [ani],
    nama: NAMA,
  });
  // Slot baru PENUH lewat alur nyata: grup lain menerbitkan tagihan di slot itu (muatan CD-06), lalu kapasitas
  // slot uji dikecilkan di bawah muatan.
  const [c, d, e] = [
    await pembeliBaru({ nama: "Cici" }),
    await pembeliBaru({ nama: "Dedi" }),
    await pembeliBaru({ nama: "Eko" }),
  ];
  const produk = await buatProduk();
  for (const a of [c, d, e]) await isiSaldo(a.id, 10_000);
  const kodeLain = await grupDenganBarang({
    zona,
    slot: slotBaru,
    host: c,
    anggota: [d, e],
    satuanJualId: produk.satuan[0]?.id ?? "",
    qty: 3,
  });
  for (const a of [d, e]) await siapSaldo(a, kodeLain);
  await terbitSendiriSaldo(c, kodeLain);
  await q(`UPDATE slot_kirim SET kapasitas_gram = 1 WHERE id = $1`, [slotBaru.id]);

  await host.page.goto(`/lingkaran/${id}`);
  await bukaLembar(host.page);
  const l = lembar(host.page);
  await l.getByRole("button", { name: "Buat grup & undang anggota" }).click();
  await expect(l.getByRole("alert")).toContainText("Belum ada jadwal kirim yang bisa dipakai");
  await l.getByRole("group", { name: "Jadwal kirim" }).locator("label").nth(1).click();
  await l.getByRole("button", { name: "Buat grup & undang anggota" }).click();
  await expect(l.getByRole("alert")).toContainText(
    "Jadwal kirim terdekat sudah penuh. Pilih jadwal lain.",
  );
  expect(await kodeGrupUlang(id)).toEqual([]);
});

test("LB-E-06: ketuk ganda tanpa memilih slot (jaringan lambat) → satu grup; ketukan berikutnya grup yang sama", async ({
  pembeliBaru,
  zona,
  slot,
}) => {
  const host = await pembeliBaru({ nama: "Hana" });
  const ani = await pembeliBaru({ nama: "Ani" });
  const budi = await pembeliBaru({ nama: "Budi" });
  const { id } = await lingkaranSiap({
    zona,
    slot,
    host,
    anggota: [ani, budi],
    setuju: [ani],
    nama: NAMA,
  });
  let permintaan = 0;
  let lepas: () => void = () => undefined;
  const ditahan = new Promise<void>((ok) => {
    lepas = ok;
  });
  await host.page.route("**/belanja-lagi", async (r) => {
    permintaan++;
    if (permintaan === 1) await ditahan; // jaringan lambat untuk permintaan pertama
    await r.continue();
  });

  await host.page.goto(`/lingkaran/${id}`);
  await bukaLembar(host.page);
  const utama = lembar(host.page).getByRole("button", {
    name: /Buat grup & undang anggota|Membuat grup/,
  });
  await utama.dblclick();
  // Ketukan ketiga saat masih mengirim (aria-disabled: Playwright menolak klik biasa, jadi event dikirim langsung).
  await expect(utama).toHaveText("Membuat grup…");
  await expect(utama).toHaveAttribute("aria-disabled", "true");
  await utama.dispatchEvent("click");
  lepas();
  await expect(
    host.page.getByText("1 diundang · 0 beda zona · 0 belum bisa diundang"),
  ).toBeVisible();
  expect(permintaan).toBe(1);
  const kode = await kodeGrupUlang(id);
  expect(kode).toHaveLength(1);
  await lembarBagikan(host.page).getByRole("button", { name: "Tutup" }).click();

  // Ketukan berikutnya (mis. tab lain / setelah lembar ditutup) → 200 SUDAH_ADA, grup yang sama.
  await bukaLembar(host.page);
  await lembar(host.page).getByRole("button", { name: "Buat grup & undang anggota" }).click();
  await expect(host.page.getByText(/Grup dari lingkaran ini sudah ada\./)).toBeVisible();
  await expect(lembarBagikan(host.page).getByRole("textbox", { name: /Link grup/ })).toHaveValue(
    new RegExp(`/g/${kode[0] ?? "-"}$`),
  );
  expect(await kodeGrupUlang(id)).toHaveLength(1);
});

test("LB-E-07: Kebijakan Privasi belum disetujui → 'Ya' ke H-08 lalu kembali ke ajakan", async ({
  pembeliBaru,
  zona,
  slot,
}) => {
  const host = await pembeliBaru({ nama: "Hana" });
  const ani = await pembeliBaru({ nama: "Ani" });
  const budi = await pembeliBaru({ nama: "Budi" });
  const kode = await grupBerhasil({ zona, slot, host, anggota: [ani, budi] });
  await simpanLingkaran(host, kode, NAMA);
  // Akun A belum menyetujui versi Kebijakan Privasi yang berlaku (setara versi baru terbit), tanpa mengubah dokumen
  // global yang dipakai tes lain. `persetujuan_legal` append-only: pemicu dimatikan HANYA di dalam transaksi fixture
  // ini (DDL transaksional, tidak pernah terlihat transaksi lain), di DB uji sekali pakai.
  await transaksi(async (c) => {
    await c.query(`ALTER TABLE persetujuan_legal DISABLE TRIGGER persetujuan_legal_append_only`);
    await c.query(
      `DELETE FROM persetujuan_legal WHERE akun_id = $1
          AND dokumen_legal_id IN (SELECT id FROM dokumen_legal WHERE jenis = 'KEBIJAKAN_PRIVASI')`,
      [ani.id],
    );
    await c.query(`ALTER TABLE persetujuan_legal ENABLE TRIGGER persetujuan_legal_append_only`);
  });

  await ani.page.goto(`/g/${kode}`);
  const ajakan = ani.page.getByRole("region", { name: `Gabung ${JUDUL}?` });
  await ajakan.getByRole("button", { name: "Ya", exact: true }).click();
  await expect(ani.page).toHaveURL(new RegExp(`/persetujuan\\?kembali=%2Fg%2F${kode}$`));
  await ani.page.getByRole("checkbox", { name: /Saya telah membaca dan menyetujui/ }).check();
  await ani.page.getByRole("button", { name: "Setuju & lanjut" }).click();
  await expect(ani.page).toHaveURL(new RegExp(`/g/${kode}$`));
  await ajakan.getByRole("button", { name: "Ya", exact: true }).click();
  await expect(ani.page.getByText(`Kamu bergabung dengan ${JUDUL}.`)).toBeVisible();
});

test("LB-E-08: akun beku membuka lingkaran → bisa membaca, aksi nonaktif dengan pesan CS, keluar tetap bisa", async ({
  pembeliBaru,
  zona,
  slot,
}) => {
  const host = await pembeliBaru({ nama: "Hana" });
  const ani = await pembeliBaru({ nama: "Ani" });
  const budi = await pembeliBaru({ nama: "Budi" });
  const { id } = await lingkaranSiap({
    zona,
    slot,
    host,
    anggota: [ani, budi],
    setuju: [ani],
    nama: NAMA,
  });
  await bekukan(host.id);

  await host.page.goto(`/lingkaran/${id}`);
  await expect(host.page.getByRole("heading", { name: JUDUL, level: 1 })).toBeVisible();
  await expect(host.page.getByRole("list", { name: "Anggota lingkaran" })).toContainText("A***");
  await expect(host.page.getByText("Akunmu sedang dibekukan, hubungi CS.")).toBeVisible();
  const tombol = host.page.getByRole("button", { name: "Belanja Bareng lagi" });
  await expect(tombol).toHaveAttribute("aria-disabled", "true");
  await tombol.dispatchEvent("click");
  await expect(lembar(host.page)).toBeHidden();
  await expect(host.page.getByRole("button", { name: "Ubah nama" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );

  await host.page.getByRole("button", { name: "Keluar", exact: true }).click();
  await expect(host.page.getByText(/Kepemilikan lingkaran pindah/)).toBeVisible();
  await host.page.getByRole("button", { name: "Ya, keluar" }).click();
  await expect(
    host.page.getByText("Kamu sudah keluar. Kepemilikan pindah ke anggota lain."),
  ).toBeVisible();
  expect(
    await angka(`SELECT count(*) FROM lingkaran WHERE id = $1 AND pemilik_akun_id = $2`, [
      id,
      ani.id,
    ]),
  ).toBe(1);
});

test("LB-E-10: pemilik dihapus → pewaris melihat banner pemilik baru dan tombol Belanja Bareng lagi", async ({
  pembeliBaru,
  zona,
  slot,
}) => {
  const host = await pembeliBaru({ nama: "Hana" });
  const ani = await pembeliBaru({ nama: "Ani" });
  const budi = await pembeliBaru({ nama: "Budi" });
  const { id } = await lingkaranSiap({
    zona,
    slot,
    host,
    anggota: [ani, budi],
    setuju: [ani, budi],
    nama: NAMA,
  });
  await ani.page.goto(`/lingkaran/${id}`);
  await expect(ani.page.getByRole("button", { name: "Keluar dari lingkaran" })).toBeVisible();

  await q(`SELECT anonimkan_akun($1)`, [host.id]);

  await ani.page.reload();
  await expect(
    ani.page.getByRole("status").filter({ hasText: /^Kamu sekarang pemilik Lingkaran / }),
  ).toBeVisible();
  const tombol = ani.page.getByRole("button", { name: "Belanja Bareng lagi" });
  await expect(tombol).toBeVisible();
  await expect(tombol).not.toHaveAttribute("aria-disabled", "true");
  await expect(ani.page.getByRole("heading", { name: "Anggota (1 orang)" })).toBeVisible();
});

test("LB-E-11: aksesibilitas — fokus lembar, Esc, role=status, Ya/Tidak dengan keyboard, axe", async ({
  pembeliBaru,
  zona,
  slot,
}) => {
  const host = await pembeliBaru({ nama: "Hana" });
  const ani = await pembeliBaru({ nama: "Ani" });
  const budi = await pembeliBaru({ nama: "Budi" });
  const kode = await grupBerhasil({ zona, slot, host, anggota: [ani, budi] });
  const id = await simpanLingkaran(host, kode, NAMA);
  await jawab(budi, id, true);
  await buatSlot(zona);

  // Ajakan dengan keyboard + axe.
  await ani.page.goto(`/g/${kode}`);
  const ajakan = ani.page.getByRole("region", { name: `Gabung ${JUDUL}?` });
  await expect(ajakan).toBeVisible();
  await axe(ani.page, ".lingkaran__ajakan");
  await expect(ajakan.getByRole("button", { name: "Ya", exact: true })).not.toHaveAttribute(
    "aria-pressed",
    /.*/,
  );
  await ajakan.getByRole("button", { name: "Ya", exact: true }).focus();
  await ani.page.keyboard.press("Tab");
  await expect(ajakan.getByRole("button", { name: "Tidak", exact: true })).toBeFocused();
  await ani.page.keyboard.press("Shift+Tab");
  await ani.page.keyboard.press("Enter");
  await expect(
    ani.page.getByRole("status").filter({ hasText: `Kamu bergabung dengan ${JUDUL}.` }),
  ).toBeVisible();

  // Lembar: dibuka dengan keyboard, fokus pertama ke tombol utama, Esc menutup, fokus kembali ke pemicu.
  await host.page.goto(`/lingkaran/${id}`);
  const pemicu = host.page.getByRole("button", { name: "Belanja Bareng lagi" });
  await pemicu.focus();
  await host.page.keyboard.press("Enter");
  await expect(lembar(host.page)).toBeVisible();
  await expect(
    lembar(host.page).getByRole("button", { name: "Buat grup & undang anggota" }),
  ).toBeFocused();
  await expect(
    lembar(host.page).getByRole("group", { name: "Ambil sendiri di drop point" }),
  ).toBeVisible();
  await axe(host.page, "dialog[open]");
  await host.page.keyboard.press("Escape");
  await expect(lembar(host.page)).toBeHidden();
  await expect(pemicu).toBeFocused();
  await axe(host.page, "main");

  // Hasil diumumkan lewat role="status".
  await bukaLembar(host.page);
  await lembar(host.page).getByRole("button", { name: "Buat grup & undang anggota" }).click();
  await expect(
    host.page
      .getByRole("status")
      .filter({ hasText: "2 diundang · 0 beda zona · 0 belum bisa diundang" }),
  ).toBeVisible();
  await lembarBagikan(host.page).getByRole("button", { name: "Tutup" }).click();

  await budi.page.goto("/undangan");
  await expect(budi.page.getByRole("article", { name: JUDUL })).toBeVisible();
  await axe(budi.page, "main");
  await budi.page.goto("/lingkaran");
  await expect(budi.page.getByRole("region", { name: "Aku anggota" })).toBeVisible();
  await axe(budi.page, "main");
});

test("LB-E-12: privasi tampilan — tanpa HP / alamat fixture; teks persetujuan memuat kalimat hitungan zona", async ({
  pembeliBaru,
  zona,
  slot,
}) => {
  const host = await pembeliBaru({ nama: "Hana" });
  const ani = await pembeliBaru({ nama: "Ani" });
  const budi = await pembeliBaru({ nama: "Budi" });
  const alamat = "Jalan Rahasia Uji Privasi Nomor 9";
  const kode = await grupBerhasil({ zona, slot, host, anggota: [ani, budi] });
  await buatAlamat(ani, zona, alamat);
  await buatAlamat(budi, zona, alamat);
  const id = await simpanLingkaran(host, kode, NAMA);
  await jawab(ani, id, true);
  await buatSlot(zona);
  await belanjaLagiApi(host, id, zona);

  const rahasia = [host, ani, budi].flatMap((a) => [
    a.nomorHp,
    a.nomorHp.slice(1),
    `+62${a.nomorHp.slice(1)}`,
  ]);
  const periksa = async (p: Page) => {
    const html = await p.content();
    for (const r of [...rahasia, alamat, host.id, ani.id, budi.id]) expect(html).not.toContain(r);
  };

  await host.page.goto(`/lingkaran/${id}`);
  await expect(host.page.getByRole("list", { name: "Anggota lingkaran" })).toContainText("A***");
  await periksa(host.page);
  await host.page.goto("/lingkaran");
  await expect(host.page.getByRole("region", { name: "Lingkaranku" })).toBeVisible();
  await periksa(host.page);

  await ani.page.goto(`/lingkaran/${id}`);
  await expect(ani.page.getByRole("list", { name: "Anggota lingkaran" })).toContainText("H***");
  await periksa(ani.page);
  await ani.page.goto("/undangan");
  await expect(ani.page.getByRole("article", { name: JUDUL })).toBeVisible();
  await periksa(ani.page);

  // Calon (tawaran) + ajakan H-05: teks persetujuan dengan kalimat hitungan zona.
  await budi.page.goto(`/lingkaran/${id}`);
  await expect(budi.page.getByText(/hitung dari zona belanja terakhirmu/)).toBeVisible();
  await periksa(budi.page);
  await budi.page.goto(`/g/${kode}`);
  const ajakan = budi.page.getByRole("region", { name: `Gabung ${JUDUL}?` });
  await expect(ajakan).toContainText(
    "pemilik melihat jumlah anggota yang berada di zona lain, yang kami hitung dari zona belanja terakhirmu, tanpa menyebut nama",
  );
});

// Terakhir: mematikan flag sementara (tes lain di berkas ini berjalan berurutan sebelum tes ini).
test("LB-E-09: flag mati → tidak ada pintu masuk di H-05, Pengaturan, navigasi", async ({
  pembeliBaru,
  zona,
  slot,
}) => {
  const host = await pembeliBaru({ nama: "Hana" });
  const ani = await pembeliBaru({ nama: "Ani" });
  const budi = await pembeliBaru({ nama: "Budi" });
  const kode = await grupBerhasil({ zona, slot, host, anggota: [ani, budi] });
  // Kontrol (flag nyala): kartu simpan tampil untuk host.
  await host.page.goto(`/g/${kode}`);
  await expect(host.page.getByRole("button", { name: "Simpan sebagai Lingkaran" })).toBeVisible();
  const id = await simpanLingkaran(host, kode, NAMA);
  await jawab(ani, id, true);
  await buatSlot(zona);
  await belanjaLagiApi(host, id, zona);
  await ani.page.goto("/akun");
  await expect(ani.page.getByRole("link", { name: "Lingkaran Belanja" })).toBeVisible();
  await expect(ani.page.getByRole("link", { name: /Akun.*1 undangan baru/ })).toBeVisible();

  await aturFiturLingkaran(false);
  try {
    const nonaktif = (p: Page, akhir: string) =>
      p.waitForResponse((r) => r.url().endsWith(akhir) && r.status() === 404);

    let r = nonaktif(host.page, "/api/lingkaran");
    await host.page.reload();
    await r;
    await expect(host.page.getByRole("heading", { name: /Anggota \(3 orang\)/ })).toBeVisible();
    await expect(host.page.getByText("Simpan sebagai Lingkaran")).toHaveCount(0);
    await expect(host.page.getByText(/Tersimpan di/)).toHaveCount(0);

    r = nonaktif(budi.page, "/api/lingkaran");
    await budi.page.goto(`/g/${kode}`);
    await r;
    await expect(budi.page.getByRole("heading", { name: /Anggota \(3 orang\)/ })).toBeVisible();
    await expect(budi.page.getByText(/Gabung Lingkaran/)).toHaveCount(0);

    r = nonaktif(ani.page, "/api/undangan");
    await ani.page.goto("/akun");
    await r;
    await expect(ani.page.getByRole("heading", { name: "Lainnya" })).toBeVisible();
    await expect(ani.page.getByRole("link", { name: "Lingkaran Belanja" })).toHaveCount(0);
    await expect(ani.page.getByRole("link", { name: /^Undangan/ })).toHaveCount(0);
    await expect(ani.page.getByRole("link", { name: "Akun", exact: true })).toBeVisible();
    await expect(ani.page.getByText(/undangan baru/)).toHaveCount(0);
  } finally {
    await aturFiturLingkaran(true);
  }
});
