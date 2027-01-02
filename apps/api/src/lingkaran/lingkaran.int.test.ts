// Tes integrasi T-075a Lingkaran Belanja (docs/spec/T-074-lingkaran-belanja.md v0.3 §15.2, kolom 075a):
// rute → RepoLingkaran → PostgreSQL NYATA, sesi login OTP T-016 SUNGGUHAN (cookie + CSRF), trigger hapus akun
// & `anonimkan_akun` nyata. Jalan bila DATABASE_URL_TEST diisi.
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
  GalatLingkaran,
  KEBIJAKAN_OTP_BAWAAN,
  KONFIGURASI_HARGA_BAWAAN,
  type BatasLingkaran,
  type RepoLingkaran,
} from "@nekat/domain";
import { randomBytes, randomUUID } from "node:crypto";
import { Writable } from "node:stream";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buatApp } from "../app.js";
import { LayananGrup } from "../grup/layanan.js";
import type { BatasGrup } from "../grup/rute.js";
import { LayananKatalog } from "../katalog/layanan.js";
import { buatAutentikasiPembeli, COOKIE_SESI_PEMBELI } from "../masuk/autentikasi.js";
import type { KonfigMasuk } from "../masuk/konfig.js";
import { LayananMasukPembeli } from "../masuk/layanan.js";

const URL_ADMIN = process.env["DATABASE_URL_TEST"];
const BATAS: BatasLingkaran = { maksAnggota: 3, maksPerAkun: 3, maksUlangPerSlot: 2 };
const BATAS_LONGGAR: BatasLingkaran = { maksAnggota: 1000, maksPerAkun: 1000, maksUlangPerSlot: 1 };
const PUTARAN = 100;

