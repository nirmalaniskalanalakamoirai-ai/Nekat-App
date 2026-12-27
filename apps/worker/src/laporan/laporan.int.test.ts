// Tes integrasi T-041 terhadap PostgreSQL NYATA: J-16 laporan harian → laporan_harian + outbox WA-30.
//   - tanggal tanpa data → semua 0 / rasio null; penerima bawaan = admin AKTIF berperan owner
//   - KPI dari data fiktif (kohort grup tutup, lunas, pembeli unik, selesai & repeat 30 hari, kredit saldo,
//     tinjauan, outbox gagal) dengan batas tanggal WIB
//   - job ganda (paralel & berurutan) → SATU laporan & SATU WA per penerima
//   - WA tanpa nominal: payload & parameter yang sampai ke gateway hanya tanggal + hitungan
//   - penerima dari konfigurasi `laporan.penerima_admin`; nilai tidak sah → tanpa WA
//   - snapshot tidak bisa diubah/dihapus/TRUNCATE; panel: nominal & unduhan tercatat log_admin
// Jalan bila DATABASE_URL_TEST diisi. SEMUA DATA FIKTIF (bukan harga/margin NEKAT).
import { randomBytes } from "node:crypto";
import {
  buatDb,
  buatRepoAdminLaporan,
  buatRepoLaporanHarian,
  buatRepoOutboxWa,
  jalankanMigrasi,
  jalankanSeed,
  tutupDb,
  type Db,
  type RepoLaporanHarian,
} from "@nekat/db";
import {
  kirimBatchWa,
  type HasilKirimWa,
  type HitunganLaporanHarian,
  type PesanTemplate,
  type WhatsAppGateway,
} from "@nekat/domain";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  siapkanFixtureGrupAdmin,
  type FixtureGrupAdmin,
} from "../../../../packages/db/src/repo/fixture-grup-admin.test-util.js";
import { jalankanLaporanHarian } from "./jobs.js";

const URL_ADMIN = process.env["DATABASE_URL_TEST"];
const hex = (n = 4) => randomBytes(n).toString("hex");
const HARI = 86_400_000;

async function sqlAdmin(s: string) {
  const a = buatDb(URL_ADMIN ?? "");
  a.$client.on("error", () => undefined);
  try {
    await a.$client.query(s);
  } finally {
    await tutupDb(a);
  }
}

class GatewayCatat implements WhatsAppGateway {
  readonly mode = "log" as const;
  readonly terkirim: PesanTemplate[] = [];
  kirimOtp(): Promise<HasilKirimWa> {
    return Promise.reject(new Error("tidak dipakai"));
  }
  kirimTemplate(p: PesanTemplate): Promise<HasilKirimWa> {
    this.terkirim.push(p);
    return Promise.resolve({ idPesanPenyedia: `uji.${hex()}` });
  }
}

/** Tanggal D (WIB) = 1 Jan 2030; cut-off fixture 10.00 WIB D. */
const D = "2030-01-01";
const CUTOFF = new Date("2030-01-01T03:00:00Z");
/** Instan WIB pada tanggal D ± hari. */
const wib = (hariDariD: number, jam: number, menit = 0) =>
  new Date(Date.UTC(2030, 0, 1 + hariDariD, jam - 7, menit));

