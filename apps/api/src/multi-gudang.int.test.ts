// Tes integrasi T-078a lewat HTTP di atas PostgreSQL NYATA (spec T-077 §5.2.4): katalog dari DB + stempel versi,
// GUDANG_NONAKTIF, kunci zona/gudang vs sinkron lokasi (tes paralel tanpa deadlock).
// Rute grup + checkout + pesanan individu + katalog dirangkai seperti server.ts (mode local); sesi diganti header
// uji. Jalan bila DATABASE_URL_TEST diisi. SEMUA ANGKA & KOORDINAT FIKTIF.
import { randomBytes } from "node:crypto";
import {
  buatDb,
  buatPembacaSnapshotInventori,
  buatRepoCheckout,
  buatRepoGrup,
  buatRepoKatalog,
  buatRepoPesananIndividu,
  jalankanMigrasi,
  jalankanSeed,
  sinkronLokasi,
  tutupDb,
  type Db,
  type HasilSinkronLokasi,
} from "@nekat/db";
import { KONFIGURASI_HARGA_BAWAAN, sumberJarakGarisLurus } from "@nekat/domain";
import { bacaKonfigLokasi, type KonfigLokasi } from "@nekat/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buatApp } from "./app.js";
import { LayananCheckout } from "./checkout/layanan.js";
import { LayananGrup } from "./grup/layanan.js";
import { buatKonteksHargaSesi } from "./katalog/konteks-sesi.js";
import { LayananKatalog } from "./katalog/layanan.js";
import { LayananPesananIndividu } from "./pesanan-individu/layanan.js";

const URL_ADMIN = process.env["DATABASE_URL_TEST"];
const KUNCI_VERSI = "kunci-versi-uji-multi-gudang-" + "k".repeat(32);

interface Res {
  status: number;
  json: Record<string, unknown>;
}

/** Gudang & zona uji. g-a = PUSAT. Tiap tes paralel memakai zona/gudangnya sendiri. */
const GUDANG = ["g-a", "g-b", "g-12", "g-23", "g-24"] as const;
type Peta = Record<string, string>;
const PETA_AWAL: Peta = {
  "z-a": "g-a",
  "z-b": "g-b",
  "z-12": "g-a",
  "z-13": "g-a",
  "z-23": "g-23",
  "z-24": "g-24",
};
const LNG: Record<string, number> = {
  "z-a": 106.6,
  "z-b": 106.7,
  "z-12": 106.8,
  "z-13": 106.9,
  "z-23": 107.0,
  "z-24": 107.1,
};

function konfigLokasi(
  peta: Peta,
  o: { gudang?: readonly string[]; tanpaDp?: readonly string[] } = {},
): KonfigLokasi {
  const gudang = o.gudang ?? GUDANG;
  return bacaKonfigLokasi({
    versi: 1,
    uji: true,
    gudang: gudang.map((g, i) => ({
      kode: g,
      nama: `Gudang ${g}`,
      jenis: g === "g-a" ? "PUSAT" : "CABANG",
      lat: -6.3,
      lng: 106.6 + i * 0.1,
    })),
    zona: Object.entries(peta).map(([z, g]) => ({
      kode: z,
      namaKelurahan: `Kelurahan ${z}`,
      gudang: g,
      dropPoint: [
        { kode: `dp-${z}`, nama: `DP ${z}`, lat: -6.2, lng: LNG[z] ?? 106.6, radiusMeter: 2000 },
        ...(z === "z-13" && !(o.tanpaDp ?? []).includes("dp-z-13x")
          ? [
              {
                kode: "dp-z-13x",
                nama: "DP 13x",
                lat: -6.2,
                lng: (LNG[z] ?? 0) + 0.001,
                radiusMeter: 2000,
              },
            ]
          : []),
      ],
    })),
  });
}

