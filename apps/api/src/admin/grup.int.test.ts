// Tes integrasi T-039 terhadap PostgreSQL NYATA: rute /api/admin/grup|slot|tinjauan|pesanan dengan login
// kata sandi + TOTP (izin dari seed DB). Tanpa sesi / CSRF / izin / TOTP ulang → ditolak; tindakan uang
// paralel dua admin → efek sekali; data peserta tersamar; ekspor tanpa PII + tercatat. SEMUA DATA FIKTIF.
import { randomBytes } from "node:crypto";
import {
  buatAksiGrupAdmin,
  buatDb,
  buatRepoAdminGrup,
  buatRepoAdminKatalog,
  buatRepoAuthAdmin,
  jalankanMigrasi,
  jalankanSeed,
  tutupDb,
  type Db,
} from "@nekat/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  siapkanFixtureGrupAdmin,
  type FixtureGrupAdmin,
} from "../../../../packages/db/src/repo/fixture-grup-admin.test-util.js";
import { buatApp } from "../app.js";
import { buatAdminBaru } from "./buat-admin.js";
import { COOKIE_PRA, COOKIE_SESI } from "./http-util.js";
import { buatRahasiaTotp, kodeTotp, langkahTotp } from "./kripto.js";
import { LayananAuthAdmin } from "./layanan-auth.js";
import { KONFIG_UJI } from "./palsu.test-util.js";

const URL_ADMIN = process.env["DATABASE_URL_TEST"];
const SCRYPT_UJI = { logN: 10, r: 8, p: 1 };
const SANDI = "kata-sandi-integrasi-grup";
const ORIGIN = "https://nekat.contoh";

function cookieDari(setCookie: string | string[] | undefined, nama: string): string {
  const daftar = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  for (const c of daftar) {
    const m = new RegExp(`^${nama}=([^;]*)`).exec(c);
    if (m?.[1]) return m[1];
  }
  return "";
}

