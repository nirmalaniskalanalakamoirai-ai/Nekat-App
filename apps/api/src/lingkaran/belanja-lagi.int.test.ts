// Tes integrasi T-075b "Belanja Bareng lagi" & undangan (docs/spec/T-074-lingkaran-belanja.md v0.3 §15.2, kolom
// 075b): rute → LayananGrup → RepoLingkaran → inti buatGrup(tx) T-022a → PostgreSQL NYATA, sesi login OTP T-016
// SUNGGUHAN (cookie + CSRF), trigger hapus akun & `anonimkan_akun` nyata. Jalan bila DATABASE_URL_TEST diisi.
// Wajib: LB-I-35, 38, 47, 48, 54, 55 (+ LB-I-18, 19, 20, 23, 24, 25, 28, 29, 39 sebagai pelengkap).
// SEMUA DATA FIKTIF. Batas `LINGKARAN_MAKS_*` = angka uji (bukan LB-02). Versi dokumen legal = teks uji.
import { LogGateway } from "@nekat/adapters";
import {
  buatDb,
  buatPembacaSnapshotInventori,
  buatRepoGrup,
  buatRepoKatalog,
  buatRepoLingkaran,
  buatRepoMasukPembeli,
  jalankanMigrasi,
  jalankanSeed,
  tutupDb,
  type Db,
  type OpsiRepoLingkaran,
} from "@nekat/db";
import {
  bacaBatasLingkaran,
  GalatLingkaran,
  KEBIJAKAN_OTP_BAWAAN,
  KONFIGURASI_HARGA_BAWAAN,
  type BatasLingkaran,
} from "@nekat/domain";
import { randomBytes, randomUUID } from "node:crypto";
import { Writable } from "node:stream";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buatApp } from "../app.js";
import { LayananGrup } from "../grup/layanan.js";
import { LayananKatalog } from "../katalog/layanan.js";
import { buatAutentikasiPembeli, COOKIE_SESI_PEMBELI } from "../masuk/autentikasi.js";
import type { KonfigMasuk } from "../masuk/konfig.js";
import { LayananMasukPembeli } from "../masuk/layanan.js";

const URL_ADMIN = process.env["DATABASE_URL_TEST"];
const BATAS: BatasLingkaran = { maksAnggota: 10, maksPerAkun: 10, maksUlangPerSlot: 2 };
const PUTARAN = 100;

const KONFIG_MASUK: KonfigMasuk = {
  kunciHp: new Map([[1, Buffer.alloc(32, 71)]]),
  kunciHpVersi: 1,
  kunciKode: Buffer.alloc(32, 72),
  kunciKodeVersi: 1,
  kunciSesi: Buffer.alloc(32, 73),
  kebijakan: {
    ...KEBIJAKAN_OTP_BAWAAN,
    maksKirimPerIpPerJam: 100_000,
    maksVerifikasiPerIpPerMenit: 100_000,
  },
  sesiHari: 30,
  sesiIdleHari: 14,
  originDiizinkan: [],
};

interface Sesi {
  readonly cookie: string;
  readonly csrf: string;
  readonly akunId: string;
}
interface Jawab {
  readonly status: number;
  readonly body: string;
  readonly json: Record<string, unknown>;
  readonly header: Record<string, unknown>;
}
interface Zona {
  readonly id: string;
  readonly dp: string;
}
interface KlienPg {
  query(s: string, p?: unknown[]): Promise<{ rows: unknown[] }>;
  release(): void;
}

function cookieDari(setCookie: string | string[] | undefined, nama: string): string {
  const daftar = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  for (const c of daftar) {
    const m = new RegExp(`^${nama}=([^;]*)`).exec(c);
    if (m?.[1]) return m[1];
  }
  return "";
}

const ABJAD = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/** SQLSTATE galat pg (bisa terbungkus `cause`). */
function kodePgDari(e: unknown): string | null {
  let x: unknown = e;
  for (let i = 0; i < 4 && typeof x === "object" && x !== null; i++) {
    const c = (x as { code?: unknown }).code;
    if (typeof c === "string") return c;
    x = (x as { cause?: unknown }).cause;
  }
  return null;
}

