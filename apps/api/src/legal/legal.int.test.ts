// Tes integrasi T-017 terhadap PostgreSQL NYATA: login OTP (LogGateway) → status persetujuan →
// setujui → skenario F-23 (v1 disetujui → v2 wajib → v3 tidak wajib → perlu setuju) lewat HTTP,
// plus manifes asli docs/legal/versi.json disajikan apa adanya. Jalan bila DATABASE_URL_TEST diisi.
// Tiap run membuat database sementara. SEMUA DATA FIKTIF.
import { LogGateway } from "@nekat/adapters";
import {
  bacaDokumenLegal,
  buatDb,
  buatRepoMasukPembeli,
  buatRepoPersetujuanLegal,
  hashIsiLegal,
  jalankanMigrasi,
  muatDokumenLegal,
  sudahSetujuSk,
  type Db,
  type DokumenLegalBerkas,
} from "@nekat/db";
import { KEBIJAKAN_OTP_BAWAAN } from "@nekat/domain";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buatApp } from "../app.js";
import { COOKIE_SESI_PEMBELI } from "../masuk/autentikasi.js";
import type { KonfigMasuk } from "../masuk/konfig.js";
import { LayananMasukPembeli } from "../masuk/layanan.js";
import { LayananLegalPg } from "./layanan.js";

const URL_UJI = process.env["DATABASE_URL_TEST"];
const JSON_H = { "content-type": "application/json" };
const JENIS = ["SYARAT_KETENTUAN", "KEBIJAKAN_PRIVASI"] as const;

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
  // Panjang: tes melompati jam berbulan-bulan dengan sesi yang sama.
  sesiHari: 400,
  sesiIdleHari: 400,
  originDiizinkan: [],
};

function berkasUji(versi: string, mulai: string, wajib: boolean): DokumenLegalBerkas[] {
  return JENIS.map((jenis) => {
    const isi = `# ${jenis} v${versi}\n\nTeks fiktif versi ${versi}.`;
    return {
      jenis,
      versi,
      berkas: "x.md",
      berlakuMulai: new Date(mulai),
      wajibSetujuUlang: wajib,
      draf: false,
      isi,
      hashIsi: hashIsiLegal(isi),
    };
  });
}

interface StatusDto {
  perluSetuju: boolean;
  dokumen: { jenis: string; versiBerlaku: string | null; alasan: string | null }[];
}

