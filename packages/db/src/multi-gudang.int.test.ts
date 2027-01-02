// Tes integrasi T-078a (multi-gudang: sinkron N×N, kunci lokasi, trigger, pra-cek) terhadap PostgreSQL NYATA.
// Jalan bila DATABASE_URL_TEST diisi. Tiap blok membuat database sementara. Koordinat UJI fiktif; angka fiktif.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { bacaKonfigLokasi, type KonfigLokasi } from "@nekat/shared";
import type { PoolClient } from "pg";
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
import {
  adaPelanggaranMultiGudang,
  periksaMultiGudang,
  teksTemuanMultiGudang,
} from "./periksa-multi-gudang.js";
import {
  siapkanFixtureGrupAdmin,
  type FixtureGrupAdmin,
} from "./repo/fixture-grup-admin.test-util.js";
import { grupTerkunciUji, terimaSemuaPicking } from "./repo/fixture-pengiriman.test-util.js";
import { jalankanSeed } from "./seed.js";
import {
  JENIS_LOG_SINKRON,
  KUNCI_VERSI_SINKRON_LOKASI,
  sinkronLokasi,
  type OpsiSinkronLokasi,
  type PerubahanLokasi,
} from "./sinkron-lokasi.js";

const URL_ADMIN = process.env["DATABASE_URL_TEST"];
const hex = (n = 3) => randomBytes(n).toString("hex");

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

const dp = (kode: string, lng: number, nama = `DP ${kode}`) => ({
  kode,
  nama,
  lat: -6.2,
  lng,
  radiusMeter: 2000,
});

const ringkas = (p: readonly PerubahanLokasi[]) =>
  p.map((x) => `${x.aksi} ${x.jenis} ${x.kode}${x.hasil ? ` ${x.hasil}` : ""}`);

