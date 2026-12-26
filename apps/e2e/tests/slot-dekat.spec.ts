// E2E-26 (sebagian, T-058; TC-OS-27, TC-GO-33): slot yang cut-off-nya lebih dekat dari max(TTL tagihan,
// slot.min_menit_grup_baru) tidak bisa dipilih di "Buat grup", dan server menolak buat/gabung di slot itu
// (SLOT_TERLALU_DEKAT_CUTOFF). "Slot penuh" (SLOT_PENUH, pemakaian_slot) belum dibangun → belum diuji.
// TTL uji = 60 menit (konfigurasi global fixture, FIKTIF).
import { buatSlot } from "../fixtures/data.js";
import { q } from "../fixtures/db.js";
import { expect, test } from "../fixtures/index.js";

test("E2E-26: slot terlalu dekat cut-off tidak tampil di Buat grup; buat & gabung ditolak server", async ({
  pembeliBaru,
  slot,
  zona,
}) => {
  const dekat = await buatSlot(zona, { cutOffDalamMenit: 30 }); // < TTL 60 menit
  const host = await pembeliBaru({ nama: "Hana" });
  const tamu = await pembeliBaru({ nama: "Tari" });
  const tujuan = { jenis: "DROP_POINT", dropPointKode: zona.dropPointKode };

  await host.page.goto("/grup/baru");
  const jadwal = host.page.getByRole("radio", { name: /09\.00–12\.00 WIB/ });
  await expect(jadwal).toHaveCount(1);
  await expect(jadwal).toBeChecked();
  const terlihat = (await host.api.get(`/api/grup/slot-kirim?zona=${zona.kode}`)) as {
    slot: { id: string }[];
  };
  expect(terlihat.slot.map((s) => s.id)).toEqual([slot.id]);

  const buat = await host.api.mentah("POST", "/api/grup", { slotKirimId: dekat.id, tujuan });
  expect(buat).toMatchObject({ status: 409, json: { kode: "SLOT_TERLALU_DEKAT_CUTOFF" } });

  // Grup di slot normal; cut-off lalu bergeser mendekat (RT-02 a) → gabung baru ditolak, halaman grup tanpa
  // tombol "Ikut grup".
  const g = (await host.api.kirim("POST", "/api/grup", { slotKirimId: slot.id, tujuan })) as {
    grup: { kode: string };
  };
  // T-069: cut-off < TTL berarti batas terbit (cut-off − TTL) sudah lewat, sehingga J-04 (cron tiap menit) akan
  // membatalkan grup kurang akun ini (K-39). Tes ini hanya menguji penolakan gabung, jadi J-04 dinonaktifkan untuk
  // grup ini lewat data: lease `job_run(terbit-otomatis:{grup}:{slot})` sudah SELESAI → J-04 melewatinya.
  await q(
    `INSERT INTO job_run (kunci, status, mulai_pada, selesai_pada)
     SELECT 'terbit-otomatis:' || g.id || ':' || g.slot_kirim_id, 'SELESAI', now(), now()
       FROM grup g WHERE g.kode_link = $1`,
    [g.grup.kode],
  );
  await q(`UPDATE slot_kirim SET cut_off_pada = now() + interval '30 minutes' WHERE id = $1`, [
    slot.id,
  ]);
  const gabung = await tamu.api.mentah("POST", `/api/grup/${g.grup.kode}/gabung`, { tujuan });
  expect(gabung).toMatchObject({ status: 409, json: { kode: "SLOT_TERLALU_DEKAT_CUTOFF" } });
  await tamu.page.goto(`/g/${g.grup.kode}`);
  await expect(tamu.page.getByRole("heading", { name: "Belanja Bareng", level: 1 })).toBeVisible();
  await expect(tamu.page.getByRole("button", { name: "Ikut grup" })).toHaveCount(0);
});