describe.skipIf(!URL_UJI)("T-017 persetujuan legal lewat HTTP (PostgreSQL nyata)", () => {
  let db: Db;
  const namaDb = `nekat_uji_t017_${randomBytes(4).toString("hex")}`;
  let jam = new Date("2030-01-15T03:00:00Z");
  let nomorKe = 0;
  const q = async (s: string, p: unknown[] = []) =>
    (await db.$client.query<Record<string, unknown>>(s, p)).rows;

  const semuaBerkas = [
    ...berkasUji("1", "2030-01-01T00:00:00Z", true),
    ...berkasUji("2", "2030-02-01T00:00:00Z", true),
    ...berkasUji("3", "2030-03-01T00:00:00Z", false),
  ];

  function rakit(berkas: readonly DokumenLegalBerkas[] = semuaBerkas) {
    const gw = new LogGateway({ ttlKodeMs: 5 * 60_000, sekarang: () => jam.getTime() });
    const masuk = new LayananMasukPembeli({
      repo: buatRepoMasukPembeli(db),
      gateway: gw,
      konfig,
      sekarang: () => jam,
    });
    const legal = new LayananLegalPg({
      repo: buatRepoPersetujuanLegal(db),
      berkas,
      sekarang: () => jam,
    });
    const app = buatApp({ logger: false, masuk: { layanan: masuk, originDiizinkan: [] }, legal });
    async function login() {
      const nomor = `+62813770${String(++nomorKe).padStart(5, "0")}`;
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
      const sc = r.headers["set-cookie"];
      const token = /=([^;]*)/.exec(Array.isArray(sc) ? (sc[0] ?? "") : (sc ?? ""))?.[1] ?? "";
      const { csrfToken } = r.json<{ csrfToken: string }>();
      const [a] = await q(`SELECT akun_id FROM sesi WHERE id_hash = sha256($1::bytea)`, [
        Buffer.from(token),
      ]);
      return {
        cookie: `${COOKIE_SESI_PEMBELI}=${token}`,
        csrf: csrfToken,
        akunId: String(a?.["akun_id"]),
      };
    }
    const status = async (s: { cookie: string }) => {
      const r = await app.inject({
        method: "GET",
        url: "/api/persetujuan",
        headers: { cookie: s.cookie },
      });
      expect(r.statusCode).toBe(200);
      return r.json<StatusDto>();
    };
    const setuju = (s: { cookie: string; csrf: string }, versi: string) =>
      app.inject({
        method: "POST",
        url: "/api/persetujuan",
        headers: { ...JSON_H, cookie: s.cookie, "x-csrf-token": s.csrf },
        // Hash = hash teks yang disajikan untuk versi itu (bukti teks yang disetujui).
        payload: {
          dokumen: JENIS.map((jenis) => ({
            jenis,
            versi,
            hashIsi: (
              semuaBerkas.find((b) => b.jenis === jenis && b.versi === versi)?.hashIsi ??
              Buffer.alloc(32)
            ).toString("hex"),
          })),
        },
      });
    return { app, login, status, setuju };
  }

  beforeAll(async () => {
    const a = buatDb(URL_UJI ?? "");
    await a.$client.query(`CREATE DATABASE ${namaDb}`);
    await a.$client.end();
    const u = new URL(URL_UJI ?? "");
    u.pathname = `/${namaDb}`;
    db = buatDb(u.toString());
    // DROP … WITH (FORCE) bisa memutus koneksi pool yang belum tertutup: jangan jadi galat tak tertangani.
    db.$client.on("error", () => undefined);
    await jalankanMigrasi(db);
  });

  afterAll(async () => {
    await db.$client.end();
    const a = buatDb(URL_UJI ?? "");
    await a.$client.query(`DROP DATABASE IF EXISTS ${namaDb} WITH (FORCE)`);
    await a.$client.end();
  });

  it("sebelum dokumen dimuat: GET legal 503, status perlu setuju (DOKUMEN_BELUM_ADA), POST 503", async () => {
    const t = rakit();
    expect((await t.app.inject({ method: "GET", url: "/api/legal/syarat" })).statusCode).toBe(503);
    const s = await t.login();
    const st = await t.status(s);
    expect(st.perluSetuju).toBe(true);
    expect(st.dokumen.map((d) => d.alasan)).toEqual(["DOKUMEN_BELUM_ADA", "DOKUMEN_BELUM_ADA"]);
    expect((await t.setuju(s, "1")).statusCode).toBe(503);
  });

  it("F-23 lewat HTTP: v1 disetujui → v2 wajib → v3 tidak wajib → perlu setuju (v3)", async () => {
    const t = rakit();
    // Jan: hanya v1 yang dimuat & berlaku.
    jam = new Date("2030-01-15T03:00:00Z");
    expect(
      (
        await muatDokumenLegal(
          db,
          semuaBerkas.filter((b) => b.versi === "1"),
        )
      ).konflik,
    ).toEqual([]);
    const s = await t.login();
    expect((await t.status(s)).dokumen.map((d) => d.versiBerlaku)).toEqual(["1", "1"]);
    const r1 = await t.setuju(s, "1");
    expect(r1.statusCode).toBe(200);
    expect(r1.json()).toMatchObject({ perluSetuju: false, baru: 2 });
    expect(await db.transaction((tx) => sudahSetujuSk(tx, s.akunId, jam))).toBe(true);

    // Akhir Jan: v2 (wajib, Feb) & v3 (tidak wajib, Mar) dijadwalkan. Belum berlaku → tetap OK.
    jam = new Date("2030-01-20T03:00:00Z");
    expect((await muatDokumenLegal(db, semuaBerkas)).ditambah).toHaveLength(4);
    expect((await t.status(s)).perluSetuju).toBe(false);

    // Mar: v3 berlaku. Persetujuan v1 di bawah versi wajib v2 → perlu setuju.
    jam = new Date("2030-03-02T03:00:00Z");
    const st = await t.status(s);
    expect(st.perluSetuju).toBe(true);
    expect(st.dokumen.map((d) => [d.versiBerlaku, d.alasan])).toEqual([
      ["3", "VERSI_BARU"],
      ["3", "VERSI_BARU"],
    ]);
    expect(await db.transaction((tx) => sudahSetujuSk(tx, s.akunId, jam))).toBe(false);

    // Menyetujui v2 (bukan yang berlaku) ditolak 409; v3 diterima.
    const lama = await t.setuju(s, "2");
    expect(lama.statusCode).toBe(409);
    expect(lama.json()).toMatchObject({ kode: "VERSI_BERUBAH" });
    const r3 = await t.setuju(s, "3");
    expect(r3.statusCode).toBe(200);
    expect(r3.json()).toMatchObject({ perluSetuju: false, baru: 2 });
    expect(await db.transaction((tx) => sudahSetujuSk(tx, s.akunId, jam))).toBe(true);
    // Idempoten.
    expect((await t.setuju(s, "3")).json()).toMatchObject({ baru: 0 });

    const baris = await q(
      `SELECT d.versi, p.kanal, p.disetujui_pada, p.ip_hmac, p.user_agent_ringkas
         FROM persetujuan_legal p JOIN dokumen_legal d ON d.id = p.dokumen_legal_id
        WHERE p.akun_id = $1 ORDER BY p.disetujui_pada, d.jenis`,
      [s.akunId],
    );
    expect(baris.map((b) => b["versi"])).toEqual(["1", "1", "3", "3"]);
    expect(
      baris.every(
        (b) => b["kanal"] === "PWA" && b["ip_hmac"] === null && b["user_agent_ringkas"] === null,
      ),
    ).toBe(true);
    const audit = await q(
      `SELECT data FROM log_audit WHERE jenis = 'PERSETUJUAN_LEGAL' AND ref_id = $1`,
      [s.akunId],
    );
    expect(audit).toHaveLength(4);
    expect(JSON.stringify(audit)).not.toContain("+62");

    // Teks publik = versi berlaku (v3) dengan hash yang tercatat.
    const g = await t.app.inject({ method: "GET", url: "/api/legal/privasi" });
    expect(g.statusCode).toBe(200);
    expect(g.json()).toMatchObject({
      versi: "3",
      isi: "# KEBIJAKAN_PRIVASI v3\n\nTeks fiktif versi 3.",
    });
  });

  it("akun lain tidak terpengaruh: persetujuan per akun (sesi menentukan akun)", async () => {
    const t = rakit();
    const a = await t.login();
    expect((await t.status(a)).perluSetuju).toBe(true);
    expect((await t.status(a)).dokumen.map((d) => d.alasan)).toEqual([
      "BELUM_PERNAH_SETUJU",
      "BELUM_PERNAH_SETUJU",
    ]);
  });

  it("berkas di server diubah tanpa versi baru → GET 503 & POST 503, tidak dicatat", async () => {
    const ubah = semuaBerkas.map((b) =>
      b.versi === "3" && b.jenis === "SYARAT_KETENTUAN"
        ? { ...b, isi: "diubah", hashIsi: hashIsiLegal("diubah") }
        : b,
    );
    const t = rakit(ubah);
    expect((await t.app.inject({ method: "GET", url: "/api/legal/syarat" })).statusCode).toBe(503);
    const s = await t.login();
    expect((await t.setuju(s, "3")).statusCode).toBe(503);
    expect(await q(`SELECT 1 FROM persetujuan_legal WHERE akun_id = $1`, [s.akunId])).toHaveLength(
      0,
    );
  });
});