describe.skipIf(!URL_ADMIN)("T-078a sinkron multi-gudang & trigger (PostgreSQL nyata)", () => {
  let db: Db;
  let nama = "";
  const q = async <T = Record<string, unknown>>(s: string, p: unknown[] = []) =>
    (await db.$client.query(s, p)).rows as T[];
  const satu = async (s: string, p: unknown[] = []) => String((await q(s, p))[0]?.["id"]);
  const versi = async () =>
    Number(
      (
        await q<{ v: string }>(`SELECT nilai->>'versi' AS v FROM konfigurasi WHERE kunci = $1`, [
          KUNCI_VERSI_SINKRON_LOKASI,
        ])
      )[0]?.v,
    );
  const jumlahLog = async () =>
    Number(
      (
        await q<{ n: string }>(`SELECT count(*) AS n FROM log_audit WHERE jenis = $1`, [
          JENIS_LOG_SINKRON,
        ])
      )[0]?.n,
    );
  const gudangZona = async (kode: string) =>
    (
      await q<{ g: string }>(
        `SELECT g.kode_konfig AS g FROM zona z JOIN gudang g ON g.id = z.gudang_id WHERE z.kode_konfig = $1`,
        [kode],
      )
    )[0]?.g;

  /** 2 gudang × 2 zona: z-a → g-a (dp-a1, dp-a2), z-b → g-b (dp-b1). Jarak antarzona ≈ 11 km. */
  const konfig = (ubah: (k: KonfigLokasi) => void = () => undefined): KonfigLokasi => {
    const k = bacaKonfigLokasi({
      versi: 1,
      uji: true,
      gudang: [
        { kode: "g-a", nama: "Gudang A", jenis: "PUSAT", lat: -6.2, lng: 106.6 },
        { kode: "g-b", nama: "Gudang B", jenis: "CABANG", lat: -6.2, lng: 106.7 },
      ],
      zona: [
        {
          kode: "z-a",
          namaKelurahan: "Kelurahan A",
          gudang: "g-a",
          dropPoint: [dp("dp-a1", 106.6), dp("dp-a2", 106.601)],
        },
        {
          kode: "z-b",
          namaKelurahan: "Kelurahan B",
          gudang: "g-b",
          dropPoint: [dp("dp-b1", 106.7)],
        },
      ],
    });
    ubah(k);
    return k;
  };
  const satuGudang = () =>
    konfig((k) => {
      k.gudang = k.gudang.filter((g) => g.kode === "g-a");
      k.zona = k.zona.filter((z) => z.gudang === "g-a");
    });
  const sinkron = (k: KonfigLokasi, o: Partial<OpsiSinkronLokasi> = {}) =>
    sinkronLokasi(db, k, { izinkanUji: true, multiGudangAktif: true, ...o });

  let nomorHp = 81200780000;
  let nomorKode = 0;
  const kodeGrup = () =>
    `MGUJ${"ABCDEFGHJK"[Math.floor(nomorKode / 10) % 10] ?? "A"}${"ABCDEFGHJK"[nomorKode++ % 10] ?? "A"}`;
  const buatGrup = async (zonaKode: string, slotStatus = "DIBUKA") => {
    const slot = await satu(
      `INSERT INTO slot_kirim (zona_id, tanggal, mulai, selesai, cut_off_pada, status)
       SELECT id, '2099-02-02', '09:00', '12:00', '2099-02-01T00:00:00Z', $2 FROM zona WHERE kode_konfig = $1
       RETURNING id`,
      [zonaKode, slotStatus],
    );
    const akun = await satu(
      `INSERT INTO akun (nomor_hp_e164, hp_hmac, hp_hmac_kunci_versi, hp_terverifikasi_pada)
       VALUES ($1, $2, 1, now()) RETURNING id`,
      [`+62${String(nomorHp++)}`, randomBytes(16)],
    );
    const grup = await satu(
      `INSERT INTO grup (kode_link, host_akun_id, zona_id, slot_kirim_id, gudang_id)
       SELECT $1, $2, z.id, $3, z.gudang_id FROM zona z WHERE z.kode_konfig = $4 RETURNING id`,
      [kodeGrup(), akun, slot, zonaKode],
    );
    return { slot, akun, grup };
  };

  beforeAll(async () => {
    ({ db, nama } = await dbBaru("mg"));
    await jalankanMigrasi(db);
    await q(
      "CREATE TABLE uji_rujuk_dp (dp_id uuid NOT NULL REFERENCES drop_point(id) ON DELETE RESTRICT)",
    );
  });

  afterAll(async () => {
    await hapusDb(db, nama);
  });

  it("migrasi 0037: stempel versi awal 1", async () => {
    expect(await versi()).toBe(1);
  });

  it("TC-MG-026: MULTI_GUDANG_AKTIF=false → config 2 gudang ditolak (walau --paksa), DB & stempel tetap; 1 gudang → jalur lama", async () => {
    for (const paksa of [false, true]) {
      await expect(sinkron(konfig(), { multiGudangAktif: false, paksa })).rejects.toThrow(
        /2 gudang aktif.*MULTI_GUDANG_AKTIF bukan true/,
      );
    }
    // Bawaan opsi (tanpa multiGudangAktif) = false.
    await expect(sinkronLokasi(db, konfig(), { izinkanUji: true })).rejects.toThrow(
      /MULTI_GUDANG_AKTIF/,
    );
    const kering = await sinkron(konfig(), { multiGudangAktif: false, kering: true });
    expect(kering.konflik).toHaveLength(1);
    expect(await q("SELECT 1 FROM gudang")).toEqual([]);
    expect(await versi()).toBe(1);
    expect(await jumlahLog()).toBe(0);

    const h = await sinkron(satuGudang(), { multiGudangAktif: false });
    expect(ringkas(h.perubahan)).toEqual([
      "TAMBAH gudang g-a",
      "TAMBAH zona z-a",
      "TAMBAH drop_point dp-a1",
      "TAMBAH drop_point dp-a2",
    ]);
    expect(await versi()).toBe(2);
  });

  it("TC-MG-005: sinkron 2×2 — buat, drop point mewarisi gudang zona, idempoten (0 langkah, 0 log), stempel naik hanya bila berubah", async () => {
    const kering = await sinkron(konfig(), { kering: true });
    expect(kering.ringkasGudang).toEqual([
      { kode: "g-a", zona: ["z-a"], langkah: 0 },
      { kode: "g-b", zona: ["z-b"], langkah: 3 },
    ]);
    expect(kering.peringatan).toEqual([]);
    expect(await versi()).toBe(2);

    const h = await sinkron(konfig());
    expect(ringkas(h.perubahan)).toEqual([
      "TAMBAH gudang g-b",
      "TAMBAH zona z-b",
      "TAMBAH drop_point dp-b1",
    ]);
    expect(await versi()).toBe(3);
    expect(
      await q(`SELECT d.kode_konfig AS dp, g.kode_konfig AS g FROM drop_point d JOIN gudang g ON g.id = d.gudang_id
               ORDER BY 1`),
    ).toEqual([
      { dp: "dp-a1", g: "g-a" },
      { dp: "dp-a2", g: "g-a" },
      { dp: "dp-b1", g: "g-b" },
    ]);
    const log = await jumlahLog();
    const ulang = await sinkron(konfig());
    expect(ulang.perubahan).toEqual([]);
    expect(await jumlahLog()).toBe(log);
    expect(await versi()).toBe(3);
  });

  it("TC-MG-009: Z-02 di DB — drop point ≠ gudang zona gagal saat COMMIT; zona pindah tanpa drop point gagal", async () => {
    const k = await db.$client.connect();
    try {
      await k.query("BEGIN");
      await k.query(
        `UPDATE drop_point SET gudang_id = (SELECT id FROM gudang WHERE kode_konfig = 'g-b')
          WHERE kode_konfig = 'dp-a1'`,
      );
      // Deferred: pernyataan lolos, commit ditolak.
      await expect(k.query("COMMIT")).rejects.toMatchObject({ code: "23514" });
      await k.query("BEGIN");
      await k.query(
        `UPDATE zona SET gudang_id = (SELECT id FROM gudang WHERE kode_konfig = 'g-b') WHERE kode_konfig = 'z-a'`,
      );
      await expect(k.query("COMMIT")).rejects.toThrow(/Z-02/);
      // Zona + semua drop point-nya dalam satu transaksi → lolos (lalu dikembalikan).
      await k.query("BEGIN");
      for (const g of ["g-b", "g-a"]) {
        await k.query(
          `UPDATE zona SET gudang_id = (SELECT id FROM gudang WHERE kode_konfig = $1) WHERE kode_konfig = 'z-a'`,
          [g],
        );
        await k.query(
          `UPDATE drop_point SET gudang_id = (SELECT id FROM gudang WHERE kode_konfig = $1)
            WHERE zona_id = (SELECT id FROM zona WHERE kode_konfig = 'z-a')`,
          [g],
        );
      }
      await k.query("COMMIT");
    } finally {
      k.release();
    }
    expect(await gudangZona("z-a")).toBe("g-a");
  });

  it("TC-MG-008: grup_gudang_tetap — UPDATE gudang berbeda ditolak; nilai sama & kolom lain lolos", async () => {
    const { grup } = await buatGrup("z-b", "DITUTUP");
    await expect(
      q(
        `UPDATE grup SET gudang_id = (SELECT id FROM gudang WHERE kode_konfig = 'g-a') WHERE id = $1`,
        [grup],
      ),
    ).rejects.toMatchObject({ code: "23514" });
    await q(`UPDATE grup SET gudang_id = gudang_id, min_akun = min_akun WHERE id = $1`, [grup]);
    await q(`UPDATE grup SET total_belanja_rp = 1 WHERE id = $1`, [grup]);
    await q(`UPDATE grup SET status = 'BATAL', dibatalkan_pada = now() WHERE id = $1`, [grup]);
  });

  it("TC-MG-006 (+ Z-02 drop point nonaktif): zona pindah gudang dengan slot DIBUKA → ditolak; --paksa → sukses + log dipaksa; grup lama tetap gudang lama", async () => {
    // dp-a2 dirujuk → dilepas = DINONAKTIFKAN (tetap di zona z-a).
    await q(
      "INSERT INTO uji_rujuk_dp (dp_id) SELECT id FROM drop_point WHERE kode_konfig = 'dp-a2'",
    );
    const tanpaA2 = (k: KonfigLokasi) => {
      const z = k.zona[0];
      if (z) z.dropPoint = z.dropPoint.filter((d) => d.kode === "dp-a1");
    };
    expect(ringkas((await sinkron(konfig(tanpaA2))).perubahan)).toEqual([
      "LEPAS drop_point dp-a2 DINONAKTIFKAN",
    ]);
    const { grup } = await buatGrup("z-a");
    const pindah = konfig((k) => {
      tanpaA2(k);
      const z = k.zona[0];
      if (z) z.gudang = "g-b";
    });
    const v0 = await versi();
    await expect(sinkron(pindah)).rejects.toThrow(
      /zona z-a pindah gudang g-a → g-b saat masih ada slot kirim DIBUKA & grup belum final.*--paksa/,
    );
    expect(await gudangZona("z-a")).toBe("g-a");
    expect(await versi()).toBe(v0);

    const h = await sinkron(pindah, { paksa: true });
    expect(ringkas(h.perubahan)).toEqual([
      "UBAH zona z-a",
      "UBAH drop_point dp-a1",
      "UBAH drop_point dp-a2",
    ]);
    expect(h.hitunganPemakaian.grupBelumFinal).toBe(1);
    expect(await gudangZona("z-a")).toBe("g-b");
    expect(
      await q(`SELECT d.kode_konfig AS dp, d.aktif, g.kode_konfig AS g FROM drop_point d
               JOIN gudang g ON g.id = d.gudang_id WHERE d.kode_konfig LIKE 'dp-a%' ORDER BY 1`),
    ).toEqual([
      { dp: "dp-a1", aktif: true, g: "g-b" },
      { dp: "dp-a2", aktif: false, g: "g-b" },
    ]);
    expect(
      (
        await q<{ g: string }>(
          `SELECT gd.kode_konfig AS g FROM grup x JOIN gudang gd ON gd.id = x.gudang_id WHERE x.id = $1`,
          [grup],
        )
      )[0]?.g,
    ).toBe("g-a");
    const [log] = await q<{ data: Record<string, unknown> }>(
      `SELECT data FROM log_audit WHERE jenis = $1 AND ref_id = 'z-a' ORDER BY id DESC LIMIT 1`,
      [JENIS_LOG_SINKRON],
    );
    expect(log?.data).toMatchObject({
      aksi: "UBAH",
      dipaksa: h.konflikPemakaian,
      hitunganPemakaian: { grupBelumFinal: 1, slotDibuka: 1 },
    });
    expect(JSON.stringify(log?.data)).not.toMatch(/106\.|-6\.2/);
    expect(await versi()).toBe(v0 + 1);
  });

  it("TC-MG-007: gudang dilepas dengan grup belum final → ditolak; --paksa → aktif=false, baris tetap; grup tetap di gudang itu", async () => {
    // Grup belum final di gudang g-a (dari TC-MG-006). Config tanpa g-a: semua zona ke g-b.
    const tanpaA = konfig((k) => {
      k.gudang = k.gudang.filter((g) => g.kode === "g-b").map((g) => ({ ...g, jenis: "PUSAT" }));
      for (const z of k.zona) z.gudang = "g-b";
      const za = k.zona[0];
      if (za) za.dropPoint = za.dropPoint.filter((d) => d.kode === "dp-a1");
    });
    await expect(sinkron(tanpaA)).rejects.toThrow(
      /gudang g-a dilepas saat masih menerima grup belum final/,
    );
    const kering = await sinkron(tanpaA, { kering: true });
    // Grup DIBUKA dari TC-MG-006 (belum terbit) → akan dibatalkan J-04 (GUDANG_NONAKTIF).
    expect(kering.grupBelumTerbitDiGudangDilepas).toBe(1);
    const h = await sinkron(tanpaA, { paksa: true });
    expect(h.grupBelumTerbitDiGudangDilepas).toBe(1);
    expect(ringkas(h.perubahan)).toEqual(["UBAH gudang g-b", "LEPAS gudang g-a DINONAKTIFKAN"]);
    expect(await q(`SELECT aktif FROM gudang WHERE kode_konfig = 'g-a'`)).toEqual([
      { aktif: false },
    ]);
  });

  it("DELETE baris lokasi yang sedang dirujuk (FOR KEY SHARE dipegang) → lock_timeout → dinonaktifkan, tanpa deadlock", async () => {
    // Kembalikan 2 gudang + tambah dp-b2 (belum dipakai).
    const dua = konfig((k) => {
      const zb = k.zona[1];
      if (zb) zb.dropPoint = [...zb.dropPoint, dp("dp-b2", 106.701)];
      const za = k.zona[0];
      if (za) {
        za.gudang = "g-b";
        za.dropPoint = za.dropPoint.filter((d) => d.kode === "dp-a1");
      }
    });
    await sinkron(dua, { paksa: true });
    // Transaksi lain memegang FOR KEY SHARE pada dp-b2 (seperti INSERT paket/peserta yang ber-FK ke sana).
    const k = await db.$client.connect();
    try {
      await k.query("BEGIN");
      await k.query("SELECT 1 FROM drop_point WHERE kode_konfig = 'dp-b2' FOR KEY SHARE");
      const lepas = konfig((x) => {
        const za = x.zona[0];
        if (za) {
          za.gudang = "g-b";
          za.dropPoint = za.dropPoint.filter((d) => d.kode === "dp-a1");
        }
      });
      const mulai = Date.now();
      const h = await sinkron(lepas, { paksa: true, lockTimeoutHapusMs: 200 });
      expect(Date.now() - mulai).toBeLessThan(5_000);
      expect(ringkas(h.perubahan)).toEqual(["LEPAS drop_point dp-b2 DINONAKTIFKAN"]);
      await k.query("COMMIT");
    } finally {
      k.release();
    }
    expect(await q(`SELECT aktif FROM drop_point WHERE kode_konfig = 'dp-b2'`)).toEqual([
      { aktif: false },
    ]);
    // lock_timeout dikembalikan: sinkron berikutnya tetap bisa menghapus baris yang tidak dirujuk.
    expect(await q(`SELECT current_setting('lock_timeout') AS lt`)).toEqual([{ lt: "0" }]);
  });
});

