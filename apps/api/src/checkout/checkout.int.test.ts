// Tes integrasi T-033b: rute checkout → LayananCheckout → RepoCheckout → PostgreSQL 16 NYATA, bersama
// rute grup T-022a (LG-01), bayar T-029 (XenditGateway → MOCK Xendit lokal), webhook T-030, repo cut-off
// T-023, dan J-01 T-033a. Jalan bila DATABASE_URL_TEST diisi.
// SEMUA ANGKA FIKTIF: harga/modal/tarif/β/diskon/minimum belanja/TTL = data uji, bukan angka NEKAT.
import { randomBytes } from "node:crypto";
import { buatPemeriksaTokenCallback, XenditGateway } from "@nekat/adapters";
import {
  buatDb,
  buatPembacaSnapshotInventori,
  buatPencatatAlert,
  buatRepoCheckout,
  buatRepoCutoff,
  buatRepoGrup,
  buatRepoKatalog,
  buatRepoKonfirmasi,
  buatRepoPembayaran,
  buatRepoTtl,
  cariSelisihSaldo,
  jalankanMigrasi,
  jalankanSeed,
  kredit,
  tutupDb,
  type Db,
} from "@nekat/db";
import {
  KONFIGURASI_HARGA_BAWAAN,
  LayananBayar,
  LayananKonfirmasi,
  LayananTtl,
  sumberJarakGarisLurus,
} from "@nekat/domain";
import type { KonfigLokasi } from "@nekat/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  mulaiMockXendit,
  type MockXendit,
} from "../../../../packages/adapters/src/pembayaran/mock-xendit.test-util.js";
import { buatApp } from "../app.js";
import { LayananKatalog } from "../katalog/layanan.js";
import { LayananGrup } from "../grup/layanan.js";
import { LayananCheckout } from "./layanan.js";

const URL_ADMIN = process.env["DATABASE_URL_TEST"];
const TOKEN = "token-uji-checkout" + "x".repeat(20);
const KUNCI_VERSI = "kunci-versi-uji-" + "k".repeat(32);

interface Res {
  status: number;
  json: Record<string, unknown>;
  teks: string;
}