describe.skipIf(!URL_ADMIN)("panel grup & pesanan T-039 (PostgreSQL nyata)", () => {
  let db: Db;
  let fx: FixtureGrupAdmin;
  const namaDb = `nekat_uji_grup_api_${randomBytes(4).toString("hex")}`;
  let jam = new Date();
  let app: ReturnType<typeof buatApp>;
  const repoAuth = () => buatRepoAuthAdmin(db);
  const rahasiaOwner = buatRahasiaTotp();
  const rahasiaAdmin = buatRahasiaTotp();
  const rahasiaOps = buatRahasiaTotp();
  const rahasiaCs = buatRahasiaTotp();
  type Header = Record<string, string>;
  let owner: Header = {};
  let adm: Header = {};
  let ops: Header = {};
  let cs: Header = {};
  /** Pemetaan seed asli (sebelum tes menambah izin uji ke peran admin). */
  let izinBatalSeed: string[] = [];

  /** Kode TOTP langkah BERIKUTNYA (langkah yang sudah dipakai ditolak). */
  const totp = (rahasia: Buffer) => {
    jam = new Date(jam.getTime() + 31_000);
    return kodeTotp(rahasia, langkahTotp(jam));
  };

  async function masuk(hp: string, rahasia: Buffer): Promise<Header> {
    const r1 = await app.inject({
      method: "POST",
      url: "/api/admin/masuk",
      headers: { origin: ORIGIN },
      payload: { nomorHp: hp, kataSandi: SANDI },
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
      payload: { kode: totp(rahasia) },
    });
    expect(r2.statusCode).toBe(200);
    return {
      cookie: `${COOKIE_SESI}=${cookieDari(r2.headers["set-cookie"], COOKIE_SESI)}`,
      "x-csrf-token": r2.json<{ csrfToken: string }>().csrfToken,
      origin: ORIGIN,
    };
  }

  const versiGrup = async (g: string) =>
    String(
      (
        await fx.q(
          `SELECT (extract(epoch from diubah_pada) * 1000000)::bigint::text AS v FROM grup WHERE id = $1`,
          [g],
        )
      )[0]?.["v"],
    );

  async function grupDitahan() {
    const slot = await fx.buatSlot();
    const g = await fx.buatGrup(slot, [{ admin: 300 }, {}, {}]);
    await fx.jadikanDitahan(g.grupId);
    return g;
  }

  beforeAll(async () => {
    const a = buatDb(URL_ADMIN ?? "");
    await a.$client.query(`CREATE DATABASE ${namaDb}`);
    await tutupDb(a);
    const u = new URL(URL_ADMIN ?? "");
    u.pathname = `/${namaDb}`;
    db = buatDb(u.toString());
    await jalankanMigrasi(db);
    await jalankanSeed(db);
    // Slot fixture bertanggal 2030: batas tahan F-13 jauh di depan jam tes (lepas tahanan masih boleh).
    fx = await siapkanFixtureGrupAdmin(db, {
      cutOff: new Date(Date.now() - 86_400_000),
      awalan: randomBytes(3).toString("hex"),
    });
    for (const [hp, peran, rahasia] of [
      ["+6281300000832", "owner", rahasiaOwner],
      ["+6281300000833", "admin", rahasiaAdmin],
      ["+6281300000834", "operasional_senior", rahasiaOps],
      ["+6281300000835", "cs", rahasiaCs],
    ] as const) {
      await buatAdminBaru(
        repoAuth(),
        KONFIG_UJI,
        {
          nama: `Uji ${peran}`,
          nomorHpE164: hp,
          peran,
          kataSandi: SANDI,
          rahasiaTotp: rahasia,
          kodeKonfirmasi: kodeTotp(rahasia, langkahTotp(jam)),
        },
        { sekarang: jam, scrypt: SCRYPT_UJI },
      );
    }
    // Peran `admin` uji TANPA pii.lihat (data peserta tetap label saja).
    await fx.q(`DELETE FROM peran_izin WHERE peran_kode = 'admin' AND izin_kode = 'pii.lihat'`);
    izinBatalSeed = (
      await fx.q(
        `SELECT peran_kode || ':' || izin_kode AS x FROM peran_izin
          WHERE izin_kode IN ('grup.batalkan', 'slot.batalkan') ORDER BY 1`,
      )
    ).map((r) => String(r["x"]));
    // Tes perilaku rute lama memakai peran `admin` sebagai admin kedua yang boleh membatalkan; AG-01 (seed asli:
    // admin TANPA grup.batalkan/slot.batalkan) dicek di tes "T-072 AG-01" lewat `izinBatalSeed` & peran nyata.
    await fx.q(
      `INSERT INTO peran_izin (peran_kode, izin_kode) VALUES ('admin', 'grup.batalkan'), ('admin', 'slot.batalkan')`,
    );
    app = buatApp({
      logger: false,
      admin: {
        auth: new LayananAuthAdmin({
          repo: repoAuth(),
          konfig: KONFIG_UJI,
          sekarang: () => jam,
          scrypt: SCRYPT_UJI,
        }),
        katalog: buatRepoAdminKatalog(db),
        grup: buatRepoAdminGrup(db),
        aksiGrup: buatAksiGrupAdmin(db),
        sumberInventori: "local",
        originDiizinkan: KONFIG_UJI.originDiizinkan,
      },
    });
    owner = await masuk("+6281300000832", rahasiaOwner);
    adm = await masuk("+6281300000833", rahasiaAdmin);
    ops = await masuk("+6281300000834", rahasiaOps);
    cs = await masuk("+6281300000835", rahasiaCs);
  }, 60_000);

  afterAll(async () => {
    await app.close();
    await tutupDb(db);
    const a = buatDb(URL_ADMIN ?? "");
    await a.$client.query(`DROP DATABASE IF EXISTS ${namaDb} WITH (FORCE)`);
    await tutupDb(a);
  });

  it("tanpa sesi → 401; tanpa CSRF → 403; TOTP salah / dipakai ulang → 403; tanpa izin → 403", async () => {
    const { grupId } = await grupDitahan();
    const url = `/api/admin/grup/${grupId}/batalkan`;
    const body = { versiSebelum: await versiGrup(grupId), alasan: "uji tolak", kodeTotp: "000000" };
    expect(
      (await app.inject({ method: "GET", url: "/api/admin/grup", headers: { origin: ORIGIN } }))
        .statusCode,
    ).toBe(401);
    expect(
      (await app.inject({ method: "POST", url, headers: { origin: ORIGIN }, payload: body }))
        .statusCode,
    ).toBe(401);
    const tanpaCsrf = await app.inject({
      method: "POST",
      url,
      headers: { cookie: owner["cookie"] ?? "", origin: ORIGIN },
      payload: body,
    });
    expect(tanpaCsrf.statusCode).toBe(403);
    expect(tanpaCsrf.json<{ kode: string }>().kode).toBe("CSRF_TIDAK_VALID");
    // TOTP salah → 403 TOTP_TIDAK_VALID, tanpa efek.
    const salah = await app.inject({ method: "POST", url, headers: owner, payload: body });
    expect(salah.statusCode).toBe(403);
    expect(salah.json<{ kode: string }>().kode).toBe("TOTP_TIDAK_VALID");
    // Tanpa kodeTotp → 400 (skema ketat).
    const tanpaTotp = { versiSebelum: body.versiSebelum, alasan: body.alasan };
    expect(
      (await app.inject({ method: "POST", url, headers: owner, payload: tanpaTotp })).statusCode,
    ).toBe(400);
    // Izin dicabut dari peran admin → 403 TANPA_IZIN (sebelum TOTP diperiksa).
    await fx.q(`DELETE FROM peran_izin WHERE peran_kode = 'admin' AND izin_kode = 'grup.batalkan'`);
    const tanpaIzin = await app.inject({
      method: "POST",
      url,
      headers: adm,
      payload: { ...body, kodeTotp: totp(rahasiaAdmin) },
    });
    expect(tanpaIzin.statusCode).toBe(403);
    expect(tanpaIzin.json<{ kode: string }>().kode).toBe("TANPA_IZIN");
    await fx.q(
      `INSERT INTO peran_izin (peran_kode, izin_kode) VALUES ('admin', 'grup.batalkan') ON CONFLICT DO NOTHING`,
    );
    expect((await fx.statusGrup(grupId)).status).toBe("DITAHAN");
    // TOTP benar → berhasil; kode yang SAMA dipakai lagi (langkah sama) → 403.
    const kode = totp(rahasiaOwner);
    const ok = await app.inject({
      method: "POST",
      url,
      headers: owner,
      payload: { ...body, kodeTotp: kode },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ refundRp: 3_300, danaDitahan: 0 });
    const ulang = await app.inject({
      method: "POST",
      url,
      headers: owner,
      payload: { ...body, kodeTotp: kode },
    });
    expect(ulang.statusCode).toBe(403);
    const [l] = await fx.q(
      `SELECT izin_kode, alasan, ip_hmac IS NOT NULL AS ip FROM log_admin WHERE entitas_id = $1`,
      [grupId],
    );
    expect(l).toMatchObject({ izin_kode: "grup.batalkan", alasan: "uji tolak", ip: true });
  });

  it("G8 paralel dua admin (TOTP masing-masing) → satu 200, satu 409; refund sekali", async () => {
    const { grupId } = await grupDitahan();
    const versi = await versiGrup(grupId);
    const kodeO = totp(rahasiaOwner);
    const kodeA = kodeTotp(rahasiaAdmin, langkahTotp(jam));
    const hasil = await Promise.all(
      [
        [owner, kodeO],
        [adm, kodeA],
      ].map(([h, k]) =>
        app.inject({
          method: "POST",
          url: `/api/admin/grup/${grupId}/batalkan`,
          headers: h as Header,
          payload: { versiSebelum: versi, alasan: "paralel", kodeTotp: k as string },
        }),
      ),
    );
    expect(hasil.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect(
      await fx.angka(
        `SELECT COALESCE(SUM(l.jumlah_rp), 0)::bigint AS v FROM ledger_saldo l
           JOIN invoice i ON i.id = l.invoice_id WHERE i.grup_id = $1`,
        [grupId],
      ),
    ).toBe(3_300);
  });

  it("lepas tahanan → 202 + permintaan; ulang → 409; detail & antrean menampilkan tindakan", async () => {
    const { grupId } = await grupDitahan();
    const tj = await app.inject({
      method: "GET",
      url: "/api/admin/tinjauan?jenis=GRUP_DITAHAN",
      headers: adm,
    });
    expect(tj.statusCode).toBe(200);
    const baris = tj
      .json<{ tinjauan: { grup: { id: string } | null; tindakan: string[] }[] }>()
      .tinjauan.find((t) => t.grup?.id === grupId);
    expect(baris?.tindakan).toEqual(["LEPAS_TAHAN", "BATALKAN_GRUP"]);
    const r = await app.inject({
      method: "POST",
      url: `/api/admin/grup/${grupId}/lepas-tahan`,
      headers: adm,
      payload: {
        versiSebelum: await versiGrup(grupId),
        alasan: "modal sudah dikoreksi",
        kodeTotp: totp(rahasiaAdmin),
      },
    });
    expect(r.statusCode).toBe(202);
    const ulang = await app.inject({
      method: "POST",
      url: `/api/admin/grup/${grupId}/lepas-tahan`,
      headers: adm,
      payload: {
        versiSebelum: await versiGrup(grupId),
        alasan: "modal sudah dikoreksi",
        kodeTotp: totp(rahasiaAdmin),
      },
    });
    expect(ulang.statusCode).toBe(409);
    const d = await app.inject({ method: "GET", url: `/api/admin/grup/${grupId}`, headers: adm });
    const dj = d.json<{
      grup: { permintaanLepasTahan: { status: string }[]; batasTahan: string | null };
      bolehLepasTahan: boolean;
    }>();
    expect(dj.grup.permintaanLepasTahan[0]?.status).toBe("MENUNGGU");
    expect(dj.grup.batasTahan).not.toBeNull();
    expect(dj.bolehLepasTahan).toBe(true);
  });

  it("detail grup tersamar: tanpa pii.lihat hanya label; owner (pii.lihat) inisial + HP tersamar; nomor penuh tidak pernah dikirim", async () => {
    const { grupId, anggota } = await grupDitahan();
    const hp = String(
      (await fx.q(`SELECT nomor_hp_e164 FROM akun WHERE id = $1`, [anggota[0]?.akunId]))[0]?.[
        "nomor_hp_e164"
      ],
    );
    const a = await app.inject({ method: "GET", url: `/api/admin/grup/${grupId}`, headers: adm });
    expect(a.statusCode).toBe(200);
    expect(a.body).not.toContain(hp);
    expect(a.body).not.toContain("Budi");
    const pa = a.json<{ grup: { peserta: Record<string, unknown>[] } }>().grup.peserta[0];
    expect(pa?.["label"]).toBe("Host (Anggota 1)");
    expect(pa?.["namaSamaran"]).toBeUndefined();
    const o = await app.inject({ method: "GET", url: `/api/admin/grup/${grupId}`, headers: owner });
    expect(o.body).not.toContain(hp);
    const po = o.json<{ grup: { peserta: Record<string, unknown>[] } }>().grup.peserta[0];
    expect(po?.["namaSamaran"]).toBe("B***");
    expect(String(po?.["hpSamaran"])).toMatch(/^\+62\d{3}\*+\d{3}$/);
  });

  it("T-072 AG-01: grup.batalkan/slot.batalkan hanya owner + operasional_senior; cs baca saja tanpa ekspor", async () => {
    expect(izinBatalSeed).toEqual([
      "operasional_senior:grup.batalkan",
      "operasional_senior:slot.batalkan",
      "owner:grup.batalkan",
      "owner:slot.batalkan",
    ]);
    // cs: lihat grup & pesanan boleh; batalkan, lepas tahan, ekspor → 403 TANPA_IZIN.
    const { grupId } = await grupDitahan();
    expect(
      (await app.inject({ method: "GET", url: "/api/admin/grup", headers: cs })).statusCode,
    ).toBe(200);
    expect(
      (await app.inject({ method: "GET", url: "/api/admin/pesanan", headers: cs })).statusCode,
    ).toBe(200);
    const body = { versiSebelum: await versiGrup(grupId), alasan: "uji cs", kodeTotp: "000000" };
    for (const url of [
      `/api/admin/grup/${grupId}/batalkan`,
      `/api/admin/grup/${grupId}/lepas-tahan`,
    ]) {
      const r = await app.inject({ method: "POST", url, headers: cs, payload: body });
      expect(r.statusCode).toBe(403);
      expect(r.json<{ kode: string }>().kode).toBe("TANPA_IZIN");
    }
    const ekspor = await app.inject({
      method: "POST",
      url: "/api/admin/pesanan/ekspor",
      headers: cs,
      payload: {},
    });
    expect(ekspor.statusCode).toBe(403);
    const d = await app.inject({ method: "GET", url: `/api/admin/grup/${grupId}`, headers: cs });
    expect(d.json<{ bolehBatalkan: boolean; bolehKontakPenuh: boolean }>()).toMatchObject({
      bolehBatalkan: false,
      bolehKontakPenuh: true,
    });
    // operasional_senior: batalkan grup DITAHAN berhasil (TOTP sendiri).
    const ok = await app.inject({
      method: "POST",
      url: `/api/admin/grup/${grupId}/batalkan`,
      headers: ops,
      payload: { ...body, alasan: "uji operasional senior", kodeTotp: totp(rahasiaOps) },
    });
    expect(ok.statusCode).toBe(200);
    expect((await fx.statusGrup(grupId)).status).toBe("BATAL");
  });

  it("T-072 AG-06: kontak penuh per peserta — pii.lihat + TOTP + alasan; IDOR 404; tercatat tanpa nilai PII; bawaan tersamar", async () => {
    const slot = await fx.buatSlot();
    const g = await fx.buatGrup(slot, [{}, {}]);
    const g2 = await fx.buatGrup(slot, [{}]);
    const p = g.anggota[1];
    if (!p) throw new Error("fixture");
    const alamatId = String(
      (
        await fx.q(
          `INSERT INTO alamat (akun_id, zona_id, alamat_teks, patokan) VALUES ($1, $2, 'Jl. Fiktif 9', 'Dekat masjid') RETURNING id`,
          [p.akunId, fx.id["zona"]],
        )
      )[0]?.["id"],
    );
    await fx.q(
      `UPDATE peserta_grup SET cara_kirim = 'ANTAR_RUMAH', drop_point_id = NULL, alamat_id = $2 WHERE id = $1`,
      [p.pesertaId, alamatId],
    );
    const hp = String(
      (await fx.q(`SELECT nomor_hp_e164 FROM akun WHERE id = $1`, [p.akunId]))[0]?.[
        "nomor_hp_e164"
      ],
    );
    const url = `/api/admin/grup/${g.grupId}/peserta/${p.pesertaId}/kontak`;
    // Bawaan detail tetap tersamar (nomor penuh tidak dikirim).
    const d = await app.inject({
      method: "GET",
      url: `/api/admin/grup/${g.grupId}`,
      headers: owner,
    });
    expect(d.body).not.toContain(hp);
    // Admin tanpa pii.lihat → 403 sebelum TOTP; tanpa alasan → 400; TOTP salah → 403.
    const tanpaIzin = await app.inject({
      method: "POST",
      url,
      headers: adm,
      payload: { alasan: "uji", kodeTotp: totp(rahasiaAdmin) },
    });
    expect(tanpaIzin.json<{ kode: string }>().kode).toBe("TANPA_IZIN");
    expect(
      (await app.inject({ method: "POST", url, headers: owner, payload: { kodeTotp: "000000" } }))
        .statusCode,
    ).toBe(400);
    const salah = await app.inject({
      method: "POST",
      url,
      headers: owner,
      payload: { alasan: "uji", kodeTotp: "000000" },
    });
    expect(salah.json<{ kode: string }>().kode).toBe("TOTP_TIDAK_VALID");
    // IDOR: peserta grup lain lewat URL grup ini → 404.
    const idor = await app.inject({
      method: "POST",
      url: `/api/admin/grup/${g.grupId}/peserta/${g2.anggota[0]?.pesertaId ?? ""}/kontak`,
      headers: owner,
      payload: { alasan: "uji idor", kodeTotp: totp(rahasiaOwner) },
    });
    expect(idor.statusCode).toBe(404);
    const sebelum = await fx.angka(
      `SELECT count(*)::int AS v FROM log_admin WHERE entitas_jenis = 'peserta_grup'`,
    );
    const ok = await app.inject({
      method: "POST",
      url,
      headers: cs,
      payload: { alasan: "Pembeli minta dihubungi kurir", kodeTotp: totp(rahasiaCs) },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.headers["cache-control"]).toMatch(/no-store/);
    expect(ok.json()).toEqual({
      kontak: {
        nama: "Budi",
        hp,
        caraKirim: "ANTAR_RUMAH",
        alamat: "Jl. Fiktif 9",
        patokan: "Dekat masjid",
        catatanKurir: null,
      },
    });
    const log = await fx.q(
      `SELECT izin_kode, alasan, sesudah, ip_hmac IS NOT NULL AS ip FROM log_admin
        WHERE entitas_jenis = 'peserta_grup' AND entitas_id = $1`,
      [p.pesertaId],
    );
    expect(log).toEqual([
      {
        izin_kode: "pii.lihat",
        alasan: "Pembeli minta dihubungi kurir",
        sesudah: {
          tindakan: "KONTAK_PENUH_DITAMPILKAN",
          kolom: ["nama", "hp", "alamat", "patokan"],
        },
        ip: true,
      },
    ]);
    // IDOR & TOTP salah tidak tercatat sebagai tampilan.
    expect(
      await fx.angka(
        `SELECT count(*)::int AS v FROM log_admin WHERE entitas_jenis = 'peserta_grup'`,
      ),
    ).toBe(sebelum + 1);
    expect(JSON.stringify(log)).not.toContain(hp.slice(3));
    expect(
      await fx.angka(
        `SELECT count(*)::int AS v FROM log_audit WHERE jenis = 'KONTAK_PENUH_DITAMPILKAN' AND ref_id = $1`,
        [p.pesertaId],
      ),
    ).toBe(1);
    // Setiap tampilan = satu log (bukan sekali per sesi).
    await app.inject({
      method: "POST",
      url,
      headers: owner,
      payload: { alasan: "Kedua kali", kodeTotp: totp(rahasiaOwner) },
    });
    expect(
      await fx.angka(
        `SELECT count(*)::int AS v FROM log_admin WHERE entitas_jenis = 'peserta_grup' AND entitas_id = $1`,
        [p.pesertaId],
      ),
    ).toBe(2);
    // Alamat hidup yang sudah dihapus pembeli tidak ditampilkan lagi (tanpa salinan F-25 → kosong).
    await fx.q(`UPDATE alamat SET dihapus_pada = now() WHERE id = $1`, [alamatId]);
    const sesudahHapus = await app.inject({
      method: "POST",
      url,
      headers: owner,
      payload: { alasan: "Setelah alamat dihapus", kodeTotp: totp(rahasiaOwner) },
    });
    expect(sesudahHapus.json<{ kontak: { alamat: string | null } }>().kontak.alamat).toBeNull();
  });

  it("daftar & ekspor pesanan tanpa PII; ekspor tercatat; izin ekspor terpisah", async () => {
    const { grupId, anggota } = await grupDitahan();
    const kode = String(
      (await fx.q(`SELECT kode_link FROM grup WHERE id = $1`, [grupId]))[0]?.["kode_link"],
    );
    const l = await app.inject({
      method: "GET",
      url: `/api/admin/pesanan?kodeGrup=${kode}`,
      headers: adm,
    });
    expect(l.statusCode).toBe(200);
    expect(l.json<{ total: number }>().total).toBe(3);
    const e = await app.inject({
      method: "POST",
      url: "/api/admin/pesanan/ekspor",
      headers: adm,
      payload: { kodeGrup: kode },
    });
    expect(e.statusCode).toBe(200);
    expect(e.headers["content-type"]).toContain("text/csv");
    const baris = e.body.trim().split("\r\n");
    expect(baris[0]).toBe(
      "nomor_tagihan,kode_grup,status_tagihan,status_grup,zona,tanggal_slot,jam_slot,jumlah_peserta,total_rp,saldo_dipakai_rp,diterbitkan_pada,lunas_pada",
    );
    expect(baris).toHaveLength(4);
    for (const a of anggota) {
      const hp = String(
        (await fx.q(`SELECT nomor_hp_e164 FROM akun WHERE id = $1`, [a.akunId]))[0]?.[
          "nomor_hp_e164"
        ],
      );
      expect(e.body).not.toContain(hp);
      expect(e.body).not.toContain(a.akunId);
    }
    expect(
      await fx.angka(
        `SELECT count(*)::int AS v FROM log_admin WHERE entitas_jenis = 'pesanan_ekspor'
           AND izin_kode = 'pesanan.ekspor' AND (sesudah->>'jumlahBaris')::int = 3`,
      ),
    ).toBe(1);
    await fx.q(
      `DELETE FROM peran_izin WHERE peran_kode = 'admin' AND izin_kode = 'pesanan.ekspor'`,
    );
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/admin/pesanan/ekspor",
          headers: adm,
          payload: {},
        })
      ).statusCode,
    ).toBe(403);
  });
});