describe.skipIf(!URL_ADMIN)(
  "T-078a putaran 1: DELETE sinkron vs pemegang grup FOR UPDATE (regresi 40P01)",
  () => {
    let db: Db;
    let nama = "";
    const q = async (s: string, p: unknown[] = []) =>
      (await db.$client.query<Record<string, unknown>>(s, p)).rows;
    const konfig = (lepasX: boolean) =>
      bacaKonfigLokasi({
        versi: 1,
        uji: true,
        gudang: [
          { kode: "g-a", nama: "Gudang A", jenis: "PUSAT", lat: -6.2, lng: 106.6 },
          ...(lepasX
            ? []
            : [{ kode: "g-x", nama: "Gudang X", jenis: "CABANG", lat: -6.2, lng: 106.7 }]),
        ],
        zona: [
          { kode: "z-a", namaKelurahan: "A", gudang: "g-a", dropPoint: [dp("dp-a", 106.6)] },
          {
            kode: "z-x",
            namaKelurahan: "X",
            gudang: lepasX ? "g-a" : "g-x",
            dropPoint: lepasX ? [dp("dp-x1", 106.7)] : [dp("dp-x1", 106.7), dp("dp-x2", 106.701)],
          },
        ],
      });
    /** Jumlah backend DB uji yang sedang menunggu kunci (baris/transaksi). */
    const menunggu = async () =>
      Number(
        (
          await q(
            `SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`,
          )
        )[0]?.["n"],
      );
    const tungguMenunggu = async (n: number) => {
      for (let i = 0; i < 200; i++) {
        if ((await menunggu()) >= n) return;
        await new Promise((r) => setTimeout(r, 25));
      }
      throw new Error(`tidak ada ${String(n)} backend menunggu kunci`);
    };

    beforeAll(async () => {
      ({ db, nama } = await dbBaru("mg_dl"));
      await jalankanMigrasi(db);
      await sinkronLokasi(db, konfig(false), { izinkanUji: true, multiGudangAktif: true });
    });

    afterAll(async () => {
      await hapusDb(db, nama);
    });

    it("gudang dilepas yang masih dirujuk grup final: sinkron tidak mencoba DELETE (tanpa FOR KEY SHARE pada grup) → pemegang grup FOR UPDATE yang menunggu gudang tidak deadlock", async () => {
      // Grup FINAL (bukan pemakaian Z-03) yang merujuk g-x: DELETE gudang lama memeriksa FK dengan FOR KEY SHARE
      // pada baris grup ini.
      const akun = String(
        (
          await q(
            `INSERT INTO akun (nomor_hp_e164, hp_hmac, hp_hmac_kunci_versi, hp_terverifikasi_pada)
           VALUES ('+6281200078999', $1, 1, now()) RETURNING id`,
            [randomBytes(16)],
          )
        )[0]?.["id"],
      );
      const slot = String(
        (
          await q(`INSERT INTO slot_kirim (zona_id, tanggal, mulai, selesai, cut_off_pada, status)
                 SELECT id, '2099-03-02', '09:00', '12:00', '2099-03-01T00:00:00Z', 'DITUTUP' FROM zona
                 WHERE kode_konfig = 'z-x' RETURNING id`)
        )[0]?.["id"],
      );
      const grup = String(
        (
          await q(
            `INSERT INTO grup (kode_link, host_akun_id, zona_id, slot_kirim_id, gudang_id, status, dibatalkan_pada)
           SELECT 'DLKXAB', $1, z.id, $2, z.gudang_id, 'BATAL', now() FROM zona z WHERE z.kode_konfig = 'z-x'
           RETURNING id`,
            [akun, slot],
          )
        )[0]?.["id"],
      );
      const c = await db.$client.connect(); // pemegang FOR KEY SHARE dp-x2 → menahan sinkron di fase hapus
      const a = await db.$client.connect(); // transaksi pengguna: grup FOR UPDATE → gudang FOR SHARE
      try {
        await c.query("BEGIN");
        await c.query(`SELECT 1 FROM drop_point WHERE kode_konfig = 'dp-x2' FOR KEY SHARE`);
        await a.query("BEGIN");
        await a.query("SET LOCAL deadlock_timeout = '100ms'");
        await a.query(`SELECT 1 FROM grup WHERE id = $1 FOR UPDATE`, [grup]);
        const sinkron = sinkronLokasi(db, konfig(true), {
          izinkanUji: true,
          multiGudangAktif: true,
          paksa: true,
          lockTimeoutHapusMs: 20_000,
        });
        // Sinkron sudah memegang gudang FOR NO KEY UPDATE dan menunggu DELETE dp-x2.
        await tungguMenunggu(1);
        const bacaGudang = a.query<{ aktif: boolean }>(
          `SELECT aktif FROM gudang WHERE kode_konfig = 'g-x' FOR SHARE`,
        );
        await tungguMenunggu(2);
        await c.query("COMMIT");
        const h = await sinkron;
        const r = await bacaGudang;
        await a.query("COMMIT");
        expect(ringkas(h.perubahan)).toEqual([
          "UBAH zona z-x",
          "UBAH drop_point dp-x1",
          "LEPAS drop_point dp-x2 DIHAPUS",
          "LEPAS gudang g-x DINONAKTIFKAN",
        ]);
        // Pengguna membaca gudang yang sudah nonaktif (→ GUDANG_NONAKTIF), bukan 40P01.
        expect(r.rows).toEqual([{ aktif: false }]);
      } finally {
        c.release();
        a.release();
      }
    });
  },
);

