// Tes integrasi COD (T-034, migrasi 0021) terhadap PostgreSQL NYATA:
// - migrasi: nilai KPI bawaan = usulan keputusan §2, batas Rp500.000 + pagar DB, izin per tindakan;
// - status_cod: tidak ada perubahan tanpa log_status_cod (trigger tertunda), hitungan hanya +1/0, jejak cabut
//   tidak bisa dihapus, log & versi KPI append-only, evaluasi unik per (akun, minggu);
// - cek kelayakan di dalam transaksi (K-31, P-18, K-59, akun beku, konfigurasi kosong → gagal tertutup);
// - cabut manual: alasan wajib, kunci optimistik, paralel → satu efek, log_admin + log_audit;
// - urutan kunci: cek kelayakan (FOR SHARE) vs cabut (FOR UPDATE) saling menunggu → hasil konsisten;
// - nilai KPI: versi baru append-only, konflik versi, `ambangBerlakuPada` (port T-042).
// Jalan bila DATABASE_URL_TEST diisi. SEMUA DATA FIKTIF; rupiah = angka keputusan §2 / data uji.
import { AMBANG_KPI_COD_KEPUTUSAN } from "@nekat/domain";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "./koneksi.js";
import { GalatRepoAdmin } from "./repo/admin-katalog.js";
import {
  buatRepoAdminCod,
  buatRepoCodPembeli,
  cekKelayakanCodDalamTx,
  type MasukanCekCodTx,
} from "./repo/cod.js";
import { buatFixturPesanan, type FixturPesanan } from "./repo/fixture-pesanan.test-util.js";

const URL_ADMIN = process.env["DATABASE_URL_TEST"];

async function gagal(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
  return "TIDAK GAGAL";
}