const KONFIG_MASUK: KonfigMasuk = {
  kunciHp: new Map([[1, Buffer.alloc(32, 61)]]),
  kunciHpVersi: 1,
  kunciKode: Buffer.alloc(32, 62),
  kunciKodeVersi: 1,
  kunciSesi: Buffer.alloc(32, 63),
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
type Method = "GET" | "POST" | "PATCH";

function cookieDari(setCookie: string | string[] | undefined, nama: string): string {
  const daftar = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  for (const c of daftar) {
    const m = new RegExp(`^${nama}=([^;]*)`).exec(c);
    if (m?.[1]) return m[1];
  }
  return "";
}

/** Bagian klien pool pg yang dipakai tes (hasil `db.$client.connect()`). */
interface KlienPg {
  query(s: string, p?: unknown[]): Promise<{ rows: unknown[] }>;
}

const ABJAD = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

describe.skipIf(!URL_ADMIN)("T-075a Lingkaran Belanja (PostgreSQL nyata)", () => {
  let db: Db;
  let urlDb = "";
  let app: ReturnType<typeof buatApp>;
  let gw: LogGateway;
  let masuk: LayananMasukPembeli;
  const namaDb = `nekat_uji_lingkaran_${randomBytes(4).toString("hex")}`;
  const id: Record<string, string> = {};
  const v = (k: string) => id[k] ?? "";
  let nomorKe = 0;
  let kodeKe = Math.floor(Math.random() * 30_000);
  let hariKe = 0;
  const logBaris: string[] = [];
  const responsLingkaran: string[] = [];
  const akunDikenal = new Set<string>();
  const lingkaranDikenal = new Set<string>();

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

  const buatAppUji = (
    o: { batas?: BatasLingkaran | null; batasGrup?: Partial<BatasGrup>; log?: boolean } = {},
  ) =>
    buatApp({
      ...(o.log
        ? {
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
          }
        : { logger: false as const }),
      masuk: { layanan: masuk, originDiizinkan: [], kodeDev: null, tokenDev: null },
      grup: {
        layanan: new LayananGrup({ repo: buatRepoGrup(db), katalog: katalog() }),
        autentikasi: buatAutentikasiPembeli(masuk),
        batas: {
          enumerasiPerAkunPerMenit: 100_000,
          enumerasiPerIpPerMenit: 100_000,
          permintaanPerAkunPerMenit: 100_000,
          permintaanPerIpPerMenit: 1_000_000,
          ...o.batasGrup,
        },
      },
      lingkaran: {
        repo: buatRepoLingkaran(db),
        batas: o.batas === undefined ? BATAS : o.batas,
        originDiizinkan: [],
        autentikasi: buatAutentikasiPembeli(masuk),
      },
    });

  const minta = async (
    s: Sesi | null,
    method: Method,
    url: string,
    payload?: unknown,
    header: Record<string, string> = {},
    a = app,
  ): Promise<Jawab> => {
    const r = await a.inject({
      method,
      url,
      headers: {
        ...(payload !== undefined ? { "content-type": "application/json" } : {}),
        ...(s ? { cookie: s.cookie, "x-csrf-token": s.csrf } : {}),
        ...header,
      },
      ...(payload !== undefined ? { payload: payload as Record<string, unknown> } : {}),
    });
    if (url.includes("lingkaran")) responsLingkaran.push(r.body);
    let json: Record<string, unknown>;
    try {
      json = r.body === "" ? {} : (JSON.parse(r.body) as Record<string, unknown>);
    } catch {
      json = {};
    }
    return { status: r.statusCode, body: r.body, json, header: r.headers };
  };

  // ---------- Data ----------

  async function setujui(akunId: string, kp: readonly string[]): Promise<void> {
    await q(
      `INSERT INTO persetujuan_legal (akun_id, dokumen_legal_id, disetujui_pada, kanal)
       SELECT $1, id, now(), 'PWA' FROM dokumen_legal
        WHERE (jenis = 'SYARAT_KETENTUAN') OR (jenis = 'KEBIJAKAN_PRIVASI' AND versi = ANY($2::text[]))
       ON CONFLICT DO NOTHING`,
      [akunId, kp],
    );
  }

  /** Akun lewat login OTP sungguhan (cookie + CSRF). */
  async function akunHttp(nama: string, kp: readonly string[] = ["kp-1"]): Promise<Sesi> {
    const nomor = `+62813770${String(++nomorKe).padStart(5, "0")}`;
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
    if (kp.length > 0) await setujui(akunId, kp);
    akunDikenal.add(akunId);
    return {
      cookie: `${COOKIE_SESI_PEMBELI}=${cookieDari(r.headers["set-cookie"], COOKIE_SESI_PEMBELI)}`,
      csrf: r.json<{ csrfToken: string }>().csrfToken,
      akunId,
    };
  }

  /** Akun langsung di DB (tes balapan tingkat repo). */
  async function akunDb(nama = "Uji", kp: readonly string[] = ["kp-1"]): Promise<string> {
    const a = await satu(
      `INSERT INTO akun (nomor_hp_e164, hp_hmac, hp_hmac_kunci_versi, hp_terverifikasi_pada, nama_panggilan)
       VALUES ($1, $2, 1, now(), $3) RETURNING id`,
      [`+62813880${String(++nomorKe).padStart(5, "0")}`, randomBytes(16), nama],
    );
    await setujui(a, kp);
    akunDikenal.add(a);
    return a;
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

  /**
   * Grup dengan host = akun[0]. Peserta disisipkan sebelum status diubah (trigger K-22). `statusPeserta[i]`
   * = status peserta ke-i (bawaan AKTIF).
   */
  async function buatGrup(
    akun: readonly string[],
    status = "HARGA_TERKUNCI",
    statusPeserta: Readonly<Record<number, string>> = {},
  ): Promise<{ id: string; kode: string }> {
    const slot = await satu(
      `INSERT INTO slot_kirim (zona_id, tanggal, mulai, selesai, cut_off_pada)
       VALUES ($1, DATE '2031-01-01' + $2::int, '09:00', '12:00', '2030-12-01T00:00:00Z') RETURNING id`,
      [v("zona"), hariKe++],
    );
    const kode = kodeBaru();
    const g = await satu(
      `INSERT INTO grup (kode_link, host_akun_id, zona_id, slot_kirim_id, gudang_id)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [kode, akun[0], v("zona"), slot, v("gudang")],
    );
    for (const [i, a] of akun.entries()) {
      const k = await satu(
        `INSERT INTO keranjang (akun_id, grup_id, status) VALUES ($1, $2, 'DIPAKAI_GRUP') RETURNING id`,
        [a, g],
      );
      const sp = statusPeserta[i] ?? "AKTIF";
      await q(
        `INSERT INTO peserta_grup (grup_id, akun_id, keranjang_id, peran, status, dikeluarkan_pada)
         VALUES ($1, $2, $3, $4, $5, CASE WHEN $5 = 'DIKELUARKAN' THEN now() END)`,
        [g, a, k, i === 0 ? "HOST" : "ANGGOTA", sp],
      );
    }
    if (status === "DIBUKA") return { id: g, kode };
    if (status === "AKTIF") {
      await q(`UPDATE grup SET status = 'AKTIF' WHERE id = $1`, [g]);
      return { id: g, kode };
    }
    if (status === "BATAL") {
      await q(`UPDATE grup SET status = 'BATAL', dibatalkan_pada = now() WHERE id = $1`, [g]);
      return { id: g, kode };
    }
    await q(`UPDATE grup SET status = $2, tagihan_diterbitkan_pada = now() WHERE id = $1`, [
      g,
      status,
    ]);
    return { id: g, kode };
  }

  /** Lingkaran langsung di DB (tes repo/trigger). Anggota SETUJU urut `disetujui_pada` = urutan array. */
  async function lingkaranDb(
    pemilik: string,
    anggota: readonly string[] = [],
    ditolak: readonly string[] = [],
  ): Promise<string> {
    const g = await buatGrup([pemilik]);
    const l = await satu(
      `INSERT INTO lingkaran (pemilik_akun_id, zona_id, dibuat_dari_grup_id) VALUES ($1, $2, $3) RETURNING id`,
      [pemilik, v("zona"), g.id],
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
    for (const a of ditolak) {
      await q(
        `INSERT INTO anggota_lingkaran (lingkaran_id, akun_id, status, ditolak_pada) VALUES ($1, $2, 'DITOLAK', now())`,
        [l, a],
      );
    }
    lingkaranDikenal.add(l);
    return l;
  }

  const lingkaranDari = (r: Jawab) => r.json["lingkaran"] as Record<string, unknown>;

  /** Simpan via HTTP dari grup berhasil; host + anggota lewat sesi HTTP. */
  async function simpanHttp(host: Sesi, anggota: readonly Sesi[] = [], nama?: string) {
    const g = await buatGrup([host.akunId, ...anggota.map((s) => s.akunId)]);
    const r = await minta(host, "POST", `/api/grup/${g.kode}/lingkaran`, nama ? { nama } : {});
    expect(r.status, r.body).toBe(201);
    const lid = String(lingkaranDari(r)["id"]);
    lingkaranDikenal.add(lid);
    return { grup: g, id: lid };
  }

  const setuju = (s: Sesi, lid: string, ya = true, sumber = "HALAMAN_GRUP") =>
    minta(s, "POST", `/api/lingkaran/${lid}/persetujuan`, { setuju: ya, sumber });

  /** Tunggu sampai ada sesi lain yang menunggu kunci di DB uji (penghalang tes). */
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

  /** Invarian: tidak ada baris anggota / pemilik berstatus DIHAPUS. */
  const referensiDihapus = () =>
    angka(
      `SELECT ((SELECT count(*) FROM anggota_lingkaran a JOIN akun k ON k.id = a.akun_id WHERE k.status = 'DIHAPUS')
             + (SELECT count(*) FROM lingkaran l JOIN akun k ON k.id = l.pemilik_akun_id WHERE k.status = 'DIHAPUS')
             + (SELECT count(*) FROM undangan_grup u JOIN akun k ON k.id = u.akun_id WHERE k.status = 'DIHAPUS'))::int AS n`,
    );

  beforeAll(async () => {
    const a = buatDb(URL_ADMIN ?? "");
    await a.$client.query(`CREATE DATABASE ${namaDb}`);
    await tutupDb(a);
    const u = new URL(URL_ADMIN ?? "");
    u.pathname = `/${namaDb}`;
    urlDb = u.toString();
    db = buatDb(urlDb);
    await jalankanMigrasi(db);
    await jalankanSeed(db);

    id["gudang"] = await satu(
      `INSERT INTO gudang (kode_konfig, nama, jenis) VALUES ('g-lkr', 'Gudang Uji', 'PUSAT') RETURNING id`,
    );
    id["zona"] = await satu(
      `INSERT INTO zona (kode_konfig, nama_kelurahan, gudang_id) VALUES ('z-lkr', 'Kelurahan Uji', $1) RETURNING id`,
      [v("gudang")],
    );
    id["dp"] = await satu(
      `INSERT INTO drop_point (kode_konfig, zona_id, gudang_id, nama) VALUES ('dp-lkr', $1, $2, 'DP Uji') RETURNING id`,
      [v("zona"), v("gudang")],
    );
    await q(`UPDATE zona SET drop_point_pusat_id = $1, aktif = true WHERE id = $2`, [
      v("dp"),
      v("zona"),
    ]);
    // Dokumen legal uji. KP: kp-lama (wajib setuju ulang, batas bawah F-23) < kp-9 < kp-1 (= versi minimum
    // lingkaran) < kp-2. "kp-9" sengaja bertanggal LEBIH AWAL dari "kp-1" (teks versi "lebih besar").
    const hari = (n: number) => `now() - interval '${String(n)} days'`;
    for (const [jenis, versi, berlaku, wajib] of [
      ["SYARAT_KETENTUAN", "sk-1", hari(30), true],
      ["KEBIJAKAN_PRIVASI", "kp-lama", hari(30), true],
      ["KEBIJAKAN_PRIVASI", "kp-9", hari(20), false],
      ["KEBIJAKAN_PRIVASI", "kp-1", hari(10), false],
      ["KEBIJAKAN_PRIVASI", "kp-2", hari(5), false],
    ] as const) {
      id[versi] = await satu(
        `INSERT INTO dokumen_legal (jenis, versi, hash_isi, berlaku_mulai, wajib_setuju_ulang)
         VALUES ($1, $2, $3, ${berlaku}, $4) RETURNING id`,
        [jenis, versi, randomBytes(32), wajib],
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
    app = buatAppUji({ log: true });
  }, 120_000);

  afterAll(async () => {
    await app.close();
    await tutupDb(db);
    const a = buatDb(URL_ADMIN ?? "");
    await a.$client.query(`DROP DATABASE IF EXISTS ${namaDb} WITH (FORCE)`);
    await tutupDb(a);
  });

  // ============ WF-1 simpan ============

  it("LB-I-01 + LB-I-05: host menyimpan grup HARGA_TERKUNCI → 201; 1 lingkaran, 0 anggota, tautan SIMPAN; tidak ada baris anggota setelah peserta membuka halaman", async () => {
    const host = await akunHttp("Ayu");
    const b = await akunHttp("Budi");
    const g = await buatGrup([host.akunId, b.akunId]);
    const r = await minta(host, "POST", `/api/grup/${g.kode}/lingkaran`, {});
    expect(r.status, r.body).toBe(201);
    expect(lingkaranDari(r)).toEqual({
      id: expect.any(String) as string,
      nama: "Lingkaran A***",
      samaranPemilik: "A***",
      jumlahAnggota: 0,
      peranSaya: "PEMILIK",
    });
    const lid = String(lingkaranDari(r)["id"]);
    lingkaranDikenal.add(lid);
    expect(
      await q(
        `SELECT pemilik_akun_id, zona_id, dibuat_dari_grup_id, nama FROM lingkaran WHERE id = $1`,
        [lid],
      ),
    ).toEqual([
      { pemilik_akun_id: host.akunId, zona_id: v("zona"), dibuat_dari_grup_id: g.id, nama: null },
    ]);
    expect(
      await q(`SELECT lingkaran_id, asal FROM grup_lingkaran WHERE grup_id = $1`, [g.id]),
    ).toEqual([{ lingkaran_id: lid, asal: "SIMPAN" }]);
    // Peserta membuka tawaran & detail: tetap TIDAK ada baris anggota (F2-01, kriteria Fase 2 §2.2.1).
    const t = await minta(b, "GET", "/api/lingkaran/tawaran");
    expect(t.status).toBe(200);
    expect(t.json["tawaran"]).toEqual([
      { lingkaranId: lid, nama: "Lingkaran A***", samaranPemilik: "A***", jumlahAnggota: 0 },
    ]);
    expect((await minta(b, "GET", `/api/lingkaran/${lid}`)).json["peranSaya"]).toBe("CALON");
    expect(
      await angka(`SELECT count(*)::int AS n FROM anggota_lingkaran WHERE lingkaran_id = $1`, [
        lid,
      ]),
    ).toBe(0);
    // log_audit tanpa id akun.
    const au = await q(
      `SELECT jenis, aktor, data FROM log_audit WHERE ref_jenis = 'lingkaran' AND ref_id = $1`,
      [lid],
    );
    expect(au).toEqual([{ jenis: "LINGKARAN_DIBUAT", aktor: "PENGGUNA", data: null }]);
  });

  it("LB-I-01b: nama opsional disanitasi; nama tidak sah → 422 NAMA_TIDAK_VALID tanpa baris", async () => {
    const host = await akunHttp("Citra");
    const g = await buatGrup([host.akunId]);
    const salah = await minta(host, "POST", `/api/grup/${g.kode}/lingkaran`, {
      nama: "cek wa.me/62",
    });
    expect(salah.status).toBe(422);
    expect(salah.json["kode"]).toBe("NAMA_TIDAK_VALID");
    expect(
      await angka(`SELECT count(*)::int AS n FROM lingkaran WHERE dibuat_dari_grup_id = $1`, [
        g.id,
      ]),
    ).toBe(0);
    const ok = await minta(host, "POST", `/api/grup/${g.kode}/lingkaran`, {
      nama: "  Arisan\nMawar ",
    });
    expect(ok.status).toBe(201);
    expect(lingkaranDari(ok)["nama"]).toBe("Arisan Mawar");
    lingkaranDikenal.add(String(lingkaranDari(ok)["id"]));
  });

  it("LB-I-02: simpan dari DIBUKA/AKTIF/TAGIHAN_TERBIT/BATAL/GAGAL/LANJUT_SATUAN → 409 GRUP_BELUM_BERHASIL; DIPROSES/SELESAI boleh", async () => {
    const host = await akunHttp("Dewi");
    for (const status of ["DIBUKA", "AKTIF", "TAGIHAN_TERBIT", "BATAL", "GAGAL", "LANJUT_SATUAN"]) {
      const g = await buatGrup([host.akunId], status);
      const r = await minta(host, "POST", `/api/grup/${g.kode}/lingkaran`, {});
      expect(r.status, status).toBe(409);
      expect(r.json["kode"], status).toBe("GRUP_BELUM_BERHASIL");
    }
    for (const status of ["DIPROSES", "SELESAI"]) {
      const g = await buatGrup([host.akunId], status);
      const r = await minta(host, "POST", `/api/grup/${g.kode}/lingkaran`, {});
      expect(r.status, status).toBe(201);
      lingkaranDikenal.add(String(lingkaranDari(r)["id"]));
    }
  });

  it("LB-I-03: simpan oleh anggota bukan host → 403 BUKAN_HOST; bukan peserta / kode tak ada / format salah → 404 identik", async () => {
    const host = await akunHttp("Eka");
    const b = await akunHttp("Fajar");
    const luar = await akunHttp("Gita");
    const g = await buatGrup([host.akunId, b.akunId]);
    const r = await minta(b, "POST", `/api/grup/${g.kode}/lingkaran`, {});
    expect(r.status).toBe(403);
    expect(r.json["kode"]).toBe("BUKAN_HOST");
    const bukan = await minta(luar, "POST", `/api/grup/${g.kode}/lingkaran`, {});
    const takAda = await minta(luar, "POST", `/api/grup/ZZ9ZZ9/lingkaran`, {});
    const format = await minta(luar, "POST", `/api/grup/abc/lingkaran`, {});
    expect(bukan.status).toBe(404);
    expect(bukan.body).toBe(takAda.body);
    expect(format.status).toBe(404);
    expect(format.body).toBe(takAda.body);
  });

  it("LB-I-04: simpan dua kali → 201 lalu 200 idempoten; dua permintaan paralel → tepat 1 lingkaran", async () => {
    const host = await akunHttp("Hana");
    const g = await buatGrup([host.akunId]);
    const r1 = await minta(host, "POST", `/api/grup/${g.kode}/lingkaran`, {});
    const r2 = await minta(host, "POST", `/api/grup/${g.kode}/lingkaran`, {});
    expect([r1.status, r2.status]).toEqual([201, 200]);
    expect(lingkaranDari(r2)["id"]).toBe(lingkaranDari(r1)["id"]);
    lingkaranDikenal.add(String(lingkaranDari(r1)["id"]));

    const g2 = await buatGrup([host.akunId]);
    const par = await Promise.all([
      minta(host, "POST", `/api/grup/${g2.kode}/lingkaran`, {}),
      minta(host, "POST", `/api/grup/${g2.kode}/lingkaran`, {}),
    ]);
    expect(par.map((x) => x.status).sort()).toEqual([200, 201]);
    expect(
      await angka(`SELECT count(*)::int AS n FROM lingkaran WHERE dibuat_dari_grup_id = $1`, [
        g2.id,
      ]),
    ).toBe(1);
    for (const x of par) lingkaranDikenal.add(String(lingkaranDari(x)["id"]));
  });

  it("LB-I-04b: grup yang sudah tertaut ke lingkaran milik akun lain → 409 GRUP_SUDAH_TERTAUT", async () => {
    const host = await akunHttp("Indah");
    const b = await akunHttp("Joko");
    const { grup, id: lid } = await simpanHttp(host, [b]);
    // Kepemilikan pindah ke b (host keluar), lalu host baru (b bukan host grup) — host lama coba simpan lagi.
    expect((await setuju(b, lid)).status).toBe(200);
    expect(
      (await minta(host, "POST", `/api/lingkaran/${lid}/keluar`, {})).json["pemilikDipindah"],
    ).toBe(true);
    const r = await minta(host, "POST", `/api/grup/${grup.kode}/lingkaran`, {});
    expect(r.status).toBe(409);
    expect(r.json["kode"]).toBe("GRUP_SUDAH_TERTAUT");
  });

  // ============ WF-2 persetujuan ============

  it('LB-I-06: "Ya" → SETUJU dengan dokumen_legal_id = Kebijakan Privasi sah terbaru akun; "Ya" kedua idempoten', async () => {
    const host = await akunHttp("Kiki");
    const b = await akunHttp("Lina", ["kp-1", "kp-2"]);
    const { id: lid } = await simpanHttp(host, [b]);
    const r1 = await setuju(b, lid);
    expect(r1.status, r1.body).toBe(200);
    expect(r1.json).toEqual({ statusSaya: "SETUJU", jumlahAnggota: 1 });
    const r2 = await setuju(b, lid);
    expect(r2.json).toEqual({ statusSaya: "SETUJU", jumlahAnggota: 1 });
    const rows = await q(
      `SELECT status, sumber, dokumen_legal_id, disetujui_pada IS NOT NULL AS ada FROM anggota_lingkaran
        WHERE lingkaran_id = $1`,
      [lid],
    );
    expect(rows).toEqual([
      { status: "SETUJU", sumber: "HALAMAN_GRUP", dokumen_legal_id: v("kp-2"), ada: true },
    ]);
    // log_audit tanpa id akun, data = { sumber }.
    const au = await q(
      `SELECT data FROM log_audit WHERE ref_jenis = 'lingkaran' AND ref_id = $1 AND jenis = 'LINGKARAN_SETUJU'`,
      [lid],
    );
    expect(au).toEqual([{ data: { sumber: "HALAMAN_GRUP" } }]);
  });

  it('LB-I-07 + LB-I-17: "Tidak" → DITOLAK, tawaran hilang, detail tampilan calon; "Gabung" dari Pengaturan → SETUJU', async () => {
    const host = await akunHttp("Mira");
    const b = await akunHttp("Nana");
    const { id: lid } = await simpanHttp(host, [b]);
    const tidak = await setuju(b, lid, false);
    expect(tidak.json).toEqual({ statusSaya: "DITOLAK", jumlahAnggota: 0 });
    expect((await setuju(b, lid, false)).json).toEqual({ statusSaya: "DITOLAK", jumlahAnggota: 0 });
    expect((await minta(b, "GET", "/api/lingkaran/tawaran")).json["tawaran"]).toEqual([]);
    const d = await minta(b, "GET", `/api/lingkaran/${lid}`);
    expect(d.status).toBe(200);
    expect(d.json).toEqual({
      id: lid,
      nama: "Lingkaran M***",
      peranSaya: "CALON",
      pemilik: { samaran: "M***" },
      jumlahAnggota: 0,
    });
    expect(d.json).not.toHaveProperty("anggota");
    const daftar = await minta(b, "GET", "/api/lingkaran");
    expect((daftar.json["ditolak"] as unknown[]).length).toBe(1);
    const ya = await setuju(b, lid, true, "PENGATURAN");
    expect(ya.json).toEqual({ statusSaya: "SETUJU", jumlahAnggota: 1 });
    expect(
      await q(
        `SELECT status, sumber, ditolak_pada FROM anggota_lingkaran WHERE lingkaran_id = $1`,
        [lid],
      ),
    ).toEqual([{ status: "SETUJU", sumber: "PENGATURAN", ditolak_pada: null }]);
  });

  it('LB-I-08: pemilik mengirim "Ya"/"Tidak" ke lingkarannya sendiri → 409 PEMILIK_TIDAK_BISA_GABUNG tanpa baris', async () => {
    const host = await akunHttp("Oki");
    const { id: lid } = await simpanHttp(host);
    for (const ya of [true, false]) {
      const r = await setuju(host, lid, ya);
      expect(r.status).toBe(409);
      expect(r.json["kode"]).toBe("PEMILIK_TIDAK_BISA_GABUNG");
    }
    expect(
      await angka(`SELECT count(*)::int AS n FROM anggota_lingkaran WHERE lingkaran_id = $1`, [
        lid,
      ]),
    ).toBe(0);
  });

  it("LB-I-09 + LB-I-46: akun luar menebak id → 404 identik (body & header) dengan id acak di GET/PATCH/persetujuan/keluar", async () => {
    const host = await akunHttp("Putri");
    const luar = await akunHttp("Qori");
    const { id: lid } = await simpanHttp(host);
    const acak = randomUUID();
    const kasus: [Method, string, unknown][] = [
      ["GET", "", undefined],
      ["PATCH", "", { nama: "Curian" }],
      ["POST", "/persetujuan", { setuju: true, sumber: "PENGATURAN" }],
      ["POST", "/keluar", {}],
    ];
    for (const [m, akhir, body] of kasus) {
      const a = await minta(luar, m, `/api/lingkaran/${lid}${akhir}`, body);
      const b = await minta(luar, m, `/api/lingkaran/${acak}${akhir}`, body);
      const c = await minta(luar, m, `/api/lingkaran/bukan-uuid${akhir}`, body);
      expect(a.status, `${m}${akhir}`).toBe(404);
      expect(a.body).toBe(b.body);
      expect(c.body).toBe(b.body);
      const hdr = (j: Jawab) =>
        JSON.stringify(
          Object.fromEntries(
            Object.entries(j.header).filter(([k]) => !["date", "content-length"].includes(k)),
          ),
        );
      expect(hdr(a)).toBe(hdr(b));
    }
    expect(await q(`SELECT nama FROM lingkaran WHERE id = $1`, [lid])).toEqual([{ nama: null }]);
    expect(
      await angka(`SELECT count(*)::int AS n FROM anggota_lingkaran WHERE lingkaran_id = $1`, [
        lid,
      ]),
    ).toBe(0);
  });

  it('LB-I-10: LINGKARAN_MAKS_ANGGOTA tercapai; dua "Ya" paralel di kursi terakhir → satu 200, satu 409 LINGKARAN_PENUH', async () => {
    const host = await akunHttp("Rani");
    const s1 = await akunHttp("Sari");
    const s2 = await akunHttp("Tono");
    const s3 = await akunHttp("Umar");
    const s4 = await akunHttp("Vina");
    const { id: lid } = await simpanHttp(host, [s1, s2, s3, s4]);
    expect((await setuju(s1, lid)).status).toBe(200);
    expect((await setuju(s2, lid)).status).toBe(200);
    const par = await Promise.all([setuju(s3, lid), setuju(s4, lid)]);
    expect(par.map((x) => x.status).sort()).toEqual([200, 409]);
    expect(par.find((x) => x.status === 409)?.json["kode"]).toBe("LINGKARAN_PENUH");
    expect(
      await angka(
        `SELECT count(*)::int AS n FROM anggota_lingkaran WHERE lingkaran_id = $1 AND status = 'SETUJU'`,
        [lid],
      ),
    ).toBe(BATAS.maksAnggota);
  });

  it('LB-I-11: LINGKARAN_MAKS_PER_AKUN (dimiliki + SETUJU) → 409 BATAS_LINGKARAN_AKUN di simpan & "Ya"', async () => {
    const x = await akunHttp("Wati");
    // x memiliki 2 lingkaran + anggota 1 = 3 (= batas uji).
    await simpanHttp(x);
    await simpanHttp(x);
    const lain = await akunHttp("Yudi");
    const { id: l3 } = await simpanHttp(lain, [x]);
    expect((await setuju(x, l3)).status).toBe(200);
    const g = await buatGrup([x.akunId]);
    const r = await minta(x, "POST", `/api/grup/${g.kode}/lingkaran`, {});
    expect(r.status).toBe(409);
    expect(r.json["kode"]).toBe("BATAS_LINGKARAN_AKUN");
    const lain2 = await akunHttp("Zaki");
    const { id: l4 } = await simpanHttp(lain2, [x]);
    const ya = await setuju(x, l4);
    expect(ya.status).toBe(409);
    expect(ya.json["kode"]).toBe("BATAS_LINGKARAN_AKUN");
  });

  it("LB-I-12: env LINGKARAN_MAKS_ANGGOTA / LINGKARAN_MAKS_PER_AKUN kosong / tidak sah → 503 LINGKARAN_BELUM_SIAP di simpan & persetujuan", async () => {
    const host = await akunHttp("Adi");
    const b = await akunHttp("Bayu");
    const { id: lid } = await simpanHttp(host, [b]);
    for (const batas of [
      null,
      { maksAnggota: null, maksPerAkun: 5, maksUlangPerSlot: 1 },
      { maksAnggota: 5, maksPerAkun: null, maksUlangPerSlot: 1 },
    ] as const) {
      const a2 = buatAppUji({ batas });
      const g = await buatGrup([host.akunId]);
      const r1 = await minta(host, "POST", `/api/grup/${g.kode}/lingkaran`, {}, {}, a2);
      const r2 = await minta(
        b,
        "POST",
        `/api/lingkaran/${lid}/persetujuan`,
        { setuju: true, sumber: "PENGATURAN" },
        {},
        a2,
      );
      for (const r of [r1, r2]) {
        expect(r.status).toBe(503);
        expect(r.json["kode"]).toBe("LINGKARAN_BELUM_SIAP");
      }
      // "Tidak" tidak butuh batas.
      expect(
        (
          await minta(
            b,
            "POST",
            `/api/lingkaran/${lid}/persetujuan`,
            { setuju: false, sumber: "PENGATURAN" },
            {},
            a2,
          )
        ).status,
      ).toBe(200);
      await q(`DELETE FROM anggota_lingkaran WHERE lingkaran_id = $1`, [lid]);
      await a2.close();
    }
    expect(
      await angka(`SELECT count(*)::int AS n FROM lingkaran WHERE pemilik_akun_id = $1`, [
        host.akunId,
      ]),
    ).toBe(1);
  });

  it("LB-I-13: gerbang versi Kebijakan Privasi berdasarkan berlaku_mulai (lebih lama 409 / sama 200 / lebih baru 200 / teks 'lebih besar' tanggal lebih awal 409 / kunci tak cocok 503 / tanpa persetujuan KP 403)", async () => {
    const host = await akunHttp("Cahya");
    const lama = await akunHttp("Dian", ["kp-lama"]);
    const sama = await akunHttp("Elsa", ["kp-1"]);
    const baru = await akunHttp("Feri", ["kp-2"]);
    const v9 = await akunHttp("Galih", ["kp-9"]);
    const tanpa = await akunHttp("Hadi", []);
    await setujui(tanpa.akunId, []); // S&K saja
    const { id: lid } = await simpanHttp(host, [lama, sama, baru, v9, tanpa]);
    const a2 = buatAppUji({ batas: BATAS_LONGGAR });
    const ya = (s: Sesi) =>
      minta(
        s,
        "POST",
        `/api/lingkaran/${lid}/persetujuan`,
        { setuju: true, sumber: "PENGATURAN" },
        {},
        a2,
      );
    expect((await ya(lama)).json["kode"]).toBe("PERLU_SETUJU_KEBIJAKAN_BARU");
    expect((await ya(v9)).json["kode"]).toBe("PERLU_SETUJU_KEBIJAKAN_BARU");
    expect((await ya(sama)).status).toBe(200);
    expect((await ya(baru)).status).toBe(200);
    const t = await ya(tanpa);
    expect(t.status).toBe(403);
    expect(t.json["kode"]).toBe("BELUM_SETUJU_SK");
    // Simpan juga lewat gerbang yang sama.
    const gLama = await buatGrup([lama.akunId]);
    expect(
      (await minta(lama, "POST", `/api/grup/${gLama.kode}/lingkaran`, {}, {}, a2)).status,
    ).toBe(409);
    // Kunci menunjuk versi yang tidak ada / kosong → gagal tertutup 503.
    for (const nilai of ['"kp-tidak-ada"', '""', "null", "123"]) {
      await q(
        `UPDATE konfigurasi SET nilai = $1::jsonb WHERE kunci = 'lingkaran.kebijakan_privasi_versi_min'`,
        [nilai],
      );
      const r = await ya(lama);
      expect(r.status, nilai).toBe(503);
      expect(r.json["kode"]).toBe("LINGKARAN_BELUM_SIAP");
    }
    await q(`DELETE FROM konfigurasi WHERE kunci = 'lingkaran.kebijakan_privasi_versi_min'`);
    expect((await ya(lama)).status).toBe(503);
    await q(
      `INSERT INTO konfigurasi (kunci, nilai) VALUES ('lingkaran.kebijakan_privasi_versi_min', '"kp-1"')`,
    );
    await a2.close();
  });

  // ============ Keluar & pewaris ============

  it("LB-I-14 (H-B01): anggota keluar → baris dihapus + undangan TERKIRIM dari L → DIBATALKAN (yang lain tetap); pemilik hanya melihat jumlah", async () => {
    const host = await akunHttp("Ira");
    const b = await akunHttp("Jaya");
    const c = await akunHttp("Kurnia");
    const { id: lid } = await simpanHttp(host, [b, c]);
    expect((await setuju(b, lid)).status).toBe(200);
    expect((await setuju(c, lid)).status).toBe(200);
    // Undangan fiktif (T-075b yang membuatnya): b dari L (TERKIRIM & DITERIMA), b dari lingkaran lain, c dari L.
    const lainL = await lingkaranDb(await akunDb());
    const gU = [
      await buatGrup([host.akunId], "AKTIF"),
      await buatGrup([host.akunId], "AKTIF"),
      await buatGrup([host.akunId], "AKTIF"),
    ];
    await q(
      `INSERT INTO undangan_grup (grup_id, akun_id, lingkaran_id, status, diputus_pada) VALUES
        ($1, $4, $5, 'TERKIRIM', NULL), ($2, $4, $5, 'DITERIMA', now()), ($3, $4, $6, 'TERKIRIM', NULL),
        ($1, $7, $5, 'TERKIRIM', NULL)`,
      [gU[0]?.id, gU[1]?.id, gU[2]?.id, b.akunId, lid, lainL, c.akunId],
    );
    const r = await minta(b, "POST", `/api/lingkaran/${lid}/keluar`, {});
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ keluar: true, pemilikDipindah: false, lingkaranDihapus: false });
    expect(
      await angka(
        `SELECT count(*)::int AS n FROM anggota_lingkaran WHERE lingkaran_id = $1 AND akun_id = $2`,
        [lid, b.akunId],
      ),
    ).toBe(0);
    expect(
      await q(
        `SELECT lingkaran_id = $2 AS dari_l, status, diputus_pada IS NOT NULL AS putus FROM undangan_grup
          WHERE akun_id = $1 ORDER BY grup_id`,
        [b.akunId, lid],
      ),
    ).toEqual([
      { dari_l: true, status: "DIBATALKAN", putus: true },
      { dari_l: true, status: "DITERIMA", putus: true },
      { dari_l: false, status: "TERKIRIM", putus: false },
    ]);
    expect(await q(`SELECT status FROM undangan_grup WHERE akun_id = $1`, [c.akunId])).toEqual([
      { status: "TERKIRIM" },
    ]);
    const d = await minta(host, "GET", `/api/lingkaran/${lid}`);
    expect(d.json["jumlahAnggota"]).toBe(1);
    expect(d.json["anggota"]).toEqual([{ samaran: "K***" }]);
    expect(d.body).not.toContain(b.akunId);
    // Keluar lagi / akun DITOLAK keluar → 404.
    expect((await minta(b, "POST", `/api/lingkaran/${lid}/keluar`, {})).status).toBe(404);
  });

  it("LB-I-15: pemilik keluar → pewaris AKTIF dengan disetujui_pada terawal (beku dilewati); baris pewaris dihapus; nama bawaan ikut pemilik baru", async () => {
    const host = await akunHttp("Laras");
    const beku = await akunHttp("Mega");
    const b = await akunHttp("Nadia");
    const c = await akunHttp("Oscar");
    const { id: lid } = await simpanHttp(host, [beku, b, c]);
    for (const s of [beku, b, c]) expect((await setuju(s, lid)).status).toBe(200);
    await q(`UPDATE akun SET status = 'DIBEKUKAN', dibekukan_alasan = 'uji' WHERE id = $1`, [
      beku.akunId,
    ]);
    const r = await minta(host, "POST", `/api/lingkaran/${lid}/keluar`, {});
    expect(r.json).toEqual({ keluar: true, pemilikDipindah: true, lingkaranDihapus: false });
    expect(await q(`SELECT pemilik_akun_id FROM lingkaran WHERE id = $1`, [lid])).toEqual([
      { pemilik_akun_id: b.akunId },
    ]);
    expect(
      (
        await q(`SELECT akun_id FROM anggota_lingkaran WHERE lingkaran_id = $1 ORDER BY akun_id`, [
          lid,
        ])
      ).map((x) => x["akun_id"]),
    ).toEqual([beku.akunId, c.akunId].sort());
    const d = await minta(b, "GET", `/api/lingkaran/${lid}`);
    expect(d.json["peranSaya"]).toBe("PEMILIK");
    expect(d.json["nama"]).toBe("Lingkaran N***");
    // Pemilik lama masih peserta grup sumber yang berhasil → hanya tampilan calon (LB-04: bisa ditawari lagi).
    expect((await minta(host, "GET", `/api/lingkaran/${lid}`)).json["peranSaya"]).toBe("CALON");
    const au = await q(
      `SELECT data FROM log_audit WHERE ref_id = $1 AND jenis = 'LINGKARAN_PEMILIK_PINDAH'`,
      [lid],
    );
    expect(au).toEqual([{ data: { sebab: "PEMILIK_KELUAR" } }]);
  });

  it("LB-I-16: pemilik keluar tanpa anggota / semua anggota beku → lingkaran dihapus; grup_lingkaran.lingkaran_id NULL", async () => {
    const host = await akunHttp("Pandu");
    const { grup, id: lid } = await simpanHttp(host);
    expect((await minta(host, "POST", `/api/lingkaran/${lid}/keluar`, {})).json).toEqual({
      keluar: true,
      pemilikDipindah: false,
      lingkaranDihapus: true,
    });
    expect(await angka(`SELECT count(*)::int AS n FROM lingkaran WHERE id = $1`, [lid])).toBe(0);
    expect(
      await q(`SELECT lingkaran_id FROM grup_lingkaran WHERE grup_id = $1`, [grup.id]),
    ).toEqual([{ lingkaran_id: null }]);

    const host2 = await akunHttp("Qila");
    const beku = await akunHttp("Raka");
    const { id: l2 } = await simpanHttp(host2, [beku]);
    expect((await setuju(beku, l2)).status).toBe(200);
    await q(`UPDATE akun SET status = 'DIBEKUKAN', dibekukan_alasan = 'uji' WHERE id = $1`, [
      beku.akunId,
    ]);
    expect(
      (await minta(host2, "POST", `/api/lingkaran/${l2}/keluar`, {})).json["lingkaranDihapus"],
    ).toBe(true);
    expect(
      await angka(`SELECT count(*)::int AS n FROM anggota_lingkaran WHERE lingkaran_id = $1`, [l2]),
    ).toBe(0);
  });

  it('LB-I-51 + H-B03: calon (tawaran) melihat tampilan calon; akun beku: GET & keluar boleh, "Ya"/PATCH 403 AKUN_DIBEKUKAN', async () => {
    const host = await akunHttp("Sinta");
    const b = await akunHttp("Taufik");
    const c = await akunHttp("Ulfa");
    const { id: lid } = await simpanHttp(host, [b, c]);
    const d = await minta(c, "GET", `/api/lingkaran/${lid}`);
    expect(d.json).toEqual({
      id: lid,
      nama: "Lingkaran S***",
      peranSaya: "CALON",
      pemilik: { samaran: "S***" },
      jumlahAnggota: 0,
    });
    expect((await setuju(b, lid)).status).toBe(200);
    expect((await minta(c, "GET", `/api/lingkaran/${lid}`)).json["jumlahAnggota"]).toBe(1);
    expect((await minta(c, "GET", `/api/lingkaran/${lid}`)).json).not.toHaveProperty("anggota");
    await q(
      `UPDATE akun SET status = 'DIBEKUKAN', dibekukan_alasan = 'uji' WHERE id = ANY($1::uuid[])`,
      [[b.akunId, c.akunId, host.akunId]],
    );
    expect((await minta(b, "GET", `/api/lingkaran/${lid}`)).status).toBe(200);
    expect((await minta(b, "GET", "/api/lingkaran")).status).toBe(200);
    const yaBeku = await setuju(c, lid);
    expect(yaBeku.status).toBe(403);
    expect(yaBeku.json["kode"]).toBe("AKUN_DIBEKUKAN");
    const patch = await minta(host, "PATCH", `/api/lingkaran/${lid}`, { nama: "Baru" });
    expect(patch.status).toBe(403);
    expect(patch.json["kode"]).toBe("AKUN_DIBEKUKAN");
    // Pemilik beku: tetap pemilik, detail menyebut alasan.
    expect((await minta(host, "GET", `/api/lingkaran/${lid}`)).json["alasanTidakBisa"]).toBe(
      "AKUN_DIBEKUKAN",
    );
    // Beku tetap boleh keluar (hak penarikan persetujuan).
    expect((await minta(b, "POST", `/api/lingkaran/${lid}/keluar`, {})).status).toBe(200);
    // Calon beku: tawaran tidak berlaku → 404.
    expect((await minta(c, "GET", `/api/lingkaran/${lid}`)).status).toBe(404);
  });

  it("LB-I-42 + detail: anggota bukan pemilik PATCH → 403 BUKAN_PEMILIK; pemilik PATCH nama & null (bawaan); detail penuh tanpa id akun", async () => {
    const host = await akunHttp("Vira");
    const b = await akunHttp("Wawan");
    const { id: lid } = await simpanHttp(host, [b]);
    expect((await setuju(b, lid)).status).toBe(200);
    const r = await minta(b, "PATCH", `/api/lingkaran/${lid}`, { nama: "Punyaku" });
    expect(r.status).toBe(403);
    expect(r.json["kode"]).toBe("BUKAN_PEMILIK");
    const ok = await minta(host, "PATCH", `/api/lingkaran/${lid}`, { nama: "Gang Melati" });
    expect(lingkaranDari(ok)["nama"]).toBe("Gang Melati");
    expect(
      (await minta(host, "PATCH", `/api/lingkaran/${lid}`, { nama: "x".repeat(41) })).status,
    ).toBe(422);
    const nul = await minta(host, "PATCH", `/api/lingkaran/${lid}`, { nama: null });
    expect(lingkaranDari(nul)["nama"]).toBe("Lingkaran V***");
    const d = await minta(b, "GET", `/api/lingkaran/${lid}`);
    expect(d.json).toEqual({
      id: lid,
      nama: "Lingkaran V***",
      peranSaya: "ANGGOTA",
      pemilik: { samaran: "V***" },
      anggota: [{ samaran: "W***" }],
      jumlahAnggota: 1,
      bisaBelanjaLagi: false,
      alasanTidakBisa: "BUKAN_PEMILIK",
    });
    const dp = await minta(host, "GET", `/api/lingkaran/${lid}`);
    // T-075b: "Belanja Bareng lagi" tersedia untuk pemilik AKTIF dengan ≥ 1 anggota & env terisi.
    expect(dp.json["bisaBelanjaLagi"]).toBe(true);
    expect(dp.json["alasanTidakBisa"]).toBeUndefined();
    const daftar = await minta(host, "GET", "/api/lingkaran");
    expect(daftar.json["dimiliki"]).toEqual([
      {
        id: lid,
        nama: "Lingkaran V***",
        samaranPemilik: "V***",
        jumlahAnggota: 1,
        peranSaya: "PEMILIK",
      },
    ]);
  });

  // ============ Keamanan HTTP ============

  it("LB-I-49: body ketat — akunId / pemilikAkunId / status / lingkaranId di body → 400", async () => {
    const host = await akunHttp("Yani");
    const b = await akunHttp("Zulfa");
    const { grup, id: lid } = await simpanHttp(host, [b]);
    for (const extra of [
      { akunId: host.akunId },
      { pemilikAkunId: b.akunId },
      { status: "SETUJU" },
      { lingkaranId: lid },
    ]) {
      expect(
        (
          await minta(b, "POST", `/api/lingkaran/${lid}/persetujuan`, {
            setuju: true,
            sumber: "PENGATURAN",
            ...extra,
          })
        ).status,
      ).toBe(400);
      expect((await minta(b, "POST", `/api/lingkaran/${lid}/keluar`, extra)).status).toBe(400);
      expect(
        (await minta(host, "PATCH", `/api/lingkaran/${lid}`, { nama: "X", ...extra })).status,
      ).toBe(400);
      expect((await minta(host, "POST", `/api/grup/${grup.kode}/lingkaran`, extra)).status).toBe(
        400,
      );
    }
    expect(
      (
        await minta(b, "POST", `/api/lingkaran/${lid}/persetujuan`, {
          setuju: true,
          sumber: "LAIN",
        })
      ).status,
    ).toBe(400);
    expect(
      await angka(`SELECT count(*)::int AS n FROM anggota_lingkaran WHERE lingkaran_id = $1`, [
        lid,
      ]),
    ).toBe(0);
  });

  it("LB-I-50: CSRF & asal mutasi — tanpa token / token salah / Origin asing / Sec-Fetch-Site cross-site → 403; bukan JSON → 415; tanpa sesi → 401", async () => {
    const host = await akunHttp("Agus");
    const b = await akunHttp("Bela");
    const { id: lid } = await simpanHttp(host, [b]);
    const url = `/api/lingkaran/${lid}/persetujuan`;
    const body = { setuju: true, sumber: "PENGATURAN" };
    const tanpaToken = await app.inject({
      method: "POST",
      url,
      headers: { "content-type": "application/json", cookie: b.cookie },
      payload: body,
    });
    expect(tanpaToken.statusCode).toBe(403);
    expect(tanpaToken.json<{ kode: string }>().kode).toBe("CSRF_TIDAK_VALID");
    const salah = await minta({ ...b, csrf: "token-salah" }, "POST", url, body);
    expect(salah.status).toBe(403);
    expect(salah.json["kode"]).toBe("CSRF_TIDAK_VALID");
    const origin = await minta(b, "POST", url, body, { origin: "https://jahat.contoh" });
    expect(origin.status).toBe(403);
    expect(origin.json["kode"]).toBe("ORIGIN_DITOLAK");
    const situs = await minta(b, "POST", url, body, { "sec-fetch-site": "cross-site" });
    expect(situs.status).toBe(403);
    const teks = await app.inject({
      method: "POST",
      url,
      headers: { "content-type": "text/plain", cookie: b.cookie, "x-csrf-token": b.csrf },
      payload: JSON.stringify(body),
    });
    expect(teks.statusCode).toBe(415);
    expect((await minta(null, "POST", url, body)).status).toBe(401);
    expect((await minta(null, "GET", "/api/lingkaran")).status).toBe(401);
    expect(
      await angka(`SELECT count(*)::int AS n FROM anggota_lingkaran WHERE lingkaran_id = $1`, [
        lid,
      ]),
    ).toBe(0);
    // Origin sama dengan Host lolos.
    expect(
      (await minta(b, "POST", url, body, { origin: "https://nekat.contoh", host: "nekat.contoh" }))
        .status,
    ).toBe(200);
  });

  it("LB-I-45: 404 enumerasi id lingkaran menghabiskan ember yang SAMA dengan :kode grup → 429 di keduanya", async () => {
    const a2 = buatAppUji({ batasGrup: { enumerasiPerAkunPerMenit: 3 } });
    const s = await akunHttp("Cici");
    expect((await minta(s, "GET", "/api/grup/ZZ9ZZ9", undefined, {}, a2)).status).toBe(404);
    expect((await minta(s, "GET", "/api/grup/ZZ9ZZ8", undefined, {}, a2)).status).toBe(404);
    expect(
      (await minta(s, "GET", `/api/lingkaran/${randomUUID()}`, undefined, {}, a2)).status,
    ).toBe(404);
    const l = await minta(s, "GET", `/api/lingkaran/${randomUUID()}`, undefined, {}, a2);
    expect(l.status).toBe(429);
    expect(l.header["retry-after"]).toBeDefined();
    expect((await minta(s, "GET", "/api/grup/ZZ9ZZ7", undefined, {}, a2)).status).toBe(429);
    // Rute tanpa id tetap jalan.
    expect((await minta(s, "GET", "/api/lingkaran", undefined, {}, a2)).status).toBe(200);
    await a2.close();
  });

  // ============ Hapus akun (trigger + anonimkan_akun) ============

  it("LB-I-32 (H-B02): anonimkan_akun(anggota) → baris anggota (SETUJU & DITOLAK) & undangan terhapus di transaksi yang sama", async () => {
    const pemilik = await akunDb("Pemilik");
    const x = await akunDb("Xena");
    const l1 = await lingkaranDb(pemilik, [x]);
    const l2 = await lingkaranDb(pemilik, [], [x]);
    const g = await buatGrup([pemilik], "AKTIF");
    await q(`INSERT INTO undangan_grup (grup_id, akun_id, lingkaran_id) VALUES ($1, $2, $3)`, [
      g.id,
      x,
      l1,
    ]);
    const k = await db.$client.connect();
    try {
      await k.query("BEGIN");
      await hapusAkun(x, k);
      // Di dalam transaksi yang sama sudah bersih.
      expect(
        (await k.query(`SELECT count(*)::int AS n FROM anggota_lingkaran WHERE akun_id = $1`, [x]))
          .rows[0],
      ).toEqual({ n: 0 });
      expect(
        (await k.query(`SELECT count(*)::int AS n FROM undangan_grup WHERE akun_id = $1`, [x]))
          .rows[0],
      ).toEqual({ n: 0 });
      await k.query("COMMIT");
    } finally {
      k.release();
    }
    expect(await q(`SELECT status FROM akun WHERE id = $1`, [x])).toEqual([{ status: "DIHAPUS" }]);
    expect(
      await angka(`SELECT count(*)::int AS n FROM lingkaran WHERE id = ANY($1::uuid[])`, [
        [l1, l2],
      ]),
    ).toBe(2);
  });

  it("LB-I-33 (H-B05): anonimkan_akun(pemilik) → pindah ke pewaris AKTIF terawal / lingkaran dihapus; log_audit SISTEM tanpa id akun", async () => {
    const p = await akunDb("Pemilik");
    const beku = await akunDb("Beku");
    const w = await akunDb("Waris");
    const w2 = await akunDb("Waris Dua");
    const lPindah = await lingkaranDb(p, [beku, w, w2]);
    const lHapus = await lingkaranDb(p);
    await q(`UPDATE lingkaran SET nama = 'Arisan Bu Pemilik' WHERE id = $1`, [lPindah]);
    await q(`UPDATE akun SET status = 'DIBEKUKAN', dibekukan_alasan = 'uji' WHERE id = $1`, [beku]);
    const auSebelum = await angka(`SELECT COALESCE(max(id), 0)::int AS n FROM log_audit`);
    await hapusAkun(p);
    // O2: nama bebas pemilik lama dikosongkan saat pindah karena hapus akun (nama bawaan dari pemilik baru).
    expect(await q(`SELECT pemilik_akun_id, nama FROM lingkaran WHERE id = $1`, [lPindah])).toEqual(
      [{ pemilik_akun_id: w, nama: null }],
    );
    expect(
      await angka(
        `SELECT count(*)::int AS n FROM anggota_lingkaran WHERE lingkaran_id = $1 AND akun_id = $2`,
        [lPindah, w],
      ),
    ).toBe(0);
    expect(await angka(`SELECT count(*)::int AS n FROM lingkaran WHERE id = $1`, [lHapus])).toBe(0);
    // O1: satu baris hitungan per hapus akun, TANPA ref lingkaran (tidak menautkan akun ke lingkarannya).
    expect(
      await q(
        `SELECT ref_id FROM log_audit WHERE ref_jenis = 'lingkaran' AND ref_id = ANY($1::text[])`,
        [[lPindah, lHapus]],
      ),
    ).toEqual([]);
    const au = await q(
      `SELECT jenis, aktor, ref_jenis, ref_id, data FROM log_audit WHERE id > $1 AND jenis LIKE 'LINGKARAN%'`,
      [auSebelum],
    );
    expect(au).toEqual([
      {
        jenis: "LINGKARAN_AKUN_DIHAPUS",
        aktor: "SISTEM",
        ref_jenis: null,
        ref_id: null,
        data: { pemilikPindah: 1, lingkaranDihapus: 1 },
      },
    ]);
    for (const a of [p, beku, w, w2]) expect(JSON.stringify(au)).not.toContain(a);
    expect(await referensiDihapus()).toBe(0);
  });

  it('LB-I-52 (vi) deterministik: hapus akun X sudah meng-UPDATE akun (belum commit) → "Tidak" X (dari tanpa baris / dari SETUJU) menunggu akun X, lalu 404; tidak ada baris DITOLAK untuk akun DIHAPUS', async () => {
    for (const dariSetuju of [false, true]) {
      const y = await akunDb("Ypsi");
      const x = await akunDb("Xeno");
      const l = await lingkaranDb(y, dariSetuju ? [x] : []);
      if (!dariSetuju) {
        const g = await buatGrup([y, x]);
        await q(
          `INSERT INTO grup_lingkaran (grup_id, lingkaran_id, asal) VALUES ($1, $2, 'SIMPAN')`,
          [g.id, l],
        );
      }
      const k = await db.$client.connect();
      try {
        await k.query("BEGIN");
        await hapusAkun(x, k);
        const tidak = buatRepoLingkaran(db)
          .persetujuan({
            akunId: x,
            lingkaranId: l,
            setuju: false,
            sumber: "HALAMAN_GRUP",
            batas: BATAS_LONGGAR,
            sekarang: new Date(),
          })
          .then(
            () => "OK",
            (e: unknown) => (e instanceof GalatLingkaran ? e.kode : "LAIN"),
          );
        await tungguAdaYangMenungguKunci();
        await k.query("COMMIT");
        expect(await tidak, `dariSetuju=${String(dariSetuju)}`).toBe("LINGKARAN_TIDAK_DITEMUKAN");
      } finally {
        k.release();
      }
      expect(
        await angka(`SELECT count(*)::int AS n FROM anggota_lingkaran WHERE akun_id = $1`, [x]),
      ).toBe(0);
    }
    expect(await referensiDihapus()).toBe(0);
  }, 60_000);

  it("LB-I-34: trigger gagal (simulasi) → hapus akun ikut rollback; status akun tetap", async () => {
    const p = await akunDb("Pemilik");
    const x = await akunDb("Xavi");
    await lingkaranDb(p, [x]);
    await q(`CREATE OR REPLACE FUNCTION uji_tolak_hapus_anggota() RETURNS trigger
      LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
      AS $$ BEGIN RAISE EXCEPTION 'simulasi gagal' USING ERRCODE = 'check_violation'; END $$`);
    await q(
      `CREATE TRIGGER uji_tolak BEFORE DELETE ON anggota_lingkaran FOR EACH ROW EXECUTE FUNCTION uji_tolak_hapus_anggota()`,
    );
    try {
      await expect(hapusAkun(x)).rejects.toThrow(/simulasi gagal/);
    } finally {
      await q(`DROP TRIGGER uji_tolak ON anggota_lingkaran`);
      await q(`DROP FUNCTION uji_tolak_hapus_anggota()`);
    }
    expect(await q(`SELECT status, nama_panggilan FROM akun WHERE id = $1`, [x])).toEqual([
      { status: "AKTIF", nama_panggilan: "Xavi" },
    ]);
    expect(
      await angka(`SELECT count(*)::int AS n FROM anggota_lingkaran WHERE akun_id = $1`, [x]),
    ).toBe(1);
  });

  it("LB-I-36 (H-B14) urutan 1: anonimkan_akun(pewaris) sudah meng-UPDATE akun (belum commit); pemilik keluar menunggu akun pewaris, membaca ulang, lalu memilih kandidat berikutnya", async () => {
    const p = await akunDb("Pemilik");
    const w = await akunDb("Waris");
    const w2 = await akunDb("Waris Dua");
    const lid = await lingkaranDb(p, [w, w2]);
    const k = await db.$client.connect();
    try {
      await k.query("BEGIN");
      await hapusAkun(w, k);
      const repo = buatRepoLingkaran(db);
      const keluar = repo.keluar({ akunId: p, lingkaranId: lid, sekarang: new Date() });
      await tungguAdaYangMenungguKunci();
      await k.query("COMMIT");
      expect(await keluar).toEqual({
        keluar: true,
        pemilikDipindah: true,
        lingkaranDihapus: false,
      });
    } finally {
      k.release();
    }
    expect(await q(`SELECT pemilik_akun_id FROM lingkaran WHERE id = $1`, [lid])).toEqual([
      { pemilik_akun_id: w2 },
    ]);
    expect(await referensiDihapus()).toBe(0);
  }, 60_000);

  it("LB-I-36 (H-B14) urutan 2: pemilik keluar lebih dulu memegang akun pewaris FOR SHARE; anonimkan_akun(pewaris) menunggu lalu trigger menghapus lingkaran (tanpa kandidat lain); tanpa 40P01", async () => {
    const p = await akunDb("Pemilik");
    const w = await akunDb("Waris");
    const lid = await lingkaranDb(p, [w]);
    const k = await db.$client.connect();
    const tahan: { hapus?: Promise<void> } = {};
    try {
      const repo = buatRepoLingkaran(db, {
        penghalang: {
          pewarisTerkunci: async () => {
            tahan.hapus = hapusAkun(w, k);
            await tungguAdaYangMenungguKunci();
          },
        },
      } satisfies OpsiRepoLingkaran);
      expect(await repo.keluar({ akunId: p, lingkaranId: lid, sekarang: new Date() })).toEqual({
        keluar: true,
        pemilikDipindah: true,
        lingkaranDihapus: false,
      });
      await tahan.hapus;
    } finally {
      k.release();
    }
    expect(await angka(`SELECT count(*)::int AS n FROM lingkaran WHERE id = $1`, [lid])).toBe(0);
    expect(await referensiDihapus()).toBe(0);
  }, 60_000);

  it("LB-I-37: pemilik baru dihapus saat lingkaran M sedang dipindahkan kepadanya → anonimkan_akun menunggu, lalu trigger memindahkan M ke anggota AKTIF berikutnya; tanpa deadlock", async () => {
    const p = await akunDb("Pemilik");
    const w = await akunDb("Waris");
    const w2 = await akunDb("Waris Dua");
    const lid = await lingkaranDb(p, [w, w2]);
    const k = await db.$client.connect();
    const tahan: { hapus?: Promise<void> } = {};
    try {
      const repo = buatRepoLingkaran(db, {
        penghalang: {
          pewarisTerkunci: async (akun) => {
            if (akun !== w || tahan.hapus) return;
            tahan.hapus = hapusAkun(w, k);
            await tungguAdaYangMenungguKunci();
          },
        },
      });
      expect(
        (await repo.keluar({ akunId: p, lingkaranId: lid, sekarang: new Date() })).pemilikDipindah,
      ).toBe(true);
      await tahan.hapus;
    } finally {
      k.release();
    }
    expect(await q(`SELECT pemilik_akun_id FROM lingkaran WHERE id = $1`, [lid])).toEqual([
      { pemilik_akun_id: w2 },
    ]);
    expect(
      await q(`SELECT jenis, aktor FROM log_audit WHERE ref_id = $1 ORDER BY id`, [lid]),
    ).toEqual([{ jenis: "LINGKARAN_PEMILIK_PINDAH", aktor: "PENGGUNA" }]);
    expect(await referensiDihapus()).toBe(0);
  }, 60_000);

  /** Jalankan dua aksi paralel dengan jeda acak kecil (penghalang longgar); kumpulkan SQLSTATE galat pg. */
  async function paralel(aksi: (() => Promise<unknown>)[], kodePg: string[]): Promise<void> {
    await Promise.all(
      aksi.map(async (f) => {
        await new Promise((r) => setTimeout(r, Math.floor(Math.random() * 3)));
        try {
          await f();
        } catch (e) {
          if (e instanceof GalatLingkaran) return;
          let x: unknown = e;
          for (let i = 0; i < 4 && typeof x === "object" && x !== null; i++) {
            const c = (x as { code?: unknown }).code;
            if (typeof c === "string") {
              kodePg.push(c);
              return;
            }
            x = (x as { cause?: unknown }).cause;
          }
          throw e;
        }
      }),
    );
  }

  it(`LB-I-52: anonimkan_akun(X) paralel berulang (${String(PUTARAN)}×7) dengan "Ya" X, X keluar, pemilik keluar (X pewaris), X pemilik keluar, X pemilik ganti nama, "Tidak" X dari tanpa baris & dari SETUJU → 0 kejadian 40P01, keadaan akhir konsisten`, async () => {
    const repo: RepoLingkaran = buatRepoLingkaran(db);
    const kodePg: string[] = [];
    const s = () => new Date();
    for (let i = 0; i < PUTARAN; i++) {
      // (i) "Ya" X ke lingkaran Y (jalur Pengaturan: X punya baris DITOLAK).
      {
        const y = await akunDb("Ypsi");
        const x = await akunDb("Xeno");
        const l = await lingkaranDb(y, [], [x]);
        await paralel(
          [
            () =>
              repo.persetujuan({
                akunId: x,
                lingkaranId: l,
                setuju: true,
                sumber: "PENGATURAN",
                batas: BATAS_LONGGAR,
                sekarang: s(),
              }),
            () => hapusAkun(x),
          ],
          kodePg,
        );
      }
      // (ii) X keluar dari lingkaran Y.
      {
        const y = await akunDb("Ypsi");
        const x = await akunDb("Xeno");
        const l = await lingkaranDb(y, [x]);
        await paralel(
          [() => repo.keluar({ akunId: x, lingkaranId: l, sekarang: s() }), () => hapusAkun(x)],
          kodePg,
        );
      }
      // (iii) Pemilik Y keluar dengan X sebagai pewaris (anggota lain Z sebagai cadangan).
      {
        const y = await akunDb("Ypsi");
        const x = await akunDb("Xeno");
        const z = await akunDb("Zeta");
        const l = await lingkaranDb(y, [x, z]);
        await paralel(
          [() => repo.keluar({ akunId: y, lingkaranId: l, sekarang: s() }), () => hapusAkun(x)],
          kodePg,
        );
        const [akhir] = await q(`SELECT pemilik_akun_id FROM lingkaran WHERE id = $1`, [l]);
        expect(akhir?.["pemilik_akun_id"]).toBe(z);
      }
      // (iv) X sebagai pemilik keluar, sambil X dihapus.
      {
        const x = await akunDb("Xeno");
        const z = await akunDb("Zeta");
        const l = await lingkaranDb(x, [z]);
        await paralel(
          [() => repo.keluar({ akunId: x, lingkaranId: l, sekarang: s() }), () => hapusAkun(x)],
          kodePg,
        );
        expect(await q(`SELECT pemilik_akun_id FROM lingkaran WHERE id = $1`, [l])).toEqual([
          { pemilik_akun_id: z },
        ]);
      }
      // (vi) "Tidak" X dari TIDAK ADA baris (tawaran berlaku) dan dari SETUJU, sambil X dihapus (putaran 1,
      //      CWE-362): baris DITOLAK tidak boleh bertahan untuk akun DIHAPUS.
      for (const dariSetuju of [false, true]) {
        const y = await akunDb("Ypsi");
        const x = await akunDb("Xeno");
        const l = await lingkaranDb(y, dariSetuju ? [x] : []);
        if (!dariSetuju) {
          const g = await buatGrup([y, x]);
          await q(
            `INSERT INTO grup_lingkaran (grup_id, lingkaran_id, asal) VALUES ($1, $2, 'SIMPAN')`,
            [g.id, l],
          );
        }
        await paralel(
          [
            () =>
              repo.persetujuan({
                akunId: x,
                lingkaranId: l,
                setuju: false,
                sumber: "HALAMAN_GRUP",
                batas: BATAS_LONGGAR,
                sekarang: s(),
              }),
            () => hapusAkun(x),
          ],
          kodePg,
        );
        expect(
          await angka(`SELECT count(*)::int AS n FROM anggota_lingkaran WHERE akun_id = $1`, [x]),
        ).toBe(0);
      }
      // (v) X sebagai pemilik mengganti nama (lingkaran → akun X FOR SHARE) sambil X dihapus: tanpa langkah (a)
      //     `anonimkan_akun` (akun X → lingkaran) jalur ini membentuk siklus.
      {
        const x = await akunDb("Xeno");
        const l = await lingkaranDb(x);
        await paralel(
          [
            () => repo.ubahNama({ akunId: x, lingkaranId: l, nama: "Nama Baru" }),
            () => hapusAkun(x),
          ],
          kodePg,
        );
        expect(await angka(`SELECT count(*)::int AS n FROM lingkaran WHERE id = $1`, [l])).toBe(0);
      }
      expect(await referensiDihapus()).toBe(0);
    }
    expect(kodePg.filter((k) => k === "40P01")).toEqual([]);
    expect(kodePg).toEqual([]);
  }, 300_000);

  it(`LB-I-53 (N1): dua hapus akun paralel saling terkait (A pemilik L1 + anggota L2, B pemilik L2 + anggota L1), ${String(PUTARAN)} putaran → 0 kejadian 40P01; L1/L2 dihapus atau pindah ke anggota AKTIF lain`, async () => {
    const kodePg: string[] = [];
    for (let i = 0; i < PUTARAN; i++) {
      const A = await akunDb("Alfa");
      const B = await akunDb("Beta");
      const c = await akunDb("Cadangan");
      const l1 = await lingkaranDb(A, i % 2 === 0 ? [B, c] : [B]);
      const l2 = await lingkaranDb(B, [A]);
      await paralel([() => hapusAkun(A), () => hapusAkun(B)], kodePg);
      const sisa = await q(`SELECT id, pemilik_akun_id FROM lingkaran WHERE id = ANY($1::uuid[])`, [
        [l1, l2],
      ]);
      expect(sisa).toEqual(i % 2 === 0 ? [{ id: l1, pemilik_akun_id: c }] : []);
      expect(
        await angka(
          `SELECT count(*)::int AS n FROM anggota_lingkaran WHERE akun_id = ANY($1::uuid[])`,
          [[A, B]],
        ),
      ).toBe(0);
    }
    expect(kodePg).toEqual([]);
    expect(await referensiDihapus()).toBe(0);
  }, 300_000);

  // ============ Flag, log, privasi respons ============

  it("LB-I-40 (H-B12): flag mati → semua rute 404 FITUR_NONAKTIF; data tetap; trigger hapus akun tetap jalan", async () => {
    const host = await akunHttp("Dodi");
    const b = await akunHttp("Erni");
    const { grup, id: lid } = await simpanHttp(host, [b]);
    expect((await setuju(b, lid)).status).toBe(200);
    for (const nilai of ["false", null, '"true"']) {
      if (nilai === null) await q(`DELETE FROM konfigurasi WHERE kunci = 'fitur.lingkaran'`);
      else
        await q(
          `INSERT INTO konfigurasi (kunci, nilai) VALUES ('fitur.lingkaran', $1::jsonb)
           ON CONFLICT (kunci) DO UPDATE SET nilai = EXCLUDED.nilai`,
          [nilai],
        );
      const kasus: [Method, string, unknown][] = [
        ["GET", "/api/lingkaran", undefined],
        ["GET", "/api/lingkaran/tawaran", undefined],
        ["GET", `/api/lingkaran/${lid}`, undefined],
        ["POST", `/api/grup/${grup.kode}/lingkaran`, {}],
        ["PATCH", `/api/lingkaran/${lid}`, { nama: "X" }],
        ["POST", `/api/lingkaran/${lid}/persetujuan`, { setuju: false, sumber: "PENGATURAN" }],
        ["POST", `/api/lingkaran/${lid}/keluar`, {}],
      ];
      for (const [m, u, body] of kasus) {
        const r = await minta(host, m, u, body);
        expect(r.status, `${String(nilai)} ${m} ${u}`).toBe(404);
        expect(r.json["kode"]).toBe("FITUR_NONAKTIF");
      }
    }
    expect(
      await angka(`SELECT count(*)::int AS n FROM anggota_lingkaran WHERE lingkaran_id = $1`, [
        lid,
      ]),
    ).toBe(1);
    await hapusAkun(b.akunId);
    expect(
      await angka(`SELECT count(*)::int AS n FROM anggota_lingkaran WHERE lingkaran_id = $1`, [
        lid,
      ]),
    ).toBe(0);
    await q(`UPDATE konfigurasi SET nilai = 'true' WHERE kunci = 'fitur.lingkaran'`);
    expect((await minta(host, "GET", "/api/lingkaran")).status).toBe(200);
  });

  it("LB-I-41: log aplikasi tidak pernah memuat akunId bersama lingkaranId di baris yang sama; tanpa nama lingkaran / nomor HP", async () => {
    // Hasilkan log persetujuan & keluar dengan nama khusus.
    const host = await akunHttp("Fani");
    const b = await akunHttp("Gani");
    const { id: lid } = await simpanHttp(host, [b], "Arisan Kenanga");
    await setuju(b, lid);
    await setuju(b, lid, false);
    await minta(host, "POST", `/api/lingkaran/${lid}/keluar`, {});
    expect(logBaris.some((x) => x.includes("lingkaran: persetujuan"))).toBe(true);
    expect(logBaris.some((x) => x.includes("lingkaran: keluar"))).toBe(true);
    const akun = [...akunDikenal];
    const lingkaran = [...lingkaranDikenal];
    const salah = logBaris.filter(
      (x) => akun.some((a) => x.includes(a)) && lingkaran.some((l) => x.includes(l)),
    );
    expect(salah).toEqual([]);
    expect(logBaris.filter((x) => x.includes("Arisan Kenanga") || x.includes("+6281377"))).toEqual(
      [],
    );
    // URL akses disamarkan: id lingkaran tidak muncul di log akses.
    expect(
      logBaris.filter((x) => x.includes('"url"') && lingkaran.some((l) => x.includes(l))),
    ).toEqual([]);
    // log_audit lingkaran tanpa id akun.
    const au = await q(
      `SELECT data::text AS d, aktor FROM log_audit WHERE ref_jenis = 'lingkaran'`,
    );
    for (const r of au) for (const a of akun) expect(String(r["d"])).not.toContain(a);
  }, 60_000);

  it("LB-I-43: respons rute lingkaran tidak memuat id akun, nomor HP, alamat, atau isi keranjang", () => {
    expect(responsLingkaran.length).toBeGreaterThan(50);
    const akun = [...akunDikenal];
    const bocor = responsLingkaran.filter(
      (b) => akun.some((a) => b.includes(a)) || /\+62\d|alamat|keranjang|nomorHp/i.test(b),
    );
    expect(bocor).toEqual([]);
  });

  it('LB-I-13 (F-23 berubah): Kebijakan Privasi wajib setuju ulang yang baru berlaku → "Ya" 403 BELUM_SETUJU_SK', async () => {
    const host = await akunHttp("Hesti");
    const b = await akunHttp("Imam");
    const { id: lid } = await simpanHttp(host, [b]);
    await q(
      `INSERT INTO dokumen_legal (jenis, versi, hash_isi, berlaku_mulai, wajib_setuju_ulang)
       VALUES ('KEBIJAKAN_PRIVASI', 'kp-3', $1, now() - interval '1 minute', true)`,
      [randomBytes(32)],
    );
    const r = await setuju(b, lid);
    expect(r.status).toBe(403);
    expect(r.json["kode"]).toBe("BELUM_SETUJU_SK");
  });
});
