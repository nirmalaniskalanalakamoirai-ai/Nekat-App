// Tes integrasi T-042 terhadap PostgreSQL NYATA: J-11 evaluasi KPI COD mingguan.
//   - 3 minggu lolos berturut → aktif + SATU WA-20 (TC-COD-01); minggu gagal → cabut otomatis, hitungan 0,
//     WA-21 berisi alasan KPI (TC-COD-03); WA-20/21 terkirim lewat pengirim outbox nyata (mode log)
//   - rerun minggu yang sama (berurutan & paralel) = no-op (TC-COD-04, TC-NJ-29); minggu lama setelah minggu
//     baru → dilewati (urutan hitungan berturut)
//   - sumber pesanan (K-52 DEFAULT): paket DITERIMA = selesai, TIDAK_DIAMBIL = gagal, grup batal / paket belum
//     akhir tidak dihitung; akun dengan hitungan berjalan tanpa pesanan tetap dievaluasi (hitungan putus);
//     akun DIBEKUKAN tetap dicatat
//   - cabut manual bersamaan dengan job: urutan kunci akun FOR SHARE → status_cod FOR UPDATE membuat keduanya
//     berurutan; log_status_cod tetap satu rantai sebelum → sesudah
//   - versi KPI (CD-02): versi yang disimpan di tengah minggu baru dipakai minggu berikutnya (TC-COD-10)
//   - job end-to-end: minggu terlewat dievaluasi berurutan, `job_run(kpi-cod:YYYY-Www)` SELESAI, rerun no-op
//   - T-053a sumber individu: COD LUNAS tunai = selesai, DITOLAK = penolakan, gagal antar final setelah paket
//     DIKIRIM = batal setelah kirim (tanpa paket berangkat = gagal lain); XENDIT paket DITERIMA / TIDAK_DIAMBIL;
//     jadwal ulang / batal karena NEKAT / XENDIT tanpa paket akhir / minggu lain tidak dihitung; batas minggu
//     WIB [Senin 00.00, Senin berikutnya); grup + individu dijumlahkan
// Jalan bila DATABASE_URL_TEST diisi. SEMUA DATA FIKTIF.
import { randomBytes } from "node:crypto";
import {
  buatRepoAdminCod,
  buatRepoKpiCod,
  buatRepoOutboxWa,
  rentangMingguKpi,
  SUMBER_KPI_COD_BAWAAN,
  SUMBER_KPI_COD_INDIVIDU,
  type Db,
  type RepoKpiCod,
} from "@nekat/db";
import {
  geserMinggu,
  jendelaMingguWib,
  kirimBatchWa,
  type HasilKirimWa,
  type PesanTemplate,
  type WhatsAppGateway,
} from "@nekat/domain";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  buatFixturPesanan,
  type AkunUji,
  type FixturPesanan,
} from "../../../../packages/db/src/repo/fixture-pesanan.test-util.js";
import { jalankanEvaluasiKpiCod } from "./jobs.js";

const URL_ADMIN = process.env["DATABASE_URL_TEST"];
const hex = (n = 4) => randomBytes(n).toString("hex");
const MENIT = 60_000;
const JAM = 60 * MENIT;
const HARI = 24 * JAM;

const CUTOFF = new Date("2029-12-01T03:00:00Z");
/** Senin 7 Jan 2030 = minggu ke-0 uji. */
const W0 = "2030-01-07";
const minggu = (n: number) => geserMinggu(W0, n);
/** Instan WIB di dalam minggu ke-n (hari 0 = Senin). */
const dalam = (n: number, hari = 2, jam = 10) =>
  new Date(jendelaMingguWib(minggu(n)).mulai.getTime() + hari * HARI + jam * JAM);
/** Senin 02.17 WIB setelah minggu ke-n (jadwal J-11). */
const evalPada = (n: number) =>
  new Date(jendelaMingguWib(minggu(n)).akhir.getTime() + 2 * JAM + 17 * MENIT);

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

/** Paket satu pesanan grup fiktif berstatus tertentu pada waktu tertentu. */
async function pesanan(
  f: FixturPesanan,
  akun: AkunUji,
  status: "DITERIMA" | "TIDAK_DIAMBIL" | "DIKEMAS",
  waktu: Date,
): Promise<void> {
  const g = await f.grup({
    // cut-off tetap: tanggal slot fixture = cut-off + n hari (unik per grup); KPI memakai waktu paket.
    cutOff: CUTOFF,
    peserta: [{ akun }],
    status: "DIPROSES",
  });
  const p = g.peserta[0];
  await f.q(
    `INSERT INTO paket (grup_id, peserta_id, slot_kirim_id, nomor, cara_kirim, drop_point_id, status,
                        siap_diambil_pada, diterima_pada, tidak_diambil_pada)
     VALUES ($1, $2, $3, 1, 'DROP_POINT', $4, $5,
             CASE WHEN $5 = 'DIKEMAS' THEN NULL ELSE $6::timestamptz END,
             CASE WHEN $5 = 'DITERIMA' THEN $6::timestamptz END,
             CASE WHEN $5 = 'TIDAK_DIAMBIL' THEN $6::timestamptz END)`,
    [g.grupId, p?.pesertaId, g.slotId, f.id.dp, status, waktu],
  );
}

async function selesai(f: FixturPesanan, akun: AkunUji, n: number, jumlah = 2) {
  for (let i = 0; i < jumlah; i++) await pesanan(f, akun, "DITERIMA", dalam(n, i));
}