describe.skipIf(!URL_ADMIN)("COD T-034 (PostgreSQL nyata)", () => {
  let f: FixturPesanan;
  let db: Db;
  let adminId = "";
  let admin2 = "";
  let ambangBawaan = "";
  const repo = () => buatRepoAdminCod(db);
  const log = (alasan: string, a = adminId) => ({
    adminId: a,
    izinKode: "cod.cabut",
    ipHmac: null,
    alasan,
  });
  const versi = async (akun: string) => {
    const v = (
      await f.q(`SELECT versi::text AS v FROM status_cod WHERE akun_id = $1`, [akun])
    )[0]?.["v"];
    return typeof v === "string" ? v : "0";
  };

  /** Satu transaksi pada koneksi khusus (gagal → ROLLBACK, koneksi tidak tertinggal dalam keadaan gagal). */
  async function tx(isi: string): Promise<void> {
    const c = await db.$client.connect();
    try {
      await c.query("BEGIN");
      await c.query(isi);
      await c.query("COMMIT");
    } catch (e) {
      await c.query("ROLLBACK");
      throw e;
    } finally {
      c.release();
    }
  }
  const logEval = (
    a: string,
    aSeb: boolean,
    aSes: boolean,
    mSeb: number,
    mSes: number,
    minggu: string,
  ) =>
    `INSERT INTO log_status_cod (akun_id, jenis, aktif_sebelum, aktif_sesudah, minggu_sebelum, minggu_sesudah, minggu_mulai, ambang_id)
     VALUES ('${a}', 'EVALUASI_MINGGUAN', ${String(aSeb)}, ${String(aSes)}, ${String(mSeb)}, ${String(mSes)}, '${minggu}', '${ambangBawaan}');`;

  /** Akun LAYAK seperti job T-042: baris netral, lalu per minggu log → UPDATE (tiga langkah). */
  async function akunLayak(): Promise<string> {
    const a = (await f.akun()).id;
    await tx(`INSERT INTO status_cod (akun_id) VALUES ('${a}');
      ${logEval(a, false, false, 0, 1, "2026-11-23")}
      UPDATE status_cod SET minggu_lolos_berturut = 1 WHERE akun_id = '${a}';
      ${logEval(a, false, false, 1, 2, "2026-11-30")}
      UPDATE status_cod SET minggu_lolos_berturut = 2 WHERE akun_id = '${a}';
      ${logEval(a, false, true, 2, 3, "2026-12-07")}
      UPDATE status_cod SET minggu_lolos_berturut = 3, aktif = true WHERE akun_id = '${a}';`);
    return a;
  }

  const cek = (m: Partial<MasukanCekCodTx> & { akunId: string }) =>
    db.transaction((tx) =>
      cekKelayakanCodDalamTx(tx, {
        jenisPesanan: "INDIVIDU",
        totalSebelumSaldoRp: 100_000,
        caraKirim: "ANTAR_RUMAH",
        ...m,
      }),
    );

  beforeAll(async () => {
    f = await buatFixturPesanan(URL_ADMIN ?? "", "cod");
    db = f.db;
    adminId = await f.satu(
      "INSERT INTO admin (nama, nomor_hp_e164) VALUES ('Admin COD', '+6281300003401') RETURNING id",
    );
    admin2 = await f.satu(
      "INSERT INTO admin (nama, nomor_hp_e164) VALUES ('Admin COD 2', '+6281300003402') RETURNING id",
    );
    ambangBawaan = await f.satu(`SELECT id FROM ambang_kpi_cod WHERE sumber = 'BAWAAN_KEPUTUSAN'`);
  }, 60_000);

  afterAll(async () => {
    await f.tutup();
  });

  describe("migrasi 0021", () => {
    it("versi KPI bawaan = usulan keputusan §2; batas = Rp500.000; izin cod.* untuk owner & admin", async () => {
      const p = await repo().panelAmbang();
      expect(p.berlaku).toMatchObject({
        id: ambangBawaan,
        sumber: "BAWAAN_KEPUTUSAN",
        ...AMBANG_KPI_COD_KEPUTUSAN,
        dibuatOlehNama: null,
      });
      expect(p.batasRp).toBe(500_000);
      const izin = await f.q(
        `SELECT peran_kode, izin_kode FROM peran_izin
          WHERE izin_kode IN ('cod.lihat', 'cod.cabut', 'cod.ambang_ubah') ORDER BY 1, 2`,
      );
      expect(izin.map((r) => `${String(r["peran_kode"])}:${String(r["izin_kode"])}`)).toEqual([
        // CD-01 (migrasi 0026): nilai KPI COD hanya owner. T-072 AG-01: operasional_senior = izin admin,
        // cs hanya lihat.
        "admin:cod.cabut",
        "admin:cod.lihat",
        "cs:cod.lihat",
        "operasional_senior:cod.cabut",
        "operasional_senior:cod.lihat",
        "owner:cod.ambang_ubah",
        "owner:cod.cabut",
        "owner:cod.lihat",
      ]);
    });

    it("pagar batas: > 500.000, pecahan, teks → ditolak DB; NULL boleh (COD mati)", async () => {
      for (const v of [500_001, 1.5, "500000", 0]) {
        expect(await gagal(f.setKonfig("cod.batas_per_pesanan_rp", v))).toMatch(/1\.\.500000/);
      }
      await f.setKonfig("cod.batas_per_pesanan_rp", null);
      expect((await repo().panelAmbang()).batasRp).toBeNull();
      await f.setKonfig("cod.batas_per_pesanan_rp", 500_000);
    });

    it("status_cod: perubahan tanpa log ditolak; baris baru hanya netral; hapus ditolak", async () => {
      const a = (await f.akun()).id;
      await f.q(`INSERT INTO status_cod (akun_id) VALUES ($1)`, [a]);
      expect(
        await gagal(f.q(`UPDATE status_cod SET minggu_lolos_berturut = 1 WHERE akun_id = $1`, [a])),
      ).toMatch(/status_cod_wajib_log/);
      expect(await gagal(f.q(`DELETE FROM status_cod WHERE akun_id = $1`, [a]))).toMatch(
        /append-only/,
      );
      // Bypass: sisip langsung aktif/99 minggu + log palsu di transaksi yang sama → ditolak (hanya netral).
      const b = (await f.akun()).id;
      expect(
        await gagal(
          tx(`${logEval(b, false, true, 98, 99, "2026-11-23")}
            INSERT INTO status_cod (akun_id, minggu_lolos_berturut, aktif) VALUES ('${b}', 99, true);`),
        ),
      ).toMatch(/hanya boleh netral/);
      expect(
        await gagal(
          tx(`INSERT INTO status_cod (akun_id, dicabut_manual_pada, dicabut_oleh, alasan_cabut)
              VALUES ('${b}', now(), '${adminId}', 'jejak palsu');`),
        ),
      ).toMatch(/hanya boleh netral/);
      // Log yang tidak cocok (nilai sesudah beda) juga ditolak.
      expect(
        await gagal(
          tx(`${logEval(a, false, false, 0, 1, "2026-11-23")}
            UPDATE status_cod SET minggu_lolos_berturut = 0, aktif = false, dicabut_manual_pada = now(),
              dicabut_oleh = '${adminId}', alasan_cabut = 'uji' WHERE akun_id = '${a}';`),
        ),
      ).toMatch(/status_cod_wajib_log/);
    });

    it("bypass: txid/id/dibuat_pada log tidak bisa dipalsukan; log transaksi lain tidak bisa dipakai", async () => {
      const a = (await f.akun()).id;
      await f.q(`INSERT INTO status_cod (akun_id) VALUES ($1)`, [a]);
      // Log ditanam di transaksi lain dengan txid tebakan "masa depan", id besar, dan waktu lama.
      const r = await f.q(
        `INSERT INTO log_status_cod (id, akun_id, jenis, aktif_sebelum, aktif_sesudah, minggu_sebelum, minggu_sesudah, minggu_mulai, ambang_id, txid, dibuat_pada)
         VALUES (900000000000, $1, 'EVALUASI_MINGGUAN', false, false, 0, 1, '2026-11-23', $2, txid_current() + 1, '2000-01-01')
         RETURNING id::text AS id, txid::text AS txid, dibuat_pada, txid_current()::text AS kini`,
        [a, ambangBawaan],
      );
      const b = r[0] ?? {};
      expect(b["id"]).not.toBe("900000000000");
      expect(b["txid"]).toBe(b["kini"]);
      expect((b["dibuat_pada"] as Date).getFullYear()).toBeGreaterThan(2000);
      expect(
        await gagal(f.q(`UPDATE status_cod SET minggu_lolos_berturut = 1 WHERE akun_id = $1`, [a])),
      ).toMatch(/status_cod_wajib_log/);
    });

    it("bypass: satu log tidak menutupi beberapa langkah; log tidak bisa dipakai dua kali", async () => {
      const a = (await f.akun()).id;
      await f.q(`INSERT INTO status_cod (akun_id) VALUES ($1)`, [a]);
      // 0→1→2→3 dengan satu log 2→3 saja.
      expect(
        await gagal(
          tx(`${logEval(a, false, true, 2, 3, "2026-12-07")}
            UPDATE status_cod SET minggu_lolos_berturut = 1 WHERE akun_id = '${a}';
            UPDATE status_cod SET minggu_lolos_berturut = 2 WHERE akun_id = '${a}';
            UPDATE status_cod SET minggu_lolos_berturut = 3, aktif = true WHERE akun_id = '${a}';`),
        ),
      ).toMatch(/status_cod_wajib_log/);
      // Satu log 0→1 dipakai untuk 0→1, reset ke 0, lalu 0→1 lagi → langkah kedua & ketiga ditolak.
      expect(
        await gagal(
          tx(`${logEval(a, false, false, 0, 1, "2026-11-23")}
            UPDATE status_cod SET minggu_lolos_berturut = 1 WHERE akun_id = '${a}';
            UPDATE status_cod SET minggu_lolos_berturut = 0 WHERE akun_id = '${a}';`),
        ),
      ).toMatch(/status_cod_wajib_log/);
      expect(
        await f.q(`SELECT minggu_lolos_berturut, aktif FROM status_cod WHERE akun_id = $1`, [a]),
      ).toEqual([{ minggu_lolos_berturut: 0, aktif: false }]);
      // Jalur sah (log per langkah) tetap berhasil.
      await tx(`${logEval(a, false, false, 0, 1, "2026-11-23")}
        UPDATE status_cod SET minggu_lolos_berturut = 1 WHERE akun_id = '${a}';`);
    });

    it("bypass: jenis log salah & jejak cabut ditulis ulang → ditolak", async () => {
      const a = await akunLayak();
      // Log EVALUASI (gagal → 0) tidak boleh dipakai untuk pencabutan manual.
      expect(
        await gagal(
          tx(`${logEval(a, true, false, 3, 0, "2026-12-14")}
            UPDATE status_cod SET aktif = false, minggu_lolos_berturut = 0, dicabut_manual_pada = now(),
              dicabut_oleh = '${adminId}', alasan_cabut = 'cabut palsu' WHERE akun_id = '${a}';`),
        ),
      ).toMatch(/status_cod_wajib_log/);
      const cabutLog = (alasan: string) =>
        `INSERT INTO log_status_cod (akun_id, jenis, aktif_sebelum, aktif_sesudah, minggu_sebelum, minggu_sesudah, admin_id, alasan)
         VALUES ('${a}', 'CABUT_MANUAL', true, false, 3, 0, '${adminId}', '${alasan}');`;
      // Log CABUT_MANUAL tidak boleh dipakai untuk perubahan tanpa pencabutan.
      expect(
        await gagal(
          tx(`${cabutLog("tanpa jejak")}
            UPDATE status_cod SET aktif = false, minggu_lolos_berturut = 0 WHERE akun_id = '${a}';`),
        ),
      ).toMatch(/status_cod_wajib_log/);
      // Alasan log beda dengan alasan di status → ditolak.
      expect(
        await gagal(
          tx(`${cabutLog("alasan log")}
            UPDATE status_cod SET aktif = false, minggu_lolos_berturut = 0, dicabut_manual_pada = now(),
              dicabut_oleh = '${adminId}', alasan_cabut = 'alasan lain' WHERE akun_id = '${a}';`),
        ),
      ).toMatch(/status_cod_wajib_log/);
      await repo().cabut({ akunId: a, versiSebelum: await versi(a), log: log("alasan asli") });
      // Menulis ulang alasan / pelaku tanpa pencabutan baru → ditolak.
      for (const set of [`alasan_cabut = 'alasan diganti'`, `dicabut_oleh = '${admin2}'`]) {
        expect(await gagal(f.q(`UPDATE status_cod SET ${set} WHERE akun_id = $1`, [a]))).toMatch(
          /hanya berubah lewat pencabutan baru/,
        );
      }
      expect(
        await f.q(`SELECT alasan_cabut, dicabut_oleh FROM status_cod WHERE akun_id = $1`, [a]),
      ).toEqual([{ alasan_cabut: "alasan asli", dicabut_oleh: adminId }]);
    });

    it("hitungan hanya +1 atau 0; jejak cabut tidak bisa dihapus; cabut wajib nonaktif", async () => {
      const a = await akunLayak();
      expect(
        await gagal(f.q(`UPDATE status_cod SET minggu_lolos_berturut = 5 WHERE akun_id = $1`, [a])),
      ).toMatch(/hanya boleh \+1/);
      expect(
        await gagal(
          f.q(
            `UPDATE status_cod SET dicabut_manual_pada = now(), dicabut_oleh = $2, alasan_cabut = 'x yz' WHERE akun_id = $1`,
            [a, adminId],
          ),
        ),
      ).toMatch(/wajib menonaktifkan/);
      await repo().cabut({ akunId: a, versiSebelum: await versi(a), log: log("uji jejak") });
      expect(
        await gagal(
          f.q(
            `UPDATE status_cod SET dicabut_manual_pada = NULL, dicabut_oleh = NULL, alasan_cabut = NULL WHERE akun_id = $1`,
            [a],
          ),
        ),
      ).toMatch(/tidak boleh dihapus/);
    });

    it("log_status_cod & ambang_kpi_cod append-only; evaluasi unik per (akun, minggu); versi admin wajib lengkap & beralasan", async () => {
      const a = await akunLayak();
      expect(
        await gagal(f.q(`UPDATE log_status_cod SET alasan = 'x' WHERE akun_id = $1`, [a])),
      ).toMatch(/append-only/);
      expect(await gagal(f.q(`DELETE FROM log_status_cod WHERE akun_id = $1`, [a]))).toMatch(
        /append-only/,
      );
      expect(await gagal(f.q(`TRUNCATE log_status_cod`))).toMatch(/append-only/);
      expect(
        await gagal(
          f.q(
            `INSERT INTO log_status_cod (akun_id, jenis, aktif_sebelum, aktif_sesudah, minggu_sebelum, minggu_sesudah, minggu_mulai, ambang_id)
             VALUES ($1, 'EVALUASI_MINGGUAN', true, true, 3, 4, '2026-11-23', $2)`,
            [a, ambangBawaan],
          ),
        ),
      ).toMatch(/log_status_cod_evaluasi_uk/);
      expect(
        await gagal(
          f.q(`UPDATE ambang_kpi_cod SET maks_penolakan = 9 WHERE id = $1`, [ambangBawaan]),
        ),
      ).toMatch(/append-only/);
      expect(
        await gagal(
          f.q(
            `INSERT INTO ambang_kpi_cod (min_pesanan_selesai, min_sukses_persen, maks_penolakan, maks_batal_setelah_kirim, berlaku_mulai, dibuat_oleh)
             VALUES (1, 90, 0, 0, now(), $1)`,
            [adminId],
          ),
        ),
      ).toMatch(/ambang_cod_alasan_admin/);
      expect(
        await gagal(
          f.q(
            `INSERT INTO ambang_kpi_cod (min_pesanan_selesai, berlaku_mulai, dibuat_oleh, alasan)
             VALUES (1, now(), $1, 'tidak lengkap')`,
            [adminId],
          ),
        ),
      ).toMatch(/ambang_cod_lengkap/);
      expect(
        await gagal(
          f.q(
            `INSERT INTO ambang_kpi_cod (min_pesanan_selesai, min_sukses_persen, maks_penolakan, maks_batal_setelah_kirim, berlaku_mulai, alasan)
             VALUES (1, 90, 0, 0, now(), 'tanpa admin')`,
          ),
        ),
      ).toMatch(/ambang_cod_sumber_pembuat/);
    });
  });

  describe("cek kelayakan di dalam transaksi", () => {
    it("K-31 grup, belum layak, P-18 batas tepat/lebih, K-59 drop point, akun beku, konfigurasi kosong", async () => {
      const biasa = (await f.akun()).id;
      const layak = await akunLayak();
      expect(await cek({ akunId: layak, jenisPesanan: "GRUP" })).toMatchObject({
        boleh: false,
        kode: "COD_TIDAK_UNTUK_GRUP",
      });
      expect(await cek({ akunId: biasa })).toMatchObject({ boleh: false, kode: "COD_TIDAK_LAYAK" });
      expect(await cek({ akunId: layak, totalSebelumSaldoRp: 500_000 })).toEqual({
        boleh: true,
        batasRp: 500_000,
      });
      expect(await cek({ akunId: layak, totalSebelumSaldoRp: 500_001 })).toEqual({
        boleh: false,
        kode: "COD_MELEBIHI_BATAS",
        batasRp: 500_000,
      });
      expect(await cek({ akunId: layak, caraKirim: "DROP_POINT" })).toMatchObject({
        kode: "COD_HANYA_ANTAR_RUMAH",
      });
      await f.q(`DELETE FROM konfigurasi WHERE kunci = 'cod.batas_per_pesanan_rp'`);
      expect(await cek({ akunId: layak })).toMatchObject({ kode: "COD_BELUM_DIKONFIGURASI" });
      expect(await buatRepoCodPembeli(db).statusSaya(layak)).toEqual({
        tersedia: false,
        batasRp: null,
      });
      await f.setKonfig("cod.batas_per_pesanan_rp", 500_000);
      expect(await buatRepoCodPembeli(db).statusSaya(layak)).toEqual({
        tersedia: true,
        batasRp: 500_000,
      });
      expect(await buatRepoCodPembeli(db).statusSaya(biasa)).toEqual({
        tersedia: false,
        batasRp: null,
      });
      await f.q(`UPDATE akun SET status = 'DIBEKUKAN', dibekukan_alasan = 'uji' WHERE id = $1`, [
        layak,
      ]);
      expect(await cek({ akunId: layak })).toMatchObject({ kode: "AKUN_DIBEKUKAN" });
      expect((await buatRepoCodPembeli(db).statusSaya(layak)).tersedia).toBe(false);
    });

    it("urutan kunci: cabut menunggu transaksi penerbitan yang sedang memegang status_cod FOR SHARE", async () => {
      const a = await akunLayak();
      const v = await versi(a);
      let lepas: () => void = () => undefined;
      const tahan = new Promise<void>((r) => {
        lepas = r;
      });
      let hasilCek: unknown = null;
      const penerbitan = db.transaction(async (tx) => {
        hasilCek = await cekKelayakanCodDalamTx(tx, {
          akunId: a,
          jenisPesanan: "INDIVIDU",
          totalSebelumSaldoRp: 1_000,
          caraKirim: "ANTAR_RUMAH",
        });
        await tahan;
      });
      // Pastikan cek sudah memegang kunci sebelum cabut dimulai.
      for (let i = 0; i < 50 && hasilCek === null; i++) await new Promise((r) => setTimeout(r, 10));
      expect(hasilCek).toMatchObject({ boleh: true });
      let cabutSelesai = false;
      const cabut = repo()
        .cabut({ akunId: a, versiSebelum: v, log: log("dugaan penyalahgunaan") })
        .then((h) => {
          cabutSelesai = true;
          return h;
        });
      await new Promise((r) => setTimeout(r, 150));
      expect(cabutSelesai).toBe(false); // masih menunggu FOR SHARE dilepas
      lepas();
      await penerbitan;
      expect(await cabut).toMatchObject({ aktif: false, mingguLolosBerturut: 0 });
      // Penerbitan berikutnya melihat pencabutan yang sudah COMMIT.
      expect(await cek({ akunId: a })).toMatchObject({ kode: "COD_TIDAK_LAYAK" });
    });
  });

  describe("cabut manual", () => {
    it("TC-COD-08: alasan wajib; versi lama → KONFLIK; tidak ada yang dicabut → DITOLAK; akun tak ada → TIDAK_ADA", async () => {
      const a = await akunLayak();
      const v = await versi(a);
      expect(await gagal(repo().cabut({ akunId: a, versiSebelum: v, log: log("  ") }))).toMatch(
        /Alasan/,
      );
      expect(
        await gagal(repo().cabut({ akunId: a, versiSebelum: "999", log: log("uji") })),
      ).toMatch(/KONFLIK/);
      const biasa = (await f.akun()).id;
      const e = await repo()
        .cabut({ akunId: biasa, versiSebelum: "0", log: log("uji tanpa status") })
        .catch((x: unknown) => x);
      expect(e).toBeInstanceOf(GalatRepoAdmin);
      expect((e as GalatRepoAdmin).kode).toBe("DITOLAK");
      const t = await repo()
        .cabut({
          akunId: "0190f1a2-0000-7000-8000-00000000dead",
          versiSebelum: "0",
          log: log("uji"),
        })
        .catch((x: unknown) => x);
      expect((t as GalatRepoAdmin).kode).toBe("TIDAK_ADA");
      // Tidak ada efek dari percobaan gagal.
      expect(await versi(a)).toBe(v);
    });

    it("berhasil: nonaktif + hitungan 0 + jejak; log_status_cod, log_admin, log_audit; detail memuat riwayat", async () => {
      const a = await akunLayak();
      const h = await repo().cabut({
        akunId: a,
        versiSebelum: await versi(a),
        log: log("  Penolakan berulang  "),
      });
      expect(h).toMatchObject({ aktif: false, mingguLolosBerturut: 0 });
      const s = (
        await f.q(
          `SELECT aktif, minggu_lolos_berturut, dicabut_oleh, alasan_cabut FROM status_cod WHERE akun_id = $1`,
          [a],
        )
      )[0];
      expect(s).toMatchObject({
        aktif: false,
        minggu_lolos_berturut: 0,
        dicabut_oleh: adminId,
        alasan_cabut: "Penolakan berulang",
      });
      const la = await f.q(
        `SELECT izin_kode, sebelum, sesudah, alasan FROM log_admin WHERE entitas_jenis = 'status_cod' AND entitas_id = $1`,
        [a],
      );
      expect(la).toEqual([
        {
          izin_kode: "cod.cabut",
          sebelum: { aktif: true, mingguLolosBerturut: 3 },
          sesudah: { aktif: false, mingguLolosBerturut: 0 },
          alasan: "Penolakan berulang",
        },
      ]);
      expect(
        await f.q(`SELECT jenis FROM log_audit WHERE ref_jenis = 'akun' AND ref_id = $1`, [a]),
      ).toEqual([{ jenis: "COD_DICABUT_MANUAL" }]);
      const d = await repo().detail(a, { pii: true });
      expect(d).toMatchObject({
        kategori: "DICABUT_MANUAL",
        alasanCabut: "Penolakan berulang",
        dicabutOlehNama: "Admin COD",
      });
      expect(d?.hpSamar).toMatch(/^\+62\d{3}\*+\d{3}$/);
      expect(d?.log[0]).toMatchObject({
        jenis: "CABUT_MANUAL",
        aktifSebelum: true,
        aktifSesudah: false,
        adminNama: "Admin COD",
      });
      expect(d?.log).toHaveLength(4);
      expect((await repo().detail(a, { pii: false }))?.hpSamar).toBeNull();
    });

    it("dua admin paralel dengan versi sama → tepat satu berhasil, satu KONFLIK", async () => {
      const a = await akunLayak();
      const v = await versi(a);
      const hasil = await Promise.allSettled([
        repo().cabut({ akunId: a, versiSebelum: v, log: log("paralel satu") }),
        repo().cabut({ akunId: a, versiSebelum: v, log: log("paralel dua", admin2) }),
      ]);
      expect(hasil.filter((h) => h.status === "fulfilled")).toHaveLength(1);
      const tolak = hasil.find((h) => h.status === "rejected");
      expect((tolak?.reason as GalatRepoAdmin).kode).toBe("KONFLIK");
      expect(
        await f.q(
          `SELECT count(*)::int AS n FROM log_status_cod WHERE akun_id = $1 AND jenis = 'CABUT_MANUAL'`,
          [a],
        ),
      ).toEqual([{ n: 1 }]);
    });

    it("daftar per kategori & cari HP", async () => {
      const a = await akunLayak();
      const hp = String(
        (await f.q(`SELECT nomor_hp_e164 FROM akun WHERE id = $1`, [a]))[0]?.["nomor_hp_e164"],
      );
      const layak = await repo().daftar({ kategori: "LAYAK" }, 1, 100, { pii: false });
      expect(layak.isi.some((b) => b.akunId === a && b.kategori === "LAYAK")).toBe(true);
      expect(layak.isi.every((b) => b.aktif && b.hpSamar === null)).toBe(true);
      const cari = await repo().daftar({ hp }, 1, 10, { pii: true });
      expect(cari.total).toBe(1);
      expect(cari.isi[0]).toMatchObject({ akunId: a, mingguLolosBerturut: 3 });
      const baru = await f.akun();
      const tanpaStatus = await repo().daftar({ hp: baru.nomor }, 1, 10, { pii: true });
      expect(tanpaStatus.isi[0]).toMatchObject({
        akunId: baru.id,
        kategori: "BELUM_LAYAK",
        versi: "0",
      });
    });
  });

  describe("nilai KPI COD", () => {
    const nilai = {
      minPesananSelesai: 3,
      minSuksesBp: 9_050,
      maksPenolakan: 1,
      maksBatalSetelahKirim: 0,
    };

    it("TC-COD-10: versi baru append-only; versi lama → KONFLIK; paralel → satu; berlakuPada memilih versi", async () => {
      const awal = await repo().panelAmbang();
      const sebelumSimpan = new Date();
      expect(
        await gagal(
          repo().simpanAmbang({
            nilai,
            versiSebelumId: "0190f1a2-0000-7000-8000-00000000dead",
            log: { ...log("uji ubah"), izinKode: "cod.ambang_ubah" },
          }),
        ),
      ).toMatch(/KONFLIK/);
      expect(
        await gagal(
          repo().simpanAmbang({
            nilai: { ...nilai, minSuksesBp: 10_001 },
            versiSebelumId: awal.berlaku?.id ?? null,
            log: { ...log("uji ubah"), izinKode: "cod.ambang_ubah" },
          }),
        ),
      ).toMatch(/tidak valid/);
      const hasil = await Promise.allSettled([
        repo().simpanAmbang({
          nilai,
          versiSebelumId: awal.berlaku?.id ?? null,
          log: { ...log("hasil rapat pilot"), izinKode: "cod.ambang_ubah" },
        }),
        repo().simpanAmbang({
          nilai: { ...nilai, minPesananSelesai: 4 },
          versiSebelumId: awal.berlaku?.id ?? null,
          log: { ...log("hasil rapat pilot 2", admin2), izinKode: "cod.ambang_ubah" },
        }),
      ]);
      expect(hasil.filter((h) => h.status === "fulfilled")).toHaveLength(1);
      const p = await repo().panelAmbang();
      expect(p.riwayat).toHaveLength(2);
      expect(p.berlaku?.sumber).toBe("ADMIN");
      expect(p.berlaku?.alasan).toMatch(/hasil rapat pilot/);
      expect(p.berlaku?.minSuksesBp).toBe(9_050);
      expect(p.riwayat[1]?.id).toBe(awal.berlaku?.id);
      // Port T-042: sebelum simpan → bawaan; sekarang → versi baru.
      expect((await repo().ambangBerlakuPada(sebelumSimpan))?.id).toBe(awal.berlaku?.id);
      expect((await repo().ambangBerlakuPada(new Date()))?.id).toBe(p.berlaku?.id);
      expect(await repo().ambangBerlakuPada(new Date("2026-01-01T00:00:00Z"))).toBeNull();
      const la = await f.q(
        `SELECT sebelum, sesudah, alasan FROM log_admin WHERE entitas_jenis = 'ambang_kpi_cod'`,
      );
      expect(la).toHaveLength(1);
      expect(la[0]?.["sebelum"]).toMatchObject({
        id: awal.berlaku?.id,
        ...AMBANG_KPI_COD_KEPUTUSAN,
      });
      // numeric(5,2) tersimpan tepat.
      expect(
        await f.q(`SELECT min_sukses_persen::text AS p FROM ambang_kpi_cod WHERE id = $1`, [
          p.berlaku?.id,
        ]),
      ).toEqual([{ p: "90.50" }]);
    });
  });

  describe("T-072 K-53 blokir COD (migrasi 0033)", () => {
    const logB = (alasan: string) => ({ ...log(alasan), izinKode: "cod.blokir" });

    it("blokir akun LAYAK: ikut dicabut (hitungan 0), log CABUT_MANUAL + BLOKIR, log_admin & log_audit; kelayakan ditolak", async () => {
      const a = await akunLayak();
      const v = await versi(a);
      const h = await repo().ubahBlokir({
        akunId: a,
        versiSebelum: v,
        blokir: true,
        log: logB("penipuan berulang"),
      });
      expect(h).toMatchObject({ aktif: false, mingguLolosBerturut: 0, blokirCod: true });
      const d = await repo().detail(a, { pii: false });
      expect(d).toMatchObject({
        kategori: "DIBLOKIR",
        blokirCod: true,
        alasanBlokir: "penipuan berulang",
        blokirOlehNama: "Admin COD",
        alasanCabut: "penipuan berulang",
      });
      expect(d?.log.slice(0, 2).map((l) => l.jenis)).toEqual(["BLOKIR", "CABUT_MANUAL"]);
      const la = await f.q(
        `SELECT izin_kode, sebelum, sesudah FROM log_admin WHERE entitas_id = $1 AND izin_kode = 'cod.blokir'`,
        [a],
      );
      expect(la).toEqual([
        {
          izin_kode: "cod.blokir",
          sebelum: { aktif: true, mingguLolosBerturut: 3, blokirCod: false },
          sesudah: { aktif: false, mingguLolosBerturut: 0, blokirCod: true },
        },
      ]);
      expect(
        await f.q(`SELECT jenis FROM log_audit WHERE ref_id = $1 AND jenis LIKE 'COD_%BLOKIR%'`, [
          a,
        ]),
      ).toEqual([{ jenis: "COD_DIBLOKIR" }]);
      const k = await cek({ akunId: a });
      expect(k.boleh).toBe(false);
      expect(
        (await repo().daftar({ kategori: "DIBLOKIR" }, 1, 100, { pii: false })).isi.map(
          (x) => x.akunId,
        ),
      ).toContain(a);
      // Blokir lagi → DITOLAK; versi lama → KONFLIK.
      const e1 = await gagal(
        repo().ubahBlokir({ akunId: a, versiSebelum: h.versi, blokir: true, log: logB("lagi") }),
      );
      expect(e1).toMatch(/sudah diblokir/);
      const e2 = await gagal(
        repo().ubahBlokir({ akunId: a, versiSebelum: v, blokir: false, log: logB("lepas") }),
      );
      expect(e2).toMatch(/sudah berubah/);
    });

    it("DB: blokir → aktif/hitungan naik ditolak; perubahan blokir tanpa log BLOKIR ditolak; baris baru wajib tanpa blokir", async () => {
      const a = (await f.akun()).id;
      await repo().ubahBlokir({
        akunId: a,
        versiSebelum: "0",
        blokir: true,
        log: logB("uji pagar"),
      });
      // Hitungan tidak boleh naik selama diblokir walau ada log evaluasi yang cocok.
      expect(
        await gagal(
          tx(`${logEval(a, false, false, 0, 1, "2026-11-16")}
              UPDATE status_cod SET minggu_lolos_berturut = 1 WHERE akun_id = '${a}';`),
        ),
      ).toMatch(/diblokir COD/);
      // Lepas blokir langsung tanpa log BUKA_BLOKIR → ditolak trigger.
      expect(
        await gagal(
          tx(`UPDATE status_cod SET blokir_cod = false, blokir_diubah_pada = now() + interval '1 second'
               WHERE akun_id = '${a}';`),
        ),
      ).toMatch(/status_cod_wajib_log/);
      // Alasan/jejak blokir tidak bisa ditulis ulang tanpa blokir baru.
      expect(
        await gagal(tx(`UPDATE status_cod SET alasan_blokir = 'ganti' WHERE akun_id = '${a}';`)),
      ).toMatch(/jejak blokir/);
      // CHECK lapis DB: blokir + aktif tidak mungkin.
      expect(
        await gagal(
          tx(`ALTER TABLE status_cod DISABLE TRIGGER status_cod_jaga;
              UPDATE status_cod SET aktif = true, minggu_lolos_berturut = 3 WHERE akun_id = '${a}';`),
        ),
      ).toMatch(/status_cod_blokir_nonaktif/);
      const b = (await f.akun()).id;
      expect(
        await gagal(
          tx(`INSERT INTO status_cod (akun_id, blokir_cod, blokir_diubah_pada, blokir_oleh, alasan_blokir)
              VALUES ('${b}', true, now(), '${adminId}', 'x');`),
        ),
      ).toMatch(/netral/);
      // Log BLOKIR wajib admin + alasan, tanpa perubahan aktif/minggu.
      expect(
        await gagal(
          tx(`INSERT INTO log_status_cod (akun_id, jenis, aktif_sebelum, aktif_sesudah, minggu_sebelum, minggu_sesudah)
              VALUES ('${b}', 'BLOKIR', false, false, 0, 0);`),
        ),
      ).toMatch(/log_status_cod_blokir_admin/);
      // Alasan blokir 3–500 karakter (log & jejak).
      for (const alasan of ["ab", "x".repeat(501)]) {
        expect(
          await gagal(
            tx(`INSERT INTO log_status_cod (akun_id, jenis, aktif_sebelum, aktif_sesudah, minggu_sebelum, minggu_sesudah, admin_id, alasan)
                VALUES ('${b}', 'BLOKIR', false, false, 0, 0, '${adminId}', '${alasan}');`),
          ),
        ).toMatch(/log_status_cod_blokir_admin/);
      }
    });

    it("lepas blokir: status tetap nonaktif/0 (3 minggu baru, admin tidak memberi COD); akun tanpa baris status_cod bisa diblokir", async () => {
      const a = (await f.akun()).id;
      const h1 = await repo().ubahBlokir({
        akunId: a,
        versiSebelum: "0",
        blokir: true,
        log: logB("blokir awal"),
      });
      expect(h1).toMatchObject({ aktif: false, mingguLolosBerturut: 0, blokirCod: true });
      const h2 = await repo().ubahBlokir({
        akunId: a,
        versiSebelum: h1.versi,
        blokir: false,
        log: { ...logB("sudah klarifikasi"), adminId: admin2 },
      });
      expect(h2).toMatchObject({ aktif: false, mingguLolosBerturut: 0, blokirCod: false });
      const d = await repo().detail(a, { pii: false });
      expect(d).toMatchObject({
        blokirCod: false,
        kategori: "BELUM_LAYAK",
        alasanBlokir: "sudah klarifikasi",
        blokirOlehNama: "Admin COD 2",
      });
      expect(d?.blokirDiubahPada).toBeInstanceOf(Date);
      expect(d?.log.map((l) => l.jenis)).toEqual(["BUKA_BLOKIR", "BLOKIR"]);
      expect(
        await gagal(
          repo().ubahBlokir({
            akunId: a,
            versiSebelum: h2.versi,
            blokir: false,
            log: logB("lagi"),
          }),
        ),
      ).toMatch(/tidak sedang diblokir/);
    });
  });
});
