// Tes integrasi T-016c: rute saldo (T-021) & tagihan (T-029) memakai sesi login OTP T-016 yang SUNGGUHAN
// (PostgreSQL nyata + LogGateway), dipasang dengan cara yang sama seperti server.ts:
//   autentikasi = buatAutentikasiPembeli(layananMasuk)
// Dicek: 401 tanpa sesi, 200 dengan sesi, 403 CSRF pada mutasi, 403 AKUN_DIBEKUKAN / AKUN_DIHAPUS,
// akun dianonimkan → 401, /api/saya & /api/keluar tetap jalan, X-06 batas bayar per akun.
// Jalan bila DATABASE_URL_TEST diisi. Tiap run membuat database sementara. SEMUA DATA FIKTIF.
import { GatewayPalsu, LogGateway } from "@nekat/adapters";
import {
  buatDb,
  buatRepoMasukPembeli,
  buatRepoPembayaran,
  buatRepoSaldo,
  jalankanMigrasi,
  jalankanSeed,
  type Db,
  tutupDb,
} from "@nekat/db";
import { KEBIJAKAN_OTP_BAWAAN, LayananBayar } from "@nekat/domain";
import { tagihanBayarSchema } from "@nekat/shared";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buatApp } from "../app.js";
import { buatAutentikasiPembeli, COOKIE_SESI_PEMBELI } from "../masuk/autentikasi.js";
import type { KonfigMasuk } from "../masuk/konfig.js";
import { LayananMasukPembeli } from "../masuk/layanan.js";

const URL_UJI = process.env["DATABASE_URL_TEST"];
const JSON_H = { "content-type": "application/json" };
const TAGIHAN_ASING = "0190f1a2-0000-7000-8000-0000000000cc";