describe.skipIf(!URL_ADMIN)("T-042 evaluasi KPI COD mingguan (PostgreSQL nyata)", () => {
  let f: FixturPesanan;
  let db: Db;
  let repo: RepoKpiCod;
  let ambangBawaan = "";
  let adminId = "";

  const status = async (akun: string) =>
    (
      await f.q(
        `SELECT aktif, minggu_lolos_berturut AS minggu, versi::text AS versi, dicabut_manual_pada
           FROM status_cod WHERE akun_id = $1`,
        [akun],
      )
    )[0];
  const logCod = (akun: string) =>
    f.q(
      `SELECT jenis, aktif_sebelum, aktif_sesudah, minggu_sebelum, minggu_sesudah,
              minggu_mulai::text AS minggu_mulai, ambang_id
         FROM log_status_cod WHERE akun_id = $1 ORDER BY id`,
      [akun],
    );
  const kpi = (akun: string) =>
    f.q(
      `SELECT minggu_mulai::text AS minggu_mulai, pesanan_selesai, pesanan_total, penolakan,
              batal_setelah_kirim, sukses_persen::text AS sukses_persen, lolos, ambang_id
         FROM kpi_cod_mingguan WHERE akun_id = $1 ORDER BY minggu_mulai`,
      [akun],
    );
  const outboxWa = (akun: string) =>
    f.q(
      `SELECT kunci_idempotensi, akun_id, payload, kritis, kedaluwarsa_pesan, kirim_setelah
         FROM outbox WHERE jenis = 'WA' AND kunci_idempotensi LIKE $1 ORDER BY kunci_idempotensi`,
      [`wa:cod_status:akun:${akun}:%`],
    );
  const evaluasi = async (akun: string, n: number) => {
    const a = await repo.ambangUntukMinggu(minggu(n));
    if (!a) throw new Error("tanpa ambang");
    return repo.evaluasiAkun(akun, minggu(n), a, evalPada(n));
  };
  /** Jalankan pengirim outbox WA nyata 8 jam setelah `t`; kembalikan [template, parameter] ke akun itu. */
  const kirimKeAkun = async (a: AkunUji, t: Date) => {
    const gw = new GatewayCatat();
    await kirimBatchWa({
      repo: buatRepoOutboxWa(db),
      gateway: gw,
      pemegang: `uji-${hex()}`,
      jam: () => new Date(t.getTime() + 8 * JAM),
      tidur: () => Promise.resolve(),
      acak: () => 0.5,
    });
    return gw.terkirim
      .filter((p) => p.nomorE164 === a.nomor)
      .map((p) => [p.namaTemplate, p.parameterBody]);
  };
  /** Rantai log: sebelum tiap log = sesudah log sebelumnya (tidak ada perubahan yang hilang/ganda). */
  const rantaiUtuh = (log: Record<string, unknown>[]) => {
    for (let i = 1; i < log.length; i++) {
      expect(log[i]?.["aktif_sebelum"]).toBe(log[i - 1]?.["aktif_sesudah"]);
      expect(log[i]?.["minggu_sebelum"]).toBe(log[i - 1]?.["minggu_sesudah"]);
    }
  };

  beforeAll(async () => {
    f = await buatFixturPesanan(URL_ADMIN ?? "", "t042");
    db = f.db;
    repo = buatRepoKpiCod(db);
    ambangBawaan = await f.satu(`SELECT id FROM ambang_kpi_cod WHERE sumber = 'BAWAAN_KEPUTUSAN'`);
    adminId = await f.satu(
      "INSERT INTO admin (nama, nomor_hp_e164) VALUES ('Admin KPI', '+6281300004201') RETURNING id",
    );
  }, 120_000);

  afterAll(async () => {
    await f.tutup();
  });

  it("3 minggu lolos berturut → aktif + satu WA-20; minggu gagal → cabut otomatis, 0, WA-21 (TC-COD-01/03)", async () => {
    const a = await f.akun({ optin: true });
    for (const n of [0, 1, 2]) {
      await selesai(f, a, n);
      expect(await repo.kandidat(minggu(n), null, 500)).toContain(a.id);
      const h = await evaluasi(a.id, n);
      expect(h).toMatchObject({ jenis: "DIEVALUASI", lolos: true, diaktifkan: n === 2 });
    }
    expect(await status(a.id)).toMatchObject({ aktif: true, minggu: 3 });
    const k = await kpi(a.id);
    expect(k).toHaveLength(3);
    expect(k[0]).toEqual({
      minggu_mulai: minggu(0),
      pesanan_selesai: 2,
      pesanan_total: 2,
      penolakan: 0,
      batal_setelah_kirim: 0,
      sukses_persen: "100.00",
      lolos: true,
      ambang_id: ambangBawaan,
    });
    let ob = await outboxWa(a.id);
    expect(ob).toHaveLength(1);
    expect(ob[0]).toMatchObject({
      kunci_idempotensi: `wa:cod_status:akun:${a.id}:${a.id}:2030-W04`,
      akun_id: a.id,
      kritis: false,
      payload: { template: "cod_aktif", akunId: a.id, parameter: { tanggal: "2030-01-28" } },
    });
    expect(new Date(ob[0]?.["kedaluwarsa_pesan"] as string).getTime()).toBe(
      evalPada(2).getTime() + 7 * HARI,
    );
    // Pengirim outbox nyata (WA_MODE=log) Senin 10.17 WIB (setelah jam tenang): WA-20 teks katalog.
    expect(await kirimKeAkun(a, evalPada(2))).toEqual([["cod_aktif_v1", ["28 Jan 2030"]]]);

    // Minggu ke-3: 2 diterima + 1 tidak diambil → 66,66% < 95% → gagal.
    await selesai(f, a, 3);
    await pesanan(f, a, "TIDAK_DIAMBIL", dalam(3, 4));
    const h = await evaluasi(a.id, 3);
    expect(h).toMatchObject({
      jenis: "DIEVALUASI",
      lolos: false,
      dicabut: true,
      sesudah: { aktif: false, mingguLolosBerturut: 0 },
      alasanGagal: ["TINGKAT_SUKSES_KURANG"],
    });
    expect(await status(a.id)).toMatchObject({ aktif: false, minggu: 0 });
    expect((await kpi(a.id))[3]).toMatchObject({
      pesanan_selesai: 2,
      pesanan_total: 3,
      sukses_persen: "66.66",
      lolos: false,
    });
    const log = await logCod(a.id);
    expect(log.map((l) => [l["minggu_sebelum"], l["minggu_sesudah"], l["aktif_sesudah"]])).toEqual([
      [0, 1, false],
      [1, 2, false],
      [2, 3, true],
      [3, 0, false],
    ]);
    expect(log.every((l) => l["jenis"] === "EVALUASI_MINGGUAN")).toBe(true);
    rantaiUtuh(log);
    ob = await outboxWa(a.id);
    expect(ob.map((o) => (o["payload"] as Record<string, unknown>)["template"])).toEqual([
      "cod_aktif",
      "cod_dicabut_kpi",
    ]);
    expect(ob[1]?.["payload"]).toMatchObject({
      parameter: { alasanKpi: "TINGKAT_SUKSES_KURANG" },
    });

    // Pengirim outbox nyata (WA_MODE=log) Senin 10.17 WIB: WA-21 dengan teks katalog.
    expect(await kirimKeAkun(a, evalPada(3))).toEqual([
      ["cod_dicabut_kpi_v1", ["tingkat sukses di bawah syarat"]],
    ]);

    // Rerun minggu yang sama → no-op (TC-COD-04); minggu lama setelah minggu baru → dilewati.
    expect(await evaluasi(a.id, 3)).toEqual({ jenis: "SUDAH_ADA" });
    expect(await evaluasi(a.id, 1)).toEqual({ jenis: "SUDAH_ADA" });
    expect(await evaluasi(a.id, -1)).toEqual({
      jenis: "DILEWATI",
      alasan: "MINGGU_LEBIH_BARU_SUDAH_DIEVALUASI",
    });
    expect(await logCod(a.id)).toHaveLength(4);
    expect(await outboxWa(a.id)).toHaveLength(2);
  });

  it("rerun paralel minggu yang sama → satu evaluasi, satu log, satu baris KPI", async () => {
    const a = await f.akun();
    await selesai(f, a, 0);
    const h = await Promise.all([evaluasi(a.id, 0), evaluasi(a.id, 0), evaluasi(a.id, 0)]);
    expect(h.filter((x) => x.jenis === "DIEVALUASI")).toHaveLength(1);
    expect(h.filter((x) => x.jenis === "SUDAH_ADA")).toHaveLength(2);
    expect(await logCod(a.id)).toHaveLength(1);
    expect(await kpi(a.id)).toHaveLength(1);
    expect(await status(a.id)).toMatchObject({ aktif: false, minggu: 1 });
  });

  it("sumber pesanan: hitungan berjalan tanpa pesanan → tetap dievaluasi & putus; batal/belum akhir tidak dihitung; beku tetap dicatat", async () => {
    // Hitungan 1 lalu minggu tanpa pesanan → kandidat (status_cod), gagal, 0, tanpa WA (belum aktif).
    const c = await f.akun();
    await selesai(f, c, 0);
    await evaluasi(c.id, 0);
    expect(await repo.kandidat(minggu(1), null, 500)).toContain(c.id);
    expect(await evaluasi(c.id, 1)).toMatchObject({
      jenis: "DIEVALUASI",
      lolos: false,
      dicabut: false,
      alasanGagal: ["PESANAN_SELESAI_KURANG", "TINGKAT_SUKSES_KURANG"],
    });
    expect(await status(c.id)).toMatchObject({ aktif: false, minggu: 0 });
    expect((await kpi(c.id))[1]).toMatchObject({ pesanan_total: 0, sukses_persen: null });
    expect(await outboxWa(c.id)).toEqual([]);

    // Grup BATAL (tanpa paket) + paket belum akhir + paket minggu lain → bukan kandidat minggu ke-1.
    const d = await f.akun();
    await f.grup({ cutOff: CUTOFF, peserta: [{ akun: d }], status: "BATAL" });
    await pesanan(f, d, "DIKEMAS", dalam(1));
    await pesanan(f, d, "DITERIMA", dalam(2));
    expect(await repo.kandidat(minggu(1), null, 500)).not.toContain(d.id);
    // Batas minggu WIB: Minggu 23.59 masuk, Senin 00.00 berikutnya tidak.
    const e = await f.akun();
    await pesanan(f, e, "DITERIMA", new Date(jendelaMingguWib(minggu(1)).akhir.getTime() - 1_000));
    await pesanan(f, e, "DITERIMA", jendelaMingguWib(minggu(1)).akhir);
    await f.q(`UPDATE akun SET status = 'DIBEKUKAN', dibekukan_alasan = 'uji' WHERE id = $1`, [
      e.id,
    ]);
    expect(await repo.kandidat(minggu(1), null, 500)).toContain(e.id);
    expect(await evaluasi(e.id, 1)).toMatchObject({ jenis: "DIEVALUASI", lolos: false });
    expect((await kpi(e.id))[0]).toMatchObject({ pesanan_selesai: 1, pesanan_total: 1 });
    // Status akun tidak ada → dilewati.
    expect(await evaluasi("00000000-0000-7000-8000-000000000000", 1)).toEqual({
      jenis: "DILEWATI",
      alasan: "AKUN_TIDAK_ADA",
    });
  });

  /** Akun aktif (3 minggu lolos ke-0..2 lewat evaluasi nyata). */
  async function akunAktif(): Promise<AkunUji> {
    const a = await f.akun();
    for (const n of [0, 1, 2]) {
      await selesai(f, a, n);
      await evaluasi(a.id, n);
    }
    expect(await status(a.id)).toMatchObject({ aktif: true, minggu: 3 });
    return a;
  }

  it("cabut manual sedang memegang kunci → job menunggu; minggu yang berakhir sebelum cabut tidak dihitung (K-53)", async () => {
    const a = await akunAktif();
    await selesai(f, a, 3);
    const c = await db.$client.connect();
    try {
      await c.query("BEGIN");
      // Urutan kunci cabut manual (repo cod.ts): akun FOR SHARE → status_cod FOR UPDATE.
      await c.query(`SELECT id FROM akun WHERE id = $1 FOR SHARE`, [a.id]);
      await c.query(`SELECT 1 FROM status_cod WHERE akun_id = $1 FOR UPDATE`, [a.id]);
      let beres = false;
      const job = evaluasi(a.id, 3).then((h) => {
        beres = true;
        return h;
      });
      await new Promise((r) => setTimeout(r, 400));
      expect(beres).toBe(false);
      await c.query(
        `INSERT INTO log_status_cod (akun_id, jenis, aktif_sebelum, aktif_sesudah, minggu_sebelum,
                                     minggu_sesudah, admin_id, alasan)
         VALUES ($1, 'CABUT_MANUAL', true, false, 3, 0, $2, 'Uji cabut bersamaan')`,
        [a.id, adminId],
      );
      // Cabut Senin 01.17 WIB, setelah minggu ke-3 berakhir dan sebelum job berjalan.
      await c.query(
        `UPDATE status_cod SET aktif = false, minggu_lolos_berturut = 0, dicabut_manual_pada = $3,
                dicabut_oleh = $2, alasan_cabut = 'Uji cabut bersamaan' WHERE akun_id = $1`,
        [a.id, adminId, new Date(evalPada(3).getTime() - JAM)],
      );
      await c.query("COMMIT");
      const h = await job;
      expect(h).toMatchObject({
        jenis: "DIEVALUASI",
        lolos: true,
        diaktifkan: false,
        dicabut: false,
        sebelum: { aktif: false, mingguLolosBerturut: 0 },
        // K-53 DEFAULT "3 minggu baru": minggu ke-3 berakhir sebelum cabut → tidak menaikkan hitungan.
        sesudah: { aktif: false, mingguLolosBerturut: 0 },
        sebelumCabutManual: true,
        waDiantre: false,
      });
    } finally {
      c.release();
    }
    expect(await status(a.id)).toMatchObject({ aktif: false, minggu: 0 });
    // Minggu pertama yang berakhir setelah cabut → dihitung (0 → 1).
    await selesai(f, a, 4);
    expect(await evaluasi(a.id, 4)).toMatchObject({
      lolos: true,
      sebelumCabutManual: false,
      sesudah: { aktif: false, mingguLolosBerturut: 1 },
    });
    const s = await status(a.id);
    expect(s).toMatchObject({ aktif: false, minggu: 1 });
    expect(s?.["dicabut_manual_pada"]).not.toBeNull();
    const log = await logCod(a.id);
    expect(log.map((l) => l["jenis"])).toEqual([
      "EVALUASI_MINGGUAN",
      "EVALUASI_MINGGUAN",
      "EVALUASI_MINGGUAN",
      "CABUT_MANUAL",
      "EVALUASI_MINGGUAN",
    ]);
    rantaiUtuh(log);
    // Tidak ada WA-21 (bukan cabut otomatis).
    expect(
      (await outboxWa(a.id)).map((o) => (o["payload"] as Record<string, unknown>)["template"]),
    ).toEqual(["cod_aktif"]);
  });

  it("T-072 K-53: akun diblokir COD → minggu lolos tidak dihitung, COD tidak pernah aktif; setelah lepas blokir mulai dari 0", async () => {
    const admin = buatRepoAdminCod(db);
    const logB = (alasan: string) => ({ adminId, izinKode: "cod.blokir", ipHmac: null, alasan });
    const a = await akunAktif();
    const v0 = String((await status(a.id))?.["versi"]);
    const b = await admin.ubahBlokir({
      akunId: a.id,
      versiSebelum: v0,
      blokir: true,
      log: logB("Uji blokir"),
    });
    expect(b).toMatchObject({ aktif: false, mingguLolosBerturut: 0, blokirCod: true });
    for (const n of [3, 4, 5]) {
      await selesai(f, a, n);
      expect(await evaluasi(a.id, n)).toMatchObject({
        jenis: "DIEVALUASI",
        lolos: true,
        diaktifkan: false,
        ditahanBlokir: true,
        sesudah: { aktif: false, mingguLolosBerturut: 0 },
        waDiantre: false,
      });
    }
    expect(await status(a.id)).toMatchObject({ aktif: false, minggu: 0 });
    // Minggu evaluasi tetap tercatat di riwayat KPI (lolos), tanpa perubahan status.
    expect((await kpi(a.id)).length).toBeGreaterThanOrEqual(6);
    const v1 = String((await status(a.id))?.["versi"]);
    await admin.ubahBlokir({ akunId: a.id, versiSebelum: v1, blokir: false, log: logB("Lepas") });
    await selesai(f, a, 6);
    expect(await evaluasi(a.id, 6)).toMatchObject({
      lolos: true,
      ditahanBlokir: false,
      sesudah: { aktif: false, mingguLolosBerturut: 1 },
    });
    const log = await logCod(a.id);
    expect(log.map((l) => l["jenis"])).toEqual([
      "EVALUASI_MINGGUAN",
      "EVALUASI_MINGGUAN",
      "EVALUASI_MINGGUAN",
      "CABUT_MANUAL",
      "BLOKIR",
      "BUKA_BLOKIR",
      "EVALUASI_MINGGUAN",
    ]);
    rantaiUtuh(log);
  });

  it("cabut manual (repo nyata) paralel dengan job → salah satu urutan sah; versi basi → KONFLIK", async () => {
    const admin = buatRepoAdminCod(db);
    const logAdmin = { adminId, izinKode: "cod.cabut", ipHmac: null, alasan: "Uji paralel" };
    for (let i = 0; i < 3; i++) {
      const a = await akunAktif();
      await selesai(f, a, 3);
      const versi = String((await status(a.id))?.["versi"]);
      const [cabut, job] = await Promise.allSettled([
        admin.cabut({ akunId: a.id, versiSebelum: versi, log: logAdmin }),
        evaluasi(a.id, 3),
      ]);
      expect(job.status).toBe("fulfilled");
      const s = await status(a.id);
      if (cabut.status === "fulfilled") {
        // Cabut lebih dulu (waktu nyata, jauh sebelum minggu uji 2030 berakhir) → minggu dihitung: 0 → 1.
        expect(s).toMatchObject({ aktif: false, minggu: 1 });
      } else {
        // Job lebih dulu → versi berubah → cabut ditolak (admin memuat ulang).
        expect(String(cabut.reason)).toMatch(/sudah berubah/);
        expect(s).toMatchObject({ aktif: true, minggu: 4 });
      }
      rantaiUtuh(await logCod(a.id));
    }
    // Berurutan: job dulu, lalu cabut memakai versi sebelum job → KONFLIK; versi baru → berhasil.
    const a = await akunAktif();
    await selesai(f, a, 3);
    const versiLama = String((await status(a.id))?.["versi"]);
    await evaluasi(a.id, 3);
    await expect(
      admin.cabut({ akunId: a.id, versiSebelum: versiLama, log: logAdmin }),
    ).rejects.toThrow(/sudah berubah/);
    const versiBaru = String((await status(a.id))?.["versi"]);
    await expect(
      admin.cabut({ akunId: a.id, versiSebelum: versiBaru, log: logAdmin }),
    ).resolves.toMatchObject({ aktif: false, mingguLolosBerturut: 0 });
  });

  it("WA: akun DIBEKUKAN tidak dikirimi WA-20; WA-21 tidak dikirim untuk minggu susulan yang lebih lama", async () => {
    const beku = await f.akun({ optin: true });
    await f.q(`UPDATE akun SET status = 'DIBEKUKAN', dibekukan_alasan = 'uji' WHERE id = $1`, [
      beku.id,
    ]);
    for (const n of [0, 1, 2]) {
      await selesai(f, beku, n);
      await evaluasi(beku.id, n);
    }
    expect(await status(beku.id)).toMatchObject({ aktif: true, minggu: 3 });
    expect(await outboxWa(beku.id)).toEqual([]);

    // Minggu ke-3 gagal, tetapi dievaluasi terlambat (Senin setelah minggu ke-4 = susulan).
    const a = await akunAktif();
    await pesanan(f, a, "TIDAK_DIAMBIL", dalam(3));
    const am = await repo.ambangUntukMinggu(minggu(3));
    if (!am) throw new Error("tanpa ambang");
    const h = await repo.evaluasiAkun(a.id, minggu(3), am, evalPada(4));
    expect(h).toMatchObject({
      jenis: "DIEVALUASI",
      dicabut: true,
      waDiantre: false,
      alasanGagal: ["TINGKAT_SUKSES_KURANG", "PESANAN_SELESAI_KURANG"],
    });
    expect(
      (await outboxWa(a.id)).map((o) => (o["payload"] as Record<string, unknown>)["template"]),
    ).toEqual(["cod_aktif"]);
  });

  // Terakhir: versi KPI baru memengaruhi minggu-minggu sesudah tanggal berlakunya.
  it("versi KPI disimpan di tengah minggu → minggu itu tetap versi lama, minggu berikutnya versi baru (CD-02, TC-COD-10)", async () => {
    const baru = await f.satu(
      `INSERT INTO ambang_kpi_cod (min_pesanan_selesai, min_sukses_persen, maks_penolakan,
         maks_batal_setelah_kirim, berlaku_mulai, dibuat_oleh, sumber, alasan)
       VALUES (3, 95.00, 0, 0, $1, $2, 'ADMIN', 'Uji versi baru') RETURNING id`,
      [dalam(5, 2, 9), adminId],
    );
    expect((await repo.ambangUntukMinggu(minggu(5)))?.id).toBe(ambangBawaan);
    expect((await repo.ambangUntukMinggu(minggu(6)))?.id).toBe(baru);
    // Versi berlaku tepat Senin 00.00 WIB → dipakai minggu itu.
    const tepat = await f.satu(
      `INSERT INTO ambang_kpi_cod (min_pesanan_selesai, min_sukses_persen, maks_penolakan,
         maks_batal_setelah_kirim, berlaku_mulai, dibuat_oleh, sumber, alasan)
       VALUES (1, 95.00, 0, 0, $1, $2, 'ADMIN', 'Uji batas Senin') RETURNING id`,
      [jendelaMingguWib(minggu(8)).mulai, adminId],
    );
    expect((await repo.ambangUntukMinggu(minggu(8)))?.id).toBe(tepat);
    expect((await repo.ambangUntukMinggu(minggu(7)))?.id).toBe(baru);

    const a = await f.akun();
    await selesai(f, a, 5);
    await selesai(f, a, 6);
    expect(await evaluasi(a.id, 5)).toMatchObject({ lolos: true });
    expect(await evaluasi(a.id, 6)).toMatchObject({
      lolos: false,
      alasanGagal: ["PESANAN_SELESAI_KURANG"],
    });
    expect((await kpi(a.id)).map((k) => [k["minggu_mulai"], k["ambang_id"], k["lolos"]])).toEqual([
      [minggu(5), ambangBawaan, true],
      [minggu(6), baru, false],
    ]);
    expect((await logCod(a.id)).map((l) => l["ambang_id"])).toEqual([ambangBawaan, baru]);
  });
});

