// Tes integrasi T-051 (pesanan individu "Beli sendiri" + COD) terhadap PostgreSQL 16 NYATA:
// rute /api/pesanan-individu → LayananPesananIndividu → RepoPesananIndividu, bayar T-029 (MOCK Xendit lokal),
// webhook T-030 (invoice individu tanpa grup), job TTL J-01 (individu dikedaluwarsakan, COD TIDAK disentuh),
// penerbitan COD (`cekKelayakanCodDalamTx` di dalam transaksi, event CodDiterbitkan), dan panel admin
// penyelesaian COD (login kata sandi + TOTP, izin per tindakan, TOTP ulang, four-eyes K-60, gagal antar /
// penolakan → batal + SALDO_BALIK). T-053a: WA individu (pembayaran diterima, tagihan kedaluwarsa, COD
// diterbitkan) lewat outbox + pengirim nyata (mode log). Jalan bila DATABASE_URL_TEST diisi.
// SEMUA ANGKA FIKTIF: harga/modal/tarif/TTL/batas = data uji, bukan angka NEKAT.
import { randomBytes } from "node:crypto";
import { buatPemeriksaTokenCallback, XenditGateway } from "@nekat/adapters";
import {
  buatDb,
  buatPembacaSnapshotInventori,
  buatRepoAdminKatalog,
  buatRepoAuthAdmin,
  buatRepoKatalog,
  buatRepoKonfirmasi,
  buatRepoOutboxWa,
  buatRepoPembayaran,
  buatRepoPenyelesaianCod,
  buatRepoPesananIndividu,
  buatRepoPengingatWa,
  buatRepoTtl,
  cariSelisihSaldo,
  jalankanMigrasi,
  jalankanSeed,
  kredit,
  tutupDb,
  type Db,
} from "@nekat/db";
import {
  kirimBatchWa,
  KONFIG_PENGINGAT_WA_BAWAAN,
  KONFIGURASI_HARGA_BAWAAN,
  LayananBayar,
  LayananKonfirmasi,
  sumberJarakGarisLurus,
  type HasilKirimWa,
  type PesanTemplate,
  type WhatsAppGateway,
} from "@nekat/domain";
import type { KonfigLokasi } from "@nekat/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  mulaiMockXendit,
  type MockXendit,
} from "../../../../packages/adapters/src/pembayaran/mock-xendit.test-util.js";
import { buatAdminBaru } from "../admin/buat-admin.js";
import { COOKIE_PRA, COOKIE_SESI } from "../admin/http-util.js";
import { buatRahasiaTotp, kodeTotp, langkahTotp } from "../admin/kripto.js";
import { LayananAuthAdmin } from "../admin/layanan-auth.js";
import { KONFIG_UJI } from "../admin/palsu.test-util.js";
import { buatApp } from "../app.js";
import { LayananKatalog } from "../katalog/layanan.js";
import { LayananPesananIndividu } from "./layanan.js";

const URL_ADMIN = process.env["DATABASE_URL_TEST"];
const TOKEN = "token-uji-individu" + "x".repeat(20);
const KUNCI_VERSI = "kunci-versi-uji-individu-" + "k".repeat(32);
const SCRYPT_UJI = { logN: 10, r: 8, p: 1 };
const SANDI = "kata-sandi-integrasi-individu";
const ORIGIN = "https://nekat.contoh";

interface Res {
  status: number;
  json: Record<string, unknown>;
}

function cookieDari(setCookie: string | string[] | undefined, nama: string): string {
  const daftar = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  for (const c of daftar) {
    const m = new RegExp(`^${nama}=([^;]*)`).exec(c);
    if (m?.[1]) return m[1];
  }
  return "";
}

