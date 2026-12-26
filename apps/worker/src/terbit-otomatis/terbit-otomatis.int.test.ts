// Tes integrasi J-04 batas terbit tagihan (K-39, T-069) terhadap PostgreSQL 16 NYATA: orkestrator worker →
// LayananCheckout (`@nekat/aplikasi`, use case yang SAMA dengan tombol host) → repo checkout/terbit-otomatis →
// outbox/log_audit/job_run. Jalan bila DATABASE_URL_TEST diisi.
// SEMUA ANGKA FIKTIF (harga/modal/tarif/TTL/minimum = data uji, bukan angka NEKAT).
import { randomBytes } from "node:crypto";
import { LayananCheckout, LayananKatalog } from "@nekat/aplikasi";
import {
  buatDb,
  buatPembacaSnapshotInventori,
  buatPencatatAlert,
  buatRepoCheckout,
  buatRepoCutoff,
  buatRepoJobTerbitOtomatis,
  buatRepoKatalog,
  buatRepoStatusPesanan,
  cariSelisihSaldo,
  jalankanMigrasi,
  jalankanSeed,
  kredit,
  tutupDb,
  type Db,
} from "@nekat/db";
import {
  GalatGrup,
  KONFIGURASI_HARGA_BAWAAN,
  sumberJarakGarisLurus,
  type SnapshotKatalog,
} from "@nekat/domain";
import type { KonfigLokasi } from "@nekat/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { jalankanBatasTerbit } from "./job.js";

const URL_ADMIN = process.env["DATABASE_URL_TEST"];
const KUNCI_VERSI = "kunci-versi-uji-j04-" + "k".repeat(32);
const hex = (n = 4) => randomBytes(n).toString("hex");
const MENIT = 60_000;
const TTL = 60;

async function sqlAdmin(s: string) {
  const admin = buatDb(URL_ADMIN ?? "");
  admin.$client.on("error", () => undefined);
  try {
    await admin.$client.query(s);
  } finally {
    await admin.$client.end();
  }
}

interface AnggotaUji {
  readonly host?: boolean;
  /** bawaan true */
  readonly siap?: boolean;
  /** bawaan true */
  readonly barang?: boolean;
  readonly beku?: boolean;
  readonly antar?: boolean;
  /** Siap dicabut: indeks anggota pencabut, "sendiri", atau "sistem". */
  readonly dicabut?: number | "sendiri" | "sistem";
  /** Menit sebelum SEKARANG pencabutan terjadi (bawaan 1). */
  readonly dicabutMenitLalu?: number;
  readonly pakaiSaldo?: boolean;
  readonly siapTotalRp?: number;
}