describe.skipIf(!URL_ADMIN)("T-042 job J-11 end-to-end (PostgreSQL nyata)", () => {
  let f: FixturPesanan;

  beforeAll(async () => {
    f = await buatFixturPesanan(URL_ADMIN ?? "", "t042job");
  }, 120_000);

  afterAll(async () => {
    await f.tutup();
  });

  const jalankan = (jam: Date, data?: unknown) =>
    jalankanEvaluasiKpiCod({
      repo: buatRepoKpiCod(f.db),
      pemegang: `uji-${hex()}`,
      jam: () => jam,
      data,
      batasHalaman: 2,
      alert: () => Promise.resolve(true),
    });

  it("minggu terlewat dievaluasi berurutan → aktif; job_run SELESAI; rerun = no-op", async () => {
    const akun = [await f.akun(), await f.akun(), await f.akun()];
    for (const a of akun) for (const n of [0, 1, 2]) await selesai(f, a, n);
    // Akun lemah: minggu ke-1 hanya 1 pesanan selesai (< 2) → hitungan putus.
    const lemah = await f.akun();
    await selesai(f, lemah, 0);
    await selesai(f, lemah, 1, 1);

    const h0 = await jalankan(evalPada(0), { minggu_mulai: minggu(0) });
    expect(h0.map((h) => [h.mingguMulai, h.status, h.dievaluasi, h.lolos])).toEqual([
      [minggu(0), "SELESAI", 4, 4],
    ]);
    // Job mati selama minggu ke-1; run Senin setelah minggu ke-2 menyusul minggu ke-1 lalu ke-2.
    const h = await jalankan(evalPada(2));
    expect(h.map((x) => [x.mingguMulai, x.status, x.dievaluasi, x.lolos, x.diaktifkan])).toEqual([
      [minggu(1), "SELESAI", 4, 3, 0],
      [minggu(2), "SELESAI", 3, 3, 3],
    ]);
    for (const a of akun) {
      const s = await f.q(
        `SELECT aktif, minggu_lolos_berturut AS m FROM status_cod WHERE akun_id = $1`,
        [a.id],
      );
      expect(s[0]).toEqual({ aktif: true, m: 3 });
    }
    expect(
      (
        await f.q(`SELECT minggu_lolos_berturut AS m FROM status_cod WHERE akun_id = $1`, [
          lemah.id,
        ])
      )[0],
    ).toEqual({ m: 0 });
    const job = await f.q(
      `SELECT kunci, status FROM job_run WHERE kunci LIKE 'kpi-cod:%' ORDER BY kunci`,
    );
    expect(job).toEqual([
      { kunci: "kpi-cod:2030-W02", status: "SELESAI" },
      { kunci: "kpi-cod:2030-W03", status: "SELESAI" },
      { kunci: "kpi-cod:2030-W04", status: "SELESAI" },
    ]);
    const wa = await f.q(
      `SELECT count(*)::int AS n FROM outbox WHERE kunci_idempotensi LIKE 'wa:cod_status:%'`,
    );
    expect(wa[0]).toEqual({ n: 3 });

    // Rerun (jadwal ganda / retry / manual minggu lama) → tidak ada minggu yang dijalankan.
    expect(await jalankan(new Date(evalPada(2).getTime() + MENIT))).toEqual([]);
    expect(await jalankan(evalPada(2), { minggu_mulai: minggu(1) })).toEqual([]);
    const total = await f.q(
      `SELECT (SELECT count(*) FROM kpi_cod_mingguan)::int AS kpi,
              (SELECT count(*) FROM log_status_cod)::int AS log,
              (SELECT count(*) FROM outbox WHERE kunci_idempotensi LIKE 'wa:cod_status:%')::int AS wa`,
    );
    expect(total[0]).toEqual({ kpi: 11, log: 11, wa: 3 });
  });
});

