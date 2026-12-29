// Tes integrasi T-062 (PK-11) kode ambil drop point terhadap PostgreSQL NYATA lewat HTTP: kode hanya untuk
// pemilik paket (IDOR), stabil antar bacaan, tersimpan terenkripsi + HMAC (bukan teks), salah berulang →
// dikunci + tinjauan, kode cocok → DITERIMA sekali (pakai ulang ditolak, paralel → satu), serah tanpa kode
// butuh TOTP, kunci env kosong/beda → gagal tertutup, trigger DB. SEMUA DATA FIKTIF.
import { randomBytes } from "node:crypto";
import {
  buatDb,
  buatRepoAdminKatalog,
  buatRepoAdminPengiriman,
  buatRepoAuthAdmin,
  buatRepoKodeAmbil,
  jalankanMigrasi,
  jalankanSeed,
  tutupDb,
  type Db,
  type PenyandiKodeAmbil,
} from "@nekat/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  siapkanFixtureGrupAdmin,
  type FixtureGrupAdmin,
} from "../../../../packages/db/src/repo/fixture-grup-admin.test-util.js";
import {
  grupTerkunciUji,
  terimaSemuaPicking,
  type GrupTerkunciUji,
} from "../../../../packages/db/src/repo/fixture-pengiriman.test-util.js";
import { buatAdminBaru } from "../admin/buat-admin.js";
import { COOKIE_PRA, COOKIE_SESI } from "../admin/http-util.js";
import { buatRahasiaTotp, kodeTotp, langkahTotp } from "../admin/kripto.js";
import { LayananAuthAdmin } from "../admin/layanan-auth.js";
import { KONFIG_UJI } from "../admin/palsu.test-util.js";
import { buatApp } from "../app.js";
import { buatPenyandiKodeAmbil } from "./kripto.js";

const URL_ADMIN = process.env["DATABASE_URL_TEST"];
const SCRYPT_UJI = { logN: 10, r: 8, p: 1 };
const SANDI = "kata-sandi-integrasi-kode-ambil";
const ORIGIN = "https://nekat.contoh";
const HP_ADMIN = "+6281300000862";

function cookieDari(setCookie: string | string[] | undefined, nama: string): string {
  const daftar = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  for (const c of daftar) {
    const m = new RegExp(`^${nama}=([^;]*)`).exec(c);
    if (m?.[1]) return m[1];
  }
  return "";
}

