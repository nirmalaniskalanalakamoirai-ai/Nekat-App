// Tes integrasi job pembayaran T-030 (J-12, J-13): PostgreSQL NYATA + XenditGateway → MOCK Xendit lokal.
// pg-boss diganti perekam `kirim` (antrean diuji terpisah di pembayaran.test.ts). Jalan bila
// DATABASE_URL_TEST diisi. SEMUA DATA FIKTIF; angka rupiah = data uji.
import { XenditGateway } from "@nekat/adapters";
import {
  buatRepoJobPembayaran,
  buatRepoKonfirmasi,
  catatPembatalanGagalDb,
  jadwalkanCekDb,
  type RepoJobPembayaran,
} from "@nekat/db";
import { LayananKonfirmasi } from "@nekat/domain";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  mulaiMockXendit,
  type MockXendit,
} from "../../../../packages/adapters/src/pembayaran/mock-xendit.test-util.js";
import {
  siapkanFixturPembayaran,
  type FixturPembayaran,
  type TagihanUji,
} from "../../../../packages/db/src/repo/fixture-pembayaran.test-util.js";
import { sapuCek } from "./jobs.js";
import { GalatRekonsiliasi, rekonsiliasiPembayaran } from "./rekonsiliasi.js";

const URL_ADMIN = process.env["DATABASE_URL_TEST"];

