// T-044 skenario penerbitan tagihan lewat HTTP di atas PostgreSQL NYATA (matriks T-011 §3):
//   API-B17 (TC-GO-20, H14, P-10): mode Gudang, snapshot stok/modal lebih tua dari batas → 503
//           STOK_SEDANG_DICEK tanpa tagihan/reservasi; setelah sinkron segar → terbit.
//   API-B19 (TC-OS-35): penerbitan tagihan bersamaan dengan admin membatalkan slot → satu hasil konsisten
//           (slot dengan grup belum terkunci tidak bisa dibatalkan; tidak ada tagihan hidup di slot batal).
// Rute grup + checkout dirangkai seperti server.ts mode gudang; sesi diganti header uji (pola
// checkout.int.test.ts). Jalan bila DATABASE_URL_TEST diisi. SEMUA ANGKA FIKTIF.
import { randomBytes } from "node:crypto";
import {
  buatDb,
  buatPembacaSnapshotInventori,
  buatRepoAdminGrup,
  buatRepoAuthAdmin,
  buatRepoCheckout,
  buatRepoGrup,
  buatRepoKatalog,
  jalankanMigrasi,
  jalankanSeed,
  tutupDb,
  type Db,
} from "@nekat/db";
import { KONFIGURASI_HARGA_BAWAAN, sumberJarakGarisLurus } from "@nekat/domain";
import type { KonfigLokasi } from "@nekat/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buatAdminBaru } from "../admin/buat-admin.js";
import { buatRahasiaTotp, kodeTotp, langkahTotp } from "../admin/kripto.js";
import { KONFIG_UJI } from "../admin/palsu.test-util.js";
import { buatApp } from "../app.js";
import { LayananGrup } from "../grup/layanan.js";
import { LayananKatalog } from "../katalog/layanan.js";
import { LayananCheckout } from "./layanan.js";

const URL_ADMIN = process.env["DATABASE_URL_TEST"];
const KUNCI_VERSI = "kunci-versi-uji-gudang-" + "k".repeat(32);
const P10_MENIT = 15;

interface Res {
  status: number;
  json: Record<string, unknown>;
}

