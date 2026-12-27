// Tes integrasi T-022a: rute grup → LayananGrup → RepoGrup → PostgreSQL NYATA (+ LayananKatalog nyata).
// Jalan bila DATABASE_URL_TEST diisi. SEMUA DATA FIKTIF: angka rupiah = data uji (bukan harga/margin
// NEKAT), minimum belanja grup = nilai uji konfigurasi (bukan K-23).
import { randomBytes } from "node:crypto";
import {
  buatDb,
  buatPembacaSnapshotInventori,
  buatRepoAdminGrup,
  buatRepoGrup,
  buatRepoKatalog,
  jalankanMigrasi,
  jalankanSeed,
  type Db,
  tutupDb,
} from "@nekat/db";
import { KONFIGURASI_HARGA_BAWAAN, POLA_KODE_GRUP } from "@nekat/domain";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buatApp } from "../app.js";
import { LayananKatalog } from "../katalog/layanan.js";
import { LayananGrup } from "./layanan.js";
import type { BatasGrup } from "./rute.js";

const URL_ADMIN = process.env["DATABASE_URL_TEST"];

interface Res {
  status: number;
  json: Record<string, unknown>;
  teks: string;
}

describe.skipIf(!URL_ADMIN)("engine grup T-022a (PostgreSQL nyata)", () => {
  let db: Db;
  let urlDb = "";
  let app: ReturnType<typeof buatApp>;
  const namaDb = `nekat_uji_grup_${randomBytes(4).toString("hex")}`;
  const id: Record<string, string> = {};
  const v = (k: string) => id[k] ?? "";
  let nomorHp = 81500000000;

  const q = async (s: string) => (await db.$client.query<Record<string, unknown>>(s)).rows;
  const satu = async (s: string) => String((await q(s))[0]?.["id"]);
  const nilai = async (s: string) => (await q(s))[0]?.["v"];
  const sqlAdmin = async (s: string) => {
    const a = buatDb(URL_ADMIN ?? "");
    try {
      await a.$client.query(s);
    } finally {
      await tutupDb(a);
    }
  };

  const layananKatalog = () =>
    new LayananKatalog({
      repo: buatRepoKatalog(db),
      snapshot: buatPembacaSnapshotInventori(db),
      sumber: "local",
      konfigurasiHarga: KONFIGURASI_HARGA_BAWAAN,
      maksUmurDataMenit: 15,
      cacheMs: 0,
    });

  const buatAppUji = (
    o: { repoAcak?: (n: number) => Uint8Array; batas?: Partial<BatasGrup> } = {},
  ) =>
    buatApp({
      logger: false,
      grup: {
        layanan: new LayananGrup({
          repo: buatRepoGrup(db, o.repoAcak ? { acak: o.repoAcak } : {}),
          katalog: layananKatalog(),
        }),
        // Pengganti sesi T-016 HANYA untuk tes.
        autentikasi: (req) => {
          const h = req.headers["x-uji-akun"];
          return Promise.resolve(typeof h === "string" ? { akunId: h } : null);
        },
        batas: {
          enumerasiPerAkunPerMenit: 10_000,
          enumerasiPerIpPerMenit: 10_000,
          permintaanPerAkunPerMenit: 10_000,
          buatPerAkunPerJam: 10_000,
          ...o.batas,
        },
      },
    });

  const minta = async (
    akun: string | null,
    method: "GET" | "POST" | "PUT" | "DELETE",
    url: string,
    body?: unknown,
    a = app,
  ): Promise<Res> => {
    const r = await a.inject({
      method,
      url,
      headers: akun ? { "x-uji-akun": akun } : {},
      ...(body !== undefined ? { payload: body as Record<string, unknown> } : {}),
    });
    return { status: r.statusCode, json: r.json<Record<string, unknown>>(), teks: r.body };
  };

  const dp = (k = "dp1") => ({ jenis: "DROP_POINT", dropPointId: v(k) });
  const buatGrup = (akun: string, slot = "slot", tujuan: unknown = dp()) =>
    minta(akun, "POST", "/api/grup", { slotKirimId: v(slot), tujuan });
  const gabung = (akun: string, kode: string, tujuan: unknown = dp()) =>
    minta(akun, "POST", `/api/grup/${kode}/gabung`, { tujuan });
  const taruh = (akun: string, kode: string, sj: string, qty: number) =>
    minta(akun, "PUT", `/api/grup/${kode}/keranjang/${v(sj)}`, { qty });
  const kodeDari = (r: Res) => (r.json["grup"] as { kode: string }).kode;
  const grupDari = (r: Res) => r.json["grup"] as Record<string, unknown>;
  const syaratDari = (r: Res) => grupDari(r)["syarat"] as Record<string, unknown>;
  const barisDari = (r: Res) => (r.json["keranjang"] as { baris: Record<string, unknown>[] }).baris;

  /** Akun AKTIF + persetujuan S&K & Kebijakan Privasi versi berlaku. */
  const buatAkun = async (o: { nama?: string; setuju?: boolean } = {}) => {
    const a =
      await satu(`INSERT INTO akun (nomor_hp_e164, hp_hmac, hp_hmac_kunci_versi, hp_terverifikasi_pada, nama_panggilan)
      VALUES ('+62${String(nomorHp++)}', '\\x${randomBytes(16).toString("hex")}', 1, now(), ${o.nama ? `'${o.nama}'` : "NULL"}) RETURNING id`);
    if (o.setuju !== false) {
      await q(`INSERT INTO persetujuan_legal (akun_id, dokumen_legal_id, disetujui_pada, kanal)
        SELECT '${a}', id, now(), 'PWA' FROM dokumen_legal`);
    }
    return a;
  };

  beforeAll(async () => {
    await sqlAdmin(`CREATE DATABASE ${namaDb}`);
    const u = new URL(URL_ADMIN ?? "");
    u.pathname = `/${namaDb}`;
    urlDb = u.toString();
    db = buatDb(urlDb);
    await jalankanMigrasi(db);
    await jalankanSeed(db);

    id["g"] = await satu(
      "INSERT INTO gudang (kode_konfig, nama, jenis) VALUES ('g-grup', 'Pusat', 'PUSAT') RETURNING id",
    );
    for (const z of ["1", "2"]) {
      id[`zona${z}`] = await satu(`INSERT INTO zona (kode_konfig, nama_kelurahan, gudang_id)
        VALUES ('z-grup-${z}', 'Kelurahan Uji ${z}', '${v("g")}') RETURNING id`);
      id[`dp${z}`] = await satu(`INSERT INTO drop_point (kode_konfig, zona_id, gudang_id, nama)
        VALUES ('dp-grup-${z}', '${v(`zona${z}`)}', '${v("g")}', 'Drop Point Uji ${z}') RETURNING id`);
      await q(
        `UPDATE zona SET drop_point_pusat_id = '${v(`dp${z}`)}', aktif = true WHERE id = '${v(`zona${z}`)}'`,
      );
    }
    const slot = (zona: string, tgl: string, mulai: string, cutOff: string, status = "DIBUKA") =>
      satu(`INSERT INTO slot_kirim (zona_id, tanggal, mulai, selesai, cut_off_pada, status)
        VALUES ('${v(zona)}', '${tgl}', '${mulai}', '23:00', ${cutOff}, '${status}') RETURNING id`);
    id["slot"] = await slot("zona1", "2099-01-02", "09:00", "'2099-01-01T00:00:00Z'");
    id["slotB"] = await slot("zona1", "2099-01-02", "13:00", "'2099-01-01T00:00:00Z'");
    id["slotC"] = await slot("zona1", "2099-01-02", "15:00", "'2099-01-01T00:00:00Z'");
    id["slotTutup"] = await slot(
      "zona1",
      "2099-01-03",
      "09:00",
      "'2099-01-01T00:00:00Z'",
      "DITUTUP",
    );
    // Cut-off 30 menit lagi (< TTL uji 60 menit). Slot mulai besok WIB agar lolos CHECK cut-off < mulai.
    id["slotDekat"] = await slot("zona1", "2099-01-04", "09:00", "now() + interval '30 minutes'");
    await q(
      `UPDATE slot_kirim SET tanggal = (now() AT TIME ZONE 'Asia/Jakarta')::date + 2 WHERE id = '${v("slotDekat")}'`,
    );
    id["slotZona2"] = await slot("zona2", "2099-01-02", "09:00", "'2099-01-01T00:00:00Z'");

    // Produk fiktif: Satuan 1.200 / Belanja Bareng 1.100; sj2 tanpa Mitra Grosir (K-27); stok 0 = "habis".
    for (const [k, nama, stok, mitra] of [
      ["sj1", "Gula Uji", 100, true],
      ["sj2", "Teh Uji Tanpa Mitra", 100, false],
      ["sj3", "Kopi Rahasia Uji", 100, true],
      ["sjHabis", "Minyak Habis Uji", 0, true],
      ["sjMahal", "Barang Uji Harga Naik", 100, true],
    ] as const) {
      const p = await satu(`INSERT INTO produk (kategori_id, nama, bebas_ppn)
        SELECT id, '${nama}', true FROM kategori WHERE kode = 'gula' RETURNING id`);
      const s = await satu(
        `INSERT INTO sku (produk_id, kode_sku, satuan_dasar) VALUES ('${p}', 'GRUP-${k}', 'pcs') RETURNING id`,
      );
      id[k] = await satu(
        `INSERT INTO satuan_jual (sku_id, jenis, isi_satuan_dasar, berat_gram) VALUES ('${s}', 'PCS_1', 1, 500) RETURNING id`,
      );
      await q(`INSERT INTO modal_satuan_jual (satuan_jual_id, modal_rp, sumber, data_pada, disinkron_pada)
        VALUES ('${v(k)}', 1000, 'MANUAL', now(), now())`);
      await q(
        `INSERT INTO harga_level (satuan_jual_id, level, mode, harga_jual_rp) VALUES ('${v(k)}', 'SATUAN', 'RUPIAH', 1200)`,
      );
      if (mitra) {
        await q(
          `INSERT INTO harga_level (satuan_jual_id, level, mode, harga_jual_rp) VALUES ('${v(k)}', 'MITRA_GROSIR', 'RUPIAH', 1100)`,
        );
      }
      await q(`INSERT INTO stok_lokasi (sku_id, gudang_id, tersedia, data_pada, disinkron_pada)
        VALUES ('${s}', '${v("g")}', ${String(stok)}, now(), now())`);
    }

    // Dokumen legal uji (hash fiktif) + konfigurasi uji.
    for (const jenis of ["SYARAT_KETENTUAN", "KEBIJAKAN_PRIVASI"]) {
      await q(`INSERT INTO dokumen_legal (jenis, versi, hash_isi, berlaku_mulai)
        VALUES ('${jenis}', 'uji-1', '\\x${randomBytes(8).toString("hex")}', now() - interval '1 day')`);
    }
    await q(`INSERT INTO konfigurasi (kunci, nilai) VALUES
      ('grup.minimum_belanja_rp', '5000'), ('invoice.ttl_menit', '60')`);

    app = buatAppUji();
  });

  afterAll(async () => {
    await tutupDb(db);
    await sqlAdmin(`DROP DATABASE IF EXISTS ${namaDb} WITH (FORCE)`);
  });

  it("tanpa autentikasi (bawaan sampai T-016) semua rute 401", async () => {
    const tanpa = buatApp({ logger: false });
    for (const [m, u] of [
      ["POST", "/api/grup"],
      ["GET", "/api/grup/ABCDEF"],
      ["GET", "/api/grup/saya"],
      ["POST", "/api/grup/ABCDEF/gabung"],
      ["PUT", `/api/grup/ABCDEF/keranjang/${v("sj1")}`],
      ["DELETE", `/api/grup/ABCDEF/keranjang/${v("sj1")}`],
      ["POST", "/api/grup/ABCDEF/keluar"],
    ] as const) {
      const r = await minta("ignored", m, u, m === "GET" || m === "DELETE" ? undefined : {}, tanpa);
      expect(r.status, `${m} ${u}`).toBe(401);
    }
  });

  it("buat grup: 201, kode acak 6 karakter, host anggota tanpa barang, min akun disnapshot", async () => {
    const host = await buatAkun({ nama: "Siti" });
    const r = await buatGrup(host);
    expect(r.status).toBe(201);
    const kode = kodeDari(r);
    expect(kode).toMatch(POLA_KODE_GRUP);
    expect(grupDari(r)).toMatchObject({
      status: "DIBUKA",
      peranSaya: "HOST",
      pathLink: `/g/${kode}`,
    });
    expect(syaratDari(r)).toMatchObject({
      akunBerbarang: 0,
      minAkun: 3,
      kurangAkun: 3,
      minTotal: 5000,
      terpenuhi: false,
    });
    expect(r.json["anggota"]).toEqual([{ samaran: "S***", peran: "HOST", saya: true }]);
    expect(await nilai(`SELECT min_akun AS v FROM grup WHERE kode_link = '${kode}'`)).toBe(3);
    expect(r.teks).not.toContain(host);
  });

  it("U-03: maks 1 grup per akun per slot; slot lain boleh (F-16)", async () => {
    const a = await buatAkun();
    expect((await buatGrup(a)).status).toBe(201);
    const lagi = await buatGrup(a);
    expect(lagi.status).toBe(409);
    expect(lagi.json["kode"]).toBe("SUDAH_PUNYA_GRUP_DI_SLOT");
    expect((await buatGrup(a, "slotB")).status).toBe(201);
    // Gabung grup lain di slot yang sama juga ditolak.
    const b = await buatAkun();
    const kodeB = kodeDari(await buatGrup(b));
    expect((await gabung(a, kodeB)).json["kode"]).toBe("SUDAH_PUNYA_GRUP_DI_SLOT");
  });

  it("TC-GO-33: slot ditutup / terlalu dekat cut-off / tidak ada", async () => {
    const a = await buatAkun();
    expect((await buatGrup(a, "slotTutup")).json["kode"]).toBe("SLOT_DITUTUP");
    expect((await buatGrup(a, "slotDekat")).json["kode"]).toBe("SLOT_TERLALU_DEKAT_CUTOFF");
    const r = await minta(a, "POST", "/api/grup", {
      slotKirimId: "00000000-0000-7000-8000-000000000001",
      tujuan: dp(),
    });
    expect(r.status).toBe(404);
  });

  it("T-033c GET /api/grup/slot-kirim: hanya slot DIBUKA zona itu yang masih boleh buat grup; LG-01 buat via kode", async () => {
    const a = await buatAkun();
    const r = await minta(a, "GET", "/api/grup/slot-kirim?zona=z-grup-1");
    expect(r.status).toBe(200);
    const ids = (r.json["slot"] as { id: string }[]).map((s) => s.id);
    // Urut cut-off lalu tanggal + jam mulai; slot DITUTUP, terlalu dekat cut-off, dan zona lain tidak ada.
    expect(ids).toEqual([v("slot"), v("slotB"), v("slotC")]);
    expect(r.teks).not.toMatch(/zona|gudang|kapasitas|akun/i);
    const z2 = await minta(a, "GET", "/api/grup/slot-kirim?zona=z-grup-2");
    expect((z2.json["slot"] as { id: string }[]).map((s) => s.id)).toEqual([v("slotZona2")]);
    expect((await minta(a, "GET", "/api/grup/slot-kirim?zona=z-tidak-ada")).status).toBe(404);
    expect((await minta(null, "GET", "/api/grup/slot-kirim?zona=z-grup-1")).status).toBe(401);
    // Alur web: slot dari daftar + drop point pusat zona lewat kode (LG-01) → 201.
    const b = await buatAkun();
    const dibuat = await buatGrup(b, "slotC", { jenis: "DROP_POINT", dropPointKode: "dp-grup-1" });
    expect(dibuat.status).toBe(201);
  });

  it("zona: drop point zona lain → ZONA_BERBEDA (F-19); alamat tanpa zona → LUAR_ZONA; alamat akun lain → 422", async () => {
    const host = await buatAkun();
    const kode = kodeDari(await buatGrup(host));
    const luar = await buatAkun();
    const g = await gabung(luar, kode, dp("dp2"));
    expect(g.status).toBe(403);
    expect(g.json["kode"]).toBe("ZONA_BERBEDA");
    expect((await buatGrup(luar, "slot", dp("dp2"))).json["kode"]).toBe("ZONA_BERBEDA");
    // Zona sendiri tetap bisa membuat grup (tawaran "Buat grup di zonamu").
    expect((await buatGrup(luar, "slotZona2", dp("dp2"))).status).toBe(201);

    const alamatLuar = await satu(
      `INSERT INTO alamat (akun_id, label) VALUES ('${luar}', 'Rumah') RETURNING id`,
    );
    const r1 = await gabung(luar, kode, { jenis: "ALAMAT", alamatId: alamatLuar });
    expect(r1.status).toBe(403);
    expect(r1.json["kode"]).toBe("LUAR_ZONA");
    const lain = await buatAkun();
    const r2 = await gabung(lain, kode, { jenis: "ALAMAT", alamatId: alamatLuar });
    expect(r2.status).toBe(422);
    expect(r2.json["kode"]).toBe("TUJUAN_TIDAK_VALID");
    // Alamat milik sendiri di zona yang sama: AL-02 — ongkir minimum zona kosong → 422 ANTAR_RUMAH_TIDAK_TERSEDIA
    // (tanpa bergabung); setelah diisi pemilik (0 = tanpa batas bawah, data uji) → boleh.
    const alamatDalam = await satu(
      `INSERT INTO alamat (akun_id, zona_id, label) VALUES ('${lain}', '${v("zona1")}', 'Rumah') RETURNING id`,
    );
    const tanpaMin = await gabung(lain, kode, { jenis: "ALAMAT", alamatId: alamatDalam });
    expect(tanpaMin.status).toBe(422);
    expect(tanpaMin.json["kode"]).toBe("ANTAR_RUMAH_TIDAK_TERSEDIA");
    await q(`UPDATE zona SET ongkir_minimum_rp = 0 WHERE id = '${v("zona1")}'`);
    try {
      expect((await gabung(lain, kode, { jenis: "ALAMAT", alamatId: alamatDalam })).status).toBe(
        200,
      );
    } finally {
      await q(`UPDATE zona SET ongkir_minimum_rp = NULL WHERE id = '${v("zona1")}'`);
    }
  });

  it("TC-GO-48: S&K belum disetujui / akun dibekukan / body memuat akunId → ditolak", async () => {
    const host = await buatAkun();
    const kode = kodeDari(await buatGrup(host));
    const belum = await buatAkun({ setuju: false });
    expect((await gabung(belum, kode)).json["kode"]).toBe("BELUM_SETUJU_SK");
    expect((await buatGrup(belum)).json["kode"]).toBe("BELUM_SETUJU_SK");
    const beku = await buatAkun();
    await q(`UPDATE akun SET status = 'DIBEKUKAN', dibekukan_alasan = 'uji' WHERE id = '${beku}'`);
    expect((await gabung(beku, kode)).json["kode"]).toBe("AKUN_DIBEKUKAN");
    const r = await minta(host, "POST", `/api/grup/${kode}/gabung`, { tujuan: dp(), akunId: beku });
    expect(r.status).toBe(400);
    expect(
      Number(
        await nilai(
          `SELECT count(*) AS v FROM peserta_grup p JOIN grup g ON g.id = p.grup_id WHERE g.kode_link = '${kode}'`,
        ),
      ),
    ).toBe(1);
  });

  it("kode tidak ada / format salah → 404 tanpa info lain; huruf kecil diterima", async () => {
    const a = await buatAkun();
    expect((await minta(a, "GET", "/api/grup/ZZZZZZ")).status).toBe(404);
    expect((await minta(a, "GET", "/api/grup/AB0CD1")).status).toBe(404);
    const kode = kodeDari(await buatGrup(a));
    expect((await minta(a, "GET", `/api/grup/${kode.toLowerCase()}`)).status).toBe(200);
  });

  it("TC-GO-60: anti enumerasi: hanya hasil 404 yang dihitung; setelah batas → 429", async () => {
    const a2 = buatAppUji({ batas: { enumerasiPerAkunPerMenit: 3 } });
    const a = await buatAkun();
    const kode = kodeDari(await buatGrup(a));
    // Membuka grup yang ada berkali-kali tidak menghabiskan jatah enumerasi.
    for (let i = 0; i < 5; i++) {
      expect((await minta(a, "GET", `/api/grup/${kode}`, undefined, a2)).status).toBe(200);
    }
    const hasil: number[] = [];
    for (let i = 0; i < 4; i++)
      hasil.push((await minta(a, "GET", "/api/grup/ZZZZZZ", undefined, a2)).status);
    expect(hasil).toEqual([404, 404, 404, 429]);
    // Diblokir untuk semua rute ber-kode sampai jendela habis.
    const r = await minta(a, "GET", `/api/grup/${kode}`, undefined, a2);
    expect(r.status).toBe(429);
    expect(r.json["kode"]).toBe("TERLALU_SERING");
  });

  it("batas buat grup per akun & batas permintaan umum → 429", async () => {
    const a2 = buatAppUji({ batas: { buatPerAkunPerJam: 2 } });
    const a = await buatAkun();
    const s1 = await minta(a, "POST", "/api/grup", { slotKirimId: v("slot"), tujuan: dp() }, a2);
    const s2 = await minta(a, "POST", "/api/grup", { slotKirimId: v("slotB"), tujuan: dp() }, a2);
    const s3 = await minta(a, "POST", "/api/grup", { slotKirimId: v("slotC"), tujuan: dp() }, a2);
    expect([s1.status, s2.status, s3.status]).toEqual([201, 201, 429]);

    const a3 = buatAppUji({ batas: { permintaanPerAkunPerMenit: 2 } });
    const kode = kodeDari(s1);
    const st: number[] = [];
    for (let i = 0; i < 3; i++)
      st.push((await minta(a, "GET", `/api/grup/${kode}`, undefined, a3)).status);
    expect(st).toEqual([200, 200, 429]);
  });

  it("tabrakan kode → dicoba ulang; selalu tabrakan → 503 KODE_GAGAL_DIBUAT (M-10)", async () => {
    const tetap = () => Uint8Array.from([1, 2, 3, 4, 5, 6]);
    const a2 = buatAppUji({ repoAcak: tetap });
    const a = await buatAkun();
    const b = await buatAkun();
    expect(
      (await minta(a, "POST", "/api/grup", { slotKirimId: v("slot"), tujuan: dp() }, a2)).status,
    ).toBe(201);
    const r = await minta(b, "POST", "/api/grup", { slotKirimId: v("slot"), tujuan: dp() }, a2);
    expect(r.status).toBe(503);
    expect(r.json["kode"]).toBe("KODE_GAGAL_DIBUAT");
  });

  it("tambah barang: harga dari engine (satuan + info Belanja Bareng), PUT diulang idempoten", async () => {
    const host = await buatAkun();
    const kode = kodeDari(await buatGrup(host));
    const r1 = await taruh(host, kode, "sj1", 2);
    expect(r1.status).toBe(200);
    expect(syaratDari(r1)).toMatchObject({ akunBerbarang: 1, totalGrup: 2200, kurangRupiah: 2800 });
    expect(barisDari(r1)[0]).toMatchObject({
      satuanJualId: v("sj1"),
      qty: 2,
      namaProduk: "Gula Uji",
      bisaDitambah: true,
      harga: {
        hargaAktif: 1200,
        jenisHarga: "SATUAN",
        hargaGrup: 1100,
        hargaCoret: null,
        keteranganHarga: null,
        subtotal: 2400,
      },
    });
    expect(r1.json["qtyDiKeranjang"]).toEqual({ [v("sj1")]: 2 });
    const r2 = await taruh(host, kode, "sj1", 2);
    expect(r2.json).toEqual(r1.json);
    expect(
      await nilai(`SELECT count(*)::int AS v FROM item_keranjang i JOIN peserta_grup p ON p.keranjang_id = i.keranjang_id
        JOIN grup g ON g.id = p.grup_id WHERE g.kode_link = '${kode}'`),
    ).toBe(1);
    // Respons tidak memuat modal/margin.
    expect(r1.teks).not.toMatch(/modal|margin/i);
  });

  it("TC-GO-51: stok habis / produk tidak tayang / qty tidak valid / bukan anggota", async () => {
    const host = await buatAkun();
    const kode = kodeDari(await buatGrup(host));
    expect((await taruh(host, kode, "sjHabis", 1)).json["kode"]).toBe("STOK_TIDAK_TERSEDIA");
    const r = await minta(
      host,
      "PUT",
      `/api/grup/${kode}/keranjang/00000000-0000-7000-8000-000000000009`,
      { qty: 1 },
    );
    expect(r.json["kode"]).toBe("PRODUK_TIDAK_TAYANG");
    expect((await taruh(host, kode, "sj1", 0)).status).toBe(400);
    expect(
      (await minta(host, "PUT", `/api/grup/${kode}/keranjang/${v("sj1")}`, { qty: 1.5 })).status,
    ).toBe(400);
    const orangLain = await buatAkun();
    expect((await taruh(orangLain, kode, "sj1", 1)).status).toBe(404);
    expect((await minta(orangLain, "POST", `/api/grup/${kode}/keluar`)).status).toBe(404);
  });

  it("akun ke-3 memicu AKTIF; total ≥ minimum → Harga Belanja Bareng berlaku; hapus → kembali DIBUKA", async () => {
    const [h, a, b] = [await buatAkun(), await buatAkun(), await buatAkun()];
    const kode = kodeDari(await buatGrup(h));
    await gabung(a, kode);
    await gabung(b, kode);
    await taruh(h, kode, "sj1", 1);
    const r2 = await taruh(a, kode, "sj1", 1);
    expect(grupDari(r2)["status"]).toBe("DIBUKA");
    const r3 = await taruh(b, kode, "sj1", 1);
    expect(grupDari(r3)["status"]).toBe("AKTIF");
    expect(syaratDari(r3)).toMatchObject({
      akunBerbarang: 3,
      kurangAkun: 0,
      totalGrup: 3300,
      terpenuhi: false,
    });
    // ≥ 3 akun tetapi total < minimum → harga satuan (K-18) + perbandingan.
    expect(barisDari(r3)[0]?.["harga"]).toMatchObject({ hargaAktif: 1200, jenisHarga: "SATUAN" });
    expect((r3.json["keranjang"] as Record<string, unknown>)["perbandingan"]).toEqual({
      totalSendiri: 1200,
      totalGrup: 1100,
      hemat: 100,
    });
    const r4 = await taruh(b, kode, "sj1", 3);
    expect(syaratDari(r4)).toMatchObject({ totalGrup: 5500, kurangRupiah: 0, terpenuhi: true });
    expect(barisDari(r4)[0]?.["harga"]).toMatchObject({
      hargaAktif: 1100,
      jenisHarga: "GRUP",
      hargaCoret: 1200,
      hargaGrup: null,
      keteranganHarga: "GRUP_BERLAKU",
    });
    expect(
      await q(
        `SELECT status, akun_menambah_barang, total_belanja_rp, harga_grup_berlaku FROM grup WHERE kode_link = '${kode}'`,
      ),
    ).toEqual([
      {
        status: "AKTIF",
        akun_menambah_barang: 3,
        total_belanja_rp: "5500",
        harga_grup_berlaku: true,
      },
    ]);
    const r5 = await minta(a, "DELETE", `/api/grup/${kode}/keranjang/${v("sj1")}`);
    expect(r5.status).toBe(200);
    expect(grupDari(r5)["status"]).toBe("DIBUKA");
    expect(barisDari(r5)).toEqual([]);
    // Hapus diulang → idempoten.
    expect((await minta(a, "DELETE", `/api/grup/${kode}/keranjang/${v("sj1")}`)).status).toBe(200);
  });

  it("paralel: dua akun gabung bersamaan → keduanya masuk; satu akun dobel → satu menang", async () => {
    const h = await buatAkun();
    const kode = kodeDari(await buatGrup(h));
    const [a, b] = [await buatAkun(), await buatAkun()];
    const hasil = await Promise.all([gabung(a, kode), gabung(b, kode)]);
    expect(hasil.map((x) => x.status)).toEqual([200, 200]);
    const c = await buatAkun();
    const dobel = await Promise.all([gabung(c, kode), gabung(c, kode), gabung(c, kode)]);
    expect(dobel.map((x) => x.status).sort()).toEqual([200, 409, 409]);
    expect(
      await nilai(`SELECT count(*)::int AS v FROM peserta_grup p JOIN grup g ON g.id = p.grup_id
        WHERE g.kode_link = '${kode}' AND p.status = 'AKTIF'`),
    ).toBe(4);
  });

  it("paralel: satu akun gabung dua grup di slot yang sama bersamaan → hanya satu (U-03)", async () => {
    const k1 = kodeDari(await buatGrup(await buatAkun(), "slotC"));
    const k2 = kodeDari(await buatGrup(await buatAkun(), "slotC"));
    const a = await buatAkun();
    const hasil = await Promise.all([gabung(a, k1), gabung(a, k2)]);
    expect(hasil.map((x) => x.status).sort()).toEqual([200, 409]);
  });

  it("paralel: 3 akun menambah barang bersamaan → hitungan & status AKTIF konsisten", async () => {
    const [h, a, b] = [await buatAkun(), await buatAkun(), await buatAkun()];
    const kode = kodeDari(await buatGrup(h));
    await Promise.all([gabung(a, kode), gabung(b, kode)]);
    const hasil = await Promise.all([
      taruh(h, kode, "sj1", 2),
      taruh(a, kode, "sj1", 2),
      taruh(b, kode, "sj2", 1),
      taruh(a, kode, "sj2", 1),
    ]);
    expect(hasil.every((x) => x.status === 200)).toBe(true);
    expect(
      await q(
        `SELECT status, akun_menambah_barang, total_belanja_rp FROM grup WHERE kode_link = '${kode}'`,
      ),
    ).toEqual([
      { status: "AKTIF", akun_menambah_barang: 3, total_belanja_rp: String(4 * 1100 + 2 * 1200) },
    ]);
    // Syarat terpenuhi: sj1 harga grup, sj2 tanpa Mitra Grosir → harga satuan + keterangan (K-27).
    const ra = await minta(a, "GET", `/api/grup/${kode}`);
    expect(syaratDari(ra)["terpenuhi"]).toBe(true);
    // Urutan baris mengikuti waktu tambah (paralel → tidak tentu): cari per satuan jual.
    const hargaDari = (sj: string) =>
      barisDari(ra).find((x) => x["satuanJualId"] === v(sj))?.["harga"];
    expect(hargaDari("sj1")).toMatchObject({ hargaAktif: 1100, keteranganHarga: "GRUP_BERLAKU" });
    expect(hargaDari("sj2")).toMatchObject({
      hargaAktif: 1200,
      keteranganHarga: "GROSIR_TIDAK_TERSEDIA",
      hargaCoret: null,
    });
    // Respons terakhir yang diserialkan melihat 3 akun.
    expect(Math.max(...hasil.map((x) => syaratDari(x)["akunBerbarang"] as number))).toBe(3);
  });

  it("TC-GO-46: K-32: anggota hanya melihat keranjang sendiri; bukan anggota hanya ringkasan", async () => {
    const [h, a] = [await buatAkun({ nama: "Rina" }), await buatAkun({ nama: "Budi" })];
    const kode = kodeDari(await buatGrup(h));
    await gabung(a, kode);
    await taruh(h, kode, "sj3", 5);
    await taruh(a, kode, "sj1", 1);
    const r = await minta(a, "GET", `/api/grup/${kode}`);
    expect(r.status).toBe(200);
    expect(r.json["jenis"]).toBe("ANGGOTA");
    expect(barisDari(r).map((b) => b["satuanJualId"])).toEqual([v("sj1")]);
    expect(r.teks).not.toContain(v("sj3"));
    expect(r.teks).not.toContain("Kopi Rahasia Uji");
    expect(r.teks).not.toContain("Rina");
    expect(r.teks).not.toContain(h);
    expect(r.teks).not.toMatch(/\+62/);
    expect(r.json["anggota"]).toEqual([
      { samaran: "R***", peran: "HOST", saya: false },
      { samaran: "B***", peran: "ANGGOTA", saya: true },
    ]);
    // Host juga tidak melihat isi barang anggota (rincian hanya saat memilih bayar semua, T-033).
    const rh = await minta(h, "GET", `/api/grup/${kode}`);
    expect(barisDari(rh).map((b) => b["satuanJualId"])).toEqual([v("sj3")]);
    // Total grup agregat tetap sama untuk semua anggota.
    expect(syaratDari(rh)["totalGrup"]).toBe(syaratDari(r)["totalGrup"]);

    const luar = await buatAkun();
    const rl = await minta(luar, "GET", `/api/grup/${kode}`);
    expect(rl.json).toMatchObject({
      jenis: "BUKAN_ANGGOTA",
      grup: { kode, bisaGabung: true, akunBerbarang: 2, minAkun: 3 },
    });
    expect(rl.json["anggota"]).toBeUndefined();
    expect(rl.json["keranjang"]).toBeUndefined();
    expect(rl.teks).not.toContain(v("sj1"));
  });

  it("keluar: anggota keluar → syarat turun; host keluar → host pindah ke anggota paling awal (K-33)", async () => {
    const [h, a, b, c] = [await buatAkun(), await buatAkun(), await buatAkun(), await buatAkun()];
    const kode = kodeDari(await buatGrup(h));
    await gabung(a, kode);
    await gabung(b, kode);
    await gabung(c, kode);
    for (const x of [h, a, b]) await taruh(x, kode, "sj1", 1);
    expect(await nilai(`SELECT status AS v FROM grup WHERE kode_link = '${kode}'`)).toBe("AKTIF");

    const k1 = await minta(b, "POST", `/api/grup/${kode}/keluar`);
    expect(k1.json).toEqual({ keluar: true, hostDipindah: false, grupBatal: false });
    expect(await nilai(`SELECT status AS v FROM grup WHERE kode_link = '${kode}'`)).toBe("DIBUKA");
    expect((await minta(b, "GET", `/api/grup/${kode}`)).json["jenis"]).toBe("BUKAN_ANGGOTA");

    const k2 = await minta(h, "POST", `/api/grup/${kode}/keluar`);
    expect(k2.json).toEqual({ keluar: true, hostDipindah: true, grupBatal: false });
    expect(
      await nilai(`SELECT host_akun_id::text AS v FROM grup WHERE kode_link = '${kode}'`),
    ).toBe(a);
    expect(grupDari(await minta(a, "GET", `/api/grup/${kode}`))["peranSaya"]).toBe("HOST");

    // Ikut lagi setelah keluar (peserta & keranjang baru) selama grup masih mengumpulkan.
    const lagi = await gabung(b, kode);
    expect(lagi.status).toBe(200);
    expect(barisDari(lagi)).toEqual([]);
    expect(grupDari(lagi)["peranSaya"]).toBe("ANGGOTA");
  });

  it("host terakhir keluar → grup BATAL (tanpa dana)", async () => {
    const h = await buatAkun();
    const kode = kodeDari(await buatGrup(h));
    expect((await minta(h, "POST", `/api/grup/${kode}/keluar`)).json).toEqual({
      keluar: true,
      hostDipindah: false,
      grupBatal: true,
    });
    expect(await q(`SELECT status, alasan_status FROM grup WHERE kode_link = '${kode}'`)).toEqual([
      { status: "BATAL", alasan_status: "HOST_KELUAR_TANPA_ANGGOTA" },
    ]);
    // Slot bebas lagi untuk akun itu.
    expect((await buatGrup(h)).status).toBe(201);
    expect((await gabung(await buatAkun(), kode)).json["kode"]).toBe("GRUP_TUTUP");
  });

  it("GR-04: host keluar, anggota sisa semua akun beku → grup BATAL TIDAK_ADA_HOST_AKTIF; ada akun AKTIF → jadi host", async () => {
    const h = await buatAkun();
    const beku = await buatAkun();
    const kode = kodeDari(await buatGrup(h));
    expect((await gabung(beku, kode)).status).toBe(200);
    await q(`UPDATE akun SET status = 'DIBEKUKAN', dibekukan_alasan = 'uji' WHERE id = '${beku}'`);
    expect((await minta(h, "POST", `/api/grup/${kode}/keluar`)).json).toEqual({
      keluar: true,
      hostDipindah: false,
      grupBatal: true,
    });
    expect(await q(`SELECT status, alasan_status FROM grup WHERE kode_link = '${kode}'`)).toEqual([
      { status: "BATAL", alasan_status: "TIDAK_ADA_HOST_AKTIF" },
    ]);
    expect(
      await nilai(
        `SELECT p.status AS v FROM peserta_grup p JOIN grup g ON g.id = p.grup_id
          WHERE g.kode_link = '${kode}' AND p.akun_id = '${beku}'`,
      ),
    ).toBe("BATAL");
    expect(
      await nilai(
        `SELECT k.status AS v FROM keranjang k JOIN grup g ON g.id = k.grup_id
          WHERE g.kode_link = '${kode}' AND k.akun_id = '${beku}'`,
      ),
    ).toBe("DITINGGALKAN");
    expect(
      await nilai(
        `SELECT count(*)::int AS v FROM outbox o JOIN grup g ON g.id = o.grup_id WHERE g.kode_link = '${kode}'`,
      ),
    ).toBe(0);

    // Anggota beku bergabung lebih awal, anggota AKTIF lebih akhir → host pindah ke akun AKTIF.
    const h2 = await buatAkun();
    const beku2 = await buatAkun();
    const aktif = await buatAkun();
    const kode2 = kodeDari(await buatGrup(h2));
    expect((await gabung(beku2, kode2)).status).toBe(200);
    expect((await gabung(aktif, kode2)).status).toBe(200);
    await q(`UPDATE akun SET status = 'DIBEKUKAN', dibekukan_alasan = 'uji' WHERE id = '${beku2}'`);
    expect((await minta(h2, "POST", `/api/grup/${kode2}/keluar`)).json).toEqual({
      keluar: true,
      hostDipindah: true,
      grupBatal: false,
    });
    expect(
      await nilai(`SELECT host_akun_id::text AS v FROM grup WHERE kode_link = '${kode2}'`),
    ).toBe(aktif);
  });

  it("slot ditutup setelah gabung → ubah keranjang & gabung ditolak", async () => {
    const tmp = await satu(`INSERT INTO slot_kirim (zona_id, tanggal, mulai, selesai, cut_off_pada)
      VALUES ('${v("zona1")}', '2099-02-01', '09:00', '12:00', '2099-01-31T00:00:00Z') RETURNING id`);
    id["slotTmp"] = tmp;
    const h = await buatAkun();
    const kode = kodeDari(await buatGrup(h, "slotTmp"));
    await taruh(h, kode, "sj1", 1);
    await q(`UPDATE slot_kirim SET status = 'DITUTUP' WHERE id = '${tmp}'`);
    expect((await taruh(h, kode, "sj1", 2)).json["kode"]).toBe("SLOT_DITUTUP");
    expect((await gabung(await buatAkun(), kode)).json["kode"]).toBe("SLOT_DITUTUP");
    const k = await minta(h, "POST", `/api/grup/${kode}/keluar`);
    expect(k.status).toBe(409);
    expect(k.json["kode"]).toBe("SLOT_DITUTUP");
    expect(await nilai(`SELECT status AS v FROM peserta_grup WHERE akun_id = '${h}'`)).toBe(
      "AKTIF",
    );
    const rl = await minta(await buatAkun(), "GET", `/api/grup/${kode}`);
    expect((rl.json["grup"] as Record<string, unknown>)["bisaGabung"]).toBe(false);
  });

  it("TC-GO-43: K-22: setelah tagihan terbit keranjang & anggota terkunci", async () => {
    const [h, a] = [await buatAkun(), await buatAkun()];
    const kode = kodeDari(await buatGrup(h));
    await gabung(a, kode);
    await taruh(h, kode, "sj1", 1);
    await q(
      `UPDATE grup SET status = 'TAGIHAN_TERBIT', tagihan_diterbitkan_pada = now() WHERE kode_link = '${kode}'`,
    );
    expect((await taruh(h, kode, "sj1", 2)).json["kode"]).toBe("GRUP_TUTUP");
    expect((await minta(h, "DELETE", `/api/grup/${kode}/keranjang/${v("sj1")}`)).json["kode"]).toBe(
      "GRUP_TUTUP",
    );
    expect((await gabung(await buatAkun(), kode)).json["kode"]).toBe("GRUP_TUTUP");
    expect((await minta(a, "POST", `/api/grup/${kode}/keluar`)).json["kode"]).toBe("GRUP_TUTUP");
    const r = await minta(h, "GET", `/api/grup/${kode}`);
    expect(grupDari(r)).toMatchObject({ status: "TAGIHAN_TERBIT", tagihanTerbit: true });
  });

  it("akun dibekukan setelah gabung: tidak dihitung ke syarat dan tidak bisa menambah", async () => {
    const [h, a, b] = [await buatAkun(), await buatAkun(), await buatAkun()];
    const kode = kodeDari(await buatGrup(h));
    await gabung(a, kode);
    await gabung(b, kode);
    for (const x of [h, a, b]) await taruh(x, kode, "sj1", 1);
    await q(`UPDATE akun SET status = 'DIBEKUKAN', dibekukan_alasan = 'uji' WHERE id = '${b}'`);
    expect((await taruh(b, kode, "sj1", 2)).json["kode"]).toBe("AKUN_DIBEKUKAN");
    const r = await taruh(b, kode, "sj1", 0 + 1);
    expect(r.status).toBe(200);
    expect(syaratDari(r)["akunBerbarang"]).toBe(2);
    expect(grupDari(r)["status"]).toBe("DIBUKA");
  });

  it("K-33: host pengganti mengutamakan akun AKTIF (anggota paling awal dibekukan dilewati)", async () => {
    const [h, a, b] = [await buatAkun(), await buatAkun(), await buatAkun()];
    const kode = kodeDari(await buatGrup(h));
    await gabung(a, kode);
    await gabung(b, kode);
    await q(`UPDATE akun SET status = 'DIBEKUKAN', dibekukan_alasan = 'uji' WHERE id = '${a}'`);
    expect((await minta(h, "POST", `/api/grup/${kode}/keluar`)).json).toMatchObject({
      hostDipindah: true,
    });
    expect(
      await nilai(`SELECT host_akun_id::text AS v FROM grup WHERE kode_link = '${kode}'`),
    ).toBe(b);
  });

  const hargaMahal = () =>
    q(`UPDATE harga_level SET harga_jual_rp = CASE level WHEN 'SATUAN' THEN 9000000000000 ELSE 8000000000000 END
      WHERE satuan_jual_id = '${v("sjMahal")}'`);
  const hargaNormal = () =>
    q(`UPDATE harga_level SET harga_jual_rp = CASE level WHEN 'SATUAN' THEN 1200 ELSE 1100 END
      WHERE satuan_jual_id = '${v("sjMahal")}'`);

  it("qty di atas batas teknis → 422; subtotal melewati batas aman ditolak SEBELUM commit", async () => {
    const h = await buatAkun();
    const kode = kodeDari(await buatGrup(h));
    expect((await taruh(h, kode, "sj1", 1_000_001)).json["kode"]).toBe("QTY_TIDAK_VALID");
    // Harga uji sangat besar (fiktif) agar qty × harga > 2^53.
    await hargaMahal();
    try {
      const r = await taruh(h, kode, "sjMahal", 1_000_000);
      expect(r.status).toBe(422);
      expect(r.json["kode"]).toBe("QTY_TIDAK_VALID");
      expect(
        await nilai(
          `SELECT count(*)::int AS v FROM item_keranjang WHERE satuan_jual_id = '${v("sjMahal")}'`,
        ),
      ).toBe(0);
      expect((await minta(h, "GET", `/api/grup/${kode}`)).status).toBe(200);
    } finally {
      await hargaNormal();
    }
  });

  it("DoS overflow: qty raksasa lalu harga naik → baca/hapus/keluar/gabung tetap jalan (jenuh)", async () => {
    const [h, a, penyerang] = [await buatAkun(), await buatAkun(), await buatAkun()];
    const kode = kodeDari(await buatGrup(h));
    await gabung(a, kode);
    await gabung(penyerang, kode);
    await taruh(h, kode, "sj1", 1);
    await taruh(a, kode, "sj1", 2);
    await taruh(penyerang, kode, "sjMahal", 1);
    // Data di luar batas teknis disisipkan langsung (kolom integer PG), lalu harga dinaikkan.
    await q(`UPDATE item_keranjang SET qty = 2144521000 WHERE satuan_jual_id = '${v("sjMahal")}'
      AND keranjang_id = (SELECT keranjang_id FROM peserta_grup WHERE akun_id = '${penyerang}')`);
    await hargaMahal();
    try {
      const ga = await minta(a, "GET", `/api/grup/${kode}`);
      expect(ga.status).toBe(200);
      expect(syaratDari(ga)).toMatchObject({
        totalGrup: Number.MAX_SAFE_INTEGER,
        totalJenuh: true,
        kurangRupiah: 0,
      });
      // Penyerang sendiri pun bisa membaca (subtotal ditampilkan jenuh).
      const gp = await minta(penyerang, "GET", `/api/grup/${kode}`);
      expect(gp.status).toBe(200);
      expect(barisDari(gp)[0]?.["harga"]).toMatchObject({ subtotal: Number.MAX_SAFE_INTEGER });
      expect((await minta(await buatAkun(), "GET", `/api/grup/${kode}`)).status).toBe(200);
      expect((await minta(a, "DELETE", `/api/grup/${kode}/keranjang/${v("sj1")}`)).status).toBe(
        200,
      );
      expect((await taruh(h, kode, "sj1", 2)).status).toBe(200);
      expect((await gabung(await buatAkun(), kode)).status).toBe(200);
      expect((await minta(a, "POST", `/api/grup/${kode}/keluar`)).status).toBe(200);
      expect((await taruh(penyerang, kode, "sjMahal", 1)).status).toBe(200);
      expect((await minta(penyerang, "POST", `/api/grup/${kode}/keluar`)).status).toBe(200);
    } finally {
      await hargaNormal();
    }
  });

  it("lock_timeout (55P03): baris grup dikunci transaksi lain → 503 + Retry-After, lalu pulih", async () => {
    const h = await buatAkun();
    const kode = kodeDari(await buatGrup(h));
    const dbPendek = buatDb(urlDb, { lockTimeoutMs: 200 });
    const appPendek = buatApp({
      logger: false,
      grup: {
        layanan: new LayananGrup({ repo: buatRepoGrup(dbPendek), katalog: layananKatalog() }),
        autentikasi: (req) => {
          const x = req.headers["x-uji-akun"];
          return Promise.resolve(typeof x === "string" ? { akunId: x } : null);
        },
      },
    });
    const penahan = await db.$client.connect();
    try {
      await penahan.query("BEGIN");
      await penahan.query(`SELECT id FROM grup WHERE kode_link = '${kode}' FOR UPDATE`);
      const r = await minta(
        h,
        "PUT",
        `/api/grup/${kode}/keranjang/${v("sj1")}`,
        { qty: 1 },
        appPendek,
      );
      expect(r.status).toBe(503);
      expect(r.json["kode"]).toBe("GRUP_SIBUK");
      await penahan.query("ROLLBACK");
      const r2 = await minta(
        h,
        "PUT",
        `/api/grup/${kode}/keranjang/${v("sj1")}`,
        { qty: 1 },
        appPendek,
      );
      expect(r2.status).toBe(200);
    } finally {
      penahan.release();
      await appPendek.close();
      await tutupDb(dbPendek);
    }
  });
  it("T-027 GET /api/grup/saya: grup berjalan milik akun sesi, urut cut-off, tanpa PII (K-32)", async () => {
    const a = await buatAkun({ nama: "Rina" });
    const lain = await buatAkun({ nama: "Budi" });
    // Tanpa grup → kosong.
    expect((await minta(a, "GET", "/api/grup/saya")).json).toEqual({ grup: [] });

    // Grup host di slotB (cut-off lebih lambat), lalu gabung grup orang lain di slotC (cut-off lebih awal).
    await q(
      `UPDATE slot_kirim SET cut_off_pada = '2098-12-31T05:00:00Z' WHERE id = '${v("slotC")}'`,
    );
    const kodeHost = kodeDari(await buatGrup(a, "slotB"));
    const kodeLain = kodeDari(await buatGrup(lain, "slotC"));
    expect((await taruh(lain, kodeLain, "sj1", 2)).status).toBe(200);
    expect((await gabung(a, kodeLain)).status).toBe(200);
    expect((await taruh(a, kodeHost, "sj1", 1)).status).toBe(200);
    // Grup milik orang lain tempat `a` BUKAN anggota tidak ikut.
    const asing = kodeDari(await buatGrup(await buatAkun(), "slot"));

    const r = await minta(a, "GET", "/api/grup/saya");
    expect(r.status).toBe(200);
    const daftar = r.json["grup"] as Record<string, unknown>[];
    expect(daftar.map((g) => g["kode"])).toEqual([kodeLain, kodeHost]);
    expect(daftar[0]).toMatchObject({
      peranSaya: "ANGGOTA",
      pathLink: `/g/${kodeLain}`,
      status: "DIBUKA",
      tagihanTerbit: false,
      syarat: { akunBerbarang: 1, minAkun: 3, kurangAkun: 2, minTotal: 5000, terpenuhi: false },
    });
    expect(daftar[1]).toMatchObject({ peranSaya: "HOST", syarat: { akunBerbarang: 1 } });
    expect(Object.keys(daftar[0] ?? {}).sort()).toEqual(
      [
        "kode",
        "pathLink",
        "peranSaya",
        "slot",
        "status",
        "syarat",
        "tagihanTerbit",
        "zonaKode",
      ].sort(),
    );
    // T-064: kode zona grup (bukan data pribadi) untuk penyaring tujuan "+" di web.
    expect(typeof daftar[0]?.["zonaKode"]).toBe("string");
    for (const terlarang of [a, lain, asing, "Rina", "Budi", "samaran", "keranjang"]) {
      expect(r.teks).not.toContain(terlarang);
    }
    // Akun lain melihat grupnya sendiri saja.
    const rl = await minta(lain, "GET", "/api/grup/saya");
    expect((rl.json["grup"] as { kode: string }[]).map((g) => g.kode)).toEqual([kodeLain]);

    // Keluar sebagai anggota → hilang dari daftar. Host keluar tanpa anggota lain → grup BATAL (status
    // akhir, K-33) → juga hilang.
    expect((await minta(a, "POST", `/api/grup/${kodeLain}/keluar`)).status).toBe(200);
    const k = await minta(a, "POST", `/api/grup/${kodeHost}/keluar`);
    expect(k.json).toMatchObject({ grupBatal: true });
    expect((await minta(a, "GET", "/api/grup/saya")).json).toEqual({ grup: [] });
  });
  it("T-027 GET /api/grup/saya: 5 grup pasca cut-off/bertagihan tidak memakan batas → grup DIBUKA tetap tampil", async () => {
    const a = await buatAkun();
    // 6 slot baru zona1; cut-off 5 slot pertama LEBIH AWAL dari slot DIBUKA.
    const slotBaru: string[] = [];
    for (let i = 1; i <= 6; i++) {
      slotBaru.push(
        await satu(`INSERT INTO slot_kirim (zona_id, tanggal, mulai, selesai, cut_off_pada, status)
          VALUES ('${v("zona1")}', '2099-03-1${String(i)}', '07:00', '23:00',
                  '2099-01-0${String(i)}T00:00:00Z', 'DIBUKA') RETURNING id`),
      );
    }
    const kode: string[] = [];
    for (const s of slotBaru) {
      const r = await minta(a, "POST", "/api/grup", { slotKirimId: s, tujuan: dp() });
      expect(r.status).toBe(201);
      kode.push(kodeDari(r));
    }
    const set = (k: string | undefined, kolom: string) =>
      q(`UPDATE grup SET ${kolom} WHERE kode_link = '${k ?? ""}'`);
    await set(kode[0], "status = 'CUT_OFF'");
    await set(kode[1], "status = 'DIPROSES', tagihan_diterbitkan_pada = now()");
    await set(kode[2], "status = 'HARGA_TERKUNCI', tagihan_diterbitkan_pada = now()");
    await set(kode[3], "status = 'TAGIHAN_TERBIT', tagihan_diterbitkan_pada = now()");
    await set(kode[4], "status = 'DITAHAN', ditahan_pada = now(), alasan_status = 'uji'");

    const r = await minta(a, "GET", "/api/grup/saya");
    expect(r.status).toBe(200);
    expect((r.json["grup"] as { kode: string }[]).map((g) => g.kode)).toEqual([kode[5]]);
  });
  // ---------------------------------------------------------------------------------------------
  // O-09 (T-068): host memindah grup ke slot lain sebelum tagihan terbit
  // ---------------------------------------------------------------------------------------------

  let hariSlotO09 = 0;
  /** Slot baru zona1 (default cut-off 2099-01-01, mulai 2099-02-xx) agar tidak bentrok dengan tes lain. */
  const slotBaru = async (o: { kapasitas?: number; zona?: string } = {}) => {
    hariSlotO09 += 1;
    return satu(`INSERT INTO slot_kirim (zona_id, tanggal, mulai, selesai, cut_off_pada, kapasitas_gram)
      VALUES ('${v(o.zona ?? "zona1")}', DATE '2099-06-01' + ${String(hariSlotO09)}, '09:00', '23:00',
              '2099-01-01T00:00:00Z', ${o.kapasitas === undefined ? "NULL" : String(o.kapasitas)}) RETURNING id`);
  };
  const pindah = (akun: string, kode: string, slotId: string) =>
    minta(akun, "POST", `/api/grup/${kode}/pindah-slot`, { slotKirimId: slotId });
  /** Host + 2 anggota, semua berbarang (sj1 × 1, 500 g) dan Siap (kolom keranjang). */
  const grupTiga = async (slotId: string) => {
    id["tmpSlot"] = slotId;
    const [h, a, b] = [await buatAkun(), await buatAkun(), await buatAkun()];
    const kode = kodeDari(await buatGrup(h, "tmpSlot"));
    for (const x of [a, b]) expect((await gabung(x, kode)).status).toBe(200);
    for (const x of [h, a, b]) expect((await taruh(x, kode, "sj1", 1)).status).toBe(200);
    await q(`UPDATE keranjang SET siap_pada = now() WHERE grup_id =
      (SELECT id FROM grup WHERE kode_link = '${kode}')`);
    return { h, a, b, kode };
  };
  const slotGrup = (kode: string) =>
    nilai(`SELECT slot_kirim_id::text AS v FROM grup WHERE kode_link = '${kode}'`);

  it("O-09: host pindah slot → slot berubah, Siap dicabut, WA-16b ke anggota lain, audit; respons slot baru", async () => {
    const asal = await slotBaru();
    const tujuan = await slotBaru();
    const { h, a, b, kode } = await grupTiga(asal);
    const r = await pindah(h, kode, tujuan);
    expect(r.status).toBe(200);
    expect((grupDari(r)["slot"] as { id: string }).id).toBe(tujuan);
    expect(await slotGrup(kode)).toBe(tujuan);
    expect(
      await nilai(`SELECT count(*)::int AS v FROM keranjang k JOIN grup g ON g.id = k.grup_id
        WHERE g.kode_link = '${kode}' AND k.siap_pada IS NOT NULL`),
    ).toBe(0);
    const wa = await q(`SELECT o.payload->>'akunId' AS akun, o.payload->>'template' AS t
      FROM outbox o JOIN grup g ON g.id = o.grup_id WHERE g.kode_link = '${kode}' ORDER BY 1`);
    expect(wa.map((x) => x["akun"]).sort()).toEqual([a, b].sort());
    expect(new Set(wa.map((x) => x["t"]))).toEqual(new Set(["grup_slot_diubah_host"]));
    expect(
      await nilai(`SELECT count(*)::int AS v FROM log_audit l JOIN grup g ON g.id::text = l.ref_id
        WHERE g.kode_link = '${kode}' AND l.jenis = 'GRUP_PINDAH_SLOT_HOST'`),
    ).toBe(1);
    // Anggota tetap bisa mengubah keranjang di slot baru; slot lama bebas untuk anggota.
    expect((await taruh(a, kode, "sj1", 2)).status).toBe(200);
    expect((await gabung(await buatAkun(), kode)).status).toBe(200);
  });

  it("O-09: penolakan — bukan host 403, bukan anggota 404, slot sama, zona lain, slot tutup, terlalu dekat cut-off", async () => {
    const asal = await slotBaru();
    const tujuan = await slotBaru();
    const { h, a, kode } = await grupTiga(asal);
    const kodeGalat = async (akun: string, slot: string) =>
      (await pindah(akun, kode, slot)).json["kode"];
    expect((await pindah(a, kode, tujuan)).status).toBe(403);
    expect(await kodeGalat(a, tujuan)).toBe("BUKAN_HOST");
    expect((await pindah(await buatAkun(), kode, tujuan)).status).toBe(404);
    expect(await kodeGalat(h, asal)).toBe("SLOT_SAMA");
    expect(await kodeGalat(h, await slotBaru({ zona: "zona2" }))).toBe("ZONA_BERBEDA");
    expect(await kodeGalat(h, v("slotTutup"))).toBe("SLOT_DITUTUP");
    expect(await kodeGalat(h, v("slotDekat"))).toBe("SLOT_TERLALU_DEKAT_CUTOFF");
    expect((await pindah(h, kode, "00000000-0000-7000-8000-000000000000")).status).toBe(422);
    // Non-anggota tidak mengetahui apa pun tentang slot/status grup: 404 identik dengan kode tidak ada.
    const luar = await buatAkun();
    const r1 = await pindah(luar, kode, "00000000-0000-7000-8000-000000000000");
    const r2 = await pindah(luar, "ZZZZZZ", tujuan);
    expect([r1.status, r2.status]).toEqual([404, 404]);
    expect(r1.json).toEqual(r2.json);
    expect(await slotGrup(kode)).toBe(asal);
    // Tidak ada efek samping: Siap tetap, tanpa WA.
    expect(
      await nilai(`SELECT count(*)::int AS v FROM outbox o JOIN grup g ON g.id = o.grup_id
        WHERE g.kode_link = '${kode}'`),
    ).toBe(0);
  });

  it("O-09: U-03 per anggota (anggota punya grup lain di slot tujuan) & kapasitas CD-06 → 409 tanpa efek", async () => {
    const asal = await slotBaru();
    const tujuan = await slotBaru();
    const { h, a, kode } = await grupTiga(asal);
    id["tmpSlot"] = tujuan;
    expect((await buatGrup(a, "tmpSlot")).status).toBe(201);
    expect((await pindah(h, kode, tujuan)).json["kode"]).toBe("ANGGOTA_PUNYA_GRUP_DI_SLOT");
    // Kapasitas: 3 × 500 g = 1 500 g. Slot 1 000 g → penuh; slot 1 500 g → muat.
    expect((await pindah(h, kode, await slotBaru({ kapasitas: 1_000 }))).json["kode"]).toBe(
      "SLOT_PENUH",
    );
    expect(await slotGrup(kode)).toBe(asal);
    const muat = await slotBaru({ kapasitas: 1_500 });
    expect((await pindah(h, kode, muat)).status).toBe(200);
    expect(await slotGrup(kode)).toBe(muat);
  });

  it("O-09: setelah tagihan terbit → GRUP_TUTUP; pagar DB menolak pindah ke slot lewat cut-off / zona lain", async () => {
    const asal = await slotBaru();
    const tujuan = await slotBaru();
    const { h, kode } = await grupTiga(asal);
    await q(`UPDATE grup SET tagihan_diterbitkan_pada = now(), status = 'TAGIHAN_TERBIT'
      WHERE kode_link = '${kode}'`);
    expect((await pindah(h, kode, tujuan)).json["kode"]).toBe("GRUP_TUTUP");
    await expect(
      q(`UPDATE grup SET slot_kirim_id = '${tujuan}' WHERE kode_link = '${kode}'`),
    ).rejects.toThrow(/grup_pindah_slot/);

    const k2 = (await grupTiga(await slotBaru())).kode;
    const lewat =
      await satu(`INSERT INTO slot_kirim (zona_id, tanggal, mulai, selesai, cut_off_pada)
      VALUES ('${v("zona1")}', '2099-03-01', '09:00', '23:00', now() - interval '1 minute') RETURNING id`);
    await expect(
      q(`UPDATE grup SET slot_kirim_id = '${lewat}' WHERE kode_link = '${k2}'`),
    ).rejects.toThrow(/cut-off slot tujuan sudah lewat/);
    const z2 = await slotBaru({ zona: "zona2" });
    await expect(
      q(`UPDATE grup SET slot_kirim_id = '${z2}' WHERE kode_link = '${k2}'`),
    ).rejects.toThrow(/zona yang sama/);
  });

  it("O-09 konkuren: host pindah ↔ anggota membuat grup di slot tujuan → tepat satu berhasil (U-03 terjaga)", async () => {
    for (let putaran = 0; putaran < 6; putaran++) {
      const asal = await slotBaru();
      const tujuan = await slotBaru();
      const { h, a, kode } = await grupTiga(asal);
      id["tmpSlot"] = tujuan;
      const [rp, rb] = await Promise.all([pindah(h, kode, tujuan), buatGrup(a, "tmpSlot")]);
      const sukses = [rp.status === 200, rb.status === 201].filter(Boolean).length;
      expect(sukses, `putaran ${String(putaran)}: ${rp.teks} | ${rb.teks}`).toBe(1);
      if (rp.status !== 200) expect(rp.json["kode"]).toBe("ANGGOTA_PUNYA_GRUP_DI_SLOT");
      if (rb.status !== 201) expect(rb.json["kode"]).toBe("SUDAH_PUNYA_GRUP_DI_SLOT");
      expect(
        await nilai(`SELECT count(*)::int AS v FROM peserta_grup p JOIN grup g ON g.id = p.grup_id
          WHERE p.akun_id = '${a}' AND g.slot_kirim_id = '${tujuan}'
            AND p.status NOT IN ('DIKELUARKAN', 'BATAL', 'DIREFUND')
            AND g.status NOT IN ('BATAL', 'GAGAL', 'SELESAI')`),
      ).toBe(1);
    }
  });

  it("O-09 konkuren: host pindah ×4 paralel ke slot yang sama → grup di slot tujuan, WA tidak ganda", async () => {
    const asal = await slotBaru();
    const tujuan = await slotBaru();
    const { h, kode } = await grupTiga(asal);
    const hasil = await Promise.all(Array.from({ length: 4 }, () => pindah(h, kode, tujuan)));
    // Pertama memindah; sisanya (setelah kunci grup) melihat slot sama → SLOT_SAMA.
    expect(hasil.filter((x) => x.status === 200)).toHaveLength(1);
    for (const x of hasil.filter((y) => y.status !== 200)) expect(x.json["kode"]).toBe("SLOT_SAMA");
    expect(await slotGrup(kode)).toBe(tujuan);
    expect(
      await nilai(`SELECT count(*)::int AS v FROM outbox o JOIN grup g ON g.id = o.grup_id
        WHERE g.kode_link = '${kode}'`),
    ).toBe(2);
  });
  it("O-09 batas: maks 3 pindah per grup per hari (429 BATAS_PINDAH_SLOT); A→B→A tetap memberi WA tiap pindah", async () => {
    const asal = await slotBaru();
    const tujuan = await slotBaru();
    const { h, kode } = await grupTiga(asal);
    for (const s of [tujuan, asal, tujuan]) expect((await pindah(h, kode, s)).status).toBe(200);
    const ke4 = await pindah(h, kode, asal);
    expect(ke4.status).toBe(429);
    expect(ke4.json["kode"]).toBe("BATAS_PINDAH_SLOT");
    expect(await slotGrup(kode)).toBe(tujuan);
    // 2 anggota × 3 pemindahan (kunci WA memuat id audit, bukan hanya slot tujuan).
    expect(
      await nilai(`SELECT count(*)::int AS v FROM outbox o JOIN grup g ON g.id = o.grup_id
        WHERE g.kode_link = '${kode}' AND o.payload->>'template' = 'grup_slot_diubah_host'`),
    ).toBe(6);
  });

  it("O-09 batas laju per akun → 429 TERLALU_SERING", async () => {
    const a2 = buatAppUji({ batas: { pindahSlotPerAkunPerJam: 1 } });
    try {
      const { h, kode } = await grupTiga(await slotBaru());
      const tujuan = await slotBaru();
      expect(
        (await minta(h, "POST", `/api/grup/${kode}/pindah-slot`, { slotKirimId: tujuan }, a2))
          .status,
      ).toBe(200);
      const r = await minta(
        h,
        "POST",
        `/api/grup/${kode}/pindah-slot`,
        { slotKirimId: tujuan },
        a2,
      );
      expect(r.status).toBe(429);
      expect(r.json["kode"]).toBe("TERLALU_SERING");
    } finally {
      await a2.close();
    }
  });

  it("O-09 ↔ admin membatalkan slot tujuan: status slot dibaca ulang di bawah kunci (SLOT_DITUTUP), tanpa grup di slot batal", async () => {
    // Urutan 1 (deterministik): admin memegang slot tujuan FOR UPDATE dan menandainya DIBATALKAN; pindah menunggu
    // kunci itu lalu membaca status terbaru.
    const asal = await slotBaru();
    const tujuan = await slotBaru();
    const { h, kode } = await grupTiga(asal);
    const c = await db.$client.connect();
    try {
      await c.query("BEGIN");
      await c.query(`SELECT id FROM slot_kirim WHERE id = $1 FOR UPDATE`, [tujuan]);
      await c.query(`UPDATE slot_kirim SET status = 'DIBATALKAN' WHERE id = $1`, [tujuan]);
      const janji = pindah(h, kode, tujuan);
      await new Promise((r) => setTimeout(r, 300));
      await c.query("COMMIT");
      const r = await janji;
      expect(r.json["kode"]).toBe("SLOT_DITUTUP");
      expect(await slotGrup(kode)).toBe(asal);
    } finally {
      c.release();
    }

    // Urutan acak: pindah host vs F-21 (batalkanSlot slot tujuan → slot C). Invarian: grup tidak pernah berada di
    // slot DIBATALKAN; F-21 yang kalah balapan → KONFLIK/DITOLAK (grup pengumpulan, O-10 belum diizinkan).
    const adminId = await satu(
      `INSERT INTO admin (nama, nomor_hp_e164) VALUES ('Admin Uji O-09', '+62812999${String(90000 + Math.floor(Math.random() * 9999))}') RETURNING id`,
    );
    const repoAdmin = buatRepoAdminGrup(db);
    for (let putaran = 0; putaran < 6; putaran++) {
      const a1 = await slotBaru();
      const b1 = await slotBaru();
      const c1 = await slotBaru();
      const g = await grupTiga(a1);
      const versi = String(
        await nilai(
          `SELECT (extract(epoch from diubah_pada) * 1000000)::bigint::text AS v FROM slot_kirim WHERE id = '${b1}'`,
        ),
      );
      const [rp, rb] = await Promise.allSettled([
        pindah(g.h, g.kode, b1),
        repoAdmin.batalkanSlot({
          slotId: b1,
          slotTujuanId: c1,
          versiSebelum: versi,
          abaikanKapasitas: false,
          log: { adminId, izinKode: "slot.batalkan", ipHmac: null, alasan: "uji balapan O-09" },
          sekarang: new Date(),
        }),
      ]);
      const slotNow = String(await slotGrup(g.kode));
      const statusSlot = await nilai(`SELECT status AS v FROM slot_kirim WHERE id = '${slotNow}'`);
      expect(statusSlot, `putaran ${String(putaran)}`).toBe("DIBUKA");
      const pindahOk = rp.status === "fulfilled" && rp.value.status === 200;
      const batalOk = rb.status === "fulfilled";
      expect(pindahOk && batalOk, `putaran ${String(putaran)}`).toBe(false);
      if (batalOk) expect(slotNow).toBe(a1);
      if (pindahOk) expect(slotNow).toBe(b1);
    }
  });

  it("pagar DB F-21: slot pengganti dengan cut-off lewat ditolak trigger (BT-02 berlapis)", async () => {
    const { kode } = await grupTiga(await slotBaru());
    const lewat =
      await satu(`INSERT INTO slot_kirim (zona_id, tanggal, mulai, selesai, cut_off_pada)
      VALUES ('${v("zona1")}', '2098-12-31', '09:00', '23:00', now() - interval '1 minute') RETURNING id`);
    // Bentuk F-21: slot asal DIBATALKAN, grup HARGA_TERKUNCI (status diatur langsung hanya untuk menguji pagar).
    await q(`UPDATE slot_kirim SET status = 'DIBATALKAN'
      WHERE id = (SELECT slot_kirim_id FROM grup WHERE kode_link = '${kode}')`);
    await q(`ALTER TABLE grup DISABLE TRIGGER USER`);
    try {
      await q(`UPDATE grup SET status = 'HARGA_TERKUNCI', tagihan_diterbitkan_pada = now()
        WHERE kode_link = '${kode}'`);
    } finally {
      await q(`ALTER TABLE grup ENABLE TRIGGER USER`);
    }
    await expect(
      q(`UPDATE grup SET slot_kirim_id = '${lewat}' WHERE kode_link = '${kode}'`),
    ).rejects.toThrow(/cut-off slot tujuan sudah lewat \(F-21/);
  });
});