describe.skipIf(!URL_ADMIN)("T-069 J-04 terbit otomatis K-39 (PostgreSQL nyata)", () => {
  let db: Db;
  const namaDb = `nekat_uji_j04_${hex()}`;
  const id: Record<string, string> = {};
  const v = (k: string) => id[k] ?? "";
  let nomorHp = 81900000000;
  let nomorKode = 0;
  let nomorSlot = 0;
  let lokasi: KonfigLokasi;
  let katalog: LayananKatalog;
  let checkout: LayananCheckout;

  const q = async (s: string, p: unknown[] = []) =>
    (await db.$client.query<Record<string, unknown>>(s, p)).rows;
  const satu = async (s: string, p: unknown[] = []) => String((await q(s, p))[0]?.["id"]);
  const angka = async (s: string, p: unknown[] = []) => Number((await q(s, p))[0]?.["v"] ?? 0);

  const kodeBaru = () => {
    const abjad = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let n = 5000 + nomorKode++;
    let k = "";
    for (let i = 0; i < 6; i++) {
      k += abjad[n % abjad.length] ?? "A";
      n = Math.floor(n / abjad.length);
    }
    return k;
  };

  const buatAkun = (status = "AKTIF") =>
    satu(
      `INSERT INTO akun (nomor_hp_e164, hp_hmac, hp_hmac_kunci_versi, hp_terverifikasi_pada, nama_panggilan, status,
                         dibekukan_alasan)
       VALUES ($1, $2, 1, now(), 'Uji', $3, CASE WHEN $3 = 'DIBEKUKAN' THEN 'uji' END) RETURNING id`,
      [`+62${String(nomorHp++)}`, randomBytes(16), status],
    );

  /** Slot dengan batas terbit `menitKeBatas` menit dari sekarang (negatif = batas sudah lewat). */
  const slotBaru = async (menitKeBatas: number, kapasitasGram: number | null = null) => {
    nomorSlot++;
    return satu(
      `INSERT INTO slot_kirim (zona_id, tanggal, mulai, selesai, cut_off_pada, kapasitas_gram)
       VALUES ($1, DATE '2099-01-01' + $2::int, '09:00', '23:00',
               date_trunc('second', now() + make_interval(secs => $3::float8)), $4) RETURNING id`,
      [v("zona"), nomorSlot, (TTL + menitKeBatas) * 60, kapasitasGram],
    );
  };

  const buatGrup = async (slot: string, anggota: readonly AnggotaUji[], qty = 2) => {
    const akun: string[] = [];
    for (const a of anggota) akun.push(await buatAkun(a.beku ? "DIBEKUKAN" : "AKTIF"));
    const iHost = Math.max(
      0,
      anggota.findIndex((a) => a.host),
    );
    const kode = kodeBaru();
    const grupId = await satu(
      `INSERT INTO grup (kode_link, host_akun_id, zona_id, slot_kirim_id, gudang_id, status)
       VALUES ($1, $2, $3, $4, $5, 'AKTIF') RETURNING id`,
      [kode, akun[iHost], v("zona"), slot, v("g")],
    );
    const peserta: string[] = [];
    for (const [i, a] of anggota.entries()) {
      const siap = a.siap ?? true;
      const oleh =
        a.dicabut === undefined
          ? null
          : a.dicabut === "sistem"
            ? null
            : a.dicabut === "sendiri"
              ? akun[i]
              : akun[a.dicabut];
      const k = await satu(
        `INSERT INTO keranjang (akun_id, grup_id, status, siap_pada, pakai_saldo, siap_total_rp,
                                siap_dicabut_pada, siap_dicabut_oleh_akun_id)
         VALUES ($1, $2, 'DIPAKAI_GRUP', $3, $4, $5, $6, $7) RETURNING id`,
        [
          akun[i],
          grupId,
          siap ? new Date() : null,
          siap && (a.pakaiSaldo ?? false),
          siap ? (a.siapTotalRp ?? null) : null,
          a.dicabut === undefined ? null : new Date(Date.now() - (a.dicabutMenitLalu ?? 1) * MENIT),
          oleh,
        ],
      );
      let alamatId: string | null = null;
      if (a.antar) {
        alamatId = await satu(
          `INSERT INTO alamat (akun_id, zona_id, label, alamat_teks, lat, lng)
           VALUES ($1, $2, 'Rumah', 'Jalan Palsu 1', -6.2950, 106.8000) RETURNING id`,
          [akun[i], v("zona")],
        );
      }
      peserta.push(
        await satu(
          `INSERT INTO peserta_grup (grup_id, akun_id, keranjang_id, peran, status, cara_kirim, alamat_id,
                                     drop_point_id, bergabung_pada)
           VALUES ($1, $2, $3, $4, 'AKTIF', $5, $6, $7, now() - make_interval(mins => $8::int)) RETURNING id`,
          [
            grupId,
            akun[i],
            k,
            i === iHost ? "HOST" : "ANGGOTA",
            a.antar ? "ANTAR_RUMAH" : "DROP_POINT",
            alamatId,
            a.antar ? null : v("dpA"),
            100 - i,
          ],
        ),
      );
      if (a.barang ?? true) {
        await q(
          `INSERT INTO item_keranjang (keranjang_id, satuan_jual_id, qty) VALUES ($1, $2, $3)`,
          [k, v("sj1"), qty],
        );
      }
    }
    return { grupId, kode, akun, peserta, slot };
  };

  const jalankan = (o: { pemegang?: string; checkout?: LayananCheckout } = {}) =>
    jalankanBatasTerbit({
      repo: buatRepoJobTerbitOtomatis(db),
      checkout: o.checkout ?? checkout,
      pemegang: o.pemegang ?? `uji-${hex()}`,
      alert: buatPencatatAlert(db),
      opsiTerbit: { jedaMs: 0 },
    });

  const statusPeserta = async (pesertaId: string) =>
    String((await q(`SELECT status FROM peserta_grup WHERE id = $1`, [pesertaId]))[0]?.["status"]);
  const jumlahOutbox = (template: string, grupId: string) =>
    angka(
      `SELECT count(*)::int AS v FROM outbox WHERE grup_id = $1 AND payload->>'template' = $2`,
      [grupId, template],
    );
  const jumlahTagihan = (grupId: string) =>
    angka(`SELECT count(*)::int AS v FROM invoice WHERE grup_id = $1 AND status <> 'DIGANTI'`, [
      grupId,
    ]);
  const statusGrup = async (grupId: string) =>
    (await q(`SELECT status, alasan_status, host_akun_id FROM grup WHERE id = $1`, [grupId]))[0] ??
    {};

  const buatLayanan = (
    o: { katalog?: Pick<LayananKatalog, "snapshot" | "snapshotSegar">; sumberStok?: "local" } = {},
  ) =>
    new LayananCheckout({
      repo: buatRepoCheckout(db, { sumberStok: o.sumberStok ?? "local", maksUmurDataMenit: 15 }),
      katalog: o.katalog ?? katalog,
      konfigurasiHarga: KONFIGURASI_HARGA_BAWAAN,
      lokasi,
      jarak: sumberJarakGarisLurus,
      kunciVersiHarga: KUNCI_VERSI,
      batasUsiaModalMenit: null,
      jedaUlangMs: 0,
    });

  /** Saldo awal lewat jalur ledger sah (SELISIH_HARGA dari tagihan LUNAS grup donor terpisah). */
  const isiSaldo = async (akun: string, jumlahRp: number) => {
    const g = await satu(
      `INSERT INTO grup (kode_link, host_akun_id, zona_id, slot_kirim_id, gudang_id)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [kodeBaru(), akun, v("zona"), await slotBaru(600), v("g")],
    );
    const k = await satu(
      `INSERT INTO keranjang (akun_id, grup_id, status) VALUES ($1, $2, 'DIPAKAI_GRUP') RETURNING id`,
      [akun, g],
    );
    const p = await satu(
      `INSERT INTO peserta_grup (grup_id, akun_id, keranjang_id, peran) VALUES ($1, $2, $3, 'HOST') RETURNING id`,
      [g, akun, k],
    );
    await q(
      `UPDATE grup SET status = 'TAGIHAN_TERBIT', tagihan_diterbitkan_pada = now() WHERE id = $1`,
      [g],
    );
    const inv = await satu(
      `INSERT INTO invoice (nomor, grup_id, pembayar_akun_id, diterbitkan_pada, ttl_menit, kedaluwarsa_pada,
         subtotal_barang_rp, total_rp, saldo_dipakai_rp, sisa_bayar_rp)
       VALUES ($1, $2, $3, date_trunc('second', now()), 60, date_trunc('second', now()) + interval '60 minutes',
         $4, $4, 0, $4) RETURNING id`,
      [`DONOR-${hex()}`, g, akun, jumlahRp + 1],
    );
    await q(`INSERT INTO invoice_peserta (invoice_id, peserta_id, grup_id) VALUES ($1, $2, $3)`, [
      inv,
      p,
      g,
    ]);
    await q(
      `INSERT INTO baris_invoice (invoice_id, peserta_id, jenis, satuan_jual_id, nama_snapshot, qty,
         level_harga, harga_dibayar_rp, modal_snapshot_rp, versi_harga, bebas_ppn, ppn_faktor_pembilang,
         ppn_faktor_penyebut, nilai_rp)
       VALUES ($1, $2, 'BARANG', $3, 'Donor', 1, 'SATUAN', $4, 1, 'v-uji', true, 1, 1, $4)`,
      [inv, p, v("sj1"), jumlahRp + 1],
    );
    await q(`UPDATE invoice SET status = 'LUNAS', lunas_pada = now() WHERE id = $1`, [inv]);
    await db.transaction(async (tx) => {
      const r = await kredit(tx, {
        akunId: akun,
        jumlahRp,
        sumber: { jenis: "SELISIH_HARGA", invoiceId: inv, grupId: g, pesertaId: p },
      });
      if (!r.ok) throw new Error(r.kode);
    });
  };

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
    for (const [k, kode] of [
      ["dpA", "dp-j04-a"],
      ["dpB", "dp-j04-b"],
    ] as const) {
      id[k] = await satu(
        `INSERT INTO drop_point (kode_konfig, zona_id, gudang_id, nama, jam_ambil)
         VALUES ($1, $2, $3, $4, '08.00–17.00') RETURNING id`,
        [kode, v("zona"), v("g"), `Drop Point ${kode}`],
      );
    }
    await q(`UPDATE zona SET drop_point_pusat_id = $1, aktif = true WHERE id = $2`, [
      v("dpA"),
      v("zona"),
    ]);
    const p = await satu(
      `INSERT INTO produk (kategori_id, nama, bebas_ppn) SELECT id, 'Produk J04', true FROM kategori WHERE kode = 'gula' RETURNING id`,
    );
    const s = await satu(
      `INSERT INTO sku (produk_id, kode_sku, satuan_dasar) VALUES ($1, 'J04-1', 'pcs') RETURNING id`,
      [p],
    );
    id["sj1"] = await satu(
      `INSERT INTO satuan_jual (sku_id, jenis, isi_satuan_dasar, berat_gram, tayang)
       VALUES ($1, 'PCS_1', 1, 500, true) RETURNING id`,
      [s],
    );
    await q(
      `INSERT INTO modal_satuan_jual (satuan_jual_id, modal_rp, sumber, data_pada, disinkron_pada)
       VALUES ($1, 1000, 'MANUAL', now(), now())`,
      [v("sj1")],
    );
    await q(
      `INSERT INTO harga_level (satuan_jual_id, level, mode, harga_jual_rp) VALUES
         ($1, 'SATUAN', 'RUPIAH', 1200), ($1, 'MITRA_GROSIR', 'RUPIAH', 1100)`,
      [v("sj1")],
    );
    await q(
      `INSERT INTO stok_lokasi (sku_id, gudang_id, tersedia, data_pada, disinkron_pada)
       VALUES ($1, $2, 1000000, now(), now())`,
      [s, v("g")],
    );
    await q(`INSERT INTO konfigurasi (kunci, nilai) VALUES
      ('grup.minimum_belanja_rp', '5000'), ('invoice.ttl_menit', '${String(TTL)}'),
      ('pembayaran.tenggang_detik', '0')`);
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
    });
    // Koordinat FIKTIF: dp-b lebih dekat ke alamat uji (-6.295) daripada dp-a (-6.2).
    lokasi = {
      versi: 1,
      gudang: [{ kode: "g-j04", nama: "Pusat Uji", jenis: "PUSAT", lat: -6.2, lng: 106.8 }],
      zona: [
        {
          kode: "z-j04",
          namaKelurahan: "Kelurahan Uji",
          dropPoint: [
            { kode: "dp-j04-a", nama: "A", lat: -6.2, lng: 106.8, radiusMeter: 1000 },
            { kode: "dp-j04-b", nama: "B", lat: -6.3, lng: 106.8, radiusMeter: 1000 },
          ],
        },
      ],
    } as unknown as KonfigLokasi;
    checkout = buatLayanan();
  }, 120_000);

  afterAll(async () => {
    expect(await cariSelisihSaldo(db)).toEqual([]);
    await tutupDb(db);
    await sqlAdmin(`DROP DATABASE IF EXISTS ${namaDb} WITH (FORCE)`);
  });

  it("TC-NJ-17a: batas − 5 mnt → WA-06c sekali ke belum Siap (bukan CK-12 / tanpa barang), tanpa perubahan status", async () => {
    const g = await buatGrup(await slotBaru(3), [
      { host: true, siap: false },
      { siap: true },
      { siap: false, dicabut: "sendiri" },
      { siap: false, dicabut: 1 },
      { siap: false, barang: false },
    ]);
    const r1 = await jalankan();
    expect(r1.peringatan).toBe(2);
    await jalankan();
    expect(await jumlahOutbox("grup_peringatan_keluar", g.grupId)).toBe(2);
    const kunci = (
      await q(`SELECT kunci_idempotensi AS k, payload FROM outbox WHERE grup_id = $1 ORDER BY 1`, [
        g.grupId,
      ])
    ).map((x) => String(x["k"]));
    expect(kunci).toEqual(
      [
        `wa:grup_peringatan_keluar:grup:${g.grupId}:${g.akun[0] ?? ""}`,
        `wa:grup_peringatan_keluar:grup:${g.grupId}:${g.akun[2] ?? ""}`,
      ].sort(),
    );
    expect(
      await angka(
        `SELECT count(*)::int AS v FROM peserta_grup WHERE grup_id = $1 AND diperingatkan_pada IS NOT NULL`,
        [g.grupId],
      ),
    ).toBe(2);
    expect(await statusGrup(g.grupId)).toMatchObject({ status: "AKTIF" });
    expect(await jumlahTagihan(g.grupId)).toBe(0);
  });

  it("TC-NJ-17b/18: di batas belum Siap DIKELUARKAN + WA-06d; tagihan terbit otomatis (SISTEM, kedaluwarsa = cut-off)", async () => {
    const g = await buatGrup(await slotBaru(-1), [
      { host: true, siap: true },
      { siap: true },
      { siap: true },
      { siap: false, dicabut: "sendiri" },
    ]);
    const r = await jalankan();
    expect(r).toMatchObject({ terbit: 1, batal: 0, galat: 0 });
    expect(await statusPeserta(g.peserta[3] ?? "")).toBe("DIKELUARKAN");
    expect(await jumlahOutbox("grup_dikeluarkan_belum_siap", g.grupId)).toBe(1);
    expect(await statusGrup(g.grupId)).toMatchObject({ status: "TAGIHAN_TERBIT" });
    const inv = await q(
      `SELECT i.terbit_otomatis, i.kedaluwarsa_pada = s.cut_off_pada AS tepat, i.ttl_menit
         FROM invoice i JOIN grup g ON g.id = i.grup_id JOIN slot_kirim s ON s.id = g.slot_kirim_id
        WHERE i.grup_id = $1`,
      [g.grupId],
    );
    expect(inv).toHaveLength(3);
    expect(inv.every((i) => i["terbit_otomatis"] === true && i["tepat"] === true)).toBe(true);
    expect(await jumlahOutbox("tagihan_terbit", g.grupId)).toBe(3);
    const [a] = await q(
      `SELECT aktor, data FROM log_audit WHERE ref_id = $1 AND jenis = 'CHECKOUT_TAGIHAN_TERBIT'`,
      [g.grupId],
    );
    expect(a?.["aktor"]).toBe("SISTEM");
    expect(a?.["data"]).toMatchObject({ otomatis: true, caraBayar: "SENDIRI", dikeluarkan: 1 });
    expect(
      await angka(
        `SELECT count(*)::int AS v FROM job_run WHERE kunci = $1 AND status = 'SELESAI'`,
        [`terbit-otomatis:${g.grupId}:${g.slot}`],
      ),
    ).toBe(1);
    // Idempoten: run berikutnya tidak menambah apa pun.
    await jalankan();
    expect(await jumlahTagihan(g.grupId)).toBe(3);
    expect(await jumlahOutbox("tagihan_terbit", g.grupId)).toBe(3);
  });

  it("N-06: host berbarang belum Siap dikeluarkan; host pindah ke peserta sisa paling awal ber-akun AKTIF", async () => {
    const g = await buatGrup(await slotBaru(-1), [
      { host: true, siap: false },
      { siap: true, beku: true },
      { siap: true },
      { siap: true },
      { siap: true },
    ]);
    const r = await jalankan();
    expect(r.terbit).toBe(1);
    expect(await statusPeserta(g.peserta[0] ?? "")).toBe("DIKELUARKAN");
    expect(await statusGrup(g.grupId)).toMatchObject({
      status: "TAGIHAN_TERBIT",
      host_akun_id: g.akun[2],
    });
    expect(
      String(
        (await q(`SELECT peran FROM peserta_grup WHERE id = $1`, [g.peserta[2]]))[0]?.["peran"],
      ),
    ).toBe("HOST");
    // Akun beku tidak ditagih (B-13.2) dan tidak dikeluarkan.
    expect(await jumlahTagihan(g.grupId)).toBe(3);
    expect(await statusPeserta(g.peserta[1] ?? "")).toBe("AKTIF");
  });

  it("GR-04: host dikeluarkan dan sisa hanya akun beku → BATAL TIDAK_ADA_HOST_AKTIF, tanpa WA ke akun beku", async () => {
    const g = await buatGrup(await slotBaru(-1), [
      { host: true, siap: false },
      { siap: true, beku: true },
      { siap: true, beku: true },
    ]);
    const r = await jalankan();
    expect(r.batal).toBe(1);
    expect(await statusGrup(g.grupId)).toMatchObject({
      status: "BATAL",
      alasan_status: "TIDAK_ADA_HOST_AKTIF",
    });
    expect(await statusPeserta(g.peserta[0] ?? "")).toBe("DIKELUARKAN");
    expect(await statusPeserta(g.peserta[1] ?? "")).toBe("BATAL");
    expect(await jumlahOutbox("grup_batal", g.grupId)).toBe(0);
    expect(await jumlahOutbox("grup_dikeluarkan_belum_siap", g.grupId)).toBe(1);
  });

  it("CK-12: N kosong → Siap dicabut orang lain TIDAK dikeluarkan, ikut ditagih tanpa saldo; N diisi → hanya dalam N menit", async () => {
    const g = await buatGrup(await slotBaru(-1), [
      { host: true, siap: true },
      { siap: true },
      { siap: false, dicabut: 0, dicabutMenitLalu: 600 },
      { siap: false, dicabut: "sistem" },
    ]);
    expect((await jalankan()).terbit).toBe(1);
    expect(await statusPeserta(g.peserta[2] ?? "")).toBe("MENUNGGU_BAYAR");
    expect(await statusPeserta(g.peserta[3] ?? "")).toBe("MENUNGGU_BAYAR");
    expect(await jumlahTagihan(g.grupId)).toBe(4);
    expect(
      await angka(
        `SELECT COALESCE(sum(saldo_dipakai_rp), 0)::int AS v FROM invoice WHERE grup_id = $1`,
        [g.grupId],
      ),
    ).toBe(0);

    await q(`INSERT INTO konfigurasi (kunci, nilai) VALUES ('grup.perlindungan_siap_menit', '10')`);
    try {
      const h = await buatGrup(await slotBaru(-1), [
        { host: true, siap: true },
        { siap: true },
        { siap: true },
        // Dicabut 600 menit lalu oleh orang lain: di luar N = 10 → dikeluarkan.
        { siap: false, dicabut: 0, dicabutMenitLalu: 600 },
        // Dicabut 2 menit lalu (≤ batas − 10 karena batas 1 menit lalu? tidak: masih dalam jendela) → dilindungi.
        { siap: false, dicabut: 1, dicabutMenitLalu: 2 },
      ]);
      expect((await jalankan()).terbit).toBe(1);
      expect(await statusPeserta(h.peserta[3] ?? "")).toBe("DIKELUARKAN");
      expect(await statusPeserta(h.peserta[4] ?? "")).toBe("MENUNGGU_BAYAR");
    } finally {
      await q(`DELETE FROM konfigurasi WHERE kunci = 'grup.perlindungan_siap_menit'`);
    }
  });

  it("CK-11 pada terbit otomatis: saldo host hanya didebit lewat persetujuan Siap-nya (total ≤ disetujui)", async () => {
    const g = await buatGrup(await slotBaru(-1), [
      { host: true, siap: true, pakaiSaldo: true, siapTotalRp: 1_000_000 },
      { siap: true, pakaiSaldo: true, siapTotalRp: 1 },
      { siap: true },
    ]);
    await isiSaldo(g.akun[0] ?? "", 500);
    await isiSaldo(g.akun[1] ?? "", 500);
    expect((await jalankan()).terbit).toBe(1);
    const per = await q(
      `SELECT pembayar_akun_id AS a, saldo_dipakai_rp::int AS s FROM invoice WHERE grup_id = $1`,
      [g.grupId],
    );
    const saldo = new Map(per.map((x) => [String(x["a"]), Number(x["s"])]));
    expect(saldo.get(g.akun[0] ?? "")).toBe(500);
    // Total tagihan > total yang disetujui (1) → saldo tidak dipakai.
    expect(saldo.get(g.akun[1] ?? "")).toBe(0);
  });

  it("K-17/GR-02: setelah pengeluaran akun berbarang < 3 → BATAL TAGIHAN_TIDAK_TERBIT + WA-06d & WA-08b, tanpa tagihan", async () => {
    const g = await buatGrup(await slotBaru(-1), [
      { host: true, siap: true },
      { siap: true },
      { siap: false },
    ]);
    const r = await jalankan();
    expect(r.batal).toBe(1);
    expect(await statusGrup(g.grupId)).toMatchObject({
      status: "BATAL",
      alasan_status: "TAGIHAN_TIDAK_TERBIT",
    });
    expect(await statusPeserta(g.peserta[2] ?? "")).toBe("DIKELUARKAN");
    expect(await statusPeserta(g.peserta[0] ?? "")).toBe("BATAL");
    expect(await jumlahTagihan(g.grupId)).toBe(0);
    expect(await jumlahOutbox("grup_dikeluarkan_belum_siap", g.grupId)).toBe(1);
    expect(await jumlahOutbox("grup_batal", g.grupId)).toBe(2);
    const [wa] = await q(
      `SELECT kunci_idempotensi AS k, payload FROM outbox WHERE grup_id = $1 AND payload->>'template' = 'grup_batal' LIMIT 1`,
      [g.grupId],
    );
    expect(String(wa?.["k"])).toMatch(/^wa:grup_batal:grup:/);
    expect((wa?.["payload"] as { parameter: { alasan: string } }).parameter.alasan).toBe(
      "TAGIHAN_TIDAK_TERBIT",
    );
  });

  it("TC-NJ-19 / N-07: katalog (Gudang) tak terjangkau 3× dalam satu run → BATAL TERBIT_OTOMATIS_GAGAL + alert; run kedua tidak menerbitkan", async () => {
    let panggil = 0;
    const mati: Pick<LayananKatalog, "snapshot" | "snapshotSegar"> = {
      snapshot: () => Promise.reject(new Error("gudang mati")),
      snapshotSegar: (): Promise<SnapshotKatalog> => {
        panggil++;
        return Promise.reject(new Error("gudang mati"));
      },
    };
    const g = await buatGrup(await slotBaru(-1), [{ host: true }, {}, {}, { siap: false }]);
    const r = await jalankan({ checkout: buatLayanan({ katalog: mati }) });
    expect(r.batal).toBe(1);
    expect(panggil).toBe(3);
    expect(await statusGrup(g.grupId)).toMatchObject({
      status: "BATAL",
      alasan_status: "TERBIT_OTOMATIS_GAGAL",
    });
    expect(await statusPeserta(g.peserta[3] ?? "")).toBe("DIKELUARKAN");
    expect(await jumlahTagihan(g.grupId)).toBe(0);
    expect(
      await angka(
        `SELECT count(*)::int AS v FROM log_audit WHERE jenis = 'ALERT_TERBIT_OTOMATIS_GAGAL' AND ref_id = $1`,
        [g.grupId],
      ),
    ).toBe(1);
    const [audit] = await q(
      `SELECT data FROM log_audit WHERE jenis = 'J04_GRUP_BATAL' AND ref_id = $1`,
      [g.grupId],
    );
    expect(audit?.["data"]).toMatchObject({ kodeGalat: "KATALOG_TIDAK_TERSEDIA" });
    await jalankan();
    expect(await jumlahTagihan(g.grupId)).toBe(0);
  });

  it("N-07 permanen: SLOT_PENUH (kapasitas, O-09) → BATAL TERBIT_OTOMATIS_GAGAL tanpa retry", async () => {
    const g = await buatGrup(await slotBaru(-1, 1000), [{ host: true }, {}, {}]);
    const r = await jalankan();
    expect(r.batal).toBe(1);
    const [audit] = await q(
      `SELECT data FROM log_audit WHERE jenis = 'J04_GRUP_BATAL' AND ref_id = $1`,
      [g.grupId],
    );
    expect(audit?.["data"]).toMatchObject({
      kodeGalat: "SLOT_PENUH",
      alasan: "TERBIT_OTOMATIS_GAGAL",
    });
  });

  it("O-08: tarif tidak tersedia → peserta antar rumah dialihkan ke drop point terdekat (ongkir 0) + WA-04c", async () => {
    await q(`UPDATE armada SET aktif = false`);
    try {
      const g = await buatGrup(await slotBaru(-1), [{ host: true }, { antar: true }, {}]);
      const r = await jalankan();
      expect(r.terbit).toBe(1);
      const [p] = await q(
        `SELECT cara_kirim, alamat_id, drop_point_id, kirim_dialihkan_pada IS NOT NULL AS dialihkan
           FROM peserta_grup WHERE id = $1`,
        [g.peserta[1]],
      );
      expect(p).toMatchObject({
        cara_kirim: "DROP_POINT",
        alamat_id: null,
        drop_point_id: v("dpB"),
        dialihkan: true,
      });
      expect(
        await angka(
          `SELECT COALESCE(sum(ongkir_rp), 0)::int AS v FROM invoice WHERE grup_id = $1`,
          [g.grupId],
        ),
      ).toBe(0);
      const [wa] = await q(
        `SELECT kunci_idempotensi AS k, payload FROM outbox
          WHERE grup_id = $1 AND payload->>'template' = 'tagihan_kirim_dialihkan'`,
        [g.grupId],
      );
      expect(String(wa?.["k"])).toMatch(/^wa:tagihan_kirim_dialihkan:invoice:/);
      expect(
        (wa?.["payload"] as { parameter: { dropPointId: string } }).parameter.dropPointId,
      ).toBe(v("dpB"));
      // Keterangan di halaman pesanan (WA-04c membuka /pesanan/{peserta}).
      const det = await buatRepoStatusPesanan(db).detail(g.akun[1] ?? "", g.peserta[1] ?? "");
      expect(det).toMatchObject({ kirimDialihkan: true, caraKirim: "DROP_POINT" });
      expect(det?.namaDropPoint).toBe("Drop Point dp-j04-b");
    } finally {
      await q(`UPDATE armada SET aktif = true WHERE kode = 'MOTOR'`);
    }
  });

  it("TC-NJ-20: J-04 dijalankan dua kali bersamaan → satu set tagihan, WA tidak ganda", async () => {
    const g = await buatGrup(await slotBaru(-1), [{ host: true }, {}, {}, { siap: false }]);
    const hasil = await Promise.all([
      jalankan({ pemegang: "w1" }),
      jalankan({ pemegang: "w2" }),
      checkout.terbitkanOtomatis(g.grupId, g.slot, { jedaMs: 0 }),
    ]);
    expect(hasil.length).toBe(3);
    expect(await jumlahTagihan(g.grupId)).toBe(3);
    expect(await jumlahOutbox("tagihan_terbit", g.grupId)).toBe(3);
    expect(await jumlahOutbox("grup_dikeluarkan_belum_siap", g.grupId)).toBe(1);
  });

  it("balapan dengan terbit manual host di batas: manual ditolak (A-04), J-04 menerbitkan satu set", async () => {
    const g = await buatGrup(await slotBaru(-1), [{ host: true }, {}, {}]);
    const [manual, oto] = await Promise.allSettled([
      checkout.terbitkan(g.akun[0] ?? "", g.kode, {
        caraBayar: "SENDIRI",
        pakaiSaldo: false,
        kunci: null,
        totalDisetujuiRp: null,
      }),
      checkout.terbitkanOtomatis(g.grupId, g.slot, { jedaMs: 0 }),
    ]);
    // Manual setelah batas: ditolak A-04 (MELEWATI_BATAS_TERBIT) bila lebih dulu mengunci, atau hasil ULANG
    // (idempoten) bila J-04 sudah commit. Tidak pernah penerbitan BARU kedua.
    if (manual.status === "fulfilled") expect(manual.value?.jenis).toBe("ULANG");
    else expect(manual.reason).toMatchObject({ kode: "MELEWATI_BATAS_TERBIT" });
    expect(oto).toMatchObject({ status: "fulfilled", value: { jenis: "TERBIT" } });
    expect(await jumlahTagihan(g.grupId)).toBe(3);
  });

  it("terbit manual sebelum batas → J-04 DILEWATI tanpa efek", async () => {
    const slot = await slotBaru(-1);
    const g = await buatGrup(slot, [{ host: true }, {}, {}]);
    // Terbit manual saat masih sebelum batas: geser cut-off sementara.
    await q(`UPDATE slot_kirim SET cut_off_pada = now() + interval '2 hours' WHERE id = $1`, [
      slot,
    ]);
    const m = await checkout.terbitkan(g.akun[0] ?? "", g.kode, {
      caraBayar: "SENDIRI",
      pakaiSaldo: false,
      kunci: null,
      totalDisetujuiRp: null,
    });
    expect(m?.jenis).toBe("BARU");
    await q(`UPDATE slot_kirim SET cut_off_pada = now() + interval '59 minutes' WHERE id = $1`, [
      slot,
    ]);
    const h = await checkout.terbitkanOtomatis(g.grupId, slot, { jedaMs: 0 });
    expect(h).toMatchObject({ jenis: "DILEWATI", sebab: "SUDAH_TERBIT" });
    expect(await jumlahTagihan(g.grupId)).toBe(3);
    expect(
      await angka(`SELECT count(*)::int AS v FROM invoice WHERE grup_id = $1 AND terbit_otomatis`, [
        g.grupId,
      ]),
    ).toBe(0);
  });

  it("balapan dengan cut-off J-05 (G9): satu pemenang, keadaan akhir konsisten, tanpa deadlock", async () => {
    const g = await buatGrup(await slotBaru(-1), [{ host: true }, {}, {}]);
    const repoCutoff = buatRepoCutoff(db);
    const [oto, co] = await Promise.allSettled([
      checkout.terbitkanOtomatis(g.grupId, g.slot, { jedaMs: 0 }),
      (async () => {
        const ev = await repoCutoff.evaluasi(g.grupId, new Date());
        if (ev.jenis !== "BATAL_TANPA_TAGIHAN") return ev.jenis;
        return (await repoCutoff.terapkan({ grupId: g.grupId, sekarang: new Date() })).jenis;
      })(),
    ]);
    expect(oto.status).toBe("fulfilled");
    // Cut-off boleh kalah (keadaan berubah di bawah kunci), tetapi tidak pernah karena deadlock.
    if (co.status === "rejected") expect(String(co.reason)).not.toMatch(/deadlock|40P01/i);
    const s = await statusGrup(g.grupId);
    const n = await jumlahTagihan(g.grupId);
    if (s["status"] === "TAGIHAN_TERBIT") expect(n).toBe(3);
    else expect([s["status"], n]).toEqual(["BATAL", 0]);
  });

  it("lewat cut-off → J-04 tidak menyentuh grup (urusan J-05)", async () => {
    const g = await buatGrup(await slotBaru(-TTL - 1), [{ host: true }, {}, { siap: false }]);
    await jalankan();
    expect(await statusGrup(g.grupId)).toMatchObject({ status: "AKTIF" });
    expect(await checkout.terbitkanOtomatis(g.grupId, g.slot)).toMatchObject({
      jenis: "DILEWATI",
      sebab: "LEWAT_CUTOFF",
    });
    expect(await statusPeserta(g.peserta[2] ?? "")).toBe("AKTIF");
  });

  it("guard API setelah batas: Siap/tujuan ditolak MELEWATI_BATAS_TERBIT; cabut Siap mencatat pencabut (CK-12)", async () => {
    const repo = buatRepoCheckout(db, { sumberStok: "local", maksUmurDataMenit: 15 });
    const g = await buatGrup(await slotBaru(-1), [{ host: true }, {}, {}]);
    await expect(
      repo.ubahSiap({
        akunId: g.akun[1] ?? "",
        kode: g.kode,
        siap: false,
        pakaiSaldo: false,
        totalDisetujuiRp: null,
        sidikIsi: null,
        sekarang: new Date(),
      }),
    ).rejects.toSatisfy((e) => e instanceof GalatGrup && e.kode === "MELEWATI_BATAS_TERBIT");

    const h = await buatGrup(await slotBaru(30), [{ host: true }, {}, {}]);
    await repo.ubahTujuan({
      akunId: h.akun[1] ?? "",
      kode: h.kode,
      tujuan: { jenis: "DROP_POINT", dropPointId: v("dpB") },
      sekarang: new Date(),
    });
    const k = await q(
      `SELECT k.akun_id, k.siap_pada IS NULL AS dicabut, k.siap_dicabut_oleh_akun_id AS oleh
         FROM keranjang k WHERE k.grup_id = $1 ORDER BY k.akun_id`,
      [h.grupId],
    );
    expect(k.every((x) => x["dicabut"] === true && x["oleh"] === h.akun[1])).toBe(true);
    // Batal Siap sendiri → dicabut OLEH dirinya (tidak dilindungi).
    await q(`UPDATE keranjang SET siap_pada = now() WHERE grup_id = $1`, [h.grupId]);
    await repo.ubahSiap({
      akunId: h.akun[2] ?? "",
      kode: h.kode,
      siap: false,
      pakaiSaldo: false,
      totalDisetujuiRp: null,
      sidikIsi: null,
      sekarang: new Date(),
    });
    const [s] = await q(
      `SELECT siap_dicabut_oleh_akun_id AS oleh FROM keranjang WHERE grup_id = $1 AND akun_id = $2`,
      [h.grupId, h.akun[2]],
    );
    expect(s?.["oleh"]).toBe(h.akun[2]);
  });
});