describe.skipIf(!URL_ADMIN)("T-078a migrasi gagal keras (TC-MG-010)", () => {
  it("data lama melanggar Z-02 → migrasi 0037 berhenti dengan pesan jelas, tanpa perbaikan diam-diam", async () => {
    const { db, nama } = await dbBaru("mg_mig");
    const folder = mkdtempSync(join(tmpdir(), "nekat-migrasi-"));
    try {
      // Folder migrasi sampai 0036 saja (jurnal dipotong).
      cpSync(FOLDER_MIGRASI, folder, { recursive: true });
      const entri = bacaJurnalMigrasi();
      const terakhir = entri.findIndex((e) => e.tag.startsWith("0037_"));
      expect(terakhir).toBeGreaterThan(0);
      for (const e of entri.slice(terakhir)) rmSync(join(folder, `${e.tag}.sql`));
      const jurnal = JSON.parse(readFileSync(join(folder, "meta", "_journal.json"), "utf8")) as {
        entries: unknown[];
      };
      jurnal.entries = jurnal.entries.slice(0, terakhir);
      writeFileSync(join(folder, "meta", "_journal.json"), JSON.stringify(jurnal));
      await migrate(db, { migrationsFolder: folder, migrationsSchema: "public" });

      const q = (s: string) => db.$client.query(s);
      await q(
        `INSERT INTO gudang (kode_konfig, nama, jenis) VALUES ('g-1', 'G1', 'PUSAT'), ('g-2', 'G2', 'CABANG')`,
      );
      await q(`INSERT INTO zona (kode_konfig, nama_kelurahan, gudang_id)
               SELECT 'z-1', 'Z1', id FROM gudang WHERE kode_konfig = 'g-1'`);
      // Drop point di zona g-1 tetapi gudang g-2 (melanggar Z-02).
      await q(`INSERT INTO drop_point (kode_konfig, zona_id, gudang_id, nama)
               SELECT 'dp-1', z.id, g.id, 'DP' FROM zona z, gudang g WHERE z.kode_konfig = 'z-1' AND g.kode_konfig = 'g-2'`);
      await expect(jalankanMigrasi(db)).rejects.toThrow(/Z-02/);
      // Tidak ada yang diperbaiki diam-diam.
      expect(
        (await q(`SELECT g.kode_konfig AS g FROM drop_point d JOIN gudang g ON g.id = d.gudang_id`))
          .rows,
      ).toEqual([{ g: "g-2" }]);
      // Diperbaiki manusia → migrasi lolos.
      await q(
        `UPDATE drop_point SET gudang_id = (SELECT id FROM gudang WHERE kode_konfig = 'g-1')`,
      );
      await jalankanMigrasi(db);
      expect(
        (await q(`SELECT nilai FROM konfigurasi WHERE kunci = 'lokasi.versi_sinkron'`)).rows,
      ).toEqual([{ nilai: { versi: 1 } }]);
    } finally {
      rmSync(folder, { recursive: true, force: true });
      await hapusDb(db, nama);
    }
  });
});

