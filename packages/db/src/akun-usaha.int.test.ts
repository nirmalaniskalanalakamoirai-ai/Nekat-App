// T-082a1 skema akun usaha & anonimisasi (docs/spec/T-081-akun-usaha.md v0.3.1 §3.1–§3.4, §3.6, §3.8) terhadap
// PostgreSQL NYATA dengan role terpisah (T-056): migrasi sebagai migrator, aplikasi sebagai role app.
//   - AU-I-09: `akun_usaha_selaras` — SQL manual yang hanya mengubah `jenis_pelanggan`, upsert `akun_usaha` tanpa
//     update akun, DELETE baris AKTIF, pindah akun_id → gagal commit; percobaan melewati trigger sebagai role app
//     (DISABLE TRIGGER, DROP TRIGGER, session_replication_role) ditolak; jalur repo yang benar lolos.
//   - AU-I-44: INSERT akun baru dengan `jenis_pelanggan` ≠ PERORANGAN → gagal commit.
//   - AU-I-08 (a)(b)(c): `anonimkan_akun` untuk pengajuan AJUAN, Mitra AKTIF, Franchise AKTIF; lingkaran tetap
//     benar (regresi T-075a); SECURITY DEFINER + search_path dipertahankan; role app tetap tanpa EXECUTE.
//   - CHECK & FK komposit (§3.1–§3.4), upsert bersyarat (B4), urutan kunci advisory `akun-usaha:{akun}` (§3.8).
//   - Review T-082a1: O1 alasan cabut netral saat hapus akun, O4 rujukan AKTIF sah, O5 DO block prasyarat, O6
//     kedua pemenang balapan A1 ∥ hapus + write-skew REPEATABLE READ.
// Jalan bila DATABASE_URL_TEST diisi. SEMUA DATA FIKTIF.
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buatDb, FOLDER_MIGRASI, tutupDb, type Db } from "./koneksi.js";
import {
  bacaFlagPengajuanMitra,
  cabutAkunUsaha,
  denganKunciAkunUsaha,
  selaraskanJenisPelanggan,
  teksKunciAkunUsaha,
  upsertAkunUsahaAktif,
} from "./repo/akun-usaha.js";
import {
  buatPeranUji,
  hapusPeranUji,
  siapkanDbBerperan,
  type PeranUji,
} from "./repo/peran-uji.test-util.js";
import { jalankanSeed } from "./seed.js";

const URL_ADMIN = process.env["DATABASE_URL_TEST"];

/** Kode & pesan galat PostgreSQL (drizzle membungkus galat driver di `cause`). */
function galatPg(e: unknown): { code: string; teks: string } {
  const bagian: string[] = [];
  let code = "";
  let x: unknown = e;
  while (x instanceof Error) {
    bagian.push(x.message);
    const c = (x as { code?: unknown }).code;
    if (typeof c === "string" && code === "") code = c;
    x = x.cause;
  }
  return { code, teks: bagian.join(" | ") };
}

async function gagal(p: Promise<unknown>): Promise<{ code: string; teks: string }> {
  try {
    await p;
  } catch (e) {
    return galatPg(e);
  }
  throw new Error("Diharapkan gagal, ternyata berhasil");
}