describe.skipIf(!URL_ADMIN)("T-075b Belanja Bareng lagi & undangan (PostgreSQL nyata)", () => {
  let db: Db;
  let app: ReturnType<typeof buatApp>;
  let gw: LogGateway;
  let masuk: LayananMasukPembeli;
  const namaDb = `nekat_uji_blagi_${randomBytes(4).toString("hex")}`;
  const id: Record<string, string> = {};
  const v = (k: string) => id[k] ?? "";
  let nomorKe = 0;
  let kodeKe = Math.floor(Math.random() * 30_000);
  let hariKe = 0;
  let zonaKe = 0;
  const logBaris: string[] = [];

  const q = async (s: string, p: unknown[] = []) =>
    (await db.$client.query<Record<string, unknown>>(s, p)).rows;
  const satu = async (s: string, p: unknown[] = []) => String((await q(s, p))[0]?.["id"]);
  const angka = async (s: string, p: unknown[] = []) => Number((await q(s, p))[0]?.["n"] ?? -1);

  const katalog = () =>
    new LayananKatalog({
      repo: buatRepoKatalog(db),
      snapshot: buatPembacaSnapshotInventori(db),
      sumber: "local",
      konfigurasiHarga: KONFIGURASI_HARGA_BAWAAN,
      maksUmurDataMenit: 15,
      cacheMs: 0,
    });

  const buatAppUji = (o: { batas?: BatasLingkaran | null; buatPerJam?: number } = {}) => {
    const repoLingkaran = buatRepoLingkaran(db);
    const layananGrup = new LayananGrup({
      repo: buatRepoGrup(db),
      katalog: katalog(),
      lingkaran: repoLingkaran,
    });
    return buatApp({
      logStream: new Writable({
        write(c: Buffer, _e, cb) {
          logBaris.push(
            ...c
              .toString("utf8")
              .split("\n")
              .filter((x) => x !== ""),
          );
          cb();
        },
      }),
      masuk: { layanan: masuk, originDiizinkan: [], kodeDev: null, tokenDev: null },
      grup: {
        layanan: layananGrup,
        autentikasi: buatAutentikasiPembeli(masuk),
        batas: {
          enumerasiPerAkunPerMenit: 100_000,
          enumerasiPerIpPerMenit: 100_000,
          permintaanPerAkunPerMenit: 100_000,
          permintaanPerIpPerMenit: 1_000_000,
          buatPerAkunPerJam: o.buatPerJam ?? 100_000,
        },
      },
      lingkaran: {
        repo: repoLingkaran,
        batas: o.batas === undefined ? BATAS : o.batas,
        originDiizinkan: [],
        autentikasi: buatAutentikasiPembeli(masuk),
        layananGrup,
      },
    });
  };

  const minta = async (
    s: Sesi | null,
    method: "GET" | "POST",
    url: string,
    payload?: unknown,
    a = app,
  ): Promise<Jawab> => {
    const r = await a.inject({
      method,
      url,
      headers: {
        ...(payload !== undefined ? { "content-type": "application/json" } : {}),
        ...(s ? { cookie: s.cookie, "x-csrf-token": s.csrf } : {}),
      },
      ...(payload !== undefined ? { payload: payload as Record<string, unknown> } : {}),
    });
    let json: Record<string, unknown>;
    try {
      json = r.body === "" ? {} : (JSON.parse(r.body) as Record<string, unknown>);
    } catch {
      json = {};
    }
    return { status: r.statusCode, body: r.body, json, header: r.headers };
  };

  // ---------- Data ----------

  async function setujui(akunId: string): Promise<void> {
    await q(
      `INSERT INTO persetujuan_legal (akun_id, dokumen_legal_id, disetujui_pada, kanal)
       SELECT $1, id, now(), 'PWA' FROM dokumen_legal
       ON CONFLICT DO NOTHING`,
      [akunId],
    );
  }

  async function akunHttp(nama: string): Promise<Sesi> {
    const nomor = `+62813990${String(++nomorKe).padStart(5, "0")}`;
    await app.inject({
      method: "POST",
      url: "/api/masuk/otp",
      headers: { "content-type": "application/json" },
      payload: { nomorHp: nomor },
    });
    const r = await app.inject({
      method: "POST",
      url: "/api/masuk/verifikasi",
      headers: { "content-type": "application/json" },
      payload: { nomorHp: nomor, kode: gw.ambilKodeTerakhir(nomor) ?? "" },
    });
    expect(r.statusCode).toBe(200);
    const akunId = String(
      (await q("SELECT id FROM akun WHERE nomor_hp_e164 = $1", [nomor]))[0]?.["id"],
    );
    await q(`UPDATE akun SET nama_panggilan = $2 WHERE id = $1`, [akunId, nama]);
    await setujui(akunId);
    return {
      cookie: `${COOKIE_SESI_PEMBELI}=${cookieDari(r.headers["set-cookie"], COOKIE_SESI_PEMBELI)}`,
      csrf: r.json<{ csrfToken: string }>().csrfToken,
      akunId,
    };
  }

  async function akunDb(nama = "Uji"): Promise<string> {
    const a = await satu(
      `INSERT INTO akun (nomor_hp_e164, hp_hmac, hp_hmac_kunci_versi, hp_terverifikasi_pada, nama_panggilan)
       VALUES ($1, $2, 1, now(), $3) RETURNING id`,
      [`+62813991${String(++nomorKe).padStart(5, "0")}`, randomBytes(16), nama],
    );
    await setujui(a);
    return a;
  }

  /** Zona aktif baru + drop point pusat (tiap skenario zona sendiri agar slot tidak saling mengganggu). */
  async function zonaBaru(): Promise<Zona> {
    const n = String(++zonaKe);
    const z = await satu(
      `INSERT INTO zona (kode_konfig, nama_kelurahan, gudang_id) VALUES ($1, $2, $3) RETURNING id`,
      [`z-blg-${n}`, `Kelurahan Uji ${n}`, v("gudang")],
    );
    const dp = await satu(
      `INSERT INTO drop_point (kode_konfig, zona_id, gudang_id, nama) VALUES ($1, $2, $3, 'DP Uji') RETURNING id`,
      [`dp-blg-${n}`, z, v("gudang")],
    );
    await q(`UPDATE zona SET drop_point_pusat_id = $1, aktif = true WHERE id = $2`, [dp, z]);
    return { id: z, dp };
  }

  /** Slot DIBUKA; `hariCutOff` = hari dari sekarang (cut-off), slot mulai sehari sesudahnya. */
  async function slotBaru(z: Zona, hariCutOff: number, kapasitasGram?: number): Promise<string> {
    return satu(
      `INSERT INTO slot_kirim (zona_id, tanggal, mulai, selesai, cut_off_pada, kapasitas_gram)
       VALUES ($1, (now() AT TIME ZONE 'Asia/Jakarta')::date + $2::int + 1, make_time(1 + ($3::int % 20), 0, 0),
               make_time(1 + ($3::int % 20), 30, 0), now() + make_interval(days => $2::int), $4)
       RETURNING id`,
      [z.id, hariCutOff, hariKe++, kapasitasGram ?? null],
    );
  }

  /**
   * CD-06 nyata: muatan hidup `gram` di slot = grup TAGIHAN_TERBIT (akun pengisi) + invoice DITERBITKAN + baris
   * BARANG satuan 1000 g × (gram / 1000). Perhitungan dibaca `muatanSlotGram` (sama dengan penerbitan tagihan).
   */
  async function isiMuatanSlot(z: Zona, slot: string, gram: number): Promise<void> {
    if (!id["sj1000"]) {
      const pr = await satu(
        `INSERT INTO produk (kategori_id, nama, bebas_ppn) SELECT id, 'Produk Uji Berat', true FROM kategori
          WHERE kode = 'gula' RETURNING id`,
      );
      const sku = await satu(
        `INSERT INTO sku (produk_id, kode_sku, satuan_dasar) VALUES ($1, 'BLG-1000', 'pcs') RETURNING id`,
        [pr],
      );
      id["sj1000"] = await satu(
        `INSERT INTO satuan_jual (sku_id, jenis, isi_satuan_dasar, berat_gram, tayang)
         VALUES ($1, 'PCS_1', 1, 1000, true) RETURNING id`,
        [sku],
      );
    }
    const pengisi = await akunDb("Pengisi");
    const g = await grupDb(z, slot, [pengisi], "TAGIHAN_TERBIT", "now()");
    const [p] = await q(`SELECT id FROM peserta_grup WHERE grup_id = $1`, [g.id]);
    const inv = await satu(
      `INSERT INTO invoice (nomor, grup_id, pembayar_akun_id, diterbitkan_pada, ttl_menit, kedaluwarsa_pada,
         subtotal_barang_rp, total_rp, saldo_dipakai_rp, sisa_bayar_rp)
       VALUES ($1, $2, $3, date_trunc('second', now()), 60, date_trunc('second', now()) + interval '60 minutes',
         1000, 1000, 0, 1000) RETURNING id`,
      [`BLG-${randomBytes(4).toString("hex")}`, g.id, pengisi],
    );
    await q(`INSERT INTO invoice_peserta (invoice_id, peserta_id, grup_id) VALUES ($1, $2, $3)`, [
      inv,
      p?.["id"],
      g.id,
    ]);
    await q(
      `INSERT INTO baris_invoice (invoice_id, peserta_id, jenis, satuan_jual_id, nama_snapshot, qty,
         level_harga, harga_dibayar_rp, modal_snapshot_rp, versi_harga, bebas_ppn, ppn_faktor_pembilang,
         ppn_faktor_penyebut, nilai_rp)
       VALUES ($1, $2, 'BARANG', $3, 'Uji', $4::int, 'SATUAN', 1000, 1, 'v-uji', true, 1, 1, $4::int * 1000)`,
      [inv, p?.["id"], v("sj1000"), gram / 1000],
    );
  }

  const kodeBaru = () => {
    let n = kodeKe++;
    let s = "";
    for (let i = 0; i < 6; i++) {
      s += ABJAD[n % 32] ?? "A";
      n = Math.floor(n / 32);
    }
    return s;
  };

  /** Grup langsung di DB (host = akun[0]) pada `slot` zona `z`, peserta disisipkan sebelum status diubah. */
  async function grupDb(
    z: Zona,
    slot: string,
    akun: readonly string[],
    status = "HARGA_TERKUNCI",
    waktuGabung = "now() - interval '30 days'",
  ): Promise<{ id: string; kode: string }> {
    const kode = kodeBaru();
    const g = await satu(
      `INSERT INTO grup (kode_link, host_akun_id, zona_id, slot_kirim_id, gudang_id)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [kode, akun[0], z.id, slot, v("gudang")],
    );
    for (const [i, a] of akun.entries()) {
      const k = await satu(
        `INSERT INTO keranjang (akun_id, grup_id, status) VALUES ($1, $2, 'DIPAKAI_GRUP') RETURNING id`,
        [a, g],
      );
      await q(
        `INSERT INTO peserta_grup (grup_id, akun_id, keranjang_id, peran, status, bergabung_pada)
         VALUES ($1, $2, $3, $4, 'AKTIF', ${waktuGabung})`,
        [g, a, k, i === 0 ? "HOST" : "ANGGOTA"],
      );
    }
    if (status === "DIBUKA") return { id: g, kode };
    await q(`UPDATE grup SET status = $2, tagihan_diterbitkan_pada = now() WHERE id = $1`, [
      g,
      status,
    ]);
    return { id: g, kode };
  }

  /**
   * Lingkaran di zona `z` dari grup sumber HARGA_TERKUNCI (pemilik + anggota + `peserta` lain) di slot jauh.
   * Anggota SETUJU urut `disetujui_pada` = urutan array.
   */
  async function lingkaranDb(
    z: Zona,
    pemilik: string,
    anggota: readonly string[],
    o: { slotSumber?: string } = {},
  ): Promise<string> {
    const slotSumber = o.slotSumber ?? (await slotBaru(z, 900));
    const g = await grupDb(z, slotSumber, [pemilik, ...anggota]);
    const l = await satu(
      `INSERT INTO lingkaran (pemilik_akun_id, zona_id, dibuat_dari_grup_id) VALUES ($1, $2, $3) RETURNING id`,
      [pemilik, z.id, g.id],
    );
    await q(`INSERT INTO grup_lingkaran (grup_id, lingkaran_id, asal) VALUES ($1, $2, 'SIMPAN')`, [
      g.id,
      l,
    ]);
    for (const [i, a] of anggota.entries()) {
      await q(
        `INSERT INTO anggota_lingkaran (lingkaran_id, akun_id, status, disetujui_pada, sumber, dokumen_legal_id)
         VALUES ($1, $2, 'SETUJU', now() - make_interval(secs => 1000 - $3::int), 'PENGATURAN', $4)`,
        [l, a, i, v("kp-1")],
      );
    }
    return l;
  }

  const tujuanDp = (z: Zona) => ({ jenis: "DROP_POINT", dropPointId: z.dp });
  const belanjaLagi = (s: Sesi, lid: string, z: Zona, slotKirimId?: string, a = app) =>
    minta(
      s,
      "POST",
      `/api/lingkaran/${lid}/belanja-lagi`,
      { tujuan: tujuanDp(z), ...(slotKirimId ? { slotKirimId } : {}) },
      a,
    );
  const grupDari = (r: Jawab) =>
    (r.json["grup"] as { grup: Record<string, unknown> } | undefined)?.grup ?? {};

  async function tungguAdaYangMenungguKunci(): Promise<void> {
    for (let i = 0; i < 500; i++) {
      const n = await angka(
        `SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'`,
      );
      if (n > 0) return;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error("tidak ada transaksi yang menunggu kunci");
  }

  const hapusAkun = async (akunId: string, klien?: KlienPg) => {
    if (klien) await klien.query("SELECT anonimkan_akun($1)", [akunId]);
    else await q("SELECT anonimkan_akun($1)", [akunId]);
  };

  const undanganUntuk = (akunId: string) =>
    angka(`SELECT count(*)::int AS n FROM undangan_grup WHERE akun_id = $1`, [akunId]);

  beforeAll(async () => {
    const a = buatDb(URL_ADMIN ?? "");
    await a.$client.query(`CREATE DATABASE ${namaDb}`);
    await tutupDb(a);
    const u = new URL(URL_ADMIN ?? "");
    u.pathname = `/${namaDb}`;
    db = buatDb(u.toString());
    await jalankanMigrasi(db);
    await jalankanSeed(db);

    id["gudang"] = await satu(
      `INSERT INTO gudang (kode_konfig, nama, jenis) VALUES ('g-blg', 'Gudang Uji', 'PUSAT') RETURNING id`,
    );
    for (const [jenis, versi] of [
      ["SYARAT_KETENTUAN", "sk-1"],
      ["KEBIJAKAN_PRIVASI", "kp-1"],
    ] as const) {
      id[versi] = await satu(
        `INSERT INTO dokumen_legal (jenis, versi, hash_isi, berlaku_mulai, wajib_setuju_ulang)
         VALUES ($1, $2, $3, now() - interval '10 days', true) RETURNING id`,
        [jenis, versi, randomBytes(32)],
      );
    }
    await q(`INSERT INTO konfigurasi (kunci, nilai) VALUES
      ('fitur.lingkaran', 'true'), ('lingkaran.kebijakan_privasi_versi_min', '"kp-1"')`);

    gw = new LogGateway({ ttlKodeMs: 5 * 60_000 });
    masuk = new LayananMasukPembeli({
      repo: buatRepoMasukPembeli(db),
      gateway: gw,
      konfig: KONFIG_MASUK,
    });
    app = buatAppUji();
  }, 120_000);

  afterAll(async () => {
    await app.close();
    await tutupDb(db);
    const a = buatDb(URL_ADMIN ?? "");
    await a.$client.query(`DROP DATABASE IF EXISTS ${namaDb} WITH (FORCE)`);
    await tutupDb(a);
  });

  // ============ WF-3 ============

  it("LB-I-18 + LB-I-19 + LB-I-20 + LB-I-23 + LB-I-39: grup baru di slot terdekat yang sah, tautan ULANG, undangan HANYA untuk DIUNDANG; beda zona / beku / U-03 hanya jumlah; G1 log saja tanpa outbox & tanpa id akun", async () => {
    const z = await zonaBaru();
    const zLain = await zonaBaru();
    const host = await akunHttp("Hana");
    const ok1 = await akunHttp("Intan");
    const ok2 = await akunHttp("Joko");
    const beda = await akunHttp("Kiki");
    const beku = await akunHttp("Lala");
    const sibuk = await akunHttp("Mira");
    const lid = await lingkaranDb(z, host.akunId, [
      ok1.akunId,
      ok2.akunId,
      beda.akunId,
      beku.akunId,
      sibuk.akunId,
    ]);
    // Slot terdekat: pemilik sudah punya grup di sana (dilewati). Slot kedua: dipakai; "sibuk" punya grup di sana.
    const sDekat = await slotBaru(z, 5);
    const sDipakai = await slotBaru(z, 6);
    await slotBaru(z, 7);
    await grupDb(z, sDekat, [host.akunId], "DIBUKA", "now()");
    await grupDb(z, sDipakai, [sibuk.akunId], "DIBUKA", "now()");
    // "beda": keikutsertaan TERBARU di zona lain (zona acuan ≠ zona lingkaran).
    await grupDb(zLain, await slotBaru(zLain, 50), [beda.akunId], "HARGA_TERKUNCI", "now()");
    await q(`UPDATE akun SET status = 'DIBEKUKAN', dibekukan_alasan = 'uji' WHERE id = $1`, [
      beku.akunId,
    ]);
    const outboxSebelum = await angka(`SELECT count(*)::int AS n FROM outbox`);
    logBaris.length = 0;

    const r = await belanjaLagi(host, lid, z);
    expect(r.status, r.body).toBe(201);
    expect(r.json["hasil"]).toBe("BARU");
    const g = grupDari(r);
    expect(g["peranSaya"]).toBe("HOST");
    expect(g["status"]).toBe("DIBUKA");
    expect((g["slot"] as { id: string }).id).toBe(sDipakai);
    expect(r.json["pathLink"]).toBe(`/g/${String(g["kode"])}`);
    // KonteksBelanja lengkap (sama dengan POST /api/grup).
    expect(Object.keys(r.json["grup"] as object).sort()).toEqual(
      ["anggota", "grup", "keranjang", "qtyDiKeranjang"].sort(),
    );
    const und = r.json["undangan"] as { diundang: string[]; bedaZona: number; belumBisa: number };
    expect([...und.diundang].sort()).toEqual(["I***", "J***"]);
    expect(und.bedaZona).toBe(1);
    expect(und.belumBisa).toBe(2);
    // Respons tanpa id akun / HP.
    for (const s of [host, ok1, ok2, beda, beku, sibuk]) expect(r.body).not.toContain(s.akunId);
    expect(r.body).not.toMatch(/\+62/);

    const [gr] = await q(`SELECT id FROM grup WHERE kode_link = $1`, [g["kode"]]);
    const gid = String(gr?.["id"]);
    expect(
      await q(`SELECT lingkaran_id, asal FROM grup_lingkaran WHERE grup_id = $1`, [gid]),
    ).toEqual([{ lingkaran_id: lid, asal: "ULANG" }]);
    const undangan = await q(
      `SELECT akun_id, status, lingkaran_id FROM undangan_grup WHERE grup_id = $1 ORDER BY akun_id`,
      [gid],
    );
    expect(undangan).toEqual(
      [ok1.akunId, ok2.akunId]
        .sort()
        .map((a) => ({ akun_id: a, status: "TERKIRIM", lingkaran_id: lid })),
    );
    // Audit hitungan saja (tanpa id akun).
    const [aud] = await q(
      `SELECT aktor, data FROM log_audit WHERE jenis = 'LINGKARAN_BELANJA_LAGI' AND ref_jenis = 'grup' AND ref_id = $1`,
      [gid],
    );
    expect(aud).toEqual({
      aktor: "PENGGUNA",
      data: { lingkaranId: lid, diundang: 2, bedaZona: 1, belumBisa: 2 },
    });
    // G1: tidak ada outbox sama sekali; log terstruktur tanpa id akun / HP.
    expect(await angka(`SELECT count(*)::int AS n FROM outbox`)).toBe(outboxSebelum);
    const wa = logBaris.filter((b) => b.includes("lingkaran_wa_dilewati"));
    expect(wa.length).toBe(1);
    expect(JSON.parse(wa[0] ?? "{}")).toMatchObject({
      lingkaran_wa_dilewati: { alasan: "TEMPLATE_BELUM_DISETUJUI", grupId: gid, jumlah: 2 },
    });
    for (const b of logBaris) {
      for (const s of [host, ok1, ok2, beda, beku, sibuk]) expect(b).not.toContain(s.akunId);
      expect(b).not.toMatch(/\+62813/);
    }
  });

  it("LB-I-24 + LB-U-13 (H-B08): ketuk ganda / dua tab / slotKirimId lain → 200 SUDAH_ADA grup yang sama; paralel → tepat 1 grup; undangan tidak dobel", async () => {
    const z = await zonaBaru();
    const host = await akunHttp("Nina");
    const m1 = await akunHttp("Oki");
    const lid = await lingkaranDb(z, host.akunId, [m1.akunId]);
    const s1 = await slotBaru(z, 5);
    const s2 = await slotBaru(z, 6);
    const [a, b] = await Promise.all([belanjaLagi(host, lid, z), belanjaLagi(host, lid, z)]);
    expect([a.status, b.status].sort()).toEqual([200, 201]);
    expect(grupDari(a)["kode"]).toBe(grupDari(b)["kode"]);
    const kedua = a.status === 200 ? a : b;
    expect(kedua.json["hasil"]).toBe("SUDAH_ADA");
    expect(kedua.json["undangan"]).toEqual({ diundang: ["O***"], bedaZona: 0, belumBisa: 0 });
    // Dengan slotKirimId slot lain (slot terdekat berubah) → tetap grup yang sama, tanpa grup kedua.
    const c = await belanjaLagi(host, lid, z, s2);
    expect(c.status).toBe(200);
    expect(grupDari(c)["kode"]).toBe(grupDari(a)["kode"]);
    expect((grupDari(c)["slot"] as { id: string }).id).toBe(s1);
    expect(
      await angka(
        `SELECT count(*)::int AS n FROM grup_lingkaran WHERE lingkaran_id = $1 AND asal = 'ULANG'`,
        [lid],
      ),
    ).toBe(1);
    expect(await undanganUntuk(m1.akunId)).toBe(1);
  });

  it("LB-I-25 (H-B07) + LB-U-13: host keluar (grup BATAL) → buat lagi; BATAL ikut dihitung batas ULANG per slot → slot dilewati / 409 BATAS_ULANG_SLOT bila dipilih", async () => {
    const z = await zonaBaru();
    const host = await akunHttp("Prita");
    const m1 = await akunHttp("Qori");
    const lid = await lingkaranDb(z, host.akunId, [m1.akunId]);
    const s1 = await slotBaru(z, 5);
    const s2 = await slotBaru(z, 6);
    const appSatu = buatAppUji({ batas: { ...BATAS, maksUlangPerSlot: 1 } });
    try {
      const r1 = await belanjaLagi(host, lid, z, undefined, appSatu);
      expect(r1.status, r1.body).toBe(201);
      expect((grupDari(r1)["slot"] as { id: string }).id).toBe(s1);
      // Host keluar tanpa anggota → grup BATAL (tidak lagi "masih mengumpulkan").
      const k = await minta(
        host,
        "POST",
        `/api/grup/${String(grupDari(r1)["kode"])}/keluar`,
        {},
        appSatu,
      );
      expect(k.json).toMatchObject({ grupBatal: true });
      const r2 = await belanjaLagi(host, lid, z, undefined, appSatu);
      expect(r2.status, r2.body).toBe(201);
      expect((grupDari(r2)["slot"] as { id: string }).id).toBe(s2);
      await minta(host, "POST", `/api/grup/${String(grupDari(r2)["kode"])}/keluar`, {}, appSatu);
      const r3 = await belanjaLagi(host, lid, z, s1, appSatu);
      expect(r3.status).toBe(409);
      expect(r3.json["kode"]).toBe("BATAS_ULANG_SLOT");
      const r4 = await belanjaLagi(host, lid, z, undefined, appSatu);
      expect(r4.status).toBe(409);
      expect(r4.json["kode"]).toBe("TIDAK_ADA_SLOT");
    } finally {
      await appSatu.close();
    }
  });

  it("WF-3 cabang: anggota → 403 BUKAN_PEMILIK; lingkaran kosong → 409 LINGKARAN_KOSONG; tujuan zona lain → 409 LINGKARAN_BEDA_ZONA; slot dipilih tidak ada → 404; pemilik beku → 403", async () => {
    const z = await zonaBaru();
    const zLain = await zonaBaru();
    const host = await akunHttp("Rani");
    const m1 = await akunHttp("Sari");
    const lid = await lingkaranDb(z, host.akunId, [m1.akunId]);
    await slotBaru(z, 5);
    const r = await belanjaLagi(m1, lid, z);
    expect(r.status).toBe(403);
    expect(r.json["kode"]).toBe("BUKAN_PEMILIK");
    const beda = await belanjaLagi(host, lid, zLain);
    expect(beda.status).toBe(409);
    expect(beda.json["kode"]).toBe("LINGKARAN_BEDA_ZONA");
    const tak = await belanjaLagi(host, lid, z, randomUUID());
    expect(tak.status).toBe(404);
    expect(tak.json["kode"]).toBe("SLOT_TIDAK_DITEMUKAN");
    const kosongHost = await akunHttp("Tono");
    const kosong = await lingkaranDb(z, kosongHost.akunId, []);
    const k = await belanjaLagi(kosongHost, kosong, z);
    expect(k.status).toBe(409);
    expect(k.json["kode"]).toBe("LINGKARAN_KOSONG");
    await q(`UPDATE akun SET status = 'DIBEKUKAN', dibekukan_alasan = 'uji' WHERE id = $1`, [
      host.akunId,
    ]);
    const beku = await belanjaLagi(host, lid, z);
    expect(beku.status).toBe(403);
    expect(beku.json["kode"]).toBe("AKUN_DIBEKUKAN");
    expect(
      await angka(
        `SELECT count(*)::int AS n FROM grup_lingkaran WHERE lingkaran_id IN ($1, $2) AND asal = 'ULANG'`,
        [lid, kosong],
      ),
    ).toBe(0);
  });

  it("LB-I-26: ember GR-03 buat grup DIPAKAI BERSAMA POST /api/grup → 429 pada batas yang sama", async () => {
    const z = await zonaBaru();
    const host = await akunHttp("Umi");
    const m1 = await akunHttp("Vino");
    const lid = await lingkaranDb(z, host.akunId, [m1.akunId]);
    const s1 = await slotBaru(z, 5);
    const a2 = buatAppUji({ buatPerJam: 1 });
    try {
      const g = await minta(
        host,
        "POST",
        "/api/grup",
        { slotKirimId: s1, tujuan: tujuanDp(z) },
        a2,
      );
      expect(g.status, g.body).toBe(201);
      const r = await belanjaLagi(host, lid, z, undefined, a2);
      expect(r.status).toBe(429);
      expect(r.header["retry-after"]).toBeDefined();
    } finally {
      await a2.close();
    }
  });

  it("LB-I-47: IDOR belanja-lagi lingkaran milik A oleh akun luar → 404 identik (body & header) dengan id acak / format salah", async () => {
    const z = await zonaBaru();
    const pemilik = await akunDb("Ayu");
    const m1 = await akunDb("Bayu");
    const lid = await lingkaranDb(z, pemilik, [m1]);
    await slotBaru(z, 5);
    const luar = await akunHttp("Luar");
    const a = await belanjaLagi(luar, lid, z);
    const b = await belanjaLagi(luar, randomUUID(), z);
    const c = await minta(luar, "POST", `/api/lingkaran/bukan-uuid/belanja-lagi`, {
      tujuan: tujuanDp(z),
    });
    for (const x of [a, b, c]) {
      expect(x.status).toBe(404);
      expect(x.body).toBe(a.body);
    }
    expect(a.json).toEqual({
      kode: "LINGKARAN_TIDAK_DITEMUKAN",
      pesan: "Lingkaran tidak ditemukan.",
    });
    const hdr = (x: Jawab) => Object.entries(x.header).filter(([k]) => k !== "date");
    expect(hdr(a)).toEqual(hdr(b));
    expect(
      await angka(
        `SELECT count(*)::int AS n FROM grup_lingkaran WHERE lingkaran_id = $1 AND asal = 'ULANG'`,
        [lid],
      ),
    ).toBe(0);
  });

  it("LB-I-55: env LINGKARAN_MAKS_ULANG_PER_SLOT kosong / tidak sah → 503 LINGKARAN_BELUM_SIAP; tanpa grup", async () => {
    const z = await zonaBaru();
    const host = await akunHttp("Wati");
    const m1 = await akunHttp("Yani");
    const lid = await lingkaranDb(z, host.akunId, [m1.akunId]);
    await slotBaru(z, 5);
    const grupSebelum = await angka(`SELECT count(*)::int AS n FROM grup`);
    for (const nilai of [undefined, "", "0", "-1", "1.5", "abc"]) {
      const { batas, peringatan } = bacaBatasLingkaran({
        LINGKARAN_MAKS_ANGGOTA: "10",
        LINGKARAN_MAKS_PER_AKUN: "10",
        ...(nilai === undefined ? {} : { LINGKARAN_MAKS_ULANG_PER_SLOT: nilai }),
      });
      expect(batas.maksUlangPerSlot).toBeNull();
      expect(peringatan.map((p) => p.env)).toEqual(["LINGKARAN_MAKS_ULANG_PER_SLOT"]);
      const a2 = buatAppUji({ batas });
      try {
        const r = await belanjaLagi(host, lid, z, undefined, a2);
        expect(r.status, String(nilai)).toBe(503);
        expect(r.json["kode"]).toBe("LINGKARAN_BELUM_SIAP");
        expect(r.header["retry-after"]).toBeDefined();
      } finally {
        await a2.close();
      }
    }
    // Opsi batas null (env tidak dibaca) juga gagal tertutup.
    const a3 = buatAppUji({ batas: null });
    try {
      expect((await belanjaLagi(host, lid, z, undefined, a3)).status).toBe(503);
    } finally {
      await a3.close();
    }
    expect(await angka(`SELECT count(*)::int AS n FROM grup`)).toBe(grupSebelum);
    expect(
      await angka(
        `SELECT count(*)::int AS n FROM grup_lingkaran WHERE lingkaran_id = $1 AND asal = 'ULANG'`,
        [lid],
      ),
    ).toBe(0);
  });

  // ============ WF-5 undangan ============

  it("LB-I-28 + LB-I-29 + LB-I-48: GET hanya undangan milik sesi; gabung gagal (zona) → tetap TERKIRIM; terima lewat gabung → DITERIMA; tolak setelah diterima 409; tolak undangan akun lain 404 identik", async () => {
    const z = await zonaBaru();
    const zLain = await zonaBaru();
    const host = await akunHttp("Zaki");
    const m1 = await akunHttp("Asih");
    const m2 = await akunHttp("Bowo");
    const lid = await lingkaranDb(z, host.akunId, [m1.akunId, m2.akunId]);
    await slotBaru(z, 5);
    const r = await belanjaLagi(host, lid, z);
    expect(r.status, r.body).toBe(201);
    const kode = String(grupDari(r)["kode"]);

    const d1 = await minta(m1, "GET", "/api/undangan");
    expect(d1.status).toBe(200);
    const daftar1 = d1.json["undangan"] as Record<string, unknown>[];
    expect(daftar1).toHaveLength(1);
    expect(daftar1[0]).toMatchObject({
      lingkaran: { nama: "Lingkaran Z***", samaranPemilik: "Z***" },
      grup: { kode, pathLink: `/g/${kode}` },
      keadaan: "BARU",
    });
    expect(d1.body).not.toContain(host.akunId);
    const idM1 = String(daftar1[0]?.["id"]);
    const idM2 = String(
      (
        (await minta(m2, "GET", "/api/undangan")).json["undangan"] as Record<string, unknown>[]
      )[0]?.["id"],
    );
    // GET orang luar: kosong.
    const luar = await akunHttp("Luar");
    expect((await minta(luar, "GET", "/api/undangan")).json["undangan"]).toEqual([]);

    // LB-I-48: tolak undangan akun lain → 404 identik dengan id acak / format salah; status tidak berubah.
    const x = await minta(m2, "POST", `/api/undangan/${idM1}/tolak`, {});
    const y = await minta(m2, "POST", `/api/undangan/${randomUUID()}/tolak`, {});
    const w = await minta(m2, "POST", `/api/undangan/bukan-uuid/tolak`, {});
    for (const j of [x, y, w]) {
      expect(j.status).toBe(404);
      expect(j.body).toBe(x.body);
    }
    expect(x.json["kode"]).toBe("UNDANGAN_TIDAK_DITEMUKAN");
    expect(await q(`SELECT status FROM undangan_grup WHERE id = $1`, [idM1])).toEqual([
      { status: "TERKIRIM" },
    ]);

    // Gabung gagal (tujuan zona lain) → undangan tetap TERKIRIM.
    const gagal = await minta(m1, "POST", `/api/grup/${kode}/gabung`, { tujuan: tujuanDp(zLain) });
    expect(gagal.status).toBe(403);
    expect(gagal.json["kode"]).toBe("ZONA_BERBEDA");
    expect(await q(`SELECT status FROM undangan_grup WHERE id = $1`, [idM1])).toEqual([
      { status: "TERKIRIM" },
    ]);
    // Terima = gabung T-022a → DITERIMA di transaksi gabung.
    const ok = await minta(m1, "POST", `/api/grup/${kode}/gabung`, { tujuan: tujuanDp(z) });
    expect(ok.status, ok.body).toBe(200);
    const [st] = await q(`SELECT status, diputus_pada FROM undangan_grup WHERE id = $1`, [idM1]);
    expect(st?.["status"]).toBe("DITERIMA");
    expect(st?.["diputus_pada"]).not.toBeNull();
    expect(
      (
        (await minta(m1, "GET", "/api/undangan")).json["undangan"] as Record<string, unknown>[]
      )[0]?.["keadaan"],
    ).toBe("DITERIMA");
    const t1 = await minta(m1, "POST", `/api/undangan/${idM1}/tolak`, {});
    expect(t1.status).toBe(409);
    expect(t1.json["kode"]).toBe("UNDANGAN_SUDAH_DITERIMA");

    // Tolak (m2) → DITOLAK, idempoten; tidak tampil lagi di GET.
    const t2 = await minta(m2, "POST", `/api/undangan/${idM2}/tolak`, {});
    expect(t2.status).toBe(200);
    expect((await minta(m2, "POST", `/api/undangan/${idM2}/tolak`, {})).status).toBe(200);
    expect(await q(`SELECT status FROM undangan_grup WHERE id = $1`, [idM2])).toEqual([
      { status: "DITOLAK" },
    ]);
    expect((await minta(m2, "GET", "/api/undangan")).json["undangan"]).toEqual([]);
  });

  it("LB-I-29/31: undangan kedaluwarsa (grup BATAL) → GET KEDALUWARSA; tolak → 200 tanpa perubahan", async () => {
    const z = await zonaBaru();
    const host = await akunHttp("Cici");
    const m1 = await akunHttp("Dedi");
    const lid = await lingkaranDb(z, host.akunId, [m1.akunId]);
    await slotBaru(z, 5);
    const r = await belanjaLagi(host, lid, z);
    const kode = String(grupDari(r)["kode"]);
    await minta(host, "POST", `/api/grup/${kode}/keluar`, {});
    const d = await minta(m1, "GET", "/api/undangan");
    const u = (d.json["undangan"] as Record<string, unknown>[])[0];
    expect(u?.["keadaan"]).toBe("KEDALUWARSA");
    const t = await minta(m1, "POST", `/api/undangan/${String(u?.["id"])}/tolak`, {});
    expect(t.status).toBe(200);
    expect(await q(`SELECT status FROM undangan_grup WHERE id = $1`, [u?.["id"]])).toEqual([
      { status: "TERKIRIM" },
    ]);
  });

  it("LB-I-35 (regresi T-022a): gabung TANPA undangan tidak menulis apa pun ke undangan_grup dan hasilnya sama seperti sebelumnya", async () => {
    const z = await zonaBaru();
    const host = await akunHttp("Eka");
    const tamu = await akunHttp("Fajar");
    const s = await slotBaru(z, 5);
    const b = await minta(host, "POST", "/api/grup", { slotKirimId: s, tujuan: tujuanDp(z) });
    expect(b.status, b.body).toBe(201);
    const kode = String((b.json["grup"] as Record<string, unknown>)["kode"]);
    const grupId = await satu(`SELECT id FROM grup WHERE kode_link = $1`, [kode]);
    // Umpan: undangan TERKIRIM yang TIDAK boleh tersentuh gabung tamu — milik akun lain di grup ini (UPDATE
    // tanpa filter akun akan mengenainya) dan milik tamu di grup lain (UPDATE tanpa filter grup).
    const lain = await akunHttp("Gita");
    const s2 = await slotBaru(z, 6);
    const b2 = await minta(lain, "POST", "/api/grup", { slotKirimId: s2, tujuan: tujuanDp(z) });
    expect(b2.status, b2.body).toBe(201);
    const kode2 = String((b2.json["grup"] as Record<string, unknown>)["kode"]);
    await q(
      `INSERT INTO undangan_grup (grup_id, akun_id)
       VALUES ($1, $2), ((SELECT id FROM grup WHERE kode_link = $3), $4)`,
      [grupId, lain.akunId, kode2, tamu.akunId],
    );
    // Snapshot deterministik SELURUH tabel: semua kolom + xmin/ctid (versi baris). INSERT menambah baris, DELETE
    // menghapusnya, dan UPDATE apa pun — termasuk yang nilainya sama — membuat versi baris baru (xmin/ctid
    // berubah). Bukan pg_stat_*: statistik itu asinkron (di-flush tertunda per backend, pool = backend berbeda).
    const snapshot = () =>
      q(
        `SELECT u.xmin::text AS xmin, u.ctid::text AS ctid, to_jsonb(u) AS baris
           FROM undangan_grup u ORDER BY u.id`,
      );
    const sebelum = await snapshot();
    expect(sebelum.length).toBeGreaterThanOrEqual(2);
    const g = await minta(tamu, "POST", `/api/grup/${kode}/gabung`, { tujuan: tujuanDp(z) });
    expect(g.status, g.body).toBe(200);
    expect((g.json["grup"] as Record<string, unknown>)["peranSaya"]).toBe("ANGGOTA");
    expect(g.json["anggota"]).toEqual([
      { samaran: "E***", peran: "HOST", saya: false },
      { samaran: "F***", peran: "ANGGOTA", saya: true },
    ]);
    expect(await snapshot()).toEqual(sebelum);
    expect(
      await angka(
        `SELECT count(*)::int AS n FROM undangan_grup WHERE grup_id = $1 AND akun_id = $2`,
        [grupId, tamu.akunId],
      ),
    ).toBe(0);
  });

  // ============ Balapan ============

  it("LB-I-54 (N2) urutan 1: hapus akun calon commit di antara baca calon & kunci → tanpa undangan, tidak terhitung diundang; tanpa 40P01", async () => {
    const z = await zonaBaru();
    const p = await akunDb("Pemilik");
    const calon = await akunDb("Calon");
    const lain = await akunDb("Lain");
    const lid = await lingkaranDb(z, p, [calon, lain]);
    await slotBaru(z, 5);
    const konfig = await buatRepoGrup(db).konfigurasi();
    const repo = buatRepoLingkaran(db, {
      penghalang: {
        calonTerbaca: async (ids) => {
          expect([...ids].sort()).toEqual([calon, lain].sort());
          await hapusAkun(calon);
        },
      },
    } satisfies OpsiRepoLingkaran);
    const h = await repo.belanjaLagi({
      akunId: p,
      lingkaranId: lid,
      tujuan: { jenis: "DROP_POINT", dropPointId: z.dp },
      slotKirimId: null,
      batas: BATAS,
      konfig,
      sekarang: new Date(),
    });
    expect(h.hasil).toBe("BARU");
    expect(h.undangan).toEqual({ diundang: ["L***"], bedaZona: 0, belumBisa: 0 });
    expect(await undanganUntuk(calon)).toBe(0);
    expect(await undanganUntuk(lain)).toBe(1);
  });

  it("LB-I-54 (N2) urutan 1b: hapus akun calon sudah meng-UPDATE akun (belum commit) → WF-3 menunggu FOR SHARE, lalu melihat DIHAPUS; tanpa undangan", async () => {
    const z = await zonaBaru();
    const p = await akunDb("Pemilik");
    const calon = await akunDb("Calon");
    const lid = await lingkaranDb(z, p, [calon]);
    await slotBaru(z, 5);
    const konfig = await buatRepoGrup(db).konfigurasi();
    const k = (await db.$client.connect()) as unknown as KlienPg;
    const tahan: { commit?: Promise<unknown> } = {};
    try {
      const repo = buatRepoLingkaran(db, {
        penghalang: {
          calonTerbaca: async () => {
            await k.query("BEGIN");
            await hapusAkun(calon, k);
            tahan.commit = (async () => {
              await tungguAdaYangMenungguKunci();
              await k.query("COMMIT");
            })();
          },
        },
      });
      const h = await repo.belanjaLagi({
        akunId: p,
        lingkaranId: lid,
        tujuan: { jenis: "DROP_POINT", dropPointId: z.dp },
        slotKirimId: null,
        batas: BATAS,
        konfig,
        sekarang: new Date(),
      });
      await tahan.commit;
      expect(h.undangan).toEqual({ diundang: [], bedaZona: 0, belumBisa: 0 });
    } finally {
      k.release();
    }
    expect(await undanganUntuk(calon)).toBe(0);
  }, 60_000);

  it("LB-I-54 (N2) urutan 2: WF-3 lebih dulu memegang akun calon FOR SHARE → hapus akun menunggu, lalu trigger menghapus undangan yang sudah commit; tanpa 40P01", async () => {
    const z = await zonaBaru();
    const p = await akunDb("Pemilik");
    const calon = await akunDb("Calon");
    const lid = await lingkaranDb(z, p, [calon]);
    await slotBaru(z, 5);
    const konfig = await buatRepoGrup(db).konfigurasi();
    const k = (await db.$client.connect()) as unknown as KlienPg;
    const tahan: { hapus?: Promise<void> } = {};
    try {
      const repo = buatRepoLingkaran(db, {
        penghalang: {
          calonTerkunci: async () => {
            tahan.hapus = hapusAkun(calon, k);
            await tungguAdaYangMenungguKunci();
          },
        },
      });
      const h = await repo.belanjaLagi({
        akunId: p,
        lingkaranId: lid,
        tujuan: { jenis: "DROP_POINT", dropPointId: z.dp },
        slotKirimId: null,
        batas: BATAS,
        konfig,
        sekarang: new Date(),
      });
      expect(h.undangan).toEqual({ diundang: ["C***"], bedaZona: 0, belumBisa: 0 });
      await tahan.hapus;
    } finally {
      k.release();
    }
    expect(await q(`SELECT status FROM akun WHERE id = $1`, [calon])).toEqual([
      { status: "DIHAPUS" },
    ]);
    expect(await undanganUntuk(calon)).toBe(0);
  }, 60_000);

  it("LB-I-22: slot ditutup di antara pemilihan slot (langkah 7) dan buatGrup (langkah 8) → 409 SLOT_DITUTUP dari T-022a; tanpa grup, tautan, atau undangan", async () => {
    const z = await zonaBaru();
    const p = await akunDb("Pemilik");
    const m1 = await akunDb("Anggota");
    const lid = await lingkaranDb(z, p, [m1]);
    const s1 = await slotBaru(z, 5);
    const konfig = await buatRepoGrup(db).konfigurasi();
    const grupSebelum = await angka(`SELECT count(*)::int AS n FROM grup`);
    const repo = buatRepoLingkaran(db, {
      penghalang: {
        slotDipilih: async (slot) => {
          expect(slot).toBe(s1);
          await q(`UPDATE slot_kirim SET status = 'DITUTUP' WHERE id = $1`, [slot]);
        },
      },
    });
    await expect(
      repo.belanjaLagi({
        akunId: p,
        lingkaranId: lid,
        tujuan: { jenis: "DROP_POINT", dropPointId: z.dp },
        slotKirimId: null,
        batas: BATAS,
        konfig,
        sekarang: new Date(),
      }),
    ).rejects.toMatchObject({ kode: "SLOT_DITUTUP" });
    expect(await angka(`SELECT count(*)::int AS n FROM grup`)).toBe(grupSebelum);
    expect(
      await angka(
        `SELECT count(*)::int AS n FROM grup_lingkaran WHERE lingkaran_id = $1 AND asal = 'ULANG'`,
        [lid],
      ),
    ).toBe(0);
    expect(await undanganUntuk(m1)).toBe(0);
  });

  it("LB-I-22b: cut-off slot dimajukan di antara pemilihan slot dan buatGrup → 409 SLOT_TERLALU_DEKAT_CUTOFF dari T-022a; rollback penuh", async () => {
    const z = await zonaBaru();
    const p = await akunDb("Pemilik");
    const m1 = await akunDb("Anggota");
    const lid = await lingkaranDb(z, p, [m1]);
    await slotBaru(z, 5);
    // TTL uji 60 menit (angka uji): batasGabung = cut-off − 60 menit.
    const konfig = { ...(await buatRepoGrup(db).konfigurasi()), ttlMenit: 60 };
    const grupSebelum = await angka(`SELECT count(*)::int AS n FROM grup`);
    const repo = buatRepoLingkaran(db, {
      penghalang: {
        slotDipilih: async (slot) => {
          await q(
            `UPDATE slot_kirim SET cut_off_pada = now() + interval '30 minutes' WHERE id = $1`,
            [slot],
          );
        },
      },
    });
    await expect(
      repo.belanjaLagi({
        akunId: p,
        lingkaranId: lid,
        tujuan: { jenis: "DROP_POINT", dropPointId: z.dp },
        slotKirimId: null,
        batas: BATAS,
        konfig,
        sekarang: new Date(),
      }),
    ).rejects.toMatchObject({ kode: "SLOT_TERLALU_DEKAT_CUTOFF" });
    expect(await angka(`SELECT count(*)::int AS n FROM grup`)).toBe(grupSebelum);
    expect(
      await angka(
        `SELECT count(*)::int AS n FROM grup_lingkaran WHERE lingkaran_id = $1 AND asal = 'ULANG'`,
        [lid],
      ),
    ).toBe(0);
    expect(await undanganUntuk(m1)).toBe(0);
  });

  it("LB-I-21 (H-B06): slot terdekat penuh (CD-06, kapasitas_gram nyata) → slot berikut; semua penuh → 409 TIDAK_ADA_SLOT; slotKirimId penuh → 409 SLOT_PENUH", async () => {
    const z = await zonaBaru();
    const host = await akunHttp("Gita");
    const m1 = await akunHttp("Hadi");
    const lid = await lingkaranDb(z, host.akunId, [m1.akunId]);
    const penuh1 = await slotBaru(z, 5, 1000);
    const sisa = await slotBaru(z, 6, 5000);
    const lewat = await slotBaru(z, 7, 1000);
    await isiMuatanSlot(z, penuh1, 1000); // tepat penuh
    await isiMuatanSlot(z, sisa, 1000); // masih ada sisa
    await isiMuatanSlot(z, lewat, 2000); // melewati kapasitas
    const pilihPenuh = await belanjaLagi(host, lid, z, penuh1);
    expect(pilihPenuh.status).toBe(409);
    expect(pilihPenuh.json["kode"]).toBe("SLOT_PENUH");
    const r = await belanjaLagi(host, lid, z);
    expect(r.status, r.body).toBe(201);
    expect((grupDari(r)["slot"] as { id: string }).id).toBe(sisa);

    // Lingkaran kedua di zona yang semua slotnya penuh → TIDAK_ADA_SLOT, tanpa grup.
    const z2 = await zonaBaru();
    const host2 = await akunHttp("Ilham");
    const m2 = await akunHttp("Jati");
    const lid2 = await lingkaranDb(z2, host2.akunId, [m2.akunId], {
      slotSumber: await slotBaru(z2, 900, 1000),
    });
    for (const h of [3, 4]) await isiMuatanSlot(z2, await slotBaru(z2, h, 1000), 1000);
    // Slot sumber juga penuh (dan pemilik sudah punya grup di sana).
    const [src] = await q(
      `SELECT g.slot_kirim_id FROM lingkaran l JOIN grup g ON g.id = l.dibuat_dari_grup_id WHERE l.id = $1`,
      [lid2],
    );
    await isiMuatanSlot(z2, String(src?.["slot_kirim_id"]), 1000);
    const habis = await belanjaLagi(host2, lid2, z2);
    expect(habis.status).toBe(409);
    expect(habis.json["kode"]).toBe("TIDAK_ADA_SLOT");
    expect(
      await angka(
        `SELECT count(*)::int AS n FROM grup_lingkaran WHERE lingkaran_id = $1 AND asal = 'ULANG'`,
        [lid2],
      ),
    ).toBe(0);
  });

  it("LB-I-30 (H-B08): dua lingkaran mengundang akun yang sama ke dua grup di slot yang sama → dua undangan; terima kedua → 409 SUDAH_PUNYA_GRUP_DI_SLOT; GET menandai BENTROK_SLOT", async () => {
    const z = await zonaBaru();
    const h1 = await akunHttp("Kurnia");
    const h2 = await akunHttp("Lukas");
    const x = await akunHttp("Mega");
    const l1 = await lingkaranDb(z, h1.akunId, [x.akunId]);
    const l2 = await lingkaranDb(z, h2.akunId, [x.akunId]);
    const slot = await slotBaru(z, 5);
    const r1 = await belanjaLagi(h1, l1, z);
    const r2 = await belanjaLagi(h2, l2, z);
    expect([r1.status, r2.status]).toEqual([201, 201]);
    for (const r of [r1, r2]) expect((grupDari(r)["slot"] as { id: string }).id).toBe(slot);
    const k1 = String(grupDari(r1)["kode"]);
    const k2 = String(grupDari(r2)["kode"]);
    expect(await undanganUntuk(x.akunId)).toBe(2);
    expect((await minta(x, "POST", `/api/grup/${k1}/gabung`, { tujuan: tujuanDp(z) })).status).toBe(
      200,
    );
    const kedua = await minta(x, "POST", `/api/grup/${k2}/gabung`, { tujuan: tujuanDp(z) });
    expect(kedua.status).toBe(409);
    expect(kedua.json["kode"]).toBe("SUDAH_PUNYA_GRUP_DI_SLOT");
    const d = (await minta(x, "GET", "/api/undangan")).json["undangan"] as {
      grup: { kode: string };
      keadaan: string;
    }[];
    const keadaan = Object.fromEntries(d.map((u) => [u.grup.kode, u.keadaan]));
    expect(keadaan).toEqual({ [k1]: "DITERIMA", [k2]: "BENTROK_SLOT" });
  });

  it("LB-I-31: undangan kedaluwarsa saat baca — tagihan sudah terbit / lewat batasGabung → KEDALUWARSA", async () => {
    const z = await zonaBaru();
    const host = await akunHttp("Nadia");
    const m1 = await akunHttp("Oscar");
    const m2 = await akunHttp("Putri");
    const l1 = await lingkaranDb(z, host.akunId, [m1.akunId]);
    await slotBaru(z, 5);
    const r = await belanjaLagi(host, l1, z);
    expect(r.status, r.body).toBe(201);
    const [g] = await q(`SELECT id, slot_kirim_id FROM grup WHERE kode_link = $1`, [
      grupDari(r)["kode"],
    ]);
    await q(
      `UPDATE grup SET status = 'TAGIHAN_TERBIT', tagihan_diterbitkan_pada = now() WHERE id = $1`,
      [g?.["id"]],
    );
    const d = (await minta(m1, "GET", "/api/undangan")).json["undangan"] as { keadaan: string }[];
    expect(d.map((u) => u.keadaan)).toEqual(["KEDALUWARSA"]);

    // Lewat batasGabung: jam baca sesudah cut-off slot grup (repo, jam ditentukan tes).
    const host2 = await akunHttp("Qila");
    const l2 = await lingkaranDb(z, host2.akunId, [m2.akunId]);
    const r2 = await belanjaLagi(host2, l2, z);
    expect(r2.status, r2.body).toBe(201);
    const cutOff = new Date((grupDari(r2)["slot"] as { cutOffPada: string }).cutOffPada);
    const repo = buatRepoLingkaran(db);
    const sebelum = await repo.daftarUndangan({
      akunId: m2.akunId,
      sekarang: new Date(cutOff.getTime() - 60_000),
    });
    expect(sebelum.map((u) => u.keadaan)).toEqual(["BARU"]);
    const sesudah = await repo.daftarUndangan({ akunId: m2.akunId, sekarang: cutOff });
    expect(sesudah.map((u) => u.keadaan)).toEqual(["KEDALUWARSA"]);
  });

  it(`LB-I-38: anonimkan_akun(pemilik) dan belanja-lagi pemilik yang sama paralel ${String(PUTARAN)} putaran → 0 kejadian 40P01; hasil selalu (a) grup dibuat lalu lingkaran pindah/dihapus atau (b) 404`, async () => {
    const z = await zonaBaru();
    const slotSumber = await slotBaru(z, 900);
    await slotBaru(z, 5);
    const konfig = await buatRepoGrup(db).konfigurasi();
    const repo = buatRepoLingkaran(db);
    const kodePg: string[] = [];
    const hasil = { dibuat: 0, tidakDitemukan: 0 };
    for (let i = 0; i < PUTARAN; i++) {
      const p = await akunDb("Pemilik");
      const w = await akunDb("Waris");
      const lid = await lingkaranDb(z, p, [w], { slotSumber });
      const jalan = async (f: () => Promise<unknown>) => {
        await new Promise((r) => setTimeout(r, Math.floor(Math.random() * 3)));
        try {
          return await f();
        } catch (e) {
          if (e instanceof GalatLingkaran) return e;
          const c = kodePgDari(e);
          if (c === null) throw e;
          kodePg.push(c);
          return e;
        }
      };
      const [bl] = await Promise.all([
        jalan(() =>
          repo.belanjaLagi({
            akunId: p,
            lingkaranId: lid,
            tujuan: { jenis: "DROP_POINT", dropPointId: z.dp },
            slotKirimId: null,
            batas: BATAS,
            konfig,
            sekarang: new Date(),
          }),
        ),
        jalan(() => hapusAkun(p)),
      ]);
      const ulang = await angka(
        `SELECT count(*)::int AS n FROM grup_lingkaran gl JOIN lingkaran l ON l.id = gl.lingkaran_id
          WHERE gl.lingkaran_id = $1 AND gl.asal = 'ULANG'`,
        [lid],
      );
      if (bl instanceof GalatLingkaran) {
        expect(bl.kode).toBe("LINGKARAN_TIDAK_DITEMUKAN");
        expect(ulang).toBe(0);
        hasil.tidakDitemukan++;
      } else {
        expect((bl as { hasil?: string }).hasil).toBe("BARU");
        hasil.dibuat++;
      }
      // Pemilik akhir selalu akun AKTIF (pewaris) atau lingkaran sudah tidak ada.
      expect(await q(`SELECT pemilik_akun_id FROM lingkaran WHERE id = $1`, [lid])).toEqual([
        { pemilik_akun_id: w },
      ]);
    }
    expect(kodePg.filter((k) => k === "40P01")).toEqual([]);
    expect(kodePg).toEqual([]);
    expect(hasil.dibuat + hasil.tidakDitemukan).toBe(PUTARAN);
    // Tidak ada undangan untuk akun DIHAPUS.
    expect(
      await angka(
        `SELECT count(*)::int AS n FROM undangan_grup u JOIN akun k ON k.id = u.akun_id WHERE k.status = 'DIHAPUS'`,
      ),
    ).toBe(0);
  }, 300_000);

  // TERAKHIR di berkas: menambah dokumen Kebijakan Privasi wajib-setuju-ulang (memengaruhi semua akun sesudahnya).
  it("LB-I-27: galat T-022a di langkah 8 (S&K/Kebijakan Privasi baru belum disetujui saat buatGrup) → rollback penuh; tanpa grup, grup_lingkaran, atau undangan_grup", async () => {
    const z = await zonaBaru();
    const p = await akunDb("Pemilik");
    const m1 = await akunDb("Anggota");
    const lid = await lingkaranDb(z, p, [m1]);
    await slotBaru(z, 5);
    const konfig = await buatRepoGrup(db).konfigurasi();
    const grupSebelum = await angka(`SELECT count(*)::int AS n FROM grup`);
    const repo = buatRepoLingkaran(db, {
      penghalang: {
        // Lolos langkah 4 (S&K sah), lalu versi baru wajib setuju ulang berlaku sebelum langkah 8.
        slotDipilih: async () => {
          await q(
            `INSERT INTO dokumen_legal (jenis, versi, hash_isi, berlaku_mulai, wajib_setuju_ulang)
             VALUES ('KEBIJAKAN_PRIVASI', 'kp-baru-uji', $1, now() - interval '1 second', true)`,
            [randomBytes(32)],
          );
        },
      },
    });
    await expect(
      repo.belanjaLagi({
        akunId: p,
        lingkaranId: lid,
        tujuan: { jenis: "DROP_POINT", dropPointId: z.dp },
        slotKirimId: null,
        batas: BATAS,
        konfig,
        sekarang: new Date(),
      }),
    ).rejects.toMatchObject({ name: "GalatGrup", kode: "BELUM_SETUJU_SK" });
    expect(await angka(`SELECT count(*)::int AS n FROM grup`)).toBe(grupSebelum);
    expect(
      await angka(
        `SELECT count(*)::int AS n FROM grup_lingkaran WHERE lingkaran_id = $1 AND asal = 'ULANG'`,
        [lid],
      ),
    ).toBe(0);
    expect(await undanganUntuk(m1)).toBe(0);
    expect(
      await angka(
        `SELECT count(*)::int AS n FROM log_audit WHERE jenis = 'LINGKARAN_BELANJA_LAGI' AND data->>'lingkaranId' = $1`,
        [lid],
      ),
    ).toBe(0);
  });
});
