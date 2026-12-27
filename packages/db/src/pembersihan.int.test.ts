// Tes integrasi job pembersihan T-072 (AL-04 alamat terhapus, W-06 penghitung gagal OTP per IP) terhadap PostgreSQL
// NYATA: hapus yang tidak dirujuk, anonimkan yang dirujuk FK, masa simpan teknis dihormati, idempoten, worker ganda
// tidak memproses baris yang sama, log tanpa PII. SEMUA DATA FIKTIF.
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buatRepoPembersihan, RETENSI_ALAMAT_TERHAPUS_HARI } from "./repo/pembersihan.js";
import { buatFixturPesanan, type FixturPesanan } from "./repo/fixture-pesanan.test-util.js";

const URL_ADMIN = process.env["DATABASE_URL_TEST"];
const HARI = 86_400_000;

describe.skipIf(!URL_ADMIN)("pembersihan harian T-072 (PostgreSQL nyata)", () => {
  let f: FixturPesanan;
  const sekarang = new Date();
  const lama = new Date(sekarang.getTime() - (RETENSI_ALAMAT_TERHAPUS_HARI + 1) * HARI);
  const baru = new Date(sekarang.getTime() - (RETENSI_ALAMAT_TERHAPUS_HARI - 1) * HARI);

  async function alamat(akunId: string, dihapus: Date | null, teks: string): Promise<string> {
    return f.satu(
      `INSERT INTO alamat (akun_id, zona_id, label, alamat_teks, patokan, catatan_kurir, lat, lng, dihapus_pada)
       VALUES ($1, $2, 'Rumah', $3, 'Patokan rahasia', 'Catatan rahasia', -6.2, 106.8, $4) RETURNING id`,
      [akunId, f.id.zona, teks, dihapus],
    );
  }
  const baris = async (id: string) =>
    (
      await f.q(
        `SELECT label, alamat_teks, patokan, catatan_kurir, lat, lng, dianonimkan_pada IS NOT NULL AS anonim
           FROM alamat WHERE id = $1`,
        [id],
      )
    )[0];

  beforeAll(async () => {
    f = await buatFixturPesanan(URL_ADMIN ?? "", "bersih");
  }, 60_000);

  afterAll(async () => {
    await f.tutup();
  });

  it("AL-04: terhapus lama & tak dirujuk → dihapus; dirujuk peserta → PII dikosongkan; baru/aktif → tetap; idempoten", async () => {
    const a = await f.akun();
    const b = await f.akun();
    const bebas = await alamat(a.id, lama, "Jl. Bebas 1");
    const dirujuk = await alamat(b.id, lama, "Jl. Dirujuk 2");
    const masihBaru = await alamat(a.id, baru, "Jl. Baru 3");
    const aktif = await alamat(a.id, null, "Jl. Aktif 4");
    const g = await f.grup({
      cutOff: new Date(sekarang.getTime() + HARI),
      peserta: [{ akun: b, peran: "HOST", dropPoint: true }],
    });
    const p = g.peserta[0];
    await f.q(
      `UPDATE peserta_grup SET cara_kirim = 'ANTAR_RUMAH', drop_point_id = NULL, alamat_id = $2 WHERE id = $1`,
      [p?.pesertaId, dirujuk],
    );
    const repo = buatRepoPembersihan(f.db);
    const h = await repo.bersihkanAlamatBatch(sekarang);
    expect(h).toEqual({ dihapus: 1, dianonimkan: 1 });
    expect(await baris(bebas)).toBeUndefined();
    expect(await baris(dirujuk)).toEqual({
      label: "Rumah",
      alamat_teks: null,
      patokan: null,
      catatan_kurir: null,
      lat: null,
      lng: null,
      anonim: true,
    });
    expect((await baris(masihBaru))?.["alamat_teks"]).toBe("Jl. Baru 3");
    expect((await baris(aktif))?.["alamat_teks"]).toBe("Jl. Aktif 4");
    // FK tetap utuh (peserta masih merujuk baris yang dianonimkan).
    expect(
      (await f.q(`SELECT alamat_id FROM peserta_grup WHERE id = $1`, [p?.pesertaId]))[0]?.[
        "alamat_id"
      ],
    ).toBe(dirujuk);
    // Idempoten: putaran kedua tidak menyentuh apa pun.
    expect(await repo.bersihkanAlamatBatch(sekarang)).toEqual({ dihapus: 0, dianonimkan: 0 });
    // Log ringkas tanpa PII.
    const log = await f.q(`SELECT data FROM log_audit WHERE jenis = 'ALAMAT_DIBERSIHKAN'`);
    expect(log[0]?.["data"]).toEqual({ dihapus: 1, dianonimkan: 1, retensiHari: 30 });
    expect(JSON.stringify(log)).not.toContain("Jl.");
    // CHECK: alamat yang ditandai anonim wajib terhapus & kosong.
    await expect(
      f.q(`UPDATE alamat SET dianonimkan_pada = now() WHERE id = $1`, [aktif]),
    ).rejects.toThrow(/alamat_anonim_kosong/);
  });

  it("AL-04: batch kecil + dua pekerja paralel (SKIP LOCKED) → semua selesai, tidak ada yang diproses dua kali", async () => {
    const a = await f.akun();
    const ids: string[] = [];
    for (let i = 0; i < 7; i++) ids.push(await alamat(a.id, lama, `Jl. Batch ${String(i)}`));
    const repo = buatRepoPembersihan(f.db);
    const [h1, h2] = await Promise.all([
      repo.bersihkanAlamatBatch(sekarang, 4),
      repo.bersihkanAlamatBatch(sekarang, 4),
    ]);
    const total = h1.dihapus + h2.dihapus;
    expect(total).toBeGreaterThanOrEqual(4);
    // Sisa diselesaikan putaran berikutnya; tidak ada yang diproses dua kali.
    let sisa = 7 - total;
    while (sisa > 0) {
      const h = await repo.bersihkanAlamatBatch(sekarang, 4);
      expect(h.dihapus).toBeGreaterThan(0);
      sisa -= h.dihapus;
    }
    expect(sisa).toBe(0);
    for (const id of ids) expect(await baris(id)).toBeUndefined();
  });

  it("W-06: penghitung gagal OTP per (nomor, IP) yang lewat masa simpan dihapus", async () => {
    const hp = randomBytes(32);
    const ip = randomBytes(32);
    await f.q(
      `INSERT INTO otp_gagal_ip_harian (hp_hmac, ip_hmac, tanggal, gagal) VALUES
         ($1, $2, DATE '2026-01-01', 3), ($1, $2, DATE '2026-12-20', 1)`,
      [hp, ip],
    );
    const n = await buatRepoPembersihan(f.db).bersihkanOtpGagalIp("2026-12-01");
    expect(n).toBe(1);
    expect(
      (
        await f.q(`SELECT tanggal::text AS t FROM otp_gagal_ip_harian WHERE hp_hmac = $1`, [hp])
      ).map((r) => r["t"]),
    ).toEqual(["2026-12-20"]);
  });
});