describe.skipIf(!URL_UJI)("rute pembeli dengan sesi login T-016 (PostgreSQL nyata)", () => {
  let db: Db;
  const namaDb = `nekat_uji_pembeli_${randomBytes(4).toString("hex")}`;
  let nomorKe = 0;
  const nomorBaru = () => `+62812770${String(++nomorKe).padStart(5, "0")}`;
  const q = async (s: string, p: unknown[] = []) =>
    (await db.$client.query<Record<string, unknown>>(s, p)).rows;

  // Kunci uji (bukan rahasia): byte tetap.
  const konfig: KonfigMasuk = {
    kunciHp: new Map([[1, Buffer.alloc(32, 41)]]),
    kunciHpVersi: 1,
    kunciKode: Buffer.alloc(32, 42),
    kunciKodeVersi: 1,
    kunciSesi: Buffer.alloc(32, 43),
    kebijakan: {
      ...KEBIJAKAN_OTP_BAWAAN,
      maksKirimPerIpPerJam: 10_000,
      maksVerifikasiPerIpPerMenit: 10_000,
    },
    sesiHari: 30,
    sesiIdleHari: 14,
    originDiizinkan: [],
  };

  function rakit(o: { tanpaLogin?: boolean; batasBayar?: number; gatewayPalsu?: boolean } = {}) {
    const repoBayar = buatRepoPembayaran(db);
    const gw = new LogGateway({ ttlKodeMs: 5 * 60_000 });
    const layanan = new LayananMasukPembeli({
      repo: buatRepoMasukPembeli(db),
      gateway: gw,
      konfig,
    });
    // Sama dengan server.ts: login nonaktif → tanpa `autentikasi` (bawaan 401).
    const auth = o.tanpaLogin ? {} : { autentikasi: buatAutentikasiPembeli(layanan) };
    const app = buatApp({
      logger: false,
      masuk: o.tanpaLogin ? null : { layanan, originDiizinkan: [] },
      saldo: { repo: buatRepoSaldo(db), ...auth },
      tagihan: {
        // Gateway palsu (memori, tidak bisa dibayar) HANYA untuk tes jalur sukses.
        layanan: o.gatewayPalsu
          ? new LayananBayar({
              repo: repoBayar,
              gateway: new GatewayPalsu({ kanalVa: ["BNI"] }),
              namaMerchant: "PT Uji Merchant",
            })
          : null,
        repoBaca: repoBayar,
        ...auth,
        ...(o.batasBayar === undefined ? {} : { batasBayarPerAkunPerMenit: o.batasBayar }),
      },
    });
    /** Login OTP penuh; mengembalikan cookie, token CSRF, dan id akun. */
    const masuk = async () => {
      const nomor = nomorBaru();
      await app.inject({
        method: "POST",
        url: "/api/masuk/otp",
        headers: JSON_H,
        payload: { nomorHp: nomor },
      });
      const r = await app.inject({
        method: "POST",
        url: "/api/masuk/verifikasi",
        headers: JSON_H,
        payload: { nomorHp: nomor, kode: gw.ambilKodeTerakhir(nomor) ?? "" },
      });
      expect(r.statusCode).toBe(200);
      const daftar = ([] as string[]).concat(r.headers["set-cookie"] ?? []);
      const token = /^__Host-nekat_sesi=([^;]+)/.exec(daftar.join("\n"))?.[1] ?? "";
      const [a] = await q("SELECT id FROM akun WHERE nomor_hp_e164 = $1", [nomor]);
      return {
        cookie: `${COOKIE_SESI_PEMBELI}=${token}`,
        csrf: r.json<{ csrfToken: string }>().csrfToken,
        akunId: String(a?.["id"]),
      };
    };
    const saldo = (cookie?: string) =>
      app.inject({ method: "GET", url: "/api/saldo", headers: cookie ? { cookie } : {} });
    const status = (cookie?: string) =>
      app.inject({
        method: "GET",
        url: `/api/tagihan/${TAGIHAN_ASING}/pembayaran`,
        headers: cookie ? { cookie } : {},
      });
    const bayar = (cookie?: string, csrf?: string, tagihanId = TAGIHAN_ASING) =>
      app.inject({
        method: "POST",
        url: `/api/tagihan/${tagihanId}/bayar`,
        headers: {
          ...JSON_H,
          ...(cookie ? { cookie } : {}),
          ...(csrf ? { "x-csrf-token": csrf } : {}),
        },
        payload: { metode: "QRIS" },
      });
    return { app, masuk, saldo, status, bayar };
  }

  beforeAll(async () => {
    const a = buatDb(URL_UJI ?? "");
    await a.$client.query(`CREATE DATABASE ${namaDb}`);
    await tutupDb(a);
    const u = new URL(URL_UJI ?? "");
    u.pathname = `/${namaDb}`;
    db = buatDb(u.toString());
    await jalankanMigrasi(db);
    await jalankanSeed(db);
  });

  afterAll(async () => {
    await tutupDb(db);
    const a = buatDb(URL_UJI ?? "");
    await a.$client.query(`DROP DATABASE IF EXISTS ${namaDb} WITH (FORCE)`);
    await tutupDb(a);
  });

  it("login tidak dikonfigurasi: saldo & tagihan 401 walau cookie dikirim (gagal tertutup)", async () => {
    const t = rakit({ tanpaLogin: true });
    const cookie = `${COOKIE_SESI_PEMBELI}=token-palsu-uji-0123456789`;
    expect((await t.saldo(cookie)).statusCode).toBe(401);
    expect((await t.status(cookie)).statusCode).toBe(401);
    expect((await t.bayar(cookie, "csrf-palsu-uji")).statusCode).toBe(401);
  });

  it("sesi sah: saldo 200 untuk akun sesi; tagihan GET lolos autentikasi (404 milik akun lain/tidak ada)", async () => {
    const t = rakit();
    expect((await t.saldo()).statusCode).toBe(401);
    expect((await t.status()).statusCode).toBe(401);
    const s = await t.masuk();
    const r = await t.saldo(s.cookie);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ saldoRp: 0, entri: [] });
    expect(r.headers["cache-control"]).toBe("no-store");
    const g = await t.status(s.cookie);
    expect(g.statusCode).toBe(404);
    expect(g.json()).toMatchObject({ kode: "TAGIHAN_TIDAK_DITEMUKAN" });
  });

  it("POST bayar: tanpa sesi 401, tanpa/salah CSRF 403 CSRF_TIDAK_VALID, CSRF benar lolos (503 gateway nonaktif)", async () => {
    const t = rakit();
    const s = await t.masuk();
    expect((await t.bayar()).statusCode).toBe(401);
    const tanpa = await t.bayar(s.cookie);
    expect(tanpa.statusCode).toBe(403);
    expect(tanpa.json()).toMatchObject({ kode: "CSRF_TIDAK_VALID" });
    const salah = await t.bayar(s.cookie, "csrf-salah-uji");
    expect(salah.statusCode).toBe(403);
    // CSRF sesi lain tidak berlaku untuk sesi ini.
    const lain = await t.masuk();
    expect((await t.bayar(s.cookie, lain.csrf)).statusCode).toBe(403);
    const ok = await t.bayar(s.cookie, s.csrf);
    expect(ok.statusCode).toBe(503);
    expect(ok.json()).toMatchObject({ kode: "PEMBAYARAN_GANGGUAN" });
  });

  it("TC-GO-48 + C16-01: akun DIBEKUKAN boleh GET saldo & status tagihan; mutasi 403; /api/saya 200; aktif lagi → lolos", async () => {
    const t = rakit();
    const s = await t.masuk();
    await q(`UPDATE akun SET status = 'DIBEKUKAN', dibekukan_alasan = 'uji' WHERE id = $1`, [
      s.akunId,
    ]);
    // C16-01 (DIPUTUSKAN 2026-12-24 sementara): baca saja.
    const sb = await t.saldo(s.cookie);
    expect(sb.statusCode).toBe(200);
    expect(sb.json()).toMatchObject({ saldoRp: expect.any(Number) as number });
    // Lolos autentikasi & sampai ke repo: tagihan akun lain → 404 (bukan 401/403).
    const st = await t.status(s.cookie);
    expect(st.statusCode).toBe(404);
    expect(st.json()).toMatchObject({ kode: "TAGIHAN_TIDAK_DITEMUKAN" });
    const bayar = await t.bayar(s.cookie, s.csrf);
    expect(bayar.statusCode).toBe(403);
    expect(bayar.json()).toMatchObject({ kode: "AKUN_DIBEKUKAN" });
    const saya = await t.app.inject({
      method: "GET",
      url: "/api/saya",
      headers: { cookie: s.cookie },
    });
    expect(saya.statusCode).toBe(200);
    expect(saya.json()).toMatchObject({ akun: { status: "DIBEKUKAN" } });
    await q(`UPDATE akun SET status = 'AKTIF', dibekukan_alasan = NULL WHERE id = $1`, [s.akunId]);
    expect((await t.saldo(s.cookie)).statusCode).toBe(200);
  });

  it("C16-02: akun DIHAPUS → SEMUA sesi dicabut (401 di semua rute pembeli & /api/saya); keluar tetap 204", async () => {
    const t = rakit();
    const s = await t.masuk();
    const s2 = await t.masuk();
    // Sesi kedua milik akun yang sama (perangkat lain).
    await q(`UPDATE sesi SET akun_id = $1 WHERE akun_id = $2`, [s.akunId, s2.akunId]);
    await q(`UPDATE akun SET status = 'DIHAPUS' WHERE id = $1`, [s.akunId]);
    const sisa = await q(
      `SELECT count(*)::int AS n FROM sesi WHERE akun_id = $1 AND dicabut_pada IS NULL`,
      [s.akunId],
    );
    expect(sisa[0]?.["n"]).toBe(0);
    for (const c of [s, s2]) {
      for (const r of [
        await t.saldo(c.cookie),
        await t.status(c.cookie),
        await t.bayar(c.cookie, c.csrf),
      ]) {
        expect(r.statusCode).toBe(401);
      }
    }
    const saya = await t.app.inject({
      method: "GET",
      url: "/api/saya",
      headers: { cookie: s.cookie },
    });
    expect(saya.statusCode).toBe(401);
    const keluar = await t.app.inject({
      method: "POST",
      url: "/api/keluar",
      headers: { ...JSON_H, cookie: s.cookie, "x-csrf-token": s.csrf },
      payload: {},
    });
    expect(keluar.statusCode).toBe(204);

    // Pembekuan TIDAK mencabut sesi (C16-02).
    const s3 = await t.masuk();
    await q(`UPDATE akun SET status = 'DIBEKUKAN', dibekukan_alasan = 'uji' WHERE id = $1`, [
      s3.akunId,
    ]);
    const hidup = await q(
      `SELECT count(*)::int AS n FROM sesi WHERE akun_id = $1 AND dicabut_pada IS NULL`,
      [s3.akunId],
    );
    expect(hidup[0]?.["n"]).toBe(1);
  });

  it("X-06: POST bayar dibatasi per akun dengan sesi nyata (429 + Retry-After), akun lain tidak terpengaruh", async () => {
    const t = rakit({ batasBayar: 2 });
    const a = await t.masuk();
    const b = await t.masuk();
    expect((await t.bayar(a.cookie, a.csrf)).statusCode).toBe(503);
    expect((await t.bayar(a.cookie, a.csrf)).statusCode).toBe(503);
    const lebih = await t.bayar(a.cookie, a.csrf);
    expect(lebih.statusCode).toBe(429);
    expect(lebih.json()).toMatchObject({ kode: "TERLALU_SERING" });
    expect(Number(lebih.headers["retry-after"])).toBeGreaterThanOrEqual(1);
    expect((await t.bayar(b.cookie, b.csrf)).statusCode).toBe(503);
    // CSRF gagal ditolak sebelum batas laju (403, tidak menghabiskan jatah akun lain).
    expect((await t.bayar(b.cookie)).statusCode).toBe(403);
    expect((await t.bayar(b.cookie, b.csrf)).statusCode).toBe(503);
  });

  it("jalur sukses: POST bayar dengan sesi + CSRF (gateway palsu) → 200 instruksi QRIS; akun lain 404", async () => {
    const t = rakit({ gatewayPalsu: true });
    const s = await t.masuk();
    const satu = async (sql: string) => String((await q(sql))[0]?.["id"]);
    const gudang = await satu(
      "INSERT INTO gudang (kode_konfig, nama, jenis) VALUES ('g-t016c', 'Gudang', 'PUSAT') RETURNING id",
    );
    const zona = await satu(
      `INSERT INTO zona (kode_konfig, nama_kelurahan, gudang_id) VALUES ('z-t016c', 'Kelurahan Uji', '${gudang}') RETURNING id`,
    );
    const slot = await satu(`INSERT INTO slot_kirim (zona_id, tanggal, mulai, selesai, cut_off_pada)
      VALUES ('${zona}', '2026-12-30', '09:00', '12:00', '2026-12-29T00:00:00Z') RETURNING id`);
    const grup =
      await satu(`INSERT INTO grup (kode_link, host_akun_id, zona_id, slot_kirim_id, gudang_id)
      VALUES ('TCSRF2', '${s.akunId}', '${zona}', '${slot}', '${gudang}') RETURNING id`);
    const inv =
      await satu(`INSERT INTO invoice (nomor, grup_id, pembayar_akun_id, diterbitkan_pada, ttl_menit,
        kedaluwarsa_pada, subtotal_barang_rp, total_rp, saldo_dipakai_rp, sisa_bayar_rp)
      VALUES ('INV-T016C-1', '${grup}', '${s.akunId}', date_trunc('second', now()), 60,
        date_trunc('second', now()) + interval '60 minutes', 50000, 50000, 0, 50000) RETURNING id`);

    const r = await t.bayar(s.cookie, s.csrf, inv);
    expect(r.statusCode).toBe(200);
    expect(r.headers["cache-control"]).toBe("no-store");
    const d = tagihanBayarSchema.parse(r.json());
    expect(d.tagihan.id).toBe(inv);
    expect(d.pembayaran).toMatchObject({ metode: "QRIS", status: "MENUNGGU", jumlahRp: 50_000 });
    // Tanpa CSRF tetap 403 walau tagihan milik sendiri; akun lain → 404 (tidak bocor).
    expect((await t.bayar(s.cookie, undefined, inv)).statusCode).toBe(403);
    const lain = await t.masuk();
    expect((await t.bayar(lain.cookie, lain.csrf, inv)).statusCode).toBe(404);
  });
});
