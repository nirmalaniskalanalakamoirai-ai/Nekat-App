// Tes integrasi T-063 lewat HTTP terhadap PostgreSQL NYATA (login kata sandi + TOTP, izin dari seed DB):
// rute /api/admin/cod/pesanan/:id/{jadwal-ulang,retur,selisih,selisih/putuskan} + GET /api/admin/cod/retur.
// TOTP salah / tanpa izin → ditolak tanpa efek; prasyarat (versi, status) dicek SEBELUM TOTP dipakai; selisih
// tunai hanya bisa diputus OWNER lain (izin cod.selisih_setujui hanya owner, AC-02). SEMUA DATA FIKTIF.
import { randomBytes } from "node:crypto";
import {
  buatDb,
  buatRepoAdminKatalog,
  buatRepoAuthAdmin,
  buatRepoPascaKirim,
  buatRepoPenyelesaianCod,
  jalankanMigrasi,
  jalankanSeed,
  tutupDb,
  type Db,
} from "@nekat/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  siapkanFixtureGrupAdmin,
  type FixtureGrupAdmin,
} from "../../../../packages/db/src/repo/fixture-grup-admin.test-util.js";
import { buatApp } from "../app.js";
import { buatAdminBaru } from "./buat-admin.js";
import { COOKIE_PRA, COOKIE_SESI } from "./http-util.js";
import { buatRahasiaTotp, kodeTotp, langkahTotp } from "./kripto.js";
import { LayananAuthAdmin } from "./layanan-auth.js";
import { KONFIG_UJI } from "./palsu.test-util.js";

const URL_ADMIN = process.env["DATABASE_URL_TEST"];
const SCRYPT_UJI = { logN: 10, r: 8, p: 1 };
const SANDI = "kata-sandi-integrasi-t063";
const ORIGIN = "https://nekat.contoh";
const hex = (n = 4) => randomBytes(n).toString("hex");

function cookieDari(setCookie: string | string[] | undefined, nama: string): string {
  const daftar = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  for (const c of daftar) {
    const m = new RegExp(`^${nama}=([^;]*)`).exec(c);
    if (m?.[1]) return m[1];
  }
  return "";
}

