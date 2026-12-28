// Tes integrasi J-04 terbit otomatis (T-069) terhadap PostgreSQL 16 NYATA: repo J-04 + LayananCheckout (use case
// tombol host) + repo grup/checkout/cut-off. Jam uji palsu (2031) agar jendela tiap tes terpisah.
// Jalan bila DATABASE_URL_TEST diisi. SEMUA ANGKA FIKTIF (harga/modal/tarif/TTL = data uji, bukan angka NEKAT).
import { randomBytes } from "node:crypto";
import {
  buatDb,
  buatPembacaSnapshotInventori,
  buatRepoCheckout,
  buatRepoCutoff,
  buatRepoGrup,
  buatRepoKatalog,
  buatRepoTerbitOtomatis,
  jalankanMigrasi,
  jalankanSeed,
  LayananCheckout,
  LayananKatalog,
  SUMBER_KUOTASI_TARIF,
  tutupDb,
  type Db,
} from "@nekat/db";
import {
  bacaKonfigurasiGrup,
  GalatCheckout,
  GalatGrup,
  KONFIGURASI_HARGA_BAWAAN,
  sumberJarakGarisLurus,
} from "@nekat/domain";
import type { KonfigLokasi } from "@nekat/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { jalankanTerbitOtomatis, type PeristiwaTerbitOtomatis } from "./job.js";

const URL_ADMIN = process.env["DATABASE_URL_TEST"];
const hex = (n = 4) => randomBytes(n).toString("hex");
const MENIT = 60_000;
const KUNCI_VERSI = "kunci-versi-uji-" + "k".repeat(32);

async function sqlAdmin(s: string) {
  const a = buatDb(URL_ADMIN ?? "");
  a.$client.on("error", () => undefined);
  try {
    await a.$client.query(s);
  } finally {
    await a.$client.end();
  }
}

interface SpekPeserta {
  readonly host?: boolean;
  readonly siap?: boolean;
  readonly berbarang?: boolean;
  readonly antar?: boolean;
  /** CK-12: Siap dicabut oleh peserta indeks ini ("admin" = penyebab ADMIN, "sendiri" = SENDIRI). */
  readonly dicabutOleh?: number | "admin" | "sendiri";
  readonly dicabutMenitSebelumBatas?: number;
  readonly pilihan?: "LANJUT_SATUAN" | "BATAL_KE_SALDO";
  readonly pakaiSaldo?: boolean;
}