type HasilCod =
  "LUNAS" | "DITOLAK" | "GAGAL_FINAL" | "GAGAL_JADWAL_ULANG" | "BATAL_NEKAT" | "TERBUKA";

describe.skipIf(!URL_ADMIN)("T-053a sumber KPI COD pesanan individu (PostgreSQL nyata)", () => {
  let f: FixturPesanan;
  let db: Db;
  let repo: RepoKpiCod;
  let adminId = "";
  let nKunci = 0;

  beforeAll(async () => {
    f = await buatFixturPesanan(URL_ADMIN ?? "", "t053a");
    db = f.db;
    repo = buatRepoKpiCod(db);
    adminId = await f.satu(
      "INSERT INTO admin (nama, nomor_hp_e164) VALUES ('Admin KPI Individu', '+6281300005301') RETURNING id",
    );
    // Data uji: konfirmasi tunai di bawah ambang → tanpa admin kedua (K-60 dijaga trigger, nilai = data uji).
    await f.setKonfig("cod.ambang_four_eyes_rp", 1_000_000);
  }, 120_000);

  afterAll(async () => {
    await f.tutup();
  });

  /** Pesanan individu COD fiktif (antar rumah) yang mencapai `hasil` pada `waktu`, lewat baris sah (trigger 0022). */
  async function codIndividu(
    akun: AkunUji,
    hasil: HasilCod,
    waktu: Date,
    o: { dikirimPada?: Date } = {},
  ): Promise<string> {
    const alamat = await f.satu(
      `INSERT INTO alamat (akun_id, zona_id, label, alamat_teks, lat, lng)
       VALUES ($1, $2, 'Rumah', 'Jalan Palsu 1', -6.2010, 106.8010) RETURNING id`,
      [akun.id, f.id.zona],
    );
    const slot = await f.slot(CUTOFF);
    const inv = await f.satu(
      `INSERT INTO invoice (nomor, grup_id, jenis_pesanan, metode_bayar, pembayar_akun_id, diterbitkan_pada,
         ttl_menit, kedaluwarsa_pada, subtotal_barang_rp, total_rp, saldo_dipakai_rp, sisa_bayar_rp)
       VALUES ($1, NULL, 'INDIVIDU', 'COD', $2, $3, NULL, NULL, 20000, 20000, 0, 20000) RETURNING id`,
      [`IND-${hex()}`, akun.id, new Date(waktu.getTime() - 2 * HARI)],
    );
    await f.q(
      `INSERT INTO pesanan_individu (invoice_id, akun_id, kunci_idempotensi, zona_id, gudang_id, slot_kirim_id,
         cara_kirim, alamat_id, alamat_snapshot)
       VALUES ($1, $2, $3, $4, $5, $6, 'ANTAR_RUMAH', $7, '{"label":"Rumah"}'::jsonb)`,
      [inv, akun.id, `uji-kpi-${String(++nKunci)}-${hex()}`, f.id.zona, f.id.gudang, slot, alamat],
    );
    if (o.dikirimPada) {
      // Paket individu T-052c (trigger 0023: baru DIKEMAS saat COD DITERBITKAN), lalu berangkat (DIKIRIM).
      await f.q(
        `INSERT INTO paket (invoice_id, slot_kirim_id, nomor, cara_kirim, drop_point_id, status)
         VALUES ($1, $2, 1, 'ANTAR_RUMAH', NULL, 'DIKEMAS')`,
        [inv, slot],
      );
      await f.q(`UPDATE paket SET status = 'DIKIRIM', dikirim_pada = $2 WHERE invoice_id = $1`, [
        inv,
        o.dikirimPada,
      ]);
    }
    const kejadian = (jenis: "DITOLAK" | "GAGAL_ANTAR", batal: boolean) =>
      f.q(
        `INSERT INTO kejadian_antar_cod (invoice_id, jenis, alasan, admin_id, percobaan_ke, membatalkan, dibuat_pada)
         VALUES ($1, $2, 'Catatan uji', $3, 1, $4, $5)`,
        [inv, jenis, adminId, batal, waktu],
      );
    if (hasil === "LUNAS") {
      await f.q(
        `INSERT INTO konfirmasi_tunai_cod (invoice_id, jumlah_rp, nomor_bukti, perlu_persetujuan, status,
           dicatat_oleh, alasan_catat, diputus_pada)
         VALUES ($1, 20000, 'NOTA-UJI-1', false, 'DISETUJUI', $2, 'Tunai uji', $3)`,
        [inv, adminId, waktu],
      );
      await f.q(`UPDATE invoice SET status = 'LUNAS', lunas_pada = $2 WHERE id = $1`, [inv, waktu]);
    } else if (hasil === "DITOLAK" || hasil === "GAGAL_FINAL") {
      await kejadian(hasil === "DITOLAK" ? "DITOLAK" : "GAGAL_ANTAR", true);
      await f.q(`UPDATE invoice SET status = 'DIBATALKAN' WHERE id = $1`, [inv]);
    } else if (hasil === "GAGAL_JADWAL_ULANG") {
      await kejadian("GAGAL_ANTAR", false);
    } else if (hasil === "BATAL_NEKAT") {
      // Stok habis / slot batal (K-52 b): batal tanpa kejadian antar → tidak dihitung.
      await f.q(`UPDATE invoice SET status = 'DIBATALKAN' WHERE id = $1`, [inv]);
    }
    return inv;
  }

  /** Pesanan individu XENDIT (drop point) yang LUNAS; tanpa `paketAkhir` = belum ada status akhir kirim. */
  async function xenditLunas(
    akun: AkunUji,
    waktu: Date,
    paketAkhir?: "DITERIMA" | "TIDAK_DIAMBIL",
  ): Promise<void> {
    const slot = await f.slot(CUTOFF);
    const terbit = new Date(waktu.getTime() - 30 * MENIT);
    const inv = await f.satu(
      `INSERT INTO invoice (nomor, grup_id, jenis_pesanan, metode_bayar, pembayar_akun_id, diterbitkan_pada,
         ttl_menit, kedaluwarsa_pada, subtotal_barang_rp, total_rp, saldo_dipakai_rp, sisa_bayar_rp)
       VALUES ($1, NULL, 'INDIVIDU', 'XENDIT', $2, $3, 60, $4, 20000, 20000, 0, 20000) RETURNING id`,
      [`IND-${hex()}`, akun.id, terbit, new Date(terbit.getTime() + 60 * MENIT)],
    );
    await f.q(
      `INSERT INTO pesanan_individu (invoice_id, akun_id, kunci_idempotensi, zona_id, gudang_id, slot_kirim_id,
         cara_kirim, drop_point_id)
       VALUES ($1, $2, $3, $4, $5, $6, 'DROP_POINT', $7)`,
      [inv, akun.id, `uji-kpi-${String(++nKunci)}-${hex()}`, f.id.zona, f.id.gudang, slot, f.id.dp],
    );
    await f.q(`UPDATE invoice SET status = 'LUNAS', lunas_pada = $2 WHERE id = $1`, [inv, terbit]);
    if (paketAkhir) {
      await f.q(
        `INSERT INTO paket (invoice_id, slot_kirim_id, nomor, cara_kirim, drop_point_id, status)
         VALUES ($1, $2, 1, 'DROP_POINT', $3, 'DIKEMAS')`,
        [inv, slot, f.id.dp],
      );
      await f.q(
        `UPDATE paket SET status = 'SIAP_DIAMBIL', siap_diambil_pada = $2 WHERE invoice_id = $1`,
        [inv, new Date(waktu.getTime() - JAM)],
      );
      await f.q(
        paketAkhir === "DITERIMA"
          ? `UPDATE paket SET status = 'DITERIMA', diterima_pada = $2 WHERE invoice_id = $1`
          : `UPDATE paket SET status = 'TIDAK_DIAMBIL', tidak_diambil_pada = $2 WHERE invoice_id = $1`,
        [inv, waktu],
      );
    }
  }

  const evaluasi = async (akun: string, n: number) => {
    const a = await repo.ambangUntukMinggu(minggu(n));
    if (!a) throw new Error("tanpa ambang");
    return repo.evaluasiAkun(akun, minggu(n), a, evalPada(n));
  };
  const kpi = async (akun: string, n: number) =>
    (
      await f.q(
        `SELECT pesanan_selesai, pesanan_total, penolakan, batal_setelah_kirim,
                sukses_persen::text AS sukses_persen, lolos
           FROM kpi_cod_mingguan WHERE akun_id = $1 AND minggu_mulai = $2::date`,
        [akun, minggu(n)],
      )
    )[0];
  const hitung = (akun: string, n: number) =>
    db.transaction((tx) => SUMBER_KPI_COD_INDIVIDU.hitung(tx, akun, rentangMingguKpi(minggu(n))));

  it("sumber bawaan = grup + individu", () => {
    expect(SUMBER_KPI_COD_BAWAAN.map((s) => s.nama)).toEqual(["grup", "individu"]);
  });

  it("LUNAS tunai = selesai; jadwal ulang, batal karena NEKAT, Xendit, minggu lain tidak dihitung → lolos", async () => {
    const a = await f.akun({ optin: true });
    await codIndividu(a, "LUNAS", dalam(0, 1));
    await codIndividu(a, "LUNAS", dalam(0, 5));
    await codIndividu(a, "GAGAL_JADWAL_ULANG", dalam(0, 3));
    await codIndividu(a, "BATAL_NEKAT", dalam(0, 3));
    await codIndividu(a, "TERBUKA", dalam(0, 2));
    await xenditLunas(a, dalam(0, 4));
    await codIndividu(a, "LUNAS", dalam(1, 0));
    await codIndividu(a, "DITOLAK", dalam(-1, 6));

    expect(await repo.kandidat(minggu(0), null, 500)).toContain(a.id);
    expect(await hitung(a.id, 0)).toEqual({
      selesai: 2,
      gagalLain: 0,
      penolakan: 0,
      batalSetelahKirim: 0,
    });
    expect(await evaluasi(a.id, 0)).toMatchObject({ jenis: "DIEVALUASI", lolos: true });
    expect(await kpi(a.id, 0)).toEqual({
      pesanan_selesai: 2,
      pesanan_total: 2,
      penolakan: 0,
      batal_setelah_kirim: 0,
      sukses_persen: "100.00",
      lolos: true,
    });
  });

  it("DITOLAK = penolakan (gagal PENOLAKAN_MELEBIHI); gagal antar final = gagal lain (tingkat sukses)", async () => {
    const tolak = await f.akun();
    await codIndividu(tolak, "LUNAS", dalam(0, 1));
    await codIndividu(tolak, "LUNAS", dalam(0, 2));
    await codIndividu(tolak, "DITOLAK", dalam(0, 3));
    expect(await evaluasi(tolak.id, 0)).toMatchObject({
      jenis: "DIEVALUASI",
      lolos: false,
      alasanGagal: expect.arrayContaining(["PENOLAKAN_MELEBIHI"]) as unknown,
    });
    expect(await kpi(tolak.id, 0)).toMatchObject({
      pesanan_selesai: 2,
      pesanan_total: 3,
      penolakan: 1,
      batal_setelah_kirim: 0,
    });

    const gagal = await f.akun();
    await codIndividu(gagal, "LUNAS", dalam(0, 1));
    await codIndividu(gagal, "LUNAS", dalam(0, 2));
    await codIndividu(gagal, "GAGAL_FINAL", dalam(0, 4));
    expect(await evaluasi(gagal.id, 0)).toMatchObject({
      jenis: "DIEVALUASI",
      lolos: false,
      alasanGagal: ["TINGKAT_SUKSES_KURANG"],
    });
    expect(await kpi(gagal.id, 0)).toMatchObject({
      pesanan_selesai: 2,
      pesanan_total: 3,
      penolakan: 0,
      batal_setelah_kirim: 0,
      sukses_persen: "66.66",
    });
  });

  it("COD gagal antar final SETELAH paket DIKIRIM = batal setelah kirim; DITOLAK setelah kirim tetap penolakan", async () => {
    const a = await f.akun();
    await codIndividu(a, "LUNAS", dalam(6, 1));
    await codIndividu(a, "LUNAS", dalam(6, 2));
    await codIndividu(a, "GAGAL_FINAL", dalam(6, 4), { dikirimPada: dalam(6, 3) });
    await codIndividu(a, "DITOLAK", dalam(6, 5), { dikirimPada: dalam(6, 4) });
    // Paket COD yang berangkat lalu lunas tunai: dihitung SEKALI (tunai), bukan dua kali.
    await codIndividu(a, "LUNAS", dalam(6, 3), { dikirimPada: dalam(6, 2) });
    expect(await hitung(a.id, 6)).toEqual({
      selesai: 3,
      gagalLain: 0,
      penolakan: 1,
      batalSetelahKirim: 1,
    });
    expect(await evaluasi(a.id, 6)).toMatchObject({
      jenis: "DIEVALUASI",
      lolos: false,
      alasanGagal: expect.arrayContaining([
        "PENOLAKAN_MELEBIHI",
        "BATAL_SETELAH_KIRIM_MELEBIHI",
      ]) as unknown,
    });
    expect(await kpi(a.id, 6)).toMatchObject({
      pesanan_selesai: 3,
      pesanan_total: 5,
      penolakan: 1,
      batal_setelah_kirim: 1,
    });
  });

  it("XENDIT individu: paket DITERIMA = selesai, TIDAK_DIAMBIL = gagal lain (menurut waktu paket)", async () => {
    const a = await f.akun();
    await xenditLunas(a, dalam(7, 1), "DITERIMA");
    await xenditLunas(a, dalam(7, 2), "DITERIMA");
    await xenditLunas(a, dalam(7, 3), "TIDAK_DIAMBIL");
    await xenditLunas(a, dalam(8, 0), "DITERIMA");
    expect(await repo.kandidat(minggu(7), null, 500)).toContain(a.id);
    expect(await hitung(a.id, 7)).toEqual({
      selesai: 2,
      gagalLain: 1,
      penolakan: 0,
      batalSetelahKirim: 0,
    });
    expect(await hitung(a.id, 8)).toMatchObject({ selesai: 1 });
  });

  it("akun hanya dengan penolakan tetap jadi kandidat (tanpa status_cod)", async () => {
    const a = await f.akun();
    await codIndividu(a, "DITOLAK", dalam(2, 2));
    expect(await repo.kandidat(minggu(2), null, 500)).toContain(a.id);
    expect(await repo.kandidat(minggu(1), null, 500)).not.toContain(a.id);
    // Cursor: akun ini tidak muncul bila `setelah` ≥ id-nya.
    expect(
      await SUMBER_KPI_COD_INDIVIDU.akunBerpesanan(db, rentangMingguKpi(minggu(2)), a.id, 500),
    ).not.toContain(a.id);
  });

  it("batas minggu WIB: Senin 00.00 masuk minggu baru, 1 ms sebelumnya masuk minggu lama", async () => {
    const a = await f.akun();
    const batas = jendelaMingguWib(minggu(4)).mulai; // Senin 00.00 WIB minggu ke-4
    await codIndividu(a, "LUNAS", new Date(batas.getTime() - 1));
    await codIndividu(a, "DITOLAK", batas);
    expect(await hitung(a.id, 3)).toMatchObject({ selesai: 1, penolakan: 0 });
    expect(await hitung(a.id, 4)).toMatchObject({ selesai: 0, penolakan: 1 });
  });

  it("grup + individu dijumlahkan dalam satu evaluasi", async () => {
    const a = await f.akun();
    await pesanan(f, a, "DITERIMA", dalam(5, 1));
    await codIndividu(a, "LUNAS", dalam(5, 2));
    expect(await evaluasi(a.id, 5)).toMatchObject({ jenis: "DIEVALUASI", lolos: true });
    expect(await kpi(a.id, 5)).toMatchObject({ pesanan_selesai: 2, pesanan_total: 2 });
  });
});