describe.skipIf(!URL_ADMIN)("T-041 laporan harian (PostgreSQL nyata)", () => {
  let db: Db;
  let fx: FixtureGrupAdmin;
  let repo: RepoLaporanHarian;
  const namaDb = `nekat_uji_t041_${hex()}`;
  const admin: Record<string, string> = {};
  const q = (s: string, p: unknown[] = []) => fx.q(s, p);

  const laporan = async (tanggal: string) =>
    (await q(`SELECT * FROM laporan_harian WHERE tanggal = $1`, [tanggal]))[0];
  const outboxLaporan = (tanggal: string) =>
    q(`SELECT * FROM outbox WHERE kunci_idempotensi LIKE $1 ORDER BY kunci_idempotensi`, [
      `wa:admin_laporan_harian:laporan:${tanggal.replace(/-/g, "")}:%`,
    ]);

  async function buatAdmin(nama: string, hp: string, peran: string, status = "AKTIF") {
    const id = String(
      (
        await q(
          `INSERT INTO admin (nama, nomor_hp_e164, status) VALUES ($1, $2, $3) RETURNING id`,
          [nama, hp, status],
        )
      )[0]?.["id"],
    );
    await q(`INSERT INTO admin_peran (admin_id, peran_kode) VALUES ($1, $2)`, [id, peran]);
    return id;
  }

  /** Paket selesai (DITERIMA / TIDAK_DIAMBIL F-28) untuk peserta → peserta DITERIMA. */
  async function selesaikan(
    f: FixtureGrupAdmin,
    grupId: string,
    pesertaId: string,
    nomor: number,
    pada: Date,
    tidakDiambil = false,
  ) {
    const slot = String(
      (await f.q(`SELECT slot_kirim_id FROM grup WHERE id = $1`, [grupId]))[0]?.["slot_kirim_id"],
    );
    await f.q(
      `INSERT INTO paket (grup_id, peserta_id, slot_kirim_id, nomor, cara_kirim, drop_point_id, status,
                          siap_diambil_pada, diterima_pada, tidak_diambil_pada)
       VALUES ($1, $2, $3, $4, 'DROP_POINT', $5, $6, $9, $7, $8)`,
      [
        grupId,
        pesertaId,
        slot,
        nomor,
        f.id["dp"],
        tidakDiambil ? "TIDAK_DIAMBIL" : "DITERIMA",
        tidakDiambil ? null : pada,
        tidakDiambil ? pada : null,
        new Date(pada.getTime() - 3_600_000),
      ],
    );
    await f.q(`UPDATE peserta_grup SET status = 'DITERIMA' WHERE id = $1`, [pesertaId]);
  }

  beforeAll(async () => {
    await sqlAdmin(`CREATE DATABASE ${namaDb}`);
    const u = new URL(URL_ADMIN ?? "");
    u.pathname = `/${namaDb}`;
    db = buatDb(u.toString());
    await jalankanMigrasi(db);
    await jalankanSeed(db);
    repo = buatRepoLaporanHarian(db);
    fx = await siapkanFixtureGrupAdmin(db, { cutOff: CUTOFF, awalan: hex(3) });
    admin["owner"] = await buatAdmin("Owner Uji", "+6281299990411", "owner");
    admin["biasa"] = await buatAdmin("Admin Uji", "+6281299990412", "admin");
    admin["ownerNonaktif"] = await buatAdmin("Owner Lama", "+6281299990413", "owner", "NONAKTIF");
  }, 60_000);

  afterAll(async () => {
    await tutupDb(db);
    await sqlAdmin(`DROP DATABASE IF EXISTS ${namaDb} WITH (FORCE)`);
  });

  it("tanggal tanpa data: semua 0, rasio null, WA ke owner AKTIF saja (bawaan T-010)", async () => {
    const h = await jalankanLaporanHarian({
      repo,
      data: { tanggal: "2031-06-01" },
      jam: () => new Date("2031-06-01T23:07:00Z"),
    });
    expect(h).toMatchObject({ dibuat: true, penerima: 1, konfigurasiPenerimaTidakSah: false });
    const l = await laporan("2031-06-01");
    const hit = l?.["hitungan"] as HitunganLaporanHarian;
    expect(hit.grup).toMatchObject({ dibuka: 0, ditutup: 0, tercapai: 0, tingkatTercapaiBp: null });
    expect(hit.pesanan).toEqual({
      tagihanLunas: 0,
      pesananLunas: 0,
      pembeliUnik: 0,
      pesananSelesai: 0,
      individu: { lunas: 0, codTerbit: 0, selesai: 0 },
    });
    expect(hit.repeat.repeatRateBp).toBeNull();
    expect(hit.operasional.rekonsiliasi.status).toBe("TIDAK_ADA");
    // T-070 LH-03 (versi 2): tersedia, pembagi 0 → per order null (bukan Rp0 palsu).
    expect(hit.versi).toBe(2);
    expect(hit.biayaKirimPerOrder).toEqual({
      status: "TERSEDIA",
      pesananLunas: 0,
      grupTercapai: 0,
      grupTanpaKuotasi: 0,
      penanggungan: {},
    });
    expect((l?.["nominal"] as { biayaKirimPerOrder: unknown }).biayaKirimPerOrder).toMatchObject({
      perOrderRp: null,
      biayaKirimRp: "0",
    });
    expect((l?.["nominal"] as { tagihanLunas: { totalRp: string } }).tagihanLunas.totalRp).toBe(
      "0",
    );
    const ob = await outboxLaporan("2031-06-01");
    expect(ob).toHaveLength(1);
    expect((ob[0]?.["payload"] as { adminId: string }).adminId).toBe(admin["owner"]);
    expect(ob[0]?.["akun_id"]).toBeNull();
  });

  it("KPI dari data fiktif dengan batas tanggal WIB", async () => {
    // Kohort D (cut-off 10.00 WIB D).
    const slot = await fx.buatSlot();
    const g1 = await fx.buatGrup(slot, [{ ongkir: 500, admin: 100 }, {}, {}]);
    const b = g1.anggota[1]?.akunId ?? "";
    const g2 = await fx.buatGrup(slot, [{ akunId: b }, {}, { status: "DIKELUARKAN" }]);
    const g3 = await fx.buatGrup(slot, [{}, {}, {}]);
    const g4 = await fx.buatGrup(slot, [{ status: "AKTIF" }, { status: "AKTIF" }]);
    const g6 = await fx.buatGrup(slot, [{}, {}, {}]);
    await q(`UPDATE grup SET status = 'HARGA_TERKUNCI' WHERE id = $1`, [g1.grupId]);
    await q(`UPDATE grup SET status = 'DIPROSES' WHERE id = $1`, [g2.grupId]);
    await fx.jadikanDitahan(g3.grupId);
    await q(
      `UPDATE grup SET status = 'BATAL', alasan_status = 'KURANG_AKUN_LUNAS', dibatalkan_pada = $2 WHERE id = $1`,
      [g4.grupId, wib(0, 10)],
    );
    await q(`UPDATE grup SET status = 'SELESAI' WHERE id = $1`, [g6.grupId]);
    // Dibuka D: hanya g1 & g2 (lainnya dibuat "sekarang", di luar D). Batas: 23.59 WIB D masuk, 00.00 D+1 tidak.
    await q(`UPDATE grup SET dibuat_pada = $2 WHERE id = $1`, [g1.grupId, wib(0, 0, 0)]);
    await q(`UPDATE grup SET dibuat_pada = $2 WHERE id = $1`, [g2.grupId, wib(0, 23, 59)]);
    await q(`UPDATE grup SET dibuat_pada = $2 WHERE id = $1`, [g3.grupId, wib(1, 0, 0)]);
    // Selesai D: X & Y diterima, W tidak diambil (F-28 → DITERIMA).
    const [x, y, w] = g6.anggota;
    await selesaikan(fx, g6.grupId, x?.pesertaId ?? "", 1, wib(0, 15));
    await selesaikan(fx, g6.grupId, y?.pesertaId ?? "", 2, wib(0, 23, 59));
    await selesaikan(fx, g6.grupId, w?.pesertaId ?? "", 3, wib(0, 16), true);

    // Grup lain: cut-off & lunas D+1 (tidak masuk kohort / lunas D).
    const fxBesok = await siapkanFixtureGrupAdmin(db, {
      cutOff: new Date(CUTOFF.getTime() + HARI),
      awalan: hex(3),
    });
    await fxBesok.buatGrup(await fxBesok.buatSlot(), [{}, {}, {}]);

    // Repeat: X juga selesai D−10 (dalam 30 hari); Y selesai D−40 (di luar jendela).
    const fxLama = await siapkanFixtureGrupAdmin(db, {
      cutOff: new Date(CUTOFF.getTime() - 10 * HARI),
      awalan: hex(3),
    });
    const g7 = await fxLama.buatGrup(await fxLama.buatSlot(), [{ akunId: x?.akunId ?? "" }, {}, {}]);
    await q(`UPDATE grup SET status = 'SELESAI' WHERE id = $1`, [g7.grupId]);
    await selesaikan(fxLama, g7.grupId, g7.anggota[0]?.pesertaId ?? "", 1, wib(-10, 12));
    const fxJauh = await siapkanFixtureGrupAdmin(db, {
      cutOff: new Date(CUTOFF.getTime() - 40 * HARI),
      awalan: hex(3),
    });
    const g8 = await fxJauh.buatGrup(await fxJauh.buatSlot(), [{ akunId: y?.akunId ?? "" }, {}, {}]);
    await q(`UPDATE grup SET status = 'SELESAI' WHERE id = $1`, [g8.grupId]);
    await selesaikan(fxJauh, g8.grupId, g8.anggota[0]?.pesertaId ?? "", 1, wib(-40, 12));

    // Kredit saldo fiktif: 2 di D, 1 di D+1 (tidak dihitung).
    const kredit = async (akun: string, jenis: string, rp: number, pada: Date) => {
      const saldo = await fx.saldo(akun);
      await q(
        `INSERT INTO ledger_saldo (akun_id, jumlah_rp, jenis, kunci_idempotensi, saldo_sesudah_rp, dibuat_pada)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [akun, rp, jenis, `uji:${hex()}`, saldo + rp, pada],
      );
    };
    const e = g3.anggota[0]?.akunId ?? "";
    await kredit(e, "REFUND", 250, wib(0, 11));
    await kredit(g1.anggota[0]?.akunId ?? "", "SELISIH_HARGA", 50, wib(0, 12));
    await kredit(e, "REFUND", 999, wib(1, 0, 1));
    // Outbox PICKING GAGAL di D dan D−1: keduanya dihitung (snapshot semua yang masih GAGAL); yang sudah
    // TERKIRIM tidak.
    for (const pada of [wib(0, 9), wib(-1, 23, 59)]) {
      await q(
        `INSERT INTO outbox (jenis, kunci_idempotensi, payload, status, percobaan, diubah_pada)
         VALUES ('PICKING', $1, '{}'::jsonb, 'GAGAL', 6, $2)`,
        [`uji:${hex()}`, pada],
      );
    }

    // T-070 PK-14/LH-03: kuotasi dipakai g1 (2 unit) & g2 (1 unit); kuotasi belum dipakai g6 tidak dihitung;
    // penanggungan g1. g6 diberi satu peserta antar rumah tanpa kuotasi → grupTanpaKuotasi 1.
    const kuotasi = async (grupId: string, urutan: number, rp: number, dipakai: boolean) =>
      q(
        `INSERT INTO kuotasi_ongkir (grup_id, armada_kode, berat_gram, jarak_meter, ongkir_rp, sumber_adapter,
                                     berlaku_sampai, urutan_armada, dipakai_pada)
         VALUES ($1, 'MOTOR', 1000, 1000, $2, 'TARIF_ARMADA', now(), $3, $4)`,
        [grupId, rp, urutan, dipakai ? wib(0, 8) : null],
      );
    await kuotasi(g1.grupId, 1, 700, true);
    await kuotasi(g1.grupId, 2, 300, true);
    await kuotasi(g2.grupId, 1, 600, true);
    await kuotasi(g6.grupId, 1, 5000, false);
    const pg1 = g1.anggota[0]?.pesertaId ?? "";
    await q(
      `INSERT INTO penanggungan_ongkir (grup_id, peserta_id, alasan, nilai_rp, kunci_idempotensi)
       VALUES ($1, $2, 'GRATIS_ONGKIR', 150, $3)`,
      [g1.grupId, pg1, `tanggung:${g1.grupId}:GRATIS_ONGKIR:${pg1}`],
    );
    const akunW = w?.akunId ?? "";
    const alamatW = await q(
      `INSERT INTO alamat (akun_id, alamat_teks, lat, lng) VALUES ($1, 'Jl. Uji', -6.2, 106.8) RETURNING id`,
      [akunW],
    );
    await q(
      `UPDATE peserta_grup SET cara_kirim = 'ANTAR_RUMAH', drop_point_id = NULL, alamat_id = $2 WHERE id = $1`,
      [w?.pesertaId ?? "", (alamatW[0] as { id: string }).id],
    );

    await jalankanLaporanHarian({ repo, data: { tanggal: D }, jam: () => wib(1, 6, 7) });
    const l = await laporan(D);
    const hit = l?.["hitungan"] as HitunganLaporanHarian;
    expect(hit.biayaKirimPerOrder).toEqual({
      status: "TERSEDIA",
      pesananLunas: 8, // g1 3 + g2 2 (yang dikeluarkan tidak lunas) + g6 3
      grupTercapai: 3,
      grupTanpaKuotasi: 1,
      penanggungan: { GRATIS_ONGKIR: 1 },
    });
    expect((l?.["nominal"] as { biayaKirimPerOrder: unknown }).biayaKirimPerOrder).toEqual({
      status: "TERSEDIA",
      biayaKirimRp: "1600",
      perOrderRp: "200",
      penanggunganOngkirRp: { GRATIS_ONGKIR: "150" },
      penanggunganTotalRp: "150",
    });
    expect(hit.grup).toEqual({
      dibuka: 2,
      ditutup: 5,
      tercapai: 3,
      lanjutSatuan: 0,
      ditahan: 1,
      batal: 1,
      belumDievaluasi: 0,
      batalPerAlasan: { KURANG_AKUN_LUNAS: 1 },
      tingkatTercapaiBp: 6000,
      pesertaGrupTercapai: 8, // g1 3 + g2 2 (satu dikeluarkan) + g6 3
    });
    expect(hit.pesanan).toEqual({
      tagihanLunas: 11, // g1 3 + g2 2 + g3 3 + g6 3
      pesananLunas: 11,
      pembeliUnik: 10, // akun b ikut g1 & g2
      pesananSelesai: 3,
      individu: { lunas: 0, codTerbit: 0, selesai: 0 },
    });
    expect(hit.repeat).toMatchObject({ pembeli: 3, pembeliBerulang: 1, repeatRateBp: 3333 });
    expect(hit.kreditSaldo).toEqual({ REFUND: 1, SELISIH_HARGA: 1 });
    expect(hit.operasional).toMatchObject({
      tinjauanTerbuka: { GRUP_DITAHAN: 1 },
      grupDitahanTerbuka: 1,
      outboxGagal: { PICKING: 2 },
      rekonsiliasi: { status: "TIDAK_ADA" },
    });
    expect(hit.wa).toEqual({ grupTutup: 5, pesanan: 11, butirPerluTindakan: 4, penerima: 1 });
    expect(l?.["nominal"]).toMatchObject({
      tagihanLunas: {
        totalRp: "11600",
        ongkirDitagihRp: "500",
        biayaAdminRp: "100",
        saldoDipakaiRp: "0",
        subsidiOngkirRp: "0",
      },
      kreditSaldoRp: { REFUND: "250", SELISIH_HARGA: "50" },
    });
    // Agregat tanpa PII: snapshot tidak memuat id akun/nomor/nama.
    const teks = JSON.stringify([l?.["hitungan"], l?.["nominal"]]);
    expect(teks).not.toContain(b);
    expect(teks).not.toMatch(/\+62|Budi/);
  });

  it("job ganda (5 paralel + ulang berurutan) → satu laporan, satu WA per penerima", async () => {
    const tgl = "2030-02-01";
    const hasil = await Promise.all(
      Array.from({ length: 5 }, () => repo.buatLaporan(tgl, wib(32, 6, 7))),
    );
    expect(hasil.filter((h) => h.dibuat)).toHaveLength(1);
    const lagi = await jalankanLaporanHarian({
      repo,
      data: { tanggal: tgl },
      jam: () => wib(32, 9),
    });
    expect(lagi.dibuat).toBe(false);
    expect(
      Number(
        (await q(`SELECT count(*)::int AS n FROM laporan_harian WHERE tanggal = $1`, [tgl]))[0]?.[
          "n"
        ],
      ),
    ).toBe(1);
    expect(await outboxLaporan(tgl)).toHaveLength(1);
  });

  it("WA-30 tanpa nominal: payload & parameter ke gateway hanya tanggal + hitungan; ke nomor admin", async () => {
    const ob = await outboxLaporan(D);
    expect(ob).toHaveLength(1);
    const payload = ob[0]?.["payload"] as Record<string, unknown>;
    expect(payload).toEqual({
      template: "admin_laporan_harian",
      adminId: admin["owner"],
      ref: { jenis: "laporan", id: D },
      parameter: { tanggal: D, grupTutup: 5, pesanan: 11, butir: 4 },
      kritis: false,
    });
    const teks = JSON.stringify(payload);
    for (const nominal of ["11600", "250", "500"]) expect(teks).not.toContain(nominal);
    expect(teks).not.toMatch(/Rp|nominal|total|\+62/i);
    // Basi + 24 jam dari waktu job (T-010 §2.1 J-16).
    expect(new Date(String(ob[0]?.["kedaluwarsa_pesan"])).getTime()).toBe(
      wib(1, 6, 7).getTime() + HARI,
    );

    // Pengirim nyata (repo outbox WA + domain) pada 10.00 WIB D+1: semua WA-30 MENUNGGU terkirim.
    const gw = new GatewayCatat();
    const h = await kirimBatchWa({
      repo: buatRepoOutboxWa(db),
      gateway: gw,
      pemegang: `uji-${hex()}`,
      jam: () => wib(1, 10),
      tidur: () => Promise.resolve(),
      acak: () => 0.5,
    });
    const keD = gw.terkirim.find((p) => p.kunciIdempotensi === ob[0]?.["kunci_idempotensi"]);
    expect(keD).toEqual({
      nomorE164: "+6281299990411",
      namaTemplate: "admin_laporan_harian_v1",
      bahasa: "id",
      parameterBody: ["1 Jan 2030", "5", "11", "4"],
      kunciIdempotensi: ob[0]?.["kunci_idempotensi"],
    });
    expect(h.gagal).toBe(0);
    const pesanWa = await q(`SELECT akun_id, status, template FROM pesan_wa WHERE kunci = $1`, [
      ob[0]?.["kunci_idempotensi"],
    ]);
    expect(pesanWa).toEqual([{ akun_id: null, status: "LOG", template: "admin_laporan_harian_v1" }]);
    // Putaran kedua: tidak ada kiriman ulang.
    const gw2 = new GatewayCatat();
    await kirimBatchWa({
      repo: buatRepoOutboxWa(db),
      gateway: gw2,
      pemegang: `uji-${hex()}`,
      jam: () => wib(1, 10, 5),
      tidur: () => Promise.resolve(),
    });
    expect(gw2.terkirim).toHaveLength(0);
  });

  it("penerima dari konfigurasi laporan.penerima_admin; admin nonaktif diabaikan; nilai tidak sah → tanpa WA", async () => {
    await q(
      `INSERT INTO konfigurasi (kunci, nilai) VALUES ('laporan.penerima_admin', $1::jsonb)`,
      [JSON.stringify([admin["biasa"], admin["ownerNonaktif"], admin["biasa"]?.toUpperCase()])],
    );
    const h = await repo.buatLaporan("2030-03-01", wib(60, 6, 7));
    expect(h).toMatchObject({ dibuat: true, penerima: 1 });
    const ob = await outboxLaporan("2030-03-01");
    expect(ob.map((o) => (o["payload"] as { adminId: string }).adminId)).toEqual([admin["biasa"]]);

    await q(`UPDATE konfigurasi SET nilai = '"semua"'::jsonb WHERE kunci = 'laporan.penerima_admin'`);
    const h2 = await repo.buatLaporan("2030-03-02", wib(61, 6, 7));
    expect(h2).toMatchObject({ dibuat: true, penerima: 0, konfigurasiPenerimaTidakSah: true });
    expect(await outboxLaporan("2030-03-02")).toHaveLength(0);
    expect(((await laporan("2030-03-02"))?.["hitungan"] as HitunganLaporanHarian).wa.penerima).toBe(
      0,
    );

    await q(`UPDATE konfigurasi SET nilai = '[]'::jsonb WHERE kunci = 'laporan.penerima_admin'`);
    const h3 = await repo.buatLaporan("2030-03-03", wib(62, 6, 7));
    expect(h3).toMatchObject({ penerima: 0, konfigurasiPenerimaTidakSah: false });
    await q(`DELETE FROM konfigurasi WHERE kunci = 'laporan.penerima_admin'`);
  });

  it("tagihan gabungan host (N peserta) + tagihan DIGANTI: tagihanLunas < pesananLunas, tanpa hitung dobel", async () => {
    const tgl = "2030-05-01";
    const cutOff = new Date("2030-05-01T03:00:00Z");
    const fg = await siapkanFixtureGrupAdmin(db, { cutOff, awalan: hex(3) });
    // 3 peserta tanpa tagihan (dibayar host lewat tagihan gabungan) + 1 peserta bertagihan sendiri LUNAS.
    const g = await fg.buatGrup(await fg.buatSlot({ hari: 125 }), [
      { status: "AKTIF" },
      { status: "AKTIF" },
      { status: "AKTIF" },
      {},
    ]);
    const [p1, p2, p3] = g.anggota;
    const terbit = new Date(cutOff.getTime() - 3_600_000);
    const c = await db.$client.connect();
    let gabungan: string;
    try {
      // Tagihan lama peserta 1 (DITERBITKAN) → DIGANTI oleh tagihan gabungan host (K-17/K-37), satu transaksi.
      const lama = String(
        (
          await c.query<{ id: string }>(
            `INSERT INTO invoice (nomor, grup_id, pembayar_akun_id, diterbitkan_pada, ttl_menit, kedaluwarsa_pada,
               subtotal_barang_rp, total_rp, saldo_dipakai_rp, sisa_bayar_rp)
             VALUES ($1, $2, $3, $4, 60, $4::timestamptz + interval '60 minutes', 1000, 1000, 0, 1000) RETURNING id`,
            [`INV-L-${hex()}`, g.grupId, p1?.akunId, terbit],
          )
        ).rows[0]?.id,
      );
      await c.query(`INSERT INTO invoice_peserta (invoice_id, peserta_id, grup_id) VALUES ($1, $2, $3)`, [
        lama,
        p1?.pesertaId,
        g.grupId,
      ]);
      await c.query("BEGIN");
      await c.query(`UPDATE invoice_peserta SET aktif = false WHERE invoice_id = $1`, [lama]);
      await c.query(`UPDATE invoice SET status = 'DIGANTI' WHERE id = $1`, [lama]);
      gabungan = String(
        (
          await c.query<{ id: string }>(
            `INSERT INTO invoice (nomor, grup_id, pembayar_akun_id, gabungan, diterbitkan_pada, ttl_menit,
               kedaluwarsa_pada, menggantikan_invoice_ids, subtotal_barang_rp, total_rp, saldo_dipakai_rp,
               sisa_bayar_rp)
             VALUES ($1, $2, $3, true, $4, 60, $4::timestamptz + interval '60 minutes', ARRAY[$5]::uuid[],
               3000, 3000, 0, 3000) RETURNING id`,
            [`INV-G-${hex()}`, g.grupId, p1?.akunId, terbit, lama],
          )
        ).rows[0]?.id,
      );
      for (const p of [p1, p2, p3]) {
        await c.query(
          `INSERT INTO invoice_peserta (invoice_id, peserta_id, grup_id) VALUES ($1, $2, $3)`,
          [gabungan, p?.pesertaId, g.grupId],
        );
      }
      await c.query("COMMIT");
    } catch (e) {
      await c.query("ROLLBACK");
      throw e;
    } finally {
      c.release();
    }
    await q(`UPDATE invoice SET status = 'LUNAS', lunas_pada = $2 WHERE id = $1`, [
      gabungan,
      new Date(cutOff.getTime() - 1_800_000),
    ]);

    await repo.buatLaporan(tgl, new Date("2030-05-01T23:07:00Z"));
    const l = await laporan(tgl);
    const hit = l?.["hitungan"] as HitunganLaporanHarian;
    // 2 tagihan (gabungan + tagihan sendiri peserta 4) untuk 4 pesanan; tagihan DIGANTI tidak dihitung.
    expect(hit.pesanan).toMatchObject({ tagihanLunas: 2, pesananLunas: 4, pembeliUnik: 4 });
    expect(hit.pesanan.tagihanLunas).toBeLessThan(hit.pesanan.pesananLunas);
    expect((l?.["nominal"] as { tagihanLunas: { totalRp: string } }).tagihanLunas.totalRp).toBe(
      "4000",
    );
  });

  it("repo menolak tanggal hari ini/sesudahnya (WIB) dan penerima > 50 entri", async () => {
    await expect(repo.buatLaporan("2030-06-01", new Date("2030-05-31T17:00:00Z"))).rejects.toThrow(
      /sebelum hari ini/,
    );
    expect(await laporan("2030-06-01")).toBeUndefined();
    const banyak = Array.from(
      { length: 51 },
      (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    );
    await q(
      `INSERT INTO konfigurasi (kunci, nilai) VALUES ('laporan.penerima_admin', $1::jsonb)`,
      [JSON.stringify([admin["owner"], ...banyak])],
    );
    const h = await repo.buatLaporan("2030-06-02", new Date("2030-06-02T23:07:00Z"));
    expect(h).toMatchObject({ dibuat: true, penerima: 0, konfigurasiPenerimaTidakSah: true });
    await q(`UPDATE konfigurasi SET nilai = $1::jsonb WHERE kunci = 'laporan.penerima_admin'`, [
      JSON.stringify([admin["owner"], ...banyak.slice(0, 49)]),
    ]);
    const h2 = await repo.buatLaporan("2030-06-03", new Date("2030-06-03T23:07:00Z"));
    expect(h2).toMatchObject({ penerima: 1, konfigurasiPenerimaTidakSah: false });
    await q(`DELETE FROM konfigurasi WHERE kunci = 'laporan.penerima_admin'`);
  });

  it("snapshot tidak bisa diubah/dihapus/TRUNCATE; hanya kirim_ulang_ke boleh naik", async () => {
    await expect(
      q(`UPDATE laporan_harian SET hitungan = hitungan || '{"x":1}' WHERE tanggal = $1`, [D]),
    ).rejects.toThrow(/tidak boleh diubah/);
    await expect(
      q(`UPDATE laporan_harian SET nominal = '{"versi":1}' WHERE tanggal = $1`, [D]),
    ).rejects.toThrow();
    await expect(q(`DELETE FROM laporan_harian WHERE tanggal = $1`, [D])).rejects.toThrow(
      /tidak boleh dihapus/,
    );
    await expect(q(`TRUNCATE laporan_harian`)).rejects.toThrow(/append-only/);
    await q(`UPDATE laporan_harian SET kirim_ulang_ke = kirim_ulang_ke + 1 WHERE tanggal = $1`, [D]);
    await expect(
      q(`UPDATE laporan_harian SET kirim_ulang_ke = 0 WHERE tanggal = $1`, [D]),
    ).rejects.toThrow();
    // CHECK: hitungan wajib cocok tanggal & versi.
    await expect(
      q(
        `INSERT INTO laporan_harian (tanggal, versi, hitungan, nominal)
         VALUES ('2030-04-01', 1, '{"versi":1,"tanggal":"2030-04-02"}', '{"versi":1}')`,
      ),
    ).rejects.toThrow();
  });

  it("panel: daftar/detail tanpa nominal; nominal & unduhan tercatat log_admin", async () => {
    const p = buatRepoAdminLaporan(db);
    const daftar = await p.daftar(1, 2);
    expect(daftar.total).toBeGreaterThanOrEqual(5);
    expect(daftar.isi.map((x) => x.tanggal)).toEqual(["2031-06-01", "2030-06-03"]);
    expect(JSON.stringify(daftar)).not.toContain("totalRp");
    const detail = await p.detail(D);
    expect(detail?.hitungan.wa.pesanan).toBe(11);
    expect(await p.detail("2029-01-01")).toBeNull();
    const log = {
      adminId: admin["owner"] ?? "",
      izinKode: "laporan.keuangan",
      ipHmac: null,
      alasan: null,
    };
    const n = await p.nominal(D, log);
    expect(n?.tagihanLunas.totalRp).toBe("11600");
    expect(await p.nominal("2029-01-01", log)).toBeNull();
    const unduh = await p.unduh({ dari: D, sampai: "2030-02-28", denganNominal: false }, {
      ...log,
      izinKode: "laporan.lihat",
    });
    expect(unduh.map((u) => u.hitungan.tanggal)).toEqual([D, "2030-02-01"]);
    expect(unduh.every((u) => u.nominal === null)).toBe(true);
    const jejak = await q(
      `SELECT izin_kode, entitas_id, sesudah FROM log_admin WHERE entitas_jenis = 'laporan_harian' ORDER BY id`,
    );
    expect(jejak).toEqual([
      { izin_kode: "laporan.keuangan", entitas_id: D, sesudah: { aksi: "LIHAT_NOMINAL" } },
      {
        izin_kode: "laporan.lihat",
        entitas_id: `${D}..2030-02-28`,
        sesudah: { aksi: "UNDUH_CSV", dari: D, sampai: "2030-02-28", nominal: false, baris: 2 },
      },
    ]);
    // Izin seed/migrasi: laporan.lihat untuk owner & admin; laporan.keuangan hanya owner.
    const izin = await q(
      `SELECT peran_kode, izin_kode FROM peran_izin WHERE izin_kode IN ('laporan.lihat', 'laporan.keuangan')
        ORDER BY izin_kode, peran_kode`,
    );
    expect(izin).toEqual([
      { peran_kode: "owner", izin_kode: "laporan.keuangan" },
      { peran_kode: "admin", izin_kode: "laporan.lihat" },
      // T-072 AG-01: operasional_senior = izin admin.
      { peran_kode: "operasional_senior", izin_kode: "laporan.lihat" },
      { peran_kode: "owner", izin_kode: "laporan.lihat" },
    ]);
  });
});
