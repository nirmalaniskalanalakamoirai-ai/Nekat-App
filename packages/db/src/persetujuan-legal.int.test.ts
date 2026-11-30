// Tes integrasi dokumen & persetujuan legal (T-017, keputusan §3, F-23) terhadap PostgreSQL NYATA.
// Jalan bila DATABASE_URL_TEST diisi. Tiap run membuat database sementara. Dokumen & hash fiktif,
// kecuali satu tes yang memuat manifes asli docs/legal/versi.json.
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buatDb, jalankanMigrasi, type Db } from "./koneksi.js";
import { bacaDokumenLegal, hashIsiLegal, type DokumenLegalBerkas } from "./legal/manifes.js";
import {
  buatRepoPersetujuanLegal,
  muatDokumenLegal,
  sudahSetujuSk,
} from "./repo/persetujuan-legal.js";

const URL_ADMIN = process.env["DATABASE_URL_TEST"];
const JENIS = ["SYARAT_KETENTUAN", "KEBIJAKAN_PRIVASI"] as const;
type Jenis = (typeof JENIS)[number];
/** Hash isi fiktif yang bisa dihitung ulang tes (bukti teks yang ditampilkan). */
const hashUji = (jenis: string, versi: string) => hashIsiLegal(`isi fiktif ${jenis} v${versi}`);
const dk = (jenis: Jenis, versi: string) => ({ jenis, versi, hashIsi: hashUji(jenis, versi) });

async function denganDbBaru<T>(awalan: string, fn: (db: Db) => Promise<T>): Promise<T> {
  const nama = `${awalan}_${randomBytes(4).toString("hex")}`;
  const admin = buatDb(URL_ADMIN ?? "");
  await admin.$client.query(`CREATE DATABASE ${nama}`);
  const u = new URL(URL_ADMIN ?? "");
  u.pathname = `/${nama}`;
  const db = buatDb(u.toString());
  // DROP … WITH (FORCE) memutus koneksi yang mungkin belum selesai ditutup: jangan jadi galat tak tertangani.
  db.$client.on("error", () => undefined);
  try {
    await jalankanMigrasi(db);
    return await fn(db);
  } finally {
    await db.$client.end();
    await admin.$client.query(`DROP DATABASE IF EXISTS ${nama} WITH (FORCE)`);
    await admin.$client.end();
  }
}