describe.skipIf(!URL_ADMIN)("pesanan individu T-051 (PostgreSQL nyata)", () => {
  let db: Db;
  let app: ReturnType<typeof buatApp>;
  let mock: MockXendit;
  const namaDb = `nekat_uji_individu_${randomBytes(4).toString("hex")}`;
  const id: Record<string, string> = {};
  const v = (k: string) => id[k] ?? "";
  let nomorHp = 81900000000 + Math.floor(Math.random() * 100_000) * 10;
  let nEvent = 0;
  let nKunci = 0;
  let jam = new Date();
  const rahasiaOwner = buatRahasiaTotp();
  const rahasiaAdmin = buatRahasiaTotp();
  type Header = Record<string, string>;
  let owner: Header = {};
  let adm: Header = {};

  const q = async (s: string, p: unknown[] = []) =>
    (await db.$client.query<Record<string, unknown>>(s, p)).rows;
  const satu = async (s: string, p: unknown[] = []) => String((await q(s, p))[0]?.["id"]);
  const angka = async (s: string, p: unknown[] = []) => Number((await q(s, p))[0]?.["v"]);

  const minta = async (
    akun: string | null,
    method: "GET" | "POST",
    url: string,
    body?: unknown,
  ): Promise<Res> => {
    const r = await app.inject({
      method,
      url,
      headers: akun ? { "x-uji-akun": akun } : {},
      ...(body !== undefined ? { payload: body as Record<string, unknown> } : {}),
    });
    return { status: r.statusCode, json: r.body === "" ? {} : r.json<Record<string, unknown>>() };
  };

  const totp = (rahasia: Buffer) => {
    jam = new Date(jam.getTime() + 31_000);
    return kodeTotp(rahasia, langkahTotp(jam));
  };

  async function masuk(hp: string, rahasia: Buffer): Promise<Header> {
    const r1 = await app.inject({
      method: "POST",
      url: "/api/admin/masuk",
      headers: { origin: ORIGIN },
      payload: { nomorHp: hp, kataSandi: SANDI },
    });
    const pra = cookieDari(r1.headers["set-cookie"], COOKIE_PRA);
    const r2 = await app.inject({
      method: "POST",
      url: "/api/admin/masuk/totp",
      headers: {
        cookie: `${COOKIE_PRA}=${pra}`,
        "x-csrf-token": r1.json<{ csrfToken: string }>().csrfToken,
        origin: ORIGIN,
      },
      payload: { kode: totp(rahasia) },
    });
    expect(r2.statusCode).toBe(200);
    return {
      cookie: `${COOKIE_SESI}=${cookieDari(r2.headers["set-cookie"], COOKIE_SESI)}`,
      "x-csrf-token": r2.json<{ csrfToken: string }>().csrfToken,
      origin: ORIGIN,
    };
  }

  const admin = (h: Header | null, method: "GET" | "POST", url: string, payload?: object) =>
    app.inject({ method, url, headers: h ?? { origin: ORIGIN }, ...(payload ? { payload } : {}) });

  const buatAkun = () =>
    satu(
      `INSERT INTO akun (nomor_hp_e164, hp_hmac, hp_hmac_kunci_versi, hp_terverifikasi_pada)
       VALUES ($1, $2, 1, now()) RETURNING id`,
      [`+62${String(nomorHp++)}`, randomBytes(16)],
    );

  /** Akun LAYAK COD seperti job T-042: baris netral, lalu per minggu log → UPDATE (satu transaksi). */
  const akunLayak = async () => {
    const a = await buatAkun();
    const langkah = (m: number) => `
      INSERT INTO log_status_cod (akun_id, jenis, aktif_sebelum, aktif_sesudah, minggu_sebelum, minggu_sesudah, minggu_mulai, ambang_id)
        SELECT '${a}', 'EVALUASI_MINGGUAN', false, ${String(m === 3)}, ${String(m - 1)}, ${String(m)},
               DATE '2026-11-16' + ${String(m * 7)}, id
          FROM ambang_kpi_cod WHERE sumber = 'BAWAAN_KEPUTUSAN';
      UPDATE status_cod SET minggu_lolos_berturut = ${String(m)}, aktif = ${String(m === 3)} WHERE akun_id = '${a}';`;
    const c = await db.$client.connect();
    try {
      await c.query("BEGIN");
      await c.query(
        `INSERT INTO status_cod (akun_id) VALUES ('${a}'); ${langkah(1)} ${langkah(2)} ${langkah(3)}`,
      );
      await c.query("COMMIT");
    } finally {
      c.release();
    }
    return a;
  };

  const alamat = (akun: string, zona = "zona1") =>
    satu(
      `INSERT INTO alamat (akun_id, zona_id, label, alamat_teks, lat, lng)
       VALUES ($1, $2, 'Rumah', 'Jalan Palsu 1', -6.2010, 106.8010) RETURNING id`,
      [akun, v(zona)],
    );

  let nDonor = 7000;
  const kodeDonor = () => {
    const abjad = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let n = nDonor++;
    let kode = "";
    for (let i = 0; i < 6; i++) {
      kode += abjad[n % abjad.length] ?? "A";
      n = Math.floor(n / abjad.length);
    }
    return kode;
  };

  /** Saldo awal lewat jalur ledger sah (SELISIH_HARGA dari tagihan LUNAS grup donor). */
  const isiSaldo = async (akun: string, jumlahRp: number) => {
    const g = await satu(
      `INSERT INTO grup (kode_link, host_akun_id, zona_id, slot_kirim_id, gudang_id)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [kodeDonor(), akun, v("zona1"), v("slotDonor"), v("g")],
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
      [`DONOR-${randomBytes(4).toString("hex")}`, g, akun, jumlahRp + 1],
    );
    await q(`INSERT INTO invoice_peserta (invoice_id, peserta_id, grup_id) VALUES ($1, $2, $3)`, [
      inv,
      p,
      g,
    ]);
    await q(
      `INSERT INTO baris_invoice (invoice_id, peserta_id, jenis, satuan_jual_id, nama_snapshot, qty,
         level_harga, harga_dibayar_rp, modal_snapshot_rp, versi_harga, bebas_ppn, ppn_faktor_pembilang, ppn_faktor_penyebut, nilai_rp)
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

  const dp = () => ({ jenis: "DROP_POINT", dropPointId: v("dp1") });
  const kunci = () => `uji-individu-${String(++nKunci)}-${randomBytes(3).toString("hex")}`;
  const pratinjau = (akun: string, tujuan: object, baris = [{ satuanJualId: v("sj1"), qty: 2 }]) =>
    minta(akun, "POST", "/api/pesanan-individu/pratinjau", { baris, tujuan });
  const totalPratinjau = async (
    akun: string,
    tujuan: object,
    baris?: { satuanJualId: string; qty: number }[],
  ) => ((await pratinjau(akun, tujuan, baris)).json["rincian"] as { totalRp: number }).totalRp;
  const terbit = async (
    akun: string,
    o: {
      tujuan?: object;
      metode?: "XENDIT" | "COD";
      pakaiSaldo?: boolean;
      baris?: { satuanJualId: string; qty: number }[];
      kunci?: string;
      total?: number;
      slot?: string;
    } = {},
  ) => {
    const tujuan = o.tujuan ?? dp();
    const baris = o.baris ?? [{ satuanJualId: v("sj1"), qty: 2 }];
    return minta(akun, "POST", "/api/pesanan-individu", {
      baris,
      tujuan,
      slotId: v(o.slot ?? "slot"),
      metode: o.metode ?? "XENDIT",
      pakaiSaldo: o.pakaiSaldo ?? false,
      totalDilihatRp: o.total ?? (await totalPratinjau(akun, tujuan, baris)),
      kunciIdempotensi: o.kunci ?? kunci(),
    });
  };
  const pesanan = (r: Res) =>
    r.json["pesanan"] as {
      invoiceId: string;
      status: string;
      metodeBayar: string;
      totalRp: number;
      saldoDipakaiRp: number;
      sisaBayarRp: number;
      kedaluwarsaPada: string | null;
      ongkirRp: number;
    };

  /** Bayar QRIS (T-029 → mock Xendit) lalu webhook PAID (T-030). */
  /** POST bayar QRIS → id pembayaran MENUNGGU (mock Xendit). */
  const mulaiBayarQris = async (akun: string, invoiceId: string) => {
    const b = await minta(akun, "POST", `/api/tagihan/${invoiceId}/bayar`, { metode: "QRIS" });
    expect(b.status).toBe(200);
    const [p] = await q(`SELECT id FROM pembayaran WHERE invoice_id = $1`, [invoiceId]);
    return String(p?.["id"]);
  };
  /** Mock Xendit menandai PAID lalu webhook SUCCEEDED dikirim; mengembalikan respons webhook. */
  const kirimPaid = async (pid: string) => {
    const [p] = await q(`SELECT xendit_ref, jumlah_rp FROM pembayaran WHERE id = $1`, [pid]);
    mock.bayar(pid);
    const wh = await app.inject({
      method: "POST",
      url: "/api/webhook/xendit",
      headers: {
        "content-type": "application/json",
        "x-callback-token": TOKEN,
        "webhook-id": `wh-ind-${String(++nEvent)}`,
      },
      payload: JSON.stringify({
        event: "payment.capture",
        business_id: "bisnis-uji",
        created: new Date().toISOString(),
        data: {
          payment_id: `py-ind-${String(nEvent)}`,
          payment_request_id: p?.["xendit_ref"],
          reference_id: pid,
          status: "SUCCEEDED",
          request_amount: Number(p?.["jumlah_rp"]),
          currency: "IDR",
          channel_code: "QRIS",
        },
      }),
    });
    expect(wh.statusCode).toBe(200);
    return wh.json<{ hasil: string }>();
  };
  const bayarLunas = async (akun: string, invoiceId: string) => {
    await kirimPaid(await mulaiBayarQris(akun, invoiceId));
  };

  /** Invarian uang & snapshot satu invoice individu. */
  const periksaInvarian = async (invoiceId: string) => {
    const [i] = await q(
      `SELECT total_rp::bigint AS total, subtotal_barang_rp AS sub, ongkir_rp AS ong, saldo_dipakai_rp AS sal,
              sisa_bayar_rp AS sisa, grup_id, jenis_pesanan FROM invoice WHERE id = $1`,
      [invoiceId],
    );
    expect(i?.["grup_id"]).toBeNull();
    expect(i?.["jenis_pesanan"]).toBe("INDIVIDU");
    const t = Number(i?.["total"]);
    expect(t).toBe(Number(i?.["sub"]) + Number(i?.["ong"]));
    expect(Number(i?.["sisa"])).toBe(t - Number(i?.["sal"]));
    expect(
      await angka(
        `SELECT COALESCE(SUM(nilai_rp), 0)::bigint AS v FROM baris_invoice WHERE invoice_id = $1`,
        [invoiceId],
      ),
    ).toBe(t);
    expect(
      await angka(
        `SELECT count(*)::int AS v FROM baris_invoice b LEFT JOIN reservasi_stok r ON r.baris_invoice_id = b.id
          WHERE b.invoice_id = $1 AND b.jenis = 'BARANG' AND (r.id IS NULL OR b.peserta_id IS NOT NULL
                OR b.harga_dibayar_rp <= b.modal_snapshot_rp OR b.versi_harga !~ '^hv1:[0-9a-f]{16}$')`,
        [invoiceId],
      ),
    ).toBe(0);
    expect(await cariSelisihSaldo(db)).toEqual([]);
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

    id["g"] = await satu(
      `INSERT INTO gudang (kode_konfig, nama, jenis) VALUES ('g-ind', 'Pusat Uji', 'PUSAT') RETURNING id`,
    );
    for (const z of ["1", "2"]) {
      id[`zona${z}`] = await satu(
        `INSERT INTO zona (kode_konfig, nama_kelurahan, gudang_id) VALUES ($1, $2, $3) RETURNING id`,
        [`z-ind-${z}`, `Kelurahan Uji ${z}`, v("g")],
      );
      id[`dp${z}`] = await satu(
        `INSERT INTO drop_point (kode_konfig, zona_id, gudang_id, nama, jam_ambil)
         VALUES ($1, $2, $3, $4, '08.00–17.00') RETURNING id`,
        [`dp-ind-${z}`, v(`zona${z}`), v("g"), `Drop Point Uji ${z}`],
      );
      await q(`UPDATE zona SET drop_point_pusat_id = $1, aktif = true WHERE id = $2`, [
        v(`dp${z}`),
        v(`zona${z}`),
      ]);
    }
    for (const [k, mulai, zona] of [
      ["slot", "09:00", "zona1"],
      ["slotDonor", "10:00", "zona1"],
      ["slotZona2", "09:00", "zona2"],
    ] as const) {
      id[k] = await satu(
        `INSERT INTO slot_kirim (zona_id, tanggal, mulai, selesai, cut_off_pada)
         VALUES ($1, '2099-01-02', $2, '23:00', '2099-01-01T00:00:00Z') RETURNING id`,
        [v(zona), mulai],
      );
    }
    // Produk bebas PPN fiktif: Satuan 1.200 / Mitra 1.100, modal 1.000, berat 500 g. sjTanpaSatuan: sel SATUAN
    // kosong (tidak bisa dibeli sendiri). sjTerbatas: stok 3.
    for (const [k, stok, satuan] of [
      ["sj1", 100_000, true],
      ["sjTerbatas", 3, true],
      ["sjTanpaSatuan", 100_000, false],
    ] as const) {
      const p = await satu(
        `INSERT INTO produk (kategori_id, nama, bebas_ppn) SELECT id, $1, true FROM kategori WHERE kode = 'gula' RETURNING id`,
        [`Produk ${k}`],
      );
      const s = await satu(
        `INSERT INTO sku (produk_id, kode_sku, satuan_dasar) VALUES ($1, $2, 'pcs') RETURNING id`,
        [p, `IND-${k}`],
      );
      id[k] = await satu(
        `INSERT INTO satuan_jual (sku_id, jenis, isi_satuan_dasar, berat_gram, tayang)
         VALUES ($1, 'PCS_1', 1, 500, true) RETURNING id`,
        [s],
      );
      await q(
        `INSERT INTO modal_satuan_jual (satuan_jual_id, modal_rp, sumber, data_pada, disinkron_pada)
         VALUES ($1, 1000, 'MANUAL', now(), now())`,
        [v(k)],
      );
      if (satuan) {
        await q(
          `INSERT INTO harga_level (satuan_jual_id, level, mode, harga_jual_rp) VALUES
             ($1, 'SATUAN', 'RUPIAH', 1200), ($1, 'MITRA_GROSIR', 'RUPIAH', 1100)`,
          [v(k)],
        );
      } else {
        await q(
          `INSERT INTO harga_level (satuan_jual_id, level, mode, harga_jual_rp) VALUES ($1, 'MITRA_GROSIR', 'RUPIAH', 1100)`,
          [v(k)],
        );
      }
      await q(
        `INSERT INTO stok_lokasi (sku_id, gudang_id, tersedia, data_pada, disinkron_pada)
         VALUES ($1, $2, $3, now(), now())`,
        [s, v("g"), stok],
      );
    }
    await q(`INSERT INTO konfigurasi (kunci, nilai) VALUES
      ('invoice.ttl_menit', '60'), ('pembayaran.tenggang_detik', '0')`);
    await q(`UPDATE armada SET kapasitas_gram = 100000, aktif = true WHERE kode = 'MOTOR'`);
    // AL-02: ongkir minimum zona diisi 0 (data uji = tanpa batas bawah); kosong = antar rumah nonaktif.
    await q(`UPDATE zona SET ongkir_minimum_rp = 0`);
    await q(`INSERT INTO tarif_armada (armada_kode, tarif_dasar_rp, tarif_per_kg_rp, tarif_per_km_rp,
               sumber_adapter, berlaku_mulai) VALUES ('MOTOR', 5000, 1000, 2000, 'ADMIN', now() - interval '1 minute')`);

    for (const [hp, peran, rahasia] of [
      ["+6281300005101", "owner", rahasiaOwner],
      ["+6281300005102", "admin", rahasiaAdmin],
    ] as const) {
      await buatAdminBaru(
        buatRepoAuthAdmin(db),
        KONFIG_UJI,
        {
          nama: `Uji ${peran}`,
          nomorHpE164: hp,
          peran,
          kataSandi: SANDI,
          rahasiaTotp: rahasia,
          kodeKonfirmasi: kodeTotp(rahasia, langkahTotp(jam)),
        },
        { sekarang: jam, scrypt: SCRYPT_UJI },
      );
    }

    const katalog = new LayananKatalog({
      repo: buatRepoKatalog(db),
      snapshot: buatPembacaSnapshotInventori(db),
      sumber: "local",
      konfigurasiHarga: KONFIGURASI_HARGA_BAWAAN,
      maksUmurDataMenit: 15,
      cacheMs: 0,
    });
    const lokasi = {
      versi: 1,
      gudang: [{ kode: "g-ind", nama: "Pusat Uji", jenis: "PUSAT", lat: -6.2, lng: 106.8 }],
      zona: [],
    } as unknown as KonfigLokasi;
    mock = await mulaiMockXendit();
    const gateway = new XenditGateway({
      mode: "test",
      ambilKunci: () => mock.kunci,
      kanalVa: ["BNI"],
      baseUrlUntukTes: mock.url,
      timeoutMs: { buat: 800, cek: 800, batal: 800 },
    });
    const repoBayar = buatRepoPembayaran(db);
    // Pengganti sesi T-016 HANYA untuk tes.
    const autentikasi = (req: { headers: Record<string, unknown> }) => {
      const h = req.headers["x-uji-akun"];
      return Promise.resolve(typeof h === "string" ? { akunId: h } : null);
    };
    app = buatApp({
      logger: false,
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
        batas: { permintaanPerAkunPerMenit: 10_000, terbitPerAkunPerMenit: 10_000 },
      },
      tagihan: {
        repoBaca: repoBayar,
        layanan: new LayananBayar({ repo: repoBayar, gateway, namaMerchant: "PT Uji Merchant" }),
        autentikasi,
        batasBayarPerAkunPerMenit: 1_000,
      },
      webhookXendit: {
        layanan: new LayananKonfirmasi({ repo: buatRepoKonfirmasi(db), gateway }),
        periksaToken: buatPemeriksaTokenCallback(TOKEN),
      },
      admin: {
        auth: new LayananAuthAdmin({
          repo: buatRepoAuthAdmin(db),
          konfig: KONFIG_UJI,
          sekarang: () => jam,
          scrypt: SCRYPT_UJI,
        }),
        katalog: buatRepoAdminKatalog(db),
        codPesanan: buatRepoPenyelesaianCod(db),
        sumberInventori: "local",
        originDiizinkan: KONFIG_UJI.originDiizinkan,
      },
    });
    owner = await masuk("+6281300005101", rahasiaOwner);
    adm = await masuk("+6281300005102", rahasiaAdmin);
  }, 60_000);

  afterAll(async () => {
    await app.close();
    await mock.tutup();
    await tutupDb(db);
    const a = buatDb(URL_ADMIN ?? "");
    await a.$client.query(`DROP DATABASE IF EXISTS ${namaDb} WITH (FORCE)`);
    await tutupDb(a);
  });

  it("migrasi 0022: izin per tindakan, CHECK jenis/metode/grup, COD tanpa TTL, peserta NULL hanya individu", async () => {
    const izin = await q(
      `SELECT peran_kode || ':' || izin_kode AS x FROM peran_izin
        WHERE izin_kode IN ('cod.tunai_catat', 'cod.tunai_setujui', 'cod.antar_catat') ORDER BY 1`,
    );
    expect(izin.map((r) => r["x"])).toEqual([
      "admin:cod.antar_catat",
      "admin:cod.tunai_catat",
      "admin:cod.tunai_setujui",
      // T-072 AG-01: operasional_senior = izin admin.
      "operasional_senior:cod.antar_catat",
      "operasional_senior:cod.tunai_catat",
      "operasional_senior:cod.tunai_setujui",
      "owner:cod.antar_catat",
      "owner:cod.tunai_catat",
      "owner:cod.tunai_setujui",
    ]);
    // Konfigurasi bisnis K-60 & jadwal ulang TIDAK diisi migrasi (agen tidak mengisi angka).
    expect(
      await q(
        `SELECT kunci FROM konfigurasi WHERE kunci IN ('cod.ambang_four_eyes_rp', 'cod.maks_jadwal_ulang')`,
      ),
    ).toEqual([]);
    const akun = await buatAkun();
    const tolak = async (sql: string) => {
      try {
        await q(sql);
        return "LOLOS";
      } catch (e) {
        return e instanceof Error ? e.message : String(e);
      }
    };
    const dasar = (kolom: string, nilai: string) => `
      INSERT INTO invoice (nomor, pembayar_akun_id, diterbitkan_pada, total_rp, sisa_bayar_rp ${kolom})
      VALUES ('X-${randomBytes(3).toString("hex")}', '${akun}', now(), 0, 0 ${nilai})`;
    // GRUP tanpa grup_id, COD di grup, COD dengan TTL, XENDIT tanpa TTL → ditolak.
    expect(
      await tolak(dasar(", ttl_menit, kedaluwarsa_pada", ", 60, now() + interval '60 minutes'")),
    ).toMatch(/invoice_grup_sesuai_jenis/);
    expect(
      await tolak(
        dasar(
          ", jenis_pesanan, metode_bayar, ttl_menit, kedaluwarsa_pada",
          ", 'INDIVIDU', 'COD', 60, now() + interval '60 minutes'",
        ),
      ),
    ).toMatch(/invoice_ttl_sesuai_metode/);
    expect(await tolak(dasar(", jenis_pesanan", ", 'INDIVIDU'"))).toMatch(
      /invoice_ttl_sesuai_metode/,
    );
  });

  it("tanpa autentikasi → 401 untuk semua rute pesanan individu", async () => {
    for (const [m, u] of [
      ["POST", "/api/pesanan-individu/pratinjau"],
      ["POST", "/api/pesanan-individu"],
      ["GET", "/api/pesanan-individu"],
      ["GET", "/api/pesanan-individu/0190f1a2-0000-7000-8000-00000000a0a4"],
    ] as const) {
      const r = await minta(null, m, u, m === "GET" ? undefined : {});
      expect(r.status, `${m} ${u}`).toBe(401);
    }
  });

  it("pratinjau: harga SATUAN (engine kartu), slot zona tujuan, COD tidak layak tanpa batas; body ketat", async () => {
    const akun = await buatAkun();
    const r = await pratinjau(akun, dp());
    expect(r.status).toBe(200);
    expect(r.json["rincian"]).toMatchObject({
      baris: [
        { satuanJualId: v("sj1"), qty: 2, hargaRp: 1200, jenisHarga: "SATUAN", subtotalRp: 2400 },
      ],
      subtotalBarangRp: 2400,
      ongkirRp: 0,
      biayaAdminRp: 0,
      potonganRp: 0,
      totalRp: 2400,
    });
    expect((r.json["slot"] as { id: string }[]).map((s) => s.id)).toEqual(
      expect.arrayContaining([v("slot")]),
    );
    expect((r.json["slot"] as { id: string }[]).map((s) => s.id)).not.toContain(v("slotZona2"));
    expect(r.json["metode"]).toEqual({
      xendit: { tersedia: true },
      cod: {
        tersedia: false,
        kode: "COD_TIDAK_LAYAK",
        pesan: expect.any(String) as string,
        batasRp: null,
      },
    });
    // LG-01: web memakai kode drop point (zona terpilih) — hasil sama dengan id.
    const viaKode = await pratinjau(akun, { jenis: "DROP_POINT", dropPointKode: "dp-ind-1" });
    expect(viaKode.json["rincian"]).toEqual(r.json["rincian"]);
    // Harga/nominal dari klien → 400 (body ketat).
    const harga = await minta(akun, "POST", "/api/pesanan-individu/pratinjau", {
      baris: [{ satuanJualId: v("sj1"), qty: 1, hargaRp: 1 }],
      tujuan: dp(),
    });
    expect(harga.status).toBe(400);
    // Sel SATUAN kosong → tidak bisa dibeli sendiri (masalah, tanpa rincian).
    const tanpa = await pratinjau(akun, dp(), [{ satuanJualId: v("sjTanpaSatuan"), qty: 1 }]);
    expect(tanpa.json["rincian"]).toBeNull();
    expect(tanpa.json["masalah"]).toMatchObject({ kode: "PRODUK_TIDAK_TAYANG" });
  });

  it("Xendit: terbit (drop point) → idempoten per kunci → bayar QRIS + webhook → LUNAS tanpa grup", async () => {
    const akun = await buatAkun();
    const k = kunci();
    const r = await terbit(akun, { kunci: k });
    expect(r.status).toBe(201);
    const p = pesanan(r);
    expect(p).toMatchObject({
      status: "DITERBITKAN",
      metodeBayar: "XENDIT",
      totalRp: 2400,
      sisaBayarRp: 2400,
    });
    expect(p.kedaluwarsaPada).not.toBeNull();
    await periksaInvarian(p.invoiceId);
    // Kunci sama, isi sama → 200 pesanan yang sama; isi beda → 409 KUNCI_DIPAKAI; tetap satu pesanan.
    const ulang = await terbit(akun, { kunci: k });
    expect(ulang.status).toBe(200);
    expect(ulang.json["ulang"]).toBe(true);
    expect(pesanan(ulang).invoiceId).toBe(p.invoiceId);
    const beda = await terbit(akun, { kunci: k, baris: [{ satuanJualId: v("sj1"), qty: 3 }] });
    expect(beda.status).toBe(409);
    expect(beda.json["kode"]).toBe("KUNCI_DIPAKAI");
    expect(
      await angka(`SELECT count(*)::int AS v FROM pesanan_individu WHERE akun_id = $1`, [akun]),
    ).toBe(1);
    // COD lewat rute bayar → 422 jelas (COD dipilih saat checkout).
    const codBayar = await minta(akun, "POST", `/api/tagihan/${p.invoiceId}/bayar`, {
      metode: "COD",
    });
    expect(codBayar.status).toBe(422);
    expect(codBayar.json["kode"]).toBe("COD_DIPILIH_SAAT_CHECKOUT");

    await bayarLunas(akun, p.invoiceId);
    const d = await minta(akun, "GET", `/api/pesanan-individu/${p.invoiceId}`);
    expect(d.status).toBe(200);
    expect(d.json["status"]).toBe("LUNAS");
    expect(
      await angka(
        `SELECT count(*)::int AS v FROM log_audit WHERE jenis = 'PESANAN_INDIVIDU_LUNAS' AND ref_id = $1`,
        [p.invoiceId],
      ),
    ).toBe(1);
    // Akun lain → 404 identik.
    const lain = await buatAkun();
    expect((await minta(lain, "GET", `/api/pesanan-individu/${p.invoiceId}`)).status).toBe(404);
    const daftar = await minta(akun, "GET", "/api/pesanan-individu");
    expect((daftar.json["pesanan"] as { invoiceId: string }[]).map((x) => x.invoiceId)).toContain(
      p.invoiceId,
    );
  });

  it("probe R4 & guard: total beda → 409 CHECKOUT_BERUBAH; slot zona lain → 409; stok kurang → 422; TTL kosong → 503", async () => {
    const akun = await buatAkun();
    const r1 = await terbit(akun, { total: 1 });
    expect(r1.status).toBe(409);
    expect(r1.json).toMatchObject({ kode: "CHECKOUT_BERUBAH", rincian: { totalTerbaruRp: 2400 } });
    expect((await terbit(akun, { slot: "slotZona2" })).json["kode"]).toBe("SLOT_TIDAK_TERSEDIA");
    const stok = await terbit(akun, {
      baris: [{ satuanJualId: v("sjTerbatas"), qty: 4 }],
      total: 4800,
    });
    expect(stok.status).toBe(422);
    expect(stok.json["kode"]).toBe("STOK_KURANG");
    await q(`UPDATE konfigurasi SET nilai = NULL WHERE kunci = 'invoice.ttl_menit'`);
    try {
      const ttl = await terbit(akun);
      expect(ttl.status).toBe(503);
      expect(ttl.json["kode"]).toBe("KONFIGURASI_BELUM_SIAP");
      expect(((await pratinjau(akun, dp())).json["metode"] as { xendit: object }).xendit).toEqual({
        tersedia: false,
      });
    } finally {
      await q(`UPDATE konfigurasi SET nilai = '60' WHERE kunci = 'invoice.ttl_menit'`);
    }
    expect(
      await angka(`SELECT count(*)::int AS v FROM pesanan_individu WHERE akun_id = $1`, [akun]),
    ).toBe(0);
  });

  it("paralel: dua permintaan dengan kunci sama → satu pesanan (201 + 200 ulang); saldo didebit sekali", async () => {
    const akun = await buatAkun();
    await isiSaldo(akun, 500);
    const k = kunci();
    const total = await totalPratinjau(akun, dp());
    const [a, b] = await Promise.all([
      terbit(akun, { kunci: k, total, pakaiSaldo: true }),
      terbit(akun, { kunci: k, total, pakaiSaldo: true }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 201]);
    expect(pesanan(a).invoiceId).toBe(pesanan(b).invoiceId);
    expect(
      await angka(`SELECT count(*)::int AS v FROM pesanan_individu WHERE akun_id = $1`, [akun]),
    ).toBe(1);
    expect(await angka(`SELECT saldo_rp AS v FROM akun_saldo WHERE akun_id = $1`, [akun])).toBe(0);
    await periksaInvarian(pesanan(a).invoiceId);
  });

  it("saldo menutup penuh → LUNAS seketika (I2), tanpa Xendit", async () => {
    const akun = await buatAkun();
    await isiSaldo(akun, 10_000);
    const r = await terbit(akun, { pakaiSaldo: true });
    expect(r.status).toBe(201);
    expect(pesanan(r)).toMatchObject({ status: "LUNAS", saldoDipakaiRp: 2400, sisaBayarRp: 0 });
    await periksaInvarian(pesanan(r).invoiceId);
  });

  it("TTL J-01: invoice individu Xendit dikedaluwarsakan (reservasi dilepas, saldo kembali); COD tidak pernah disapu", async () => {
    const akun = await buatAkun();
    await isiSaldo(akun, 1_000);
    const r = await terbit(akun, { pakaiSaldo: true });
    const p = pesanan(r);
    expect(p).toMatchObject({ status: "DITERBITKAN", saldoDipakaiRp: 1000, sisaBayarRp: 1400 });
    const repo = buatRepoTtl(db);
    const nanti = new Date(Date.now() + 3 * 3_600_000);
    const sapu = await repo.sapuJatuhTempo(nanti, 0, 1_000);
    expect(sapu.map((x) => x.invoiceId)).toContain(p.invoiceId);
    const ring = await repo.ringkasan(p.invoiceId);
    expect(ring).toMatchObject({ grupId: null, cod: false, status: "DITERBITKAN" });
    const h = await repo.kedaluwarsakan({
      invoiceId: p.invoiceId,
      sekarang: nanti,
      tenggangDetik: 0,
      diperiksa: [],
      gagalDitutup: [],
    });
    expect(h).toMatchObject({ jenis: "KEDALUWARSA", grupId: null, saldoBalikRp: 1000 });
    expect(
      await angka(
        `SELECT count(*)::int AS v FROM reservasi_stok r JOIN baris_invoice b ON b.id = r.baris_invoice_id
          WHERE b.invoice_id = $1 AND r.status <> 'DILEPAS'`,
        [p.invoiceId],
      ),
    ).toBe(0);
    expect(await angka(`SELECT saldo_rp AS v FROM akun_saldo WHERE akun_id = $1`, [akun])).toBe(
      1000,
    );
    expect(await cariSelisihSaldo(db)).toEqual([]);

    // COD: tidak pernah masuk sapuan, ringkasan menandai COD, transaksi kedaluwarsa melewatinya.
    const layak = await akunLayak();
    const cod = pesanan(
      await terbit(layak, {
        metode: "COD",
        tujuan: { jenis: "ALAMAT", alamatId: await alamat(layak) },
      }),
    );
    const jauh = new Date(Date.now() + 400 * 86_400_000);
    expect((await repo.sapuJatuhTempo(jauh, 0, 10_000)).map((x) => x.invoiceId)).not.toContain(
      cod.invoiceId,
    );
    expect(await repo.ringkasan(cod.invoiceId)).toMatchObject({ cod: true });
    expect(
      await repo.kedaluwarsakan({
        invoiceId: cod.invoiceId,
        sekarang: jauh,
        tenggangDetik: 0,
        diperiksa: [],
        gagalDitutup: [],
      }),
    ).toEqual({ jenis: "DILEWATI", status: "COD" });
  });

  it("K-47 individu (T-061): PAID dalam TTL tiba setelah J-01 → LUNAS_TERLAMBAT, nominal penuh ke saldo sekali, WA-15i sekali", async () => {
    const akun = await buatAkun();
    await q(
      `INSERT INTO akun_notifikasi (akun_id, wa_optin_pada, wa_optin_sumber) VALUES ($1, now(), 'LOGIN_OTP')`,
      [akun],
    );
    await isiSaldo(akun, 1_000);
    const p = pesanan(await terbit(akun, { pakaiSaldo: true }));
    const pid = await mulaiBayarQris(akun, p.invoiceId);
    // J-01 sudah memeriksa gateway (belum bayar) lalu mengedaluwarsakan; pembeli ternyata membayar tepat waktu.
    const h = await buatRepoTtl(db).kedaluwarsakan({
      invoiceId: p.invoiceId,
      sekarang: new Date(Date.now() + 3 * 3_600_000),
      tenggangDetik: 0,
      diperiksa: [pid],
      gagalDitutup: [],
    });
    expect(h).toMatchObject({ jenis: "KEDALUWARSA", saldoBalikRp: 1000 });
    expect(await kirimPaid(pid)).toEqual({ hasil: "TERLAMBAT" });
    expect(await kirimPaid(pid)).toEqual({ hasil: "DUPLIKAT" });
    const [b] = await q(`SELECT status, jumlah_rp FROM pembayaran WHERE id = $1`, [pid]);
    expect(b?.["status"]).toBe("LUNAS_TERLAMBAT");
    const jumlah = Number(b?.["jumlah_rp"]);
    expect(
      await angka(
        `SELECT count(*)::int AS v FROM ledger_saldo WHERE jenis = 'BAYAR_TERLAMBAT' AND akun_id = $1`,
        [akun],
      ),
    ).toBe(1);
    // Saldo = poin kembali (SALDO_BALIK) + seluruh nominal Xendit (BAYAR_TERLAMBAT); invoice tetap KEDALUWARSA.
    expect(await angka(`SELECT saldo_rp AS v FROM akun_saldo WHERE akun_id = $1`, [akun])).toBe(
      1000 + jumlah,
    );
    expect((await minta(akun, "GET", `/api/pesanan-individu/${p.invoiceId}`)).json).toMatchObject({
      status: "KEDALUWARSA",
    });
    const wa = await q(
      `SELECT kunci_idempotensi, grup_id, payload FROM outbox
        WHERE jenis = 'WA' AND akun_id = $1 AND payload->>'template' = 'individu_pembayaran_terlambat'`,
      [akun],
    );
    expect(wa).toHaveLength(1);
    expect(wa[0]).toMatchObject({
      kunci_idempotensi: `wa:individu_pembayaran_terlambat:pembayaran:${pid}:${akun}`,
      grup_id: null,
      payload: { parameter: { invoiceId: p.invoiceId, nominalRp: jumlah } },
    });
    expect(await cariSelisihSaldo(db)).toEqual([]);
  });

  it("T-053a WA individu: LUNAS, kedaluwarsa (+poin), COD terbit → outbox tanpa grup, kunci deterministik; pengirim nyata", async () => {
    const optin = (akun: string) =>
      q(
        `INSERT INTO akun_notifikasi (akun_id, wa_optin_pada, wa_optin_sumber) VALUES ($1, now(), 'LOGIN_OTP')`,
        [akun],
      );
    const waAkun = (akun: string) =>
      q(
        `SELECT kunci_idempotensi, grup_id, akun_id, kritis, payload, kedaluwarsa_pesan
           FROM outbox WHERE jenis = 'WA' AND akun_id = $1 ORDER BY kunci_idempotensi`,
        [akun],
      );

    // 1. XENDIT → webhook PAID → individu_pembayaran_diterima (kunci per pembayaran, nominal = pembayaran).
    const pembeli = await buatAkun();
    await optin(pembeli);
    const lunas = pesanan(await terbit(pembeli));
    await bayarLunas(pembeli, lunas.invoiceId);
    const [bayar] = await q(`SELECT id, jumlah_rp FROM pembayaran WHERE invoice_id = $1`, [
      lunas.invoiceId,
    ]);
    let wa = await waAkun(pembeli);
    expect(wa).toHaveLength(1);
    expect(wa[0]).toMatchObject({
      kunci_idempotensi: `wa:individu_pembayaran_diterima:pembayaran:${String(bayar?.["id"])}:${pembeli}`,
      grup_id: null,
      kritis: true,
      payload: {
        template: "individu_pembayaran_diterima",
        ref: { jenis: "pembayaran", id: bayar?.["id"] },
        parameter: { invoiceId: lunas.invoiceId, nominalRp: Number(bayar?.["jumlah_rp"]) },
      },
    });
    expect(JSON.stringify(wa[0]?.["payload"])).not.toMatch(/grup/i);
    // Detail pesanan: paket individu (T-052c) belum ada → null (garis waktu web: dikemas = aktif).
    const det = await minta(pembeli, "GET", `/api/pesanan-individu/${lunas.invoiceId}`);
    expect(det.json).toMatchObject({ status: "LUNAS", paket: null });

    // 2. TTL J-01: tanpa saldo → individu_tagihan_kedaluwarsa; dengan saldo kembali → varian _poin.
    const repoTtl = buatRepoTtl(db);
    const nanti = new Date(Date.now() + 3 * 3_600_000);
    const kedaluwarsakan = (invoiceId: string) =>
      repoTtl.kedaluwarsakan({
        invoiceId,
        sekarang: nanti,
        tenggangDetik: 0,
        diperiksa: [],
        gagalDitutup: [],
      });
    const tanpaSaldo = pesanan(await terbit(pembeli));
    expect(await kedaluwarsakan(tanpaSaldo.invoiceId)).toMatchObject({ jenis: "KEDALUWARSA" });
    const berSaldo = await buatAkun();
    await optin(berSaldo);
    await isiSaldo(berSaldo, 1_000);
    const poin = pesanan(await terbit(berSaldo, { pakaiSaldo: true }));
    expect(await kedaluwarsakan(poin.invoiceId)).toMatchObject({ saldoBalikRp: 1000 });
    // Ulang (job ganda) → tidak ada WA kedua.
    await kedaluwarsakan(poin.invoiceId);
    wa = await waAkun(pembeli);
    expect(
      wa.find((w) => String(w["kunci_idempotensi"]).includes(tanpaSaldo.invoiceId)),
    ).toMatchObject({
      kunci_idempotensi: `wa:individu_tagihan_kedaluwarsa:invoice:${tanpaSaldo.invoiceId}:${pembeli}`,
      grup_id: null,
      payload: { template: "individu_tagihan_kedaluwarsa", parameter: { nominalRp: 0 } },
    });
    const waPoin = await waAkun(berSaldo);
    expect(waPoin).toHaveLength(1);
    expect(waPoin[0]).toMatchObject({
      kunci_idempotensi: `wa:individu_tagihan_kedaluwarsa:invoice:${poin.invoiceId}:${berSaldo}`,
      payload: { template: "individu_tagihan_kedaluwarsa_poin", parameter: { nominalRp: 1000 } },
    });

    // 3. COD terbit → individu_cod_diterbitkan: nominal = sisa tunai milik pembeli, basi = akhir slot.
    const layak = await akunLayak();
    await optin(layak);
    await isiSaldo(layak, 500);
    const cod = pesanan(
      await terbit(layak, {
        metode: "COD",
        pakaiSaldo: true,
        tujuan: { jenis: "ALAMAT", alamatId: await alamat(layak) },
      }),
    );
    expect(cod.sisaBayarRp).toBe(cod.totalRp - 500);
    const [akhirSlot] = await q(
      `SELECT ((tanggal + selesai) AT TIME ZONE 'Asia/Jakarta') AS t FROM slot_kirim WHERE id = $1`,
      [v("slot")],
    );
    const waCod = await waAkun(layak);
    expect(waCod).toHaveLength(1);
    expect(waCod[0]).toMatchObject({
      kunci_idempotensi: `wa:individu_cod_diterbitkan:invoice:${cod.invoiceId}:${layak}`,
      grup_id: null,
      kritis: true,
      payload: {
        template: "individu_cod_diterbitkan",
        peristiwa: "COD_DITERBITKAN",
        parameter: { invoiceId: cod.invoiceId, nominalRp: cod.sisaBayarRp },
      },
    });
    expect(new Date(waCod[0]?.["kedaluwarsa_pesan"] as string).getTime()).toBe(
      new Date(akhirSlot?.["t"] as string).getTime(),
    );

    // 4. Pengirim outbox nyata (WA_MODE=log): teks katalog, jadwal slot dari pesanan_individu, tanpa tombol.
    const terkirim: PesanTemplate[] = [];
    const gw: WhatsAppGateway = {
      mode: "log",
      kirimOtp: () => Promise.reject(new Error("tidak dipakai")),
      kirimTemplate: (pesan: PesanTemplate): Promise<HasilKirimWa> => {
        terkirim.push(pesan);
        return Promise.resolve({ idPesanPenyedia: `uji.${randomBytes(4).toString("hex")}` });
      },
    };
    for (let i = 0; i < 20; i++) {
      const h = await kirimBatchWa({
        repo: buatRepoOutboxWa(db),
        gateway: gw,
        pemegang: `uji-${randomBytes(3).toString("hex")}`,
        // Setelah waktu kedaluwarsa uji (`kirim_setelah` WA kedaluwarsa = waktu job), sebelum basi.
        jam: () => new Date(nanti.getTime() + 60_000),
        tidur: () => Promise.resolve(),
        acak: () => 0.5,
      });
      if (h.diklaim === 0) break;
    }
    const nomorDari = async (a: string) =>
      String((await q(`SELECT nomor_hp_e164 AS n FROM akun WHERE id = $1`, [a]))[0]?.["n"]);
    const nomorPembeli = await nomorDari(pembeli);
    const nomorSaldo = await nomorDari(berSaldo);
    const nomorLayak = await nomorDari(layak);
    const ke = (nomor: string) =>
      terkirim
        .filter((t) => t.nomorE164 === nomor)
        .map((t) => [t.namaTemplate, t.parameterBody, t.parameterTombolUrl ?? null])
        .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    const jadwal = expect.stringMatching(
      /^\d{1,2} [A-Z][a-z]{2} pukul \d{2}\.\d{2}–\d{2}\.\d{2}$/,
    ) as unknown;
    expect(ke(nomorPembeli)).toEqual([
      [
        "individu_pembayaran_diterima_v1",
        [Number(bayar?.["jumlah_rp"]).toLocaleString("id-ID"), jadwal],
        null,
      ],
      ["individu_tagihan_kedaluwarsa_v1", [], null],
    ]);
    expect(ke(nomorSaldo)).toEqual([["individu_tagihan_kedaluwarsa_poin_v1", ["1.000"], null]]);
    expect(ke(nomorLayak)).toEqual([
      ["individu_cod_diterbitkan_v1", [cod.sisaBayarRp.toLocaleString("id-ID"), jadwal], null],
    ]);
  });

  it("COD: tidak layak 403; drop point 422; melebihi batas 422 (+batas); layak → terbit tanpa TTL + CodDiterbitkan", async () => {
    const biasa = await buatAkun();
    const tolak = await terbit(biasa, {
      metode: "COD",
      tujuan: { jenis: "ALAMAT", alamatId: await alamat(biasa) },
    });
    expect(tolak.status).toBe(403);
    expect(tolak.json["kode"]).toBe("COD_TIDAK_LAYAK");
    // Urutan aturan domain: kelayakan diperiksa sebelum cara kirim (akun belum layak tidak diberi alasan lain).
    expect((await terbit(biasa, { metode: "COD" })).json["kode"]).toBe("COD_TIDAK_LAYAK");
    expect(
      await angka(`SELECT count(*)::int AS v FROM invoice WHERE pembayar_akun_id = $1`, [biasa]),
    ).toBe(0);

    const layak = await akunLayak();
    const al = await alamat(layak);
    const dropPoint = await terbit(layak, { metode: "COD" });
    expect(dropPoint.status).toBe(422);
    expect(dropPoint.json["kode"]).toBe("COD_HANYA_ANTAR_RUMAH");

    // Pratinjau antar rumah: ongkir dihitung server, COD tersedia dengan batas keputusan §2.
    const pr = await pratinjau(layak, { jenis: "ALAMAT", alamatId: al });
    const rincian = pr.json["rincian"] as {
      ongkirRp: number;
      totalRp: number;
      subtotalBarangRp: number;
    };
    expect(rincian.ongkirRp).toBeGreaterThan(0);
    expect(rincian.totalRp).toBe(rincian.subtotalBarangRp + rincian.ongkirRp);
    expect((pr.json["metode"] as { cod: object }).cod).toEqual({
      tersedia: true,
      kode: null,
      pesan: null,
      batasRp: 500_000,
    });

    // P-18: batas dibandingkan total SEBELUM saldo (batas uji diperkecil lewat konfigurasi).
    await q(`UPDATE konfigurasi SET nilai = '5000' WHERE kunci = 'cod.batas_per_pesanan_rp'`);
    try {
      await isiSaldo(layak, 100_000);
      const besar = await terbit(layak, {
        metode: "COD",
        tujuan: { jenis: "ALAMAT", alamatId: al },
        baris: [{ satuanJualId: v("sj1"), qty: 10 }],
        pakaiSaldo: true,
      });
      expect(besar.status).toBe(422);
      expect(besar.json).toMatchObject({ kode: "COD_MELEBIHI_BATAS", rincian: { batasRp: 5000 } });
    } finally {
      await q(`UPDATE konfigurasi SET nilai = '500000' WHERE kunci = 'cod.batas_per_pesanan_rp'`);
    }

    const r = await terbit(layak, { metode: "COD", tujuan: { jenis: "ALAMAT", alamatId: al } });
    expect(r.status).toBe(201);
    const p = pesanan(r);
    expect(p).toMatchObject({ status: "DITERBITKAN", metodeBayar: "COD", kedaluwarsaPada: null });
    await periksaInvarian(p.invoiceId);
    const [ob] = await q(`SELECT jenis, payload, status FROM outbox WHERE kunci_idempotensi = $1`, [
      `cod-terbit:${p.invoiceId}`,
    ]);
    expect(ob).toMatchObject({
      jenis: "COD_DITERBITKAN",
      status: "MENUNGGU",
      payload: {
        versi: 1,
        invoiceId: p.invoiceId,
        akunId: layak,
        slotId: v("slot"),
        caraKirim: "ANTAR_RUMAH",
      },
    });
    const [pi] = await q(`SELECT alamat_snapshot FROM pesanan_individu WHERE invoice_id = $1`, [
      p.invoiceId,
    ]);
    expect(pi?.["alamat_snapshot"]).toMatchObject({ alamatTeks: "Jalan Palsu 1" });
    // Invoice COD tidak pernah dibayar lewat gateway (rute bayar & trigger DB).
    const qris = await minta(layak, "POST", `/api/tagihan/${p.invoiceId}/bayar`, {
      metode: "QRIS",
    });
    expect(qris.status).toBe(422);
    expect(qris.json["kode"]).toBe("METODE_TIDAK_DIIZINKAN");
    await expect(
      q(
        `INSERT INTO pembayaran (invoice_id, metode, jumlah_rp, kunci_idempotensi) VALUES ($1, 'QRIS', 1, $2)`,
        [p.invoiceId, `bayar:${p.invoiceId}:9`],
      ),
    ).rejects.toThrow(/pembayaran_bukan_cod/);
  });

  it("admin COD: tanpa sesi 401, tanpa izin/TOTP salah 403; four-eyes K-60 (ambang kosong): pencatat tidak bisa menyetujui sendiri", async () => {
    const layak = await akunLayak();
    const p = pesanan(
      await terbit(layak, {
        metode: "COD",
        tujuan: { jenis: "ALAMAT", alamatId: await alamat(layak) },
      }),
    );
    const url = `/api/admin/cod/pesanan/${p.invoiceId}`;
    expect((await admin(null, "GET", url)).statusCode).toBe(401);
    const d0 = (await admin(adm, "GET", url)).json<{
      pesanan: { versi: string; ambangFourEyesRp: null };
    }>();
    expect(d0.pesanan.ambangFourEyesRp).toBeNull();
    const body = {
      versiSebelum: d0.pesanan.versi,
      jumlahRp: p.sisaBayarRp,
      nomorBukti: "NOTA-001",
      alasan: "tunai diterima kurir",
      kodeTotp: "000000",
    };
    // TOTP salah → 403 tanpa efek; jumlah beda → 422 sebelum TOTP dipakai.
    expect((await admin(adm, "POST", `${url}/tunai`, body)).json<{ kode: string }>().kode).toBe(
      "TOTP_TIDAK_VALID",
    );
    expect((await admin(adm, "POST", `${url}/tunai`, { ...body, jumlahRp: 1 })).statusCode).toBe(
      422,
    );
    const catat = await admin(adm, "POST", `${url}/tunai`, {
      ...body,
      kodeTotp: totp(rahasiaAdmin),
    });
    expect(catat.statusCode).toBe(200);
    expect(catat.json()).toMatchObject({
      statusInvoice: "DITERBITKAN",
      statusKonfirmasi: "MENUNGGU_PERSETUJUAN",
    });
    const d1 = (await admin(adm, "GET", url)).json<{
      pesanan: { versi: string; konfirmasiMenunggu: { id: string; dicatatOlehSaya: boolean } };
      bolehPutuskanTunai: boolean;
    }>();
    expect(d1.bolehPutuskanTunai).toBe(false);
    const putus = {
      versiSebelum: d1.pesanan.versi,
      konfirmasiId: d1.pesanan.konfirmasiMenunggu.id,
      setuju: true,
      alasan: "nota dicek",
    };
    const sendiri = await admin(adm, "POST", `${url}/tunai/putuskan`, {
      ...putus,
      kodeTotp: totp(rahasiaAdmin),
    });
    expect(sendiri.statusCode).toBe(422);
    expect(sendiri.json<{ pesan: string }>().pesan).toMatch(/admin lain/);
    // Repo & CHECK DB juga menolak pencatat yang sama (pertahanan berlapis).
    const pencatat = String(
      (
        await q(`SELECT dicatat_oleh FROM konfirmasi_tunai_cod WHERE id = $1`, [putus.konfirmasiId])
      )[0]?.["dicatat_oleh"],
    );
    await expect(
      q(
        `UPDATE konfirmasi_tunai_cod SET status = 'DISETUJUI', diputus_oleh = dicatat_oleh, diputus_pada = now() WHERE id = $1`,
        [putus.konfirmasiId],
      ),
    ).rejects.toThrow(/konfirmasi_tunai_four_eyes/);
    expect(pencatat).not.toBe("");
    // Tanpa izin cod.tunai_setujui → 403 tanpa efek.
    await q(
      `DELETE FROM peran_izin WHERE peran_kode = 'owner' AND izin_kode = 'cod.tunai_setujui'`,
    );
    try {
      expect(
        (
          await admin(owner, "POST", `${url}/tunai/putuskan`, {
            ...putus,
            kodeTotp: totp(rahasiaOwner),
          })
        ).statusCode,
      ).toBe(403);
    } finally {
      await q(
        `INSERT INTO peran_izin (peran_kode, izin_kode) VALUES ('owner', 'cod.tunai_setujui')`,
      );
    }
    owner = await masuk("+6281300005101", rahasiaOwner);
    const ok = await admin(owner, "POST", `${url}/tunai/putuskan`, {
      ...putus,
      kodeTotp: totp(rahasiaOwner),
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ statusInvoice: "LUNAS", statusKonfirmasi: "DISETUJUI" });
    const [inv] = await q(`SELECT status, lunas_pada FROM invoice WHERE id = $1`, [p.invoiceId]);
    expect(inv?.["status"]).toBe("LUNAS");
    expect(inv?.["lunas_pada"]).not.toBeNull();
    expect(
      await q(
        `SELECT izin_kode FROM log_admin WHERE entitas_jenis = 'konfirmasi_tunai_cod' AND entitas_id = $1 ORDER BY id`,
        [putus.konfirmasiId],
      ),
    ).toEqual([{ izin_kode: "cod.tunai_catat" }, { izin_kode: "cod.tunai_setujui" }]);
    // Versi lama → 409.
    expect(
      (
        await admin(owner, "POST", `${url}/antar`, {
          versiSebelum: d1.pesanan.versi,
          jenis: "DITOLAK",
          alasan: "uji",
          kodeTotp: "000000",
        })
      ).statusCode,
    ).toBe(409);
  });

  it("ambang four-eyes terisi (data uji): di bawah ambang LUNAS langsung oleh satu admin", async () => {
    await q(`INSERT INTO konfigurasi (kunci, nilai) VALUES ('cod.ambang_four_eyes_rp', '1000000')`);
    try {
      const layak = await akunLayak();
      const p = pesanan(
        await terbit(layak, {
          metode: "COD",
          tujuan: { jenis: "ALAMAT", alamatId: await alamat(layak) },
        }),
      );
      const d = (await admin(adm, "GET", `/api/admin/cod/pesanan/${p.invoiceId}`)).json<{
        pesanan: { versi: string };
      }>();
      const r = await admin(adm, "POST", `/api/admin/cod/pesanan/${p.invoiceId}/tunai`, {
        versiSebelum: d.pesanan.versi,
        jumlahRp: p.sisaBayarRp,
        nomorBukti: "NOTA-002",
        alasan: "tunai diterima kurir",
        kodeTotp: totp(rahasiaAdmin),
      });
      expect(r.json()).toMatchObject({ statusInvoice: "LUNAS", statusKonfirmasi: "DISETUJUI" });
    } finally {
      await q(`DELETE FROM konfigurasi WHERE kunci = 'cod.ambang_four_eyes_rp'`);
    }
  });

  it("ditolak saat diantar → DIBATALKAN + SALDO_BALIK + reservasi dilepas, tanpa tagihan ongkir (K-55)", async () => {
    const layak = await akunLayak();
    await isiSaldo(layak, 1_000);
    const p = pesanan(
      await terbit(layak, {
        metode: "COD",
        pakaiSaldo: true,
        tujuan: { jenis: "ALAMAT", alamatId: await alamat(layak) },
      }),
    );
    expect(p.saldoDipakaiRp).toBe(1000);
    const d = (await admin(adm, "GET", `/api/admin/cod/pesanan/${p.invoiceId}`)).json<{
      pesanan: { versi: string };
    }>();
    const r = await admin(adm, "POST", `/api/admin/cod/pesanan/${p.invoiceId}/antar`, {
      versiSebelum: d.pesanan.versi,
      jenis: "DITOLAK",
      alasan: "pembeli menolak barang",
      kodeTotp: totp(rahasiaAdmin),
    });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ statusInvoice: "DIBATALKAN", saldoBalikRp: 1000 });
    expect(await angka(`SELECT saldo_rp AS v FROM akun_saldo WHERE akun_id = $1`, [layak])).toBe(
      1000,
    );
    expect(
      await angka(
        `SELECT count(*)::int AS v FROM reservasi_stok r JOIN baris_invoice b ON b.id = r.baris_invoice_id
          WHERE b.invoice_id = $1 AND r.status = 'AKTIF'`,
        [p.invoiceId],
      ),
    ).toBe(0);
    expect(
      await q(
        `SELECT jenis, percobaan_ke, membatalkan FROM kejadian_antar_cod WHERE invoice_id = $1`,
        [p.invoiceId],
      ),
    ).toEqual([{ jenis: "DITOLAK", percobaan_ke: 1, membatalkan: true }]);
    // Append-only.
    await expect(
      q(`DELETE FROM kejadian_antar_cod WHERE invoice_id = $1`, [p.invoiceId]),
    ).rejects.toThrow(/append-only/);
    expect(await cariSelisihSaldo(db)).toEqual([]);
  });

  it("T-072 K-54: admin batal manual → DIBATALKAN + SALDO_BALIK + reservasi dilepas, tanpa ongkir & tanpa KPI; COD akun tetap", async () => {
    const layak = await akunLayak();
    await isiSaldo(layak, 1_000);
    const p = pesanan(
      await terbit(layak, {
        metode: "COD",
        pakaiSaldo: true,
        tujuan: { jenis: "ALAMAT", alamatId: await alamat(layak) },
      }),
    );
    const d = (await admin(adm, "GET", `/api/admin/cod/pesanan/${p.invoiceId}`)).json<{
      pesanan: { versi: string };
      bolehBatalkan: boolean;
    }>();
    expect(d.bolehBatalkan).toBe(true);
    const r = await admin(adm, "POST", `/api/admin/cod/pesanan/${p.invoiceId}/batalkan`, {
      versiSebelum: d.pesanan.versi,
      alasan: "permintaan pembeli lewat CS",
      kodeTotp: totp(rahasiaAdmin),
    });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ statusInvoice: "DIBATALKAN", saldoBalikRp: 1000 });
    expect(await angka(`SELECT saldo_rp AS v FROM akun_saldo WHERE akun_id = $1`, [layak])).toBe(
      1000,
    );
    expect(
      await angka(
        `SELECT count(*)::int AS v FROM reservasi_stok r JOIN baris_invoice b ON b.id = r.baris_invoice_id
          WHERE b.invoice_id = $1 AND r.status = 'AKTIF'`,
        [p.invoiceId],
      ),
    ).toBe(0);
    expect(
      await angka(`SELECT count(*)::int AS v FROM kejadian_antar_cod WHERE invoice_id = $1`, [
        p.invoiceId,
      ]),
    ).toBe(0);
    // Pembeli melihat alasan ADMIN_COD (web menampilkan teks "dibatalkan oleh NEKAT"), tanpa alasan internal.
    const lihat = await minta(layak, "GET", `/api/pesanan-individu/${p.invoiceId}`);
    expect(lihat.json).toMatchObject({ status: "DIBATALKAN", alasanBatal: "ADMIN_COD" });
    expect(JSON.stringify(lihat.json)).not.toContain("permintaan pembeli lewat CS");
    // Status COD akun tidak berubah (K-54: pembatalan pesanan bukan pencabutan COD).
    expect(
      (await q(`SELECT aktif FROM status_cod WHERE akun_id = $1`, [layak]))[0]?.["aktif"],
    ).toBe(true);
    expect(await cariSelisihSaldo(db)).toEqual([]);
  });

  it("gagal antar: maks jadwal ulang kosong → tetap terbuka; terisi (uji 1) → gagal ke-2 membatalkan", async () => {
    const layak = await akunLayak();
    const p = pesanan(
      await terbit(layak, {
        metode: "COD",
        tujuan: { jenis: "ALAMAT", alamatId: await alamat(layak) },
      }),
    );
    const repo = buatRepoPenyelesaianCod(db);
    const adminId = String(
      (await q(`SELECT id FROM admin WHERE nomor_hp_e164 = '+6281300005102'`))[0]?.["id"],
    );
    const log = {
      adminId,
      izinKode: "cod.antar_catat",
      ipHmac: null,
      alasan: "pembeli tidak di rumah",
    };
    const versi = async () => (await repo.detail(p.invoiceId))?.versi ?? "";
    const h1 = await repo.catatAntar({
      invoiceId: p.invoiceId,
      versiSebelum: await versi(),
      jenis: "GAGAL_ANTAR",
      log,
    });
    expect(h1.statusInvoice).toBe("DITERBITKAN");
    await q(`INSERT INTO konfigurasi (kunci, nilai) VALUES ('cod.maks_jadwal_ulang', '1')`);
    try {
      const h2 = await repo.catatAntar({
        invoiceId: p.invoiceId,
        versiSebelum: await versi(),
        jenis: "GAGAL_ANTAR",
        log,
      });
      expect(h2.statusInvoice).toBe("DIBATALKAN");
    } finally {
      await q(`DELETE FROM konfigurasi WHERE kunci = 'cod.maks_jadwal_ulang'`);
    }
    expect((await repo.detail(p.invoiceId))?.jumlahGagalAntar).toBe(2);
    // Sudah ditutup → tindakan berikutnya ditolak (KONFLIK), tidak ada efek.
    await expect(
      repo.catatAntar({
        invoiceId: p.invoiceId,
        versiSebelum: await versi(),
        jenis: "DITOLAK",
        log,
      }),
    ).rejects.toMatchObject({ kode: "KONFLIK" });
  });

  it("ulang setelah timeout: harga & modal katalog berubah sesudah pesanan dibuat → kunci sama tetap 200 ulang", async () => {
    const akun = await buatAkun();
    const k = kunci();
    const total = await totalPratinjau(akun, dp());
    const r = await terbit(akun, { kunci: k, total });
    expect(r.status).toBe(201);
    await q(
      `UPDATE harga_level SET harga_jual_rp = 1300 WHERE satuan_jual_id = $1 AND level = 'SATUAN'`,
      [v("sj1")],
    );
    await q(`UPDATE modal_satuan_jual SET modal_rp = 1050 WHERE satuan_jual_id = $1`, [v("sj1")]);
    try {
      const ulang = await terbit(akun, { kunci: k, total });
      expect(ulang.status).toBe(200);
      expect(ulang.json["ulang"]).toBe(true);
      expect(pesanan(ulang).invoiceId).toBe(pesanan(r).invoiceId);
      // Kunci sama, isi beda → tetap ditolak sebelum penyusunan harga.
      const beda = await terbit(akun, {
        kunci: k,
        total,
        baris: [{ satuanJualId: v("sj1"), qty: 5 }],
      });
      expect(beda.json["kode"]).toBe("KUNCI_DIPAKAI");
    } finally {
      await q(
        `UPDATE harga_level SET harga_jual_rp = 1200 WHERE satuan_jual_id = $1 AND level = 'SATUAN'`,
        [v("sj1")],
      );
      await q(`UPDATE modal_satuan_jual SET modal_rp = 1000 WHERE satuan_jual_id = $1`, [v("sj1")]);
    }
  });

  it("COD yang tertutup penuh oleh saldo ditolak (422 COD_LUNAS_DENGAN_SALDO), saldo tidak terdebit", async () => {
    const layak = await akunLayak();
    await isiSaldo(layak, 1_000_000);
    const r = await terbit(layak, {
      metode: "COD",
      pakaiSaldo: true,
      tujuan: { jenis: "ALAMAT", alamatId: await alamat(layak) },
    });
    expect(r.status).toBe(422);
    expect(r.json["kode"]).toBe("COD_LUNAS_DENGAN_SALDO");
    expect(await angka(`SELECT saldo_rp AS v FROM akun_saldo WHERE akun_id = $1`, [layak])).toBe(
      1_000_000,
    );
    expect(
      await angka(
        `SELECT count(*)::int AS v FROM invoice WHERE pembayar_akun_id = $1 AND jenis_pesanan = 'INDIVIDU'`,
        [layak],
      ),
    ).toBe(0);
  });

  it("K-60 di DB: konfirmasi satu admin tanpa ambang ditolak; COD tidak bisa LUNAS tanpa konfirmasi DISETUJUI", async () => {
    const layak = await akunLayak();
    const p = pesanan(
      await terbit(layak, {
        metode: "COD",
        tujuan: { jenis: "ALAMAT", alamatId: await alamat(layak) },
      }),
    );
    const adminId = String(
      (await q(`SELECT id FROM admin WHERE nomor_hp_e164 = '+6281300005102'`))[0]?.["id"],
    );
    const sisip = (status: string, perlu: boolean, jumlah = p.sisaBayarRp) =>
      q(
        `INSERT INTO konfirmasi_tunai_cod (invoice_id, jumlah_rp, nomor_bukti, perlu_persetujuan, status, dicatat_oleh,
           alasan_catat, diputus_pada)
         VALUES ($1, $2, 'NOTA-DB', $3, $4, $5, 'uji langsung', CASE WHEN $4 = 'DISETUJUI' THEN now() END)`,
        [p.invoiceId, jumlah, perlu, status, adminId],
      );
    await expect(sisip("DISETUJUI", false)).rejects.toThrow(/konfirmasi_tunai_four_eyes/);
    await expect(sisip("MENUNGGU_PERSETUJUAN", true, p.sisaBayarRp - 1)).rejects.toThrow(
      /jumlah = sisa bayar/,
    );
    await expect(
      q(`UPDATE invoice SET status = 'LUNAS', lunas_pada = now() WHERE id = $1`, [p.invoiceId]),
    ).rejects.toThrow(/invoice_cod_lunas/);
    // Ambang terisi tetapi jumlah di atasnya → tetap wajib admin kedua.
    await q(`INSERT INTO konfigurasi (kunci, nilai) VALUES ('cod.ambang_four_eyes_rp', '1')`);
    try {
      await expect(sisip("DISETUJUI", false)).rejects.toThrow(/konfirmasi_tunai_four_eyes/);
    } finally {
      await q(`DELETE FROM konfigurasi WHERE kunci = 'cod.ambang_four_eyes_rp'`);
    }
  });

  it("CWE-426: TEMP TABLE penyamar (invoice, konfigurasi) tidak dipakai fungsi 0022", async () => {
    const layak = await akunLayak();
    const cod = pesanan(
      await terbit(layak, {
        metode: "COD",
        tujuan: { jenis: "ALAMAT", alamatId: await alamat(layak) },
      }),
    );
    const akun = await buatAkun();
    const xendit = pesanan(await terbit(akun));
    const adminId = String(
      (await q(`SELECT id FROM admin WHERE nomor_hp_e164 = '+6281300005102'`))[0]?.["id"],
    );
    const c = await db.$client.connect();
    try {
      await c.query("BEGIN");
      // Penyamar: invoice XENDIT tampak COD, invoice COD tampak XENDIT; ambang raksasa.
      await c.query(
        `CREATE TEMP TABLE invoice (id uuid, metode_bayar text, jenis_pesanan text, pembayar_akun_id uuid,
           status text, sisa_bayar_rp bigint) ON COMMIT DROP`,
      );
      await c.query(
        `INSERT INTO pg_temp.invoice VALUES ($1, 'COD', 'INDIVIDU', $3, 'DITERBITKAN', 1),
                                            ($2, 'XENDIT', 'INDIVIDU', $4, 'DITERBITKAN', 1)`,
        [xendit.invoiceId, cod.invoiceId, akun, layak],
      );
      await c.query(`CREATE TEMP TABLE konfigurasi (kunci text, nilai jsonb) ON COMMIT DROP`);
      await c.query(
        `INSERT INTO pg_temp.konfigurasi VALUES ('cod.ambang_four_eyes_rp', '999999999')`,
      );
      await c.query("SAVEPOINT s1");
      // Pembayaran invoice COD tetap ditolak (fungsi membaca public.invoice).
      const bayarCod = await c
        .query(
          `INSERT INTO public.pembayaran (invoice_id, metode, jumlah_rp, kunci_idempotensi) VALUES ($1, 'QRIS', 1, $2)`,
          [cod.invoiceId, `bayar:${cod.invoiceId}:77`],
        )
        .then(
          () => "LOLOS",
          (e: unknown) => (e instanceof Error ? e.message : "?"),
        );
      expect(bayarCod).toMatch(/pembayaran_bukan_cod/);
      await c.query("ROLLBACK TO SAVEPOINT s1");
      // Konfirmasi satu admin tetap ditolak walau ambang penyamar raksasa.
      const satuAdmin = await c
        .query(
          `INSERT INTO public.konfirmasi_tunai_cod (invoice_id, jumlah_rp, nomor_bukti, perlu_persetujuan, status,
             dicatat_oleh, alasan_catat, diputus_pada)
           VALUES ($1, $2, 'NOTA-TMP', false, 'DISETUJUI', $3, 'uji penyamar', now())`,
          [cod.invoiceId, cod.sisaBayarRp, adminId],
        )
        .then(
          () => "LOLOS",
          (e: unknown) => (e instanceof Error ? e.message : "?"),
        );
      expect(satuAdmin).toMatch(/konfirmasi_tunai_four_eyes/);
      await c.query("ROLLBACK");
    } finally {
      c.release();
    }
  });

  it("pengingat bayar WA-05 (J-02) hanya untuk tagihan grup, bukan pesanan individu", async () => {
    const akun = await buatAkun();
    const p = pesanan(await terbit(akun));
    const dekat = new Date(new Date(p.kedaluwarsaPada ?? 0).getTime() - 5 * 60_000);
    await buatRepoPengingatWa(db).antrePengingatBayar(dekat, KONFIG_PENGINGAT_WA_BAWAAN);
    expect(
      await angka(`SELECT count(*)::int AS v FROM outbox WHERE kunci_idempotensi LIKE $1`, [
        `wa:tagihan_pengingat_bayar:invoice:${p.invoiceId}:%`,
      ]),
    ).toBe(0);
  });
  // ---- T-060 (keputusan.md §17, DIPUTUSKAN 24 Des 2026 sementara) ----

  it("CD-10: maks. 1 pesanan COD terbuka per akun (409 COD_MASIH_ADA_TERBUKA); Xendit tetap boleh; setelah ditutup boleh lagi", async () => {
    const layak = await akunLayak();
    const tujuan = { jenis: "ALAMAT", alamatId: await alamat(layak) };
    const pertama = await terbit(layak, { metode: "COD", tujuan });
    expect(pertama.status).toBe(201);
    const kedua = await terbit(layak, { metode: "COD", tujuan });
    expect(kedua.status).toBe(409);
    expect(kedua.json).toMatchObject({ kode: "COD_MASIH_ADA_TERBUKA" });
    expect(String(kedua.json["pesan"])).toMatch(/belum selesai/);
    // Pratinjau menyebut alasannya (akun sudah layak); bayar online tetap tersedia.
    const pr = await pratinjau(layak, tujuan);
    expect((pr.json["metode"] as { cod: { tersedia: boolean; kode: string } }).cod).toMatchObject({
      tersedia: false,
      kode: "COD_MASIH_ADA_TERBUKA",
    });
    expect((await terbit(layak, { tujuan })).status).toBe(201);
    expect(
      await angka(
        `SELECT count(*)::int AS v FROM invoice WHERE pembayar_akun_id = $1 AND metode_bayar = 'COD'`,
        [layak],
      ),
    ).toBe(1);
    // COD pertama selesai (dibatalkan) → tidak terbuka lagi → COD baru boleh.
    await q(`UPDATE invoice SET status = 'DIBATALKAN' WHERE id = $1`, [pesanan(pertama).invoiceId]);
    expect((await terbit(layak, { metode: "COD", tujuan })).status).toBe(201);
  });

  it("CD-10 paralel: dua COD bersamaan untuk akun yang sama → tepat satu terbit (status_cod FOR UPDATE)", async () => {
    const layak = await akunLayak();
    const tujuan = { jenis: "ALAMAT", alamatId: await alamat(layak) };
    const total = await totalPratinjau(layak, tujuan);
    const hasil = await Promise.all(
      [0, 1, 2].map(() => terbit(layak, { metode: "COD", tujuan, total })),
    );
    expect(hasil.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    expect(
      await angka(
        `SELECT count(*)::int AS v FROM invoice WHERE pembayar_akun_id = $1 AND metode_bayar = 'COD'
            AND status = 'DITERBITKAN'`,
        [layak],
      ),
    ).toBe(1);
  });

  it("CD-06: kapasitas slot ditegakkan (drop point & antar rumah dihitung); tepat penuh boleh; NULL = tanpa batas", async () => {
    const slotKap = await satu(
      `INSERT INTO slot_kirim (zona_id, tanggal, mulai, selesai, cut_off_pada, kapasitas_gram)
       VALUES ($1, '2099-01-03', '09:00', '23:00', '2099-01-02T00:00:00Z', 1500) RETURNING id`,
      [v("zona1")],
    );
    id["slotKap"] = slotKap;
    const a = await buatAkun();
    const b = await buatAkun();
    // sj1 = 500 g. 2 pcs (1.000 g) → muat; 2 pcs lagi (2.000 g > 1.500) → SLOT_PENUH; 1 pcs (1.500 g) → muat.
    expect((await terbit(a, { slot: "slotKap" })).status).toBe(201);
    const penuh = await terbit(b, {
      slot: "slotKap",
      tujuan: { jenis: "ALAMAT", alamatId: await alamat(b) },
    });
    expect(penuh.status).toBe(409);
    expect(penuh.json).toMatchObject({ kode: "SLOT_PENUH" });
    expect(String(penuh.json["pesan"])).toMatch(/penuh/);
    expect(
      (await terbit(b, { slot: "slotKap", baris: [{ satuanJualId: v("sj1"), qty: 1 }] })).status,
    ).toBe(201);
    expect(
      (await terbit(b, { slot: "slotKap", baris: [{ satuanJualId: v("sj1"), qty: 1 }] })).status,
    ).toBe(409);
    // Tagihan yang kedaluwarsa membebaskan kapasitas (muatan dihitung ulang dari tagihan hidup).
    const [lama] = await q(
      `SELECT i.id FROM invoice i JOIN pesanan_individu p ON p.invoice_id = i.id
        WHERE p.slot_kirim_id = $1 AND p.akun_id = $2`,
      [slotKap, a],
    );
    await q(`UPDATE invoice SET status = 'KEDALUWARSA' WHERE id = $1`, [lama?.["id"]]);
    expect((await terbit(a, { slot: "slotKap" })).status).toBe(201);
    // Slot tanpa kapasitas (NULL) tidak dibatasi.
    expect((await terbit(a, { baris: [{ satuanJualId: v("sj1"), qty: 50 }] })).status).toBe(201);
  });

  it("CD-06 paralel: dua akun bersamaan, sisa kapasitas cukup untuk satu → tepat satu terbit", async () => {
    id["slotKap2"] = await satu(
      `INSERT INTO slot_kirim (zona_id, tanggal, mulai, selesai, cut_off_pada, kapasitas_gram)
       VALUES ($1, '2099-01-04', '09:00', '23:00', '2099-01-03T00:00:00Z', 1000) RETURNING id`,
      [v("zona1")],
    );
    const akun = [await buatAkun(), await buatAkun(), await buatAkun()];
    const total = await totalPratinjau(akun[0] ?? "", dp());
    const hasil = await Promise.all(akun.map((x) => terbit(x, { slot: "slotKap2", total })));
    expect(hasil.map((r) => r.status).sort()).toEqual([201, 409, 409]);
  });

  it("BS-04: berat di-snapshot ke baris pesanan individu; kapasitas memakai snapshot; tanpa berat → 422 BERAT_BELUM_DIISI di slot berkapasitas saja", async () => {
    const slotBs = await satu(
      `INSERT INTO slot_kirim (zona_id, tanggal, mulai, selesai, cut_off_pada, kapasitas_gram)
       VALUES ($1, '2099-01-05', '09:00', '23:00', '2099-01-04T00:00:00Z', 1000) RETURNING id`,
      [v("zona1")],
    );
    id["slotBs"] = slotBs;
    const a = await buatAkun();
    const b = await buatAkun();
    // sj1 = 500 g × 2 = 1.000 g = kapasitas.
    const r = await terbit(a, { slot: "slotBs" });
    expect(r.status).toBe(201);
    const inv = pesanan(r).invoiceId;
    expect(
      (
        await q(
          `SELECT berat_gram_snapshot AS berat FROM baris_invoice WHERE invoice_id = $1 AND jenis = 'BARANG'`,
          [inv],
        )
      ).map((x) => x["berat"]),
    ).toEqual([500]);
    await q(`UPDATE satuan_jual SET berat_gram = 0 WHERE id = $1`, [v("sj1")]);
    try {
      // Berat kini 0: slot berkapasitas menolak barang tanpa berat (sebelum menghitung muatan).
      const tolak = await terbit(b, {
        slot: "slotBs",
        baris: [{ satuanJualId: v("sj1"), qty: 1 }],
      });
      expect(tolak.status).toBe(422);
      expect(tolak.json).toMatchObject({
        kode: "BERAT_BELUM_DIISI",
        rincian: { satuanJualIds: [v("sj1")] },
      });
      expect(String(tolak.json["pesan"])).toMatch(/Berat beberapa barang/);
      // Slot tanpa kapasitas (dibuat baru, kapasitas diisi nanti) tetap boleh; berat 0 = belum diisi →
      // snapshot NULL.
      const slotNanti = await satu(
        `INSERT INTO slot_kirim (zona_id, tanggal, mulai, selesai, cut_off_pada)
         VALUES ($1, '2099-01-06', '09:00', '23:00', '2099-01-05T00:00:00Z') RETURNING id`,
        [v("zona1")],
      );
      id["slotNanti"] = slotNanti;
      const bebas = await terbit(b, {
        slot: "slotNanti",
        baris: [{ satuanJualId: v("sj1"), qty: 1 }],
      });
      expect(bebas.status).toBe(201);
      expect(
        (
          await q(
            `SELECT berat_gram_snapshot AS v FROM baris_invoice WHERE invoice_id = $1 AND jenis = 'BARANG'`,
            [pesanan(bebas).invoiceId],
          )
        )[0]?.["v"],
      ).toBeNull();
    } finally {
      await q(`UPDATE satuan_jual SET berat_gram = 500 WHERE id = $1`, [v("sj1")]);
    }
    // Berat diisi belakangan (500 g): baris tanpa snapshot memakai berat baru. Kapasitas 600 g: 500 (baris lama,
    // berat baru) + 500 = 1.000 > 600 → SLOT_PENUH (bila baris lama dihitung 0, pesanan ini akan lolos).
    await q(`UPDATE slot_kirim SET kapasitas_gram = 600 WHERE id = $1`, [id["slotNanti"]]);
    expect(
      (await terbit(b, { slot: "slotNanti", baris: [{ satuanJualId: v("sj1"), qty: 1 }] })).json[
        "kode"
      ],
    ).toBe("SLOT_PENUH");
    // Snapshot lama 500 g tetap dihitung: slot sudah penuh.
    const penuh = await terbit(b, { slot: "slotBs", baris: [{ satuanJualId: v("sj1"), qty: 1 }] });
    expect(penuh.json["kode"]).toBe("SLOT_PENUH");
  });

  it("AL-02: ongkir minimum zona tujuan menaikkan ongkir antar rumah; kosong → antar rumah ditolak (ONGKIR_MINIMUM_KOSONG), drop point tetap boleh", async () => {
    const MIN = 876_543; // angka uji FIKTIF
    const a = await buatAkun();
    const tujuan = { jenis: "ALAMAT", alamatId: await alamat(a) };
    try {
      await q(`UPDATE zona SET ongkir_minimum_rp = $1 WHERE id = $2`, [MIN, v("zona1")]);
      const p = await pratinjau(a, tujuan);
      expect(p.status).toBe(200);
      expect(p.json["tujuan"]).toMatchObject({ antarRumahTersedia: true });
      expect((await pratinjau(a, dp())).json["tujuan"]).toMatchObject({ antarRumahTersedia: true });
      expect((p.json["rincian"] as { ongkirRp: number }).ongkirRp).toBe(MIN);
      const r = await terbit(a, { tujuan });
      expect(r.status).toBe(201);
      expect(
        await angka(
          `SELECT nilai_rp AS v FROM baris_invoice WHERE invoice_id = $1 AND jenis = 'ONGKIR'`,
          [pesanan(r).invoiceId],
        ),
      ).toBe(MIN);
      await q(`UPDATE zona SET ongkir_minimum_rp = NULL WHERE id = $1`, [v("zona1")]);
      const kosong = await pratinjau(a, tujuan);
      expect(kosong.status).toBe(200);
      expect(kosong.json["masalah"]).toMatchObject({
        kode: "ONGKIR_TIDAK_TERSEDIA",
        rincian: { kodeOngkir: "ONGKIR_MINIMUM_KOSONG" },
      });
      const tolak = await terbit(a, { tujuan, total: 1 });
      expect(tolak.status).toBe(503);
      expect(tolak.json).toMatchObject({ rincian: { kodeOngkir: "ONGKIR_MINIMUM_KOSONG" } });
      expect(String(tolak.json["pesan"])).toMatch(/belum tersedia di zona ini/);
      const dpKosong = await pratinjau(a, dp());
      expect(dpKosong.status).toBe(200);
      // AL-02: web menonaktifkan opsi antar rumah dari flag ini (pratinjau drop point zona yang sama).
      expect(dpKosong.json["tujuan"]).toMatchObject({ antarRumahTersedia: false });
    } finally {
      await q(`UPDATE zona SET ongkir_minimum_rp = 0 WHERE id = $1`, [v("zona1")]);
    }
  });

  it("CD-07: promo diskon berlaku untuk pesanan individu (tampil terpisah, kuota direservasi), tanpa biaya admin", async () => {
    await q(`INSERT INTO konfigurasi (kunci, nilai) VALUES ('promo.batas_bawah_bp', '0')
             ON CONFLICT (kunci) DO UPDATE SET nilai = EXCLUDED.nilai`);
    await q(`INSERT INTO konfigurasi (kunci, nilai) VALUES ('biaya_admin.per_akun_per_grup', '500')
             ON CONFLICT (kunci) DO UPDATE SET nilai = EXCLUDED.nilai`);
    const aturan =
      await satu(`INSERT INTO aturan_diskon (nama, jenis, nilai_persen, cakupan_jenis, berlaku_mulai,
        berlaku_sampai, kuota, aktif) VALUES ('Uji individu', 'PERSEN', 5, 'SEMUA', now() - interval '1 day',
        now() + interval '1 day', 1, true) RETURNING id`);
    try {
      const akun = await buatAkun();
      const pr = await pratinjau(akun, dp());
      const rincian = pr.json["rincian"] as {
        baris: { hargaRp: number }[];
        subtotalBarangRp: number;
        potonganRp: number;
        biayaAdminRp: number;
        subsidiOngkirRp: number;
        totalRp: number;
      };
      // Harga barang tetap harga kartu (1.200); diskon komponen terpisah.
      expect(rincian.baris[0]?.hargaRp).toBe(1_200);
      expect(rincian.potonganRp).toBe(120);
      expect(rincian.biayaAdminRp).toBe(0);
      expect(rincian.totalRp).toBe(rincian.subtotalBarangRp - rincian.potonganRp);
      const r = await terbit(akun);
      expect(r.status).toBe(201);
      const p = pesanan(r) as ReturnType<typeof pesanan> & { potonganRp: number };
      expect(p.potonganRp).toBe(120);
      const [i] = await q(
        `SELECT potongan_rp::int AS pot, biaya_admin_rp::int AS adm, total_rp::int AS total FROM invoice WHERE id = $1`,
        [p.invoiceId],
      );
      expect(i).toEqual({ pot: 120, adm: 0, total: 2_280 });
      expect(
        await angka(
          `SELECT COALESCE(SUM(nilai_rp), 0)::int AS v FROM baris_invoice WHERE invoice_id = $1`,
          [p.invoiceId],
        ),
      ).toBe(2_280);
      expect(
        await q(
          `SELECT jenis, nilai_rp::int AS nilai FROM baris_invoice WHERE invoice_id = $1 AND jenis <> 'BARANG'`,
          [p.invoiceId],
        ),
      ).toEqual([{ jenis: "DISKON", nilai: -120 }]);
      expect(
        await angka(
          `SELECT count(*)::int AS v FROM baris_invoice WHERE invoice_id = $1 AND jenis = 'BARANG'
             AND potongan_baris_rp = 120 AND promo_batas_bawah_bp = 0`,
          [p.invoiceId],
        ),
      ).toBe(1);
      expect(
        await q(`SELECT akun_id, status FROM pemakaian_promo WHERE aturan_diskon_id = $1`, [
          aturan,
        ]),
      ).toEqual([{ akun_id: akun, status: "DIRESERVASI" }]);
      // Lunas → TERPAKAI (trigger status tagihan yang sama dengan grup).
      await bayarLunas(akun, p.invoiceId);
      expect(
        await q(`SELECT status FROM pemakaian_promo WHERE aturan_diskon_id = $1`, [aturan]),
      ).toEqual([{ status: "TERPAKAI" }]);
      // Kuota habis → akun lain tanpa diskon.
      const lain = await buatAkun();
      const r2 = await terbit(lain);
      expect(r2.status).toBe(201);
      expect((pesanan(r2) as { potonganRp?: number }).potonganRp).toBe(0);
      expect(await cariSelisihSaldo(db)).toEqual([]);
    } finally {
      await q(`UPDATE aturan_diskon SET aktif = false WHERE id = $1`, [aturan]);
      await q(`DELETE FROM konfigurasi WHERE kunci = 'biaya_admin.per_akun_per_grup'`);
    }
  });
});