describe.skipIf(!URL_ADMIN)("T-044 penerbitan: Gudang basi & batal slot (PostgreSQL nyata)", () => {
  let db: Db;
  let app: ReturnType<typeof buatApp>;
  const namaDb = `nekat_uji_gudang_slot_${randomBytes(4).toString("hex")}`;
  const id: Record<string, string> = {};
  const v = (k: string) => id[k] ?? "";
  let nomorHp = 81760000000;
  let nomorSlot = 0;
  const q = async (s: string, p: unknown[] = []) =>
    (await db.$client.query<Record<string, unknown>>(s, p)).rows;
  const satu = async (s: string, p: unknown[] = []) => String((await q(s, p))[0]?.["id"]);
  const angka = async (s: string, p: unknown[] = []) => Number((await q(s, p))[0]?.["v"] ?? 0);

  const minta = async (
    akun: string,
    method: "GET" | "POST" | "PUT",
    url: string,
    body?: Record<string, unknown>,
  ): Promise<Res> => {
    const r = await app.inject({
      method,
      url,
      headers: { "x-uji-akun": akun },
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

  const buatSlot = () =>
    satu(
      `INSERT INTO slot_kirim (zona_id, tanggal, mulai, selesai, cut_off_pada)
       VALUES ($1, DATE '2099-01-02' + $2::int, '09:00', '23:00', '2099-01-01T00:00:00Z') RETURNING id`,
      [v("zona"), nomorSlot++],
    );

  /** Host + 2 anggota di slot baru, semua mengisi keranjang & anggota Siap (drop point). */
  const grupSiap = async (slot?: string) => {
    const s = slot ?? (await buatSlot());
    const akun = [await buatAkun(), await buatAkun(), await buatAkun()];
    const host = akun[0] ?? "";
    const tujuan = { jenis: "DROP_POINT", dropPointKode: "dp-gs" };
    const r = await minta(host, "POST", "/api/grup", { slotKirimId: s, tujuan });
    expect(r.status).toBe(201);
    const kode = (r.json["grup"] as { kode: string }).kode;
    for (const a of akun.slice(1)) {
      expect((await minta(a, "POST", `/api/grup/${kode}/gabung`, { tujuan })).status).toBe(200);
    }
    for (const a of akun) {
      expect(
        (await minta(a, "PUT", `/api/grup/${kode}/keranjang/${v("sj")}`, { qty: 2 })).status,
      ).toBe(200);
    }
    for (const a of akun.slice(1)) {
      const pr = await minta(a, "GET", `/api/grup/${kode}/checkout`);
      const total = (pr.json["tagihanSaya"] as { totalRp: number }).totalRp;
      expect(
        (await minta(a, "PUT", `/api/grup/${kode}/siap`, { siap: true, totalDilihatRp: total }))
          .status,
      ).toBe(204);
    }
    const grupId = await satu(`SELECT id FROM grup WHERE kode_link = $1`, [kode]);
    return { kode, grupId, host, slot: s };
  };

  const terbit = (host: string, kode: string) =>
    minta(host, "POST", `/api/grup/${kode}/tagihan`, { caraBayar: "SENDIRI", pakaiSaldo: false });

  const jejakTagihan = async (grupId: string) => ({
    invoice: await angka(`SELECT count(*)::int AS v FROM invoice WHERE grup_id = $1`, [grupId]),
    reservasi: await angka(
      `SELECT count(*)::int AS v FROM reservasi_stok r JOIN baris_invoice b ON b.id = r.baris_invoice_id
         JOIN invoice i ON i.id = b.invoice_id WHERE i.grup_id = $1`,
      [grupId],
    ),
    status: String((await q(`SELECT status FROM grup WHERE id = $1`, [grupId]))[0]?.["status"]),
  });

  /** Data Gudang (stok & modal) seolah baru disinkron `menitLalu` menit yang lalu. */
  const umurData = async (o: { stokMenit?: number; modalMenit?: number }) => {
    if (o.stokMenit !== undefined) {
      await q(
        `UPDATE stok_lokasi SET data_pada = now() - make_interval(mins => $2::int),
                disinkron_pada = now() - make_interval(mins => $2::int) WHERE sku_id = $1`,
        [v("sku"), o.stokMenit],
      );
    }
    if (o.modalMenit !== undefined) {
      await q(
        `UPDATE modal_satuan_jual SET data_pada = now() - make_interval(mins => $2::int),
                disinkron_pada = now() - make_interval(mins => $2::int) WHERE satuan_jual_id = $1`,
        [v("sj"), o.modalMenit],
      );
    }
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
      `INSERT INTO gudang (kode_konfig, nama, jenis) VALUES ('g-gs', 'Gudang Uji', 'PUSAT') RETURNING id`,
    );
    id["zona"] = await satu(
      `INSERT INTO zona (kode_konfig, nama_kelurahan, gudang_id) VALUES ('z-gs', 'Kelurahan Uji', $1) RETURNING id`,
      [v("g")],
    );
    id["dp"] = await satu(
      `INSERT INTO drop_point (kode_konfig, zona_id, gudang_id, nama, jam_ambil)
       VALUES ('dp-gs', $1, $2, 'DP Uji', '08.00–17.00') RETURNING id`,
      [v("zona"), v("g")],
    );
    await q(`UPDATE zona SET drop_point_pusat_id = $1, aktif = true WHERE id = $2`, [
      v("dp"),
      v("zona"),
    ]);
    const p = await satu(
      `INSERT INTO produk (kategori_id, nama, bebas_ppn) SELECT id, 'Produk Uji Gudang', true FROM kategori WHERE kode = 'gula' RETURNING id`,
    );
    id["sku"] = await satu(
      `INSERT INTO sku (produk_id, kode_sku, satuan_dasar) VALUES ($1, 'GS-1', 'pcs') RETURNING id`,
      [p],
    );
    id["sj"] = await satu(
      `INSERT INTO satuan_jual (sku_id, jenis, isi_satuan_dasar, berat_gram, tayang)
       VALUES ($1, 'PCS_1', 1, 500, true) RETURNING id`,
      [v("sku")],
    );
    await q(
      `INSERT INTO modal_satuan_jual (satuan_jual_id, modal_rp, sumber, modal_gudang_rp, data_pada, disinkron_pada)
       VALUES ($1, 1000, 'GUDANG', 1000, now(), now())`,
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

    const rahasia = buatRahasiaTotp();
    const jam = new Date();
    id["admin"] = (
      await buatAdminBaru(
        buatRepoAuthAdmin(db),
        KONFIG_UJI,
        {
          nama: "Owner Uji",
          nomorHpE164: "+6281300004601",
          peran: "owner",
          kataSandi: "kata-sandi-uji-gudang-slot",
          rahasiaTotp: rahasia,
          kodeKonfirmasi: kodeTotp(rahasia, langkahTotp(jam)),
        },
        { sekarang: jam, scrypt: { logN: 10, r: 8, p: 1 } },
      )
    ).id;

    const lokasi = {
      versi: 1,
      gudang: [{ kode: "g-gs", nama: "Gudang Uji", jenis: "PUSAT", lat: -6.2, lng: 106.8 }],
      zona: [],
    } as unknown as KonfigLokasi;
    // Mode gudang seperti server.ts: katalog & penerbitan memakai batas umur data P-10.
    const katalog = new LayananKatalog({
      repo: buatRepoKatalog(db),
      snapshot: buatPembacaSnapshotInventori(db),
      sumber: "gudang",
      konfigurasiHarga: KONFIGURASI_HARGA_BAWAAN,
      maksUmurDataMenit: P10_MENIT,
      cacheMs: 0,
    });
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
          repo: buatRepoCheckout(db, { sumberStok: "gudang", maksUmurDataMenit: P10_MENIT }),
          katalog,
          konfigurasiHarga: KONFIGURASI_HARGA_BAWAAN,
          lokasi,
          jarak: sumberJarakGarisLurus,
          kunciVersiHarga: KUNCI_VERSI,
          batasUsiaModalMenit: P10_MENIT,
          jedaUlangMs: 0,
        }),
        autentikasi,
        batas: { permintaanPerAkunPerMenit: 10_000, terbitPerAkunPerMenit: 10_000 },
      },
    });
  }, 60_000);

  afterAll(async () => {
    await app.close();
    await tutupDb(db);
    const a = buatDb(URL_ADMIN ?? "");
    await a.$client.query(`DROP DATABASE IF EXISTS ${namaDb} WITH (FORCE)`);
    await tutupDb(a);
  });

  // ---------- API-B17 ----------

  it("API-B17 (TC-GO-20, H14): snapshot STOK Gudang lebih tua dari P-10 saat terbit → 503 STOK_SEDANG_DICEK, tanpa tagihan/reservasi", async () => {
    await umurData({ stokMenit: 0, modalMenit: 0 });
    const g = await grupSiap();
    const sebelum = await jejakTagihan(g.grupId);
    await umurData({ stokMenit: P10_MENIT + 45 });
    const r = await terbit(g.host, g.kode);
    expect(r.status).toBe(503);
    expect(r.json["kode"]).toBe("STOK_SEDANG_DICEK");
    expect(await jejakTagihan(g.grupId)).toEqual({ ...sebelum, invoice: 0, reservasi: 0 });

    // Sinkron Gudang pulih → host menerbitkan ulang dengan grup yang sama.
    await umurData({ stokMenit: 0 });
    const ulang = await terbit(g.host, g.kode);
    expect(ulang.status).toBe(201);
    expect((await jejakTagihan(g.grupId)).invoice).toBe(3);
  });

  it("API-B17 (TC-GO-20, P-10): snapshot MODAL Gudang lebih tua dari P-10 saat terbit → 503 STOK_SEDANG_DICEK, tanpa tagihan", async () => {
    await umurData({ stokMenit: 0, modalMenit: 0 });
    const g = await grupSiap();
    const sebelum = await jejakTagihan(g.grupId);
    await umurData({ modalMenit: P10_MENIT + 45 });
    const r = await terbit(g.host, g.kode);
    expect(r.status).toBe(503);
    expect(r.json["kode"]).toBe("STOK_SEDANG_DICEK");
    expect(await jejakTagihan(g.grupId)).toEqual({ ...sebelum, invoice: 0, reservasi: 0 });
    await umurData({ modalMenit: 0 });
    expect((await terbit(g.host, g.kode)).status).toBe(201);
  });

  // ---------- API-B19 ----------

  it("API-B19 (TC-OS-35): terbit tagihan vs admin batal slot serentak (×5) → terbit menang, batal slot DITOLAK, tidak ada tagihan di slot batal", async () => {
    await umurData({ stokMenit: 0, modalMenit: 0 });
    const aksi = buatRepoAdminGrup(db);
    for (let i = 0; i < 5; i++) {
      const g = await grupSiap();
      const tujuan = await buatSlot();
      const [versi] = await q(
        `SELECT (extract(epoch from diubah_pada) * 1000000)::bigint::text AS v FROM slot_kirim WHERE id = $1`,
        [g.slot],
      );
      const [hTerbit, hBatal] = await Promise.allSettled([
        terbit(g.host, g.kode),
        aksi.batalkanSlot({
          slotId: g.slot,
          slotTujuanId: tujuan,
          versiSebelum: String(versi?.["v"]),
          abaikanKapasitas: false,
          log: { adminId: v("admin"), izinKode: "slot.batalkan", ipHmac: null, alasan: "uji race" },
        }),
      ]);
      expect(hTerbit.status === "fulfilled" ? hTerbit.value.status : "gagal").toBe(201);
      expect(hBatal.status).toBe("rejected");
      if (hBatal.status === "rejected") {
        expect((hBatal.reason as { kode?: string }).kode).toMatch(/^(DITOLAK|KONFLIK)$/);
      }
      expect(
        (await q(`SELECT status FROM slot_kirim WHERE id = $1`, [g.slot]))[0]?.["status"],
      ).toBe("DIBUKA");
      expect(await jejakTagihan(g.grupId)).toMatchObject({ invoice: 3, status: "TAGIHAN_TERBIT" });
    }
    // Invarian global: tidak ada tagihan hidup pada slot DIBATALKAN.
    expect(
      await angka(
        `SELECT count(*)::int AS v FROM invoice i JOIN grup g ON g.id = i.grup_id
           JOIN slot_kirim s ON s.id = g.slot_kirim_id
          WHERE s.status = 'DIBATALKAN' AND i.status IN ('DITERBITKAN', 'LUNAS')`,
      ),
    ).toBe(0);
  });

  it("API-B19 (TC-OS-35): slot sudah DIBATALKAN (grup terkunci dipindah) → grup baru di slot itu tidak bisa dibuat/terbit", async () => {
    // Slot dengan satu grup HARGA_TERKUNCI (ditulis langsung) dibatalkan admin.
    const slot = await buatSlot();
    const tujuan = await buatSlot();
    const host = await buatAkun();
    const g = await satu(
      `INSERT INTO grup (kode_link, host_akun_id, zona_id, slot_kirim_id, gudang_id)
       VALUES ('KUNC22', $1, $2, $3, $4) RETURNING id`,
      [host, v("zona"), slot, v("g")],
    );
    await q(
      `UPDATE grup SET status = 'HARGA_TERKUNCI', tagihan_diterbitkan_pada = now() WHERE id = $1`,
      [g],
    );
    const [versi] = await q(
      `SELECT (extract(epoch from diubah_pada) * 1000000)::bigint::text AS v FROM slot_kirim WHERE id = $1`,
      [slot],
    );
    const h = await buatRepoAdminGrup(db).batalkanSlot({
      slotId: slot,
      slotTujuanId: tujuan,
      versiSebelum: String(versi?.["v"]),
      abaikanKapasitas: false,
      log: {
        adminId: v("admin"),
        izinKode: "slot.batalkan",
        ipHmac: null,
        alasan: "uji slot batal",
      },
    });
    expect(h.slotDibatalkan).toBe(true);
    const a = await buatAkun();
    const r = await minta(a, "POST", "/api/grup", {
      slotKirimId: slot,
      tujuan: { jenis: "DROP_POINT", dropPointKode: "dp-gs" },
    });
    expect(r.status).toBe(409);
    expect(
      await angka(`SELECT count(*)::int AS v FROM grup WHERE slot_kirim_id = $1`, [slot]),
    ).toBe(0);
  });
});