describe.skipIf(!URL_ADMIN)("job pembayaran worker (PostgreSQL nyata + mock Xendit)", () => {
  let fx: FixturPembayaran;
  let mock: MockXendit;
  let gateway: XenditGateway;
  let repo: RepoJobPembayaran;
  let konfirmasi: LayananKonfirmasi;
  const dikirim: string[] = [];
  const alert: string[] = [];
  const kirim = (id: string) => {
    dikirim.push(id);
    return Promise.resolve();
  };

  const bayarMenunggu = async (t: TagihanUji, n = 1) => {
    const pid = await fx.buatPembayaran(t, { n });
    const h = await gateway.buatPembayaran({
      pembayaranId: pid,
      invoiceId: t.invoiceId,
      jumlahRp: t.sisaBayarRp as never,
      metode: "QRIS",
      kanal: null,
      kedaluwarsaPada: new Date(Date.now() + 3_600_000),
      keterangan: "Tagihan NEKAT uji",
      namaVa: "PT Uji Merchant",
    });
    await fx.isiRef(pid, h.xenditRef);
    return { pid, ref: h.xenditRef };
  };
  const statusP = async (pid: string) =>
    (await fx.q(`SELECT status FROM pembayaran WHERE id = '${pid}'`))[0]?.["status"];

  const rekon = (jam: () => Date = () => new Date()) =>
    rekonsiliasiPembayaran({
      repo,
      gateway,
      jadwalkanCek: kirim,
      alert: (kode, ref) => alert.push(`${kode}:${ref}`),
      pemegang: "worker-uji",
      jam,
      tidur: () => Promise.resolve(),
    });

  beforeAll(async () => {
    fx = await siapkanFixturPembayaran(URL_ADMIN ?? "", "nekat_uji_jobbayar");
    mock = await mulaiMockXendit();
    gateway = new XenditGateway({
      mode: "test",
      ambilKunci: () => mock.kunci,
      kanalVa: ["BNI"],
      baseUrlUntukTes: mock.url,
      timeoutMs: { buat: 400, cek: 400, batal: 400 },
    });
    repo = buatRepoJobPembayaran(fx.db);
    konfirmasi = new LayananKonfirmasi({ repo: buatRepoKonfirmasi(fx.db), gateway });
  });

  afterAll(async () => {
    await mock.tutup();
    await fx.tutup();
  });

  beforeEach(() => {
    dikirim.length = 0;
    alert.length = 0;
    mock.bersihkanGangguan();
  });

  it("sapuan outbox cek → kirim J-13 sekali, TERKIRIM; dijadwalkan ulang → dibuka lagi", async () => {
    const t = await fx.buatTagihan();
    const { pid } = await bayarMenunggu(t);
    await jadwalkanCekDb(fx.db, pid, new Date());
    await jadwalkanCekDb(fx.db, pid, new Date()); // ganda → satu baris
    await fx.q(`INSERT INTO outbox (jenis, kunci_idempotensi, payload)
      VALUES ('CEK_PEMBAYARAN', 'cek:rusak', '{"pembayaranId":"bukan-uuid"}')`);
    // Jam DB vs jam proses bisa beda: pastikan baris rusak sudah jatuh tempo.
    await fx.q(`UPDATE outbox SET kirim_setelah = now() - interval '1 second'
      WHERE kunci_idempotensi = 'cek:rusak'`);
    expect(await sapuCek({ repo, kirim })).toEqual({ dikirim: 1, rusak: 1 });
    expect(dikirim).toEqual([pid]);
    expect(await sapuCek({ repo, kirim })).toEqual({ dikirim: 0, rusak: 0 });
    const [ob] = await fx.q(`SELECT status FROM outbox WHERE kunci_idempotensi = 'cek:${pid}'`);
    expect(ob?.["status"]).toBe("TERKIRIM");
    await jadwalkanCekDb(fx.db, pid, new Date());
    expect((await sapuCek({ repo, kirim })).dikirim).toBe(1);
  });

  it("job cek J-13: PAID setelah pembayaran KEDALUWARSA → LUNAS_TERLAMBAT + satu ledger; ulang = DUPLIKAT", async () => {
    const t = await fx.buatTagihan();
    const { pid } = await bayarMenunggu(t);
    await fx.q(`UPDATE pembayaran SET status = 'KEDALUWARSA' WHERE id = '${pid}'`);
    mock.bayar(pid);
    expect(await konfirmasi.cek(pid)).toEqual({ hasil: "TERLAMBAT", aksi: "TERLAMBAT" });
    expect(await konfirmasi.cek(pid)).toEqual({ hasil: "DUPLIKAT", aksi: "ABAIKAN" });
    const l = await fx.q(
      `SELECT count(*) AS n FROM ledger_saldo WHERE kunci_idempotensi = 'bayar_terlambat:${pid}'`,
    );
    expect(Number(l[0]?.["n"])).toBe(1);
    expect(await statusP(pid)).toBe("LUNAS_TERLAMBAT");
    // Galat gateway dilempar → pg-boss mengulang.
    mock.ganggu("ambil", { status: 503, kali: 1 });
    await expect(konfirmasi.cek(pid)).rejects.toMatchObject({ kode: "GATEWAY_5XX" });
  });

  it("rekonsiliasi: status tertinggal → J-13 (tanpa ubah status sendiri); lease → run ulang dilewati", async () => {
    // MENUNGGU lewat TTL, sebenarnya PAID di Xendit (webhook tidak datang, FP-08).
    const t1 = await fx.buatTagihan({ menitLalu: 90 });
    const a = await bayarMenunggu(t1);
    mock.bayar(a.pid);
    // MENUNGGU lewat TTL, EXPIRED di Xendit.
    const t2 = await fx.buatTagihan({ menitLalu: 90 });
    const b = await bayarMenunggu(t2);
    mock.kedaluwarsakan(b.pid);
    // MENUNGGU lewat TTL, Xendit masih menerima → alert.
    const t3 = await fx.buatTagihan({ menitLalu: 90 });
    const c = await bayarMenunggu(t3);
    // Sudah LUNAS_TERLAMBAT hari ini & PAID di Xendit → SAMA (tidak dicek ulang).
    const t4 = await fx.buatTagihan({ menitLalu: 90 });
    const d = await bayarMenunggu(t4);
    mock.bayar(d.pid);
    await konfirmasi.cek(d.pid);

    // Jam = besok siang supaya perubahan hari ini masuk jendela "kemarin WIB".
    const besok = () => new Date(Date.now() + 86_400_000);
    const h = await rekon(besok);
    expect(h).toMatchObject({ dilewati: false, galat: 0 });
    expect(dikirim).toEqual(expect.arrayContaining([a.pid, b.pid]));
    expect(dikirim).not.toContain(c.pid);
    expect(dikirim).not.toContain(d.pid);
    expect(alert).toContain(`REKON_MASIH_TERBUKA_LEWAT_TTL:${c.pid}`);
    // Rekonsiliasi tidak mengubah status sendiri.
    expect(await statusP(a.pid)).toBe("MENUNGGU");
    const tanggal = h.tanggal;
    const [rk] = await fx.q(
      `SELECT jumlah_beda, selesai_pada FROM rekonsiliasi_harian WHERE tanggal = '${tanggal}'`,
    );
    expect(Number(rk?.["jumlah_beda"])).toBeGreaterThanOrEqual(3);
    expect(rk?.["selesai_pada"]).not.toBeNull();
    const [jr] = await fx.q(`SELECT status FROM job_run WHERE kunci = 'rekon:${tanggal}'`);
    expect(jr?.["status"]).toBe("SELESAI");
    // missed:'once' + jadwal normal di hari yang sama → dilewati.
    expect(await rekon(besok)).toEqual({ dilewati: true, tanggal });

    // J-13 menyelesaikan: a → TERLAMBAT (lewat TTL), b → KEDALUWARSA.
    await konfirmasi.cek(a.pid);
    await konfirmasi.cek(b.pid);
    expect(await statusP(a.pid)).toBe("LUNAS_TERLAMBAT");
    expect(await statusP(b.pid)).toBe("KEDALUWARSA");
  });

  it("rekonsiliasi: GET gagal → job_run GAGAL + alert + lempar; run berikutnya bisa mengambil alih", async () => {
    const t = await fx.buatTagihan({ menitLalu: 90 });
    await bayarMenunggu(t);
    const lusa = () => new Date(Date.now() + 2 * 86_400_000);
    mock.ganggu("ambil", { status: 500, kali: 1000 });
    await expect(rekon(lusa)).rejects.toBeInstanceOf(GalatRekonsiliasi);
    expect(alert.some((x) => x.startsWith("REKON_GAGAL:"))).toBe(true);
    mock.bersihkanGangguan();
    const h = await rekon(lusa);
    expect(h.dilewati).toBe(false);
  });

  it("tagihan Xendit yang gagal dibatalkan: masih terbuka → ditutup; ternyata PAID → J-13 + tinjauan bila ref beda", async () => {
    const t = await fx.buatTagihan();
    const a = await bayarMenunggu(t, 1);
    await catatPembatalanGagalDb(fx.db, a.pid, a.ref, new Date());
    // Tagihan yatim kedua: PR dibuat dengan external_id lain lalu dibayar, ref tidak tercatat di baris.
    const t2 = await fx.buatTagihan();
    const b = await bayarMenunggu(t2, 1);
    const yatim = await gateway.buatPembayaran({
      pembayaranId: "0193a1b2-c3d4-7e5f-8a9b-0000000000cc",
      invoiceId: t2.invoiceId,
      jumlahRp: t2.sisaBayarRp as never,
      metode: "QRIS",
      kanal: null,
      kedaluwarsaPada: new Date(Date.now() + 3_600_000),
      keterangan: "uji",
      namaVa: "PT Uji Merchant",
    });
    // Arahkan reference_id tagihan yatim ke baris b agar cocok dengan pembayaranId outbox.
    const pr = mock.tagihan.get(yatim.xenditRef);
    if (!pr) throw new Error("pr hilang");
    pr.reference_id = b.pid;
    pr.status = "SUCCEEDED";
    await catatPembatalanGagalDb(fx.db, b.pid, yatim.xenditRef, new Date());

    const h = await rekon(() => new Date(Date.now() + 3 * 86_400_000));
    expect(h).toMatchObject({ dilewati: false, batalYatim: 1 });
    expect(mock.tagihan.get(a.ref)?.status).toBe("CANCELED");
    expect(dikirim).toContain(b.pid);
    expect(alert).toContain(`REKON_YATIM_TERBAYAR:${b.pid}`);
    // Dedup per tagihan Xendit (entitas = UUID di dalam pr-…), bukan per pembayaran.
    const [tj] = await fx.q(
      `SELECT jenis, data FROM antrean_tinjauan WHERE entitas_jenis = 'tagihan_xendit'
        AND entitas_id = '${yatim.xenditRef.slice(3)}'`,
    );
    expect(tj).toMatchObject({ jenis: "PEMBAYARAN_YATIM", data: { pembayaranId: b.pid } });
    const ob = await fx.q(
      `SELECT status FROM outbox WHERE jenis = 'BATAL_PEMBAYARAN_XENDIT' ORDER BY dibuat_pada`,
    );
    expect(ob.map((x) => x["status"])).toEqual(["TERKIRIM", "TERKIRIM"]);
  });

  it("tenggat waktu rekonsiliasi habis → berhenti, terpotong, tanpa GET", async () => {
    const t = await fx.buatTagihan({ menitLalu: 90 });
    await bayarMenunggu(t);
    const getSebelum = mock.permintaan.length;
    const h = await rekonsiliasiPembayaran({
      repo,
      gateway,
      jadwalkanCek: kirim,
      alert: (kode, ref) => alert.push(`${kode}:${ref}`),
      pemegang: "worker-uji",
      jam: () => new Date(Date.now() + 5 * 86_400_000),
      tidur: () => Promise.resolve(),
      anggaranDetik: 0,
    });
    expect(h).toMatchObject({ dilewati: false, dicek: 0, ringkasan: { terpotong: true } });
    expect(mock.permintaan.length).toBe(getSebelum);
  });

  it("tagihan yatim terbayar untuk baris tanpa xendit_ref (refDb NULL) → tetap tinjauan", async () => {
    const t = await fx.buatTagihan();
    const pid = await fx.buatPembayaran(t);
    const h = await gateway.buatPembayaran({
      pembayaranId: pid,
      invoiceId: t.invoiceId,
      jumlahRp: t.sisaBayarRp as never,
      metode: "QRIS",
      kanal: null,
      kedaluwarsaPada: new Date(Date.now() + 3_600_000),
      keterangan: "uji",
      namaVa: "PT Uji Merchant",
    });
    mock.bayar(pid);
    await catatPembatalanGagalDb(fx.db, pid, h.xenditRef, new Date(Date.now() - 1000));
    await rekon(() => new Date(Date.now() + 4 * 86_400_000));
    expect(dikirim).toContain(pid);
    const [tj] = await fx.q(
      `SELECT data FROM antrean_tinjauan WHERE entitas_jenis = 'tagihan_xendit'
        AND entitas_id = '${h.xenditRef.slice(3)}'`,
    );
    expect(tj?.["data"]).toMatchObject({ pembayaranId: pid, refDb: null });
  });
  it("outbox tutup tanpa xendit_ref (T-033a R1): cari reference_id → tutup; pencarian tak tersedia → diulang", async () => {
    const t = await fx.buatTagihan();
    const pid = await fx.buatPembayaran(t);
    // Tagihan Xendit tercipta (mis. respons buat hilang) tetapi ref tidak tercatat di baris.
    const h = await gateway.buatPembayaran({
      pembayaranId: pid,
      invoiceId: t.invoiceId,
      jumlahRp: t.sisaBayarRp as never,
      metode: "QRIS",
      kanal: null,
      kedaluwarsaPada: new Date(Date.now() + 3_600_000),
      keterangan: "uji",
      namaVa: "PT Uji Merchant",
    });
    const kunci = `batal-xendit:${pid}:tanpa-ref`;
    const tulis = () =>
      fx.q(`INSERT INTO outbox (jenis, kunci_idempotensi, payload, kirim_setelah)
            VALUES ('BATAL_PEMBAYARAN_XENDIT', '${kunci}',
                    '{"pembayaranId":"${pid}","xenditRef":null,"alasan":"TTL_TANPA_REF"}',
                    now() - interval '1 second')
            ON CONFLICT (kunci_idempotensi) DO UPDATE
               SET status = 'MENUNGGU', kirim_setelah = EXCLUDED.kirim_setelah`);
    await tulis();
    mock.tanpaPencarian(true);
    try {
      await rekon(() => new Date(Date.now() + 6 * 86_400_000));
    } finally {
      mock.tanpaPencarian(false);
    }
    const [o1] = await fx.q(
      `SELECT status, galat_terakhir FROM outbox WHERE kunci_idempotensi = '${kunci}'`,
    );
    expect(o1).toMatchObject({ status: "MENUNGGU", galat_terakhir: "TIDAK_DIKETAHUI" });
    expect(mock.tagihan.get(h.xenditRef)?.status).not.toBe("CANCELED");
    await tulis();
    await rekon(() => new Date(Date.now() + 7 * 86_400_000));
    expect(mock.tagihan.get(h.xenditRef)?.status).toBe("CANCELED");
    const [o2] = await fx.q(`SELECT status FROM outbox WHERE kunci_idempotensi = '${kunci}'`);
    expect(o2?.["status"]).toBe("TERKIRIM");
  });
});
