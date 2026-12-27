// Tes integrasi repo ongkir (T-031) terhadap PostgreSQL NYATA: seed armada kosong, versi tarif ADMIN
// append-only, kunci optimistik, gagal tertutup (aktif tanpa tarif ditolak), log_admin + log_audit dalam
// transaksi yang sama, data pratinjau (alamat milik akun, drop point, berat, flag O-05).
// Jalan bila DATABASE_URL_TEST diisi. Database sementara per run. SEMUA DATA FIKTIF.
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  buatDb,
  buatRepoAdminOngkir,
  buatRepoPratinjauOngkir,
  GalatRepoAdmin,
  jalankanMigrasi,
  jalankanSeed,
  KUNCI_KONFIG_ONGKIR,
  tutupDb,
  type Db,
  type KonteksLog,
} from "./index.js";

const URL_ADMIN = process.env["DATABASE_URL_TEST"];

describe.skipIf(!URL_ADMIN)("repo ongkir (PostgreSQL nyata)", () => {
  let db: Db;
  const namaDb = `nekat_uji_ongkir_${randomBytes(4).toString("hex")}`;
  const id: Record<string, string> = {};
  const v = (k: string) => id[k] ?? "";
  const q = async (s: string) => (await db.$client.query<Record<string, unknown>>(s)).rows;
  const satu = async (s: string) => String((await q(s))[0]?.["id"]);
  let log: KonteksLog;

  const galat = async (p: Promise<unknown>) => {
    try {
      await p;
    } catch (e) {
      if (e instanceof GalatRepoAdmin) return e.kode;
      throw e;
    }
    return "TIDAK_GAGAL";
  };

  beforeAll(async () => {
    const a = buatDb(URL_ADMIN ?? "");
    await a.$client.query(`CREATE DATABASE ${namaDb}`);
    await tutupDb(a);
    const u = new URL(URL_ADMIN ?? "");
    u.pathname = `/${namaDb}`;
    db = buatDb(u.toString());
    await jalankanMigrasi(db);
    await jalankanSeed(db);
    id["admin"] = await satu(`INSERT INTO admin (nama, nomor_hp_e164)
      VALUES ('Admin Uji', '+6281300000031') RETURNING id`);
    log = { adminId: v("admin"), izinKode: "ongkir.ubah", ipHmac: null, alasan: "uji" };

    id["g"] = await satu(
      "INSERT INTO gudang (kode_konfig, nama, jenis) VALUES ('g-ongkir', 'Pusat', 'PUSAT') RETURNING id",
    );
    id["zona"] = await satu(`INSERT INTO zona (kode_konfig, nama_kelurahan, gudang_id)
      VALUES ('z-ongkir', 'Kelurahan Uji', '${v("g")}') RETURNING id`);
    id["dp"] = await satu(`INSERT INTO drop_point (kode_konfig, zona_id, gudang_id, nama, jam_ambil)
      VALUES ('dp-ongkir', '${v("zona")}', '${v("g")}', 'DP Uji', '08.00–20.00') RETURNING id`);
    id["dpMati"] = await satu(`INSERT INTO drop_point (kode_konfig, zona_id, gudang_id, nama, aktif)
      VALUES ('dp-mati', '${v("zona")}', '${v("g")}', 'DP Mati', false) RETURNING id`);
    await q(
      `UPDATE zona SET drop_point_pusat_id = '${v("dp")}', aktif = true WHERE id = '${v("zona")}'`,
    );
    for (const k of ["akun", "akunLain"]) {
      id[k] =
        await satu(`INSERT INTO akun (nomor_hp_e164, hp_hmac, hp_hmac_kunci_versi, hp_terverifikasi_pada)
        VALUES ('+62813${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}', '\\x${randomBytes(16).toString("hex")}', 1, now()) RETURNING id`);
    }
    id["alamat"] = await satu(`INSERT INTO alamat (akun_id, zona_id, alamat_teks, lat, lng)
      VALUES ('${v("akun")}', '${v("zona")}', 'Jl. Uji', -6.21, 106.6) RETURNING id`);
    id["alamatTanpaTitik"] = await satu(`INSERT INTO alamat (akun_id, zona_id, alamat_teks)
      VALUES ('${v("akun")}', '${v("zona")}', 'Jl. Tanpa Titik') RETURNING id`);
    id["alamatLuar"] = await satu(`INSERT INTO alamat (akun_id, alamat_teks, lat, lng)
      VALUES ('${v("akun")}', 'Jl. Luar', -6.5, 106.9) RETURNING id`);
    id["alamatLain"] = await satu(`INSERT INTO alamat (akun_id, zona_id, alamat_teks, lat, lng)
      VALUES ('${v("akunLain")}', '${v("zona")}', 'Jl. Orang Lain', -6.21, 106.6) RETURNING id`);
    id["alamatHapus"] =
      await satu(`INSERT INTO alamat (akun_id, zona_id, alamat_teks, lat, lng, dihapus_pada)
      VALUES ('${v("akun")}', '${v("zona")}', 'Jl. Dihapus', -6.21, 106.6, now()) RETURNING id`);
    const p = await satu(`INSERT INTO produk (kategori_id, nama, bebas_ppn)
      SELECT id, 'Gula Uji', true FROM kategori WHERE kode = 'gula' RETURNING id`);
    const s = await satu(
      `INSERT INTO sku (produk_id, kode_sku, satuan_dasar) VALUES ('${p}', 'ONGKIR-1', 'pcs') RETURNING id`,
    );
    id["sj"] =
      await satu(`INSERT INTO satuan_jual (sku_id, jenis, isi_satuan_dasar, berat_gram, tayang)
      VALUES ('${s}', 'PCS_1', 1, 1500, true) RETURNING id`);
    id["sjTidakTayang"] =
      await satu(`INSERT INTO satuan_jual (sku_id, jenis, isi_satuan_dasar, berat_gram)
      VALUES ('${s}', 'DUS', 12, 18000) RETURNING id`);
  });

  afterAll(async () => {
    await tutupDb(db);
    const a = buatDb(URL_ADMIN ?? "");
    await a.$client.query(`DROP DATABASE IF EXISTS ${namaDb} WITH (FORCE)`);
    await tutupDb(a);
  });

  it("seed: armada MOTOR/TOSSA/PICKUP nonaktif, kapasitas & tarif KOSONG (tanpa angka bawaan)", async () => {
    const repo = buatRepoAdminOngkir(db);
    const daftar = await repo.daftarArmada();
    expect(daftar.map((a) => a.kode).sort()).toEqual(["MOTOR", "PICKUP", "TOSSA"]);
    for (const a of daftar) {
      expect(a).toMatchObject({ aktif: false, kapasitasGram: null, tarif: null });
    }
    expect(await q("SELECT 1 FROM tarif_armada")).toHaveLength(0);
    const konfig = await buatRepoPratinjauOngkir(db).bacaArmada();
    expect(konfig.every((k) => !k.aktif && k.tarif === null)).toBe(true);
  });

  /** Versi baris armada saat ini (kunci optimistik). */
  const versi = async (kode: string) =>
    (await buatRepoAdminOngkir(db).daftarArmada()).find((a) => a.kode === kode)?.versi ?? "";

  it("aktifkan tanpa kapasitas/tarif lengkap → DITOLAK; tarif kosong boleh disimpan selama nonaktif", async () => {
    const repo = buatRepoAdminOngkir(db);
    expect(await galat(repo.ubahArmada("MOTOR", { aktif: true }, await versi("MOTOR"), log))).toBe(
      "DITOLAK",
    );
    await repo.ubahArmada("MOTOR", { kapasitasGram: 20_000 }, await versi("MOTOR"), log);
    expect(await galat(repo.ubahArmada("MOTOR", { aktif: true }, await versi("MOTOR"), log))).toBe(
      "DITOLAK",
    );
    // Versi pertama yang ketiga tarifnya kosong = tidak mengubah apa pun → DITOLAK, tanpa baris.
    expect(
      await galat(
        repo.simpanTarif("MOTOR", { dasarRp: null, perKgRp: null, perKmRp: null }, null, log),
      ),
    ).toBe("DITOLAK");
    // Tarif sebagian kosong (nonaktif) boleh: "field kosong = belum diatur".
    const t1 = await repo.simpanTarif(
      "MOTOR",
      { dasarRp: 5_000, perKgRp: null, perKmRp: 2_000 },
      null,
      log,
    );
    expect(await galat(repo.ubahArmada("MOTOR", { aktif: true }, await versi("MOTOR"), log))).toBe(
      "DITOLAK",
    );
    const t2 = await repo.simpanTarif(
      "MOTOR",
      { dasarRp: 5_000, perKgRp: 1_000, perKmRp: 2_000 },
      t1,
      log,
    );
    await repo.ubahArmada("MOTOR", { aktif: true }, await versi("MOTOR"), log);
    // Armada aktif: mengosongkan tarif / kapasitas ditolak (konsisten dengan kalkulator gagal tertutup).
    expect(
      await galat(
        repo.simpanTarif("MOTOR", { dasarRp: 5_000, perKgRp: null, perKmRp: 2_000 }, t2, log),
      ),
    ).toBe("DITOLAK");
    expect(
      await galat(repo.ubahArmada("MOTOR", { kapasitasGram: null }, await versi("MOTOR"), log)),
    ).toBe("DITOLAK");
    // Kalkulator membaca versi terbaru.
    const konfig = await buatRepoPratinjauOngkir(db).bacaArmada();
    expect(konfig.find((k) => k.kode === "MOTOR")).toEqual({
      kode: "MOTOR",
      aktif: true,
      kapasitasGram: 20_000,
      tarif: { dasarRp: 5_000, perKgRp: 1_000, perKmRp: 2_000 },
    });
    // Append-only: dua versi tersimpan.
    expect(await q("SELECT id FROM tarif_armada WHERE armada_kode = 'MOTOR'")).toHaveLength(2);
  });

  it("kunci optimistik: versi basi (termasuk A→B→A) / tarifIdSebelum basi → KONFLIK; tanpa perubahan → DITOLAK", async () => {
    const repo = buatRepoAdminOngkir(db);
    // ABA: admin X melihat versi v0; admin Y mengubah 20 kg → 25 kg → 20 kg. Nilai sama dengan yang
    // dilihat X, tetapi versi berubah → X ditolak (bukan menimpa diam-diam).
    const v0 = await versi("MOTOR");
    await repo.ubahArmada("MOTOR", { kapasitasGram: 25_000 }, v0, log);
    await repo.ubahArmada("MOTOR", { kapasitasGram: 20_000 }, await versi("MOTOR"), log);
    expect(await versi("MOTOR")).not.toBe(v0);
    expect(await galat(repo.ubahArmada("MOTOR", { aktif: false }, v0, log))).toBe("KONFLIK");
    expect(
      await galat(repo.simpanTarif("MOTOR", { dasarRp: 1, perKgRp: 1, perKmRp: 1 }, null, log)),
    ).toBe("KONFLIK");
    const kini = (await repo.daftarArmada()).find((a) => a.kode === "MOTOR");
    expect(
      await galat(
        repo.simpanTarif(
          "MOTOR",
          { dasarRp: 5_000, perKgRp: 1_000, perKmRp: 2_000 },
          kini?.tarif?.id ?? null,
          log,
        ),
      ),
    ).toBe("DITOLAK");
    expect(await galat(repo.ubahArmada("MOTOR", { aktif: true }, await versi("MOTOR"), log))).toBe(
      "DITOLAK",
    );
    expect(await galat(repo.ubahArmada("TIDAK_ADA", { aktif: false }, "0", log))).toBe("TIDAK_ADA");
  });

  it("dua admin menyimpan tarif bersamaan dari versi yang sama → tepat satu berhasil", async () => {
    const repo = buatRepoAdminOngkir(db);
    const kini = (await repo.daftarArmada()).find((a) => a.kode === "MOTOR");
    const dari = kini?.tarif?.id ?? null;
    const hasil = await Promise.allSettled([
      repo.simpanTarif("MOTOR", { dasarRp: 6_000, perKgRp: 1_000, perKmRp: 2_000 }, dari, log),
      repo.simpanTarif("MOTOR", { dasarRp: 7_000, perKgRp: 1_000, perKmRp: 2_000 }, dari, log),
    ]);
    expect(hasil.filter((h) => h.status === "fulfilled")).toHaveLength(1);
    const ditolak = hasil.find((h) => h.status === "rejected");
    expect(ditolak?.status === "rejected" && (ditolak.reason as GalatRepoAdmin).kode).toBe(
      "KONFLIK",
    );
    // Versi berlaku = yang berhasil (urutan clock_timestamp setelah kunci armada).
    const menang = hasil.find((h) => h.status === "fulfilled");
    const sesudah = (await repo.daftarArmada()).find((a) => a.kode === "MOTOR");
    expect(menang?.status === "fulfilled" && menang.value).toBe(sesudah?.tarif?.id);
  });

  it("log_admin (sebelum/sesudah/alasan) + log_audit ADMIN untuk setiap perubahan, tanpa PII", async () => {
    const la = await q(
      `SELECT entitas_jenis, entitas_id, sebelum, sesudah, alasan, izin_kode FROM log_admin
       WHERE entitas_jenis IN ('armada', 'tarif_armada') ORDER BY id`,
    );
    const au = await q(
      `SELECT jenis, aktor, ref_jenis, ref_id, data FROM log_audit
       WHERE jenis IN ('ONGKIR_ARMADA_DIUBAH', 'ONGKIR_TARIF_DIUBAH') ORDER BY id`,
    );
    // Perubahan berhasil: kapasitas, tarif t1, tarif t2, aktif, ABA (2), tarif bersamaan (1) = 7.
    expect(la).toHaveLength(7);
    expect(au).toHaveLength(7);
    expect(la[0]).toMatchObject({
      entitas_jenis: "armada",
      entitas_id: "MOTOR",
      sebelum: { kapasitasGram: null, aktif: false },
      sesudah: { kapasitasGram: 20_000, aktif: false },
      alasan: "uji",
      izin_kode: "ongkir.ubah",
    });
    expect(la[1]).toMatchObject({
      entitas_jenis: "tarif_armada",
      sebelum: null,
      sesudah: { dasarRp: 5_000, perKgRp: null, perKmRp: 2_000 },
    });
    expect(la[2]?.["sebelum"]).toMatchObject({ dasarRp: 5_000, perKgRp: null });
    expect(au[0]).toMatchObject({
      jenis: "ONGKIR_ARMADA_DIUBAH",
      aktor: "ADMIN",
      ref_jenis: "armada",
      ref_id: "MOTOR",
      data: { adminId: v("admin"), sebelum: { aktif: false }, sesudah: { kapasitasGram: 20_000 } },
    });
    expect(JSON.stringify([la, au])).not.toContain("6281300000031");
    // Penolakan (DITOLAK/KONFLIK) tidak meninggalkan log maupun versi tarif.
    expect(await q("SELECT id FROM tarif_armada WHERE armada_kode = 'MOTOR'")).toHaveLength(3);
  });

  it("tarif_armada append-only di DB (0012): UPDATE & DELETE ditolak untuk semua peran", async () => {
    const [baris] = await q("SELECT id FROM tarif_armada WHERE armada_kode = 'MOTOR' LIMIT 1");
    const tid = String(baris?.["id"]);
    const kodeGalat = async (sqlTeks: string) => {
      try {
        await q(sqlTeks);
        return "TIDAK_GAGAL";
      } catch (e) {
        return String((e as { code?: unknown }).code);
      }
    };
    expect(await kodeGalat(`UPDATE tarif_armada SET tarif_dasar_rp = 1 WHERE id = '${tid}'`)).toBe(
      "42501",
    );
    expect(await kodeGalat(`DELETE FROM tarif_armada WHERE id = '${tid}'`)).toBe("42501");
    expect(await kodeGalat("DELETE FROM tarif_armada")).toBe("42501");
    expect(await q(`SELECT id FROM tarif_armada WHERE id = '${tid}'`)).toHaveLength(1);
  });

  it("DB tetap menolak angka negatif / kapasitas 0 walau repo dilewati (CHECK)", async () => {
    await expect(
      q(`INSERT INTO tarif_armada (armada_kode, tarif_dasar_rp, sumber_adapter, berlaku_mulai)
         VALUES ('TOSSA', -1, 'ADMIN', now())`),
    ).rejects.toThrow();
    await expect(q("UPDATE armada SET kapasitas_gram = 0 WHERE kode = 'TOSSA'")).rejects.toThrow();
    await expect(q("UPDATE armada SET aktif = true WHERE kode = 'TOSSA'")).rejects.toThrow();
  });

  it("tarif berlaku_mulai di masa depan belum dipakai; sumber non-ADMIN diabaikan", async () => {
    await q(`INSERT INTO tarif_armada (armada_kode, tarif_dasar_rp, tarif_per_kg_rp, tarif_per_km_rp, sumber_adapter, berlaku_mulai)
      VALUES ('MOTOR', 1, 1, 1, 'ADMIN', now() + interval '1 day'),
             ('MOTOR', 2, 2, 2, 'EKSTERNAL_UJI', now())`);
    const k = (await buatRepoPratinjauOngkir(db).bacaArmada()).find((a) => a.kode === "MOTOR");
    expect(k?.tarif?.dasarRp).toBeGreaterThanOrEqual(6_000);
  });

  it("pratinjau: tujuan hanya milik akun sesi; drop point aktif (id/kode); berat; flag O-05", async () => {
    const r = buatRepoPratinjauOngkir(db);
    expect(await r.tujuan(v("akun"), { jenis: "ALAMAT", alamatId: v("alamat") })).toEqual({
      jenis: "ALAMAT",
      zonaKode: "z-ongkir",
      zonaAktif: true,
      gudangKode: "g-ongkir",
      titik: { lat: -6.21, lng: 106.6 },
      // AL-02: ongkir minimum zona belum diisi → null (antar rumah gagal tertutup di layanan).
      ongkirMinimumRp: null,
    });
    await q(`UPDATE zona SET ongkir_minimum_rp = 1234 WHERE kode_konfig = 'z-ongkir'`);
    try {
      expect(await r.tujuan(v("akun"), { jenis: "ALAMAT", alamatId: v("alamat") })).toMatchObject({
        ongkirMinimumRp: 1234,
      });
    } finally {
      await q(`UPDATE zona SET ongkir_minimum_rp = NULL WHERE kode_konfig = 'z-ongkir'`);
    }
    expect(
      await r.tujuan(v("akun"), { jenis: "ALAMAT", alamatId: v("alamatTanpaTitik") }),
    ).toMatchObject({ titik: null });
    expect(await r.tujuan(v("akun"), { jenis: "ALAMAT", alamatId: v("alamatLuar") })).toMatchObject(
      { zonaKode: null, zonaAktif: false },
    );
    expect(await r.tujuan(v("akun"), { jenis: "ALAMAT", alamatId: v("alamatLain") })).toBeNull();
    expect(await r.tujuan(v("akun"), { jenis: "ALAMAT", alamatId: v("alamatHapus") })).toBeNull();
    const dp = {
      jenis: "DROP_POINT",
      nama: "DP Uji",
      jamAmbil: "08.00–20.00",
      zonaKode: "z-ongkir",
      zonaAktif: true,
    };
    expect(await r.tujuan(v("akun"), { jenis: "DROP_POINT", dropPointId: v("dp") })).toEqual(dp);
    expect(await r.tujuan(v("akun"), { jenis: "DROP_POINT", dropPointKode: "dp-ongkir" })).toEqual(
      dp,
    );
    expect(await r.tujuan(v("akun"), { jenis: "DROP_POINT", dropPointId: v("dpMati") })).toBeNull();
    // Hanya satuan tayang; tidak tayang / id lain tidak dikenal.
    expect(await r.beratSatuan([v("sj"), v("sjTidakTayang"), v("akun")])).toEqual(
      new Map([[v("sj"), 1500]]),
    );
    expect(await r.beratSatuan([])).toEqual(new Map());
    expect(await r.hargaMitraDropPoint()).toBe(false);
    await q(
      `INSERT INTO konfigurasi (kunci, nilai) VALUES ('${KUNCI_KONFIG_ONGKIR.hargaMitraDropPoint}', '"true"')`,
    );
    expect(await r.hargaMitraDropPoint()).toBe(false); // string "true" bukan boolean → tetap mati
    await q(
      `UPDATE konfigurasi SET nilai = 'true' WHERE kunci = '${KUNCI_KONFIG_ONGKIR.hargaMitraDropPoint}'`,
    );
    expect(await r.hargaMitraDropPoint()).toBe(true);
  });
});
