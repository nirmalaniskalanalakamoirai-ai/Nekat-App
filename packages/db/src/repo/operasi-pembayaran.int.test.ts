// Tes integrasi T-065 (PostgreSQL 16 NYATA): tutup tagihan four-eyes (TT-04/AG-02), lepas dana ditahan (AG-03),
// bayar tagihan dengan saldo setelah QR lama terbayar terlambat (konsekuensi T-061), pagar DB, dan balapan.
// SEMUA DATA FIKTIF; angka rupiah = data uji, bukan harga.
import { cekBolehBayarUlang, GalatBayar } from "@nekat/domain";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  siapkanFixturPembayaran,
  type FixturPembayaran,
  type TagihanUji,
} from "./fixture-pembayaran.test-util.js";
import { buatRepoKonfirmasi } from "./konfirmasi-pembayaran.js";
import { ajukanKoreksiSaldo, debitCheckout, putuskanKoreksiSaldo } from "./ledger-saldo.js";
import { buatRepoOperasiPembayaran, type RepoOperasiPembayaran } from "./operasi-pembayaran.js";
import { buatRepoBayarSaldo, buatRepoPembayaran } from "./pembayaran.js";

const URL_ADMIN = process.env["DATABASE_URL_TEST"];

describe.skipIf(!URL_ADMIN)("T-065 operasi pembayaran (PostgreSQL nyata)", () => {
  let fx: FixturPembayaran;
  let repo: RepoOperasiPembayaran;
  const admin: Record<"A" | "B" | "C", string> = { A: "", B: "", C: "" };
  let nomorAdmin = 0;

  const log = (a: string, izinKode: string, alasan = "periksa dasbor Xendit") => ({
    adminId: a,
    izinKode,
    ipHmac: null,
    alasan,
  });
  const satuBaris = async (s: string) => (await fx.q(s))[0] ?? {};

  /** Pembayaran MENUNGGU → NOMINAL_TIDAK_COCOK lewat jalur T-030 nyata (GET PAID nominal beda). */
  async function nominalBeda(
    t: TagihanUji,
    jumlahGatewayRp: number,
    paidMenitLalu = 0,
  ): Promise<{ pembayaranId: string; tinjauanId: string }> {
    const pid = await fx.buatPembayaran(t);
    const paidAt = new Date(Date.now() - paidMenitLalu * 60_000);
    await buatRepoKonfirmasi(fx.db).terapkan({
      pembayaranId: pid,
      konfirmasi: { status: "PAID", cocok: false, paidAt, jumlahGatewayRp, mataUang: "IDR" },
      sekarang: new Date(),
      event: null,
      diterimaPada: null,
    });
    const tid = String(
      (
        await satuBaris(
          `SELECT id FROM antrean_tinjauan WHERE jenis = 'NOMINAL_TIDAK_COCOK' AND entitas_id = '${pid}'`,
        )
      )["id"],
    );
    return { pembayaranId: pid, tinjauanId: tid };
  }

  const versi = async (tid: string) =>
    String(
      (await satuBaris(`SELECT versi::text AS v FROM antrean_tinjauan WHERE id = '${tid}'`))["v"],
    );
  const saldo = async (akun: string) =>
    Number(
      (
        await satuBaris(
          `SELECT COALESCE((SELECT saldo_rp FROM akun_saldo WHERE akun_id = '${akun}'), 0) AS s`,
        )
      )["s"],
    );

  beforeAll(async () => {
    fx = await siapkanFixturPembayaran(URL_ADMIN ?? "", "nekat_uji_t065");
    repo = buatRepoOperasiPembayaran(fx.db);
    for (const k of ["A", "B", "C"] as const) {
      admin[k] = await fx.satu(
        `INSERT INTO admin (nama, nomor_hp_e164) VALUES ('Admin ${k}', '+6281300065${String(nomorAdmin++).padStart(3, "0")}') RETURNING id`,
      );
    }
  });

  afterAll(async () => {
    await fx.tutup();
  });

  it("TERIMA_NOMINAL (kelebihan bayar): four-eyes, LUNAS + peserta LUNAS, kelebihan → saldo via KOREKSI_ADMIN, guard WH-05 terbuka", async () => {
    const t = await fx.buatTagihan({ totalRp: 150_000 });
    const { pembayaranId, tinjauanId } = await nominalBeda(t, 150_500);
    // T-061 guard: bayar ulang ditolak selama tinjauan terbuka.
    await expect(
      buatRepoPembayaran(fx.db).siapkan({
        invoiceId: t.invoiceId,
        akunId: t.akunId,
        metode: "QRIS",
        kanal: null,
        sekarang: new Date(),
        kanalVaDiizinkan: [],
      }),
    ).rejects.toMatchObject({ kode: "PEMBAYARAN_DITINJAU" });

    const d = await repo.detail(tinjauanId);
    expect(d?.nominal).toEqual({ jumlahDbRp: 150_000, jumlahGatewayRp: 150_500, mataUang: "IDR" });
    expect(d?.rencana.TERIMA_NOMINAL).toEqual({
      boleh: true,
      jumlahSaldoRp: 500,
      alasanTidakBoleh: null,
    });
    expect(d?.rencana.KEMBALIKAN_KE_SALDO?.jumlahSaldoRp).toBe(150_500);

    const v0 = await versi(tinjauanId);
    // Konfirmasi nominal salah → ditolak tanpa efek.
    await expect(
      repo.ajukan({
        tinjauanId,
        versiSebelum: v0,
        tindakan: "TERIMA_NOMINAL",
        jumlahDiterimaRp: 150_000,
        log: log(admin.A, "tagihan.tutup_ajukan"),
      }),
    ).rejects.toMatchObject({ kode: "DITOLAK" });
    // Versi basi → KONFLIK.
    await expect(
      repo.ajukan({
        tinjauanId,
        versiSebelum: "999",
        tindakan: "TERIMA_NOMINAL",
        jumlahDiterimaRp: 150_500,
        log: log(admin.A, "tagihan.tutup_ajukan"),
      }),
    ).rejects.toMatchObject({ kode: "KONFLIK" });
    const aju = await repo.ajukan({
      tinjauanId,
      versiSebelum: v0,
      tindakan: "TERIMA_NOMINAL",
      jumlahDiterimaRp: 150_500,
      log: log(admin.A, "tagihan.tutup_ajukan"),
    });
    expect(aju).toMatchObject({ status: "MENUNGGU_PERSETUJUAN", jumlahSaldoRp: 500 });
    // Pengaju tidak bisa memutus sendiri (repo + CHECK DB).
    await expect(
      repo.putuskan({
        tinjauanId,
        kelompok: "TUTUP_TAGIHAN",
        pengajuanId: aju.pengajuanId,
        versiSebelum: aju.versi,
        setuju: true,
        log: log(admin.A, "tagihan.tutup_setujui"),
      }),
    ).rejects.toMatchObject({ kode: "DITOLAK" });
    await expect(
      fx.q(
        `UPDATE pengajuan_tinjauan SET status = 'DISETUJUI', diputus_oleh = diajukan_oleh, diputus_pada = now(),
           alasan_putus = 'uji' WHERE id = '${aju.pengajuanId}'`,
      ),
    ).rejects.toThrow(/four_eyes/);
    // Kelompok salah (lepas dana) tidak bisa memutus pengajuan tutup tagihan.
    await expect(
      repo.putuskan({
        tinjauanId,
        kelompok: "LEPAS_DANA",
        pengajuanId: aju.pengajuanId,
        versiSebelum: aju.versi,
        setuju: true,
        log: log(admin.B, "dana.lepas_setujui"),
      }),
    ).rejects.toMatchObject({ kode: "DITOLAK" });

    const h = await repo.putuskan({
      tinjauanId,
      kelompok: "TUTUP_TAGIHAN",
      pengajuanId: aju.pengajuanId,
      versiSebelum: aju.versi,
      setuju: true,
      log: log(admin.B, "tagihan.tutup_setujui", "nominal cocok dengan dasbor"),
    });
    expect(h).toMatchObject({
      status: "DISETUJUI",
      statusInvoice: "LUNAS",
      statusPembayaran: "LUNAS",
      statusTinjauan: "SELESAI",
      jumlahSaldoRp: 500,
    });
    expect(
      await satuBaris(
        `SELECT status, lunas_pada IS NOT NULL AS ada FROM invoice WHERE id = '${t.invoiceId}'`,
      ),
    ).toEqual({
      status: "LUNAS",
      ada: true,
    });
    expect(
      (await satuBaris(`SELECT status FROM pembayaran WHERE id = '${pembayaranId}'`))["status"],
    ).toBe("LUNAS");
    expect(
      (await satuBaris(`SELECT status FROM peserta_grup WHERE id = '${t.pesertaId}'`))["status"],
    ).toBe("LUNAS");
    expect(
      (await satuBaris(`SELECT akun_lunas FROM grup WHERE id = '${t.grupId}'`))["akun_lunas"],
    ).toBe(1);
    const led = await fx.q(
      `SELECT l.jenis, l.jumlah_rp::int AS j, l.dibuat_oleh_admin_id AS a, l.disetujui_oleh_admin_id AS b
         FROM ledger_saldo l WHERE l.akun_id = '${t.akunId}'`,
    );
    expect(led).toEqual([{ jenis: "KOREKSI_ADMIN", j: 500, a: admin.A, b: admin.B }]);
    expect(await saldo(t.akunId)).toBe(500);
    expect(
      (
        await satuBaris(
          `SELECT status, ditangani_oleh FROM antrean_tinjauan WHERE id = '${tinjauanId}'`,
        )
      )["status"],
    ).toBe("SELESAI");
    expect(
      (
        await fx.q(
          `SELECT 1 FROM outbox WHERE kunci_idempotensi LIKE 'wa:pembayaran_diterima:pembayaran:${pembayaranId}:%'`,
        )
      ).length,
    ).toBe(1);
    const logA = await fx.q(
      `SELECT admin_id, izin_kode FROM log_admin WHERE entitas_jenis = 'pengajuan_tinjauan'
         AND entitas_id = '${aju.pengajuanId}' ORDER BY id`,
    );
    expect(logA).toEqual([
      { admin_id: admin.A, izin_kode: "tagihan.tutup_ajukan" },
      { admin_id: admin.B, izin_kode: "tagihan.tutup_setujui" },
    ]);
    // Putuskan ulang → tinjauan sudah selesai / versi berubah.
    await expect(
      repo.putuskan({
        tinjauanId,
        kelompok: "TUTUP_TAGIHAN",
        pengajuanId: aju.pengajuanId,
        versiSebelum: h.versi,
        setuju: true,
        log: log(admin.C, "tagihan.tutup_setujui"),
      }),
    ).rejects.toMatchObject({ kode: "KONFLIK" });
    // GET berikutnya tetap beda nominal → TIDAK membuka tinjauan baru.
    await buatRepoKonfirmasi(fx.db).terapkan({
      pembayaranId,
      konfirmasi: {
        status: "PAID",
        cocok: false,
        paidAt: new Date(),
        jumlahGatewayRp: 150_500,
        mataUang: "IDR",
      },
      sekarang: new Date(),
      event: null,
      diterimaPada: null,
    });
    expect(
      (
        await fx.q(
          `SELECT 1 FROM antrean_tinjauan WHERE entitas_id = '${pembayaranId}' AND status = 'TERBUKA'`,
        )
      ).length,
    ).toBe(0);
  });

  it("pagar DB: NOMINAL_TIDAK_COCOK tidak bisa keluar tanpa pengajuan DISETUJUI; pengajuan isi tetap & tanpa DELETE", async () => {
    const t = await fx.buatTagihan();
    const { pembayaranId, tinjauanId } = await nominalBeda(t, 1);
    await expect(
      fx.q(`UPDATE pembayaran SET status = 'LUNAS' WHERE id = '${pembayaranId}'`),
    ).rejects.toThrow(/pembayaran_status_akhir/);
    await expect(
      fx.q(`UPDATE pembayaran SET status = 'LUNAS_TERLAMBAT' WHERE id = '${pembayaranId}'`),
    ).rejects.toThrow(/pembayaran_status_akhir/);
    const aju = await repo.ajukan({
      tinjauanId,
      versiSebelum: await versi(tinjauanId),
      tindakan: "KEMBALIKAN_KE_SALDO",
      jumlahDiterimaRp: 1,
      log: log(admin.A, "tagihan.tutup_ajukan"),
    });
    // Menunggu persetujuan saja belum cukup.
    await expect(
      fx.q(`UPDATE pembayaran SET status = 'LUNAS_TERLAMBAT' WHERE id = '${pembayaranId}'`),
    ).rejects.toThrow(/pembayaran_status_akhir/);
    await expect(
      fx.q(`UPDATE pengajuan_tinjauan SET jumlah_rp = 2 WHERE id = '${aju.pengajuanId}'`),
    ).rejects.toThrow(/isinya tetap/);
    await expect(
      fx.q(`DELETE FROM pengajuan_tinjauan WHERE id = '${aju.pengajuanId}'`),
    ).rejects.toThrow(/DELETE/);
    // Tindakan tidak cocok dengan jenis tinjauan → ditolak trigger.
    const lain = await fx.satu(
      `INSERT INTO antrean_tinjauan (jenis, entitas_jenis, entitas_id) VALUES ('GRUP_DITAHAN', 'grup', '${t.grupId}') RETURNING id`,
    );
    await expect(
      fx.q(`INSERT INTO pengajuan_tinjauan (tinjauan_id, tindakan, jumlah_rp, status, diajukan_oleh, alasan_ajukan)
            VALUES ('${lain}', 'LEPAS_DANA', 0, 'MENUNGGU_PERSETUJUAN', '${admin.A}', 'uji uji')`),
    ).rejects.toThrow(/tidak cocok/);
  });

  it("TOLAK pengajuan: tanpa uang, tinjauan tetap TERBUKA, pengajuan baru boleh; KEMBALIKAN_KE_SALDO kurang bayar → saldo, tagihan tetap aktif", async () => {
    const t = await fx.buatTagihan({ totalRp: 150_000 });
    const { pembayaranId, tinjauanId } = await nominalBeda(t, 149_000);
    const d = await repo.detail(tinjauanId);
    expect(d?.rencana.TERIMA_NOMINAL?.boleh).toBe(false);
    await expect(
      repo.ajukan({
        tinjauanId,
        versiSebelum: await versi(tinjauanId),
        tindakan: "TERIMA_NOMINAL",
        jumlahDiterimaRp: 149_000,
        log: log(admin.A, "tagihan.tutup_ajukan"),
      }),
    ).rejects.toMatchObject({ kode: "DITOLAK" });
    const aju = await repo.ajukan({
      tinjauanId,
      versiSebelum: await versi(tinjauanId),
      tindakan: "KEMBALIKAN_KE_SALDO",
      jumlahDiterimaRp: 149_000,
      log: log(admin.A, "tagihan.tutup_ajukan"),
    });
    const tolak = await repo.putuskan({
      tinjauanId,
      kelompok: "TUTUP_TAGIHAN",
      pengajuanId: aju.pengajuanId,
      versiSebelum: aju.versi,
      setuju: false,
      log: log(admin.B, "tagihan.tutup_setujui", "bukti belum lengkap"),
    });
    expect(tolak).toMatchObject({ status: "DITOLAK", statusTinjauan: "TERBUKA" });
    expect(await saldo(t.akunId)).toBe(0);
    const aju2 = await repo.ajukan({
      tinjauanId,
      versiSebelum: tolak.versi,
      tindakan: "KEMBALIKAN_KE_SALDO",
      jumlahDiterimaRp: 149_000,
      log: log(admin.B, "tagihan.tutup_ajukan"),
    });
    const ok = await repo.putuskan({
      tinjauanId,
      kelompok: "TUTUP_TAGIHAN",
      pengajuanId: aju2.pengajuanId,
      versiSebelum: aju2.versi,
      setuju: true,
      log: log(admin.A, "tagihan.tutup_setujui"),
    });
    expect(ok).toMatchObject({ statusPembayaran: "LUNAS_TERLAMBAT", statusInvoice: "DITERBITKAN" });
    expect(await saldo(t.akunId)).toBe(149_000);
    expect(
      (await satuBaris(`SELECT status FROM pembayaran WHERE id = '${pembayaranId}'`))["status"],
    ).toBe("LUNAS_TERLAMBAT");
    // Guard T-061 kini: QR/VA baru ditolak (terlambat ada), saldo kurang untuk pelunasan.
    await expect(
      buatRepoPembayaran(fx.db).siapkan({
        invoiceId: t.invoiceId,
        akunId: t.akunId,
        metode: "QRIS",
        kanal: null,
        sekarang: new Date(),
        kanalVaDiizinkan: [],
      }),
    ).rejects.toMatchObject({ kode: "PEMBAYARAN_TERLAMBAT_ADA" });
    await expect(
      buatRepoBayarSaldo(fx.db).bayar({
        invoiceId: t.invoiceId,
        akunId: t.akunId,
        jumlahDisetujuiRp: 150_000,
        sekarang: new Date(),
      }),
    ).rejects.toMatchObject({ kode: "SALDO_KURANG" });
  });

  it("T-061 lanjutan: QR lama terbayar terlambat → bayar-saldo melunasi tagihan aktif sekali (idempoten, paralel), QR hidup ditutup", async () => {
    const t = await fx.buatTagihan({ totalRp: 120_000 });
    const lama = await fx.buatPembayaran(t, { n: 1 });
    await fx.isiRef(lama, `qr-lama-${lama.slice(0, 8)}`);
    await fx.q(`UPDATE pembayaran SET status = 'KEDALUWARSA' WHERE id = '${lama}'`); // ganti metode
    const baru = await fx.buatPembayaran(t, { n: 2, metode: "VA" });
    // QR lama ternyata terbayar → LUNAS_TERLAMBAT + BAYAR_TERLAMBAT (jalur T-030 nyata).
    await buatRepoKonfirmasi(fx.db).terapkan({
      pembayaranId: lama,
      konfirmasi: {
        status: "PAID",
        cocok: true,
        paidAt: new Date(),
        jumlahGatewayRp: 120_000,
        mataUang: "IDR",
      },
      sekarang: new Date(),
      event: null,
      diterimaPada: null,
    });
    expect(await saldo(t.akunId)).toBe(120_000);
    const bs = buatRepoBayarSaldo(fx.db);
    await expect(
      bs.bayar({
        invoiceId: t.invoiceId,
        akunId: t.akunId,
        jumlahDisetujuiRp: 119_999,
        sekarang: new Date(),
      }),
    ).rejects.toMatchObject({ kode: "TOTAL_BERUBAH" });
    // Akun lain → 404 (CWE-639).
    const lain = await fx.buatAkun();
    await expect(
      bs.bayar({
        invoiceId: t.invoiceId,
        akunId: lain,
        jumlahDisetujuiRp: 120_000,
        sekarang: new Date(),
      }),
    ).rejects.toMatchObject({ kode: "TAGIHAN_TIDAK_DITEMUKAN" });

    const hasil = await Promise.allSettled(
      Array.from({ length: 6 }, () =>
        bs.bayar({
          invoiceId: t.invoiceId,
          akunId: t.akunId,
          jumlahDisetujuiRp: 120_000,
          sekarang: new Date(),
        }),
      ),
    );
    expect(hasil.every((h) => h.status === "fulfilled")).toBe(true);
    const ok = hasil.flatMap((h) => (h.status === "fulfilled" ? [h.value] : []));
    expect(ok.filter((h) => !h.duplikat)).toHaveLength(1);
    expect(ok[0]?.tagihan.status).toBe("LUNAS");
    expect(await saldo(t.akunId)).toBe(0);
    expect(
      await satuBaris(
        `SELECT status, saldo_dipakai_rp::int AS s, sisa_bayar_rp::int AS sisa FROM invoice WHERE id = '${t.invoiceId}'`,
      ),
    ).toEqual({ status: "LUNAS", s: 120_000, sisa: 0 });
    expect(
      (await satuBaris(`SELECT status FROM peserta_grup WHERE id = '${t.pesertaId}'`))["status"],
    ).toBe("LUNAS");
    expect((await satuBaris(`SELECT status FROM pembayaran WHERE id = '${baru}'`))["status"]).toBe(
      "KEDALUWARSA",
    );
    expect(
      (
        await fx.q(
          `SELECT 1 FROM outbox WHERE jenis = 'BATAL_PEMBAYARAN_XENDIT' AND payload->>'pembayaranId' = '${baru}'`,
        )
      ).length,
    ).toBe(1);
    const led = await fx.q(
      `SELECT jenis, jumlah_rp::int AS j, kunci_idempotensi AS k FROM ledger_saldo WHERE akun_id = '${t.akunId}' ORDER BY id`,
    );
    expect(led).toEqual([
      { jenis: "BAYAR_TERLAMBAT", j: 120_000, k: `bayar_terlambat:${lama}` },
      { jenis: "PAKAI_CHECKOUT", j: -120_000, k: `debit-lunas:${t.invoiceId}` },
    ]);
  });

  it("bayar-saldo tanpa pembayaran terlambat → BAYAR_SALDO_TIDAK_TERSEDIA; peserta dikeluarkan → TAGIHAN_TIDAK_AKTIF; akun beku → AKUN_DIBEKUKAN", async () => {
    const bs = buatRepoBayarSaldo(fx.db);
    const t = await fx.buatTagihan({ totalRp: 10_000 });
    await expect(
      bs.bayar({
        invoiceId: t.invoiceId,
        akunId: t.akunId,
        jumlahDisetujuiRp: 10_000,
        sekarang: new Date(),
      }),
    ).rejects.toMatchObject({ kode: "BAYAR_SALDO_TIDAK_TERSEDIA" });
    const t2 = await fx.buatTagihan({ totalRp: 10_000 });
    const p2 = await fx.buatPembayaran(t2);
    await fx.q(`UPDATE pembayaran SET status = 'KEDALUWARSA' WHERE id = '${p2}'`);
    await buatRepoKonfirmasi(fx.db).terapkan({
      pembayaranId: p2,
      konfirmasi: {
        status: "PAID",
        cocok: true,
        paidAt: new Date(),
        jumlahGatewayRp: 10_000,
        mataUang: "IDR",
      },
      sekarang: new Date(),
      event: null,
      diterimaPada: null,
    });
    await fx.q(
      `UPDATE akun SET status = 'DIBEKUKAN', dibekukan_alasan = 'uji' WHERE id = '${t2.akunId}'`,
    );
    await expect(
      bs.bayar({
        invoiceId: t2.invoiceId,
        akunId: t2.akunId,
        jumlahDisetujuiRp: 10_000,
        sekarang: new Date(),
      }),
    ).rejects.toMatchObject({ kode: "AKUN_DIBEKUKAN" });
    await fx.q(
      `UPDATE akun SET status = 'AKTIF', dibekukan_alasan = NULL WHERE id = '${t2.akunId}'`,
    );
    await fx.q(
      `UPDATE peserta_grup SET status = 'DIKELUARKAN', dikeluarkan_pada = now() WHERE id = '${t2.pesertaId}'`,
    );
    await expect(
      bs.bayar({
        invoiceId: t2.invoiceId,
        akunId: t2.akunId,
        jumlahDisetujuiRp: 10_000,
        sekarang: new Date(),
      }),
    ).rejects.toMatchObject({ kode: "TAGIHAN_TIDAK_AKTIF" });
    // Domain: jalur SALDO tidak diblokir LUNAS_TERLAMBAT, jalur GATEWAY tetap.
    const k = { tinjauanNominal: false, bayarTerlambat: true, pesertaTidakMenunggu: false };
    expect(() => {
      cekBolehBayarUlang(k, "SALDO");
    }).not.toThrow();
    expect(() => {
      cekBolehBayarUlang(k);
    }).toThrow(GalatBayar);
  });

  it("balapan: 6 pengajuan paralel → satu; dua pemutus paralel → satu ledger, satu KONFLIK", async () => {
    const t = await fx.buatTagihan({ totalRp: 50_000 });
    const { tinjauanId } = await nominalBeda(t, 50_700);
    const v = await versi(tinjauanId);
    const aju = await Promise.allSettled(
      Array.from({ length: 6 }, () =>
        repo.ajukan({
          tinjauanId,
          versiSebelum: v,
          tindakan: "TERIMA_NOMINAL",
          jumlahDiterimaRp: 50_700,
          log: log(admin.A, "tagihan.tutup_ajukan"),
        }),
      ),
    );
    const menang = aju.flatMap((h) => (h.status === "fulfilled" ? [h.value] : []));
    expect(menang).toHaveLength(1);
    for (const h of aju) {
      if (h.status === "rejected") expect(h.reason).toMatchObject({ kode: "KONFLIK" });
    }
    const p = menang[0];
    if (!p) throw new Error("tanpa pengajuan");
    const putus = await Promise.allSettled(
      [admin.B, admin.C].map((a) =>
        repo.putuskan({
          tinjauanId,
          kelompok: "TUTUP_TAGIHAN",
          pengajuanId: p.pengajuanId,
          versiSebelum: p.versi,
          setuju: true,
          log: log(a, "tagihan.tutup_setujui"),
        }),
      ),
    );
    expect(putus.filter((h) => h.status === "fulfilled")).toHaveLength(1);
    const gagal = putus.find((h) => h.status === "rejected");
    expect(gagal?.status === "rejected" ? gagal.reason : null).toMatchObject({ kode: "KONFLIK" });
    const led = await fx.q(
      `SELECT jumlah_rp::int AS j FROM ledger_saldo WHERE akun_id = '${t.akunId}'`,
    );
    expect(led).toEqual([{ j: 700 }]);
  });

  it("AG-03 BAYAR_TERLAMBAT ditahan: akun beku → ajukan ditolak; akun AKTIF → four-eyes, BAYAR_TERLAMBAT kunci sama + WA-15", async () => {
    const t = await fx.buatTagihan({ totalRp: 30_000 });
    const p = await fx.buatPembayaran(t);
    await fx.q(`UPDATE pembayaran SET status = 'KEDALUWARSA' WHERE id = '${p}'`);
    await fx.q(
      `UPDATE akun SET status = 'DIBEKUKAN', dibekukan_alasan = 'uji' WHERE id = '${t.akunId}'`,
    );
    const r = await buatRepoKonfirmasi(fx.db).terapkan({
      pembayaranId: p,
      konfirmasi: {
        status: "PAID",
        cocok: true,
        paidAt: new Date(),
        jumlahGatewayRp: 30_000,
        mataUang: "IDR",
      },
      sekarang: new Date(),
      event: null,
      diterimaPada: null,
    });
    expect(r.danaDitahan).toBe(true);
    const tid = String(
      (
        await satuBaris(
          `SELECT id FROM antrean_tinjauan WHERE jenis = 'DANA_DITAHAN' AND entitas_id = '${p}'`,
        )
      )["id"],
    );
    const d = await repo.detail(tid);
    expect(d?.dana).toEqual({ sumber: "BAYAR_TERLAMBAT", jumlahRp: 30_000 });
    expect(d?.rencana.LEPAS_DANA?.boleh).toBe(false);
    await expect(
      repo.ajukan({
        tinjauanId: tid,
        versiSebelum: await versi(tid),
        tindakan: "LEPAS_DANA",
        log: log(admin.A, "dana.lepas_ajukan"),
      }),
    ).rejects.toMatchObject({ kode: "DITOLAK" });
    await fx.q(
      `UPDATE akun SET status = 'AKTIF', dibekukan_alasan = NULL WHERE id = '${t.akunId}'`,
    );
    const aju = await repo.ajukan({
      tinjauanId: tid,
      versiSebelum: await versi(tid),
      tindakan: "LEPAS_DANA",
      log: log(admin.A, "dana.lepas_ajukan"),
    });
    // Dibekukan lagi sebelum disetujui → ditolak saat persetujuan (AG-03 dicek di bawah kunci).
    await fx.q(
      `UPDATE akun SET status = 'DIBEKUKAN', dibekukan_alasan = 'uji' WHERE id = '${t.akunId}'`,
    );
    await expect(
      repo.putuskan({
        tinjauanId: tid,
        kelompok: "LEPAS_DANA",
        pengajuanId: aju.pengajuanId,
        versiSebelum: aju.versi,
        setuju: true,
        log: log(admin.B, "dana.lepas_setujui"),
      }),
    ).rejects.toMatchObject({ kode: "DITOLAK" });
    await fx.q(
      `UPDATE akun SET status = 'AKTIF', dibekukan_alasan = NULL WHERE id = '${t.akunId}'`,
    );
    const h = await repo.putuskan({
      tinjauanId: tid,
      kelompok: "LEPAS_DANA",
      pengajuanId: aju.pengajuanId,
      versiSebelum: aju.versi,
      setuju: true,
      log: log(admin.B, "dana.lepas_setujui"),
    });
    expect(h).toMatchObject({
      status: "DISETUJUI",
      statusTinjauan: "SELESAI",
      jumlahSaldoRp: 30_000,
    });
    expect(
      await fx.q(
        `SELECT jenis, jumlah_rp::int AS j, kunci_idempotensi AS k FROM ledger_saldo WHERE akun_id = '${t.akunId}'`,
      ),
    ).toEqual([{ jenis: "BAYAR_TERLAMBAT", j: 30_000, k: `bayar_terlambat:${p}` }]);
    expect(
      (
        await fx.q(
          `SELECT 1 FROM outbox WHERE kunci_idempotensi LIKE 'wa:pembayaran_terlambat:pembayaran:${p}:%'`,
        )
      ).length,
    ).toBe(1);
  });

  it("AG-03 pesanan individu: lepas BAYAR_TERLAMBAT → WA-15i (individu_pembayaran_terlambat)", async () => {
    const akun = await fx.buatAkun();
    const inv =
      await fx.satu(`INSERT INTO invoice (nomor, jenis_pesanan, metode_bayar, pembayar_akun_id, diterbitkan_pada,
        ttl_menit, kedaluwarsa_pada, subtotal_barang_rp, total_rp, saldo_dipakai_rp, sisa_bayar_rp)
      VALUES ('INV-IND-${akun.slice(0, 8)}', 'INDIVIDU', 'XENDIT', '${akun}', date_trunc('second', now()) - interval '1 minute',
        60, date_trunc('second', now()) - interval '1 minute' + interval '60 minutes', 20000, 20000, 0, 20000) RETURNING id`);
    const p =
      await fx.satu(`INSERT INTO pembayaran (invoice_id, metode, jumlah_rp, status, kedaluwarsa_pada, kunci_idempotensi)
      VALUES ('${inv}', 'QRIS', 20000, 'KEDALUWARSA', now() + interval '1 hour', 'bayar:${inv}:1') RETURNING id`);
    await fx.q(
      `UPDATE akun SET status = 'DIBEKUKAN', dibekukan_alasan = 'uji' WHERE id = '${akun}'`,
    );
    await buatRepoKonfirmasi(fx.db).terapkan({
      pembayaranId: p,
      konfirmasi: {
        status: "PAID",
        cocok: true,
        paidAt: new Date(),
        jumlahGatewayRp: 20_000,
        mataUang: "IDR",
      },
      sekarang: new Date(),
      event: null,
      diterimaPada: null,
    });
    await fx.q(`UPDATE akun SET status = 'AKTIF', dibekukan_alasan = NULL WHERE id = '${akun}'`);
    const tid = String(
      (
        await satuBaris(
          `SELECT id FROM antrean_tinjauan WHERE jenis = 'DANA_DITAHAN' AND entitas_id = '${p}'`,
        )
      )["id"],
    );
    // Belum ada WA-15i selama dana ditahan.
    expect(
      (
        await fx.q(
          `SELECT 1 FROM outbox WHERE payload->>'template' = 'individu_pembayaran_terlambat' AND payload->'ref'->>'id' = '${p}'`,
        )
      ).length,
    ).toBe(0);
    const aju = await repo.ajukan({
      tinjauanId: tid,
      versiSebelum: await versi(tid),
      tindakan: "LEPAS_DANA",
      log: log(admin.B, "dana.lepas_ajukan"),
    });
    await repo.putuskan({
      tinjauanId: tid,
      kelompok: "LEPAS_DANA",
      pengajuanId: aju.pengajuanId,
      versiSebelum: aju.versi,
      setuju: true,
      log: log(admin.C, "dana.lepas_setujui"),
    });
    expect(await saldo(akun)).toBe(20_000);
    expect(
      (
        await fx.q(
          `SELECT 1 FROM outbox WHERE payload->>'template' = 'individu_pembayaran_terlambat' AND payload->'ref'->>'id' = '${p}'`,
        )
      ).length,
    ).toBe(1);
  });

  it("AG-03 GRUP_BATAL ditahan: REFUND kunci refund:{peserta}:GRUP_BATAL:{grup}, peserta → DIREFUND", async () => {
    const t = await fx.buatTagihan({ totalRp: 40_000 });
    await fx.q(
      `UPDATE invoice SET status = 'LUNAS', lunas_pada = now() WHERE id = '${t.invoiceId}'`,
    );
    await fx.q(`UPDATE peserta_grup SET status = 'LUNAS' WHERE id = '${t.pesertaId}'`);
    await fx.q(
      `UPDATE peserta_grup SET status = 'DANA_DITAHAN', dana_ditahan = true, kredit_tertahan_rp = 40000 WHERE id = '${t.pesertaId}'`,
    );
    await fx.q(
      `UPDATE grup SET status = 'BATAL', dibatalkan_pada = now() WHERE id = '${t.grupId}'`,
    );
    const tid = await fx.satu(`INSERT INTO antrean_tinjauan (jenis, entitas_jenis, entitas_id, data)
      VALUES ('DANA_DITAHAN', 'peserta_grup', '${t.pesertaId}',
              '{"grupId": "${t.grupId}", "invoiceId": "${t.invoiceId}", "alasan": "GRUP_BATAL", "kode": "AKUN_DIBEKUKAN"}')
      RETURNING id`);
    const aju = await repo.ajukan({
      tinjauanId: tid,
      versiSebelum: await versi(tid),
      tindakan: "LEPAS_DANA",
      log: log(admin.A, "dana.lepas_ajukan"),
    });
    expect(aju.jumlahSaldoRp).toBe(40_000);
    await repo.putuskan({
      tinjauanId: tid,
      kelompok: "LEPAS_DANA",
      pengajuanId: aju.pengajuanId,
      versiSebelum: aju.versi,
      setuju: true,
      log: log(admin.B, "dana.lepas_setujui"),
    });
    expect(
      await fx.q(
        `SELECT jenis, kunci_idempotensi AS k FROM ledger_saldo WHERE akun_id = '${t.akunId}'`,
      ),
    ).toEqual([{ jenis: "REFUND", k: `refund:${t.pesertaId}:GRUP_BATAL:${t.grupId}` }]);
    expect(
      await satuBaris(
        `SELECT status, dana_ditahan, kredit_tertahan_rp::int AS k FROM peserta_grup WHERE id = '${t.pesertaId}'`,
      ),
    ).toEqual({ status: "DIREFUND", dana_ditahan: false, k: 0 });
  });

  it("audit O-1: baris DANA_DITAHAN palsu untuk pembayaran yang sudah ditutup lewat KEMBALIKAN_KE_SALDO → ditolak (tanpa kredit ganda)", async () => {
    const t = await fx.buatTagihan({ totalRp: 25_000 });
    const { pembayaranId, tinjauanId } = await nominalBeda(t, 25_000);
    const aju = await repo.ajukan({
      tinjauanId,
      versiSebelum: await versi(tinjauanId),
      tindakan: "KEMBALIKAN_KE_SALDO",
      jumlahDiterimaRp: 25_000,
      log: log(admin.A, "tagihan.tutup_ajukan"),
    });
    await repo.putuskan({
      tinjauanId,
      kelompok: "TUTUP_TAGIHAN",
      pengajuanId: aju.pengajuanId,
      versiSebelum: aju.versi,
      setuju: true,
      log: log(admin.B, "tagihan.tutup_setujui"),
    });
    expect(await saldo(t.akunId)).toBe(25_000);
    const palsu =
      await fx.satu(`INSERT INTO antrean_tinjauan (jenis, entitas_jenis, entitas_id, data)
      VALUES ('DANA_DITAHAN', 'pembayaran', '${pembayaranId}', '{"jenis": "BAYAR_TERLAMBAT"}') RETURNING id`);
    expect((await repo.detail(palsu))?.rencana.LEPAS_DANA?.boleh).toBe(false);
    await expect(
      repo.ajukan({
        tinjauanId: palsu,
        versiSebelum: await versi(palsu),
        tindakan: "LEPAS_DANA",
        log: log(admin.A, "dana.lepas_ajukan"),
      }),
    ).rejects.toMatchObject({ kode: "KONFLIK" });
    expect(await saldo(t.akunId)).toBe(25_000);
  });

  it("AG-03 SALDO_BALIK ditahan: akun DIHAPUS tidak bisa; akun AKTIF → SALDO_BALIK kunci saldo-balik:{invoice}", async () => {
    const t = await fx.buatTagihan({ totalRp: 12_000 });
    // Saldo sah lewat koreksi four-eyes, lalu dipakai saat terbit (debit:{invoice}).
    await fx.db.transaction(async (tx) => {
      const k = await ajukanKoreksiSaldo(tx, {
        akunId: t.akunId,
        jumlahRp: 5_000,
        alasan: "saldo uji",
        adminId: admin.A,
      });
      await putuskanKoreksiSaldo(tx, {
        pengajuanId: k.pengajuanId,
        hasil: "DISETUJUI",
        adminId: admin.B,
      });
      await debitCheckout(tx, { akunId: t.akunId, invoiceId: t.invoiceId });
    });
    expect(await saldo(t.akunId)).toBe(0);
    await fx.q(`UPDATE invoice SET status = 'KEDALUWARSA' WHERE id = '${t.invoiceId}'`);
    const tid = await fx.satu(`INSERT INTO antrean_tinjauan (jenis, entitas_jenis, entitas_id, data)
      VALUES ('DANA_DITAHAN', 'invoice', '${t.invoiceId}', '{"jenis": "SALDO_BALIK", "kode": "AKUN_TIDAK_AKTIF", "sumber": "TTL"}')
      RETURNING id`);
    expect((await repo.detail(tid))?.dana).toEqual({ sumber: "SALDO_BALIK", jumlahRp: 5_000 });
    await fx.q(`UPDATE akun SET status = 'DIHAPUS' WHERE id = '${t.akunId}'`);
    await expect(
      repo.ajukan({
        tinjauanId: tid,
        versiSebelum: await versi(tid),
        tindakan: "LEPAS_DANA",
        log: log(admin.A, "dana.lepas_ajukan"),
      }),
    ).rejects.toMatchObject({ kode: "DITOLAK" });
    // Data uji: kembalikan ke AKTIF (akun nyata yang dihapus tidak pernah aktif lagi).
    await fx.q(`UPDATE akun SET status = 'AKTIF' WHERE id = '${t.akunId}'`);
    const aju = await repo.ajukan({
      tinjauanId: tid,
      versiSebelum: await versi(tid),
      tindakan: "LEPAS_DANA",
      log: log(admin.A, "dana.lepas_ajukan"),
    });
    await repo.putuskan({
      tinjauanId: tid,
      kelompok: "LEPAS_DANA",
      pengajuanId: aju.pengajuanId,
      versiSebelum: aju.versi,
      setuju: true,
      log: log(admin.B, "dana.lepas_setujui"),
    });
    expect(await saldo(t.akunId)).toBe(5_000);
    expect(
      await fx.q(
        `SELECT jenis, kunci_idempotensi AS k FROM ledger_saldo WHERE akun_id = '${t.akunId}' AND jenis = 'SALDO_BALIK'`,
      ),
    ).toEqual([{ jenis: "SALDO_BALIK", k: `saldo-balik:${t.invoiceId}` }]);
  });

  it("reviewer #5: pemutus lepas dana yang NONAKTIF ditolak", async () => {
    const t = await fx.buatTagihan({ totalRp: 7_000 });
    const p = await fx.buatPembayaran(t);
    await fx.q(`UPDATE pembayaran SET status = 'KEDALUWARSA' WHERE id = '${p}'`);
    await fx.q(
      `UPDATE akun SET status = 'DIBEKUKAN', dibekukan_alasan = 'uji' WHERE id = '${t.akunId}'`,
    );
    await buatRepoKonfirmasi(fx.db).terapkan({
      pembayaranId: p,
      konfirmasi: {
        status: "PAID",
        cocok: true,
        paidAt: new Date(),
        jumlahGatewayRp: 7_000,
        mataUang: "IDR",
      },
      sekarang: new Date(),
      event: null,
      diterimaPada: null,
    });
    await fx.q(
      `UPDATE akun SET status = 'AKTIF', dibekukan_alasan = NULL WHERE id = '${t.akunId}'`,
    );
    const tid = String(
      (
        await satuBaris(
          `SELECT id FROM antrean_tinjauan WHERE jenis = 'DANA_DITAHAN' AND entitas_id = '${p}'`,
        )
      )["id"],
    );
    const aju = await repo.ajukan({
      tinjauanId: tid,
      versiSebelum: await versi(tid),
      tindakan: "LEPAS_DANA",
      log: log(admin.A, "dana.lepas_ajukan"),
    });
    const nonaktif = await fx.satu(
      `INSERT INTO admin (nama, nomor_hp_e164, status) VALUES ('Admin N', '+6281300065999', 'NONAKTIF') RETURNING id`,
    );
    await expect(
      repo.putuskan({
        tinjauanId: tid,
        kelompok: "LEPAS_DANA",
        pengajuanId: aju.pengajuanId,
        versiSebelum: aju.versi,
        setuju: true,
        log: log(nonaktif, "dana.lepas_setujui"),
      }),
    ).rejects.toMatchObject({ kode: "KONFLIK" });
    expect(await saldo(t.akunId)).toBe(0);
  });

  it("C16-02 lewat anonimkan_akun() (pemilik DB): semua sesi akun dicabut; sesi akun lain tetap", async () => {
    const a = await fx.buatAkun();
    const b = await fx.buatAkun();
    for (const [akun, n] of [
      [a, 1],
      [a, 2],
      [b, 3],
    ] as const) {
      await fx.q(`INSERT INTO sesi (id_hash, akun_id, kedaluwarsa_pada)
        VALUES ('\\x${String(n).repeat(64)}', '${akun}', now() + interval '1 day')`);
    }
    await fx.q(`SELECT anonimkan_akun('${a}')`);
    const r = await fx.q(
      `SELECT akun_id, count(*) FILTER (WHERE dicabut_pada IS NULL)::int AS hidup FROM sesi
        WHERE akun_id IN ('${a}', '${b}') GROUP BY akun_id ORDER BY akun_id = '${b}'`,
    );
    expect(r).toEqual([
      { akun_id: a, hidup: 0 },
      { akun_id: b, hidup: 1 },
    ]);
  });
});