describe.skipIf(!URL_ADMIN)("persetujuan legal (PostgreSQL nyata)", () => {
  let db: Db;
  const namaDb = `nekat_uji_legal_${randomBytes(4).toString("hex")}`;
  let nomorHp = 81700000000;
  const q = async (s: string, p: unknown[] = []) =>
    (await db.$client.query<Record<string, unknown>>(s, p)).rows;
  const satu = async (s: string, p: unknown[] = []) => String((await q(s, p))[0]?.["id"]);
  const SEKARANG = new Date("2030-06-01T00:00:00Z");

  const akunBaru = () =>
    satu(
      `INSERT INTO akun (nomor_hp_e164, hp_hmac, hp_hmac_kunci_versi, hp_terverifikasi_pada)
       VALUES ($1, $2, 1, now()) RETURNING id`,
      [`+62${String(nomorHp++)}`, randomBytes(16)],
    );
  const dokumen = (jenis: string, versi: string, mulai: string, wajib: boolean) =>
    satu(
      `INSERT INTO dokumen_legal (jenis, versi, hash_isi, berlaku_mulai, wajib_setuju_ulang)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [jenis, versi, hashUji(jenis, versi), mulai, wajib],
    );
  const setujuSql = (akun: string, dok: string) =>
    q(
      `INSERT INTO persetujuan_legal (akun_id, dokumen_legal_id, disetujui_pada, kanal)
       VALUES ($1, $2, now(), 'PWA')`,
      [akun, dok],
    );
  const cek = (akun: string, kapan = SEKARANG) =>
    db.transaction((tx) => sudahSetujuSk(tx, akun, kapan));
  const doc: Record<string, string> = {};

  beforeAll(async () => {
    const a = buatDb(URL_ADMIN ?? "");
    await a.$client.query(`CREATE DATABASE ${namaDb}`);
    await a.$client.end();
    const u = new URL(URL_ADMIN ?? "");
    u.pathname = `/${namaDb}`;
    db = buatDb(u.toString());
    // DROP … WITH (FORCE) bisa memutus koneksi pool yang belum tertutup: jangan jadi galat tak tertangani.
    db.$client.on("error", () => undefined);
    await jalankanMigrasi(db);
  });

  afterAll(async () => {
    await db.$client.end();
    const a = buatDb(URL_ADMIN ?? "");
    await a.$client.query(`DROP DATABASE IF EXISTS ${namaDb} WITH (FORCE)`);
    await a.$client.end();
  });

  it("dokumen belum ada → sudahSetujuSk false (gagal tertutup), setujui ditolak", async () => {
    const a = await akunBaru();
    expect(await cek(a)).toBe(false);
    const repo = buatRepoPersetujuanLegal(db);
    const h = await repo.setujui({
      akunId: a,
      dokumen: [dk("SYARAT_KETENTUAN", "1")],
      kanal: "PWA",
      sekarang: SEKARANG,
    });
    expect(h).toMatchObject({ ok: false, alasan: "DOKUMEN_BELUM_ADA" });
  });

  it("F-23: v1 disetujui → v2 wajib → v3 tidak wajib → PERLU setuju; v2 atau v3 cukup", async () => {
    for (const j of JENIS) {
      doc[`${j}1`] = await dokumen(j, "1", "2030-01-01T00:00:00Z", true);
      doc[`${j}2`] = await dokumen(j, "2", "2030-02-01T00:00:00Z", true);
      doc[`${j}3`] = await dokumen(j, "3", "2030-03-01T00:00:00Z", false);
      // Versi masa depan (belum berlaku) tidak memengaruhi.
      doc[`${j}4`] = await dokumen(j, "4", "2031-01-01T00:00:00Z", true);
    }
    const repo = buatRepoPersetujuanLegal(db);

    const lama = await akunBaru();
    for (const j of JENIS) await setujuSql(lama, doc[`${j}1`] ?? "");
    expect(await cek(lama)).toBe(false);
    const st = await repo.status(lama, SEKARANG);
    expect(st.map((s) => [s.jenis, s.berlaku?.versi, s.alasan])).toEqual([
      ["SYARAT_KETENTUAN", "3", "VERSI_BARU"],
      ["KEBIJAKAN_PRIVASI", "3", "VERSI_BARU"],
    ]);

    const v2 = await akunBaru();
    for (const j of JENIS) await setujuSql(v2, doc[`${j}2`] ?? "");
    expect(await cek(v2)).toBe(true);

    const v3 = await akunBaru();
    for (const j of JENIS) await setujuSql(v3, doc[`${j}3`] ?? "");
    expect(await cek(v3)).toBe(true);
    // Setelah v4 (wajib) berlaku, v3 tidak cukup lagi.
    expect(await cek(v3, new Date("2031-01-02T00:00:00Z"))).toBe(false);

    // Hanya S&K terbaru, Kebijakan Privasi lama → ditolak.
    const sebagian = await akunBaru();
    await setujuSql(sebagian, doc["SYARAT_KETENTUAN3"] ?? "");
    await setujuSql(sebagian, doc["KEBIJAKAN_PRIVASI1"] ?? "");
    expect(await cek(sebagian)).toBe(false);
  });

  it("setujui: hanya versi berlaku; idempoten; kanal + waktu + log_audit tanpa PII; tanpa IP", async () => {
    const repo = buatRepoPersetujuanLegal(db);
    const a = await akunBaru();
    // Versi lama (2) & masa depan (4) ditolak, tidak ada yang tercatat (semua-atau-tidak).
    const salah = await repo.setujui({
      akunId: a,
      dokumen: [dk("SYARAT_KETENTUAN", "3"), dk("KEBIJAKAN_PRIVASI", "2")],
      kanal: "PWA",
      sekarang: SEKARANG,
    });
    expect(salah).toMatchObject({ ok: false, alasan: "VERSI_BUKAN_YANG_BERLAKU" });
    expect(await q(`SELECT 1 FROM persetujuan_legal WHERE akun_id = $1`, [a])).toHaveLength(0);
    const masaDepan = await repo.setujui({
      akunId: a,
      dokumen: [dk("SYARAT_KETENTUAN", "4")],
      kanal: "PWA",
      sekarang: SEKARANG,
    });
    expect(masaDepan).toMatchObject({ ok: false, alasan: "VERSI_BUKAN_YANG_BERLAKU" });

    const minta = () =>
      repo.setujui({
        akunId: a,
        dokumen: JENIS.map((jenis) => dk(jenis, "3")),
        kanal: "PWA",
        sekarang: SEKARANG,
      });
    const h1 = await minta();
    expect(h1).toMatchObject({ ok: true, baru: 2 });
    expect(h1.ok && h1.status.every((s) => !s.perluSetuju)).toBe(true);
    const h2 = await minta();
    expect(h2).toMatchObject({ ok: true, baru: 0 });
    expect(await cek(a)).toBe(true);

    const baris = await q(
      `SELECT kanal, disetujui_pada, ip_hmac, user_agent_ringkas FROM persetujuan_legal WHERE akun_id = $1`,
      [a],
    );
    expect(baris).toHaveLength(2);
    for (const b of baris) {
      expect(b["kanal"]).toBe("PWA");
      expect((b["disetujui_pada"] as Date).toISOString()).toBe(SEKARANG.toISOString());
      expect(b["ip_hmac"]).toBeNull();
      expect(b["user_agent_ringkas"]).toBeNull();
    }
    const audit = await q(
      `SELECT aktor, data FROM log_audit WHERE jenis = 'PERSETUJUAN_LEGAL' AND ref_id = $1`,
      [a],
    );
    expect(audit).toHaveLength(2); // tidak bertambah oleh permintaan ulang
    const teks = JSON.stringify(audit);
    expect(audit[0]?.["aktor"]).toBe("PENGGUNA");
    expect(teks).not.toMatch(/\+62|nomor/);
  });

  it("setujui paralel untuk akun yang sama → tepat satu baris & satu audit per dokumen", async () => {
    const repo = buatRepoPersetujuanLegal(db);
    const a = await akunBaru();
    const hasil = await Promise.all(
      Array.from({ length: 6 }, () =>
        repo.setujui({
          akunId: a,
          dokumen: JENIS.map((jenis) => dk(jenis, "3")),
          kanal: "APP",
          sekarang: SEKARANG,
        }),
      ),
    );
    expect(hasil.every((h) => h.ok)).toBe(true);
    expect(hasil.reduce((n, h) => n + (h.ok ? h.baru : 0), 0)).toBe(2);
    expect(await q(`SELECT 1 FROM persetujuan_legal WHERE akun_id = $1`, [a])).toHaveLength(2);
    expect(
      await q(`SELECT 1 FROM log_audit WHERE jenis = 'PERSETUJUAN_LEGAL' AND ref_id = $1`, [a]),
    ).toHaveLength(2);
  });

  it("hash isi tidak sama dengan versi berlaku → HASH_TIDAK_COCOK, tidak ada yang dicatat", async () => {
    const repo = buatRepoPersetujuanLegal(db);
    const a = await akunBaru();
    const h = await repo.setujui({
      akunId: a,
      dokumen: [
        dk("SYARAT_KETENTUAN", "3"),
        { ...dk("KEBIJAKAN_PRIVASI", "3"), hashIsi: hashUji("KEBIJAKAN_PRIVASI", "2") },
      ],
      kanal: "PWA",
      sekarang: SEKARANG,
    });
    expect(h).toMatchObject({ ok: false, alasan: "HASH_TIDAK_COCOK" });
    expect(await q(`SELECT 1 FROM persetujuan_legal WHERE akun_id = $1`, [a])).toHaveLength(0);
  });

  it("akun DIBEKUKAN → AKUN_TIDAK_AKTIF, tidak ada yang dicatat", async () => {
    const repo = buatRepoPersetujuanLegal(db);
    const a = await akunBaru();
    await q(`UPDATE akun SET status = 'DIBEKUKAN', dibekukan_alasan = 'uji' WHERE id = $1`, [a]);
    const h = await repo.setujui({
      akunId: a,
      dokumen: JENIS.map((jenis) => dk(jenis, "3")),
      kanal: "PWA",
      sekarang: SEKARANG,
    });
    expect(h).toMatchObject({ ok: false, alasan: "AKUN_TIDAK_AKTIF" });
    expect(await q(`SELECT 1 FROM persetujuan_legal WHERE akun_id = $1`, [a])).toHaveLength(0);
  });

  it("akun dihapus → AKUN_TIDAK_AKTIF; persetujuan tetap append-only", async () => {
    const repo = buatRepoPersetujuanLegal(db);
    const a = await akunBaru();
    await repo.setujui({
      akunId: a,
      dokumen: [dk("SYARAT_KETENTUAN", "3")],
      kanal: "PWA",
      sekarang: SEKARANG,
    });
    await expect(q(`DELETE FROM persetujuan_legal WHERE akun_id = $1`, [a])).rejects.toThrow(
      /append-only/,
    );
    await q(`UPDATE akun SET status = 'DIHAPUS' WHERE id = $1`, [a]);
    const h = await repo.setujui({
      akunId: a,
      dokumen: [dk("KEBIJAKAN_PRIVASI", "3")],
      kanal: "PWA",
      sekarang: SEKARANG,
    });
    expect(h).toMatchObject({ ok: false, alasan: "AKUN_TIDAK_AKTIF" });
  });
});

describe.skipIf(!URL_ADMIN)("muat-legal: manifes → dokumen_legal (PostgreSQL nyata)", () => {
  const FOLDER = fileURLToPath(new URL("../../../docs/legal", import.meta.url));
  const berkas = (
    jenis: (typeof JENIS)[number],
    versi: string,
    mulai: string,
    isi: string,
    o: Partial<DokumenLegalBerkas> = {},
  ): DokumenLegalBerkas => ({
    jenis,
    versi,
    berkas: "x.md",
    berlakuMulai: new Date(mulai),
    wajibSetujuUlang: true,
    draf: false,
    isi,
    hashIsi: hashIsiLegal(isi),
    ...o,
  });

  it("manifes asli: draf ditolak tanpa --izinkan-draf; dengan izin dimuat; ulang = idempoten", async () => {
    await denganDbBaru("nekat_uji_muatlegal", async (db) => {
      const dok = await bacaDokumenLegal(FOLDER);
      const tolak = await muatDokumenLegal(db, dok);
      expect(tolak.konflik.length).toBeGreaterThan(0);
      expect(tolak.konflik.join()).toMatch(/DRAF/);
      expect((await db.$client.query(`SELECT 1 FROM dokumen_legal`)).rowCount).toBe(0);

      const kering = await muatDokumenLegal(db, dok, { izinkanDraf: true, kering: true });
      expect(kering.ditambah).toHaveLength(2);
      expect((await db.$client.query(`SELECT 1 FROM dokumen_legal`)).rowCount).toBe(0);

      const h1 = await muatDokumenLegal(db, dok, { izinkanDraf: true });
      expect(h1).toMatchObject({ konflik: [], sudahAda: [] });
      expect(h1.ditambah).toHaveLength(2);
      const h2 = await muatDokumenLegal(db, dok); // sudah ada → tanpa izin draf pun lolos
      expect(h2).toMatchObject({ konflik: [], ditambah: [] });
      expect(h2.sudahAda).toHaveLength(2);
      const r = await db.$client.query<{ n: string; hash: Buffer }>(
        `SELECT count(*) OVER () AS n, hash_isi AS hash FROM dokumen_legal WHERE jenis = 'SYARAT_KETENTUAN'`,
      );
      expect(r.rows[0]?.n).toBe("1");
      expect(r.rows[0]?.hash).toEqual(dok.find((d) => d.jenis === "SYARAT_KETENTUAN")?.hashIsi);
      const audit = await db.$client.query(
        `SELECT 1 FROM log_audit WHERE jenis = 'DOKUMEN_LEGAL_DIMUAT'`,
      );
      expect(audit.rowCount).toBe(2);
    });
  });

  it("isi berubah / tanggal mundur / berlaku surut / jeda kurang (jam DB) → konflik, tidak ada yang ditulis", async () => {
    await denganDbBaru("nekat_uji_muatlegal", async (db) => {
      const MENIT = 60_000;
      const kini = Date.now();
      const iso = (ms: number) => new Date(ms).toISOString();
      const v1 = berkas("SYARAT_KETENTUAN", "1", "2020-01-01T00:00:00Z", "isi satu");
      // Versi pertama boleh bertanggal lampau.
      expect((await muatDokumenLegal(db, [v1])).ditambah).toEqual(["SYARAT_KETENTUAN v1"]);

      const diubah = { ...v1, isi: "isi satu diubah", hashIsi: hashIsiLegal("isi satu diubah") };
      const v2baik = berkas("SYARAT_KETENTUAN", "2", iso(kini + 60 * MENIT), "isi dua");
      const h = await muatDokumenLegal(db, [diubah, v2baik]);
      expect(h.konflik.join()).toMatch(/isi berkas berbeda/);
      const n = async () => (await db.$client.query(`SELECT 1 FROM dokumen_legal`)).rowCount;
      expect(await n()).toBe(1); // v2 yang sah pun tidak ditulis

      const tanggalBeda = { ...v1, berlakuMulai: new Date("2020-01-02T00:00:00Z") };
      expect((await muatDokumenLegal(db, [tanggalBeda])).konflik.join()).toMatch(
        /berbeda dari yang sudah dimuat/,
      );

      const surut = berkas("SYARAT_KETENTUAN", "2", iso(kini - 24 * 60 * MENIT), "isi dua");
      expect((await muatDokumenLegal(db, [v1, surut])).konflik.join()).toMatch(/masa lalu/);
      // Jeda minimal bawaan 5 menit dari jam DB.
      const mepet = berkas("SYARAT_KETENTUAN", "2", iso(kini + 2 * MENIT), "isi dua");
      expect((await muatDokumenLegal(db, [v1, mepet])).konflik.join()).toMatch(/minimal 5 menit/);
      // Jeda bisa diatur (CLI: LEGAL_JEDA_MINIMAL_MENIT).
      expect(
        (
          await muatDokumenLegal(db, [v1, v2baik], { jedaMinimalMs: 2 * 60 * MENIT, kering: true })
        ).konflik.join(),
      ).toMatch(/minimal 120 menit/);
      const mundur = berkas("SYARAT_KETENTUAN", "0", "2019-01-01T00:00:00Z", "isi nol");
      expect((await muatDokumenLegal(db, [mundur])).konflik.join()).toMatch(/lebih baru/);
      expect(await n()).toBe(1);

      const ok = await muatDokumenLegal(db, [v1, v2baik]);
      expect(ok).toMatchObject({ konflik: [], ditambah: ["SYARAT_KETENTUAN v2"] });
      expect(await n()).toBe(2);
    });
  });

  it("dua pemuat paralel → tiap versi tepat sekali (advisory lock + UK jenis/versi)", async () => {
    await denganDbBaru("nekat_uji_muatlegal", async (db) => {
      const d = [
        berkas("SYARAT_KETENTUAN", "1", "2030-01-01T00:00:00Z", "a"),
        berkas("KEBIJAKAN_PRIVASI", "1", "2030-01-01T00:00:00Z", "b"),
      ];
      const h = await Promise.all([muatDokumenLegal(db, d), muatDokumenLegal(db, d)]);
      expect(h.map((x) => x.ditambah.length).sort()).toEqual([0, 2]);
      expect((await db.$client.query(`SELECT 1 FROM dokumen_legal`)).rowCount).toBe(2);
    });
  });
});