describe.skipIf(!URL_ADMIN)("T-078a multi-gudang lewat HTTP (PostgreSQL nyata)", () => {
  let db: Db;
  let dbProsesLain: Db;
  let app: ReturnType<typeof buatApp>;
  const namaDb = `nekat_uji_mg_api_${randomBytes(4).toString("hex")}`;
  const id: Record<string, string> = {};
  const v = (k: string) => id[k] ?? "";
  let nomorHp = 81780000000;
  let nomorSlot = 0;
  let nKunci = 0;
  let peta: Peta = { ...PETA_AWAL };
  const q = async (s: string, p: unknown[] = []) =>
    (await db.$client.query<Record<string, unknown>>(s, p)).rows;
  const satu = async (s: string, p: unknown[] = []) => String((await q(s, p))[0]?.["id"]);

  const sinkron = (
    p: Peta,
    o: {
      paksa?: boolean;
      gudang?: readonly string[];
      tanpaDp?: readonly string[];
      pakai?: Db;
    } = {},
  ): Promise<HasilSinkronLokasi> =>
    sinkronLokasi(o.pakai ?? db, konfigLokasi(p, o), {
      izinkanUji: true,
      multiGudangAktif: true,
      paksa: o.paksa ?? false,
    });

  const minta = async (
    akun: string,
    method: "GET" | "POST" | "PUT",
    url: string,
    body?: Record<string, unknown>,
    aplikasi = app,
  ): Promise<Res> => {
    const r = await aplikasi.inject({
      method,
      url,
      headers: { "x-uji-akun": akun, cookie: "sesi=uji" },
      ...(body !== undefined ? { payload: body } : {}),
    });
    return { status: r.statusCode, json: r.body === "" ? {} : r.json<Record<string, unknown>>() };
  };

  const buatAkun = async () => {
    const a = await satu(
      `INSERT INTO akun (nomor_hp_e164, hp_hmac, hp_hmac_kunci_versi, hp_terverifikasi_pada)
       VALUES ($1, $2, 1, now()) RETURNING id`,
      [`+62${String(nomorHp++)}`, randomBytes(16)],
    );
    await q(
      `INSERT INTO persetujuan_legal (akun_id, dokumen_legal_id, disetujui_pada, kanal)
       SELECT $1, id, now(), 'PWA' FROM dokumen_legal`,
      [a],
    );
    return a;
  };

  const buatSlot = (zona: string) =>
    satu(
      `INSERT INTO slot_kirim (zona_id, tanggal, mulai, selesai, cut_off_pada)
       SELECT id, DATE '2099-01-02' + $2::int, '09:00', '23:00', '2099-01-01T00:00:00Z' FROM zona WHERE kode_konfig = $1
       RETURNING id`,
      [zona, nomorSlot++],
    );
  const tujuanDp = (zona: string, kode = `dp-${zona}`) => ({
    jenis: "DROP_POINT",
    dropPointKode: kode,
  });

  const buatGrup = async (zona: string, host?: string, slot?: string) => {
    const h = host ?? (await buatAkun());
    const s = slot ?? (await buatSlot(zona));
    const r = await minta(h, "POST", "/api/grup", { slotKirimId: s, tujuan: tujuanDp(zona) });
    return {
      r,
      host: h,
      slot: s,
      kode: (r.json["grup"] as { kode?: string } | undefined)?.kode ?? "",
    };
  };

  /** Host + 2 anggota mengisi keranjang & anggota Siap. */
  const grupSiap = async (zona: string) => {
    const g = await buatGrup(zona);
    expect(g.r.status).toBe(201);
    const anggota = [await buatAkun(), await buatAkun()];
    for (const a of anggota) {
      expect(
        (await minta(a, "POST", `/api/grup/${g.kode}/gabung`, { tujuan: tujuanDp(zona) })).status,
      ).toBe(200);
    }
    for (const a of [g.host, ...anggota]) {
      expect(
        (await minta(a, "PUT", `/api/grup/${g.kode}/keranjang/${v("sjA")}`, { qty: 2 })).status,
      ).toBe(200);
    }
    for (const a of anggota) {
      const pr = await minta(a, "GET", `/api/grup/${g.kode}/checkout`);
      const total = (pr.json["tagihanSaya"] as { totalRp: number }).totalRp;
      expect(
        (await minta(a, "PUT", `/api/grup/${g.kode}/siap`, { siap: true, totalDilihatRp: total }))
          .status,
      ).toBe(204);
    }
    return g;
  };
  const terbit = (host: string, kode: string) =>
    minta(host, "POST", `/api/grup/${kode}/tagihan`, { caraBayar: "SENDIRI", pakaiSaldo: false });

  const pesanIndividu = async (akun: string, zona: string, slot: string) => {
    const tujuan = { jenis: "DROP_POINT", dropPointId: v(`dp-${zona}`) };
    const baris = [{ satuanJualId: v("sjA"), qty: 1 }];
    const pr = await minta(akun, "POST", "/api/pesanan-individu/pratinjau", { baris, tujuan });
    const total = (pr.json["rincian"] as { totalRp: number } | undefined)?.totalRp ?? 0;
    return minta(akun, "POST", "/api/pesanan-individu", {
      baris,
      tujuan,
      slotId: slot,
      metode: "XENDIT",
      pakaiSaldo: false,
      totalDilihatRp: total,
      kunciIdempotensi: `uji-mg-${String(++nKunci)}-${randomBytes(3).toString("hex")}`,
    });
  };

  /** Backend DB uji yang sedang menunggu kunci baris/transaksi. */
  const tungguMenunggu = async (n: number) => {
    for (let i = 0; i < 400; i++) {
      const r = await q(
        `SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`,
      );
      if (Number(r[0]?.["n"]) >= n) return;
      await new Promise((ok) => setTimeout(ok, 25));
    }
    throw new Error(`tidak ada ${String(n)} backend menunggu kunci`);
  };

  /**
   * Daftar gudang config untuk sinkron: gudang aktif di DB + gudang yang dirujuk peta (+ PUSAT), tanpa `kecuali`.
   * Membuat tiap tes mandiri (tidak bergantung urutan tes lain yang melepas gudang).
   */
  const gudangUntuk = async (p: Peta, kecuali: readonly string[]) => {
    const aktif = new Set(
      (await q(`SELECT kode_konfig AS k FROM gudang WHERE aktif`)).map((x) => String(x["k"])),
    );
    return GUDANG.filter(
      (g) => !kecuali.includes(g) && (g === "g-a" || aktif.has(g) || Object.values(p).includes(g)),
    );
  };

  const gudangGrup = async (kode: string) =>
    String(
      (
        await q(
          `SELECT gd.kode_konfig AS g FROM grup x JOIN gudang gd ON gd.id = x.gudang_id WHERE x.kode_link = $1`,
          [kode],
        )
      )[0]?.["g"],
    );

  /** Kartu produk B di katalog zona (stok B hanya ada di g-b → penanda gudang snapshot). */
  const kartuB = async (akun: string, zona: string, aplikasi = app) => {
    const r = await minta(akun, "GET", `/api/katalog/produk?zona=${zona}`, undefined, aplikasi);
    const kartu = (
      r.json["produk"] as
        { id: string; tersedia: boolean; satuan: { harga: unknown } }[] | undefined
    )?.find((x) => x.id === v("produkB"));
    return { status: r.status, kartu };
  };

  /** Aplikasi utama: stempel dibaca tiap permintaan (cekVersiLokasiMs 0). TC-MG-027 memakai bawaan 5 dtk. */
  const buatKatalog = (o: { sekarang?: () => Date; cekVersiLokasiMs?: number } = {}) =>
    new LayananKatalog({
      cekVersiLokasiMs: o.cekVersiLokasiMs ?? 0,
      repo: buatRepoKatalog(db),
      snapshot: buatPembacaSnapshotInventori(db),
      sumber: "local",
      konfigurasiHarga: KONFIGURASI_HARGA_BAWAAN,
      maksUmurDataMenit: 15,
      cacheMs: 0,
      ...(o.sekarang ? { sekarang: o.sekarang } : {}),
    });

  const autentikasi = (req: { headers: Record<string, unknown> }) => {
    const h = req.headers["x-uji-akun"];
    return Promise.resolve(typeof h === "string" ? { akunId: h } : null);
  };

  function rangkaiApp(lokasi: KonfigLokasi, katalog: LayananKatalog) {
    const layananGrup = new LayananGrup({ repo: buatRepoGrup(db), katalog });
    const batas = {
      enumerasiPerAkunPerMenit: 100_000,
      enumerasiPerIpPerMenit: 100_000,
      permintaanPerAkunPerMenit: 100_000,
      permintaanPerIpPerMenit: 1_000_000,
      buatPerAkunPerJam: 100_000,
    };
    return buatApp({
      logger: false,
      lokasi,
      katalog,
      konteksHargaKatalog: buatKonteksHargaSesi({
        autentikasi,
        grupTunggal: (akunId) => layananGrup.grupTunggal(akunId),
      }),
      grup: { layanan: layananGrup, autentikasi, batas },
      checkout: {
        layanan: new LayananCheckout({
          repo: buatRepoCheckout(db, { sumberStok: "local", maksUmurDataMenit: 15 }),
          katalog,
          konfigurasiHarga: KONFIGURASI_HARGA_BAWAAN,
          lokasi,
          jarak: sumberJarakGarisLurus,
          kunciVersiHarga: KUNCI_VERSI,
          batasUsiaModalMenit: null,
          jedaUlangMs: 0,
        }),
        autentikasi,
        batas: { permintaanPerAkunPerMenit: 100_000, terbitPerAkunPerMenit: 100_000 },
      },
      pesananIndividu: {
        layanan: new LayananPesananIndividu({
          repo: buatRepoPesananIndividu(db, { sumberStok: "local", maksUmurDataMenit: 15 }),
          katalog,
          konfigurasiHarga: KONFIGURASI_HARGA_BAWAAN,
          lokasi,
          jarak: sumberJarakGarisLurus,
          kunciVersiHarga: KUNCI_VERSI,
          batasUsiaModalMenit: null,
          jedaUlangMs: 0,
        }),
        autentikasi,
        batas: { permintaanPerAkunPerMenit: 100_000, terbitPerAkunPerMenit: 100_000 },
      },
    });
  }

  beforeAll(async () => {
    const a = buatDb(URL_ADMIN ?? "");
    await a.$client.query(`CREATE DATABASE ${namaDb}`);
    await tutupDb(a);
    const u = new URL(URL_ADMIN ?? "");
    u.pathname = `/${namaDb}`;
    db = buatDb(u.toString());
    dbProsesLain = buatDb(u.toString());
    await jalankanMigrasi(db);
    await jalankanSeed(db);
    await sinkron(peta);
    for (const r of await q(`SELECT id, kode_konfig AS k FROM drop_point`)) {
      id[String(r["k"])] = String(r["id"]);
    }
    // Produk A: stok di semua gudang. Produk B: stok HANYA di g-b (penanda gudang snapshot katalog).
    const stokGudang: [string, readonly string[]][] = [
      ["A", GUDANG],
      ["B", ["g-b"]],
    ];
    for (const [k, gudangStok] of stokGudang) {
      id[`produk${k}`] = await satu(
        `INSERT INTO produk (kategori_id, nama, bebas_ppn) SELECT id, $1, true FROM kategori WHERE kode = 'gula' RETURNING id`,
        [`Produk Uji ${k}`],
      );
      id[`sku${k}`] = await satu(
        `INSERT INTO sku (produk_id, kode_sku, satuan_dasar) VALUES ($1, $2, 'pcs') RETURNING id`,
        [v(`produk${k}`), `MG-${k}`],
      );
      id[`sj${k}`] = await satu(
        `INSERT INTO satuan_jual (sku_id, jenis, isi_satuan_dasar, berat_gram, tayang)
         VALUES ($1, 'PCS_1', 1, 500, true) RETURNING id`,
        [v(`sku${k}`)],
      );
      await q(
        `INSERT INTO modal_satuan_jual (satuan_jual_id, modal_rp, sumber, data_pada, disinkron_pada)
         VALUES ($1, 1000, 'MANUAL', now(), now())`,
        [v(`sj${k}`)],
      );
      await q(
        `INSERT INTO harga_level (satuan_jual_id, level, mode, harga_jual_rp) VALUES
           ($1, 'SATUAN', 'RUPIAH', 1200), ($1, 'MITRA_GROSIR', 'RUPIAH', 1100)`,
        [v(`sj${k}`)],
      );
      for (const g of GUDANG) {
        await q(
          `INSERT INTO stok_lokasi (sku_id, gudang_id, tersedia, data_pada, disinkron_pada)
           SELECT $1, id, $3, now(), now() FROM gudang WHERE kode_konfig = $2`,
          [v(`sku${k}`), g, gudangStok.includes(g) ? 1_000_000 : 0],
        );
      }
    }
    for (const jenis of ["SYARAT_KETENTUAN", "KEBIJAKAN_PRIVASI"]) {
      await q(
        `INSERT INTO dokumen_legal (jenis, versi, hash_isi, berlaku_mulai)
         VALUES ($1, 'uji-1', $2, now() - interval '1 day')`,
        [jenis, randomBytes(8)],
      );
    }
    await q(`INSERT INTO konfigurasi (kunci, nilai) VALUES
      ('grup.minimum_belanja_rp', '5000'), ('invoice.ttl_menit', '60'),
      ('pembayaran.tenggang_detik', '0')`);
    app = rangkaiApp(konfigLokasi(peta), buatKatalog());
  }, 120_000);

  afterAll(async () => {
    await app.close();
    await tutupDb(dbProsesLain);
    await tutupDb(db);
    const a = buatDb(URL_ADMIN ?? "");
    await a.$client.query(`DROP DATABASE IF EXISTS ${namaDb} WITH (FORCE)`);
    await tutupDb(a);
  });

  it("TC-MG-042 (T-079): katalog zona A vs zona B → stok gudang masing-masing; harga identik (MG-I9)", async () => {
    const tamu = await buatAkun();
    const a = await kartuB(tamu, "z-a");
    const b = await kartuB(tamu, "z-b");
    expect([a.status, b.status]).toEqual([200, 200]);
    // Produk B hanya berstok di g-b (gudang zona z-b).
    expect(a.kartu?.tersedia).toBe(false);
    expect(b.kartu?.tersedia).toBe(true);
    expect(a.kartu?.satuan.harga).toEqual(b.kartu?.satuan.harga);
    const da = await minta(tamu, "GET", `/api/katalog/produk/${v("produkB")}?zona=z-a`);
    const db_ = await minta(tamu, "GET", `/api/katalog/produk/${v("produkB")}?zona=z-b`);
    expect([da.json["tersedia"], db_.json["tersedia"]]).toEqual([false, true]);
    const harga = (r: Res) =>
      (r.json["varian"] as { satuan: { harga: unknown }[] }[])[0]?.satuan[0]?.harga;
    expect(harga(da)).toEqual(harga(db_));
    expect(harga(db_)).toEqual(b.kartu?.satuan.harga);
  });

  it("TC-MG-014: berkas config diubah tanpa sinkron → katalog tetap memakai gudang DB; zona config yang belum ada di DB → 503", async () => {
    const tamu = await buatAkun();
    expect((await kartuB(tamu, "z-b")).kartu?.tersedia).toBe(true);
    expect((await kartuB(tamu, "z-a")).kartu?.tersedia).toBe(false);
    // Config proses API: z-a → g-b, ditambah zona baru (belum disinkron).
    const configBaru = konfigLokasi({ ...peta, "z-a": "g-b" });
    configBaru.zona.push({
      kode: "z-baru",
      namaKelurahan: "Kelurahan Baru",
      gudang: "g-a",
      dropPoint: [{ kode: "dp-baru", nama: "Baru", lat: -6.2, lng: 107.5, radiusMeter: 2000 }],
    });
    const lain = rangkaiApp(configBaru, buatKatalog());
    try {
      expect((await kartuB(tamu, "z-a", lain)).kartu?.tersedia).toBe(false);
      const baru = await minta(tamu, "GET", "/api/katalog/produk?zona=z-baru", undefined, lain);
      expect(baru.status).toBe(503);
      expect(baru.json["kode"]).toBe("KATALOG_BELUM_SIAP");
      // Zona tidak ada di config → tetap 400.
      expect(
        (await minta(tamu, "GET", "/api/katalog/produk?zona=z-tidak-ada", undefined, lain)).status,
      ).toBe(400);
    } finally {
      await lain.close();
    }
  });

  it("TC-MG-016: gudang nonaktif → buat/gabung/terbit/pesanan individu 409 GUDANG_NONAKTIF; grup yang sudah terbit tagihan tidak terdampak", async () => {
    const sudah = await grupSiap("z-b");
    expect((await terbit(sudah.host, sudah.kode)).status).toBe(201);
    const siap = await grupSiap("z-b");
    const buka = await buatGrup("z-b");
    const slotInd = await buatSlot("z-b");
    await q(`UPDATE gudang SET aktif = false WHERE kode_konfig = 'g-b'`);
    try {
      const pesan = "Gudang untuk pesanan ini sedang tidak menerima pesanan baru.";
      const b = await buatGrup("z-b");
      expect([b.r.status, b.r.json["kode"], b.r.json["pesan"]]).toEqual([
        409,
        "GUDANG_NONAKTIF",
        pesan,
      ]);
      const gb = await minta(await buatAkun(), "POST", `/api/grup/${buka.kode}/gabung`, {
        tujuan: tujuanDp("z-b"),
      });
      expect([gb.status, gb.json["kode"]]).toEqual([409, "GUDANG_NONAKTIF"]);
      const t = await terbit(siap.host, siap.kode);
      expect([t.status, t.json["kode"]]).toEqual([409, "GUDANG_NONAKTIF"]);
      const ind = await pesanIndividu(await buatAkun(), "z-b", slotInd);
      expect([ind.status, ind.json["kode"]]).toEqual([409, "GUDANG_NONAKTIF"]);
      // Ubah keranjang: mengurangi boleh, menambah ditolak.
      expect(
        (await minta(buka.host, "PUT", `/api/grup/${buka.kode}/keranjang/${v("sjA")}`, { qty: 1 }))
          .json["kode"],
      ).toBe("GUDANG_NONAKTIF");
      // Grup sudah terbit tagihan: penerbitan ulang idempoten tetap 200, tanpa tagihan baru.
      const ulang = await terbit(sudah.host, sudah.kode);
      expect(ulang.status).toBe(200);
    } finally {
      await q(`UPDATE gudang SET aktif = true WHERE kode_konfig = 'g-b'`);
    }
    expect((await terbit(siap.host, siap.kode)).status).toBe(201);
  });

  it("TC-MG-011 + TC-MG-015: zona pindah gudang → grup baru di gudang baru; sesi dengan grup lama → kartu & detail memakai gudang grup (harga kartu = detail)", async () => {
    const lama = await buatGrup("z-b");
    expect(lama.r.status).toBe(201);
    expect(await gudangGrup(lama.kode)).toBe("g-b");
    peta = { ...peta, "z-b": "g-a" };
    const h = await sinkron(peta, { paksa: true });
    expect(h.konflikPemakaian.join(" ")).toMatch(/zona z-b pindah gudang g-b → g-a/);
    // TC-MG-011: buat grup sesudah sinkron → gudang baru.
    const baru = await buatGrup("z-b");
    expect(baru.r.status).toBe(201);
    expect(await gudangGrup(baru.kode)).toBe("g-a");
    expect(await gudangGrup(lama.kode)).toBe("g-b");
    // TC-MG-015: tamu → gudang zona (g-a: B habis); host grup lama → gudang grup (g-b: B tersedia).
    const tamu = await buatAkun();
    expect((await kartuB(tamu, "z-b")).kartu?.tersedia).toBe(false);
    const k = await kartuB(lama.host, "z-b");
    expect(k.kartu?.tersedia).toBe(true);
    const d = await minta(lama.host, "GET", `/api/katalog/produk/${v("produkB")}?zona=z-b`);
    expect(d.status).toBe(200);
    expect(d.json["tersedia"]).toBe(true);
    const satuanDetail = (d.json["varian"] as { satuan: { harga: unknown }[] }[])[0]?.satuan[0]
      ?.harga;
    expect(satuanDetail).toEqual(k.kartu?.satuan.harga);
  });

  it("TC-MG-027: sinkron di 'proses' lain (koneksi terpisah) → API melayani pemetaan baru paling lama 5 dtk + 1 permintaan kemudian", async () => {
    let jam = Date.now();
    const katalog = buatKatalog({ sekarang: () => new Date(jam), cekVersiLokasiMs: 5_000 });
    // Mandiri: pastikan z-b → g-a lebih dulu (tidak bergantung TC-MG-011).
    if (peta["z-b"] !== "g-a") {
      peta = { ...peta, "z-b": "g-a" };
      await sinkron(peta, { paksa: true });
    }
    const lain = rangkaiApp(konfigLokasi(peta), katalog);
    try {
      const tamu = await buatAkun();
      expect((await kartuB(tamu, "z-b", lain)).kartu?.tersedia).toBe(false); // z-b → g-a
      peta = { ...peta, "z-b": "g-b" };
      await sinkron(peta, { paksa: true, pakai: dbProsesLain });
      // Masih dalam jendela cek stempel (cache dalam proses tidak bisa dibuang oleh proses CLI).
      jam += 4_000;
      expect((await kartuB(tamu, "z-b", lain)).kartu?.tersedia).toBe(false);
      jam += 1_001;
      expect((await kartuB(tamu, "z-b", lain)).kartu?.tersedia).toBe(true);
      // Stempel tidak berubah → pemetaan tidak dimuat ulang (hanya stempel yang dibaca).
      jam += 10_000;
      expect((await kartuB(tamu, "z-b", lain)).kartu?.tersedia).toBe(true);
    } finally {
      await lain.close();
    }
  });

  it("TC-MG-012: sinkron memindah zona vs buatGrup ×8 bersamaan → tanpa deadlock; grup yang commit sebelum sinkron terlihat (pemakaian), sesudahnya → gudang baru", async () => {
    const grupBelumFinal = Number(
      (
        await q(`SELECT count(*) AS n FROM grup WHERE status NOT IN ('GAGAL','BATAL','SELESAI')`)
      )[0]?.["n"],
    );
    const host = await Promise.all(Array.from({ length: 8 }, () => buatAkun()));
    const slot = await buatSlot("z-12");
    peta = { ...peta, "z-12": "g-12" };
    // Deterministik: transaksi samping memegang zona FOR SHARE (= buatGrup yang sedang berjalan) → sinkron pasti
    // menunggu di langkah kunci zona; 8 buatGrup diluncurkan saat sinkron menunggu, lalu pemegang dilepas.
    const samping = await db.$client.connect();
    let hs: PromiseSettledResult<HasilSinkronLokasi>;
    let hasil: PromiseSettledResult<Awaited<ReturnType<typeof buatGrup>>>[];
    try {
      await samping.query("BEGIN");
      await samping.query(`SELECT 1 FROM zona WHERE kode_konfig = 'z-12' FOR SHARE`);
      const janjiSinkron = sinkron(peta, { paksa: true, gudang: await gudangUntuk(peta, []) });
      await tungguMenunggu(1);
      const janjiGrup = host.map((h) => buatGrup("z-12", h, slot));
      await new Promise((ok) => setTimeout(ok, 200));
      await samping.query("COMMIT");
      [hs, ...hasil] = await Promise.allSettled([janjiSinkron, ...janjiGrup]);
    } finally {
      samping.release();
    }
    if (hs.status !== "fulfilled") throw hs.reason;
    const sync = hs.value;
    const dibuat = hasil.map((x) => (x.status === "fulfilled" ? x.value : null));
    expect(dibuat.every((x) => x !== null && x.r.status === 201)).toBe(true);
    const gudang = await Promise.all(dibuat.map((x) => gudangGrup(x?.kode ?? "")));
    const lama = gudang.filter((g) => g === "g-a").length;
    expect(lama + gudang.filter((g) => g === "g-12").length).toBe(8);
    // Setiap grup yang commit sebelum sinkron terlihat oleh sinkron (dibaca di bawah kunci).
    expect(sync.hitunganPemakaian.grupBelumFinal - grupBelumFinal).toBe(lama);
    if (lama > 0) expect(sync.konflikPemakaian.join(" ")).toMatch(/z-12.*grup belum final/);
    expect(await gudangGrup((await buatGrup("z-12")).kode)).toBe("g-12");
  }, 120_000);

  it("TC-MG-013: sinkron menghapus drop point vs buatGrup yang memilihnya → tanpa deadlock; dirujuk → nonaktif", async () => {
    const hostA = await buatAkun();
    const slot = await buatSlot("z-13");
    const [g, s] = await Promise.allSettled([
      minta(hostA, "POST", "/api/grup", {
        slotKirimId: slot,
        tujuan: tujuanDp("z-13", "dp-z-13x"),
      }),
      sinkron(peta, { paksa: true, tanpaDp: ["dp-z-13x"] }),
    ]);
    expect(s.status).toBe("fulfilled");
    expect(g.status).toBe("fulfilled");
    const r = (g as PromiseFulfilledResult<Res>).value;
    const p = (s as PromiseFulfilledResult<HasilSinkronLokasi>).value.perubahan.find(
      (x) => x.kode === "dp-z-13x",
    );
    if (r.status === 201) {
      // Grup commit lebih dulu → drop point dirujuk peserta → hanya dinonaktifkan.
      expect(p?.hasil).toBe("DINONAKTIFKAN");
    } else {
      // Sinkron lebih dulu → drop point sudah tidak aktif/terhapus → tujuan tidak valid.
      expect([r.status, r.json["kode"]]).toEqual([422, "TUJUAN_TIDAK_VALID"]);
      expect(p?.hasil).toBe("DIHAPUS");
    }
  });

  it("TC-MG-023: sinkron menonaktifkan gudang vs gabung & terbit tagihan ×8 → tanpa deadlock; tidak ada gabung/terbit yang commit sesudah sinkron dengan gudang nonaktif", async () => {
    const siap = await Promise.all(Array.from({ length: 4 }, () => grupSiap("z-23")));
    const buka = await Promise.all(Array.from({ length: 4 }, () => buatGrup("z-23")));
    const calon = await Promise.all(Array.from({ length: 4 }, () => buatAkun()));
    // Config: g-23 dilepas, zona z-23 dipindah ke g-a.
    const petaBaru = { ...peta, "z-23": "g-a" };
    const tanpa23 = await gudangUntuk(petaBaru, ["g-23"]);
    const hasil = await Promise.allSettled([
      ...siap.slice(0, 2).map((g) => terbit(g.host, g.kode)),
      ...buka
        .slice(0, 2)
        .map((g, i) =>
          minta(calon[i] ?? "", "POST", `/api/grup/${g.kode}/gabung`, { tujuan: tujuanDp("z-23") }),
        ),
      sinkron(petaBaru, { paksa: true, gudang: tanpa23 }),
      ...siap.slice(2).map((g) => terbit(g.host, g.kode)),
      ...buka.slice(2).map((g, i) =>
        minta(calon[i + 2] ?? "", "POST", `/api/grup/${g.kode}/gabung`, {
          tujuan: tujuanDp("z-23"),
        }),
      ),
    ]);
    const tolak = hasil.filter((h) => h.status === "rejected");
    expect(tolak.map((x) => String(x.reason))).toEqual([]);
    const http = hasil
      .map((h) => (h.status === "fulfilled" ? h.value : null))
      .filter((x): x is Res => x !== null && "status" in x && typeof x.status === "number");
    for (const r of http) {
      expect([200, 201, 409]).toContain(r.status);
      if (r.status === 409) expect(r.json["kode"]).toBe("GUDANG_NONAKTIF");
    }
    peta = petaBaru;
    expect(await q(`SELECT aktif FROM gudang WHERE kode_konfig = 'g-23'`)).toEqual([
      { aktif: false },
    ]);
    // Sesudah sinkron commit: semua gabung/terbit di gudang g-23 ditolak.
    for (const g of siap) {
      const t = await terbit(g.host, g.kode);
      expect([200, 409]).toContain(t.status); // 200 = sudah terbit sebelum sinkron (idempoten)
      if (t.status === 409) expect(t.json["kode"]).toBe("GUDANG_NONAKTIF");
    }
    const gb = await minta(await buatAkun(), "POST", `/api/grup/${buka[3]?.kode ?? ""}/gabung`, {
      tujuan: tujuanDp("z-23"),
    });
    expect([gb.status, gb.json["kode"]]).toEqual([409, "GUDANG_NONAKTIF"]);

    // Urutan deterministik (O1): transaksi pemegang gudang FOR NO KEY UPDATE (posisi sinkron) menahan gabung;
    // gudang dinonaktifkan lalu commit → gabung yang menunggu membaca aktif=false → 409, tanpa commit.
    await q(`UPDATE gudang SET aktif = true WHERE kode_konfig = 'g-23'`);
    const k = await db.$client.connect();
    try {
      await k.query("BEGIN");
      await k.query(`SELECT 1 FROM gudang WHERE kode_konfig = 'g-23' FOR NO KEY UPDATE`);
      const menunggu = minta(await buatAkun(), "POST", `/api/grup/${buka[3]?.kode ?? ""}/gabung`, {
        tujuan: tujuanDp("z-23"),
      });
      await new Promise((r) => setTimeout(r, 300));
      await k.query(`UPDATE gudang SET aktif = false WHERE kode_konfig = 'g-23'`);
      await k.query("COMMIT");
      const r = await menunggu;
      expect([r.status, r.json["kode"]]).toEqual([409, "GUDANG_NONAKTIF"]);
    } finally {
      k.release();
    }
  }, 120_000);

  it("TC-MG-024: sinkron (pindah zona + nonaktifkan gudang) vs pesanan individu ×8 → tanpa deadlock; gudang pesanan = gudang zona saat commit, reservasi = gudang pesanan", async () => {
    const slot = await buatSlot("z-24");
    // Deterministik (O1/S-07): transaksi samping memegang zona FOR NO KEY UPDATE (= sinkron) dan memindah zona ke
    // g-a; pesanan yang rencananya disusun dengan g-24 menunggu zona FOR SHARE, lalu membaca g-a → RencanaBasi →
    // disusun ulang → terbit di g-a. Lalu zona dikembalikan (data uji).
    const pindahZona = async (k: { query: (s: string) => Promise<unknown> }, g: string) => {
      await k.query(
        `UPDATE zona SET gudang_id = (SELECT id FROM gudang WHERE kode_konfig = '${g}') WHERE kode_konfig = 'z-24'`,
      );
      await k.query(
        `UPDATE drop_point SET gudang_id = (SELECT id FROM gudang WHERE kode_konfig = '${g}')
          WHERE zona_id = (SELECT id FROM zona WHERE kode_konfig = 'z-24')`,
      );
    };
    const samping = await db.$client.connect();
    try {
      await samping.query("BEGIN");
      await samping.query(`SELECT 1 FROM zona WHERE kode_konfig = 'z-24' FOR NO KEY UPDATE`);
      const janji = pesanIndividu(await buatAkun(), "z-24", slot);
      await tungguMenunggu(1);
      await pindahZona(samping, "g-a");
      await samping.query("COMMIT");
      const r = await janji;
      expect(r.status).toBe(201);
      expect(
        (
          await q(
            `SELECT gd.kode_konfig AS g FROM pesanan_individu pi JOIN gudang gd ON gd.id = pi.gudang_id
              WHERE pi.invoice_id = $1`,
            [(r.json["pesanan"] as { invoiceId: string }).invoiceId],
          )
        )[0]?.["g"],
      ).toBe("g-a");
      await samping.query("BEGIN");
      await pindahZona(samping, "g-24");
      await samping.query("COMMIT");
    } finally {
      samping.release();
    }

    const akun = await Promise.all(Array.from({ length: 8 }, () => buatAkun()));
    const petaBaru = { ...peta, "z-24": "g-a" };
    const tanpa24 = await gudangUntuk(petaBaru, ["g-24"]);
    const [awal, ...sisa] = akun;
    const hasil = await Promise.allSettled([
      pesanIndividu(awal ?? "", "z-24", slot),
      sinkron(petaBaru, { paksa: true, gudang: tanpa24 }),
      ...sisa.map((a) => pesanIndividu(a, "z-24", slot)),
    ]);
    const tolak = hasil.filter((h) => h.status === "rejected");
    expect(tolak.map((x) => String(x.reason))).toEqual([]);
    const http = hasil.flatMap((h, i) =>
      h.status === "fulfilled" && i !== 1 ? [h.value as Res] : [],
    );
    expect(http).toHaveLength(8);
    for (const r of http) expect(r.status).toBe(201);
    peta = petaBaru;
    // Konsisten: pesanan sesudah sinkron → g-a; reservasi selalu = gudang pesanan (trigger MG-I2).
    const baris = await q(
      `SELECT gd.kode_konfig AS g, bool_and(r.gudang_id = pi.gudang_id) AS cocok
         FROM pesanan_individu pi JOIN gudang gd ON gd.id = pi.gudang_id
         JOIN baris_invoice b ON b.invoice_id = pi.invoice_id JOIN reservasi_stok r ON r.baris_invoice_id = b.id
        WHERE pi.slot_kirim_id = $1 GROUP BY gd.kode_konfig`,
      [slot],
    );
    for (const b of baris) {
      expect(["g-a", "g-24"]).toContain(b["g"]);
      expect(b["cocok"]).toBe(true);
    }
    const sesudah = await pesanIndividu(await buatAkun(), "z-24", slot);
    expect(sesudah.status).toBe(201);
    expect(
      (
        await q(
          `SELECT gd.kode_konfig AS g FROM pesanan_individu pi JOIN gudang gd ON gd.id = pi.gudang_id
                 WHERE pi.invoice_id = $1`,
          [(sesudah.json["pesanan"] as { invoiceId: string }).invoiceId],
        )
      )[0]?.["g"],
    ).toBe("g-a");
  }, 120_000);
});
