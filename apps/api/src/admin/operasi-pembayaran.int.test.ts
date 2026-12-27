// Tes integrasi T-065 terhadap PostgreSQL NYATA lewat HTTP: rute /api/admin/tinjauan/:id/{operasi,tutup-tagihan,
// lepas-dana}(/putuskan) dengan login kata sandi + TOTP dan izin dari seed DB (owner/admin), serta rute pembeli
// POST /api/tagihan/:id/bayar-saldo & GET status untuk akun dibekukan (C16-01). SEMUA DATA FIKTIF.
import {
  buatRepoAdminGrup,
  buatRepoAdminKatalog,
  buatRepoAuthAdmin,
  buatRepoBayarSaldo,
  buatRepoKonfirmasi,
  buatRepoOperasiPembayaran,
  buatRepoPembayaran,
} from "@nekat/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  siapkanFixturPembayaran,
  type FixturPembayaran,
  type TagihanUji,
} from "../../../../packages/db/src/repo/fixture-pembayaran.test-util.js";
import { buatApp } from "../app.js";
import { buatAdminBaru } from "./buat-admin.js";
import { COOKIE_PRA, COOKIE_SESI } from "./http-util.js";
import { buatRahasiaTotp, kodeTotp, langkahTotp } from "./kripto.js";
import { LayananAuthAdmin } from "./layanan-auth.js";
import { KONFIG_UJI } from "./palsu.test-util.js";

const URL_ADMIN = process.env["DATABASE_URL_TEST"];
const SCRYPT_UJI = { logN: 10, r: 8, p: 1 };
const SANDI = "kata-sandi-integrasi-t065";
const ORIGIN = "https://nekat.contoh";

function cookieDari(setCookie: string | string[] | undefined, nama: string): string {
  const daftar = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  for (const c of daftar) {
    const m = new RegExp(`^${nama}=([^;]*)`).exec(c);
    if (m?.[1]) return m[1];
  }
  return "";
}