describe.skipIf(!URL_ADMIN)("checkout T-033b (PostgreSQL nyata)", () => {
  let db: Db;
  let app: ReturnType<typeof buatApp>;
  let mock: MockXendit;
  let gateway: XenditGateway;
  const namaDb = `nekat_uji_checkout_${randomBytes(4).toString("hex")}`;
  const id: Record<string, string> = {};
  const v = (k: string) => id[k] ?? "";
  let nomorHp = 81700000000;
  let nEvent = 0;
  let nomorKode = 0;
  let lokasiUji: KonfigLokasi;
  // Pengganti sesi T-016 HANYA untuk tes.
  const autentikasiUji = (req: { headers: Record<string, unknown> }) => {
    const h = req.headers["x-uji-akun"];
    return Promise.resolve(typeof h === "string" ? { akunId: h } : null);
  };

  const q = async (s: string, p: unknown[] = []) =>
    (await db.$client.query<Record<string, unknown>>(s, p)).rows;
  const satu = async (s: string, p: unknown[] = []) => String((await q(s, p))[0]?.["id"]);
  const angka = async (s: string, p: unknown[] = []) => Number((await q(s, p))[0]?.["v"]);
  const sqlAdmin = async (s: string) => {
    const a = buatDb(URL_ADMIN ?? "");
    try {
      await a.$client.query(s);
    } finally {
      await tutupDb(a);
    }
  };

  const minta = async (
    akun: string | null,
    method: "GET" | "POST" | "PUT",
    url: string,
    body?: unknown,
  ): Promise<Res> => {
    const r = await app.inject({
      method,
      url,
      headers: akun ? { "x-uji-akun": akun } : {},
      ...(body !== undefined ? { payload: body as Record<string, unknown> } : {}),
    });
    return {
      status: r.statusCode,
      json: r.body === "" ? {} : r.json<Record<string, unknown>>(),
      teks: r.body,
    };
  };

  const buatAkun = async (nama: string | null = null) => {
    const a = await satu(
      `INSERT INTO akun (nomor_hp_e164, hp_hmac, hp_hmac_kunci_versi, hp_terverifikasi_pada, nama_panggilan)
       VALUES ($1, $2, 1, now(), $3) RETURNING id`,
      [`+62${String(nomorHp++)}`, randomBytes(16), nama],
    );
    await q(
      `INSERT INTO persetujuan_legal (akun_id, dokumen_legal_id, disetujui_pada, kanal)
       SELECT $1, id, now(), 'PWA' FROM dokumen_legal`,
      [a],
    );
    return a;
  };

  const alamatUntuk = (akun: string, zona = "zona1") =>
    satu(
      `INSERT INTO alamat (akun_id, zona_id, label, alamat_teks, lat, lng)
       VALUES ($1, $2, 'Rumah', 'Jalan Palsu 1', -6.2010, 106.8010) RETURNING id`,
      [akun, v(zona)],
    );

  /** Saldo awal lewat jalur ledger sah (SELISIH_HARGA dari tagihan LUNAS grup donor terpisah). */
  const isiSaldo = async (akun: string, jumlahRp: number) => {
    const abjad = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let n = 9000 + nomorKode++;
    let kode = "";
    for (let i = 0; i < 6; i++) {
      kode += abjad[n % abjad.length] ?? "A";
      n = Math.floor(n / abjad.length);
    }
    const g = await satu(
      `INSERT INTO grup (kode_link, host_akun_id, zona_id, slot_kirim_id, gudang_id)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [kode, akun, v("zona1"), v("slotDonor"), v("g")],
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

  /** Probe R4: anggota menekan Siap dengan total yang ia lihat di pratinjau. */
  const totalDilihat = async (akun: string, kode: string) =>
    (
      (await minta(akun, "GET", `/api/grup/${kode}/checkout`)).json["tagihanSaya"] as {
        totalRp: number;
      }
    ).totalRp;
  const siapkan = async (akun: string, kode: string, pakaiSaldo = false) =>
    minta(akun, "PUT", `/api/grup/${kode}/siap`, {
      siap: true,
      pakaiSaldo,
      totalDilihatRp: await totalDilihat(akun, kode),
    });
  /** Total tagihan gabungan yang dilihat host (`?mode=HOST`). */
  const totalBayarSemua = async (host: string, kode: string) =>
    (
      (await minta(host, "GET", `/api/grup/${kode}/checkout?mode=HOST`)).json["bayarSemua"] as {
        totalRp: number;
      }
    ).totalRp;

  const tujuanDp = (kode = "dp-co-1") => ({ jenis: "DROP_POINT", dropPointKode: kode });

  /** Grup siap terbit: host + (n−1) anggota, semua bergabung lewat kode drop point (LG-01). */
  const grupSiap = async (
    o: {
      n?: number;
      qty?: number;
      sj?: string;
      slot?: string;
      siap?: boolean;
      antar?: number[];
      pakaiSaldo?: number[];
    } = {},
  ) => {
    const n = o.n ?? 3;
    const akun: string[] = [];
    for (let i = 0; i < n; i++) akun.push(await buatAkun(`Anggota${String(i)}`));
    const host = akun[0] ?? "";
    const r = await minta(host, "POST", "/api/grup", {
      slotKirimId: v(o.slot ?? "slot"),
      tujuan: tujuanDp(),
    });
    expect(r.status).toBe(201);
    const kode = (r.json["grup"] as { kode: string }).kode;
    for (const a of akun.slice(1)) {
      expect(
        (await minta(a, "POST", `/api/grup/${kode}/gabung`, { tujuan: tujuanDp() })).status,
      ).toBe(200);
    }
    for (const [i, a] of akun.entries()) {
      const put = await minta(a, "PUT", `/api/grup/${kode}/keranjang/${v(o.sj ?? "sj1")}`, {
        qty: o.qty ?? 2,
      });
      expect(put.status).toBe(200);
      if (o.antar?.includes(i)) {
        const al = await alamatUntuk(a);
        expect(
          (
            await minta(a, "PUT", `/api/grup/${kode}/tujuan`, {
              tujuan: { jenis: "ALAMAT", alamatId: al },
            })
          ).status,
        ).toBe(204);
      }
    }
    // Siap SETELAH semua isi & tujuan (perubahan apa pun mencabut Siap semua anggota, CK-11).
    for (const [i, a] of akun.entries()) {
      if (i > 0 && o.siap !== false) {
        expect((await siapkan(a, kode, o.pakaiSaldo?.includes(i) ?? false)).status).toBe(204);
      }
    }
    const grupId = await satu(`SELECT id FROM grup WHERE kode_link = $1`, [kode]);
    return { kode, grupId, akun, host };
  };

  const terbit = (akun: string, kode: string, body: Record<string, unknown> = {}) =>
    minta(akun, "POST", `/api/grup/${kode}/tagihan`, {
      caraBayar: "SENDIRI",
      pakaiSaldo: false,
      ...body,
    });

  /** Invarian uang & snapshot semua tagihan hidup grup (DB). */
  const periksaInvarian = async (grupId: string) => {
    const inv = await q(
      `SELECT id, total_rp::bigint AS total, subtotal_barang_rp AS sub, potongan_rp AS pot, biaya_admin_rp AS adm,
              ongkir_rp AS ong, subsidi_ongkir_rp AS sbs, saldo_dipakai_rp AS sal, sisa_bayar_rp AS sisa, status
         FROM invoice WHERE grup_id = $1 AND status <> 'DIGANTI'`,
      [grupId],
    );
    for (const i of inv) {
      const t = Number(i["total"]);
      expect(t).toBe(
        Number(i["sub"]) -
          Number(i["pot"]) +
          Number(i["adm"]) +
          Number(i["ong"]) -
          Number(i["sbs"]),
      );
      expect(Number(i["sisa"])).toBe(t - Number(i["sal"]));
      // CO-10: Σ nilai baris aktif = total tagihan.
      expect(
        await angka(
          `SELECT COALESCE(SUM(nilai_rp), 0)::bigint AS v FROM baris_invoice WHERE invoice_id = $1`,
          [i["id"]],
        ),
      ).toBe(t);
      // Reservasi tepat satu per baris BARANG, qty satuan dasar = qty × isi.
      expect(
        await angka(
          `SELECT count(*)::int AS v FROM baris_invoice b
             JOIN satuan_jual sj ON sj.id = b.satuan_jual_id
             LEFT JOIN reservasi_stok r ON r.baris_invoice_id = b.id
            WHERE b.invoice_id = $1 AND b.jenis = 'BARANG'
              AND (r.id IS NULL OR r.qty_satuan_dasar <> b.qty * sj.isi_satuan_dasar)`,
          [i["id"]],
        ),
      ).toBe(0);
    }
    // Lantai harga tanpa PPN & versi harga ber-HMAC (tidak memuat modal mentah).
    const baris = await q(
      `SELECT b.harga_dibayar_rp AS d, b.modal_snapshot_rp AS m, b.qty, b.potongan_baris_rp AS p,
              b.subsidi_ongkir_baris_rp AS s, b.ppn_faktor_pembilang AS fp, b.ppn_faktor_penyebut AS fq,
              b.versi_harga
         FROM baris_invoice b JOIN invoice i ON i.id = b.invoice_id
        WHERE i.grup_id = $1 AND b.jenis = 'BARANG' AND i.status <> 'DIGANTI'`,
      [grupId],
    );
    expect(baris.length).toBeGreaterThan(0);
    for (const b of baris) {
      const bersih = Number(b["d"]) * Number(b["qty"]) - Number(b["p"]) - Number(b["s"]);
      expect(bersih * Number(b["fq"])).toBeGreaterThanOrEqual(
        Number(b["m"]) * Number(b["qty"]) * Number(b["fp"]),
      );
      expect(String(b["versi_harga"])).toMatch(/^hv1:[0-9a-f]{16}$/);
    }
    expect(await cariSelisihSaldo(db)).toEqual([]);
  };

  /** Bayar tagihan lewat QRIS (T-029 → mock Xendit) lalu webhook PAID (T-030). */
  const bayarLunas = async (akun: string, invoiceId: string) => {
    const b = await minta(akun, "POST", `/api/tagihan/${invoiceId}/bayar`, { metode: "QRIS" });
    expect(b.status).toBe(200);
    const [p] = await q(`SELECT id, xendit_ref, jumlah_rp FROM pembayaran WHERE invoice_id = $1`, [
      invoiceId,
    ]);
    const pid = String(p?.["id"]);
    mock.bayar(pid);
    const wh = await app.inject({
      method: "POST",
      url: "/api/webhook/xendit",
      headers: {
        "content-type": "application/json",
        "x-callback-token": TOKEN,
        "webhook-id": `wh-co-${String(++nEvent)}`,
      },
      payload: JSON.stringify({
        event: "payment.capture",
        business_id: "bisnis-uji",
        created: new Date().toISOString(),
        data: {
          payment_id: `py-co-${String(nEvent)}`,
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
  };

  /** Cut-off T-023 lewat repo: slot lewat waktu, harga Belanja Bareng cut-off = `mitra` (fiktif). */
  const cutoffGrup = async (grupId: string, slot: string, mitra: number) => {
    await q(`UPDATE slot_kirim SET cut_off_pada = now() - interval '1 minute' WHERE id = $1`, [
      v(slot),
    ]);
    const repo = buatRepoCutoff(db);
    const ev = await repo.evaluasi(grupId, new Date());
    expect(ev.jenis).toBe("BUTUH_EKSTERNAL");
    if (ev.jenis !== "BUTUH_EKSTERNAL") throw new Error("evaluasi");
    return repo.terapkan({
      grupId,
      sekarang: new Date(),
      eksternal: {
        stok: new Map(ev.kebutuhanStok.map((k) => [k.skuId, k.qtySatuanDasar])),
        harga: new Map(
          ev.satuanJualIds.map((x) => [
            x,
            { modalRp: 1_000, hargaPerLevel: { SATUAN: 1_200, MITRA_GROSIR: mitra } },
          ]),
        ),
        ppnFaktor: null,
      },
    });
  };

  /** App checkout saja dengan katalog pilihan (uji cache / snapshot basi). */
  const appCheckout = (katalog: ConstructorParameters<typeof LayananCheckout>[0]["katalog"]) =>
    buatApp({
      logger: false,
      checkout: {
        layanan: new LayananCheckout({
          repo: buatRepoCheckout(db, { sumberStok: "local", maksUmurDataMenit: 15 }),
          katalog,
          konfigurasiHarga: KONFIGURASI_HARGA_BAWAAN,
          lokasi: lokasiUji,
          jarak: sumberJarakGarisLurus,
          kunciVersiHarga: KUNCI_VERSI,
          batasUsiaModalMenit: null,
          jedaUlangMs: 0,
        }),
        autentikasi: autentikasiUji,
        batas: { permintaanPerAkunPerMenit: 10_000, terbitPerAkunPerMenit: 10_000 },
      },
    });

  beforeAll(async () => {
    await sqlAdmin(`CREATE DATABASE ${namaDb}`);
    const u = new URL(URL_ADMIN ?? "");
    u.pathname = `/${namaDb}`;
    db = buatDb(u.toString());
    await jalankanMigrasi(db);
    await jalankanSeed(db);

    id["g"] = await satu(
      `INSERT INTO gudang (kode_konfig, nama, jenis) VALUES ('g-co', 'Pusat Uji', 'PUSAT') RETURNING id`,
    );
    for (const z of ["1", "2"]) {
      id[`zona${z}`] = await satu(
        `INSERT INTO zona (kode_konfig, nama_kelurahan, gudang_id) VALUES ($1, $2, $3) RETURNING id`,
        [`z-co-${z}`, `Kelurahan Uji ${z}`, v("g")],
      );
      id[`dp${z}`] = await satu(
        `INSERT INTO drop_point (kode_konfig, zona_id, gudang_id, nama, jam_ambil)
         VALUES ($1, $2, $3, $4, '08.00–17.00') RETURNING id`,
        [`dp-co-${z}`, v(`zona${z}`), v("g"), `Drop Point Uji ${z}`],
      );
      await q(`UPDATE zona SET drop_point_pusat_id = $1, aktif = true WHERE id = $2`, [
        v(`dp${z}`),
        v(`zona${z}`),
      ]);
    }
    const slot = (mulai: string) =>
      satu(
        `INSERT INTO slot_kirim (zona_id, tanggal, mulai, selesai, cut_off_pada)
         VALUES ($1, '2099-01-02', $2, '23:00', '2099-01-01T00:00:00Z') RETURNING id`,
        [v("zona1"), mulai],
      );
    for (const [k, mulai] of [
      ["slot", "09:00"],
      ["slotAlur", "10:00"],
      ["slotTtl", "11:00"],
      ["slotDonor", "12:00"],
      ["slotHost", "13:00"],
    ] as const) {
      id[k] = await slot(mulai);
    }

    // Produk bebas PPN fiktif: Satuan 1.200 / Belanja Bareng 1.100, modal 1.000, berat 500 g.
    for (const [k, stok] of [
      ["sj1", 100_000],
      ["sj2", 100_000],
      ["sjTerbatas", 10],
      ["sjModal", 100_000],
    ] as const) {
      const p = await satu(
        `INSERT INTO produk (kategori_id, nama, bebas_ppn) SELECT id, $1, true FROM kategori WHERE kode = 'gula' RETURNING id`,
        [`Produk ${k}`],
      );
      const s = await satu(
        `INSERT INTO sku (produk_id, kode_sku, satuan_dasar) VALUES ($1, $2, 'pcs') RETURNING id`,
        [p, `CO-${k}`],
      );
      id[`sku_${k}`] = s;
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
      await q(
        `INSERT INTO harga_level (satuan_jual_id, level, mode, harga_jual_rp) VALUES
           ($1, 'SATUAN', 'RUPIAH', 1200), ($1, 'MITRA_GROSIR', 'RUPIAH', 1100)`,
        [v(k)],
      );
      await q(
        `INSERT INTO stok_lokasi (sku_id, gudang_id, tersedia, data_pada, disinkron_pada)
         VALUES ($1, $2, $3, now(), now())`,
        [s, v("g"), stok],
      );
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
    // Armada uji: kapasitas & tarif fiktif (tarif panel ADMIN, append-only).
    await q(`UPDATE armada SET kapasitas_gram = 100000, aktif = true WHERE kode = 'MOTOR'`);
    // AL-02: ongkir minimum zona diisi 0 (data uji = tanpa batas bawah); kosong = antar rumah nonaktif.
    await q(`UPDATE zona SET ongkir_minimum_rp = 0`);
    await q(`INSERT INTO tarif_armada (armada_kode, tarif_dasar_rp, tarif_per_kg_rp, tarif_per_km_rp,
               sumber_adapter, berlaku_mulai) VALUES ('MOTOR', 5000, 1000, 2000, 'ADMIN', now() - interval '1 minute')`);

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
      gudang: [{ kode: "g-co", nama: "Pusat Uji", jenis: "PUSAT", lat: -6.2, lng: 106.8 }],
      zona: [],
    } as unknown as KonfigLokasi;
    lokasiUji = lokasi;
    mock = await mulaiMockXendit();
    gateway = new XenditGateway({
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
      grup: {
        layanan: new LayananGrup({ repo: buatRepoGrup(db), katalog }),
        autentikasi,
        batas: {
          enumerasiPerAkunPerMenit: 10_000,
          enumerasiPerIpPerMenit: 10_000,
          permintaanPerAkunPerMenit: 10_000,
          permintaanPerIpPerMenit: 100_000,
          buatPerAkunPerJam: 10_000,
        },
      },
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
    });
  });

  afterAll(async () => {
    await app.close();
    await mock.tutup();
    await tutupDb(db);
    await sqlAdmin(`DROP DATABASE IF EXISTS ${namaDb} WITH (FORCE)`);
  });

  it("tanpa autentikasi → 401 untuk semua rute checkout", async () => {
    const tanpa = buatApp({ logger: false });
    for (const [m, u] of [
      ["GET", "/api/grup/ABCDEF/checkout"],
      ["PUT", "/api/grup/ABCDEF/tujuan"],
      ["PUT", "/api/grup/ABCDEF/siap"],
      ["POST", "/api/grup/ABCDEF/tagihan"],
    ] as const) {
      const r = await tanpa.inject({ method: m, url: u, ...(m === "GET" ? {} : { payload: {} }) });
      expect(r.statusCode, `${m} ${u}`).toBe(401);
    }
    await tanpa.close();
  });

  it("LG-01: gabung & buat grup lewat kode drop point; kode zona lain → 403; kode tak dikenal → 422", async () => {
    const host = await buatAkun("Host");
    const lain = await buatAkun();
    const r = await minta(host, "POST", "/api/grup", {
      slotKirimId: v("slot"),
      tujuan: tujuanDp(),
    });
    expect(r.status).toBe(201);
    const kode = (r.json["grup"] as { kode: string }).kode;
    const zonaLain = await minta(lain, "POST", `/api/grup/${kode}/gabung`, {
      tujuan: tujuanDp("dp-co-2"),
    });
    expect(zonaLain.status).toBe(403);
    expect(zonaLain.json["kode"]).toBe("ZONA_BERBEDA");
    const takDikenal = await minta(lain, "POST", `/api/grup/${kode}/gabung`, {
      tujuan: tujuanDp("dp-tidak-ada"),
    });
    expect(takDikenal.status).toBe(422);
    expect(
      (await minta(lain, "POST", `/api/grup/${kode}/gabung`, { tujuan: tujuanDp() })).status,
    ).toBe(200);
    expect(
      await angka(
        `SELECT count(*)::int AS v FROM peserta_grup p JOIN grup g ON g.id = p.grup_id
          WHERE g.kode_link = $1 AND p.drop_point_id = $2`,
        [kode, v("dp1")],
      ),
    ).toBe(2);
    // Format kode drop point salah → 400 (body ketat).
    expect(
      (
        await minta(lain, "POST", `/api/grup/${kode}/gabung`, {
          tujuan: { jenis: "DROP_POINT", dropPointKode: "Bukan Kode!" },
        })
      ).status,
    ).toBe(400);
  });

  it("TC-GO-57: pilih tujuan: alamat milik sendiri di zona grup; alamat zona lain → 403; alamat akun lain → 422", async () => {
    const { kode, akun } = await grupSiap({ siap: false });
    const a1 = akun[1] ?? "";
    const alamatZona2 = await alamatUntuk(a1, "zona2");
    const beda = await minta(a1, "PUT", `/api/grup/${kode}/tujuan`, {
      tujuan: { jenis: "ALAMAT", alamatId: alamatZona2 },
    });
    expect(beda.status).toBe(403);
    expect(beda.json["kode"]).toBe("ZONA_BERBEDA");
    const milikLain = await alamatUntuk(akun[2] ?? "");
    expect(
      (
        await minta(a1, "PUT", `/api/grup/${kode}/tujuan`, {
          tujuan: { jenis: "ALAMAT", alamatId: milikLain },
        })
      ).status,
    ).toBe(422);
    const sendiri = await alamatUntuk(a1);
    expect(
      (
        await minta(a1, "PUT", `/api/grup/${kode}/tujuan`, {
          tujuan: { jenis: "ALAMAT", alamatId: sendiri },
        })
      ).status,
    ).toBe(204);
    const p = await minta(a1, "GET", `/api/grup/${kode}/checkout`);
    expect(p.status).toBe(200);
    expect(p.json["tujuanSaya"]).toMatchObject({
      caraKirim: "ANTAR_RUMAH",
      alamat: { label: "Rumah" },
    });
    // CU-03: pratinjau memuat kode zona grup (web memuat alamat & drop point zona ini).
    expect(p.json["grup"]).toMatchObject({ zonaKode: "z-co-1" });
  });

  it("pratinjau: harga Belanja Bareng, ongkir perkiraan dibagi, tanpa modal/versi/PII; host melihat bayar semua (samaran)", async () => {
    const { kode, akun, host } = await grupSiap({ antar: [1, 2] });
    const r = await minta(akun[1] ?? "", "GET", `/api/grup/${kode}/checkout`);
    expect(r.status).toBe(200);
    expect(r.json["jenisHarga"]).toBe("GRUP");
    const t = r.json["tagihanSaya"] as Record<string, unknown>;
    expect(t).toMatchObject({
      subtotalBarangRp: 2_200,
      ongkirPerkiraan: true,
      caraKirim: "ANTAR_RUMAH",
    });
    expect(Number(t["ongkirRp"])).toBeGreaterThan(0);
    expect(r.json["bayarSemua"]).toBeNull();
    expect(r.teks).not.toMatch(/modal|versi|hv1:|lat|lng|Jalan Palsu/i);
    // R-1 (K-32): tanpa permintaan eksplisit host, rincian per anggota tidak dikirim.
    expect((await minta(host, "GET", `/api/grup/${kode}/checkout`)).json["bayarSemua"]).toBeNull();
    expect(
      (await minta(akun[1] ?? "", "GET", `/api/grup/${kode}/checkout?mode=HOST`)).json[
        "bayarSemua"
      ],
    ).toBeNull();
    const h = await minta(host, "GET", `/api/grup/${kode}/checkout?mode=HOST`);
    const bs = h.json["bayarSemua"] as { anggota: { samaran: string }[]; totalRp: number };
    expect(bs.anggota.map((a) => a.samaran).sort()).toEqual(["A***", "A***", "A***"]);
    const total = (h.json["tagihanSaya"] as { totalRp: number }).totalRp;
    expect(bs.totalRp).toBeGreaterThan(total);
  });

  it("CU-05: pratinjau ?pakaiSaldo=1 sebelum Siap → perkiraan saldo dipakai/sisa bayar; tanpa query 0; nilai lain 400; pilihan tersimpan tidak berubah", async () => {
    const { kode, akun } = await grupSiap({ siap: false, antar: [1] });
    const a1 = akun[1] ?? "";
    await isiSaldo(a1, 500);
    const tanpa = await minta(a1, "GET", `/api/grup/${kode}/checkout`);
    expect(tanpa.status).toBe(200);
    const t0 = tanpa.json["tagihanSaya"] as {
      totalRp: number;
      saldo: { tersediaRp: number; dipakaiPerkiraanRp: number; sisaBayarPerkiraanRp: number };
    };
    expect(t0.saldo).toEqual({
      tersediaRp: 500,
      dipakaiPerkiraanRp: 0,
      sisaBayarPerkiraanRp: t0.totalRp,
    });
    const dengan = await minta(a1, "GET", `/api/grup/${kode}/checkout?pakaiSaldo=1`);
    expect(dengan.status).toBe(200);
    const t1 = dengan.json["tagihanSaya"] as typeof t0;
    expect(t1.totalRp).toBe(t0.totalRp);
    expect(t1.saldo).toEqual({
      tersediaRp: 500,
      dipakaiPerkiraanRp: Math.min(500, t1.totalRp),
      sisaBayarPerkiraanRp: t1.totalRp - Math.min(500, t1.totalRp),
    });
    expect(dengan.json["siap"]).toMatchObject({ saya: false, pakaiSaldo: false });
    for (const q2 of [
      "pakaiSaldo=0",
      "pakaiSaldo=true",
      "pakaiSaldo=1&x=1",
      "pakaiSaldo=1&pakaiSaldo=1",
    ]) {
      expect((await minta(a1, "GET", `/api/grup/${kode}/checkout?${q2}`)).status).toBe(400);
    }
    expect((await minta(a1, "GET", `/api/grup/${kode}/checkout`)).json["siap"]).toMatchObject({
      pakaiSaldo: false,
    });
  });

  it("TC-GO-44, TC-GO-45: terbit SENDIRI: guard (bukan host, belum Siap, body harga) lalu 201; invarian DB; ulang 200; kunci lain 409; keranjang terkunci", async () => {
    const { kode, grupId, akun, host } = await grupSiap({ siap: false, antar: [1] });
    expect((await terbit(akun[1] ?? "", kode)).status).toBe(403);
    const belum = await terbit(host, kode);
    expect(belum.status).toBe(409);
    expect(belum.json).toMatchObject({ kode: "ANGGOTA_BELUM_SIAP", rincian: { jumlah: 2 } });
    for (const a of akun.slice(1)) {
      expect((await siapkan(a, kode)).status).toBe(204);
    }
    // Harga/berat/ongkir/akun dari klien → 400 (body ketat), tidak ada efek.
    for (const asing of [{ hargaRp: 1 }, { beratGram: 1 }, { ongkirRp: 0 }, { akunId: host }]) {
      expect((await terbit(host, kode, asing)).status).toBe(400);
    }
    expect(await angka(`SELECT count(*)::int AS v FROM invoice WHERE grup_id = $1`, [grupId])).toBe(
      0,
    );

    const r = await terbit(host, kode, { kunciIdempotensi: "kunci-uji-0001" });
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({ caraBayar: "SENDIRI", ulang: false, jumlahTagihan: 3 });
    const tagihanSaya = r.json["tagihanSaya"] as { id: string; status: string; totalRp: number }[];
    expect(tagihanSaya).toHaveLength(1);
    expect(tagihanSaya[0]).toMatchObject({ status: "DITERBITKAN", totalRp: 2_200 });

    expect(
      await q(`SELECT status, cara_bayar, harga_grup_berlaku FROM grup WHERE id = $1`, [grupId]),
    ).toEqual([{ status: "TAGIHAN_TERBIT", cara_bayar: "SENDIRI", harga_grup_berlaku: true }]);
    expect(
      await angka(
        `SELECT count(*)::int AS v FROM peserta_grup WHERE grup_id = $1 AND status = 'MENUNGGU_BAYAR'`,
        [grupId],
      ),
    ).toBe(3);
    // Peserta antar rumah: alamat disalin, baris ONGKIR milik peserta itu; drop point tanpa ONGKIR.
    expect(
      await angka(
        `SELECT count(*)::int AS v FROM peserta_grup WHERE grup_id = $1 AND alamat_snapshot IS NOT NULL`,
        [grupId],
      ),
    ).toBe(1);
    expect(
      await angka(
        `SELECT count(*)::int AS v FROM baris_invoice b JOIN invoice i ON i.id = b.invoice_id
          WHERE i.grup_id = $1 AND b.jenis = 'ONGKIR'`,
        [grupId],
      ),
    ).toBe(1);
    expect(
      await angka(
        `SELECT count(*)::int AS v FROM outbox WHERE grup_id = $1 AND kunci_idempotensi LIKE 'wa:tagihan_terbit:%'`,
        [grupId],
      ),
    ).toBe(3);
    await periksaInvarian(grupId);

    const ulang = await terbit(host, kode, { kunciIdempotensi: "kunci-uji-0001" });
    expect(ulang.status).toBe(200);
    expect(ulang.json).toMatchObject({ ulang: true, jumlahTagihan: 3 });
    const kunciLain = await terbit(host, kode, { kunciIdempotensi: "kunci-uji-0002" });
    expect(kunciLain.status).toBe(409);
    expect(kunciLain.json["kode"]).toBe("TAGIHAN_SUDAH_TERBIT");
    // K-22: setelah terbit tidak bisa ubah barang / tujuan / siap.
    expect(
      (await minta(akun[1] ?? "", "PUT", `/api/grup/${kode}/keranjang/${v("sj1")}`, { qty: 9 }))
        .status,
    ).toBe(409);
    expect(
      (await minta(akun[2] ?? "", "PUT", `/api/grup/${kode}/tujuan`, { tujuan: tujuanDp() }))
        .status,
    ).toBe(409);
    expect(await angka(`SELECT count(*)::int AS v FROM invoice WHERE grup_id = $1`, [grupId])).toBe(
      3,
    );
  });

  it("ubah barang mencabut Siap (K-22)", async () => {
    const { kode, akun, host } = await grupSiap();
    expect(
      (await minta(akun[2] ?? "", "PUT", `/api/grup/${kode}/keranjang/${v("sj2")}`, { qty: 1 }))
        .status,
    ).toBe(200);
    const r = await terbit(host, kode);
    expect(r.status).toBe(409);
    expect(r.json["kode"]).toBe("ANGGOTA_BELUM_SIAP");
  });

  it("race: terbitkan paralel 10× → tepat 1 penerbitan, sisanya ulang", async () => {
    const { kode, grupId, host } = await grupSiap();
    const hasil = await Promise.all(Array.from({ length: 10 }, () => terbit(host, kode)));
    const status = hasil.map((h) => h.status).sort();
    expect(status.filter((s) => s === 201)).toHaveLength(1);
    expect(status.filter((s) => s === 200)).toHaveLength(9);
    expect(await angka(`SELECT count(*)::int AS v FROM invoice WHERE grup_id = $1`, [grupId])).toBe(
      3,
    );
    expect(
      await angka(
        `SELECT count(*)::int AS v FROM log_audit WHERE jenis = 'CHECKOUT_TAGIHAN_TERBIT' AND ref_id = $1`,
        [grupId],
      ),
    ).toBe(1);
    await periksaInvarian(grupId);
  });

  it("stok: dua grup paralel berebut stok terbatas → satu terbit, satu 422 STOK_KURANG; reservasi ≤ stok", async () => {
    // Stok 10; tiap grup butuh 3 × 2 = 6.
    const a = await grupSiap({ sj: "sjTerbatas" });
    const b = await grupSiap({ sj: "sjTerbatas" });
    const [ra, rb] = await Promise.all([terbit(a.host, a.kode), terbit(b.host, b.kode)]);
    const s = [ra.status, rb.status].sort();
    expect(s).toEqual([201, 422]);
    const gagal = ra.status === 422 ? ra : rb;
    expect(gagal.json).toMatchObject({
      kode: "STOK_KURANG",
      rincian: { satuanJualIds: [v("sjTerbatas")] },
    });
    expect(
      await angka(
        `SELECT COALESCE(SUM(qty_satuan_dasar), 0)::int AS v FROM reservasi_stok WHERE sku_id = $1 AND status = 'AKTIF'`,
        [v("sku_sjTerbatas")],
      ),
    ).toBe(6);
  });

  it("kuota promo: dua grup paralel, kuota 1 → tepat satu akun berdiskon; tagihan lain dihitung ulang tanpa diskon", async () => {
    await q(`INSERT INTO konfigurasi (kunci, nilai) VALUES ('promo.batas_bawah_bp', '0')
             ON CONFLICT (kunci) DO UPDATE SET nilai = EXCLUDED.nilai`);
    const aturan =
      await satu(`INSERT INTO aturan_diskon (nama, jenis, nilai_persen, cakupan_jenis, berlaku_mulai,
        berlaku_sampai, kuota, aktif) VALUES ('Uji kuota', 'PERSEN', 5, 'SEMUA', now() - interval '1 day',
        now() + interval '1 day', 1, true) RETURNING id`);
    try {
      const a = await grupSiap();
      const b = await grupSiap();
      const [ra, rb] = await Promise.all([terbit(a.host, a.kode), terbit(b.host, b.kode)]);
      expect([ra.status, rb.status]).toEqual([201, 201]);
      expect(await angka(`SELECT terpakai AS v FROM aturan_diskon WHERE id = $1`, [aturan])).toBe(
        1,
      );
      expect(
        await angka(
          `SELECT count(*)::int AS v FROM pemakaian_promo WHERE aturan_diskon_id = $1 AND status = 'DIRESERVASI'`,
          [aturan],
        ),
      ).toBe(1);
      // Tepat satu tagihan dengan potongan (= tagihan yang memegang reservasi).
      const berdiskon = await q(
        `SELECT i.id FROM invoice i WHERE i.grup_id IN ($1, $2) AND i.potongan_rp > 0`,
        [a.grupId, b.grupId],
      );
      expect(berdiskon).toHaveLength(1);
      expect(
        await angka(`SELECT count(*)::int AS v FROM pemakaian_promo WHERE invoice_id = $1`, [
          berdiskon[0]?.["id"],
        ]),
      ).toBe(1);
      // Baris BARANG berpotongan membawa β snapshot (CHECK 0014).
      expect(
        await angka(
          `SELECT count(*)::int AS v FROM baris_invoice WHERE invoice_id = $1 AND jenis = 'BARANG'
             AND potongan_baris_rp > 0 AND promo_batas_bawah_bp = 0`,
          [berdiskon[0]?.["id"]],
        ),
      ).toBe(1);
      await periksaInvarian(a.grupId);
      await periksaInvarian(b.grupId);
    } finally {
      await q(`UPDATE aturan_diskon SET aktif = false WHERE id = $1`, [aturan]);
    }
  });

  it("CHECK 0014: baris BARANG dengan φ di bawah modal atau potongan melewati β ditolak DB", async () => {
    const { kode, grupId, host } = await grupSiap();
    expect((await terbit(host, kode)).status).toBe(201);
    const [b] = await q(
      `SELECT b.id, b.invoice_id, b.peserta_id FROM baris_invoice b JOIN invoice i ON i.id = b.invoice_id
        WHERE i.grup_id = $1 AND b.jenis = 'BARANG' LIMIT 1`,
      [grupId],
    );
    const sisip = (
      harga: number,
      modal: number,
      pot: number,
      beta: number | null,
      phi: (number | null)[] = [111, 100],
      bebas = false,
    ) =>
      q(
        `INSERT INTO baris_invoice (invoice_id, peserta_id, jenis, satuan_jual_id, nama_snapshot, qty, level_harga,
           harga_dibayar_rp, modal_snapshot_rp, versi_harga, bebas_ppn, nilai_rp, potongan_baris_rp,
           ppn_faktor_pembilang, ppn_faktor_penyebut, promo_batas_bawah_bp)
         VALUES ($1, $2, 'BARANG', $3, 'Uji', 1, 'SATUAN', $4, $5, 'hv1:uji', $10, $4, $6, $7, $8, $9)`,
        [
          b?.["invoice_id"],
          b?.["peserta_id"],
          v("sj2"),
          harga,
          modal,
          pot,
          phi[0],
          phi[1],
          beta,
          bebas,
        ],
      );
    // 1.100 / 1,11 < 1.000 → PG-1 tanpa PPN gagal walau harga termasuk PPN > modal (φ uji 111/100).
    await expect(sisip(1_100, 1_000, 0, null)).rejects.toThrow(
      /baris_harga_tanpa_ppn_di_atas_modal|baris_bersih_tanpa_ppn_tidak_di_bawah_modal/,
    );
    // CHECK lama (harga termasuk PPN) tidak akan menangkap baris ini: 1.100 > 1.000.
    await expect(sisip(1_105, 1_000, 0, null)).rejects.toThrow(/tanpa_ppn/);
    // Potongan tanpa β → ditolak.
    await expect(sisip(1_200, 1_000, 10, null, [1, 1], true)).rejects.toThrow(
      /baris_promo_di_atas_batas_bawah/,
    );
    // Potongan melewati β (1.200 − 150 = 1.050 < 1.000 × 1,1).
    await expect(sisip(1_200, 1_000, 150, 1_000, [1, 1], true)).rejects.toThrow(
      /baris_promo_di_atas_batas_bawah/,
    );
    // Putaran 1 (logika tiga nilai): φ terisi sebagian → ditolak (dulu lolos karena CHECK bernilai NULL).
    // T-056: trigger `baris_invoice_phi_wajib` (0025) menolaknya lebih dulu.
    await expect(sisip(1_200, 1_000, 0, null, [111, null])).rejects.toThrow(
      /baris_invoice_phi_wajib|baris_phi_konsisten|baris_harga_tanpa_ppn_di_atas_modal|baris_bersih_tanpa_ppn_tidak_di_bawah_modal/,
    );
    await expect(sisip(1_200, 1_000, 0, null, [null, 100])).rejects.toThrow(
      /baris_invoice_phi_wajib|baris_phi_konsisten|baris_harga_tanpa_ppn_di_atas_modal|baris_bersih_tanpa_ppn_tidak_di_bawah_modal/,
    );
    // Produk kena PPN (bebas_ppn = false) wajib φ > 1: φ 1/1 → ditolak.
    await expect(sisip(1_200, 1_000, 0, null, [1, 1], false)).rejects.toThrow(
      /baris_phi_konsisten/,
    );
    // T-056 (O-3 T-055): baris BARANG tanpa φ → ditolak trigger 0025 (dulu lolos semua CHECK tanpa PPN).
    await expect(
      q(
        `INSERT INTO baris_invoice (invoice_id, peserta_id, jenis, satuan_jual_id, nama_snapshot, qty, level_harga,
           harga_dibayar_rp, modal_snapshot_rp, versi_harga, bebas_ppn, nilai_rp, promo_batas_bawah_bp)
         VALUES ($1, $2, 'BARANG', $3, 'Uji', 1, 'SATUAN', 1200, 1000, 'hv1:uji', true, 1200, 0)`,
        [b?.["invoice_id"], b?.["peserta_id"], v("sj2")],
      ),
    ).rejects.toThrow(/baris_invoice_phi_wajib/);
    // β hanya untuk baris BARANG ber-φ: baris non-barang dengan β → ditolak CHECK.
    await expect(
      q(
        `INSERT INTO baris_invoice (invoice_id, peserta_id, jenis, nama_snapshot, nilai_rp, promo_batas_bawah_bp)
         VALUES ($1, $2, 'ONGKIR', 'Ongkir', 1, 0)`,
        [b?.["invoice_id"], b?.["peserta_id"]],
      ),
    ).rejects.toThrow(/baris_batas_bawah_valid/);
    // Baris sah lengkap tetap diterima.
    await expect(sisip(1_200, 1_000, 0, null, [111, 100], false)).resolves.toBeDefined();
    // φ bebas PPN harus 1/1.
    await expect(
      q(`UPDATE baris_invoice SET ppn_faktor_pembilang = 2 WHERE id = $1`, [b?.["id"]]),
    ).rejects.toThrow(/baris_phi_konsisten|baris_snapshot_pagar/);
  });

  it("HOST bayar semua: satu tagihan gabungan atas host, perantara DIGANTI, ongkir per peserta, promo per akun lewat rantai; saldo host menutup penuh → I2 LUNAS", async () => {
    await q(`INSERT INTO konfigurasi (kunci, nilai) VALUES ('promo.batas_bawah_bp', '0')
             ON CONFLICT (kunci) DO UPDATE SET nilai = EXCLUDED.nilai`);
    const aturan =
      await satu(`INSERT INTO aturan_diskon (nama, jenis, nilai_persen, cakupan_jenis, berlaku_mulai,
        berlaku_sampai, aktif) VALUES ('Uji host', 'PERSEN', 5, 'SEMUA', now() - interval '1 day',
        now() + interval '1 day', true) RETURNING id`);
    try {
      const { kode, grupId, akun, host } = await grupSiap({ antar: [0, 2] });
      await isiSaldo(host, 1_000_000);
      const saldoAwal = await angka(`SELECT saldo_rp AS v FROM akun_saldo WHERE akun_id = $1`, [
        host,
      ]);
      const r = await terbit(host, kode, {
        caraBayar: "HOST",
        pakaiSaldo: true,
        totalDisetujuiRp: await totalBayarSemua(host, kode),
      });
      expect(r.status).toBe(201);
      expect(r.json).toMatchObject({ caraBayar: "HOST", jumlahTagihan: 1 });
      const [g] = await q(
        `SELECT id, status, gabungan, pembayar_akun_id, total_rp::bigint AS total, saldo_dipakai_rp::bigint AS sal,
                cardinality(menggantikan_invoice_ids) AS n, lunas_pada, ongkir_rp
           FROM invoice WHERE grup_id = $1 AND gabungan`,
        [grupId],
      );
      expect(g).toMatchObject({ status: "LUNAS", gabungan: true, pembayar_akun_id: host, n: 3 });
      expect(Number(g?.["sal"])).toBe(Number(g?.["total"]));
      expect(g?.["lunas_pada"]).not.toBeNull();
      expect(
        await angka(
          `SELECT count(*)::int AS v FROM invoice WHERE grup_id = $1 AND status = 'DIGANTI'`,
          [grupId],
        ),
      ).toBe(3);
      // invoice_peserta aktif hanya di tagihan gabungan; semua peserta LUNAS (§5.6).
      expect(
        await angka(
          `SELECT count(*)::int AS v FROM invoice_peserta WHERE grup_id = $1 AND aktif AND invoice_id = $2`,
          [grupId, g?.["id"]],
        ),
      ).toBe(3);
      expect(
        await angka(
          `SELECT count(*)::int AS v FROM peserta_grup WHERE grup_id = $1 AND status = 'LUNAS'`,
          [grupId],
        ),
      ).toBe(3);
      expect(await angka(`SELECT akun_lunas AS v FROM grup WHERE id = $1`, [grupId])).toBe(3);
      // Ongkir per peserta antar rumah (2 baris), Σ = ongkir tagihan gabungan.
      expect(
        await angka(
          `SELECT COALESCE(SUM(nilai_rp), 0)::bigint AS v FROM baris_invoice WHERE invoice_id = $1 AND jenis = 'ONGKIR'`,
          [g?.["id"]],
        ),
      ).toBe(Number(g?.["ongkir_rp"]));
      expect(
        await angka(
          `SELECT count(*)::int AS v FROM baris_invoice WHERE invoice_id = $1 AND jenis = 'ONGKIR'`,
          [g?.["id"]],
        ),
      ).toBe(2);
      // Diskon per akun (3 reservasi di tagihan perantara, kini TERPAKAI lewat rantai K-37), kuota sekali.
      expect(
        await q(
          `SELECT status, count(*)::int AS n FROM pemakaian_promo WHERE aturan_diskon_id = $1 GROUP BY status`,
          [aturan],
        ),
      ).toEqual([{ status: "TERPAKAI", n: 3 }]);
      expect(await angka(`SELECT terpakai AS v FROM aturan_diskon WHERE id = $1`, [aturan])).toBe(
        3,
      );
      expect(await angka(`SELECT saldo_rp AS v FROM akun_saldo WHERE akun_id = $1`, [host])).toBe(
        saldoAwal - Number(g?.["total"]),
      );
      // WA: tidak ada WA-04 untuk tagihan yang sudah LUNAS; WA-04b tetap ke 2 anggota non-host (R-2).
      expect(
        await q(
          `SELECT payload->>'template' AS t, count(*)::int AS n FROM outbox WHERE grup_id = $1 GROUP BY 1`,
          [grupId],
        ),
      ).toEqual([{ t: "tagihan_dibayar_host", n: 2 }]);
      await periksaInvarian(grupId);
      expect(akun).toHaveLength(3);
    } finally {
      await q(`UPDATE aturan_diskon SET aktif = false WHERE id = $1`, [aturan]);
    }
  });

  it("TC-GO-23: alur penuh: terbit → bayar QRIS (mock Xendit T-029) → webhook PAID (T-030) → cut-off T-023 (harga turun) → selisih ke saldo pembayar", async () => {
    const { kode, grupId, akun, host } = await grupSiap({ slot: "slotAlur" });
    expect((await terbit(host, kode)).status).toBe(201);
    for (const a of akun) {
      const [inv] = await q(`SELECT id FROM invoice WHERE grup_id = $1 AND pembayar_akun_id = $2`, [
        grupId,
        a,
      ]);
      const b = await minta(a, "POST", `/api/tagihan/${String(inv?.["id"])}/bayar`, {
        metode: "QRIS",
      });
      expect(b.status).toBe(200);
      const [p] = await q(
        `SELECT id, xendit_ref, jumlah_rp FROM pembayaran WHERE invoice_id = $1`,
        [inv?.["id"]],
      );
      const pid = String(p?.["id"]);
      mock.bayar(pid);
      const wh = await app.inject({
        method: "POST",
        url: "/api/webhook/xendit",
        headers: {
          "content-type": "application/json",
          "x-callback-token": TOKEN,
          "webhook-id": `wh-co-${String(++nEvent)}`,
        },
        payload: JSON.stringify({
          event: "payment.capture",
          business_id: "bisnis-uji",
          created: new Date().toISOString(),
          data: {
            payment_id: `py-co-${String(nEvent)}`,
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
    }
    expect(
      await angka(
        `SELECT count(*)::int AS v FROM invoice WHERE grup_id = $1 AND status = 'LUNAS'`,
        [grupId],
      ),
    ).toBe(3);

    // Cut-off: slot lewat waktu, harga Belanja Bareng turun (fiktif 1.050 < D 1.100) → selisih ke saldo.
    await q(`UPDATE slot_kirim SET cut_off_pada = now() - interval '1 minute' WHERE id = $1`, [
      v("slotAlur"),
    ]);
    const repo = buatRepoCutoff(db);
    const ev = await repo.evaluasi(grupId, new Date());
    expect(ev.jenis).toBe("BUTUH_EKSTERNAL");
    if (ev.jenis !== "BUTUH_EKSTERNAL") return;
    const hasil = await repo.terapkan({
      grupId,
      sekarang: new Date(),
      eksternal: {
        stok: new Map(ev.kebutuhanStok.map((k) => [k.skuId, k.qtySatuanDasar])),
        harga: new Map(
          ev.satuanJualIds.map((s) => [
            s,
            { modalRp: 1_000, hargaPerLevel: { SATUAN: 1_200, MITRA_GROSIR: 1_050 } },
          ]),
        ),
        ppnFaktor: null,
      },
    });
    expect(hasil).toMatchObject({ jenis: "HARGA_TERKUNCI", selisihRp: 3 * 2 * 50, refundRp: 0 });
    for (const a of akun) {
      expect(
        await angka(
          `SELECT COALESCE(SUM(jumlah_rp), 0)::bigint AS v FROM ledger_saldo WHERE akun_id = $1 AND jenis = 'SELISIH_HARGA'`,
          [a],
        ),
      ).toBe(2 * 50);
    }
    expect(
      await angka(
        `SELECT count(*)::int AS v FROM reservasi_stok r JOIN baris_invoice b ON b.id = r.baris_invoice_id
           JOIN invoice i ON i.id = b.invoice_id WHERE i.grup_id = $1 AND r.status = 'TERPAKAI'`,
        [grupId],
      ),
    ).toBe(3);
    expect(await cariSelisihSaldo(db)).toEqual([]);
  });

  it("alur TTL: terbit (anggota pakai saldo) → tidak bayar → J-01 → KEDALUWARSA + SALDO_BALIK, reservasi DILEPAS, grup BATAL (lunas < 3)", async () => {
    const { kode, grupId, akun, host } = await grupSiap({ slot: "slotTtl", pakaiSaldo: [1] });
    const a1 = akun[1] ?? "";
    await isiSaldo(a1, 1_000);
    const r = await terbit(host, kode);
    expect(r.status).toBe(201);
    const [inv] = await q(
      `SELECT id, saldo_dipakai_rp AS sal, sisa_bayar_rp AS sisa, kedaluwarsa_pada FROM invoice
        WHERE grup_id = $1 AND pembayar_akun_id = $2`,
      [grupId, a1],
    );
    expect(Number(inv?.["sal"])).toBe(1_000);
    expect(Number(inv?.["sisa"])).toBe(1_200);
    expect(await angka(`SELECT saldo_rp AS v FROM akun_saldo WHERE akun_id = $1`, [a1])).toBe(0);

    const lewat = new Date(new Date(String(inv?.["kedaluwarsa_pada"])).getTime() + 1_000);
    const ttl = new LayananTtl({
      repo: buatRepoTtl(db),
      gateway,
      konfirmasi: new LayananKonfirmasi({
        repo: buatRepoKonfirmasi(db),
        gateway,
        jam: () => lewat,
      }),
      alert: buatPencatatAlert(db),
      pemegang: `uji-${randomBytes(3).toString("hex")}`,
      jam: () => lewat,
    });
    const semua = await q(`SELECT id FROM invoice WHERE grup_id = $1 ORDER BY id`, [grupId]);
    for (const i of semua) await ttl.proses(String(i["id"]));
    expect(
      await angka(
        `SELECT count(*)::int AS v FROM invoice WHERE grup_id = $1 AND status = 'KEDALUWARSA'`,
        [grupId],
      ),
    ).toBe(3);
    expect(
      await angka(
        `SELECT COALESCE(SUM(jumlah_rp), 0)::bigint AS v FROM ledger_saldo WHERE invoice_id = $1 AND jenis = 'SALDO_BALIK'`,
        [inv?.["id"]],
      ),
    ).toBe(1_000);
    expect(await angka(`SELECT saldo_rp AS v FROM akun_saldo WHERE akun_id = $1`, [a1])).toBe(
      1_000,
    );
    expect(
      await angka(
        `SELECT count(*)::int AS v FROM peserta_grup WHERE grup_id = $1 AND status = 'DIKELUARKAN'`,
        [grupId],
      ),
    ).toBe(3);
    expect(
      await angka(
        `SELECT count(*)::int AS v FROM reservasi_stok r JOIN baris_invoice b ON b.id = r.baris_invoice_id
           JOIN invoice i ON i.id = b.invoice_id WHERE i.grup_id = $1 AND r.status <> 'DILEPAS'`,
        [grupId],
      ),
    ).toBe(0);
    expect(
      await angka(`SELECT count(*)::int AS v FROM grup WHERE id = $1 AND status = 'BATAL'`, [
        grupId,
      ]),
    ).toBe(1);
    expect(await cariSelisihSaldo(db)).toEqual([]);
  });

  it("modal basi (putaran 1): cache katalog terisi lalu modal naik → terbit memakai snapshot segar; tagihan tidak pernah di bawah modal terkini", async () => {
    const katalogCache = new LayananKatalog({
      repo: buatRepoKatalog(db),
      snapshot: buatPembacaSnapshotInventori(db),
      sumber: "local",
      konfigurasiHarga: KONFIGURASI_HARGA_BAWAAN,
      maksUmurDataMenit: 15,
      cacheMs: 600_000,
    });
    const a = appCheckout(katalogCache);
    try {
      const { kode, grupId, host } = await grupSiap({ sj: "sjModal" });
      const pr = await a.inject({
        method: "GET",
        url: `/api/grup/${kode}/checkout`,
        headers: { "x-uji-akun": host },
      });
      expect(pr.json<{ jenisHarga: string }>().jenisHarga).toBe("GRUP");
      // Modal naik di atas Harga Belanja Bareng (fiktif 1.150 > 1.100): sel Mitra tidak sah lagi.
      await q(`UPDATE modal_satuan_jual SET modal_rp = 1150 WHERE satuan_jual_id = $1`, [
        v("sjModal"),
      ]);
      const r = await a.inject({
        method: "POST",
        url: `/api/grup/${kode}/tagihan`,
        headers: { "x-uji-akun": host },
        payload: { caraBayar: "SENDIRI", pakaiSaldo: false },
      });
      expect(r.statusCode).toBe(201);
      const baris = await q(
        `SELECT DISTINCT b.harga_dibayar_rp AS d, b.modal_snapshot_rp AS m FROM baris_invoice b
           JOIN invoice i ON i.id = b.invoice_id WHERE i.grup_id = $1 AND b.jenis = 'BARANG'`,
        [grupId],
      );
      expect(baris).toEqual([{ d: "1200", m: "1150" }]);
      await periksaInvarian(grupId);
    } finally {
      await a.close();
      await q(`UPDATE modal_satuan_jual SET modal_rp = 1000 WHERE satuan_jual_id = $1`, [
        v("sjModal"),
      ]);
    }
  });

  it("modal basi di dalam transaksi: snapshot penerbitan basi → modal dibaca ulang berbeda → 409 CHECKOUT_BERUBAH tanpa efek", async () => {
    const dasar = new LayananKatalog({
      repo: buatRepoKatalog(db),
      snapshot: buatPembacaSnapshotInventori(db),
      sumber: "local",
      konfigurasiHarga: KONFIGURASI_HARGA_BAWAAN,
      maksUmurDataMenit: 15,
      cacheMs: 600_000,
    });
    // Katalog rusak sengaja: "segar" juga dari cache (mensimulasikan perubahan modal setelah snapshot).
    const a = appCheckout({
      snapshot: (g) => dasar.snapshot(g),
      snapshotSegar: (g) => dasar.snapshot(g),
    });
    try {
      const { kode, grupId, host } = await grupSiap({ sj: "sjModal" });
      await dasar.snapshot(v("g"));
      await q(`UPDATE modal_satuan_jual SET modal_rp = 1050 WHERE satuan_jual_id = $1`, [
        v("sjModal"),
      ]);
      const r = await a.inject({
        method: "POST",
        url: `/api/grup/${kode}/tagihan`,
        headers: { "x-uji-akun": host },
        payload: { caraBayar: "SENDIRI", pakaiSaldo: false },
      });
      expect(r.statusCode).toBe(409);
      expect(r.json()).toMatchObject({ kode: "CHECKOUT_BERUBAH" });
      expect(
        await angka(`SELECT count(*)::int AS v FROM invoice WHERE grup_id = $1`, [grupId]),
      ).toBe(0);
      expect(await q(`SELECT status FROM grup WHERE id = $1`, [grupId])).toEqual([
        { status: "AKTIF" },
      ]);
    } finally {
      await a.close();
      await q(`UPDATE modal_satuan_jual SET modal_rp = 1000 WHERE satuan_jual_id = $1`, [
        v("sjModal"),
      ]);
    }
  });

  it("TC-GO-04: CK-11/P11: harga GRUP → SATUAN setelah Siap → saldo anggota tidak didebit melebihi total yang disetujui", async () => {
    const { kode, grupId, akun, host } = await grupSiap({ pakaiSaldo: [1, 2] });
    const a1 = akun[1] ?? "";
    const a2 = akun[2] ?? "";
    await isiSaldo(a1, 100_000);
    await isiSaldo(a2, 100_000);
    const p = await minta(a1, "GET", `/api/grup/${kode}/checkout`);
    const siap = p.json["siap"] as { saya: boolean; pakaiSaldo: boolean; totalDisetujuiRp: number };
    expect(siap).toMatchObject({ saya: true, pakaiSaldo: true, totalDisetujuiRp: 2_200 });
    // Konfigurasi minimum belanja naik setelah anggota Siap → syarat total tidak terpenuhi → harga satuan.
    await q(`UPDATE konfigurasi SET nilai = '100000000' WHERE kunci = 'grup.minimum_belanja_rp'`);
    try {
      expect((await terbit(host, kode)).status).toBe(201);
    } finally {
      await q(`UPDATE konfigurasi SET nilai = '5000' WHERE kunci = 'grup.minimum_belanja_rp'`);
    }
    for (const a of [a1, a2]) {
      const [inv] = await q(
        `SELECT total_rp::bigint AS t, saldo_dipakai_rp::bigint AS s, status FROM invoice
          WHERE grup_id = $1 AND pembayar_akun_id = $2`,
        [grupId, a],
      );
      expect(inv).toMatchObject({ t: "2400", s: "0", status: "DITERBITKAN" });
      expect(await angka(`SELECT saldo_rp AS v FROM akun_saldo WHERE akun_id = $1`, [a])).toBe(
        100_000,
      );
    }
    const [audit] = await q(
      `SELECT data->'saldoTidakDipakai' AS x FROM log_audit WHERE jenis = 'CHECKOUT_TAGIHAN_TERBIT' AND ref_id = $1`,
      [grupId],
    );
    expect((audit?.["x"] as string[]).length).toBe(2);
  });

  it("CK-11: total sama dengan yang disetujui → saldo didebit; gabung anggota baru & ganti tujuan mencabut Siap semua", async () => {
    const g1 = await grupSiap({ pakaiSaldo: [1] });
    await isiSaldo(g1.akun[1] ?? "", 500);
    expect((await terbit(g1.host, g1.kode)).status).toBe(201);
    expect(
      await angka(
        `SELECT saldo_dipakai_rp AS v FROM invoice WHERE grup_id = $1 AND pembayar_akun_id = $2`,
        [g1.grupId, g1.akun[1]],
      ),
    ).toBe(500);

    const g2 = await grupSiap();
    const baru = await buatAkun();
    expect(
      (await minta(baru, "POST", `/api/grup/${g2.kode}/gabung`, { tujuan: tujuanDp() })).status,
    ).toBe(200);
    const r = await terbit(g2.host, g2.kode);
    expect(r.json).toMatchObject({ kode: "ANGGOTA_BELUM_SIAP", rincian: { jumlah: 2 } });
    for (const a of g2.akun.slice(1)) {
      expect((await siapkan(a, g2.kode, true)).status).toBe(204);
    }
    const al = await alamatUntuk(g2.akun[2] ?? "");
    expect(
      (
        await minta(g2.akun[2] ?? "", "PUT", `/api/grup/${g2.kode}/tujuan`, {
          tujuan: { jenis: "ALAMAT", alamatId: al },
        })
      ).status,
    ).toBe(204);
    expect(
      await q(
        `SELECT siap_pada, pakai_saldo, siap_total_rp FROM keranjang WHERE grup_id = $1 AND siap_pada IS NOT NULL`,
        [g2.grupId],
      ),
    ).toEqual([]);
    expect((await terbit(g2.host, g2.kode)).json["kode"]).toBe("ANGGOTA_BELUM_SIAP");
  });

  it("TC-GO-12: R-3: HOST tanpa saldo → bayar gabungan (webhook PAID) → cut-off → selisih ke host", async () => {
    const { kode, grupId, akun, host } = await grupSiap({ slot: "slotHost" });
    expect(
      (
        await terbit(host, kode, {
          caraBayar: "HOST",
          totalDisetujuiRp: await totalBayarSemua(host, kode),
        })
      ).status,
    ).toBe(201);
    const [g] = await q(`SELECT id FROM invoice WHERE grup_id = $1 AND gabungan`, [grupId]);
    await bayarLunas(host, String(g?.["id"]));
    expect(
      await angka(
        `SELECT count(*)::int AS v FROM peserta_grup WHERE grup_id = $1 AND status = 'LUNAS'`,
        [grupId],
      ),
    ).toBe(3);
    const h = await cutoffGrup(grupId, "slotHost", 1_050);
    expect(h).toMatchObject({ jenis: "HARGA_TERKUNCI", selisihRp: 3 * 2 * 50 });
    // G-06b: semua kredit ke akun pembayar (host); anggota tidak menerima apa pun.
    expect(
      await angka(
        `SELECT COALESCE(SUM(jumlah_rp), 0)::bigint AS v FROM ledger_saldo WHERE akun_id = $1 AND jenis = 'SELISIH_HARGA'`,
        [host],
      ),
    ).toBe(300);
    for (const a of akun.slice(1)) {
      expect(
        await angka(`SELECT count(*)::int AS v FROM ledger_saldo WHERE akun_id = $1`, [a]),
      ).toBe(0);
    }
    expect(await cariSelisihSaldo(db)).toEqual([]);
  });

  it("R-3: HOST + saldo sebagian → J-01 → gabungan KEDALUWARSA, SALDO_BALIK ke host, reservasi promo seluruh rantai DILEPAS", async () => {
    await q(`INSERT INTO konfigurasi (kunci, nilai) VALUES ('promo.batas_bawah_bp', '0')
             ON CONFLICT (kunci) DO UPDATE SET nilai = EXCLUDED.nilai`);
    const aturan =
      await satu(`INSERT INTO aturan_diskon (nama, jenis, nilai_persen, cakupan_jenis, berlaku_mulai,
        berlaku_sampai, aktif) VALUES ('Uji host ttl', 'PERSEN', 5, 'SEMUA', now() - interval '1 day',
        now() + interval '1 day', true) RETURNING id`);
    try {
      const { kode, grupId, host } = await grupSiap({ slot: "slotTtl" });
      await isiSaldo(host, 700);
      expect(
        (
          await terbit(host, kode, {
            caraBayar: "HOST",
            pakaiSaldo: true,
            totalDisetujuiRp: await totalBayarSemua(host, kode),
          })
        ).status,
      ).toBe(201);
      const [g] = await q(
        `SELECT id, saldo_dipakai_rp::bigint AS s, kedaluwarsa_pada FROM invoice WHERE grup_id = $1 AND gabungan`,
        [grupId],
      );
      expect(g?.["s"]).toBe("700");
      expect(await angka(`SELECT terpakai AS v FROM aturan_diskon WHERE id = $1`, [aturan])).toBe(
        3,
      );
      const lewat = new Date(new Date(String(g?.["kedaluwarsa_pada"])).getTime() + 1_000);
      const ttl = new LayananTtl({
        repo: buatRepoTtl(db),
        gateway,
        konfirmasi: new LayananKonfirmasi({
          repo: buatRepoKonfirmasi(db),
          gateway,
          jam: () => lewat,
        }),
        alert: buatPencatatAlert(db),
        pemegang: `uji-${randomBytes(3).toString("hex")}`,
        jam: () => lewat,
      });
      await ttl.proses(String(g?.["id"]));
      expect(await q(`SELECT status FROM invoice WHERE id = $1`, [g?.["id"]])).toEqual([
        { status: "KEDALUWARSA" },
      ]);
      expect(
        await angka(
          `SELECT COALESCE(SUM(jumlah_rp), 0)::bigint AS v FROM ledger_saldo WHERE invoice_id = $1 AND jenis = 'SALDO_BALIK' AND akun_id = $2`,
          [g?.["id"], host],
        ),
      ).toBe(700);
      expect(await angka(`SELECT saldo_rp AS v FROM akun_saldo WHERE akun_id = $1`, [host])).toBe(
        700,
      );
      expect(
        await q(
          `SELECT status, count(*)::int AS n FROM pemakaian_promo WHERE aturan_diskon_id = $1 GROUP BY status`,
          [aturan],
        ),
      ).toEqual([{ status: "DILEPAS", n: 3 }]);
      expect(await angka(`SELECT terpakai AS v FROM aturan_diskon WHERE id = $1`, [aturan])).toBe(
        0,
      );
      expect(
        await angka(
          `SELECT count(*)::int AS v FROM peserta_grup WHERE grup_id = $1 AND status = 'DIKELUARKAN'`,
          [grupId],
        ),
      ).toBe(3);
      expect(await cariSelisihSaldo(db)).toEqual([]);
    } finally {
      await q(`UPDATE aturan_diskon SET aktif = false WHERE id = $1`, [aturan]);
    }
  });

  it("probe R4: Siap wajib membawa total yang dilihat; beda dengan server → 409 + total terbaru, tanpa Siap", async () => {
    const { kode, grupId, akun } = await grupSiap({ siap: false });
    const a1 = akun[1] ?? "";
    expect((await minta(a1, "PUT", `/api/grup/${kode}/siap`, { siap: true })).status).toBe(400);
    const server = await totalDilihat(a1, kode);
    expect(server).toBe(2_200);
    // Anggota melihat 3.300 (pratinjau lama), server kini menghitung 2.200 → 409.
    const r = await minta(a1, "PUT", `/api/grup/${kode}/siap`, {
      siap: true,
      pakaiSaldo: true,
      totalDilihatRp: 3_300,
    });
    expect(r.status).toBe(409);
    expect(r.json).toMatchObject({ kode: "CHECKOUT_BERUBAH", rincian: { totalTerbaruRp: 2_200 } });
    expect(
      await angka(
        `SELECT count(*)::int AS v FROM keranjang WHERE grup_id = $1 AND siap_pada IS NOT NULL`,
        [grupId],
      ),
    ).toBe(0);
    // Harga naik setelah anggota melihat 2.200 (minimum belanja naik → SATUAN, server 2.400) → 409.
    await q(`UPDATE konfigurasi SET nilai = '100000000' WHERE kunci = 'grup.minimum_belanja_rp'`);
    try {
      const naik = await minta(a1, "PUT", `/api/grup/${kode}/siap`, {
        siap: true,
        totalDilihatRp: 2_200,
      });
      expect(naik.json).toMatchObject({
        kode: "CHECKOUT_BERUBAH",
        rincian: { totalTerbaruRp: 2_400 },
      });
    } finally {
      await q(`UPDATE konfigurasi SET nilai = '5000' WHERE kunci = 'grup.minimum_belanja_rp'`);
    }
    expect((await siapkan(a1, kode, true)).status).toBe(204);
    expect(
      await angka(`SELECT siap_total_rp AS v FROM keranjang WHERE grup_id = $1 AND akun_id = $2`, [
        grupId,
        a1,
      ]),
    ).toBe(2_200);
  });

  it("probe R4: host bayar semua / pakai saldo wajib total disetujui; total berubah → 409 tanpa efek", async () => {
    const { kode, grupId, host } = await grupSiap();
    expect((await terbit(host, kode, { caraBayar: "HOST" })).status).toBe(400);
    expect((await terbit(host, kode, { pakaiSaldo: true })).status).toBe(400);
    const benar = await totalBayarSemua(host, kode);
    const beda = await terbit(host, kode, { caraBayar: "HOST", totalDisetujuiRp: benar - 1 });
    expect(beda.status).toBe(409);
    expect(beda.json).toMatchObject({
      kode: "CHECKOUT_BERUBAH",
      rincian: { totalTerbaruRp: benar },
    });
    const sendiri = await terbit(host, kode, { pakaiSaldo: true, totalDisetujuiRp: 1 });
    expect(sendiri.json).toMatchObject({
      kode: "CHECKOUT_BERUBAH",
      rincian: { totalTerbaruRp: 2_200 },
    });
    expect(await angka(`SELECT count(*)::int AS v FROM invoice WHERE grup_id = $1`, [grupId])).toBe(
      0,
    );
    expect((await terbit(host, kode, { caraBayar: "HOST", totalDisetujuiRp: benar })).status).toBe(
      201,
    );
  });

  it("PUT tujuan dengan nilai yang sama tidak mencabut Siap", async () => {
    const { kode, grupId, akun } = await grupSiap();
    expect(
      (await minta(akun[1] ?? "", "PUT", `/api/grup/${kode}/tujuan`, { tujuan: tujuanDp() }))
        .status,
    ).toBe(204);
    expect(
      await angka(
        `SELECT count(*)::int AS v FROM keranjang WHERE grup_id = $1 AND siap_pada IS NOT NULL`,
        [grupId],
      ),
    ).toBe(2);
  });
  // ---- T-060 (keputusan.md §17, DIPUTUSKAN 24 Des 2026 sementara) ----

  it("CD-06: kapasitas slot ditegakkan saat tagihan grup terbit (drop point ikut dihitung) → 409 SLOT_PENUH tanpa efek", async () => {
    id["slotKap"] = await satu(
      `INSERT INTO slot_kirim (zona_id, tanggal, mulai, selesai, cut_off_pada, kapasitas_gram)
       VALUES ($1, '2099-01-05', '09:00', '23:00', '2099-01-04T00:00:00Z', 2500) RETURNING id`,
      [v("zona1")],
    );
    // 3 akun × 2 pcs × 500 g = 3.000 g > 2.500 g.
    const { kode, grupId, host } = await grupSiap({ slot: "slotKap" });
    const r = await terbit(host, kode);
    expect(r.status).toBe(409);
    expect(r.json).toMatchObject({ kode: "SLOT_PENUH" });
    expect(await angka(`SELECT count(*)::int AS v FROM invoice WHERE grup_id = $1`, [grupId])).toBe(
      0,
    );
    expect((await q(`SELECT status FROM grup WHERE id = $1`, [grupId]))[0]?.["status"]).not.toBe(
      "TAGIHAN_TERBIT",
    );
    // Tepat sama dengan kapasitas → boleh.
    await q(`UPDATE slot_kirim SET kapasitas_gram = 3000 WHERE id = $1`, [v("slotKap")]);
    expect((await terbit(host, kode)).status).toBe(201);
    await periksaInvarian(grupId);
    // Slot kini penuh: grup kedua di slot itu tidak bisa terbit.
    const kedua = await grupSiap({ slot: "slotKap", n: 3, qty: 1 });
    const r2 = await terbit(kedua.host, kedua.kode);
    expect(r2.status).toBe(409);
    expect(r2.json["kode"]).toBe("SLOT_PENUH");
  });

  // ---- T-071 BS-04 (keputusan-terbuka.md BS-04, DIPUTUSKAN 25 Des 2026 sementara) ----

  it("BS-04: berat di-snapshot ke baris tagihan grup; kapasitas memakai snapshot; berat diubah sesudahnya tidak mengubah muatan; snapshot sekali tulis", async () => {
    id["slotBs1"] = await satu(
      `INSERT INTO slot_kirim (zona_id, tanggal, mulai, selesai, cut_off_pada, kapasitas_gram)
       VALUES ($1, '2099-01-06', '09:00', '23:00', '2099-01-05T00:00:00Z', 3000) RETURNING id`,
      [v("zona1")],
    );
    // 3 akun × 2 pcs × 500 g = 3.000 g = kapasitas.
    const { kode, grupId, host } = await grupSiap({ slot: "slotBs1", sj: "sj2" });
    expect((await terbit(host, kode)).status).toBe(201);
    const baris = await q(
      `SELECT b.id, b.jenis, b.berat_gram_snapshot AS berat FROM baris_invoice b
         JOIN invoice i ON i.id = b.invoice_id WHERE i.grup_id = $1`,
      [grupId],
    );
    const barang = baris.filter((b) => b["jenis"] === "BARANG");
    expect(barang).toHaveLength(3);
    expect(barang.every((b) => b["berat"] === 500)).toBe(true);
    expect(baris.filter((b) => b["jenis"] !== "BARANG").every((b) => b["berat"] === null)).toBe(
      true,
    );
    // Sekali tulis: diubah / dikosongkan → ditolak trigger 0034.
    await expect(
      q(`UPDATE baris_invoice SET berat_gram_snapshot = 1 WHERE id = $1`, [barang[0]?.["id"]]),
    ).rejects.toThrow(/baris_berat_snapshot/);
    await expect(
      q(`UPDATE baris_invoice SET berat_gram_snapshot = NULL WHERE id = $1`, [barang[0]?.["id"]]),
    ).rejects.toThrow(/baris_berat_snapshot/);
    // CHECK: non-BARANG tidak ber-snapshot; snapshot BARANG wajib > 0 (0 = belum diisi → NULL).
    for (const [jenis, berat] of [
      ["ONGKIR", 5],
      ["BARANG", 0],
    ] as const) {
      await expect(
        q(
          `INSERT INTO baris_invoice (invoice_id, peserta_id, jenis, satuan_jual_id, nama_snapshot, qty, level_harga,
             harga_dibayar_rp, modal_snapshot_rp, versi_harga, bebas_ppn, nilai_rp, berat_gram_snapshot,
             ppn_faktor_pembilang, ppn_faktor_penyebut)
           SELECT invoice_id, peserta_id, $2, CASE WHEN $2 = 'BARANG' THEN satuan_jual_id END, 'uji', 1,
                  CASE WHEN $2 = 'BARANG' THEN level_harga END, CASE WHEN $2 = 'BARANG' THEN harga_dibayar_rp END,
                  CASE WHEN $2 = 'BARANG' THEN modal_snapshot_rp END, CASE WHEN $2 = 'BARANG' THEN versi_harga END,
                  CASE WHEN $2 = 'BARANG' THEN bebas_ppn END, 0, $3,
                  CASE WHEN $2 = 'BARANG' THEN ppn_faktor_pembilang END,
                  CASE WHEN $2 = 'BARANG' THEN ppn_faktor_penyebut END
             FROM baris_invoice WHERE id = $1`,
          [barang[0]?.["id"], jenis, berat],
        ),
      ).rejects.toThrow(/baris_berat_snapshot_valid/);
    }
    // Berat satuan turun menjadi 1 g SETELAH terbit: muatan slot tetap 3.000 g (snapshot), jadi grup kedua
    // (3 × 1 g) tetap SLOT_PENUH. Tanpa snapshot muatan akan 6 g dan grup kedua lolos.
    await q(`UPDATE satuan_jual SET berat_gram = 1 WHERE id = $1`, [v("sj2")]);
    try {
      const kedua = await grupSiap({ slot: "slotBs1", n: 3, qty: 1, sj: "sj2" });
      const r = await terbit(kedua.host, kedua.kode);
      expect(r.status).toBe(409);
      expect(r.json["kode"]).toBe("SLOT_PENUH");
    } finally {
      await q(`UPDATE satuan_jual SET berat_gram = 500 WHERE id = $1`, [v("sj2")]);
    }
  });

  it("BS-04: SKU tanpa berat (0) ditolak di slot berkapasitas → 422 BERAT_BELUM_DIISI + id barang, tanpa efek; slot tanpa kapasitas tetap boleh", async () => {
    id["slotBs2"] = await satu(
      `INSERT INTO slot_kirim (zona_id, tanggal, mulai, selesai, cut_off_pada, kapasitas_gram)
       VALUES ($1, '2099-01-07', '09:00', '23:00', '2099-01-06T00:00:00Z', 1000000) RETURNING id`,
      [v("zona1")],
    );
    const berkapasitas = await grupSiap({ slot: "slotBs2", sj: "sj2", qty: 1 });
    const tanpaBatas = await grupSiap({ sj: "sj2", qty: 1 });
    await q(`UPDATE satuan_jual SET berat_gram = 0 WHERE id = $1`, [v("sj2")]);
    try {
      // Pratinjau memperingatkan lebih awal (tidak menghalangi Siap); grup tanpa batas kapasitas tidak.
      const pr = await minta(berkapasitas.host, "GET", `/api/grup/${berkapasitas.kode}/checkout`);
      expect(pr.json["peringatan"]).toMatchObject({
        kode: "BERAT_BELUM_DIISI",
        rincian: { satuanJualIds: [v("sj2")] },
      });
      expect(pr.json["tagihanSaya"]).not.toBeNull();
      expect(
        (await minta(tanpaBatas.host, "GET", `/api/grup/${tanpaBatas.kode}/checkout`)).json[
          "peringatan"
        ],
      ).toBeNull();
      const r = await terbit(berkapasitas.host, berkapasitas.kode);
      expect(r.status).toBe(422);
      expect(r.json).toMatchObject({
        kode: "BERAT_BELUM_DIISI",
        rincian: { satuanJualIds: [v("sj2")] },
      });
      expect(String(r.json["pesan"])).toMatch(/Berat/);
      expect(
        await angka(`SELECT count(*)::int AS v FROM invoice WHERE grup_id = $1`, [
          berkapasitas.grupId,
        ]),
      ).toBe(0);
      // Slot tanpa kapasitas: tidak dibatasi; berat 0 = belum diisi → snapshot NULL (pembaca memakai berat
      // yang diisi belakangan).
      expect((await terbit(tanpaBatas.host, tanpaBatas.kode)).status).toBe(201);
      const kosong = await q(
        `SELECT b.id FROM baris_invoice b JOIN invoice i ON i.id = b.invoice_id
          WHERE i.grup_id = $1 AND b.jenis = 'BARANG' AND b.berat_gram_snapshot IS NULL`,
        [tanpaBatas.grupId],
      );
      expect(kosong).toHaveLength(3);
      // Hanya INSERT yang mengisi snapshot: NULL → nilai lewat UPDATE ditolak trigger 0034; nilai 0 ditolak CHECK.
      await expect(
        q(`UPDATE baris_invoice SET berat_gram_snapshot = 500 WHERE id = $1`, [kosong[0]?.["id"]]),
      ).rejects.toThrow(/baris_berat_snapshot/);
    } finally {
      await q(`UPDATE satuan_jual SET berat_gram = 500 WHERE id = $1`, [v("sj2")]);
    }
    expect((await terbit(berkapasitas.host, berkapasitas.kode)).status).toBe(201);
  });

  it("K-44/O-04: ongkir grup dibagi hanya ke anggota antar rumah; host di drop point → sisa ke anggota antar paling awal", async () => {
    // Host (indeks 0) ambil di drop point; anggota 1 & 2 antar rumah (anggota 1 bergabung lebih dulu).
    const { kode, grupId, akun, host } = await grupSiap({ antar: [1, 2] });
    expect((await terbit(host, kode)).status).toBe(201);
    const ongkir = await q(
      `SELECT pg.akun_id, b.nilai_rp::int AS nilai FROM baris_invoice b
         JOIN peserta_grup pg ON pg.id = b.peserta_id
         JOIN invoice i ON i.id = b.invoice_id
        WHERE i.grup_id = $1 AND b.jenis = 'ONGKIR' ORDER BY pg.bergabung_pada`,
      [grupId],
    );
    const per = new Map(ongkir.map((x) => [String(x["akun_id"]), Number(x["nilai"])]));
    expect(per.has(host)).toBe(false);
    const a1 = per.get(akun[1] ?? "") ?? -1;
    const a2 = per.get(akun[2] ?? "") ?? -1;
    expect(a1).toBeGreaterThan(0);
    // Pembagian rata tanpa pembulatan: sisa (< 2) ke anggota antar rumah paling awal.
    expect(a1 - a2).toBeGreaterThanOrEqual(0);
    expect(a1 - a2).toBeLessThan(2);
    const [audit] = await q(
      `SELECT data FROM log_audit WHERE jenis = 'CHECKOUT_TAGIHAN_TERBIT' AND ref_id = $1`,
      [grupId],
    );
    const total = Number(
      (audit?.["data"] as { ongkir?: { grupRp?: number } } | undefined)?.ongkir?.grupRp,
    );
    expect(a1 + a2).toBe(total);
    // PK-14 (T-070): kuotasi ongkir grup dipakai tagihan ini tercatat per unit armada (biaya armada = ongkir
    // hitung tanpa minimum zona); sekali per grup — terbit ulang tidak menambah baris.
    const kuotasi = await q(
      `SELECT peserta_id, urutan_armada AS u, ongkir_rp::int AS rp, dipakai_pada, sumber_adapter AS s, rincian
         FROM kuotasi_ongkir WHERE grup_id = $1 ORDER BY urutan_armada`,
      [grupId],
    );
    expect(kuotasi.length).toBeGreaterThan(0);
    expect(kuotasi.every((k) => k["peserta_id"] === null && k["dipakai_pada"] !== null)).toBe(true);
    expect(kuotasi.map((k) => k["u"])).toEqual(kuotasi.map((_, i) => i + 1));
    expect(kuotasi.every((k) => k["s"] === "TARIF_ARMADA")).toBe(true);
    expect(kuotasi.reduce((x, k) => x + Number(k["rp"]), 0)).toBe(total);
    expect(JSON.stringify(kuotasi.map((k) => k["rincian"]))).not.toMatch(/lat|lng|alamat/i);
    expect((await terbit(host, kode)).status).toBe(200);
    expect(
      (await q(`SELECT count(*)::int AS n FROM kuotasi_ongkir WHERE grup_id = $1`, [grupId]))[0]?.[
        "n"
      ],
    ).toBe(kuotasi.length);
    await periksaInvarian(grupId);
  });

  it("AL-02: ongkir minimum zona grup menaikkan ongkir satu kiriman sebelum dibagi; kosong → antar rumah ditolak (ONGKIR_MINIMUM_KOSONG), drop point tetap terbit", async () => {
    const MIN = 987_654; // angka uji FIKTIF, jauh di atas ongkir hitung
    try {
      await q(`UPDATE zona SET ongkir_minimum_rp = $1 WHERE id = $2`, [MIN, v("zona1")]);
      const { kode, grupId, akun, host } = await grupSiap({ antar: [1, 2] });
      const p = await minta(akun[1] ?? "", "GET", `/api/grup/${kode}/checkout`);
      // Pratinjau: ongkir perkiraan sudah memakai minimum (dibagi dua anggota antar rumah).
      const bagian = (p.json["tagihanSaya"] as { ongkirRp: number }).ongkirRp;
      expect([Math.floor(MIN / 2), MIN - Math.floor(MIN / 2)]).toContain(bagian);
      expect((await terbit(host, kode)).status).toBe(201);
      const [audit] = await q(
        `SELECT data FROM log_audit WHERE jenis = 'CHECKOUT_TAGIHAN_TERBIT' AND ref_id = $1`,
        [grupId],
      );
      const o = (
        audit?.["data"] as {
          ongkir?: { grupRp?: number; ongkirMinimumRp?: number; tambahanMinimumRp?: number };
        }
      ).ongkir;
      expect(o?.grupRp).toBe(MIN);
      expect(o?.ongkirMinimumRp).toBe(MIN);
      expect(Number(o?.tambahanMinimumRp)).toBeGreaterThan(0);
      // PK-14: biaya armada (kuotasi) = ongkir hitung; tambahan minimum zona BUKAN biaya armada.
      const biaya = await q(
        `SELECT COALESCE(sum(ongkir_rp), 0)::int AS rp FROM kuotasi_ongkir WHERE grup_id = $1`,
        [grupId],
      );
      expect(Number(biaya[0]?.["rp"])).toBe(MIN - Number(o?.tambahanMinimumRp));
      await periksaInvarian(grupId);

      // Tujuan antar dipilih saat minimum masih terisi, lalu pemilik mengosongkan minimum.
      await q(`UPDATE zona SET ongkir_minimum_rp = 0 WHERE id = $1`, [v("zona1")]);
      const kosong = await grupSiap({ antar: [1], siap: false });
      await q(`UPDATE zona SET ongkir_minimum_rp = NULL WHERE id = $1`, [v("zona1")]);
      const pk = await minta(kosong.akun[1] ?? "", "GET", `/api/grup/${kosong.kode}/checkout`);
      expect(pk.json["masalah"]).toMatchObject({
        kode: "ONGKIR_TIDAK_TERSEDIA",
        rincian: { kodeOngkir: "ONGKIR_MINIMUM_KOSONG" },
      });
      const r = await terbit(kosong.host, kosong.kode);
      expect(r.status).toBe(503);
      expect(r.json).toMatchObject({ rincian: { kodeOngkir: "ONGKIR_MINIMUM_KOSONG" } });
      expect(String(r.json["pesan"])).toMatch(/belum tersedia di zona ini/);
      expect(pk.json["grup"]).toMatchObject({ antarRumahTersedia: false });
      // Tanpa anggota antar rumah: minimum tidak dibaca, tetap terbit. Memilih ALAMAT ditolak 422 TANPA mencabut
      // Siap anggota lain (tujuan tidak ditulis).
      const dp = await grupSiap({});
      const a1 = dp.akun[1] ?? "";
      const siapSebelum = await q(
        `SELECT k.id, k.siap_pada FROM keranjang k JOIN peserta_grup p ON p.keranjang_id = k.id
          WHERE p.grup_id = $1 ORDER BY k.id`,
        [dp.grupId],
      );
      const tolak = await minta(a1, "PUT", `/api/grup/${dp.kode}/tujuan`, {
        tujuan: { jenis: "ALAMAT", alamatId: await alamatUntuk(a1) },
      });
      expect(tolak.status).toBe(422);
      expect(tolak.json).toMatchObject({ kode: "ANTAR_RUMAH_TIDAK_TERSEDIA" });
      expect(String(tolak.json["pesan"])).toMatch(/belum tersedia di zona ini/);
      expect(
        await q(
          `SELECT k.id, k.siap_pada FROM keranjang k JOIN peserta_grup p ON p.keranjang_id = k.id
            WHERE p.grup_id = $1 ORDER BY k.id`,
          [dp.grupId],
        ),
      ).toEqual(siapSebelum);
      expect(siapSebelum.filter((x) => x["siap_pada"] !== null).length).toBeGreaterThan(0);
      expect((await terbit(dp.host, dp.kode)).status).toBe(201);
    } finally {
      await q(`UPDATE zona SET ongkir_minimum_rp = 0 WHERE id = $1`, [v("zona1")]);
    }
  });

  it("T-069 K-11/CO-01: pilihan gagal di pratinjau setelah J-04 membukanya; PUT pilihan-gagal tersimpan", async () => {
    // 2 akun berbarang (< minimum): tagihan tidak bisa dihitung, jadi tanpa Siap.
    const g = await grupSiap({ n: 2, siap: false });
    const a1 = g.akun[1] ?? "";
    const sebelum = await minta(a1, "GET", `/api/grup/${g.kode}/checkout`);
    expect(sebelum.json["pilihanGagal"]).toBeNull();
    const tolak = await minta(a1, "PUT", `/api/grup/${g.kode}/pilihan-gagal`, {
      pilihan: "LANJUT_SATUAN",
    });
    expect(tolak.status).toBe(409);
    expect(tolak.json).toMatchObject({ kode: "PILIHAN_GAGAL_TIDAK_TERSEDIA" });
    await q(`UPDATE grup SET pilihan_gagal_dibuka_pada = now() WHERE id = $1`, [g.grupId]);
    const buka = await minta(a1, "GET", `/api/grup/${g.kode}/checkout`);
    // Perkiraan harga satuan akun sesi: 2 × 1.200 (FIKTIF), drop point tanpa ongkir.
    expect(buka.json["pilihanGagal"]).toEqual({
      batasPada: "2098-12-31T23:00:00.000Z",
      pilihanSaya: "BELUM_MEMILIH",
      perkiraanSatuanRp: 2_400,
    });
    // Body ketat: field lain → 400.
    expect(
      (
        await minta(a1, "PUT", `/api/grup/${g.kode}/pilihan-gagal`, {
          pilihan: "LANJUT_SATUAN",
          hargaRp: 1,
        })
      ).status,
    ).toBe(400);
    const ok = await minta(a1, "PUT", `/api/grup/${g.kode}/pilihan-gagal`, {
      pilihan: "LANJUT_SATUAN",
    });
    expect(ok.status).toBe(204);
    const sesudah = await minta(a1, "GET", `/api/grup/${g.kode}/checkout`);
    expect(sesudah.json["pilihanGagal"]).toMatchObject({ pilihanSaya: "LANJUT_SATUAN" });
  });
});
