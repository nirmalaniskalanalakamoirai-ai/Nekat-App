// Tes integrasi T-080a (migrasi 0041: paket & daftar antar bergudang) terhadap PostgreSQL NYATA.
// TC-MG-062 isi ulang satu gudang + fixture campur gudang → migrasi gagal; TC-MG-077 append-only aktif kembali;
// TC-MG-063 trigger konsistensi & gudang tetap; TC-MG-076 jendela deploy (INSERT gaya kode lama).
// Jalan bila DATABASE_URL_TEST diisi. Tiap blok membuat database sementara. SEMUA DATA FIKTIF.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  bacaJurnalMigrasi,
  buatDb,
  FOLDER_MIGRASI,
  jalankanMigrasi,
  tutupDb,
  type Db,
} from "./koneksi.js";
import { periksaMultiGudang } from "./periksa-multi-gudang.js";
import {
  siapkanFixtureGrupAdmin,
  type FixtureGrupAdmin,
} from "./repo/fixture-grup-admin.test-util.js";
import { jalankanSeed } from "./seed.js";

const URL_ADMIN = process.env["DATABASE_URL_TEST"];
const hex = (n = 3) => randomBytes(n).toString("hex");
const CUTOFF = new Date("2030-01-01T00:00:00Z");

async function dbBaru(awalan: string): Promise<{ db: Db; nama: string }> {
  const nama = `nekat_uji_${awalan}_${hex(4)}`;
  const a = buatDb(URL_ADMIN ?? "");
  await a.$client.query(`CREATE DATABASE ${nama}`);
  await tutupDb(a);
  const u = new URL(URL_ADMIN ?? "");
  u.pathname = `/${nama}`;
  return { db: buatDb(u.toString()), nama };
}

async function hapusDb(db: Db, nama: string): Promise<void> {
  await tutupDb(db);
  const a = buatDb(URL_ADMIN ?? "");
  await a.$client.query(`DROP DATABASE IF EXISTS ${nama} WITH (FORCE)`);
  await tutupDb(a);
}