describe.skipIf(!URL_UJI)("manifes asli docs/legal (PostgreSQL nyata)", () => {
  it("dimuat dengan --izinkan-draf lalu disajikan utuh lewat GET /api/legal", async () => {
    const nama = `nekat_uji_t017m_${randomBytes(4).toString("hex")}`;
    const admin = buatDb(URL_UJI ?? "");
    await admin.$client.query(`CREATE DATABASE ${nama}`);
    const u = new URL(URL_UJI ?? "");
    u.pathname = `/${nama}`;
    const db = buatDb(u.toString());
    // DROP … WITH (FORCE) bisa memutus koneksi pool yang belum tertutup: jangan jadi galat tak tertangani.
    db.$client.on("error", () => undefined);
    try {
      await jalankanMigrasi(db);
      const berkas = await bacaDokumenLegal(
        fileURLToPath(new URL("../../../../docs/legal", import.meta.url)),
      );
      expect((await muatDokumenLegal(db, berkas, { izinkanDraf: true })).konflik).toEqual([]);
      const legal = new LayananLegalPg({
        repo: buatRepoPersetujuanLegal(db),
        berkas,
        sekarang: () => new Date("2027-01-01T00:00:00Z"),
      });
      const app = buatApp({ logger: false, legal });
      const r = await app.inject({ method: "GET", url: "/api/legal/syarat" });
      expect(r.statusCode).toBe(200);
      const b = r.json<{ versi: string; isi: string }>();
      expect(b.versi).toBe("1");
      expect(b.isi).toBe(berkas.find((x) => x.jenis === "SYARAT_KETENTUAN")?.isi);
      expect(b.isi).toContain("# Syarat & Ketentuan Penggunaan NEKAT");
    } finally {
      await db.$client.end();
      await admin.$client.query(`DROP DATABASE IF EXISTS ${nama} WITH (FORCE)`);
      await admin.$client.end();
    }
  });
});