describe.skipIf(!URL_ADMIN)("T-065 operasi pembayaran lewat HTTP (PostgreSQL nyata)", () => {
  let fx: FixturPembayaran;
  let jam = new Date();
  let app: ReturnType<typeof buatApp>;
  type Header = Record<string, string>;
  const rahasia = { owner: buatRahasiaTotp(), owner2: buatRahasiaTotp(), admin: buatRahasiaTotp() };
  const hp = { owner: "+6281300006501", owner2: "+6281300006502", admin: "+6281300006503" };
  const sesi: Record<keyof typeof rahasia, Header> = { owner: {}, owner2: {}, admin: {} };

  const totp = (r: Buffer) => {
    jam = new Date(jam.getTime() + 31_000);
    return kodeTotp(r, langkahTotp(jam));
  };

  async function masuk(nomor: string, r: Buffer): Promise<Header> {
    const r1 = await app.inject({
      method: "POST",
      url: "/api/admin/masuk",
      headers: { origin: ORIGIN },
      payload: { nomorHp: nomor, kataSandi: SANDI },
    });
    const pra = cookieDari(r1.headers["set-cookie"], COOKIE_PRA);
    const r2 = await app.inject({
      method: "POST",
      url: "/api/admin/masuk/totp",
      headers: {
        cookie: `${COOKIE_PRA}=${pra}`,
        "x-csrf-token": r1.json<{ csrfToken: string }>().csrfToken,
        origin: ORIGIN,
      },
      payload: { kode: totp(r) },
    });
    expect(r2.statusCode).toBe(200);
    return {
      cookie: `${COOKIE_SESI}=${cookieDari(r2.headers["set-cookie"], COOKIE_SESI)}`,
      "x-csrf-token": r2.json<{ csrfToken: string }>().csrfToken,
      origin: ORIGIN,
    };
  }

  const minta = (h: Header, method: "GET" | "POST", url: string, payload?: object) =>
    app.inject({ method, url, headers: h, ...(payload ? { payload } : {}) });

  async function nominalBeda(t: TagihanUji, jumlahGatewayRp: number) {
    const pid = await fx.buatPembayaran(t);
    await buatRepoKonfirmasi(fx.db).terapkan({
      pembayaranId: pid,
      konfirmasi: {
        status: "PAID",
        cocok: false,
        paidAt: new Date(),
        jumlahGatewayRp,
        mataUang: "IDR",
      },
      sekarang: new Date(),
      event: null,
      diterimaPada: null,
    });
    const r = await fx.q(
      `SELECT id FROM antrean_tinjauan WHERE jenis = 'NOMINAL_TIDAK_COCOK' AND entitas_id = '${pid}'`,
    );
    return { pembayaranId: pid, tinjauanId: String(r[0]?.["id"]) };
  }

  beforeAll(async () => {
    fx = await siapkanFixturPembayaran(URL_ADMIN ?? "", "nekat_uji_t065_api");
    const repoAuth = buatRepoAuthAdmin(fx.db);
    for (const [k, peran] of [
      ["owner", "owner"],
      ["owner2", "owner"],
      ["admin", "admin"],
    ] as const) {
      await buatAdminBaru(
        repoAuth,
        KONFIG_UJI,
        {
          nama: `Uji ${k}`,
          nomorHpE164: hp[k],
          peran,
          kataSandi: SANDI,
          rahasiaTotp: rahasia[k],
          kodeKonfirmasi: kodeTotp(rahasia[k], langkahTotp(jam)),
        },
        { sekarang: jam, scrypt: SCRYPT_UJI },
      );
    }
    const autentikasi = (req: { headers: Record<string, unknown> }) => {
      const h = req.headers["x-uji-akun"];
      if (typeof h !== "string") return Promise.resolve(null);
      const beku = req.headers["x-uji-beku"] === "1";
      return Promise.resolve(
        beku ? { tolak: "AKUN_DIBEKUKAN" as const, akunId: h } : { akunId: h },
      );
    };
    app = buatApp({
      logger: false,
      tagihan: {
        layanan: null,
        repoBaca: buatRepoPembayaran(fx.db),
        repoBayarSaldo: buatRepoBayarSaldo(fx.db),
        autentikasi,
      },
      admin: {
        auth: new LayananAuthAdmin({
          repo: repoAuth,
          konfig: KONFIG_UJI,
          sekarang: () => jam,
          scrypt: SCRYPT_UJI,
        }),
        katalog: buatRepoAdminKatalog(fx.db),
        grup: buatRepoAdminGrup(fx.db),
        operasiPembayaran: buatRepoOperasiPembayaran(fx.db),
        sumberInventori: "local",
        originDiizinkan: KONFIG_UJI.originDiizinkan,
      },
    });
    for (const k of ["owner", "owner2", "admin"] as const) sesi[k] = await masuk(hp[k], rahasia[k]);
  }, 60_000);

  afterAll(async () => {
    await app.close();
    await fx.tutup();
  });

  it("AG-01: izin seed — admin boleh mengajukan, hanya owner yang memutus; owner tidak bisa memutus pengajuannya sendiri", async () => {
    const izin = await fx.q(
      `SELECT peran_kode, izin_kode FROM peran_izin WHERE izin_kode IN
        ('tagihan.tutup_ajukan','tagihan.tutup_setujui','dana.lepas_ajukan','dana.lepas_setujui') ORDER BY 2, 1`,
    );
    expect(izin).toEqual([
      // T-072 AG-01: operasional_senior = izin admin (mengajukan, tidak memutus).
      { peran_kode: "admin", izin_kode: "dana.lepas_ajukan" },
      { peran_kode: "operasional_senior", izin_kode: "dana.lepas_ajukan" },
      { peran_kode: "owner", izin_kode: "dana.lepas_ajukan" },
      { peran_kode: "owner", izin_kode: "dana.lepas_setujui" },
      { peran_kode: "admin", izin_kode: "tagihan.tutup_ajukan" },
      { peran_kode: "operasional_senior", izin_kode: "tagihan.tutup_ajukan" },
      { peran_kode: "owner", izin_kode: "tagihan.tutup_ajukan" },
      { peran_kode: "owner", izin_kode: "tagihan.tutup_setujui" },
    ]);
  });

  it("tutup tagihan lewat panel: CSRF/TOTP/izin/four-eyes dijaga; disetujui owner → LUNAS; bayar ulang terbuka hanya sesuai aturan", async () => {
    const t = await fx.buatTagihan({ totalRp: 80_000 });
    const { tinjauanId } = await nominalBeda(t, 80_000 + 250);
    const url = `/api/admin/tinjauan/${tinjauanId}`;
    const d0 = await minta(sesi.admin, "GET", `${url}/operasi`);
    expect(d0.statusCode).toBe(200);
    const det = d0.json<{
      tinjauan: { versi: string };
      bolehAjukan: boolean;
      bolehPutuskan: boolean;
      rencana: { TERIMA_NOMINAL: { jumlahSaldoRp: number } };
    }>();
    expect(det).toMatchObject({ bolehAjukan: true, bolehPutuskan: false });
    expect(det.rencana.TERIMA_NOMINAL.jumlahSaldoRp).toBe(250);
    const isi = {
      versiSebelum: det.tinjauan.versi,
      tindakan: "TERIMA_NOMINAL",
      jumlahDiterimaRp: 80_250,
      alasan: "nominal sesuai dasbor Xendit",
    };
    // Tanpa CSRF → 403, TOTP salah → 403, keduanya tanpa efek.
    const tanpaCsrf = await app.inject({
      method: "POST",
      url: `${url}/tutup-tagihan`,
      headers: { cookie: sesi.admin["cookie"] ?? "", origin: ORIGIN },
      payload: { ...isi, kodeTotp: totp(rahasia.admin) },
    });
    expect(tanpaCsrf.statusCode).toBe(403);
    const salahTotp = await minta(sesi.admin, "POST", `${url}/tutup-tagihan`, {
      ...isi,
      kodeTotp: "000000",
    });
    expect(salahTotp.statusCode).toBe(403);
    expect(salahTotp.json()).toMatchObject({ kode: "TOTP_TIDAK_VALID" });
    expect(
      (await fx.q(`SELECT 1 FROM pengajuan_tinjauan WHERE tinjauan_id = '${tinjauanId}'`)).length,
    ).toBe(0);
    // Nominal konfirmasi salah → 422 sebelum TOTP dipakai.
    const beda = await minta(sesi.admin, "POST", `${url}/tutup-tagihan`, {
      ...isi,
      jumlahDiterimaRp: 80_000,
      kodeTotp: "123456",
    });
    expect(beda.statusCode).toBe(422);

    const aju = await minta(sesi.admin, "POST", `${url}/tutup-tagihan`, {
      ...isi,
      kodeTotp: totp(rahasia.admin),
    });
    expect(aju.statusCode).toBe(200);
    const ja = aju.json<{ pengajuanId: string; versi: string; status: string }>();
    expect(ja.status).toBe("MENUNGGU_PERSETUJUAN");
    // Admin tidak punya izin memutus (AG-01).
    const admPutus = await minta(sesi.admin, "POST", `${url}/tutup-tagihan/putuskan`, {
      versiSebelum: ja.versi,
      pengajuanId: ja.pengajuanId,
      setuju: true,
      alasan: "uji izin",
      kodeTotp: totp(rahasia.admin),
    });
    expect(admPutus.statusCode).toBe(403);
    expect(admPutus.json()).toMatchObject({ kode: "TANPA_IZIN" });
    const dOwner = (await minta(sesi.owner, "GET", `${url}/operasi`)).json<{
      bolehPutuskan: boolean;
    }>();
    expect(dOwner.bolehPutuskan).toBe(true);
    const ok = await minta(sesi.owner, "POST", `${url}/tutup-tagihan/putuskan`, {
      versiSebelum: ja.versi,
      pengajuanId: ja.pengajuanId,
      setuju: true,
      alasan: "bukti Xendit cocok",
      kodeTotp: totp(rahasia.owner),
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({
      statusInvoice: "LUNAS",
      statusPembayaran: "LUNAS",
      jumlahSaldoRp: 250,
    });
    const log = await minta(sesi.owner, "GET", "/api/admin/log?entitasJenis=pengajuan_tinjauan");
    expect(log.statusCode).toBe(200);
    expect(log.json<{ log: unknown[] }>().log.length).toBeGreaterThanOrEqual(2);
    // Tinjauan antrean menampilkan tindakan TUTUP_TAGIHAN hanya selama TERBUKA.
    const ant = await minta(
      sesi.admin,
      "GET",
      "/api/admin/tinjauan?jenis=NOMINAL_TIDAK_COCOK&status=SELESAI",
    );
    expect(ant.statusCode).toBe(200);
    const baris = ant
      .json<{ tinjauan: { id: string; tindakan: string[] }[] }>()
      .tinjauan.find((x) => x.id === tinjauanId);
    expect(baris?.tindakan).toEqual([]);
  });

  it("owner tidak bisa memutus pengajuannya sendiri (422 sebelum TOTP); owner lain bisa; KEMBALIKAN → saldo → bayar-saldo", async () => {
    const t = await fx.buatTagihan({ totalRp: 60_000 });
    const { tinjauanId } = await nominalBeda(t, 61_000);
    const url = `/api/admin/tinjauan/${tinjauanId}`;
    const v = (await minta(sesi.owner, "GET", `${url}/operasi`)).json<{
      tinjauan: { versi: string };
    }>().tinjauan.versi;
    const aju = (
      await minta(sesi.owner, "POST", `${url}/tutup-tagihan`, {
        versiSebelum: v,
        tindakan: "KEMBALIKAN_KE_SALDO",
        jumlahDiterimaRp: 61_000,
        alasan: "pembeli minta dikembalikan",
        kodeTotp: totp(rahasia.owner),
      })
    ).json<{ pengajuanId: string; versi: string }>();
    const sendiri = await minta(sesi.owner, "POST", `${url}/tutup-tagihan/putuskan`, {
      versiSebelum: aju.versi,
      pengajuanId: aju.pengajuanId,
      setuju: true,
      alasan: "uji",
      kodeTotp: "123456",
    });
    expect(sendiri.statusCode).toBe(422);
    const ok = await minta(sesi.owner2, "POST", `${url}/tutup-tagihan/putuskan`, {
      versiSebelum: aju.versi,
      pengajuanId: aju.pengajuanId,
      setuju: true,
      alasan: "disetujui",
      kodeTotp: totp(rahasia.owner2),
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({
      statusPembayaran: "LUNAS_TERLAMBAT",
      statusInvoice: "DITERBITKAN",
    });

    // Pembeli: GET status; bayar-saldo dengan nominal yang dilihat.
    const h = { "x-uji-akun": t.akunId };
    const st = await app.inject({
      method: "GET",
      url: `/api/tagihan/${t.invoiceId}/pembayaran`,
      headers: h,
    });
    expect(st.statusCode).toBe(200);
    expect(st.json()).toMatchObject({ pembayaran: { status: "LUNAS_TERLAMBAT" } });
    // C16-01: akun beku boleh GET, tidak boleh bayar-saldo.
    const beku = { ...h, "x-uji-beku": "1" };
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/api/tagihan/${t.invoiceId}/pembayaran`,
          headers: beku,
        })
      ).statusCode,
    ).toBe(200);
    const bekuBayar = await app.inject({
      method: "POST",
      url: `/api/tagihan/${t.invoiceId}/bayar-saldo`,
      headers: beku,
      payload: { jumlahDisetujuiRp: 60_000 },
    });
    expect(bekuBayar.statusCode).toBe(403);
    expect(bekuBayar.json()).toMatchObject({ kode: "AKUN_DIBEKUKAN" });
    const lunas = await app.inject({
      method: "POST",
      url: `/api/tagihan/${t.invoiceId}/bayar-saldo`,
      headers: h,
      payload: { jumlahDisetujuiRp: 60_000 },
    });
    expect(lunas.statusCode).toBe(200);
    expect(lunas.json()).toMatchObject({
      tagihan: { status: "LUNAS", sisaBayarRp: 0 },
      hasil: "OK",
    });
    const saldo = await fx.q(
      `SELECT saldo_rp::int AS s FROM akun_saldo WHERE akun_id = '${t.akunId}'`,
    );
    expect(saldo[0]?.["s"]).toBe(1_000);
    const lagi = await app.inject({
      method: "POST",
      url: `/api/tagihan/${t.invoiceId}/bayar-saldo`,
      headers: h,
      payload: { jumlahDisetujuiRp: 60_000 },
    });
    expect(lagi.statusCode).toBe(200);
  });
});