/** Migrasi sampai SEBELUM 0041 (jurnal dipotong di folder sementara). */
async function migrasiSebelum0041(db: Db): Promise<void> {
  const folder = mkdtempSync(join(tmpdir(), "nekat-migrasi-0041-"));
  try {
    cpSync(FOLDER_MIGRASI, folder, { recursive: true });
    const entri = bacaJurnalMigrasi();
    const batas = entri.findIndex((e) => e.tag.startsWith("0041_"));
    expect(batas).toBeGreaterThan(0);
    for (const e of entri.slice(batas)) rmSync(join(folder, `${e.tag}.sql`));
    const jurnal = JSON.parse(readFileSync(join(folder, "meta", "_journal.json"), "utf8")) as {
      entries: unknown[];
    };
    jurnal.entries = jurnal.entries.slice(0, batas);
    writeFileSync(join(folder, "meta", "_journal.json"), JSON.stringify(jurnal));
    await migrate(db, { migrationsFolder: folder, migrationsSchema: "public" });
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** Paket gaya skema lama (tanpa gudang_id) untuk setiap peserta grup + daftar antar berisi paket-paket itu. */
async function paketLama(fx: FixtureGrupAdmin, grupId: string): Promise<string[]> {
  const peserta = await fx.q(
    `SELECT p.id, g.slot_kirim_id FROM peserta_grup p JOIN grup g ON g.id = p.grup_id
      WHERE p.grup_id = $1 ORDER BY p.id`,
    [grupId],
  );
  const ids: string[] = [];
  for (const [i, p] of peserta.entries()) {
    const [r] = await fx.q(
      `INSERT INTO paket (grup_id, peserta_id, slot_kirim_id, nomor, cara_kirim, drop_point_id)
       VALUES ($1, $2, $3, $4, 'DROP_POINT', $5) RETURNING id`,
      [grupId, p["id"], p["slot_kirim_id"], i + 1, fx.id["dp"]],
    );
    ids.push(String(r?.["id"]));
  }
  return ids;
}

async function daftarLama(fx: FixtureGrupAdmin, slot: string, versi: number, paket: string[]) {
  const [d] = await fx.q(
    `INSERT INTO daftar_antar (slot_kirim_id, versi, sumber, ringkasan) VALUES ($1, $2, 'SISTEM', '{}') RETURNING id`,
    [slot, versi],
  );
  const id = String(d?.["id"]);
  for (const [i, p] of paket.entries()) {
    await fx.q(
      `INSERT INTO daftar_antar_stop (daftar_antar_id, paket_id, urutan, alasan_tanpa_armada)
       VALUES ($1, $2, $3, 'ARMADA_KOSONG')`,
      [id, p, i + 1],
    );
  }
  return id;
}

describe.skipIf(!URL_ADMIN)("T-080a migrasi 0041 isi ulang (PostgreSQL nyata)", () => {
  it("TC-MG-062 + TC-MG-077: data satu gudang → paket & daftar antar terisi (tanpa stop ← gudang zona slot); append-only aktif kembali", async () => {
    const { db, nama } = await dbBaru("t080a_isi");
    try {
      await migrasiSebelum0041(db);
      await jalankanSeed(db);
      const fx = await siapkanFixtureGrupAdmin(db, { cutOff: CUTOFF, awalan: hex() });
      const slot = await fx.buatSlot();
      const g = await fx.buatGrup(slot, [{}, {}]);
      const paket = await paketLama(fx, g.grupId);
      const d1 = await daftarLama(fx, slot, 1, paket);
      // Daftar antar tanpa stop (mis. buatan admin lama) → gudang zona slot.
      const slotKosong = await fx.buatSlot();
      const d2 = await daftarLama(fx, slotKosong, 1, []);
      await jalankanMigrasi(db);
      expect(
        await fx.q(`SELECT DISTINCT gudang_id FROM paket WHERE id = ANY($1::uuid[])`, [paket]),
      ).toEqual([{ gudang_id: fx.id["gudang"] }]);
      expect(await fx.q(`SELECT id, gudang_id FROM daftar_antar ORDER BY id`)).toEqual(
        [
          { id: d1, gudang_id: fx.id["gudang"] },
          { id: d2, gudang_id: fx.id["gudang"] },
        ].sort((a, b) => a.id.localeCompare(b.id)),
      );
      // TC-MG-077: trigger append-only aktif kembali sesudah DISABLE/ENABLE di migrasi.
      await expect(
        fx.q(`UPDATE daftar_antar SET ringkasan = '{"x":1}' WHERE id = $1`, [d1]),
      ).rejects.toThrow();
      await expect(fx.q(`DELETE FROM daftar_antar WHERE id = $1`, [d2])).rejects.toThrow();
      expect(
        await fx.q(`SELECT tgenabled FROM pg_trigger WHERE tgname = 'daftar_antar_append_only'`),
      ).toEqual([{ tgenabled: "O" }]);
      // Pra-cek bersih sesudah migrasi (tidak ada NULL).
      const h = await periksaMultiGudang(db);
      expect(h.temuan.find((t) => t.aturan === "PAKET_DAFTAR_ANTAR_GUDANG_NULL")?.jumlah).toBe(0);
    } finally {
      await hapusDb(db, nama);
    }
  }, 120_000);

  it("TC-MG-062 (putaran 1, O3): paket pesanan individu (gudang ≠ gudang zona) & paket berstatus lanjut → terisi gudang pemenuhan; status tidak berubah", async () => {
    const { db, nama } = await dbBaru("t080a_isi2");
    try {
      await migrasiSebelum0041(db);
      await jalankanSeed(db);
      const fx = await siapkanFixtureGrupAdmin(db, { cutOff: CUTOFF, awalan: hex() });
      const gB = String(
        (
          await fx.q(
            `INSERT INTO gudang (kode_konfig, nama, jenis) VALUES ($1, 'Cabang', 'CABANG') RETURNING id`,
            [`g-b-${hex()}`],
          )
        )[0]?.["id"],
      );
      const slot = await fx.buatSlot();
      const g = await fx.buatGrup(slot, [{}, {}]);
      const [p1, p2] = await paketLama(fx, g.grupId);
      // Status lanjut lewat transisi sah (trigger status maju 0030).
      await fx.q(
        `UPDATE paket SET status = 'SIAP_DIAMBIL', siap_diambil_pada = now() WHERE id = ANY($1::uuid[])`,
        [[p1, p2]],
      );
      await fx.q(`UPDATE paket SET status = 'DITERIMA', diterima_pada = now() WHERE id = $1`, [p2]);
      // Pesanan individu lama di gudang B (data lama, dibuat dengan trigger dimatikan; superuser uji).
      const akun = await fx.buatAkun();
      const k = await db.$client.connect();
      let paketInd = "";
      try {
        await k.query("BEGIN");
        await k.query("SET LOCAL session_replication_role = replica");
        const inv = (
          await k.query<{ id: string }>(
            `INSERT INTO invoice (nomor, grup_id, jenis_pesanan, metode_bayar, pembayar_akun_id, diterbitkan_pada,
               ttl_menit, kedaluwarsa_pada, subtotal_barang_rp, ongkir_rp, total_rp, saldo_dipakai_rp, sisa_bayar_rp,
               status, lunas_pada)
             VALUES ($1, NULL, 'INDIVIDU', 'XENDIT', $2, now(), 60, now() + interval '1 hour', 1000, 0, 1000, 0, 1000,
                     'LUNAS', now()) RETURNING id`,
            [`NKT-UJI-${hex(4)}`, akun],
          )
        ).rows[0]?.id;
        await k.query(
          `INSERT INTO pesanan_individu (invoice_id, akun_id, kunci_idempotensi, zona_id, gudang_id, slot_kirim_id,
             cara_kirim, drop_point_id)
           VALUES ($1, $2, $3, $4, $5, $6, 'DROP_POINT', $7)`,
          [inv, akun, `kunci-${hex()}`, fx.id["zona"], gB, slot, fx.id["dp"]],
        );
        paketInd = String(
          (
            await k.query<{ id: string }>(
              `INSERT INTO paket (invoice_id, slot_kirim_id, nomor, cara_kirim, drop_point_id, status, siap_diambil_pada)
               VALUES ($1, $2, 1, 'DROP_POINT', $3, 'SIAP_DIAMBIL', now()) RETURNING id`,
              [inv, slot, fx.id["dp"]],
            )
          ).rows[0]?.id,
        );
        await k.query("COMMIT");
      } finally {
        k.release();
      }
      const dInd = await daftarLama(fx, slot, 2, [paketInd]);
      await jalankanMigrasi(db);
      expect(
        await fx.q(
          `SELECT id, status, gudang_id FROM paket WHERE id = ANY($1::uuid[]) ORDER BY id`,
          [[p1, p2, paketInd]],
        ),
      ).toEqual(
        [
          { id: p1, status: "SIAP_DIAMBIL", gudang_id: fx.id["gudang"] },
          { id: p2, status: "DITERIMA", gudang_id: fx.id["gudang"] },
          { id: paketInd, status: "SIAP_DIAMBIL", gudang_id: gB },
        ].sort((a, b) => a.id.localeCompare(b.id)),
      );
      // Daftar antar berisi paket individu gudang B → gudang B (bukan gudang zona slot).
      expect(await fx.q(`SELECT gudang_id FROM daftar_antar WHERE id = $1`, [dInd])).toEqual([
        { gudang_id: gB },
      ]);
    } finally {
      await hapusDb(db, nama);
    }
  }, 120_000);

  it("TC-MG-062: daftar antar yang stopnya campur gudang → migrasi gagal keras tanpa perubahan; diperbaiki manusia → lolos", async () => {
    const { db, nama } = await dbBaru("t080a_campur");
    try {
      await migrasiSebelum0041(db);
      await jalankanSeed(db);
      const fx = await siapkanFixtureGrupAdmin(db, { cutOff: CUTOFF, awalan: hex() });
      const lain = String(
        (
          await fx.q(
            `INSERT INTO gudang (kode_konfig, nama, jenis) VALUES ($1, 'Cabang', 'CABANG') RETURNING id`,
            [`g-lain-${hex()}`],
          )
        )[0]?.["id"],
      );
      const slot = await fx.buatSlot();
      const a = await fx.buatGrup(slot, [{}]);
      const b = await fx.buatGrup(slot, [{}], { gudangId: lain });
      const pa = await paketLama(fx, a.grupId);
      const pb = await paketLama(fx, b.grupId);
      const campur = await daftarLama(fx, slot, 1, [...pa, ...pb]);
      await expect(jalankanMigrasi(db)).rejects.toThrow(/DAFTAR_ANTAR_CAMPUR_GUDANG/);
      // Tidak ada yang diubah diam-diam: kolom belum ada, trigger append-only tetap aktif.
      expect(
        await fx.q(
          `SELECT 1 FROM information_schema.columns WHERE table_name = 'paket' AND column_name = 'gudang_id'`,
        ),
      ).toEqual([]);
      expect(
        await fx.q(`SELECT tgenabled FROM pg_trigger WHERE tgname = 'daftar_antar_append_only'`),
      ).toEqual([{ tgenabled: "O" }]);
      // Manusia memperbaiki (tercatat di luar tes): stop gudang lain dipindah ke daftar antar versi baru.
      const k = await db.$client.connect();
      try {
        await k.query("BEGIN");
        await k.query("SET LOCAL session_replication_role = replica");
        await k.query(
          `DELETE FROM daftar_antar_stop WHERE daftar_antar_id = $1 AND paket_id = ANY($2::uuid[])`,
          [campur, pb],
        );
        await k.query("COMMIT");
      } finally {
        k.release();
      }
      await daftarLama(fx, slot, 2, pb);
      await jalankanMigrasi(db);
      expect(
        await fx.q(
          `SELECT d.versi, d.gudang_id FROM daftar_antar d WHERE d.slot_kirim_id = $1 ORDER BY d.versi`,
          [slot],
        ),
      ).toEqual([
        { versi: 1, gudang_id: fx.id["gudang"] },
        { versi: 2, gudang_id: lain },
      ]);
      expect(await fx.q(`SELECT gudang_id FROM paket WHERE id = ANY($1::uuid[])`, [pb])).toEqual([
        { gudang_id: lain },
      ]);
    } finally {
      await hapusDb(db, nama);
    }
  }, 120_000);
});

describe.skipIf(!URL_ADMIN)("T-080a trigger paket & daftar antar (PostgreSQL nyata)", () => {
  let db: Db;
  let nama = "";
  let fx: FixtureGrupAdmin;
  let lain = "";

  beforeAll(async () => {
    ({ db, nama } = await dbBaru("t080a_trg"));
    await jalankanMigrasi(db);
    await jalankanSeed(db);
    fx = await siapkanFixtureGrupAdmin(db, { cutOff: CUTOFF, awalan: hex() });
    lain = String(
      (
        await fx.q(
          `INSERT INTO gudang (kode_konfig, nama, jenis) VALUES ($1, 'Cabang', 'CABANG') RETURNING id`,
          [`g-lain-${hex()}`],
        )
      )[0]?.["id"],
    );
  }, 60_000);

  afterAll(async () => {
    await hapusDb(db, nama);
  });

  it("TC-MG-063 + TC-MG-076: paket isi-bila-NULL (gaya kode lama), ditolak bila berbeda, gudang tidak bisa diubah", async () => {
    const slot = await fx.buatSlot();
    const g = await fx.buatGrup(slot, [{}, {}]);
    const [p1, p2] = g.anggota;
    // Gaya kode lama: tanpa gudang_id → terisi gudang pemenuhan grup.
    const [a] = await fx.q(
      `INSERT INTO paket (grup_id, peserta_id, slot_kirim_id, nomor, cara_kirim, drop_point_id)
       VALUES ($1, $2, $3, 1, 'DROP_POINT', $4) RETURNING gudang_id`,
      [g.grupId, p1?.pesertaId, slot, fx.id["dp"]],
    );
    expect(a?.["gudang_id"]).toBe(fx.id["gudang"]);
    // Diisi berbeda dari gudang pemenuhan → ditolak (MG-I3).
    await expect(
      fx.q(
        `INSERT INTO paket (grup_id, peserta_id, slot_kirim_id, gudang_id, nomor, cara_kirim, drop_point_id)
         VALUES ($1, $2, $3, $4, 2, 'DROP_POINT', $5)`,
        [g.grupId, p2?.pesertaId, slot, lain, fx.id["dp"]],
      ),
    ).rejects.toMatchObject({ code: "23514" });
    // Diisi sama → lolos.
    await fx.q(
      `INSERT INTO paket (grup_id, peserta_id, slot_kirim_id, gudang_id, nomor, cara_kirim, drop_point_id)
       VALUES ($1, $2, $3, $4, 2, 'DROP_POINT', $5)`,
      [g.grupId, p2?.pesertaId, slot, fx.id["gudang"], fx.id["dp"]],
    );
    // MG-I1: tidak bisa diubah (NULL pun tidak).
    await expect(
      fx.q(`UPDATE paket SET gudang_id = $1 WHERE grup_id = $2`, [lain, g.grupId]),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      fx.q(`UPDATE paket SET gudang_id = NULL WHERE grup_id = $1`, [g.grupId]),
    ).rejects.toMatchObject({ code: "23514" });
  });

  it("TC-MG-063 + TC-MG-076: daftar antar tanpa gudang ← gudang zona slot; gudang eksplisit dipakai apa adanya; stop gudang lain ditolak", async () => {
    const slot = await fx.buatSlot();
    const g = await fx.buatGrup(slot, [{}]);
    const [pk] = await fx.q(
      `INSERT INTO paket (grup_id, peserta_id, slot_kirim_id, nomor, cara_kirim, drop_point_id)
       VALUES ($1, $2, $3, 1, 'DROP_POINT', $4) RETURNING id`,
      [g.grupId, g.anggota[0]?.pesertaId, slot, fx.id["dp"]],
    );
    const [lama] = await fx.q(
      `INSERT INTO daftar_antar (slot_kirim_id, versi, sumber, ringkasan)
       VALUES ($1, 1, 'SISTEM', '{}') RETURNING id, gudang_id`,
      [slot],
    );
    expect(lama?.["gudang_id"]).toBe(fx.id["gudang"]);
    const [eksplisit] = await fx.q(
      `INSERT INTO daftar_antar (slot_kirim_id, gudang_id, versi, sumber, ringkasan)
       VALUES ($1, $2, 2, 'SISTEM', '{}') RETURNING id, gudang_id`,
      [slot, lain],
    );
    expect(eksplisit?.["gudang_id"]).toBe(lain);
    // Stop paket gudang fx di daftar antar gudang lain → ditolak (MG-I3).
    await expect(
      fx.q(
        `INSERT INTO daftar_antar_stop (daftar_antar_id, paket_id, urutan, alasan_tanpa_armada)
         VALUES ($1, $2, 1, 'ARMADA_KOSONG')`,
        [eksplisit?.["id"], pk?.["id"]],
      ),
    ).rejects.toMatchObject({ code: "23514" });
    await fx.q(
      `INSERT INTO daftar_antar_stop (daftar_antar_id, paket_id, urutan, alasan_tanpa_armada)
       VALUES ($1, $2, 1, 'ARMADA_KOSONG')`,
      [lama?.["id"], pk?.["id"]],
    );
    // Kolom daftar antar tidak bisa diubah (append-only).
    await expect(
      fx.q(`UPDATE daftar_antar SET gudang_id = $1 WHERE id = $2`, [lain, lama?.["id"]]),
    ).rejects.toThrow();
  });

  it("carry-over T-079: admin_gudang menolak TRUNCATE", async () => {
    await expect(fx.q(`TRUNCATE admin_gudang`)).rejects.toThrow();
  });
});