describe.skipIf(!URL_ADMIN)("kode ambil drop point T-062 (PostgreSQL nyata)", () => {
  let db: Db;
  let fx: FixtureGrupAdmin;
  const namaDb = `nekat_uji_kode_ambil_${randomBytes(4).toString("hex")}`;
  let jam = new Date();
  const rahasia = buatRahasiaTotp();
  const KUNCI_A = randomBytes(32);
  const penyandi = buatPenyandiKodeAmbil(KUNCI_A);
  type Header = Record<string, string>;
  let slot = "";
  let g: GrupTerkunciUji;

  /** Autentikasi pembeli uji: akun dari header (sesi OTP nyata diuji di masuk/akses-lintas-akun). */
  const autentikasi = (req: { headers: Record<string, unknown> }) => {
    const a = req.headers["x-uji-akun"];
    return Promise.resolve(typeof a === "string" ? { akunId: a } : null);
  };

  function rakit(o: { penyandi: PenyandiKodeAmbil | null }) {
    return buatApp({
      logger: false,
      admin: {
        auth: new LayananAuthAdmin({
          repo: buatRepoAuthAdmin(db),
          konfig: KONFIG_UJI,
          sekarang: () => jam,
          scrypt: SCRYPT_UJI,
        }),
        katalog: buatRepoAdminKatalog(db),
        pengiriman: buatRepoAdminPengiriman(db, { kodeAmbil: o.penyandi }),
        kodeAmbilAktif: o.penyandi !== null,
        batasSerahKodePerMenit: 1_000,
        sumberInventori: "local",
        originDiizinkan: KONFIG_UJI.originDiizinkan,
      },
      kodeAmbil: {
        repo: o.penyandi ? buatRepoKodeAmbil(db, o.penyandi) : null,
        autentikasi,
      },
    });
  }
  let app: ReturnType<typeof rakit>;
  let adm: Header = {};

  const totp = () => {
    jam = new Date(jam.getTime() + 31_000);
    return kodeTotp(rahasia, langkahTotp(jam));
  };

  async function masuk(a: ReturnType<typeof rakit>): Promise<Header> {
    const r1 = await a.inject({
      method: "POST",
      url: "/api/admin/masuk",
      headers: { origin: ORIGIN },
      payload: { nomorHp: HP_ADMIN, kataSandi: SANDI },
    });
    const r2 = await a.inject({
      method: "POST",
      url: "/api/admin/masuk/totp",
      headers: {
        cookie: `${COOKIE_PRA}=${cookieDari(r1.headers["set-cookie"], COOKIE_PRA)}`,
        "x-csrf-token": r1.json<{ csrfToken: string }>().csrfToken,
        origin: ORIGIN,
      },
      payload: { kode: totp() },
    });
    expect(r2.statusCode).toBe(200);
    return {
      cookie: `${COOKIE_SESI}=${cookieDari(r2.headers["set-cookie"], COOKIE_SESI)}`,
      "x-csrf-token": r2.json<{ csrfToken: string }>().csrfToken,
      origin: ORIGIN,
    };
  }

  const paketPeserta = async (pesertaId: string) =>
    (
      await fx.q(
        `SELECT id, status, (extract(epoch from diubah_pada) * 1000000)::bigint::text AS versi
           FROM paket WHERE peserta_id = $1`,
        [pesertaId],
      )
    )[0] ?? {};
  const anggota = (i: number) => {
    const a = g.anggota[i];
    if (!a) throw new Error("anggota uji tidak ada");
    return a;
  };
  const lihat = (a: ReturnType<typeof rakit>, akunId: string, pesertaId: string) =>
    a.inject({
      method: "GET",
      url: `/api/pesanan/${pesertaId}/kode-ambil`,
      headers: { "x-uji-akun": akunId },
    });
  async function ubah(pesertaId: string, ke: string, tambahan: object = {}) {
    const p = await paketPeserta(pesertaId);
    return app.inject({
      method: "POST",
      url: `/api/admin/pengiriman/slot/${slot}/paket/${String(p["id"])}/status`,
      headers: adm,
      payload: { ke, versiSebelum: String(p["versi"]), alasan: "uji kode ambil", ...tambahan },
    });
  }
  async function serah(pesertaId: string, kode: string, a = app, h = adm) {
    const p = await paketPeserta(pesertaId);
    return a.inject({
      method: "POST",
      url: `/api/admin/pengiriman/slot/${slot}/paket/${String(p["id"])}/serah-kode`,
      headers: h,
      payload: { kode, versiSebelum: String(p["versi"]) },
    });
  }
  const salahDari = (kode: string) => (kode.startsWith("2") ? "3" : "2") + kode.slice(1);

  beforeAll(async () => {
    const a = buatDb(URL_ADMIN ?? "");
    await a.$client.query(`CREATE DATABASE ${namaDb}`);
    await tutupDb(a);
    const u = new URL(URL_ADMIN ?? "");
    u.pathname = `/${namaDb}`;
    db = buatDb(u.toString());
    await jalankanMigrasi(db);
    await jalankanSeed(db);
    fx = await siapkanFixtureGrupAdmin(db, {
      cutOff: new Date(Date.now() - 86_400_000),
      awalan: randomBytes(3).toString("hex"),
    });
    await buatAdminBaru(
      buatRepoAuthAdmin(db),
      KONFIG_UJI,
      {
        nama: "Uji admin kode ambil",
        nomorHpE164: HP_ADMIN,
        peran: "owner",
        kataSandi: SANDI,
        rahasiaTotp: rahasia,
        kodeKonfirmasi: kodeTotp(rahasia, langkahTotp(jam)),
      },
      { sekarang: jam, scrypt: SCRYPT_UJI },
    );
    await fx.q(`UPDATE armada SET kapasitas_gram = 50000, aktif = true WHERE kode = 'PICKUP'`);
    slot = await fx.buatSlot();
    // 6 peserta: 0 antar rumah, 1–5 drop point.
    g = await grupTerkunciUji(fx, slot, [{}, {}, {}, {}, {}, {}], { antarRumah: [0] });
    await terimaSemuaPicking(db);
    app = rakit({ penyandi });
    adm = await masuk(app);
  }, 60_000);

  afterAll(async () => {
    await app.close();
    await tutupDb(db);
    const a = buatDb(URL_ADMIN ?? "");
    await a.$client.query(`DROP DATABASE IF EXISTS ${namaDb} WITH (FORCE)`);
    await tutupDb(a);
  });

  it("izin pengiriman.serah_kode dari migrasi (owner & admin); jenis tinjauan baru diterima CHECK", async () => {
    const izin = await fx.q(
      `SELECT peran_kode FROM peran_izin WHERE izin_kode = 'pengiriman.serah_kode' ORDER BY 1`,
    );
    // T-072 AG-01: operasional_senior = izin admin. T-078b: operasional_gudang (dibatasi cakupan gudang).
    expect(izin.map((r) => r["peran_kode"])).toEqual([
      "admin",
      "operasional_gudang",
      "operasional_senior",
      "owner",
    ]);
  });

  it("sebelum SIAP_DIAMBIL: status tampil, kode null, tidak ada baris kode", async () => {
    const a1 = anggota(1);
    const r = await lihat(app, a1.akunId, a1.pesertaId);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ statusPaket: "DIKEMAS", kode: null });
    expect(await fx.angka(`SELECT count(*)::int AS v FROM kode_ambil_paket`)).toBe(0);
    // Paket antar rumah: tanpa kode.
    const a0 = anggota(0);
    expect((await lihat(app, a0.akunId, a0.pesertaId)).json()).toMatchObject({ kode: null });
  });

  it("SIAP_DIAMBIL: pemilik melihat kode (stabil), tersimpan terenkripsi + HMAC; akun lain 404 identik", async () => {
    for (const i of [1, 2, 3, 4, 5])
      expect((await ubah(anggota(i).pesertaId, "SIAP_DIAMBIL")).statusCode).toBe(200);
    const a1 = anggota(1);
    const r1 = await lihat(app, a1.akunId, a1.pesertaId);
    expect(r1.statusCode).toBe(200);
    expect(r1.headers["cache-control"]).toBe("no-store");
    const isi = r1.json<{ kode: string; statusPaket: string; namaDropPoint: string | null }>();
    expect(isi.statusPaket).toBe("SIAP_DIAMBIL");
    expect(isi.kode).toMatch(/^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$/);
    expect(isi.namaDropPoint).toBeTruthy();
    const r2 = await lihat(app, a1.akunId, a1.pesertaId);
    expect(r2.json<{ kode: string }>().kode).toBe(isi.kode);
    // Penyimpanan: bukan teks; HMAC 32 byte.
    const p1 = await paketPeserta(a1.pesertaId);
    const [baris] = await fx.q(
      `SELECT encode(kode_sandi, 'escape') AS s, octet_length(kode_hmac) AS h, versi_kunci FROM kode_ambil_paket
        WHERE paket_id = $1`,
      [p1["id"]],
    );
    expect(String(baris?.["s"])).not.toContain(isi.kode);
    expect(baris).toMatchObject({ h: 32, versi_kunci: 1 });
    // IDOR: akun peserta 2 memakai id peserta 1 → 404 sama persis dengan id acak; tidak membuat kode.
    const a2 = anggota(2);
    const idor = await lihat(app, a2.akunId, a1.pesertaId);
    const acak = await lihat(app, a2.akunId, "0190f1a2-0000-7000-8000-00000000beef");
    expect(idor.statusCode).toBe(404);
    expect(idor.body).toBe(acak.body);
    expect(idor.body).not.toContain(isi.kode);
    // Kode peserta 2 berbeda (acak per paket).
    const k2 = (await lihat(app, a2.akunId, a2.pesertaId)).json<{ kode: string }>().kode;
    expect(k2).not.toBe(isi.kode);
    // Panel admin: keadaan kode ada, kode/sandi TIDAK pernah dikirim.
    const d = await app.inject({
      method: "GET",
      url: `/api/admin/pengiriman/slot/${slot}`,
      headers: adm,
    });
    expect(d.statusCode).toBe(200);
    expect(d.body).not.toContain(isi.kode);
    expect(d.body).not.toContain(k2);
    const pk = d
      .json<{ paket: { id: string; kodeAmbil: unknown }[]; bolehSerahKode: boolean }>()
      .paket.find((x) => x.id === p1["id"]);
    expect(pk?.kodeAmbil).toEqual({ dipakai: false, terkunciSampai: null, diblokir: false });
    expect(d.json<{ bolehSerahKode: boolean }>().bolehSerahKode).toBe(true);
  });

  it("salah berulang: sisa berkurang, ke-5 → 423 + tinjauan + audit; kode benar saat terkunci tetap 423", async () => {
    const a1 = anggota(1);
    const kode = (await lihat(app, a1.akunId, a1.pesertaId)).json<{ kode: string }>().kode;
    const salah = salahDari(kode);
    for (let i = 4; i >= 1; i--) {
      const r = await serah(a1.pesertaId, salah);
      expect(r.statusCode).toBe(422);
      expect(r.json()).toMatchObject({ kode: "KODE_AMBIL_SALAH", sisaPercobaan: i });
    }
    const kunci = await serah(a1.pesertaId, salah);
    expect(kunci.statusCode).toBe(423);
    expect(kunci.json<{ kode: string }>().kode).toBe("KODE_AMBIL_TERKUNCI");
    const benarTerkunci = await serah(a1.pesertaId, kode);
    expect(benarTerkunci.statusCode).toBe(423);
    const p1 = await paketPeserta(a1.pesertaId);
    expect(p1["status"]).toBe("SIAP_DIAMBIL");
    const [k] = await fx.q(
      `SELECT percobaan_gagal, gagal_total, terkunci_sampai > now() AS terkunci FROM kode_ambil_paket
        WHERE paket_id = $1`,
      [p1["id"]],
    );
    expect(k).toEqual({ percobaan_gagal: 0, gagal_total: 5, terkunci: true });
    expect(
      await fx.angka(
        `SELECT count(*)::int AS v FROM antrean_tinjauan
          WHERE jenis = 'KODE_AMBIL_TERKUNCI' AND entitas_id = $1 AND status = 'TERBUKA'`,
        [p1["id"]],
      ),
    ).toBe(1);
    expect(
      await fx.angka(
        `SELECT count(*)::int AS v FROM log_audit WHERE jenis = 'KODE_AMBIL_TERKUNCI' AND ref_id = $1`,
        [p1["id"]],
      ),
    ).toBe(1);
    // Pembeli melihat kunci sementara; setiap percobaan tercatat log_admin TANPA kode.
    expect(
      (await lihat(app, a1.akunId, a1.pesertaId)).json<{ terkunciSampai: string | null }>()
        .terkunciSampai,
    ).not.toBeNull();
    const log = await fx.q(
      `SELECT izin_kode, sesudah FROM log_admin WHERE entitas_jenis = 'paket' AND entitas_id = $1
          AND sesudah ? 'serahKode' ORDER BY id`,
      [p1["id"]],
    );
    expect(log).toHaveLength(6);
    expect(log.every((l) => l["izin_kode"] === "pengiriman.serah_kode")).toBe(true);
    const semuaLog = JSON.stringify(await fx.q(`SELECT sebelum, sesudah, alasan FROM log_admin`));
    expect(semuaLog).not.toContain(kode);
    expect(semuaLog).not.toContain(salah);
    expect(JSON.stringify(await fx.q(`SELECT data FROM log_audit`))).not.toContain(kode);
  });

  it("kunci lewat → kode benar: DITERIMA + WA-14 + tinjauan ditutup; pakai ulang ditolak; pembeli tanpa kode", async () => {
    const a1 = anggota(1);
    const kode = (await lihat(app, a1.akunId, a1.pesertaId)).json<{ kode: string }>().kode;
    const p1 = await paketPeserta(a1.pesertaId);
    await fx.q(
      `UPDATE kode_ambil_paket SET terkunci_sampai = now() - interval '1 minute' WHERE paket_id = $1`,
      [p1["id"]],
    );
    const ok = await serah(a1.pesertaId, kode.toLowerCase());
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ status: "DITERIMA", grupSelesai: false });
    const [ps] = await fx.q(
      `SELECT p.status, pg.status AS sp FROM paket p JOIN peserta_grup pg ON pg.id = p.peserta_id WHERE p.id = $1`,
      [p1["id"]],
    );
    expect(ps).toEqual({ status: "DITERIMA", sp: "DITERIMA" });
    expect(
      await fx.angka(
        `SELECT count(*)::int AS v FROM outbox WHERE jenis = 'WA' AND payload->>'template' = 'pesanan_diterima'
           AND payload->'ref'->>'id' = $1`,
        [p1["id"]],
      ),
    ).toBe(1);
    expect(
      (
        await fx.q(
          `SELECT status FROM antrean_tinjauan WHERE jenis = 'KODE_AMBIL_TERKUNCI' AND entitas_id = $1`,
          [p1["id"]],
        )
      )[0]?.["status"],
    ).toBe("SELESAI");
    const [l] = await fx.q(
      `SELECT izin_kode, sesudah->>'buktiSerah' AS bukti FROM log_admin
        WHERE entitas_jenis = 'paket' AND entitas_id = $1 AND sesudah->>'status' = 'DITERIMA'`,
      [p1["id"]],
    );
    expect(l).toEqual({ izin_kode: "pengiriman.serah_kode", bukti: "KODE_AMBIL" });
    // Replay: kode sama lagi → 422, status tidak berubah.
    const ulang = await serah(a1.pesertaId, kode);
    expect(ulang.statusCode).toBe(422);
    expect(ulang.json<{ pesan: string }>().pesan).toContain("sudah dipakai");
    expect((await lihat(app, a1.akunId, a1.pesertaId)).json()).toMatchObject({
      statusPaket: "DITERIMA",
      kode: null,
    });
    // DB: kode terpakai tidak bisa direset (anti pakai ulang lapis kedua).
    await expect(
      fx.q(
        `UPDATE kode_ambil_paket SET dipakai_pada = NULL, dipakai_admin_id = NULL WHERE paket_id = $1`,
        [p1["id"]],
      ),
    ).rejects.toThrow(/kode sudah dipakai/);
  });

  it("paralel: lima serah kode benar bersamaan → tepat satu DITERIMA", async () => {
    const a3 = anggota(3);
    const kode = (await lihat(app, a3.akunId, a3.pesertaId)).json<{ kode: string }>().kode;
    const hasil = await Promise.all(Array.from({ length: 5 }, () => serah(a3.pesertaId, kode)));
    expect(hasil.filter((r) => r.statusCode === 200)).toHaveLength(1);
    expect(
      hasil.every((r) => r.statusCode === 200 || r.statusCode === 422 || r.statusCode === 409),
    ).toBe(true);
    expect(
      await fx.angka(
        `SELECT count(*)::int AS v FROM log_audit WHERE jenis = 'PAKET_STATUS' AND ref_id = $1
            AND data->>'ke' = 'DITERIMA'`,
        [(await paketPeserta(a3.pesertaId))["id"]],
      ),
    ).toBe(1);
  });

  it("serah tanpa kode: tanpa TOTP 422 (repo), TOTP salah 403, TOTP sah 200 (bukti TOTP)", async () => {
    const a2 = anggota(2);
    const tanpa = await ubah(a2.pesertaId, "DITERIMA");
    expect(tanpa.statusCode).toBe(422);
    expect(tanpa.json<{ pesan: string }>().pesan).toContain("kode ambil");
    const salah = await ubah(a2.pesertaId, "DITERIMA", { kodeTotp: "000000" });
    expect(salah.statusCode).toBe(403);
    expect((await paketPeserta(a2.pesertaId))["status"]).toBe("SIAP_DIAMBIL");
    const ok = await ubah(a2.pesertaId, "DITERIMA", { kodeTotp: totp() });
    expect(ok.statusCode).toBe(200);
    const p2 = await paketPeserta(a2.pesertaId);
    const [l] = await fx.q(
      `SELECT sesudah->>'buktiSerah' AS bukti, sesudah->>'totp' AS totp FROM log_admin
        WHERE entitas_jenis = 'paket' AND entitas_id = $1 AND sesudah->>'status' = 'DITERIMA'`,
      [p2["id"]],
    );
    expect(l).toEqual({ bukti: "TOTP", totp: "true" });
    // Kode yang sempat dibuat pembeli tidak bisa dipakai setelah paket diserahkan.
    const kode2 = await fx.q(`SELECT 1 FROM kode_ambil_paket WHERE paket_id = $1`, [p2["id"]]);
    expect(kode2).toHaveLength(1);
    const telat = await serah(a2.pesertaId, "AB3K9Z");
    expect(telat.statusCode).toBe(422);
  });

  it("pembeli belum membuka kode → serah-kode ditolak dengan arahan (tanpa menghitung percobaan)", async () => {
    const a5 = anggota(5);
    const r = await serah(a5.pesertaId, "AB3K9Z");
    expect(r.statusCode).toBe(422);
    expect(r.json<{ pesan: string }>().pesan).toContain("belum membuka");
    expect(
      await fx.angka(`SELECT count(*)::int AS v FROM kode_ambil_paket WHERE paket_id = $1`, [
        (await paketPeserta(a5.pesertaId))["id"],
      ]),
    ).toBe(0);
  });

  it("layar basi (versi lama) → 409 SEBELUM kode dicocokkan (tidak dihitung); 15 salah total → diblokir + alert, hanya TOTP", async () => {
    const a5 = anggota(5);
    const kode = (await lihat(app, a5.akunId, a5.pesertaId)).json<{ kode: string }>().kode;
    const p5 = await paketPeserta(a5.pesertaId);
    const url = `/api/admin/pengiriman/slot/${slot}/paket/${String(p5["id"])}/serah-kode`;
    const basi = await app.inject({
      method: "POST",
      url,
      headers: adm,
      payload: { kode: salahDari(kode), versiSebelum: "1" },
    });
    expect(basi.statusCode).toBe(409);
    const hitung = async () =>
      (await fx.q(`SELECT gagal_total FROM kode_ambil_paket WHERE paket_id = $1`, [p5["id"]]))[0]?.[
        "gagal_total"
      ];
    expect(await hitung()).toBe(0);
    const statusAkhir: number[] = [];
    for (let i = 0; i < 15; i++) {
      await fx.q(`UPDATE kode_ambil_paket SET terkunci_sampai = NULL WHERE paket_id = $1`, [
        p5["id"],
      ]);
      statusAkhir.push((await serah(a5.pesertaId, salahDari(kode))).statusCode);
    }
    expect(statusAkhir.filter((x) => x === 423)).toHaveLength(3); // ke-5, ke-10 (kunci), ke-15 (blokir)
    expect(await hitung()).toBe(15);
    await fx.q(`UPDATE kode_ambil_paket SET terkunci_sampai = NULL WHERE paket_id = $1`, [
      p5["id"],
    ]);
    const benar = await serah(a5.pesertaId, kode);
    expect(benar.statusCode).toBe(423);
    expect(benar.json<{ kode: string }>().kode).toBe("KODE_AMBIL_DIBLOKIR");
    expect(await hitung()).toBe(15);
    expect(
      await fx.angka(
        `SELECT count(*)::int AS v FROM log_audit WHERE jenis = 'KODE_AMBIL_DIBLOKIR' AND ref_id = $1`,
        [p5["id"]],
      ),
    ).toBe(1);
    const [t] = await fx.q(
      `SELECT count(*)::int AS n, bool_and((data->>'diblokir')::boolean) AS blokir FROM antrean_tinjauan
        WHERE jenis = 'KODE_AMBIL_TERKUNCI' AND entitas_id = $1 AND status = 'TERBUKA'`,
      [p5["id"]],
    );
    expect(t).toEqual({ n: 1, blokir: true });
    const d = await app.inject({
      method: "GET",
      url: `/api/admin/pengiriman/slot/${slot}`,
      headers: adm,
    });
    const pk = d
      .json<{ paket: { id: string; kodeAmbil: { diblokir: boolean } | null }[] }>()
      .paket.find((x) => x.id === p5["id"]);
    expect(pk?.kodeAmbil?.diblokir).toBe(true);
    // Serah tanpa kode (TOTP) tetap bisa; tinjauan tertutup.
    expect((await ubah(a5.pesertaId, "DITERIMA", { kodeTotp: totp() })).statusCode).toBe(200);
    expect(
      await fx.angka(
        `SELECT count(*)::int AS v FROM antrean_tinjauan WHERE entitas_id = $1 AND status = 'TERBUKA'`,
        [p5["id"]],
      ),
    ).toBe(0);
  });

  it("kunci env kosong → gagal tertutup: pembeli 503, serah-kode 503, bolehSerahKode false; kunci beda → 503 & tidak cocok", async () => {
    const nonaktif = rakit({ penyandi: null });
    const h = await masuk(nonaktif);
    const a4 = anggota(4);
    const r = await lihat(nonaktif, a4.akunId, a4.pesertaId);
    expect(r.statusCode).toBe(503);
    expect(r.json<{ kode: string }>().kode).toBe("KODE_AMBIL_NONAKTIF");
    const s = await serah(a4.pesertaId, "AB3K9Z", nonaktif, h);
    expect(s.statusCode).toBe(503);
    const d = await nonaktif.inject({
      method: "GET",
      url: `/api/admin/pengiriman/slot/${slot}`,
      headers: h,
    });
    expect(d.json<{ bolehSerahKode: boolean }>().bolehSerahKode).toBe(false);
    await nonaktif.close();

    // Kode dibuat dengan kunci A; server dengan kunci B tidak bisa membuka maupun mencocokkan.
    const kode = (await lihat(app, a4.akunId, a4.pesertaId)).json<{ kode: string }>().kode;
    const beda = rakit({ penyandi: buatPenyandiKodeAmbil(randomBytes(32)) });
    const hb = await masuk(beda);
    const rb = await lihat(beda, a4.akunId, a4.pesertaId);
    expect(rb.statusCode).toBe(503);
    expect(rb.json<{ kode: string }>().kode).toBe("KODE_AMBIL_GANGGUAN");
    expect(rb.body).not.toContain(kode);
    // Rotasi kunci (kunci beda, versi sama): bukan salah pembeli → ditolak jelas, TIDAK dihitung, tanpa tinjauan.
    const sb = await serah(a4.pesertaId, kode, beda, hb);
    expect(sb.statusCode).toBe(422);
    expect(sb.json<{ pesan: string }>().pesan).toContain("kunci server lama");
    expect((await paketPeserta(a4.pesertaId))["status"]).toBe("SIAP_DIAMBIL");
    await beda.close();
    // Kunci sama, versi naik (KODE_AMBIL_KUNCI_VERSI=2): kode versi 1 juga "kode lama".
    const v2 = rakit({ penyandi: buatPenyandiKodeAmbil(KUNCI_A, 2) });
    const h2 = await masuk(v2);
    const s2 = await serah(a4.pesertaId, kode, v2, h2);
    expect(s2.statusCode).toBe(422);
    expect(s2.json<{ pesan: string }>().pesan).toContain("kunci server lama");
    expect((await lihat(v2, a4.akunId, a4.pesertaId)).statusCode).toBe(503);
    await v2.close();
    const p4 = await paketPeserta(a4.pesertaId);
    const [kk] = await fx.q(
      `SELECT percobaan_gagal, gagal_total FROM kode_ambil_paket WHERE paket_id = $1`,
      [p4["id"]],
    );
    expect(kk).toEqual({ percobaan_gagal: 0, gagal_total: 0 });
    expect(
      await fx.angka(`SELECT count(*)::int AS v FROM antrean_tinjauan WHERE entitas_id = $1`, [
        p4["id"],
      ]),
    ).toBe(0);
  });

  it("trigger DB: INSERT untuk paket bukan SIAP_DIAMBIL ditolak; isi tetap; tanpa DELETE/TRUNCATE", async () => {
    const a0 = anggota(0);
    const p0 = await paketPeserta(a0.pesertaId);
    const b = penyandi.buat(String(p0["id"]));
    await expect(
      fx.q(`INSERT INTO kode_ambil_paket (paket_id, kode_sandi, kode_hmac) VALUES ($1, $2, $3)`, [
        p0["id"],
        b.sandi,
        b.hmac,
      ]),
    ).rejects.toThrow(/tidak sedang menunggu diambil/);
    const p4 = await paketPeserta(anggota(4).pesertaId);
    await expect(
      fx.q(`UPDATE kode_ambil_paket SET kode_hmac = $2 WHERE paket_id = $1`, [
        p4["id"],
        Buffer.alloc(32),
      ]),
    ).rejects.toThrow(/isi kode tidak bisa diubah/);
    await expect(
      fx.q(`DELETE FROM kode_ambil_paket WHERE paket_id = $1`, [p4["id"]]),
    ).rejects.toThrow();
    await expect(fx.q(`TRUNCATE kode_ambil_paket`)).rejects.toThrow(/TRUNCATE/);
  });
});
