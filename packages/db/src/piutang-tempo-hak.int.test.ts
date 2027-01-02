// T-087 hak DB ledger piutang (T-086 §2.3.4, B3) dengan role terpisah (T-056): migrasi sebagai migrator, aplikasi
// sebagai role app.
//   - TMP-I-02: role app tidak bisa INSERT/UPDATE/DELETE/TRUNCATE piutang_tempo / jurnal_piutang / entri_piutang
//     (hak dicabut `siapkan-peran`), tetapi boleh SELECT dan EXECUTE posting_jurnal_piutang.
//   - TMP-I-03: hak DML SENGAJA diberikan di tes, role app memasang penanda `nekat.posting_piutang` sendiri →
//     tetap ditolak trigger penjaga (`jalur_pemilik` false: current_user ≠ pemilik tabel).
// Jalan bila DATABASE_URL_TEST diisi. SEMUA DATA FIKTIF.
import { randomBytes } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buatDb, tutupDb, type Db } from "./koneksi.js";
import { TABEL_KHUSUS_BACA_APP } from "./peran.js";
import {
  buatPeranUji,
  hapusPeranUji,
  siapkanDbBerperan,
  type PeranUji,
} from "./repo/peran-uji.test-util.js";

const URL_ADMIN = process.env["DATABASE_URL_TEST"];

function pesan(e: unknown): string {
  const b: string[] = [];
  let x: unknown = e;
  while (x instanceof Error) {
    b.push(x.message);
    x = x.cause;
  }
  return b.join(" | ");
}