describe.skipIf(!URL_ADMIN)("T-069 J-04 terbit otomatis (PostgreSQL nyata)", () => {
  let db: Db;
  const namaDb = `nekat_uji_j04_${hex()}`;
  const id: Record<string, string> = {};
  const v = (k: string) => id[k] ?? "";
  let nomorHp = 81900000000;
  let nomorKode = 0;
  let nomorSlot = 0;
  let lokasi: KonfigLokasi;
  let katalog: LayananKatalog;
  /** Jam uji (dipakai job, layanan, repo). */
  let jam = new Date("2031-03-01T00:00:00Z");
  const sekarang = () => jam;
  /** Tiap tes memakai cut-off 6 jam setelah tes sebelumnya (jendela J-04 tidak bertumpuk). */
  let urut = 0;
  const cutOffBaru = () => new Date(Date.parse("2031-03-01T00:00:00Z") + ++urut * 6 * 3_600_000);

  const q = async (s: string, p: unknown[] = []) =>
    (await db.$client.query<Record<string, unknown>>(s, p)).rows;
  const satu = async (s: string, p: unknown[] = []) => String((await q(s, p))[0]?.["id"]);
  const angka = async (s: string, p: unknown[] = []) => Number((await q(s, p))[0]?.["v"] ?? 0);

  const layananDengan = (jamFn: () => Date) =>
    new LayananCheckout({
      repo: buatRepoCheckout(db, { sumberStok: "local", maksUmurDataMenit: 15 }),
      katalog,
      konfigurasiHarga: KONFIGURASI_HARGA_BAWAAN,
      lokasi,
      jarak: sumberJarakGarisLurus,
      kunciVersiHarga: KUNCI_VERSI,
      batasUsiaModalMenit: null,
      sekarang: jamFn,
      jedaUlangMs: 0,
    });

  const jalankan = (o: { pemegang?: string; catat?: PeristiwaTerbitOtomatis[] } = {}) => {
    const layanan = layananDengan(sekarang);
    return jalankanTerbitOtomatis({
      repo: buatRepoTerbitOtomatis(db),
      terbitkan: (g, p) => layanan.terbitkanOtomatis(g, p),
      pemegang: o.pemegang ?? `uji-${hex()}`,
      sekarang,
      jedaMs: () => 0,
      ...(o.catat ? { catat: (p: PeristiwaTerbitOtomatis) => o.catat?.push(p) } : {}),
    });
  };

  const buatAkun = () =>
    satu(
      `INSERT INTO akun (nomor_hp_e164, hp_hmac, hp_hmac_kunci_versi, hp_terverifikasi_pada, nama_panggilan)
       VALUES ($1, $2, 1, now(), 'Uji') RETURNING id`,
      [`+62${String(nomorHp++)}`, randomBytes(16)],
    );

  const kodeLink = () => {
    const abjad = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let n = 5000 + nomorKode++;
    let s = "";
    for (let i = 0; i < 6; i++) {
      s += abjad[n % abjad.length] ?? "A";
      n = Math.floor(n / abjad.length);
    }
    return s;
  };

  const buatSlot = async (cutOff: Date) => {
    const tanggal = new Date(cutOff.getTime() + 86_400_000 * (1 + nomorSlot++ * 0));
    return satu(
      `INSERT INTO slot_kirim (zona_id, tanggal, mulai, selesai, cut_off_pada)
       VALUES ($1, $2::date, $3::time, '23:30', $4) RETURNING id`,
      [
        v("zona"),
        tanggal.toISOString().slice(0, 10),
        `${String(10 + (nomorSlot % 12)).padStart(2, "0")}:${String(nomorSlot % 60).padStart(2, "0")}`,
        cutOff,
      ],
    );
  };

  /** Grup langsung lewat SQL (data uji). Batas = cut-off − 60 menit (TTL uji). */
  const grupUji = async (spek: readonly SpekPeserta[], cutOff = cutOffBaru()) => {
    const slot = await buatSlot(cutOff);
    const akun: string[] = [];
    while (akun.length < spek.length) akun.push(await buatAkun());
    const iHost = Math.max(
      0,
      spek.findIndex((s) => s.host === true),
    );
    const kode = kodeLink();
    const grupId = await satu(
      `INSERT INTO grup (kode_link, host_akun_id, zona_id, slot_kirim_id, gudang_id, status)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [
        kode,
        akun[iHost],
        v("zona"),
        slot,
        v("g"),
        spek.filter((s) => s.berbarang !== false).length >= 3 ? "AKTIF" : "DIBUKA",
      ],
    );
    const batas = new Date(cutOff.getTime() - 60 * MENIT);
    const peserta: string[] = [];
    const keranjang: string[] = [];
    for (const [i, s] of spek.entries()) {
      const k = await satu(
        `INSERT INTO keranjang (akun_id, grup_id, status, siap_pada, pakai_saldo, siap_total_rp)
         VALUES ($1, $2, 'DIPAKAI_GRUP', $3, $4, $5) RETURNING id`,
        [
          akun[i],
          grupId,
          s.siap === false ? null : new Date(batas.getTime() - 30 * MENIT),
          s.siap !== false && (s.pakaiSaldo ?? false),
          s.siap === false ? null : 2_200,
        ],
      );
      keranjang.push(k);
      if (s.siap === false && s.dicabutOleh !== undefined) {
        const pada = new Date(batas.getTime() - (s.dicabutMenitSebelumBatas ?? 2) * MENIT);
        const oleh =
          s.dicabutOleh === "admin"
            ? null
            : s.dicabutOleh === "sendiri"
              ? akun[i]
              : akun[s.dicabutOleh];
        const penyebab =
          s.dicabutOleh === "admin"
            ? "ADMIN"
            : s.dicabutOleh === "sendiri"
              ? "SENDIRI"
              : "KERANJANG";
        await q(
          `UPDATE keranjang SET siap_dicabut_pada = $2, siap_dicabut_penyebab = $3, siap_dicabut_oleh_akun_id = $4
            WHERE id = $1`,
          [k, pada, penyebab, oleh],
        );
      }
      const alamat = s.antar
        ? await satu(
            `INSERT INTO alamat (akun_id, zona_id, label, alamat_teks, lat, lng)
             VALUES ($1, $2, 'Rumah', 'Jalan Palsu', -6.2010, 106.8010) RETURNING id`,
            [akun[i], v("zona")],
          )
        : null;
      peserta.push(
        await satu(
          `INSERT INTO peserta_grup (grup_id, akun_id, keranjang_id, peran, cara_kirim, drop_point_id, alamat_id,
             pilihan_saat_gagal, bergabung_pada)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
          [
            grupId,
            akun[i],
            k,
            i === iHost ? "HOST" : "ANGGOTA",
            s.antar ? "ANTAR_RUMAH" : "DROP_POINT",
            s.antar ? null : v("dp"),
            alamat,
            s.pilihan ?? "BELUM_MEMILIH",
            new Date(Date.parse("2031-01-01T00:00:00Z") + i * 1000 + urut * 100_000),
          ],
        ),
      );
      if (s.berbarang !== false) {
        await q(
          `INSERT INTO item_keranjang (keranjang_id, satuan_jual_id, qty) VALUES ($1, $2, 2)`,
          [k, v("sj")],
        );
      }
    }
    return { grupId, kode, slot, akun, peserta, keranjang, cutOff, batas };
  };

  const statusPeserta = async (pid: string) =>
    String((await q(`SELECT status FROM peserta_grup WHERE id = $1`, [pid]))[0]?.["status"]);
  const grupRow = async (gid: string) =>
    (
      await q(
        `SELECT status, alasan_status, host_akun_id, lanjut_satuan, pilihan_gagal_dibuka_pada, tagihan_diterbitkan_pada
           FROM grup WHERE id = $1`,
        [gid],
      )
    )[0] ?? {};
  const outboxWa = async (gid: string, template: string) =>
    (
      await q(
        `SELECT payload->>'akunId' AS akun, payload->'parameter' AS parameter, kunci_idempotensi
           FROM outbox WHERE grup_id = $1 AND jenis = 'WA' AND payload->>'template' = $2
          ORDER BY payload->>'akunId'`,
        [gid, template],
      )
    ).map((r) => ({
      akun: String(r["akun"]),
      parameter: r["parameter"] as Record<string, unknown>,
    }));
  const tagihan = async (gid: string) =>
    q(
      `SELECT i.id, i.pembayar_akun_id AS pembayar, i.status, i.terbit_otomatis, i.kedaluwarsa_pada, i.diterbitkan_pada,
              i.ttl_menit, i.ongkir_rp, i.total_rp, i.saldo_dipakai_rp
         FROM invoice i WHERE i.grup_id = $1 AND i.status <> 'DIGANTI' ORDER BY i.pembayar_akun_id`,
      [gid],
    );

  beforeAll(async () => {
    await sqlAdmin(`CREATE DATABASE ${namaDb}`);
    const u = new URL(URL_ADMIN ?? "");
    u.pathname = `/${namaDb}`;
    db = buatDb(u.toString());
    await jalankanMigrasi(db);
    await jalankanSeed(db);
    id["g"] = await satu(
      `INSERT INTO gudang (kode_konfig, nama, jenis) VALUES ('g-j04', 'Pusat Uji', 'PUSAT') RETURNING id`,
    );
    id["zona"] = await satu(
      `INSERT INTO zona (kode_konfig, nama_kelurahan, gudang_id) VALUES ('z-j04', 'Kelurahan Uji', $1) RETURNING id`,
      [v("g")],
    );
    id["dp"] = await satu(
      `INSERT INTO drop_point (kode_konfig, zona_id, gudang_id, nama, jam_ambil)
       VALUES ('dp-j04-b', $1, $2, 'Drop Point B', '08.00–17.00') RETURNING id`,
      [v("zona"), v("g")],
    );
    id["dpA"] = await satu(
      `INSERT INTO drop_point (kode_konfig, zona_id, gudang_id, nama, jam_ambil)
       VALUES ('dp-j04-a', $1, $2, 'Drop Point A', '08.00–17.00') RETURNING id`,
      [v("zona"), v("g")],
    );
    await q(`UPDATE zona SET drop_point_pusat_id = $1, aktif = true WHERE id = $2`, [
      v("dp"),
      v("zona"),
    ]);
    // Produk bebas PPN fiktif: Satuan 1.200 / Belanja Bareng 1.100, modal 1.000, berat 500 g.
    const p = await satu(
      `INSERT INTO produk (kategori_id, nama, bebas_ppn) SELECT id, 'Produk J04', true FROM kategori WHERE kode = 'gula' RETURNING id`,
    );
    id["sku"] = await satu(
      `INSERT INTO sku (produk_id, kode_sku, satuan_dasar) VALUES ($1, 'J04-1', 'pcs') RETURNING id`,
      [p],
    );
    id["sj"] = await satu(
      `INSERT INTO satuan_jual (sku_id, jenis, isi_satuan_dasar, berat_gram, tayang)
       VALUES ($1, 'PCS_1', 1, 500, true) RETURNING id`,
      [v("sku")],
    );
    await q(
      `INSERT INTO modal_satuan_jual (satuan_jual_id, modal_rp, sumber, data_pada, disinkron_pada)
       VALUES ($1, 1000, 'MANUAL', now(), now())`,
      [v("sj")],
    );
    await q(
      `INSERT INTO harga_level (satuan_jual_id, level, mode, harga_jual_rp) VALUES
         ($1, 'SATUAN', 'RUPIAH', 1200), ($1, 'MITRA_GROSIR', 'RUPIAH', 1100)`,
      [v("sj")],
    );
    await q(
      `INSERT INTO stok_lokasi (sku_id, gudang_id, tersedia, data_pada, disinkron_pada)
       VALUES ($1, $2, 1000000, now(), now())`,
      [v("sku"), v("g")],
    );
    await q(`INSERT INTO konfigurasi (kunci, nilai) VALUES
      ('grup.minimum_belanja_rp', '5000'), ('invoice.ttl_menit', '60')`);
    await q(`UPDATE armada SET kapasitas_gram = 100000, aktif = true WHERE kode = 'MOTOR'`);
    await q(`INSERT INTO tarif_armada (armada_kode, tarif_dasar_rp, tarif_per_kg_rp, tarif_per_km_rp,
               sumber_adapter, berlaku_mulai) VALUES ('MOTOR', 5000, 1000, 2000, 'ADMIN', now() - interval '1 minute')`);
    katalog = new LayananKatalog({
      repo: buatRepoKatalog(db),
      snapshot: buatPembacaSnapshotInventori(db),
      sumber: "local",
      konfigurasiHarga: KONFIGURASI_HARGA_BAWAAN,
      maksUmurDataMenit: 15,
      cacheMs: 0,
      sekarang,
    });
    lokasi = {
      versi: 1,
      gudang: [{ kode: "g-j04", nama: "Pusat Uji", jenis: "PUSAT", lat: -6.2, lng: 106.8 }],
      zona: [],
    } as unknown as KonfigLokasi;
  });

  afterAll(async () => {
    await tutupDb(db);
    await sqlAdmin(`DROP DATABASE IF EXISTS ${namaDb} WITH (FORCE)`);
  });

  it("TC-NJ-17: batas − 5 → WA-06c sekali (dilindungi CK-12 tidak diperingatkan); di batas → DIKELUARKAN + WA-06d + terbit otomatis (TC-NJ-18)", async () => {
    const g = await grupUji([
      { host: true },
      {},
      { siap: false },
      { siap: false, dicabutOleh: 1 },
      { siap: false, berbarang: false },
    ]);
    jam = new Date(g.batas.getTime() - 3 * MENIT);
    const r1 = await jalankan();
    expect(r1.diperingatkan).toBe(1);
    await jalankan();
    const wa06c = await outboxWa(g.grupId, "grup_peringatan_keluar");
    expect(wa06c.map((x) => x.akun)).toEqual([g.akun[2]]);
    expect(wa06c[0]?.parameter["batasPada"]).toBe(g.batas.toISOString());
    // Syarat akun dari akun siap bayar (host, anggota 1, anggota 3 dilindungi) terpenuhi → pilihan K-11 tidak dibuka.
    expect((await grupRow(g.grupId))["pilihan_gagal_dibuka_pada"]).toBeNull();

    jam = new Date(g.batas.getTime() + 2_000);
    const catat: PeristiwaTerbitOtomatis[] = [];
    const r2 = await jalankan({ catat });
    expect(r2.terbit).toBe(1);
    expect(await statusPeserta(g.peserta[2] ?? "")).toBe("DIKELUARKAN");
    expect(
      (await q(`SELECT alasan_keluar FROM peserta_grup WHERE id = $1`, [g.peserta[2]]))[0]?.[
        "alasan_keluar"
      ],
    ).toBe("BELUM_SIAP");
    expect(
      (await q(`SELECT status FROM keranjang WHERE id = $1`, [g.keranjang[2]]))[0]?.["status"],
    ).toBe("DITINGGALKAN");
    expect((await outboxWa(g.grupId, "grup_dikeluarkan_belum_siap")).map((x) => x.akun)).toEqual([
      g.akun[2],
    ]);
    // Anggota tanpa barang tidak dikeluarkan & tidak ditagih.
    expect(await statusPeserta(g.peserta[4] ?? "")).toBe("AKTIF");
    const gr = await grupRow(g.grupId);
    expect(gr["status"]).toBe("TAGIHAN_TERBIT");
    const tg = await tagihan(g.grupId);
    expect(tg.map((t) => t["pembayar"]).sort()).toEqual([g.akun[0], g.akun[1], g.akun[3]].sort());
    for (const t of tg) {
      // N-07: kedaluwarsa tepat di cut-off (bukan terbit + 60 menit), A-04 tidak dilonggarkan.
      expect(t["terbit_otomatis"]).toBe(true);
      expect(new Date(String(t["kedaluwarsa_pada"])).toISOString()).toBe(g.cutOff.toISOString());
      expect(Number(t["ttl_menit"])).toBe(60);
      expect(Number(t["total_rp"])).toBe(2 * 1_100);
    }
    expect((await outboxWa(g.grupId, "tagihan_terbit")).length).toBe(3);
    const audit = await q(
      `SELECT aktor, data FROM log_audit WHERE jenis = 'CHECKOUT_TAGIHAN_TERBIT' AND ref_id = $1`,
      [g.grupId],
    );
    expect(audit).toHaveLength(1);
    expect(audit[0]?.["aktor"]).toBe("SISTEM");
    expect((audit[0]?.["data"] as Record<string, unknown>)["terbitOtomatis"]).toBe(true);
    expect(
      String(
        (
          await q(`SELECT status FROM job_run WHERE kunci = $1`, [`terbit-otomatis:${g.grupId}`])
        )[0]?.["status"],
      ),
    ).toBe("SELESAI");
    expect(catat.some((p) => p.kode === "J04_TERBIT")).toBe(true);

    // Run berikutnya: tanpa efek (grup sudah TAGIHAN_TERBIT).
    const r3 = await jalankan();
    expect(r3.kandidat).toBe(0);
    expect((await tagihan(g.grupId)).length).toBe(3);
  });

  it("N-06: host berbarang belum Siap dikeluarkan; host pindah ke anggota paling awal; saldo host baru ikut aturan Siap", async () => {
    const g = await grupUji([{ host: true, siap: false }, {}, {}, {}]);
    jam = new Date(g.batas.getTime() + 1_000);
    const r = await jalankan();
    expect(r.terbit).toBe(1);
    expect(await statusPeserta(g.peserta[0] ?? "")).toBe("DIKELUARKAN");
    const gr = await grupRow(g.grupId);
    expect(gr["host_akun_id"]).toBe(g.akun[1]);
    expect(
      (await q(`SELECT peran FROM peserta_grup WHERE id = $1`, [g.peserta[1]]))[0]?.["peran"],
    ).toBe("HOST");
    expect((await tagihan(g.grupId)).map((t) => t["pembayar"]).sort()).toEqual(
      [g.akun[1], g.akun[2], g.akun[3]].sort(),
    );
  });

  it("CK-12: N menit perlindungan diisi → pencabutan lama tidak melindungi; ADMIN/orang lain baru melindungi; SENDIRI tidak", async () => {
    await q(`INSERT INTO konfigurasi (kunci, nilai) VALUES ('grup.menit_perlindungan_siap', '10')`);
    try {
      const g = await grupUji([
        { host: true },
        {},
        {},
        { siap: false, dicabutOleh: 1, dicabutMenitSebelumBatas: 30 },
        { siap: false, dicabutOleh: "admin", dicabutMenitSebelumBatas: 5 },
        { siap: false, dicabutOleh: "sendiri", dicabutMenitSebelumBatas: 1 },
      ]);
      jam = new Date(g.batas.getTime() + 1_000);
      await jalankan();
      expect(await statusPeserta(g.peserta[3] ?? "")).toBe("DIKELUARKAN");
      expect(await statusPeserta(g.peserta[4] ?? "")).toBe("MENUNGGU_BAYAR");
      expect(await statusPeserta(g.peserta[5] ?? "")).toBe("DIKELUARKAN");
    } finally {
      await q(`DELETE FROM konfigurasi WHERE kunci = 'grup.menit_perlindungan_siap'`);
    }
  });

  it("CO-01/K-11: pilihan dibuka sebelum batas (WA-08c, tanpa WA-06c); lanjut harga satuan (walau belum Siap) → yang tidak memilih BATAL, tagihan harga satuan, grup lanjut_satuan", async () => {
    // Grup < minimum: anggota tidak bisa menekan Siap (tagihan tidak terhitung); memilih lanjut = persetujuan.
    const g = await grupUji([{ host: true, siap: false }, { siap: false }]);
    jam = new Date(g.batas.getTime() - 4 * MENIT);
    await jalankan();
    const gr = await grupRow(g.grupId);
    expect(gr["pilihan_gagal_dibuka_pada"]).not.toBeNull();
    const wa = await outboxWa(g.grupId, "grup_gagal_pilih");
    expect(wa.map((x) => x.akun).sort()).toEqual([...g.akun].sort());
    expect(wa[0]?.parameter["batasPada"]).toBe(g.batas.toISOString());
    expect(await outboxWa(g.grupId, "grup_peringatan_keluar")).toHaveLength(0);

    // Anggota memilih lewat use case API (repo checkout, di dalam kunci).
    const layanan = layananDengan(sekarang);
    await layanan.ubahPilihanGagal(g.akun[1] ?? "", g.kode, "LANJUT_SATUAN");
    await layanan.ubahPilihanGagal(g.akun[0] ?? "", g.kode, "BATAL_KE_SALDO");
    const pr = await layanan.pratinjau(g.akun[1] ?? "", g.kode);
    expect(pr?.data.tujuanSaya?.pilihanSaatGagal).toBe("LANJUT_SATUAN");
    // Perkiraan harga satuan untuk pilihan yang diambil dengan tahu nominal (2 × 1.200, FIKTIF).
    expect(pr?.perkiraanSatuanRp).toBe(2_400);

    jam = new Date(g.batas.getTime() + 1_000);
    const r = await jalankan();
    expect(r.terbit).toBe(1);
    expect(await statusPeserta(g.peserta[0] ?? "")).toBe("BATAL");
    expect(
      (await q(`SELECT alasan_keluar FROM peserta_grup WHERE id = $1`, [g.peserta[0]]))[0]?.[
        "alasan_keluar"
      ],
    ).toBe("K11_TIDAK_LANJUT");
    expect((await outboxWa(g.grupId, "grup_batal")).map((x) => x.akun)).toEqual([g.akun[0]]);
    // Grup < minimum: tidak ada yang dikeluarkan BELUM_SIAP (Siap mustahil, tanpa WA-06c).
    expect(await outboxWa(g.grupId, "grup_dikeluarkan_belum_siap")).toHaveLength(0);
    const akhir = await grupRow(g.grupId);
    expect(akhir["status"]).toBe("TAGIHAN_TERBIT");
    expect(akhir["lanjut_satuan"]).toBe(true);
    expect(akhir["host_akun_id"]).toBe(g.akun[1]);
    const tg = await tagihan(g.grupId);
    expect(tg).toHaveLength(1);
    expect(Number(tg[0]?.["total_rp"])).toBe(2 * 1_200);
    expect(
      await angka(
        `SELECT count(*)::int AS v FROM baris_invoice b JOIN invoice i ON i.id = b.invoice_id
          WHERE i.grup_id = $1 AND b.jenis = 'BARANG' AND b.level_harga = 'SATUAN'`,
        [g.grupId],
      ),
    ).toBe(1);

    // Cut-off: grup lanjut satuan dengan 1 akun lunas tidak dibatalkan G4 (butuh data luar → lanjut kunci harga).
    await q(`UPDATE invoice SET status = 'LUNAS', lunas_pada = $2 WHERE grup_id = $1`, [
      g.grupId,
      jam,
    ]);
    await q(`UPDATE peserta_grup SET status = 'LUNAS' WHERE id = $1`, [g.peserta[1]]);
    const ev = await buatRepoCutoff(db).evaluasi(g.grupId, new Date(g.cutOff.getTime() + MENIT));
    expect(ev.jenis).toBe("BUTUH_EKSTERNAL");
  });

  it("K-11 default: pilihan dibuka tanpa pilihan lanjut → grup BATAL SYARAT_GRUP_TIDAK_TERPENUHI + WA-08b", async () => {
    // Grup < minimum tidak bisa menekan Siap: fixture tanpa Siap.
    const g = await grupUji([
      { host: true, siap: false },
      { siap: false },
      { berbarang: false, siap: false },
    ]);
    jam = new Date(g.batas.getTime() - 2 * MENIT);
    await jalankan();
    jam = new Date(g.batas.getTime() + 1_000);
    const r = await jalankan();
    expect(r.batal).toBe(1);
    const gr = await grupRow(g.grupId);
    expect(gr["status"]).toBe("BATAL");
    expect(gr["alasan_status"]).toBe("SYARAT_GRUP_TIDAK_TERPENUHI");
    expect((await outboxWa(g.grupId, "grup_batal")).map((x) => x.akun).sort()).toEqual(
      [g.akun[0], g.akun[1]].sort(),
    );
    expect(await tagihan(g.grupId)).toHaveLength(0);
    for (const p of g.peserta) expect(await statusPeserta(p)).toBe("BATAL");
    expect(await outboxWa(g.grupId, "grup_dikeluarkan_belum_siap")).toHaveLength(0);
  });

  it("K-11 tanpa seorang pun Siap (grup < minimum): tidak ada DIKELUARKAN BELUM_SIAP; LANJUT ditagih harga satuan, sisanya BATAL K-11 + WA-08b", async () => {
    const g = await grupUji([
      { host: true, siap: false },
      { siap: false },
      { siap: false },
      { siap: false, berbarang: false },
    ]);
    jam = new Date(g.batas.getTime() - 3 * MENIT);
    await jalankan();
    expect(await outboxWa(g.grupId, "grup_peringatan_keluar")).toHaveLength(0);
    expect((await grupRow(g.grupId))["pilihan_gagal_dibuka_pada"]).not.toBeNull();
    const layanan = layananDengan(sekarang);
    await layanan.ubahPilihanGagal(g.akun[1] ?? "", g.kode, "LANJUT_SATUAN");
    await layanan.ubahPilihanGagal(g.akun[2] ?? "", g.kode, "LANJUT_SATUAN");

    jam = new Date(g.batas.getTime() + 1_000);
    const r = await jalankan();
    expect(r.terbit).toBe(1);
    expect(await outboxWa(g.grupId, "grup_dikeluarkan_belum_siap")).toHaveLength(0);
    expect(
      await angka(
        `SELECT count(*)::int AS v FROM peserta_grup WHERE grup_id = $1 AND status = 'DIKELUARKAN'`,
        [g.grupId],
      ),
    ).toBe(0);
    expect(await statusPeserta(g.peserta[0] ?? "")).toBe("BATAL");
    expect(
      (await q(`SELECT alasan_keluar FROM peserta_grup WHERE id = $1`, [g.peserta[0]]))[0]?.[
        "alasan_keluar"
      ],
    ).toBe("K11_TIDAK_LANJUT");
    expect((await outboxWa(g.grupId, "grup_batal")).map((x) => x.akun)).toEqual([g.akun[0]]);
    expect((await outboxWa(g.grupId, "grup_batal"))[0]?.parameter["alasan"]).toBe(
      "SYARAT_GRUP_TIDAK_TERPENUHI",
    );
    // Peserta tanpa barang tidak dibatalkan dan tidak ditagih.
    expect(await statusPeserta(g.peserta[3] ?? "")).toBe("AKTIF");
    const akhir = await grupRow(g.grupId);
    expect(akhir["lanjut_satuan"]).toBe(true);
    expect(akhir["host_akun_id"]).toBe(g.akun[1]);
    const tg = await tagihan(g.grupId);
    expect(tg.map((t) => t["pembayar"]).sort()).toEqual([g.akun[1], g.akun[2]].sort());
    for (const t of tg) expect(Number(t["total_rp"])).toBe(2 * 1_200);
  });

  it("K-11: pilihan belum pernah ditawarkan (worker mati di jendela) → BATAL walau ada LANJUT_SATUAN", async () => {
    const g = await grupUji([
      { host: true, pilihan: "LANJUT_SATUAN", siap: false },
      { siap: false },
    ]);
    jam = new Date(g.batas.getTime() + 1_000);
    const r = await jalankan();
    expect(r.batal).toBe(1);
    expect((await grupRow(g.grupId))["status"]).toBe("BATAL");
    expect((await outboxWa(g.grupId, "grup_batal")).map((x) => x.akun).sort()).toEqual(
      [...g.akun].sort(),
    );
  });

  it("pilihan K-11: belum dibuka / tanpa barang → PILIHAN_GAGAL_TIDAK_TERSEDIA; setelah batas → MELEWATI_BATAS_CHECKOUT", async () => {
    const g = await grupUji([
      { host: true, siap: false },
      { siap: false },
      { berbarang: false, siap: false },
    ]);
    const layanan = layananDengan(() => new Date(g.batas.getTime() - 10 * MENIT));
    const kode = async (p: Promise<unknown>) => {
      try {
        await p;
        return "OK";
      } catch (e) {
        if (e instanceof GalatGrup || e instanceof GalatCheckout) return e.kode;
        throw e;
      }
    };
    expect(await kode(layanan.ubahPilihanGagal(g.akun[1] ?? "", g.kode, "LANJUT_SATUAN"))).toBe(
      "PILIHAN_GAGAL_TIDAK_TERSEDIA",
    );
    jam = new Date(g.batas.getTime() - 4 * MENIT);
    await jalankan();
    expect(await kode(layanan.ubahPilihanGagal(g.akun[2] ?? "", g.kode, "LANJUT_SATUAN"))).toBe(
      "PILIHAN_GAGAL_TIDAK_TERSEDIA",
    );
    expect(await kode(layanan.ubahPilihanGagal(g.akun[1] ?? "", g.kode, "LANJUT_SATUAN"))).toBe(
      "OK",
    );
    const lewat = layananDengan(() => new Date(g.batas.getTime() + 1));
    expect(await kode(lewat.ubahPilihanGagal(g.akun[1] ?? "", g.kode, "BATAL_KE_SALDO"))).toBe(
      "MELEWATI_BATAS_CHECKOUT",
    );
  });

  it("PK-14 (T-070): terbit otomatis dengan peserta antar rumah → baris kuotasi_ongkir sama seperti terbit manual", async () => {
    await q(`UPDATE zona SET ongkir_minimum_rp = 0 WHERE id = $1`, [v("zona")]);
    const g = await grupUji([{ host: true }, { antar: true }, {}]);
    jam = new Date(g.batas.getTime() + 1_000);
    const r = await jalankan();
    expect(r.terbit).toBe(1);
    const ongkirDitagih = (await tagihan(g.grupId)).reduce((s, t) => s + Number(t["ongkir_rp"]), 0);
    expect(ongkirDitagih).toBeGreaterThan(0);
    const ku = await q(
      `SELECT armada_kode, ongkir_rp, sumber_adapter, urutan_armada, dipakai_pada, peserta_id
         FROM kuotasi_ongkir WHERE grup_id = $1 ORDER BY urutan_armada`,
      [g.grupId],
    );
    expect(ku.length).toBeGreaterThan(0);
    expect(ku.map((x) => Number(x["urutan_armada"]))).toEqual(ku.map((_, i) => i + 1));
    for (const x of ku) {
      expect(x["armada_kode"]).toBe("MOTOR");
      expect(x["sumber_adapter"]).toBe(SUMBER_KUOTASI_TARIF);
      expect(x["peserta_id"]).toBeNull();
      expect(x["dipakai_pada"]).not.toBeNull();
    }
    expect(ku.reduce((s, x) => s + Number(x["ongkir_rp"]), 0)).toBeLessThanOrEqual(ongkirDitagih);
  });

  it("O-08: ongkir minimum zona kosong (AL-02) → peserta antar rumah dialihkan ke drop point (ongkir 0) + WA-04c", async () => {
    await q(`UPDATE zona SET ongkir_minimum_rp = NULL WHERE id = $1`, [v("zona")]);
    const g = await grupUji([{ host: true }, { antar: true }, {}]);
    jam = new Date(g.batas.getTime() + 1_000);
    const catat: PeristiwaTerbitOtomatis[] = [];
    const r = await jalankan({ catat });
    expect(r.terbit).toBe(1);
    const p1 = (
      await q(`SELECT cara_kirim, drop_point_id, alamat_id FROM peserta_grup WHERE id = $1`, [
        g.peserta[1],
      ])
    )[0];
    expect(p1?.["cara_kirim"]).toBe("DROP_POINT");
    // Drop point yang paling banyak dipakai peserta grup.
    expect(p1?.["drop_point_id"]).toBe(v("dp"));
    expect(p1?.["alamat_id"]).toBeNull();
    for (const t of await tagihan(g.grupId)) expect(Number(t["ongkir_rp"])).toBe(0);
    // PK-14: semua antar dialihkan → tanpa kiriman armada → tanpa baris kuotasi.
    expect(await q(`SELECT 1 FROM kuotasi_ongkir WHERE grup_id = $1`, [g.grupId])).toHaveLength(0);
    const wa = await outboxWa(g.grupId, "tagihan_kirim_dialihkan");
    expect(wa.map((x) => x.akun)).toEqual([g.akun[1]]);
    expect(wa[0]?.parameter["dropPointId"]).toBe(v("dp"));
    expect(catat.find((p) => p.kode === "J04_TERBIT")).toMatchObject({ pesertaDialihkan: 1 });
  });

  it("N-07 / TC-NJ-19: galat teknis berulang → BATAL TERBIT_OTOMATIS_GAGAL tanpa tagihan + alert; run berikutnya tidak menerbitkan", async () => {
    const g = await grupUji([{ host: true }, {}, {}]);
    jam = new Date(g.batas.getTime() + 1_000);
    let n = 0;
    const repo = buatRepoTerbitOtomatis(db);
    const h = await jalankanTerbitOtomatis({
      repo,
      terbitkan: () => {
        n++;
        return Promise.reject(new GalatCheckout("STOK_SEDANG_DICEK"));
      },
      pemegang: "uji-gagal",
      sekarang,
      jedaMs: () => 0,
    });
    expect(n).toBe(3);
    expect(h.batal).toBe(1);
    const gr = await grupRow(g.grupId);
    expect(gr["status"]).toBe("BATAL");
    expect(gr["alasan_status"]).toBe("TERBIT_OTOMATIS_GAGAL");
    expect(await tagihan(g.grupId)).toHaveLength(0);
    expect((await outboxWa(g.grupId, "grup_batal")).length).toBe(3);
    expect(
      await angka(
        `SELECT count(*)::int AS v FROM log_audit WHERE jenis = 'ALERT_TERBIT_OTOMATIS_GAGAL' AND ref_id = $1`,
        [g.grupId],
      ),
    ).toBe(1);
    expect(
      String(
        (
          await q(`SELECT status FROM job_run WHERE kunci = $1`, [`terbit-otomatis:${g.grupId}`])
        )[0]?.["status"],
      ),
    ).toBe("GAGAL");
    // Lease GAGAL tidak diambil lagi (tanpa retry lintas run) dan grup final tidak lagi kandidat.
    const l = await repo.ambilLease(g.grupId, "lain", jam, 120_000);
    expect(l).toEqual({ boleh: false, status: "GAGAL" });
    expect((await repo.kandidat(jam, 60, 500)).map((x) => x.grupId)).not.toContain(g.grupId);
  });

  it("lease habis (worker mati di tengah) → diambil alih dengan mulai yang sama; lease aktif → dilewati", async () => {
    const g = await grupUji([{ host: true }, {}, {}]);
    const repo = buatRepoTerbitOtomatis(db);
    const t0 = new Date(g.batas.getTime() + 1_000);
    const a = await repo.ambilLease(g.grupId, "w1", t0, 120_000);
    expect(a).toMatchObject({ boleh: true, ambilAlih: false });
    const b = await repo.ambilLease(g.grupId, "w2", new Date(t0.getTime() + 60_000), 120_000);
    expect(b).toEqual({ boleh: false, status: "BERJALAN" });
    const c = await repo.ambilLease(g.grupId, "w2", new Date(t0.getTime() + 121_000), 120_000);
    expect(c).toMatchObject({ boleh: true, ambilAlih: true });
    if (c.boleh) expect(c.mulai.toISOString()).toBe(t0.toISOString());
    // Run final (SELESAI) walau grup masih terbuka → bukan kandidat lagi (tanpa retry lintas run).
    expect((await repo.kandidat(t0, 60, 500)).map((x) => x.grupId)).toContain(g.grupId);
    await repo.selesaiLease(g.grupId, "w2", "SELESAI", t0, "TUTUP:SLOT_DITUTUP");
    expect((await repo.kandidat(t0, 60, 500)).map((x) => x.grupId)).not.toContain(g.grupId);
  });

  it("TC-NJ-20: dua run J-04 bersamaan → satu set tagihan, WA tidak ganda", async () => {
    const g = await grupUji([{ host: true }, {}, {}, { siap: false }]);
    jam = new Date(g.batas.getTime() + 1_000);
    const [a, b] = await Promise.all([jalankan({ pemegang: "p1" }), jalankan({ pemegang: "p2" })]);
    expect(a.terbit + b.terbit).toBe(1);
    expect(await tagihan(g.grupId)).toHaveLength(3);
    expect((await outboxWa(g.grupId, "tagihan_terbit")).length).toBe(3);
    expect((await outboxWa(g.grupId, "grup_dikeluarkan_belum_siap")).length).toBe(1);
    expect(
      await angka(
        `SELECT count(*)::int AS v FROM log_audit WHERE jenis = 'CHECKOUT_TAGIHAN_TERBIT' AND ref_id = $1`,
        [g.grupId],
      ),
    ).toBe(1);
  });

  it("persiapan dipanggil bersamaan (tanpa lease) → idempoten di bawah kunci grup", async () => {
    const g = await grupUji([{ host: true }, {}, {}, { siap: false }]);
    const repo = buatRepoTerbitOtomatis(db);
    const t = new Date(g.batas.getTime() + 1_000);
    const hasil = await Promise.all([
      repo.persiapan(g.grupId, t, null),
      repo.persiapan(g.grupId, t, null),
    ]);
    expect(hasil.map((h) => (h.jenis === "SIAP" ? h.dikeluarkan : -1)).sort()).toEqual([0, 1]);
    expect((await outboxWa(g.grupId, "grup_dikeluarkan_belum_siap")).length).toBe(1);
  });

  it("balapan terbit manual host (sebelum batas) vs J-04 (setelah batas) → tepat satu penerbitan", async () => {
    const g = await grupUji([{ host: true }, {}, {}]);
    const host = layananDengan(() => new Date(g.batas.getTime() - 500));
    jam = new Date(g.batas.getTime() + 500);
    const [m, j] = await Promise.allSettled([
      host.terbitkan(g.akun[0] ?? "", g.kode, {
        caraBayar: "SENDIRI",
        pakaiSaldo: false,
        kunci: null,
        totalDisetujuiRp: null,
      }),
      jalankan(),
    ]);
    expect(j.status).toBe("fulfilled");
    if (m.status === "rejected") {
      expect(m.reason).toBeInstanceOf(GalatCheckout);
    }
    expect(await tagihan(g.grupId)).toHaveLength(3);
    expect(
      await angka(
        `SELECT count(*)::int AS v FROM log_audit WHERE jenis = 'CHECKOUT_TAGIHAN_TERBIT' AND ref_id = $1`,
        [g.grupId],
      ),
    ).toBe(1);
    // Terbit manual SETELAH batas ditolak (A-04).
    const g2 = await grupUji([{ host: true }, {}, {}]);
    const telat = layananDengan(() => new Date(g2.batas.getTime() + 1));
    await expect(
      telat.terbitkan(g2.akun[0] ?? "", g2.kode, {
        caraBayar: "SENDIRI",
        pakaiSaldo: false,
        kunci: null,
        totalDisetujuiRp: null,
      }),
    ).rejects.toMatchObject({ kode: "MELEWATI_BATAS_TERBIT" });
  });

  it("isi grup dibekukan setelah batas (MELEWATI_BATAS_CHECKOUT) — keranjang, keluar, Siap, tujuan; sebelum batas CK-12 tercatat", async () => {
    const g = await grupUji([{ host: true }, {}, {}]);
    const repoGrup = buatRepoGrup(db);
    const konfig = bacaKonfigurasiGrup({
      minAkun: 3,
      minTotalRp: 5000,
      ttlMenit: 60,
      minMenitGrupBaru: null,
    });
    const satuan = (await katalog.snapshotSegar(v("g"))).satuanPerId;
    // Sebelum batas: anggota 1 mengubah keranjang → Siap semua dicabut; pelaku SENDIRI, lainnya oleh anggota 1.
    await repoGrup.ubahItem({
      akunId: g.akun[1] ?? "",
      kode: g.kode,
      satuanJualId: v("sj"),
      qty: 3,
      sekarang: new Date(g.batas.getTime() - MENIT),
      konfig,
      satuan,
    });
    const k = await q(
      `SELECT akun_id, siap_pada, siap_dicabut_penyebab, siap_dicabut_oleh_akun_id FROM keranjang
        WHERE grup_id = $1 ORDER BY akun_id`,
      [g.grupId],
    );
    for (const x of k) {
      expect(x["siap_pada"]).toBeNull();
      expect(x["siap_dicabut_oleh_akun_id"]).toBe(g.akun[1]);
      expect(x["siap_dicabut_penyebab"]).toBe(x["akun_id"] === g.akun[1] ? "SENDIRI" : "KERANJANG");
    }
    const setelah = new Date(g.batas.getTime() + 1);
    const galat = async (p: Promise<unknown>) => {
      try {
        await p;
        return "OK";
      } catch (e) {
        if (e instanceof GalatGrup || e instanceof GalatCheckout) return e.kode;
        throw e;
      }
    };
    expect(
      await galat(
        repoGrup.ubahItem({
          akunId: g.akun[2] ?? "",
          kode: g.kode,
          satuanJualId: v("sj"),
          qty: 5,
          sekarang: setelah,
          konfig,
          satuan,
        }),
      ),
    ).toBe("MELEWATI_BATAS_CHECKOUT");
    expect(
      await galat(
        repoGrup.keluar({
          akunId: g.akun[2] ?? "",
          kode: g.kode,
          sekarang: setelah,
          konfig,
          satuan,
        }),
      ),
    ).toBe("MELEWATI_BATAS_CHECKOUT");
    const layanan = layananDengan(() => setelah);
    expect(await galat(layanan.ubahSiap(g.akun[2] ?? "", g.kode, false, false))).toBe(
      "MELEWATI_BATAS_CHECKOUT",
    );
    expect(
      await galat(
        layanan.ubahTujuan(g.akun[2] ?? "", g.kode, {
          jenis: "DROP_POINT",
          dropPointId: v("dpA"),
        }),
      ),
    ).toBe("MELEWATI_BATAS_CHECKOUT");
  });

  it("balapan ubah keranjang (sebelum batas) vs J-04 (setelah batas): hasil konsisten, tanpa galat tak terduga", async () => {
    const g = await grupUji([{ host: true }, {}, {}, {}]);
    const repoGrup = buatRepoGrup(db);
    const konfig = bacaKonfigurasiGrup({
      minAkun: 3,
      minTotalRp: 5000,
      ttlMenit: 60,
      minMenitGrupBaru: null,
    });
    const satuan = (await katalog.snapshotSegar(v("g"))).satuanPerId;
    jam = new Date(g.batas.getTime() + 500);
    const [edit, job] = await Promise.allSettled([
      repoGrup.ubahItem({
        akunId: g.akun[3] ?? "",
        kode: g.kode,
        satuanJualId: v("sj"),
        qty: 4,
        sekarang: new Date(g.batas.getTime() - 500),
        konfig,
        satuan,
      }),
      jalankan(),
    ]);
    expect(job.status).toBe("fulfilled");
    const gr = await grupRow(g.grupId);
    if (edit.status === "fulfilled") {
      // Edit lebih dulu: Siap semua dicabut oleh anggota 3 → anggota lain dilindungi CK-12, anggota 3 dikeluarkan.
      expect(gr["status"]).toBe("TAGIHAN_TERBIT");
      expect(await statusPeserta(g.peserta[3] ?? "")).toBe("DIKELUARKAN");
      expect(await tagihan(g.grupId)).toHaveLength(3);
    } else {
      // J-04 lebih dulu (persiapan menulis penanda di bawah kunci grup): edit yang `sekarang`-nya sebelum batas tetap
      // ditolak — MELEWATI_BATAS_CHECKOUT (penanda) atau grup sudah bertagihan — dan keranjang TIDAK berubah.
      expect(edit.reason).toBeInstanceOf(GalatGrup);
      expect(["MELEWATI_BATAS_CHECKOUT", "GRUP_TUTUP", "TAGIHAN_SUDAH_TERBIT"]).toContain(
        (edit.reason as GalatGrup).kode,
      );
      expect(await tagihan(g.grupId)).toHaveLength(4);
      expect(
        await angka(`SELECT qty AS v FROM item_keranjang WHERE keranjang_id = $1`, [
          g.keranjang[3],
        ]),
      ).toBe(2);
      expect(gr["status"]).toBe("TAGIHAN_TERBIT");
    }
  });

  it("CWE-367: perubahan dengan `sekarang` = batas − 1 ms yang mendapat kunci SESUDAH persiapan J-04 → ditolak; tagihan memakai isi persiapan", async () => {
    const g = await grupUji([{ host: true }, {}, {}, {}]);
    const repo = buatRepoTerbitOtomatis(db);
    const p = await repo.persiapan(g.grupId, new Date(g.batas.getTime() + 1_000), null);
    expect(p).toMatchObject({ jenis: "SIAP", dikeluarkan: 0 });
    expect(
      (await q(`SELECT persiapan_j04_pada FROM grup WHERE id = $1`, [g.grupId]))[0]?.[
        "persiapan_j04_pada"
      ],
    ).not.toBeNull();

    // Permintaan yang dimulai sebelum batas (jam diambil sebelum kunci) tetapi dieksekusi sesudah persiapan.
    const telat = new Date(g.batas.getTime() - 1);
    const galat = async (pr: Promise<unknown>) => {
      try {
        await pr;
        return "OK";
      } catch (e) {
        if (e instanceof GalatGrup || e instanceof GalatCheckout) return e.kode;
        throw e;
      }
    };
    const layanan = layananDengan(() => telat);
    expect(await galat(layanan.ubahSiap(g.akun[3] ?? "", g.kode, false, false))).toBe(
      "MELEWATI_BATAS_CHECKOUT",
    );
    expect(
      await galat(
        layanan.ubahTujuan(g.akun[2] ?? "", g.kode, { jenis: "DROP_POINT", dropPointId: v("dpA") }),
      ),
    ).toBe("MELEWATI_BATAS_CHECKOUT");
    const repoGrup = buatRepoGrup(db);
    const konfig = bacaKonfigurasiGrup({
      minAkun: 3,
      minTotalRp: 5000,
      ttlMenit: 60,
      minMenitGrupBaru: null,
    });
    const satuan = (await katalog.snapshotSegar(v("g"))).satuanPerId;
    expect(
      await galat(
        repoGrup.ubahItem({
          akunId: g.akun[1] ?? "",
          kode: g.kode,
          satuanJualId: v("sj"),
          qty: 9,
          sekarang: telat,
          konfig,
          satuan,
        }),
      ),
    ).toBe("MELEWATI_BATAS_CHECKOUT");
    expect(
      await galat(
        repoGrup.keluar({ akunId: g.akun[1] ?? "", kode: g.kode, sekarang: telat, konfig, satuan }),
      ),
    ).toBe("MELEWATI_BATAS_CHECKOUT");
    expect(
      await galat(
        layanan.terbitkan(g.akun[0] ?? "", g.kode, {
          caraBayar: "SENDIRI",
          pakaiSaldo: false,
          kunci: null,
          totalDisetujuiRp: null,
        }),
      ),
    ).toBe("MELEWATI_BATAS_TERBIT");
    const k = await q(
      `SELECT siap_pada FROM keranjang WHERE grup_id = $1 AND status = 'DIPAKAI_GRUP'`,
      [g.grupId],
    );
    expect(k).toHaveLength(4);
    for (const x of k) expect(x["siap_pada"]).not.toBeNull();

    // J-04 melanjutkan: semua 4 ditagih dengan isi saat persiapan.
    jam = new Date(g.batas.getTime() + 2_000);
    const r = await jalankan();
    expect(r.terbit).toBe(1);
    const tg = await tagihan(g.grupId);
    expect(tg).toHaveLength(4);
    for (const t of tg) expect(Number(t["total_rp"])).toBe(2 * 1_100);
  });

  it("CWE-367: akun beku diaktifkan lagi sesudah persiapan (belum Siap, tidak dilindungi) → penerbitan sistem RencanaBasi (CHECKOUT_BERUBAH)", async () => {
    const g = await grupUji([{ host: true }, {}, {}, { siap: false }]);
    await q(`UPDATE akun SET status = 'DIBEKUKAN', dibekukan_alasan = 'uji' WHERE id = $1`, [
      g.akun[3],
    ]);
    const repo = buatRepoTerbitOtomatis(db);
    jam = new Date(g.batas.getTime() + 1_000);
    const p = await repo.persiapan(g.grupId, jam, null);
    expect(p).toMatchObject({ jenis: "SIAP", dikeluarkan: 0, hasil: { jenis: "TERBIT" } });
    expect(await statusPeserta(g.peserta[3] ?? "")).toBe("AKTIF");
    await q(`UPDATE akun SET status = 'AKTIF', dibekukan_alasan = NULL WHERE id = $1`, [g.akun[3]]);
    await expect(
      layananDengan(sekarang).terbitkanOtomatis(g.grupId, { hargaSatuanPaksa: false }),
    ).rejects.toMatchObject({ kode: "CHECKOUT_BERUBAH" });
    expect(await tagihan(g.grupId)).toHaveLength(0);
  });

  it("F-21: slot grup dipindah admin ke slot lebih akhir sebelum batas → batas dihitung dari slot baru; slot DITUTUP → tanpa efek", async () => {
    const g = await grupUji([{ host: true }, {}, {}, { siap: false }]);
    const slotBaru = await buatSlot(new Date(g.cutOff.getTime() + 3 * 3_600_000));
    await q(`UPDATE grup SET slot_kirim_id = $2 WHERE id = $1`, [g.grupId, slotBaru]);
    jam = new Date(g.batas.getTime() + 1_000);
    const r = await jalankan();
    expect(r.kandidat).toBe(0);
    expect(await statusPeserta(g.peserta[3] ?? "")).toBe("AKTIF");

    // Slot ditutup (cut-off / F-21 batal) di antara sapuan & kunci → persiapan TUTUP, tanpa efek.
    const g2 = await grupUji([{ host: true }, {}, {}, { siap: false }]);
    await q(`UPDATE slot_kirim SET status = 'DITUTUP' WHERE id = $1`, [g2.slot]);
    const repo = buatRepoTerbitOtomatis(db);
    const p = await repo.persiapan(g2.grupId, new Date(g2.batas.getTime() + 1_000), null);
    expect(p).toEqual({ jenis: "TUTUP", alasan: "SLOT_DITUTUP" });
    expect(await statusPeserta(g2.peserta[3] ?? "")).toBe("AKTIF");
    // Lepas lease → baris job_run hilang (grup yang kembali berlaku bisa diproses lagi).
    await repo.ambilLease(g2.grupId, "w-tutup", new Date(g2.batas.getTime() + 1_000), 120_000);
    await repo.lepasLease(g2.grupId, "w-tutup");
    expect(
      await angka(`SELECT count(*)::int AS v FROM job_run WHERE kunci = $1`, [
        `terbit-otomatis:${g2.grupId}`,
      ]),
    ).toBe(0);
  });

  it("cut-off sudah lewat → J-04 tidak menyentuh grup (J-05 yang membatalkan, CO-01)", async () => {
    const g = await grupUji([{ host: true }, {}, {}]);
    jam = new Date(g.cutOff.getTime() + 1_000);
    const r = await jalankan();
    expect(r.kandidat).toBe(0);
    const repo = buatRepoTerbitOtomatis(db);
    expect(await repo.persiapan(g.grupId, jam, null)).toEqual({
      jenis: "TUTUP",
      alasan: "LEWAT_CUTOFF",
    });
    expect((await grupRow(g.grupId))["status"]).toBe("AKTIF");
  });
});