describe.skipIf(!URL_ADMIN)(
  "T-082a1 akun usaha: skema, trigger selaras, anonimkan (PostgreSQL nyata)",
  () => {
    const namaDb = `nekat_uji_au_${randomBytes(4).toString("hex")}`;
    const peran: PeranUji = buatPeranUji();
    let app: Db;
    let mig: Db;
    let nomor = 0;
    let zona = "";
    let gudang = "";
    let dokSk = "";
    let dokKp = "";
    let adminId = "";

    const q = async (d: Db, s: string, p: unknown[] = []) =>
      (await d.$client.query<Record<string, unknown>>(s, p)).rows;
    const satu = async (d: Db, s: string, p: unknown[] = []) =>
      String((await q(d, s, p))[0]?.["id"]);
    const superuser = async (s: string, url = URL_ADMIN ?? "") => {
      const k = new pg.Client({ connectionString: url });
      await k.connect();
      try {
        await k.query(s);
      } finally {
        await k.end();
      }
    };

    /** Jalankan beberapa pernyataan dalam SATU transaksi eksplisit (constraint trigger tertunda dicek saat COMMIT). */
    async function tx(
      d: Db,
      pernyataan: readonly (readonly [string, unknown[]?])[],
    ): Promise<void> {
      const k = await d.$client.connect();
      try {
        await k.query("BEGIN");
        try {
          for (const [s, p] of pernyataan) await k.query(s, p ?? []);
          await k.query("COMMIT");
        } catch (e) {
          await k.query("ROLLBACK").catch(() => undefined);
          throw e;
        }
      } finally {
        k.release();
      }
    }

    const akun = (nama = "Uji") =>
      satu(
        app,
        `INSERT INTO akun (nomor_hp_e164, hp_hmac, hp_hmac_kunci_versi, hp_terverifikasi_pada, nama_panggilan)
       VALUES ($1, $2, 1, now(), $3) RETURNING id`,
        [`+62813991${String(++nomor).padStart(5, "0")}`, randomBytes(16), nama],
      );

    /** Pengajuan fiktif berstatus `status` (diputus oleh admin uji bila status memerlukan). */
    async function pengajuan(akunId: string, status = "AJUAN", opsi: { lainnya?: boolean } = {}) {
      const diputus = ["PERLU_PERBAIKAN", "DIVERIFIKASI", "DITOLAK", "DICABUT"].includes(status);
      return satu(
        app,
        `INSERT INTO pengajuan_mitra (akun_id, status, nama_usaha, jenis_usaha, jenis_usaha_lain, alamat_usaha_teks,
         patokan, lat, lng, zona_id, nib, npwp_enc, npwp_kunci_versi, sk_mitra_dokumen_id, kp_dokumen_id,
         catatan_admin, diajukan_pada, diputus_oleh, diputus_pada, boleh_ajukan_ulang_sejak)
       VALUES ($1, $2, 'Warung Fiktif', $3, $4, 'Jl. Contoh Fiktif No. 1', 'Dekat pos ronda fiktif', -6.2, 106.8,
         $5, '1234567890123', $6, 1, $7, $8, $9, now(), $10, $11, $12) RETURNING id`,
        [
          akunId,
          status,
          opsi.lainnya ? "LAINNYA" : "WARUNG_KELONTONG",
          opsi.lainnya ? "Usaha fiktif" : null,
          zona,
          randomBytes(24),
          dokSk,
          dokKp,
          diputus ? "Catatan admin fiktif" : null,
          diputus ? adminId : null,
          diputus ? new Date().toISOString() : null,
          status === "DITOLAK" ? new Date().toISOString() : null,
        ],
      );
    }

    async function foto(akunId: string, pengajuanId: string | null, urutan: number | null) {
      const kunci = `mitra/${randomBytes(16).toString("hex")}`;
      await q(
        app,
        `INSERT INTO foto_pengajuan_mitra (akun_id, pengajuan_id, urutan, kunci_objek, sha256, mime, ukuran_byte,
         lebar, tinggi, kedaluwarsa_pada)
       VALUES ($1, $2, $3, $4, $5, 'image/jpeg', 1000, 10, 10, CASE WHEN $2::uuid IS NULL THEN now() + interval '1 hour' END)`,
        [akunId, pengajuanId, urutan, kunci, randomBytes(32)],
      );
      return kunci;
    }

    async function outlet(akunId: string | null) {
      return satu(
        app,
        `INSERT INTO outlet_franchise (nama_outlet, alamat_usaha_teks, lat, lng, zona_id, nomor_rujukan_perjanjian,
         status, akun_id, dibuat_oleh, ditautkan_oleh)
       VALUES ('Outlet Fiktif', 'Jl. Outlet Fiktif 2', -6.21, 106.81, $1, 'PKS/FIKTIF/001', $2, $3, $4, $5)
       RETURNING id`,
        [zona, akunId ? "AKTIF" : "DRAF", akunId, adminId, akunId ? adminId : null],
      );
    }

    /** Jalur repo yang benar (A1 / F-2): advisory → upsert bersyarat → selaraskan akun bersyarat AKTIF. */
    async function aktifkan(
      akunId: string,
      m:
        | { jenis: "MITRA_GROSIR"; pengajuanMitraId: string }
        | { jenis: "FRANCHISE"; outletFranchiseId: string },
    ) {
      return denganKunciAkunUsaha(app, akunId, async (t) => {
        const u = await upsertAkunUsahaAktif(t, { akunId, aktifSejak: new Date(), ...m });
        if (u !== "OK") return u;
        const s = await selaraskanJenisPelanggan(t, akunId, { wajibAkunAktif: true });
        if (s !== "OK") throw new Error(s);
        return s;
      });
    }

    async function mitraAktif(nama = "Mitra") {
      const a = await akun(nama);
      const p = await pengajuan(a, "DIVERIFIKASI");
      expect(await aktifkan(a, { jenis: "MITRA_GROSIR", pengajuanMitraId: p })).toBe("OK");
      return { a, p };
    }

    const jenisPelanggan = async (a: string) =>
      String(
        (await q(app, `SELECT jenis_pelanggan FROM akun WHERE id = $1`, [a]))[0]?.[
          "jenis_pelanggan"
        ],
      );

    beforeAll(async () => {
      await superuser(`CREATE DATABASE ${namaDb}`);
      const u = new URL(URL_ADMIN ?? "");
      u.pathname = `/${namaDb}`;
      const { urlApp, urlMigrator } = await siapkanDbBerperan(u.toString(), peran);
      app = buatDb(urlApp);
      mig = buatDb(urlMigrator);
      await jalankanSeed(app);
      gudang = await satu(
        app,
        `INSERT INTO gudang (kode_konfig, nama, jenis) VALUES ('g-au', 'Gudang', 'PUSAT') RETURNING id`,
      );
      zona = await satu(
        app,
        `INSERT INTO zona (kode_konfig, nama_kelurahan, gudang_id) VALUES ('z-au', 'Kel', $1) RETURNING id`,
        [gudang],
      );
      dokSk = await satu(
        app,
        `INSERT INTO dokumen_legal (jenis, versi, hash_isi, berlaku_mulai) VALUES ('SK_MITRA', 'skm-uji', $1, now())
       RETURNING id`,
        [randomBytes(32)],
      );
      dokKp = await satu(
        app,
        `INSERT INTO dokumen_legal (jenis, versi, hash_isi, berlaku_mulai) VALUES ('KEBIJAKAN_PRIVASI', 'kp-au', $1, now())
       RETURNING id`,
        [randomBytes(32)],
      );
      adminId = await satu(
        app,
        `INSERT INTO admin (nama, nomor_hp_e164) VALUES ('Admin Fiktif', '+6281300008201') RETURNING id`,
      );
    }, 120_000);

    afterAll(async () => {
      await tutupDb(app);
      await tutupDb(mig);
      await superuser(`DROP DATABASE IF EXISTS ${namaDb} WITH (FORCE)`);
      await hapusPeranUji(URL_ADMIN ?? "", peran);
    });

    describe("AU-I-09 trigger akun_usaha_selaras (role app)", () => {
      it("O5: DO block prasyarat migrasi lolos pada data bersih dan gagal bila ada akun bukan PERORANGAN tanpa akun_usaha", async () => {
        // Tes PERTAMA di berkas: belum ada akun usaha sah, jadi kondisi sama dengan DB sebelum migrasi 0040.
        const isi = readFileSync(join(FOLDER_MIGRASI, "0040_akun_usaha_t082a1.sql"), "utf8");
        const blok = isi.split("--> statement-breakpoint").find((x) => x.includes("DO $$"));
        expect(blok).toBeDefined();
        await akun();
        await q(app, blok ?? "");
        const g = await gagal(
          tx(app, [
            [
              `INSERT INTO akun (nomor_hp_e164, hp_hmac, hp_hmac_kunci_versi, hp_terverifikasi_pada, jenis_pelanggan)
                 VALUES ($1, $2, 1, now(), 'MITRA_GROSIR')`,
              [`+62813993${String(++nomor).padStart(5, "0")}`, randomBytes(16)],
            ],
            [blok ?? ""],
          ]),
        );
        expect(g.code).toBe("23514");
        expect(g.teks).toMatch(/T-082a1: 1 akun ber-jenis_pelanggan bukan PERORANGAN/);
      });

      it("UPDATE jenis_pelanggan saja (SQL manual) → gagal commit 23514 akun_usaha_selaras, untuk MITRA_GROSIR dan FRANCHISE", async () => {
        const a = await akun();
        for (const jenis of ["MITRA_GROSIR", "FRANCHISE"]) {
          const g = await gagal(
            tx(app, [[`UPDATE akun SET jenis_pelanggan = $2 WHERE id = $1`, [a, jenis]]]),
          );
          expect(g.code).toBe("23514");
          expect(g.teks).toMatch(/akun_usaha_selaras/);
        }
        expect(await jenisPelanggan(a)).toBe("PERORANGAN");
      });

      it("upsert akun_usaha AKTIF tanpa update akun → gagal commit; dengan update akun di transaksi yang sama → lolos", async () => {
        const a = await akun();
        const p = await pengajuan(a, "DIVERIFIKASI");
        const ins = `INSERT INTO akun_usaha (akun_id, jenis, status, pengajuan_mitra_id, aktif_sejak)
                   VALUES ($1, 'MITRA_GROSIR', 'AKTIF', $2, now())`;
        const g = await gagal(tx(app, [[ins, [a, p]]]));
        expect(g.code).toBe("23514");
        expect(g.teks).toMatch(/akun_usaha_selaras/);
        expect(await q(app, `SELECT 1 FROM akun_usaha WHERE akun_id = $1`, [a])).toEqual([]);
        // Urutan tulis tidak penting: dicek saat commit.
        await tx(app, [
          [`UPDATE akun SET jenis_pelanggan = 'MITRA_GROSIR' WHERE id = $1`, [a]],
          [ins, [a, p]],
        ]);
        expect(await jenisPelanggan(a)).toBe("MITRA_GROSIR");
      });

      it("cabut akun_usaha tanpa mereset akun, DELETE baris AKTIF, atau memindah akun_id → gagal commit", async () => {
        const { a } = await mitraAktif();
        const b = await akun("Lain");
        for (const s of [
          [
            `UPDATE akun_usaha SET status = 'DICABUT', dicabut_pada = now(), dicabut_oleh = $2, alasan_cabut = 'Uji cabut'
           WHERE akun_id = $1`,
            [a, adminId],
          ],
          [`DELETE FROM akun_usaha WHERE akun_id = $1`, [a]],
          [`UPDATE akun_usaha SET akun_id = $2 WHERE akun_id = $1`, [a, b]],
        ] as const) {
          const g = await gagal(tx(app, [[s[0], [...s[1]]]]));
          // Pindah akun_id juga dihadang FK komposit (pengajuan milik akun lain) — keduanya menolak.
          expect(["23514", "23503"]).toContain(g.code);
        }
        // DELETE: khusus dicek trigger (bukan FK).
        const g = await gagal(tx(app, [[`DELETE FROM akun_usaha WHERE akun_id = $1`, [a]]]));
        expect(g.teks).toMatch(/akun_usaha_selaras/);
        expect(await jenisPelanggan(a)).toBe("MITRA_GROSIR");
      });

      it("SET CONSTRAINTS … IMMEDIATE tetap memeriksa (gagal di pernyataan); SET CONSTRAINTS ALL DEFERRED tidak melewati commit", async () => {
        const a = await akun();
        const g1 = await gagal(
          tx(app, [
            [`SET CONSTRAINTS akun_usaha_selaras IMMEDIATE`],
            [`UPDATE akun SET jenis_pelanggan = 'FRANCHISE' WHERE id = $1`, [a]],
          ]),
        );
        expect(g1.code).toBe("23514");
        const g2 = await gagal(
          tx(app, [
            [`SET CONSTRAINTS ALL DEFERRED`],
            [`UPDATE akun SET jenis_pelanggan = 'FRANCHISE' WHERE id = $1`, [a]],
          ]),
        );
        expect(g2.code).toBe("23514");
      });

      it("O4: akun_usaha AKTIF wajib merujuk pengajuan DIVERIFIKASI / outlet AKTIF; mengubah rujukan sendirian → gagal commit; cabut lengkap → lolos", async () => {
        // (i) Pengajuan masih AJUAN.
        const a = await akun();
        const pa = await pengajuan(a, "AJUAN");
        const g1 = await gagal(
          tx(app, [
            [`UPDATE akun SET jenis_pelanggan = 'MITRA_GROSIR' WHERE id = $1`, [a]],
            [
              `INSERT INTO akun_usaha (akun_id, jenis, status, pengajuan_mitra_id, aktif_sejak)
                 VALUES ($1, 'MITRA_GROSIR', 'AKTIF', $2, now())`,
              [a, pa],
            ],
          ]),
        );
        expect(g1.code).toBe("23514");
        expect(g1.teks).toMatch(/tanpa pengajuan DIVERIFIKASI/);
        // (ii) Mitra AKTIF: pengajuan dicabut tanpa mencabut akun_usaha.
        const { a: m, p } = await mitraAktif();
        const g2 = await gagal(
          tx(app, [[`UPDATE pengajuan_mitra SET status = 'DICABUT' WHERE id = $1`, [p]]]),
        );
        expect(g2.teks).toMatch(/tanpa pengajuan DIVERIFIKASI/);
        // (iii) Franchise AKTIF: outlet dicabut / dipindah akun tanpa mencabut akun_usaha.
        const f = await akun();
        const o = await outlet(f);
        expect(await aktifkan(f, { jenis: "FRANCHISE", outletFranchiseId: o })).toBe("OK");
        const g3 = await gagal(
          tx(app, [
            [
              `UPDATE outlet_franchise SET status = 'DICABUT', dicabut_pada = now(), dicabut_oleh = $2,
                      alasan_cabut = 'Uji cabut outlet' WHERE id = $1`,
              [o, adminId],
            ],
          ]),
        );
        expect(g3.teks).toMatch(/tanpa outlet AKTIF/);
        // (iv) Cabut lengkap (A4): akun_usaha + pengajuan + akun di satu transaksi → lolos.
        await tx(app, [
          [
            `UPDATE akun_usaha SET status = 'DICABUT', dicabut_pada = now(), dicabut_oleh = $2,
                    alasan_cabut = 'Uji cabut lengkap' WHERE akun_id = $1`,
            [m, adminId],
          ],
          [`UPDATE pengajuan_mitra SET status = 'DICABUT' WHERE id = $1`, [p]],
          [`UPDATE akun SET jenis_pelanggan = 'PERORANGAN' WHERE id = $1`, [m]],
        ]);
        expect(await jenisPelanggan(m)).toBe("PERORANGAN");
      });

      it("O6 write-skew: REPEATABLE READ akun→MITRA_GROSIR ∥ REPEATABLE READ akun_usaha→AKTIF, commit dua urutan → keduanya ditolak", async () => {
        for (const duluan of ["akun", "usaha"] as const) {
          const a = await akun();
          const p = await pengajuan(a, "DIVERIFIKASI");
          const k1 = await app.$client.connect();
          const k2 = await app.$client.connect();
          try {
            await k1.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
            await k2.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
            await k1.query(`UPDATE akun SET jenis_pelanggan = 'MITRA_GROSIR' WHERE id = $1`, [a]);
            await k2.query(
              `INSERT INTO akun_usaha (akun_id, jenis, status, pengajuan_mitra_id, aktif_sejak)
                 VALUES ($1, 'MITRA_GROSIR', 'AKTIF', $2, now())`,
              [a, p],
            );
            const urutan = duluan === "akun" ? [k1, k2] : [k2, k1];
            for (const k of urutan) {
              const g = await gagal(k.query("COMMIT"));
              expect(g.code).toBe("23514");
              expect(g.teks).toMatch(/akun_usaha_selaras/);
            }
          } finally {
            await k1.query("ROLLBACK").catch(() => undefined);
            await k2.query("ROLLBACK").catch(() => undefined);
            k1.release();
            k2.release();
          }
          expect(await jenisPelanggan(a)).toBe("PERORANGAN");
          expect(await q(app, `SELECT 1 FROM akun_usaha WHERE akun_id = $1`, [a])).toEqual([]);
        }
      });

      it("percobaan melewati trigger sebagai role app ditolak: DISABLE TRIGGER, DROP TRIGGER, session_replication_role, ganti fungsi", async () => {
        for (const s of [
          `ALTER TABLE akun DISABLE TRIGGER akun_usaha_selaras`,
          `ALTER TABLE akun_usaha DISABLE TRIGGER ALL`,
          `DROP TRIGGER akun_usaha_selaras ON akun`,
          `SET session_replication_role = replica`,
          `CREATE OR REPLACE FUNCTION akun_usaha_selaras() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$`,
          `CREATE TEMP TABLE akun_usaha (akun_id uuid)`,
        ]) {
          const g = await gagal(q(app, s));
          expect(g.code, s).toBe("42501");
        }
        // Trigger tetap terpasang & aktif di kedua tabel.
        expect(
          await q(
            app,
            `SELECT tgrelid::regclass::text AS t, tgenabled AS e, tgdeferrable AS d, tginitdeferred AS i
             FROM pg_trigger WHERE tgname = 'akun_usaha_selaras' ORDER BY 1`,
          ),
        ).toEqual([
          { t: "akun", e: "O", d: true, i: true },
          { t: "akun_usaha", e: "O", d: true, i: true },
          { t: "outlet_franchise", e: "O", d: true, i: true },
          { t: "pengajuan_mitra", e: "O", d: true, i: true },
        ]);
      });

      it("jalur repo: aktifkan Mitra → cabut → aktifkan ulang (upsert baris DICABUT) selalu selaras; upsert kedua saat AKTIF → SUDAH_AKUN_USAHA", async () => {
        const { a, p } = await mitraAktif();
        expect(await jenisPelanggan(a)).toBe("MITRA_GROSIR");
        // Mitra AKTIF ditautkan ke Franchise (AU-11) → ditolak upsert bersyarat.
        const o = await outlet(a);
        expect(await aktifkan(a, { jenis: "FRANCHISE", outletFranchiseId: o })).toBe(
          "SUDAH_AKUN_USAHA",
        );
        expect(await aktifkan(a, { jenis: "MITRA_GROSIR", pengajuanMitraId: p })).toBe(
          "SUDAH_AKUN_USAHA",
        );
        const versi = Number(
          (await q(app, `SELECT versi FROM akun_usaha WHERE akun_id = $1`, [a]))[0]?.["versi"],
        );
        const cabut = (v: number) =>
          denganKunciAkunUsaha(app, a, async (t) => {
            const r = await cabutAkunUsaha(t, {
              akunId: a,
              dicabutOleh: adminId,
              alasan: "Beralih ke Franchise (uji)",
              sekarang: new Date(),
              versiSebelum: v,
            });
            if (r === "OK") await selaraskanJenisPelanggan(t, a, { wajibAkunAktif: false });
            return r;
          });
        expect(await cabut(versi + 5)).toBe("KONFLIK");
        expect(await cabut(versi)).toBe("OK");
        expect(await cabut(versi + 1)).toBe("TIDAK_AKTIF");
        expect(await jenisPelanggan(a)).toBe("PERORANGAN");
        expect(await aktifkan(a, { jenis: "FRANCHISE", outletFranchiseId: o })).toBe("OK");
        expect(await jenisPelanggan(a)).toBe("FRANCHISE");
        expect(
          await q(
            app,
            `SELECT jenis, status, pengajuan_mitra_id, outlet_franchise_id, dicabut_oleh, alasan_cabut, versi::int AS v
             FROM akun_usaha WHERE akun_id = $1`,
            [a],
          ),
        ).toEqual([
          {
            jenis: "FRANCHISE",
            status: "AKTIF",
            pengajuan_mitra_id: null,
            outlet_franchise_id: o,
            dicabut_oleh: null,
            alasan_cabut: null,
            v: versi + 2,
          },
        ]);
      });

      it("selaraskan bersyarat AKTIF: akun DIBEKUKAN → AKUN_TIDAK_AKTIF (caller rollback), tidak ada status usaha tersisa", async () => {
        const a = await akun();
        const p = await pengajuan(a, "DIVERIFIKASI");
        await q(
          app,
          `UPDATE akun SET status = 'DIBEKUKAN', dibekukan_alasan = 'uji' WHERE id = $1`,
          [a],
        );
        await expect(aktifkan(a, { jenis: "MITRA_GROSIR", pengajuanMitraId: p })).rejects.toThrow(
          /AKUN_TIDAK_AKTIF/,
        );
        expect(await q(app, `SELECT 1 FROM akun_usaha WHERE akun_id = $1`, [a])).toEqual([]);
        expect(await jenisPelanggan(a)).toBe("PERORANGAN");
      });
    });

    describe("AU-I-44 INSERT akun baru", () => {
      it("jenis_pelanggan MITRA_GROSIR / FRANCHISE tanpa akun_usaha → gagal commit; PERORANGAN (bawaan) lolos", async () => {
        for (const jenis of ["MITRA_GROSIR", "FRANCHISE"]) {
          const g = await gagal(
            q(
              app,
              `INSERT INTO akun (nomor_hp_e164, hp_hmac, hp_hmac_kunci_versi, hp_terverifikasi_pada, jenis_pelanggan)
             VALUES ($1, $2, 1, now(), $3)`,
              [`+62813992${String(++nomor).padStart(5, "0")}`, randomBytes(16), jenis],
            ),
          );
          expect(g.code).toBe("23514");
          expect(g.teks).toMatch(/akun_usaha_selaras/);
        }
        expect(await jenisPelanggan(await akun())).toBe("PERORANGAN");
      });
    });

    describe("CHECK, UK & FK komposit (§3.1–§3.4)", () => {
      it("akun_usaha: dicabut_oleh NULL hanya untuk alasan AKUN_DIHAPUS; AKTIF wajib bersih; satu rujukan sesuai jenis", async () => {
        const { a } = await mitraAktif();
        const cabutTanpaAdmin = (alasan: string) =>
          tx(app, [
            [
              `UPDATE akun_usaha SET status = 'DICABUT', dicabut_pada = now(), dicabut_oleh = NULL, alasan_cabut = $2
             WHERE akun_id = $1`,
              [a, alasan],
            ],
            [`UPDATE akun SET jenis_pelanggan = 'PERORANGAN' WHERE id = $1`, [a]],
          ]);
        expect((await gagal(cabutTanpaAdmin("Alasan admin"))).teks).toMatch(/akun_usaha_dicabut/);
        await cabutTanpaAdmin("AKUN_DIHAPUS");
        for (const [s, kendala] of [
          [`UPDATE akun_usaha SET dicabut_pada = NULL WHERE akun_id = $1`, "akun_usaha_dicabut"],
          [`UPDATE akun_usaha SET alasan_cabut = NULL WHERE akun_id = $1`, "akun_usaha_dicabut"],
          [`UPDATE akun_usaha SET status = 'AKTIF' WHERE akun_id = $1`, "akun_usaha_aktif_bersih"],
          [
            `UPDATE akun_usaha SET jenis = 'FRANCHISE' WHERE akun_id = $1`,
            "akun_usaha_rujukan_jenis",
          ],
          [
            `UPDATE akun_usaha SET pengajuan_mitra_id = NULL WHERE akun_id = $1`,
            "akun_usaha_(satu_rujukan|rujukan_jenis)",
          ],
          [`UPDATE akun_usaha SET alasan_cabut = 'ab' WHERE akun_id = $1`, "akun_usaha_alasan"],
        ] as const) {
          expect((await gagal(q(app, s, [a]))).teks, s).toMatch(new RegExp(kendala));
        }
      });

      it("FK komposit: akun_usaha dan foto tidak bisa merujuk pengajuan/outlet milik akun lain", async () => {
        const a = await akun("A");
        const b = await akun("B");
        const pb = await pengajuan(b, "DIVERIFIKASI");
        const ob = await outlet(b);
        for (const [kolom, id] of [
          ["pengajuan_mitra_id", pb],
          ["outlet_franchise_id", ob],
        ] as const) {
          const g = await gagal(
            tx(app, [
              [
                `UPDATE akun SET jenis_pelanggan = $2 WHERE id = $1`,
                [a, kolom === "pengajuan_mitra_id" ? "MITRA_GROSIR" : "FRANCHISE"],
              ],
              [
                `INSERT INTO akun_usaha (akun_id, jenis, status, ${kolom}, aktif_sejak)
               VALUES ($1, $3, 'AKTIF', $2, now())`,
                [a, id, kolom === "pengajuan_mitra_id" ? "MITRA_GROSIR" : "FRANCHISE"],
              ],
            ]),
          );
          expect(g.code).toBe("23503");
        }
        const g = await gagal(foto(a, pb, 1));
        expect(g.code).toBe("23503");
        expect(g.teks).toMatch(/foto_pengajuan_mitra_pengajuan_akun_fk/);
      });

      it("pengajuan_mitra: lat/lng/alamat NULL hanya setelah anonimisasi; satu pengajuan hidup per akun; NIB 13 digit; LAINNYA wajib isian", async () => {
        const a = await akun();
        const p = await pengajuan(a);
        for (const kolom of ["lat", "lng", "alamat_usaha_teks"]) {
          const g = await gagal(
            q(app, `UPDATE pengajuan_mitra SET ${kolom} = NULL WHERE id = $1`, [p]),
          );
          expect(g.teks).toMatch(/pengajuan_mitra_lokasi_wajib/);
        }
        await q(
          app,
          `UPDATE pengajuan_mitra SET lat = NULL, lng = NULL, alamat_usaha_teks = NULL, dianonimkan_pada = now()
          WHERE id = $1`,
          [p],
        );
        const b = await akun();
        await pengajuan(b);
        expect((await gagal(pengajuan(b, "PERLU_PERBAIKAN"))).teks).toMatch(
          /pengajuan_mitra_hidup_uk/,
        );
        expect((await gagal(pengajuan(b, "DIVERIFIKASI"))).teks).toMatch(
          /pengajuan_mitra_hidup_uk/,
        );
        await pengajuan(b, "DITOLAK"); // riwayat tidak dibatasi
        const c = await akun();
        const pc = await pengajuan(c, "AJUAN", { lainnya: true });
        for (const [s, kendala] of [
          [`UPDATE pengajuan_mitra SET nib = '12345' WHERE id = $1`, "pengajuan_mitra_nib"],
          [
            `UPDATE pengajuan_mitra SET jenis_usaha_lain = NULL WHERE id = $1`,
            "pengajuan_mitra_jenis_usaha_lain",
          ],
          [
            `UPDATE pengajuan_mitra SET status = 'DITOLAK', diputus_oleh = $2, diputus_pada = now() WHERE id = $1`,
            "pengajuan_mitra_ditolak_jeda",
          ],
          [
            `UPDATE pengajuan_mitra SET status = 'DIVERIFIKASI' WHERE id = $1`,
            "pengajuan_mitra_diputus",
          ],
          [
            `UPDATE pengajuan_mitra SET npwp_kunci_versi = NULL WHERE id = $1`,
            "pengajuan_mitra_npwp",
          ],
          [
            `UPDATE pengajuan_mitra SET alasan_kode = 'BEBAS' WHERE id = $1`,
            "pengajuan_mitra_alasan_kode",
          ],
        ] as const) {
          const p2 = s.includes("$2") ? [pc, adminId] : [pc];
          expect((await gagal(q(app, s, p2))).teks, s).toMatch(new RegExp(kendala));
        }
      });

      it("foto: urutan 1–3 hanya bila terlampir; sementara wajib kedaluwarsa; UK urutan per pengajuan; mime terbatas", async () => {
        const a = await akun();
        const p = await pengajuan(a);
        await foto(a, p, 1);
        expect((await gagal(foto(a, p, 1))).teks).toMatch(/foto_pengajuan_mitra_urutan_uk/);
        expect((await gagal(foto(a, p, 4))).teks).toMatch(/foto_pengajuan_mitra_urutan/);
        expect((await gagal(foto(a, null, 1))).teks).toMatch(/foto_pengajuan_mitra_urutan/);
        const k = await foto(a, null, null);
        expect(
          (
            await gagal(
              q(
                app,
                `UPDATE foto_pengajuan_mitra SET kedaluwarsa_pada = NULL WHERE kunci_objek = $1`,
                [k],
              ),
            )
          ).teks,
        ).toMatch(/foto_pengajuan_mitra_sementara/);
        expect(
          (
            await gagal(
              q(app, `UPDATE foto_pengajuan_mitra SET mime = 'image/heic' WHERE kunci_objek = $1`, [
                k,
              ]),
            )
          ).teks,
        ).toMatch(/foto_pengajuan_mitra_mime/);
      });

      it("outlet_franchise: dicabut_oleh NULL hanya untuk AKUN_DIHAPUS; satu outlet AKTIF per akun; DRAF tanpa akun", async () => {
        const a = await akun();
        const o = await outlet(a);
        expect((await gagal(outlet(a))).teks).toMatch(/outlet_franchise_akun_aktif_uk/);
        expect(
          (
            await gagal(
              q(
                app,
                `UPDATE outlet_franchise SET status = 'DICABUT', dicabut_pada = now(), alasan_cabut = 'Alasan admin'
                WHERE id = $1`,
                [o],
              ),
            )
          ).teks,
        ).toMatch(/outlet_franchise_dicabut/);
        await q(
          app,
          `UPDATE outlet_franchise SET status = 'DICABUT', dicabut_pada = now(), alasan_cabut = 'AKUN_DIHAPUS' WHERE id = $1`,
          [o],
        );
        await outlet(a); // outlet lama DICABUT → boleh outlet AKTIF baru
        const d = await outlet(null);
        expect(
          (await gagal(q(app, `UPDATE outlet_franchise SET akun_id = $2 WHERE id = $1`, [d, a])))
            .teks,
        ).toMatch(/outlet_franchise_tautan/);
      });

      it("CHECK lama diperluas: dokumen_legal SK_MITRA, antrean PENGAJUAN_MITRA, outbox HAPUS_BERKAS; flag pengajuan tanpa baris seed (mati)", async () => {
        const a = await akun();
        const p = await pengajuan(a);
        await q(
          app,
          `INSERT INTO antrean_tinjauan (jenis, entitas_jenis, entitas_id) VALUES ('PENGAJUAN_MITRA', 'pengajuan_mitra', $1)`,
          [p],
        );
        await q(
          app,
          `INSERT INTO outbox (jenis, kunci_idempotensi, payload) VALUES ('HAPUS_BERKAS', $1, '{"kunciObjek":"x"}')`,
          [`hapus-berkas:uji-${randomBytes(4).toString("hex")}`],
        );
        expect(await bacaFlagPengajuanMitra(app)).toEqual({ aktif: false, sah: true });
        await q(
          app,
          `INSERT INTO konfigurasi (kunci, nilai) VALUES ('mitra.pengajuan_aktif', '"ya"')`,
        );
        expect(await bacaFlagPengajuanMitra(app)).toEqual({ aktif: false, sah: false });
        await q(app, `UPDATE konfigurasi SET nilai = 'true' WHERE kunci = 'mitra.pengajuan_aktif'`);
        expect(await bacaFlagPengajuanMitra(app)).toEqual({ aktif: true, sah: true });
        await q(app, `DELETE FROM konfigurasi WHERE kunci = 'mitra.pengajuan_aktif'`);
      });

      it("izin mitra.*: lihat = owner/admin/operasional_senior/cs; verifikasi = owner/admin/operasional_senior (bukan cs)", async () => {
        expect(
          await q(
            app,
            `SELECT izin_kode AS i, string_agg(peran_kode, ',' ORDER BY peran_kode) AS p FROM peran_izin
            WHERE izin_kode LIKE 'mitra.%' GROUP BY 1 ORDER BY 1`,
          ),
        ).toEqual([
          { i: "mitra.lihat", p: "admin,cs,operasional_senior,owner" },
          { i: "mitra.verifikasi", p: "admin,operasional_senior,owner" },
        ]);
      });
    });

    describe("AU-I-08 anonimkan_akun (pemilik fungsi = migrator)", () => {
      const anonimkan = (a: string) => q(mig, `SELECT anonimkan_akun($1)`, [a]);

      /** Kode grup 6 karakter dari abjad kode_link (tanpa 0/1/I/O), unik per pemanggilan. */
      const kodeLink = () => {
        const abjad = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
        let n = ++nomor * 7919 + 54321;
        let k = "";
        for (let i = 0; i < 6; i++) {
          k += abjad[n % 32] ?? "A";
          n = Math.floor(n / 32);
        }
        return k;
      };

      async function lingkaranMilik(pemilik: string, anggota: string) {
        const slot = await satu(
          app,
          `INSERT INTO slot_kirim (zona_id, tanggal, mulai, selesai, cut_off_pada)
         VALUES ($1, DATE '2032-01-01' + $2::int, '09:00', '12:00', '2031-12-01T00:00:00Z') RETURNING id`,
          [zona, ++nomor],
        );
        const g = await satu(
          app,
          `INSERT INTO grup (kode_link, host_akun_id, zona_id, slot_kirim_id, gudang_id, status, tagihan_diterbitkan_pada)
         VALUES ($1, $2, $3, $4, $5, 'HARGA_TERKUNCI', now()) RETURNING id`,
          [kodeLink(), pemilik, zona, slot, gudang],
        );
        const l = await satu(
          app,
          `INSERT INTO lingkaran (pemilik_akun_id, zona_id, dibuat_dari_grup_id) VALUES ($1, $2, $3) RETURNING id`,
          [pemilik, zona, g],
        );
        await q(
          app,
          `INSERT INTO anggota_lingkaran (lingkaran_id, akun_id, status, disetujui_pada, sumber, dokumen_legal_id)
         VALUES ($1, $2, 'SETUJU', now(), 'PENGATURAN', $3)`,
          [l, anggota, dokKp],
        );
        return l;
      }

      it("(a) pengajuan AJUAN + foto terlampir & sementara: DITARIK, PII NULL, foto ditandai + outbox HAPUS_BERKAS; pengajuan lama DITOLAK ikut dianonimkan", async () => {
        const a = await akun("Pemohon");
        const lama = await pengajuan(a, "DITOLAK");
        const p = await pengajuan(a, "AJUAN", { lainnya: true });
        const k1 = await foto(a, p, 1);
        const k2 = await foto(a, p, 2);
        const k3 = await foto(a, null, null);
        await anonimkan(a);
        expect(
          await q(
            app,
            `SELECT id, status, nama_usaha, jenis_usaha_lain, alamat_usaha_teks, patokan, lat, lng, nib, npwp_enc,
                  npwp_kunci_versi, catatan_admin, dianonimkan_pada IS NOT NULL AS anon
             FROM pengajuan_mitra WHERE akun_id = $1 ORDER BY status DESC`,
            [a],
          ),
        ).toEqual(
          [
            { id: lama, status: "DITOLAK" },
            { id: p, status: "DITARIK" },
          ].map((x) => ({
            ...x,
            nama_usaha: "[dihapus]",
            jenis_usaha_lain: null,
            alamat_usaha_teks: null,
            patokan: null,
            lat: null,
            lng: null,
            nib: null,
            npwp_enc: null,
            npwp_kunci_versi: null,
            catatan_admin: null,
            anon: true,
          })),
        );
        expect(
          await q(
            app,
            `SELECT count(*) FILTER (WHERE dihapus_pada IS NULL)::int AS sisa, count(*)::int AS n
             FROM foto_pengajuan_mitra WHERE akun_id = $1`,
            [a],
          ),
        ).toEqual([{ sisa: 0, n: 3 }]);
        const ob = await q(
          app,
          `SELECT kunci_idempotensi AS k, payload AS p, status AS s FROM outbox
          WHERE jenis = 'HAPUS_BERKAS' AND kunci_idempotensi = ANY($1) ORDER BY 1`,
          [[k1, k2, k3].map((k) => `hapus-berkas:${k}`)],
        );
        expect(ob).toEqual(
          [k1, k2, k3]
            .map((k) => ({ k: `hapus-berkas:${k}`, p: { kunciObjek: k }, s: "MENUNGGU" }))
            .sort((x, y) => (x.k < y.k ? -1 : 1)),
        );
        expect(await jenisPelanggan(a)).toBe("PERORANGAN");
        expect(await q(app, `SELECT 1 FROM akun_usaha WHERE akun_id = $1`, [a])).toEqual([]);
      });

      it("(b) Mitra AKTIF (pemilik lingkaran): commit; PERORANGAN; akun_usaha DICABUT AKUN_DIHAPUS tanpa admin; pengajuan DICABUT; lingkaran pindah ke anggota (regresi T-075a)", async () => {
        const { a, p } = await mitraAktif("Mitra Hapus");
        const w = await akun("Waris");
        const l = await lingkaranMilik(a, w);
        await foto(a, p, 1);
        await anonimkan(a);
        expect(
          await q(app, `SELECT status, jenis_pelanggan, nomor_hp_e164 FROM akun WHERE id = $1`, [
            a,
          ]),
        ).toEqual([{ status: "DIHAPUS", jenis_pelanggan: "PERORANGAN", nomor_hp_e164: null }]);
        expect(
          await q(
            app,
            `SELECT jenis, status, dicabut_oleh, alasan_cabut, dicabut_pada IS NOT NULL AS dc, pengajuan_mitra_id
             FROM akun_usaha WHERE akun_id = $1`,
            [a],
          ),
        ).toEqual([
          {
            jenis: "MITRA_GROSIR",
            status: "DICABUT",
            dicabut_oleh: null,
            alasan_cabut: "AKUN_DIHAPUS",
            dc: true,
            pengajuan_mitra_id: p,
          },
        ]);
        expect(
          await q(app, `SELECT status, alamat_usaha_teks, lat FROM pengajuan_mitra WHERE id = $1`, [
            p,
          ]),
        ).toEqual([{ status: "DICABUT", alamat_usaha_teks: null, lat: null }]);
        expect(
          await q(app, `SELECT pemilik_akun_id, nama FROM lingkaran WHERE id = $1`, [l]),
        ).toEqual([{ pemilik_akun_id: w, nama: null }]);
        expect(
          await q(
            app,
            `SELECT jenis FROM log_audit WHERE ref_jenis = 'akun' AND ref_id = $1 ORDER BY id`,
            [a],
          ),
        ).toEqual([{ jenis: "ANONIMISASI_AKUN" }]);
      });

      it("(c) Franchise AKTIF (anggota lingkaran): commit; PERORANGAN; akun_usaha & outlet DICABUT AKUN_DIHAPUS tanpa admin; keanggotaan dihapus", async () => {
        const a = await akun("Franchise Hapus");
        const o = await outlet(a);
        expect(await aktifkan(a, { jenis: "FRANCHISE", outletFranchiseId: o })).toBe("OK");
        const pemilik = await akun("Pemilik");
        const l = await lingkaranMilik(pemilik, a);
        await anonimkan(a);
        expect(await jenisPelanggan(a)).toBe("PERORANGAN");
        expect(
          await q(
            app,
            `SELECT status, dicabut_oleh, alasan_cabut FROM akun_usaha WHERE akun_id = $1
           UNION ALL SELECT status, dicabut_oleh, alasan_cabut FROM outlet_franchise WHERE id = $2`,
            [a, o],
          ),
        ).toEqual([
          { status: "DICABUT", dicabut_oleh: null, alasan_cabut: "AKUN_DIHAPUS" },
          { status: "DICABUT", dicabut_oleh: null, alasan_cabut: "AKUN_DIHAPUS" },
        ]);
        // Outlet tetap tercatat milik akun (riwayat) dan alamat usaha outlet tidak dihapus (bukan alamat pribadi).
        expect(
          await q(
            app,
            `SELECT akun_id, alamat_usaha_teks IS NOT NULL AS ada FROM outlet_franchise WHERE id = $1`,
            [o],
          ),
        ).toEqual([{ akun_id: a, ada: true }]);
        expect(
          await q(app, `SELECT akun_id FROM anggota_lingkaran WHERE lingkaran_id = $1`, [l]),
        ).toEqual([]);
      });

      it("hak & atribut: role app tanpa EXECUTE; SECURITY DEFINER + search_path dipertahankan; akun tanpa data usaha tetap bisa dihapus", async () => {
        const a = await akun();
        expect((await gagal(q(app, `SELECT anonimkan_akun($1)`, [a]))).code).toBe("42501");
        await anonimkan(a);
        expect(await jenisPelanggan(a)).toBe("PERORANGAN");
        const [f] = await q(
          app,
          `SELECT prosecdef, proconfig::text AS c FROM pg_proc WHERE oid = 'anonimkan_akun(uuid)'::regprocedure`,
        );
        expect(f).toEqual({ prosecdef: true, c: '{"search_path=pg_catalog, public, pg_temp"}' });
      });

      it("§3.8 urutan kunci: anonimkan_akun menunggu advisory `akun-usaha:{akun}` yang dipegang jalur status usaha (teks kunci repo = SQL)", async () => {
        const { a } = await mitraAktif("Mitra Kunci");
        const pemegang = await app.$client.connect();
        try {
          await pemegang.query("BEGIN");
          await pemegang.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
            teksKunciAkunUsaha(a.toUpperCase()),
          ]);
          let selesai = false;
          const hapus = anonimkan(a).then(() => {
            selesai = true;
          });
          // Tunggu sampai anonimkan benar-benar menunggu advisory (bukan sekadar belum dijadwalkan).
          let menunggu = false;
          for (let i = 0; i < 100 && !menunggu; i++) {
            await new Promise((r) => setTimeout(r, 20));
            menunggu =
              (
                await q(
                  app,
                  `SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted
                    AND objid = (hashtext($1)::bigint & 4294967295)`,
                  [teksKunciAkunUsaha(a)],
                )
              )[0]?.["n"] === 1;
          }
          expect(menunggu).toBe(true);
          expect(selesai).toBe(false);
          await pemegang.query("COMMIT");
          await hapus;
          expect(selesai).toBe(true);
        } finally {
          pemegang.release();
        }
        expect(await jenisPelanggan(a)).toBe("PERORANGAN");
      });

      it("aktifkan Mitra (jalur repo A1) ∥ anonimkan_akun, 25 putaran: tanpa 40P01; hapus menang → AKUN_TIDAK_AKTIF; aktifkan menang → hapus mencabut & commit; KEDUA hasil terjadi", async () => {
        let menangHapus = 0;
        let menangAktif = 0;
        const tunda = <T>(ms: number, f: () => Promise<T>) =>
          new Promise<T>((ok, tolak) => setTimeout(() => void f().then(ok, tolak), ms));
        for (let i = 0; i < 25; i++) {
          const a = await akun(`Balap ${String(i)}`);
          const p = await pengajuan(a, "DIVERIFIKASI");
          // Giliran berselang: putaran genap aktifkan dimulai dulu, ganjil hapus akun dulu; jeda 0–4 ms (balapan
          // nyata) dan 50 ms tiap putaran ke-5 (memastikan kedua pemenang muncul, O6).
          const jeda = i % 5 === 4 ? 50 : i % 5;
          const [r1, r2] = await Promise.allSettled(
            i % 2 === 0
              ? [
                  aktifkan(a, { jenis: "MITRA_GROSIR", pengajuanMitraId: p }),
                  tunda(jeda, () => anonimkan(a)),
                ]
              : [
                  tunda(jeda, () => aktifkan(a, { jenis: "MITRA_GROSIR", pengajuanMitraId: p })),
                  anonimkan(a),
                ],
          );
          expect(r2.status).toBe("fulfilled");
          if (r1.status === "rejected") {
            expect(galatPg(r1.reason).teks).toMatch(/AKUN_TIDAK_AKTIF/);
            menangHapus++;
            expect(await q(app, `SELECT 1 FROM akun_usaha WHERE akun_id = $1`, [a])).toEqual([]);
          } else {
            expect(r1.value).toBe("OK");
            menangAktif++;
            expect(
              await q(app, `SELECT status, alasan_cabut FROM akun_usaha WHERE akun_id = $1`, [a]),
            ).toEqual([{ status: "DICABUT", alasan_cabut: "AKUN_DIHAPUS" }]);
          }
          expect(
            await q(app, `SELECT status, jenis_pelanggan FROM akun WHERE id = $1`, [a]),
          ).toEqual([{ status: "DIHAPUS", jenis_pelanggan: "PERORANGAN" }]);
        }
        expect(menangHapus + menangAktif).toBe(25);
        expect(menangHapus).toBeGreaterThanOrEqual(1);
        expect(menangAktif).toBeGreaterThanOrEqual(1);
      });

      it("O1 (CWE-359): baris akun_usaha & outlet yang SUDAH DICABUT admin → alasan_cabut diganti penanda netral AKUN_DIHAPUS; jejak admin tetap", async () => {
        const rahasia = "Alasan admin berisi data pribadi fiktif: Bu Sari, Jl. Mawar 7";
        // Mitra dicabut admin (jalur A4) lalu hapus akun.
        const { a: m } = await mitraAktif("Mitra Dicabut");
        await denganKunciAkunUsaha(app, m, async (t) => {
          expect(
            await cabutAkunUsaha(t, {
              akunId: m,
              dicabutOleh: adminId,
              alasan: rahasia,
              sekarang: new Date(),
            }),
          ).toBe("OK");
          await t.execute(
            sql`UPDATE pengajuan_mitra SET status = 'DICABUT' WHERE akun_id = ${m} AND status = 'DIVERIFIKASI'`,
          );
          await selaraskanJenisPelanggan(t, m, { wajibAkunAktif: false });
        });
        // Franchise: outlet dicabut admin (jalur F-3) lalu hapus akun.
        const f = await akun("Franchise Dicabut");
        const o = await outlet(f);
        expect(await aktifkan(f, { jenis: "FRANCHISE", outletFranchiseId: o })).toBe("OK");
        await tx(app, [
          [
            `UPDATE akun_usaha SET status = 'DICABUT', dicabut_pada = now(), dicabut_oleh = $2, alasan_cabut = $3
               WHERE akun_id = $1`,
            [f, adminId, rahasia],
          ],
          [
            `UPDATE outlet_franchise SET status = 'DICABUT', dicabut_pada = now(), dicabut_oleh = $2, alasan_cabut = $3
               WHERE id = $1`,
            [o, adminId, rahasia],
          ],
          [`UPDATE akun SET jenis_pelanggan = 'PERORANGAN' WHERE id = $1`, [f]],
        ]);
        await anonimkan(m);
        await anonimkan(f);
        expect(
          await q(
            app,
            `SELECT akun_id AS id, alasan_cabut, dicabut_oleh FROM akun_usaha WHERE akun_id = ANY($1)
             UNION ALL SELECT id, alasan_cabut, dicabut_oleh FROM outlet_franchise WHERE id = $2 ORDER BY 1`,
            [[m, f], o],
          ),
        ).toEqual(
          [m, f, o]
            .sort()
            .map((id) => ({ id, alasan_cabut: "AKUN_DIHAPUS", dicabut_oleh: adminId })),
        );
        expect(
          await q(
            app,
            `SELECT count(*)::int AS n FROM akun_usaha WHERE alasan_cabut = $1
             UNION ALL SELECT count(*)::int FROM outlet_franchise WHERE alasan_cabut = $1`,
            [rahasia],
          ),
        ).toEqual([{ n: 0 }, { n: 0 }]);
      });
    });
  },
);