describe.skipIf(!URL_ADMIN)("panel COD T-063 (PostgreSQL nyata, HTTP)", () => {
  let db: Db;
  let fx: FixtureGrupAdmin;
  const namaDb = `nekat_uji_t063_api_${hex()}`;
  const CUTOFF = new Date("2030-01-01T00:00:00Z");
  let jam = new Date();
  let app: ReturnType<typeof buatApp>;
  const rahasiaOwner = buatRahasiaTotp();
  const rahasiaAdmin = buatRahasiaTotp();
  type Header = Record<string, string>;
  let owner: Header = {};
  let adm: Header = {};
  const q = (s: string, p: unknown[] = []) => fx.q(s, p);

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

  const minta = (h: Header, method: "GET" | "POST", url: string, payload?: object) =>
    app.inject({ method, url, headers: h, ...(payload ? { payload } : {}) });

  /** Pesanan COD individu antar rumah + paket DIKIRIM (seperti T-051 + T-052c). */
  async function pesananCod(slotId: string, statusPaket: "DIKIRIM" | "DIKEMAS" = "DIKIRIM") {
    const akunId = await fx.buatAkun();
    const sku = String(
      (
        await q(
          `INSERT INTO sku (produk_id, kode_sku, satuan_dasar) VALUES ($1, $2, 'pcs') RETURNING id`,
          [fx.id["produk"], `T63A-${hex()}`],
        )
      )[0]?.["id"],
    );
    const sj = String(
      (
        await q(
          `INSERT INTO satuan_jual (sku_id, jenis, isi_satuan_dasar, berat_gram) VALUES ($1, 'PCS_1', 1, 500) RETURNING id`,
          [sku],
        )
      )[0]?.["id"],
    );
    await q(
      `INSERT INTO stok_lokasi (sku_id, gudang_id, tersedia, data_pada, disinkron_pada) VALUES ($1, $2, 50, now(), now())`,
      [sku, fx.id["gudang"]],
    );
    const inv = String(
      (
        await q(
          `INSERT INTO invoice (nomor, jenis_pesanan, metode_bayar, pembayar_akun_id, diterbitkan_pada,
             subtotal_barang_rp, ongkir_rp, total_rp, saldo_dipakai_rp, sisa_bayar_rp)
           VALUES ($1, 'INDIVIDU', 'COD', $2, now(), 30000, 0, 30000, 0, 30000) RETURNING id`,
          [`NKT-T63A-${hex(5).toUpperCase()}`, akunId],
        )
      )[0]?.["id"],
    );
    const alamat = String(
      (
        await q(
          `INSERT INTO alamat (akun_id, zona_id, alamat_teks) VALUES ($1, $2, 'Jl. Uji 2') RETURNING id`,
          [akunId, fx.id["zona"]],
        )
      )[0]?.["id"],
    );
    await q(
      `INSERT INTO pesanan_individu (invoice_id, akun_id, kunci_idempotensi, zona_id, gudang_id, slot_kirim_id,
         cara_kirim, alamat_id, alamat_snapshot)
       VALUES ($1, $2, $3, $4, $5, $6, 'ANTAR_RUMAH', $7, '{"alamatTeks":"Jl. Uji 2"}')`,
      [inv, akunId, `kunci-t063a-${hex()}`, fx.id["zona"], fx.id["gudang"], slotId, alamat],
    );
    const baris = String(
      (
        await q(
          `INSERT INTO baris_invoice (invoice_id, jenis, satuan_jual_id, nama_snapshot, qty, level_harga,
             harga_dibayar_rp, modal_snapshot_rp, versi_harga, bebas_ppn, ppn_faktor_pembilang, ppn_faktor_penyebut, nilai_rp)
           VALUES ($1, 'BARANG', $2, 'Barang uji', 3, 'SATUAN', 10000, 9000, 'v-uji', true, 1, 1, 30000) RETURNING id`,
          [inv, sj],
        )
      )[0]?.["id"],
    );
    await q(
      `INSERT INTO reservasi_stok (baris_invoice_id, sku_id, gudang_id, qty_satuan_dasar) VALUES ($1, $2, $3, 3)`,
      [baris, sku, fx.id["gudang"]],
    );
    await q(
      `INSERT INTO paket (invoice_id, slot_kirim_id, nomor, cara_kirim, berat_gram, jumlah_unit)
       VALUES ($1, $2, 1, 'ANTAR_RUMAH', 1500, 3)`,
      [inv, slotId],
    );
    await q(
      `UPDATE reservasi_stok SET status = 'TERPAKAI', selesai_pada = now() WHERE baris_invoice_id = $1`,
      [baris],
    );
    if (statusPaket === "DIKIRIM") {
      await q(`UPDATE paket SET status = 'DIKIRIM', dikirim_pada = now() WHERE invoice_id = $1`, [
        inv,
      ]);
    }
    return { inv, sku };
  }

  interface Detail {
    pesanan: {
      versi: string;
      status: string;
      pascaKirim: { selisihMenunggu: { id: string } | null };
    };
    bolehJadwalUlang: boolean;
    calonSlotJadwalUlang: { id: string }[];
    bolehRetur: boolean;
    bolehCatatSelisih: boolean;
    bolehPutuskanSelisih: boolean;
  }
  const detail = async (h: Header, inv: string) =>
    (await minta(h, "GET", `/api/admin/cod/pesanan/${inv}`)).json<Detail>();

  beforeAll(async () => {
    const a = buatDb(URL_ADMIN ?? "");
    await a.$client.query(`CREATE DATABASE ${namaDb}`);
    await tutupDb(a);
    const u = new URL(URL_ADMIN ?? "");
    u.pathname = `/${namaDb}`;
    db = buatDb(u.toString());
    await jalankanMigrasi(db);
    await jalankanSeed(db);
    fx = await siapkanFixtureGrupAdmin(db, { cutOff: CUTOFF, awalan: hex(3) });
    for (const [hp, peran, rahasia] of [
      ["+6281300006301", "owner", rahasiaOwner],
      ["+6281300006302", "admin", rahasiaAdmin],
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
    app = buatApp({
      logger: false,
      admin: {
        auth: new LayananAuthAdmin({
          repo: buatRepoAuthAdmin(db),
          konfig: KONFIG_UJI,
          sekarang: () => jam,
          scrypt: SCRYPT_UJI,
        }),
        katalog: buatRepoAdminKatalog(db),
        codPesanan: buatRepoPenyelesaianCod(db),
        pascaKirim: buatRepoPascaKirim(db, { sumberInventori: "local" }),
        sumberInventori: "local",
        originDiizinkan: KONFIG_UJI.originDiizinkan,
      },
    });
    owner = await masuk("+6281300006301", rahasiaOwner);
    adm = await masuk("+6281300006302", rahasiaAdmin);
  }, 60_000);

  afterAll(async () => {
    await app.close();
    await tutupDb(db);
    const a = buatDb(URL_ADMIN ?? "");
    await a.$client.query(`DROP DATABASE IF EXISTS ${namaDb} WITH (FORCE)`);
    await tutupDb(a);
  });

  it("jadwal ulang: belum gagal antar → tombol tidak ada; gagal antar → calon slot; TOTP salah tanpa efek; sukses", async () => {
    const s1 = await fx.buatSlot();
    const s2 = await fx.buatSlot();
    const { inv } = await pesananCod(s1);
    expect((await detail(adm, inv)).bolehJadwalUlang).toBe(false);
    const d0 = await detail(adm, inv);
    const antar = await minta(adm, "POST", `/api/admin/cod/pesanan/${inv}/antar`, {
      versiSebelum: d0.pesanan.versi,
      jenis: "GAGAL_ANTAR",
      alasan: "pembeli tidak di rumah",
      kodeTotp: totp(rahasiaAdmin),
    });
    expect(antar.statusCode).toBe(200);
    const d1 = await detail(adm, inv);
    expect(d1.bolehJadwalUlang).toBe(true);
    expect(d1.calonSlotJadwalUlang.map((s) => s.id)).toContain(s2);
    const url = `/api/admin/cod/pesanan/${inv}/jadwal-ulang`;
    const body = { versiSebelum: d1.pesanan.versi, slotTujuanId: s2, alasan: "antar besok" };
    const salah = await minta(adm, "POST", url, { ...body, kodeTotp: "000000" });
    expect(salah.json<{ kode: string }>().kode).toBe("TOTP_TIDAK_VALID");
    // Versi lama → 409 sebelum TOTP dipakai.
    expect(
      (await minta(adm, "POST", url, { ...body, versiSebelum: "1", kodeTotp: "000000" }))
        .statusCode,
    ).toBe(409);
    expect(await q(`SELECT 1 FROM jadwal_ulang_antar WHERE invoice_id = $1`, [inv])).toHaveLength(
      0,
    );
    const ok = await minta(adm, "POST", url, { ...body, kodeTotp: totp(rahasiaAdmin) });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ statusPaket: "DIKEMAS" });
    expect((await detail(adm, inv)).bolehJadwalUlang).toBe(false);
  });

  it("retur: ditolak saat masih terbuka (422 sebelum TOTP); setelah ditolak pembeli → daftar retur → sukses, stok tetap + tinjauan", async () => {
    const s1 = await fx.buatSlot();
    const { inv, sku } = await pesananCod(s1);
    const d0 = await detail(adm, inv);
    expect(
      (
        await minta(adm, "POST", `/api/admin/cod/pesanan/${inv}/retur`, {
          versiSebelum: d0.pesanan.versi,
          alasan: "uji",
          kodeTotp: "000000",
        })
      ).statusCode,
    ).toBe(422);
    await minta(adm, "POST", `/api/admin/cod/pesanan/${inv}/antar`, {
      versiSebelum: d0.pesanan.versi,
      jenis: "DITOLAK",
      alasan: "pembeli menolak",
      kodeTotp: totp(rahasiaAdmin),
    });
    const daftar = (await minta(adm, "GET", "/api/admin/cod/retur")).json<{
      pesanan: { invoiceId: string }[];
    }>();
    expect(daftar.pesanan.map((x) => x.invoiceId)).toContain(inv);
    const d1 = await detail(adm, inv);
    expect(d1.bolehRetur).toBe(true);
    const r = await minta(adm, "POST", `/api/admin/cod/pesanan/${inv}/retur`, {
      versiSebelum: d1.pesanan.versi,
      alasan: "barang diterima gudang",
      kodeTotp: totp(rahasiaAdmin),
    });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ statusPaket: "KEMBALI", stokDikembalikan: false });
    // Stok tidak ditambah otomatis (review putaran 1); admin menghitung ulang dari tinjauan RETUR_STOK.
    expect(await fx.angka(`SELECT tersedia AS v FROM stok_lokasi WHERE sku_id = $1`, [sku])).toBe(
      50,
    );
    expect(
      await fx.angka(
        `SELECT count(*)::int AS v FROM antrean_tinjauan WHERE jenis = 'RETUR_STOK' AND entitas_id = $1`,
        [inv],
      ),
    ).toBe(1);
  });

  it("T-072 K-54 batal manual (sementara: paket belum berangkat): TOTP + alasan wajib; sukses → DIBATALKAN (ADMIN_COD), tercatat, tidak dihitung KPI; ulang → 409; paket DIKIRIM/DITERIMA → 409 sebelum TOTP", async () => {
    const s1 = await fx.buatSlot();
    const { inv } = await pesananCod(s1, "DIKEMAS");
    const url = `/api/admin/cod/pesanan/${inv}/batalkan`;
    const d0 = (await minta(adm, "GET", `/api/admin/cod/pesanan/${inv}`)).json<
      Detail & { bolehBatalkan: boolean }
    >();
    expect(d0.bolehBatalkan).toBe(true);
    expect(
      (await minta(adm, "POST", url, { versiSebelum: d0.pesanan.versi, kodeTotp: "000000" }))
        .statusCode,
    ).toBe(400);
    const salah = await minta(adm, "POST", url, {
      versiSebelum: d0.pesanan.versi,
      alasan: "uji",
      kodeTotp: "000000",
    });
    expect(salah.json<{ kode: string }>().kode).toBe("TOTP_TIDAK_VALID");
    const ok = await minta(adm, "POST", url, {
      versiSebelum: d0.pesanan.versi,
      alasan: "COD akun dicabut, pembeli setuju dibatalkan",
      kodeTotp: totp(rahasiaAdmin),
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ statusInvoice: "DIBATALKAN", saldoBalikRp: 0 });
    const [p] = await q(
      `SELECT pi.alasan_batal, pi.dibatalkan_pada IS NOT NULL AS batal, i.status
         FROM pesanan_individu pi JOIN invoice i ON i.id = pi.invoice_id WHERE i.id = $1`,
      [inv],
    );
    expect(p).toEqual({ alasan_batal: "ADMIN_COD", batal: true, status: "DIBATALKAN" });
    const [la] = await q(
      `SELECT izin_kode, alasan, ip_hmac IS NOT NULL AS ip FROM log_admin
        WHERE entitas_id = $1 AND izin_kode = 'cod.batal_pesanan'`,
      [inv],
    );
    expect(la).toEqual({
      izin_kode: "cod.batal_pesanan",
      alasan: "COD akun dicabut, pembeli setuju dibatalkan",
      ip: true,
    });
    expect(
      await fx.angka(
        `SELECT count(*)::int AS v FROM log_audit WHERE jenis = 'COD_DIBATALKAN_ADMIN' AND ref_id = $1`,
        [inv],
      ),
    ).toBe(1);
    // K-52: batal karena NEKAT tidak dihitung KPI (tanpa kejadian antar).
    expect(
      await fx.angka(`SELECT count(*)::int AS v FROM kejadian_antar_cod WHERE invoice_id = $1`, [
        inv,
      ]),
    ).toBe(0);
    // Paket DIKEMAS → masuk daftar retur (barang kembali ke rak).
    const daftar = (await minta(adm, "GET", "/api/admin/cod/retur")).json<{
      pesanan: { invoiceId: string }[];
    }>();
    expect(daftar.pesanan.map((x) => x.invoiceId)).toContain(inv);
    const ulang = await minta(adm, "POST", url, {
      versiSebelum: d0.pesanan.versi,
      alasan: "ulang",
      kodeTotp: totp(rahasiaAdmin),
    });
    expect(ulang.statusCode).toBe(409);
    // Paket sudah DIKIRIM / DITERIMA → 409 tanpa memakai TOTP (catat gagal antar / tunai, KPI tetap dihitung).
    const kode = totp(rahasiaAdmin);
    for (const st of ["DIKIRIM", "DITERIMA"] as const) {
      const { inv: x } = await pesananCod(s1);
      if (st === "DITERIMA") {
        await q(
          `UPDATE paket SET status = 'DITERIMA', diterima_pada = now() WHERE invoice_id = $1`,
          [x],
        );
      }
      const d = (await minta(adm, "GET", `/api/admin/cod/pesanan/${x}`)).json<
        Detail & { bolehBatalkan: boolean }
      >();
      expect(d.bolehBatalkan).toBe(false);
      const r = await minta(adm, "POST", `/api/admin/cod/pesanan/${x}/batalkan`, {
        versiSebelum: d.pesanan.versi,
        alasan: "uji",
        kodeTotp: kode,
      });
      expect(r.statusCode).toBe(409);
    }
    // Kode TOTP itu belum terpakai → masih bisa dipakai untuk tindakan lain yang sah.
    const { inv: inv3 } = await pesananCod(s1, "DIKEMAS");
    const d3 = await detail(adm, inv3);
    expect(
      (
        await minta(adm, "POST", `/api/admin/cod/pesanan/${inv3}/batalkan`, {
          versiSebelum: d3.pesanan.versi,
          alasan: "uji kode belum terpakai",
          kodeTotp: kode,
        })
      ).statusCode,
    ).toBe(200);
  });

  it("selisih: admin catat → admin tidak punya izin memutus (403) → owner memutus → LUNAS", async () => {
    const s1 = await fx.buatSlot();
    const { inv } = await pesananCod(s1);
    const d0 = await detail(adm, inv);
    expect(d0.bolehCatatSelisih).toBe(true);
    const sama = await minta(adm, "POST", `/api/admin/cod/pesanan/${inv}/selisih`, {
      versiSebelum: d0.pesanan.versi,
      jumlahDiterimaRp: 30_000,
      jenis: "PIUTANG",
      nomorBukti: "NOTA-1",
      alasan: "uji",
      kodeTotp: "000000",
    });
    expect(sama.statusCode).toBe(422);
    const c = await minta(adm, "POST", `/api/admin/cod/pesanan/${inv}/selisih`, {
      versiSebelum: d0.pesanan.versi,
      jumlahDiterimaRp: 25_000,
      jenis: "PIUTANG",
      nomorBukti: "NOTA-1",
      alasan: "kurir kurang setor",
      kodeTotp: totp(rahasiaAdmin),
    });
    expect(c.statusCode).toBe(200);
    const d1 = await detail(owner, inv);
    expect(d1.bolehPutuskanSelisih).toBe(true);
    expect(d1.bolehCatatSelisih).toBe(false);
    const selisihId = d1.pesanan.pascaKirim.selisihMenunggu?.id ?? "";
    const body = { versiSebelum: d1.pesanan.versi, selisihId, setuju: true, alasan: "nota cocok" };
    const tanpaIzin = await minta(adm, "POST", `/api/admin/cod/pesanan/${inv}/selisih/putuskan`, {
      ...body,
      kodeTotp: totp(rahasiaAdmin),
    });
    expect(tanpaIzin.json<{ kode: string }>().kode).toBe("TANPA_IZIN");
    const ok = await minta(owner, "POST", `/api/admin/cod/pesanan/${inv}/selisih/putuskan`, {
      ...body,
      kodeTotp: totp(rahasiaOwner),
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ statusInvoice: "LUNAS", statusSelisih: "DISETUJUI" });
    expect(
      await fx.angka(
        `SELECT count(*)::int AS v FROM log_admin WHERE izin_kode IN ('cod.selisih_catat', 'cod.selisih_setujui')`,
      ),
    ).toBe(2);
  });
});