describe.skipIf(!URL_ADMIN)("T-087 hak ledger piutang (role terpisah, PostgreSQL nyata)", () => {
  const namaDb = `nekat_uji_piu_hak_${randomBytes(4).toString("hex")}`;
  const peran: PeranUji = buatPeranUji();
  let urlDb = "";
  let app: Db;
  let mig: Db;
  let invoiceId = "";
  let akunId = "";

  const q = async (d: Db, s: string, p: unknown[] = []) =>
    (await d.$client.query<Record<string, unknown>>(s, p)).rows;
  const admin = async (s: string, url = URL_ADMIN ?? "") => {
    const k = new pg.Client({ connectionString: url });
    await k.connect();
    try {
      await k.query(s);
    } finally {
      await k.end();
    }
  };
  /** Satu transaksi di koneksi `d` (penanda transaksi-lokal). */
  const dalamTx = async (d: Db, langkah: string[], p: unknown[][] = []) => {
    const k = await d.$client.connect();
    try {
      await k.query("BEGIN");
      for (const [i, s] of langkah.entries()) await k.query(s, p[i] ?? []);
      await k.query("COMMIT");
    } catch (e) {
      await k.query("ROLLBACK").catch(() => undefined);
      throw e;
    } finally {
      k.release();
    }
  };
  const gagal = async (pr: Promise<unknown>) => {
    try {
      await pr;
    } catch (e) {
      return pesan(e);
    }
    return "LOLOS";
  };

  beforeAll(async () => {
    await admin(`CREATE DATABASE ${namaDb}`);
    const u = new URL(URL_ADMIN ?? "");
    u.pathname = `/${namaDb}`;
    urlDb = u.toString();
    const { urlApp, urlMigrator } = await siapkanDbBerperan(urlDb, peran);
    app = buatDb(urlApp);
    mig = buatDb(urlMigrator);
    // Satu piutang fiktif, ditulis PEMILIK (migrator) lewat penanda: jalur pemilik sah (current_user = pemilik).
    akunId = String(
      (
        await q(
          app,
          `INSERT INTO akun (nomor_hp_e164, hp_hmac, hp_hmac_kunci_versi, hp_terverifikasi_pada, nama_panggilan,
             jenis_pelanggan) VALUES ('+6281399000001', $1, 1, now(), 'Mitra Uji', 'MITRA_GROSIR') RETURNING id`,
          [randomBytes(16)],
        )
      )[0]?.["id"],
    );
    // Invoice TEMPO + piutang dalam SATU transaksi pemilik (trigger tertunda invoice_tempo_berpiutang).
    const k = await mig.$client.connect();
    try {
      await k.query("BEGIN");
      const r = await k.query<{ id: string }>(
        `INSERT INTO invoice (nomor, pembayar_akun_id, diterbitkan_pada, subtotal_barang_rp, total_rp, sisa_bayar_rp,
           jenis_pesanan, metode_bayar, status)
         VALUES ('INV-HAK-1', $1, now(), 5000, 5000, 5000, 'INDIVIDU', 'TEMPO', 'TEMPO') RETURNING id`,
        [akunId],
      );
      invoiceId = r.rows[0]?.id ?? "";
      await k.query(`SELECT set_config('nekat.posting_piutang', 'on', true)`);
      await k.query(
        `INSERT INTO piutang_tempo (invoice_id, akun_id, pokok_rp, sisa_rp, jangka_hari, jatuh_tempo_pada)
         VALUES ($1, $2, 5000, 5000, 7, now() + interval '8 days')`,
        [invoiceId, akunId],
      );
      await k.query("COMMIT");
    } catch (e) {
      await k.query("ROLLBACK");
      throw e;
    } finally {
      k.release();
    }
  }, 120_000);

  afterAll(async () => {
    await tutupDb(app);
    await tutupDb(mig);
    await admin(`DROP DATABASE IF EXISTS ${namaDb} WITH (FORCE)`);
    await hapusPeranUji(URL_ADMIN ?? "", peran);
  });

  it("TMP-I-02: role app hanya SELECT + EXECUTE; INSERT/UPDATE/DELETE/TRUNCATE ditolak hak", async () => {
    const hak = await q(
      mig,
      `SELECT t, has_table_privilege($1, t, 'SELECT') AS s,
              has_table_privilege($1, t, 'INSERT') OR has_table_privilege($1, t, 'UPDATE')
                OR has_table_privilege($1, t, 'DELETE') OR has_table_privilege($1, t, 'TRUNCATE') AS tulis
         FROM unnest($2::text[]) t`,
      [peran.app, [...TABEL_KHUSUS_BACA_APP]],
    );
    expect(hak.map((h) => [h["s"], h["tulis"]])).toEqual([
      [true, false],
      [true, false],
      [true, false],
    ]);
    expect(await q(app, `SELECT count(*)::int AS n FROM piutang_tempo`)).toEqual([{ n: 1 }]);
    for (const s of [
      `UPDATE piutang_tempo SET versi = versi + 1`,
      `DELETE FROM piutang_tempo`,
      `TRUNCATE jurnal_piutang`,
      `INSERT INTO jurnal_piutang (invoice_id, akun_id, jenis, kunci_idempotensi, waktu_ekonomi)
       VALUES ('${invoiceId}', '${akunId}', 'TERBIT', 'uji', now())`,
      `DELETE FROM entri_piutang`,
    ]) {
      expect(await gagal(q(app, s))).toMatch(/permission denied/);
    }
    // EXECUTE fungsi posting boleh (SECURITY DEFINER): masukan palsu ditolak validasi fungsi, bukan hak.
    expect(
      await gagal(q(app, `SELECT posting_jurnal_piutang('{"jenis":"TERBIT"}'::jsonb)`)),
    ).toMatch(/ID_TIDAK_VALID/);
    const [f] = await q(
      mig,
      `SELECT p.prosecdef AS definer, pg_get_userbyid(p.proowner) = $1 AS milik_migrator,
              p.proconfig::text AS cfg, has_function_privilege($2, p.oid, 'EXECUTE') AS app_exec,
              has_function_privilege('public', p.oid, 'EXECUTE') AS publik_exec
         FROM pg_proc p WHERE p.oid = 'posting_jurnal_piutang(jsonb)'::regprocedure`,
      [peran.migrator, peran.app],
    );
    expect(f).toEqual({
      definer: true,
      milik_migrator: true,
      cfg: '{"search_path=pg_catalog, public, pg_temp"}',
      app_exec: true,
      publik_exec: false,
    });
  });

  it("TMP-I-03: hak sengaja diberikan + role app memasang penanda sendiri → tetap ditolak jalur_pemilik", async () => {
    await admin(
      `GRANT INSERT, UPDATE ON piutang_tempo, jurnal_piutang, entri_piutang TO ${peran.app}`,
      urlDb,
    );
    await admin(`GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO ${peran.app}`, urlDb);
    try {
      const pasang = `SELECT set_config('nekat.posting_piutang', 'on', true)`;
      expect(
        await gagal(
          dalamTx(app, [pasang, `UPDATE piutang_tempo SET sisa_rp = 1, versi = versi + 1`]),
        ),
      ).toMatch(/hanya ditulis lewat posting_jurnal_piutang/);
      expect(
        await gagal(
          dalamTx(
            app,
            [
              pasang,
              `INSERT INTO jurnal_piutang (invoice_id, akun_id, jenis, kunci_idempotensi, waktu_ekonomi)
               VALUES ($1, $2, 'PENGURANGAN', 'uji-app', now())`,
            ],
            [[], [invoiceId, akunId]],
          ),
        ),
      ).toMatch(/hanya ditulis lewat posting_jurnal_piutang/);
      expect(
        await gagal(
          dalamTx(
            app,
            [
              pasang,
              `INSERT INTO piutang_tempo (invoice_id, akun_id, pokok_rp, sisa_rp, jangka_hari, jatuh_tempo_pada)
               VALUES ($1, $2, 1, 1, 1, now())`,
            ],
            [[], [invoiceId, akunId]],
          ),
        ),
      ).toMatch(/hanya ditulis lewat posting_jurnal_piutang/);
      expect(
        await gagal(
          dalamTx(
            app,
            [
              pasang,
              `INSERT INTO entri_piutang (jurnal_id, akun_buku, arah, jumlah_rp, invoice_id, akun_id)
               VALUES (1, 'PIUTANG_TEMPO', 'D', 1, $1, $2)`,
            ],
            [[], [invoiceId, akunId]],
          ),
        ),
      ).toMatch(/hanya ditulis lewat posting_jurnal_piutang/);
      expect(await q(app, `SELECT sisa_rp::int AS s FROM piutang_tempo`)).toEqual([{ s: 5000 }]);
    } finally {
      await admin(
        `REVOKE INSERT, UPDATE ON piutang_tempo, jurnal_piutang, entri_piutang FROM ${peran.app}`,
        urlDb,
      );
    }
  });
});