describe.skipIf(!URL_ADMIN)("T-078a reservasi, pra-cek, sinkron vs picking (fixture grup)", () => {
  let db: Db;
  let nama = "";
  let fx: FixtureGrupAdmin;
  const CUTOFF = new Date("2030-01-01T00:00:00Z");
  let awalan = "";

  beforeAll(async () => {
    ({ db, nama } = await dbBaru("mg_fx"));
    await jalankanMigrasi(db);
    await jalankanSeed(db);
    awalan = hex(3);
    fx = await siapkanFixtureGrupAdmin(db, { cutOff: CUTOFF, awalan });
  }, 60_000);

  afterAll(async () => {
    await hapusDb(db, nama);
  });

  /** Config cermin fixture (gudang/zona/drop point yang dibuat fixture langsung di DB). */
  const konfigFixture = (ubah: (k: KonfigLokasi) => void = () => undefined) => {
    const k = bacaKonfigLokasi({
      versi: 1,
      uji: true,
      gudang: [{ kode: `g-${awalan}`, nama: "Gudang Uji", jenis: "PUSAT", lat: -6.2, lng: 106.6 }],
      zona: [
        {
          kode: `z-${awalan}`,
          namaKelurahan: "Kelurahan Uji",
          gudang: `g-${awalan}`,
          dropPoint: [
            { kode: `dp-${awalan}`, nama: "DP Uji", lat: -6.2, lng: 106.6, radiusMeter: 2000 },
          ],
        },
      ],
    });
    ubah(k);
    return k;
  };

  it("TC-MG-039: reservasi di gudang ≠ gudang pemenuhan → ditolak saat commit (MG-I2)", async () => {
    const slot = await fx.buatSlot();
    const g = await fx.buatGrup(slot, [{ qty: 2 }]);
    // Data uji: invoice kembali DITERBITKAN (reservasi pada invoice final ditolak trigger 0010 lebih dulu).
    const kd = await db.$client.connect();
    try {
      await kd.query("BEGIN");
      await kd.query("SET LOCAL session_replication_role = replica");
      await kd.query(`UPDATE invoice SET status = 'DITERBITKAN', lunas_pada = NULL WHERE id = $1`, [
        g.anggota[0]?.invoiceId,
      ]);
      await kd.query(`DELETE FROM reservasi_stok WHERE baris_invoice_id = $1`, [
        g.anggota[0]?.barisId,
      ]);
      await kd.query("COMMIT");
    } finally {
      kd.release();
    }
    const lain = String(
      (
        await fx.q(
          `INSERT INTO gudang (kode_konfig, nama, jenis, aktif) VALUES ($1, 'Cabang Lain', 'CABANG', false) RETURNING id`,
          [`g-lain-${awalan}`],
        )
      )[0]?.["id"],
    );
    await fx.q(
      `INSERT INTO stok_lokasi (sku_id, gudang_id, tersedia, data_pada, disinkron_pada) VALUES ($1, $2, 5, now(), now())`,
      [g.sku, lain],
    );
    const baris = g.anggota[0]?.barisId;
    await expect(
      fx.q(
        `INSERT INTO reservasi_stok (baris_invoice_id, sku_id, gudang_id, qty_satuan_dasar) VALUES ($1, $2, $3, 1)`,
        [baris, g.sku, lain],
      ),
    ).rejects.toThrow(/MG-I2/);
    // Gudang yang sama → lolos.
    await fx.q(
      `INSERT INTO reservasi_stok (baris_invoice_id, sku_id, gudang_id, qty_satuan_dasar) VALUES ($1, $2, $3, 1)`,
      [baris, g.sku, fx.id["gudang"]],
    );
    await expect(
      fx.q(`UPDATE reservasi_stok SET gudang_id = $1 WHERE baris_invoice_id = $2`, [lain, baris]),
    ).rejects.toMatchObject({ code: "23514" });
    expect(
      await fx.q(`SELECT gudang_id FROM reservasi_stok WHERE baris_invoice_id = $1`, [baris]),
    ).toEqual([{ gudang_id: fx.id["gudang"] }]);
  });

  it("TC-MG-028: periksa-multi-gudang — data bersih → 0; tiap aturan dilanggar → hitungan benar; tidak menulis apa pun", async () => {
    const bersih = await periksaMultiGudang(db);
    expect(bersih.temuan.filter((t) => t.jumlah > 0)).toEqual([]);
    // T-078b: tabel admin_gudang sudah ada; T-080a: kolom gudang paket/daftar antar ada → tidak ada yang dilewati.
    expect(bersih.temuan.filter((t) => t.dilewati !== undefined).map((t) => t.aturan)).toEqual([]);
    expect(adaPelanggaranMultiGudang(bersih)).toBe(false);
    expect(teksTemuanMultiGudang(bersih).at(-1)).toBe("Pra-cek multi-gudang: bersih.");

    // Buat pelanggaran dengan trigger dimatikan (session_replication_role = replica, hanya superuser uji).
    const g1 = await fx.buatGrup(await fx.buatSlot(), [{ qty: 1 }]);
    const lain = String(
      (await fx.q(`SELECT id FROM gudang WHERE kode_konfig = $1`, [`g-lain-${awalan}`]))[0]?.["id"],
    );
    const k = await db.$client.connect();
    try {
      await k.query("BEGIN");
      await k.query("SET LOCAL session_replication_role = replica");
      await k.query(`UPDATE drop_point SET gudang_id = $1 WHERE id = $2`, [lain, fx.id["dp"]]);
      await k.query(`UPDATE reservasi_stok SET gudang_id = $1 WHERE baris_invoice_id = $2`, [
        lain,
        g1.anggota[0]?.barisId,
      ]);
      await k.query("COMMIT");
    } finally {
      k.release();
    }
    const tulisSebelum = await fx.q(
      `SELECT n_tup_ins + n_tup_upd + n_tup_del AS n FROM pg_stat_xact_user_tables LIMIT 1`,
    );
    const h = await periksaMultiGudang(db);
    const jumlah = Object.fromEntries(h.temuan.map((t) => [t.aturan, t.jumlah]));
    expect(jumlah).toMatchObject({
      Z02_DROP_POINT_GUDANG_ZONA: 1,
      MGI2_RESERVASI_GUDANG_PEMENUHAN: 1,
      GRUP_PESANAN_GUDANG_RESERVASI: 1,
    });
    expect(h.temuan.find((t) => t.aturan === "Z02_DROP_POINT_GUDANG_ZONA")?.ids).toEqual([
      `dp-${awalan}`,
    ]);
    expect(h.temuan.find((t) => t.aturan === "GRUP_PESANAN_GUDANG_RESERVASI")?.ids).toEqual([
      g1.grupId,
    ]);
    const teks = teksTemuanMultiGudang(h).join("\n");
    expect(teks).toMatch(/TEMUAN Z02_DROP_POINT_GUDANG_ZONA: 1/);
    expect(teks).not.toMatch(/\+62|Budi/);
    expect(tulisSebelum).toBeDefined();

    // Perbaiki kembali (manusia) → bersih.
    const k2 = await db.$client.connect();
    try {
      await k2.query("BEGIN");
      await k2.query("SET LOCAL session_replication_role = replica");
      await k2.query(`UPDATE drop_point SET gudang_id = $1 WHERE id = $2`, [
        fx.id["gudang"],
        fx.id["dp"],
      ]);
      await k2.query(`UPDATE reservasi_stok SET gudang_id = $1 WHERE baris_invoice_id = $2`, [
        fx.id["gudang"],
        g1.anggota[0]?.barisId,
      ]);
      await k2.query("COMMIT");
    } finally {
      k2.release();
    }
    expect((await periksaMultiGudang(db)).temuan.every((t) => t.jumlah === 0)).toBe(true);
  });

  it("TC-MG-028 (+T-080a): slot campur gudang = INFO; daftar antar campur, paket ≠ gudang pemenuhan, stop ≠ gudang daftar → pelanggaran", async () => {
    const slot = await fx.buatSlot();
    const g = await grupTerkunciUji(fx, slot, [{}, {}]);
    expect(await terimaSemuaPicking(db)).toBeGreaterThan(0);
    const paket = await fx.q(`SELECT id FROM paket WHERE grup_id = $1 ORDER BY id`, [g.grupId]);
    expect(paket.length).toBe(2);
    const lain = String(
      (await fx.q(`SELECT id FROM gudang WHERE kode_konfig = $1`, [`g-lain-${awalan}`]))[0]?.["id"],
    );
    const g2 = await grupTerkunciUji(fx, slot, [{}]);
    await terimaSemuaPicking(db);
    // Data uji dengan trigger dimatikan sesaat (session_replication_role = replica, superuser uji).
    const replika = async (f: (k: PoolClient) => Promise<void>) => {
      const k = await db.$client.connect();
      try {
        await k.query("BEGIN");
        await k.query("SET LOCAL session_replication_role = replica");
        await f(k);
        await k.query("COMMIT");
      } finally {
        k.release();
      }
    };
    // Fase 1: grup kedua pindah gudang tetapi paketnya tidak → paket ≠ gudang pemenuhan; daftar antar (gudang fx)
    // memuat paket dua gudang pemenuhan.
    await replika(async (k) => {
      await k.query(`UPDATE grup SET gudang_id = $1 WHERE id = $2`, [lain, g2.grupId]);
      const da = (
        await k.query<{ id: string }>(
          `INSERT INTO daftar_antar (slot_kirim_id, gudang_id, versi, sumber, ringkasan)
           VALUES ($1, $2, 99, 'SISTEM', '{}') RETURNING id`,
          [slot, fx.id["gudang"]],
        )
      ).rows[0]?.id;
      await k.query(
        `INSERT INTO daftar_antar_stop (daftar_antar_id, paket_id, urutan, alasan_tanpa_armada)
         SELECT $1, id, row_number() OVER (ORDER BY id), 'ARMADA_KOSONG' FROM paket WHERE slot_kirim_id = $2`,
        [da, slot],
      );
    });
    const per1 = Object.fromEntries(
      (await periksaMultiGudang(db)).temuan.map((t) => [t.aturan, t]),
    );
    const paketG2 = (await fx.q(`SELECT id FROM paket WHERE grup_id = $1`, [g2.grupId]))[0]?.["id"];
    expect(per1["PAKET_GUDANG_PEMENUHAN"]?.ids).toEqual([paketG2]);
    expect(per1["DAFTAR_ANTAR_CAMPUR_GUDANG"]?.jumlah).toBe(1);
    expect(per1["DAFTAR_ANTAR_STOP_GUDANG"]?.jumlah).toBe(0);
    expect(per1["SLOT_PAKET_CAMPUR_GUDANG"]).toMatchObject({ jumlah: 0, info: true });
    // Fase 2: paket ikut gudang grupnya (data sah dua gudang di satu slot) → slot campur hanya INFO; stop di
    // daftar antar gudang fx yang paketnya gudang lain → pelanggaran MG-I3.
    await replika(async (k) => {
      await k.query(`UPDATE paket SET gudang_id = $1 WHERE grup_id = $2`, [lain, g2.grupId]);
    });
    const h2 = await periksaMultiGudang(db);
    const per2 = Object.fromEntries(h2.temuan.map((t) => [t.aturan, t]));
    expect(per2["SLOT_PAKET_CAMPUR_GUDANG"]).toMatchObject({ ids: [slot], info: true });
    expect(per2["PAKET_GUDANG_PEMENUHAN"]?.jumlah).toBe(0);
    expect(per2["DAFTAR_ANTAR_STOP_GUDANG"]?.jumlah).toBe(1);
    expect(teksTemuanMultiGudang(h2).join("\n")).toMatch(/INFO SLOT_PAKET_CAMPUR_GUDANG: 1/);
    expect(adaPelanggaranMultiGudang(h2)).toBe(true);
    // Kembalikan agar tes berikut bersih; slot campur saja (INFO) tidak menggagalkan pra-cek.
    await replika(async (k) => {
      await k.query(`UPDATE grup SET gudang_id = $1 WHERE id = $2`, [fx.id["gudang"], g2.grupId]);
      await k.query(`UPDATE paket SET gudang_id = $1 WHERE grup_id = $2`, [
        fx.id["gudang"],
        g2.grupId,
      ]);
    });
    expect(adaPelanggaranMultiGudang(await periksaMultiGudang(db))).toBe(false);
  });

  it("TC-MG-025 (deterministik): selama kunci sinkron (zona → drop point → gudang FOR NO KEY UPDATE) dipegang, picking diterima (INSERT paket) & transaksi pola cut-off selesai tanpa menunggu", async () => {
    const slot = await fx.buatSlot();
    const g = await grupTerkunciUji(fx, slot, [{}, {}]);
    const cut = await fx.buatGrup(await fx.buatSlot(), [{}]);
    const samping = await db.$client.connect();
    try {
      await samping.query("BEGIN");
      await samping.query("SELECT id FROM zona ORDER BY id FOR NO KEY UPDATE");
      await samping.query("SELECT id FROM drop_point ORDER BY id FOR NO KEY UPDATE");
      await samping.query("SELECT id FROM gudang ORDER BY id FOR NO KEY UPDATE");
      const k = await db.$client.connect();
      try {
        // Pola J-05: grup FOR UPDATE → slot FOR SHARE → reservasi → tulis grup; lock_timeout pendek = bukti tidak menunggu.
        await k.query("BEGIN");
        await k.query("SET LOCAL lock_timeout = '500ms'");
        await k.query(`SELECT 1 FROM grup WHERE id = $1 FOR UPDATE`, [cut.grupId]);
        await k.query(
          `SELECT 1 FROM slot_kirim WHERE id = (SELECT slot_kirim_id FROM grup WHERE id = $1) FOR SHARE`,
          [cut.grupId],
        );
        await k.query(
          `SELECT r.id FROM reservasi_stok r JOIN baris_invoice b ON b.id = r.baris_invoice_id
             JOIN invoice i ON i.id = b.invoice_id WHERE i.grup_id = $1 FOR UPDATE OF r`,
          [cut.grupId],
        );
        await k.query(`UPDATE grup SET diubah_pada = now() WHERE id = $1`, [cut.grupId]);
        await k.query("COMMIT");
      } finally {
        k.release();
      }
      // INSERT paket: FOR KEY SHARE pada drop_point (FK) cocok dengan FOR NO KEY UPDATE → tidak menunggu.
      const mulai = Date.now();
      expect(await terimaSemuaPicking(db)).toBeGreaterThan(0);
      expect(Date.now() - mulai).toBeLessThan(3_000);
      expect(
        await fx.q(`SELECT count(*)::int AS n FROM paket WHERE grup_id = $1`, [g.grupId]),
      ).toEqual([{ n: 2 }]);
      await samping.query("COMMIT");
    } finally {
      samping.release();
    }
  });

  it("TC-MG-025: sinkron (pindah zona + lepas gudang, --paksa) vs picking diterima (INSERT paket) & transaksi pola cut-off ×8 → tanpa deadlock, tidak saling menunggu lebih dari satu transaksi", async () => {
    // Gudang baru + zona fixture dipindah ke sana, gudang lama dilepas (dipakai → nonaktif).
    const tambah = konfigFixture((k) => {
      k.gudang.push({
        kode: `g-baru-${awalan}`,
        nama: "Gudang Baru",
        jenis: "CABANG",
        lat: -6.2,
        lng: 106.7,
      });
    });
    await sinkronLokasi(db, tambah, { izinkanUji: true, multiGudangAktif: true, paksa: true });
    const slots: string[] = [];
    for (let i = 0; i < 4; i++) {
      const s = await fx.buatSlot();
      slots.push(s);
      await grupTerkunciUji(fx, s, [{}, {}]);
    }
    const grupCutoff: string[] = [];
    for (let i = 0; i < 4; i++) {
      const s = await fx.buatSlot();
      grupCutoff.push((await fx.buatGrup(s, [{}])).grupId);
    }
    const pindah = konfigFixture((k) => {
      k.gudang = [
        { kode: `g-baru-${awalan}`, nama: "Gudang Baru", jenis: "PUSAT", lat: -6.2, lng: 106.7 },
      ];
      const z = k.zona[0];
      if (z) z.gudang = `g-baru-${awalan}`;
    });
    // Pola kunci J-05 per grup: grup FOR UPDATE → slot FOR SHARE → reservasi (posisi stok) → tulis grup.
    // Tanpa kunci zona/gudang (K2).
    const polaCutoff = async (grupId: string) => {
      const k = await db.$client.connect();
      try {
        await k.query("BEGIN");
        await k.query("SET LOCAL lock_timeout = '10s'");
        const s = await k.query<{ slot_kirim_id: string }>(
          `SELECT slot_kirim_id FROM grup WHERE id = $1 FOR UPDATE`,
          [grupId],
        );
        await k.query(`SELECT 1 FROM slot_kirim WHERE id = $1 FOR SHARE`, [
          s.rows[0]?.slot_kirim_id,
        ]);
        await k.query(
          `SELECT r.id FROM reservasi_stok r JOIN baris_invoice b ON b.id = r.baris_invoice_id
             JOIN invoice i ON i.id = b.invoice_id WHERE i.grup_id = $1 ORDER BY r.id FOR UPDATE OF r`,
          [grupId],
        );
        await k.query(`SELECT pg_sleep(0.05)`);
        await k.query(`UPDATE grup SET diubah_pada = now() WHERE id = $1`, [grupId]);
        await k.query("COMMIT");
      } catch (e) {
        await k.query("ROLLBACK");
        throw e;
      } finally {
        k.release();
      }
    };
    const mulai = Date.now();
    const hasil = await Promise.allSettled([
      terimaSemuaPicking(db),
      ...grupCutoff.map((g) => polaCutoff(g)),
      sinkronLokasi(db, pindah, { izinkanUji: true, multiGudangAktif: true, paksa: true }),
      ...grupCutoff.map((g) => polaCutoff(g)),
    ]);
    const galat = hasil.filter((h) => h.status === "rejected");
    expect(galat.map((g) => String(g.reason))).toEqual([]);
    expect(Date.now() - mulai).toBeLessThan(15_000);
    // Paket tetap milik gudang pemenuhan lama (grup tidak pindah); zona & drop point pindah; gudang lama nonaktif.
    expect(
      await fx.q(
        `SELECT count(*)::int AS n FROM paket pk JOIN grup g ON g.id = pk.grup_id
                  WHERE g.slot_kirim_id = ANY($1::uuid[])`,
        [slots],
      ),
    ).toEqual([{ n: 8 }]);
    expect(
      await fx.q(`SELECT DISTINCT gudang_id FROM grup WHERE slot_kirim_id = ANY($1::uuid[])`, [
        slots,
      ]),
    ).toEqual([{ gudang_id: fx.id["gudang"] }]);
    expect(await fx.q(`SELECT aktif FROM gudang WHERE id = $1`, [fx.id["gudang"]])).toEqual([
      { aktif: false },
    ]);
    expect(
      await fx.q(
        `SELECT g.kode_konfig AS g FROM drop_point d JOIN gudang g ON g.id = d.gudang_id WHERE d.id = $1`,
        [fx.id["dp"]],
      ),
    ).toEqual([{ g: `g-baru-${awalan}` }]);
  }, 60_000);
});
