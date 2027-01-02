// T-044 / API-G12 (M10): tes akses lintas akun SISTEMATIS untuk SEMUA rute di INVENTARIS_RUTE, di atas
// PostgreSQL NYATA dengan app yang dirangkai seperti server.ts (sesi login OTP T-016 sungguhan, sesi admin
// kata sandi + TOTP sungguhan, izin dari tabel peran_izin).
//   - PEMBELI / PEMBELI_ID / PEMBELI_KAPABILITAS: tanpa sesi → 401; cookie admin → 401.
//   - PEMBELI_ID: akun B memakai id/kode milik A → 404 yang IDENTIK (status + body) dengan id yang tidak
//     ada; data A tidak berubah; A sendiri (kontrol positif) tidak mendapat 404.
//   - PEMBELI: respons B tidak memuat id milik A. Id milik A di BODY (alamat) ditolak.
//   - ADMIN_SESI / ADMIN_IZIN: tanpa sesi → 401; cookie pembeli → 401; ADMIN_IZIN: admin yang memegang
//     SEMUA izin kecuali izin rute itu → 403 TANPA_IZIN; ADMIN_SESI: admin tanpa izin apa pun tetap lolos.
// Tabel permintaan per rute di bawah WAJIB mencakup setiap rute PEMBELI_ID di inventaris (dicek), jadi rute
// ber-id baru tanpa skenario lintas akun membuat tes gagal.
// T-078b (ADR-0002 K4, MG-I7): admin TERBATAS (`operasional_gudang`, cakupan gudang B): setiap rute GLOBAL → 403
// IDENTIK dengan tanpa izin walau SEMUA izin dipegang (TC-MG-018); IDOR lintas gudang untuk stok, pesanan,
// picking, pengiriman, kontak → 403 tanpa efek & tanpa log; setiap rute GUDANG WAJIB punya skenario lintas gudang
// di `LINTAS_GUDANG` (dicek), mis. GET /gudang hanya gudang cakupan (TC-MG-019).
// Jalan bila DATABASE_URL_TEST diisi. SEMUA DATA FIKTIF (harga/modal/tarif = angka uji, bukan angka NEKAT).
import { GatewayPalsu, LogGateway } from "@nekat/adapters";
import {
  buatAksiGrupAdmin,
  buatDb,
  buatPembacaSnapshotInventori,
  buatRepoAdminGrup,
  buatRepoAdminHarga,
  buatRepoAlamat,
  buatRepoPengaturanAkun,
  buatRepoAdminCod,
  buatRepoAdminKatalog,
  buatRepoAdminLaporan,
  buatRepoAdminOngkir,
  buatRepoAdminPengiriman,
  buatRepoKodeAmbil,
  buatRepoAdminPromo,
  buatRepoAuthAdmin,
  buatRepoCheckout,
  buatRepoCodPembeli,
  buatRepoGrup,
  buatRepoLingkaran,
  buatRepoPascaKirim,
  buatRepoPenyelesaianCod,
  buatRepoPesananIndividu,
  buatRepoImporProduk,
  buatRepoImporStok,
  buatRepoKatalog,
  buatRepoMasukPembeli,
  buatRepoBayarSaldo,
  buatRepoPembayaran,
  buatRepoPersetujuanLegal,
  buatRepoPratinjauOngkir,
  buatRepoPromoKatalog,
  buatRepoSaldo,
  buatRepoMintaBatalAnggota,
  buatRepoStatusPesanan,
  gantiPeranAdmin,
  hashIsiLegal,
  jalankanMigrasi,
  jalankanSeed,
  tutupDb,
  type Db,
  type DokumenLegalBerkas,
} from "@nekat/db";
import {
  KEBIJAKAN_OTP_BAWAAN,
  KONFIGURASI_HARGA_BAWAAN,
  LayananBayar,
  sumberJarakGarisLurus,
} from "@nekat/domain";
import type { KonfigLokasi } from "@nekat/shared";
import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it as itVitest } from "vitest";
import { buatAdminBaru } from "../admin/buat-admin.js";
import { COOKIE_PRA, COOKIE_SESI } from "../admin/http-util.js";
import { buatRahasiaTotp, kodeTotp, langkahTotp } from "../admin/kripto.js";
import { LayananAuthAdmin } from "../admin/layanan-auth.js";
import { KONFIG_UJI } from "../admin/palsu.test-util.js";
import { buatApp } from "../app.js";
import { LayananCheckout } from "../checkout/layanan.js";
import { LayananGrup } from "../grup/layanan.js";
import { LayananKatalog } from "../katalog/layanan.js";
import { LayananLegalPg } from "../legal/layanan.js";
import { buatAutentikasiPembeli, COOKIE_SESI_PEMBELI } from "../masuk/autentikasi.js";
import type { KonfigMasuk } from "../masuk/konfig.js";
import { LayananMasukPembeli } from "../masuk/layanan.js";
import { LayananOngkir } from "../ongkir/layanan.js";
import { buatPenyandiKodeAmbil } from "../kode-ambil/kripto.js";
import { LayananPesananIndividu } from "../pesanan-individu/layanan.js";
import { INVENTARIS_RUTE, type KelasRute } from "./inventaris-rute.test-util.js";

const URL_UJI = process.env["DATABASE_URL_TEST"];
const ORIGIN = "https://nekat.contoh";
const SCRYPT_UJI = { logN: 10, r: 8, p: 1 };
const SANDI = "kata-sandi-uji-akses-lintas";
const KUNCI_VERSI = "kunci-versi-uji-akses-" + "k".repeat(32);
/** Kode grup berformat sah yang tidak pernah dibuat (alfabet kode tanpa I/O/0/1). */
const KODE_TIDAK_ADA = "ZZ9ZZ9";

const LOKASI: KonfigLokasi = {
  versi: 1,
  uji: true,
  gudang: [{ kode: "g-akses", nama: "Gudang Uji Akses", jenis: "PUSAT", lat: -6.2, lng: 106.8 }],
  zona: [
    {
      kode: "z-akses",
      namaKelurahan: "Kelurahan Uji Akses",
      gudang: "g-akses",
      dropPoint: [
        { kode: "dp-akses", nama: "DP Uji Akses", lat: -6.2, lng: 106.8, radiusMeter: 2500 },
      ],
    },
  ],
};

const KONFIG_MASUK: KonfigMasuk = {
  kunciHp: new Map([[1, Buffer.alloc(32, 51)]]),
  kunciHpVersi: 1,
  kunciKode: Buffer.alloc(32, 52),
  kunciKodeVersi: 1,
  kunciSesi: Buffer.alloc(32, 53),
  kebijakan: {
    ...KEBIJAKAN_OTP_BAWAAN,
    maksKirimPerIpPerJam: 10_000,
    maksVerifikasiPerIpPerMenit: 10_000,
  },
  sesiHari: 30,
  sesiIdleHari: 14,
  originDiizinkan: [],
};

function cookieDari(setCookie: string | string[] | undefined, nama: string): string {
  const daftar = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  for (const c of daftar) {
    const m = new RegExp(`^${nama}=([^;]*)`).exec(c);
    if (m?.[1]) return m[1];
  }
  return "";
}

const TOKEN_DEV = "token-dev-akses-lintas-akun-uji-0123456789";

interface SesiPembeli {
  readonly cookie: string;
  readonly csrf: string;
  readonly akunId: string;
}
interface Jawab {
  readonly status: number;
  readonly body: string;
  readonly json: unknown;
}
type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/** Id milik akun A yang dipakai B dalam serangan lintas akun. */
interface MilikA {
  readonly kodeTerbuka: string; // grup A belum terbit (A host, keranjang terisi)
  readonly kodeTerbit: string; // grup A sudah terbit tagihan
  readonly sj: string; // satuan jual yang ada di keranjang A
  readonly tagihanId: string;
  readonly pesertaId: string; // id pesanan A (peserta grup terbit)
  readonly alamatId: string;
  readonly pesananIndividuId: string; // T-051: invoice pesanan individu A
  readonly lingkaranId: string; // T-075a: lingkaran milik A (dari grup terbit A)
  readonly undanganId: string; // T-075b: undangan milik A (untuk grup terbit yang A ikuti)
}

/**
 * Permintaan per rute PEMBELI_ID. `ctx` = id milik A, atau id yang tidak ada (pembanding 404).
 * `kontrolA` = status yang diharapkan bila A sendiri mengirim permintaan yang sama. Rute yang merusak
 * fixture memakai `kontrolSekali`: dijalankan A di grup SEKALI PAKAI miliknya (TC-G12-13), urut sesuai
 * `urutan` agar langkah berikutnya tetap bermakna.
 */
interface SpekIdor {
  readonly minta: (ctx: MilikA) => { url: string; payload?: Record<string, unknown> };
  readonly kontrolA: number | null;
  readonly kontrolSekali?: { readonly urutan: number; readonly status: number };
}

const BUKAN_ID: MilikA = {
  kodeTerbuka: KODE_TIDAK_ADA,
  kodeTerbit: KODE_TIDAK_ADA,
  sj: "0190f1a2-0000-7000-8000-00000000a0a0",
  tagihanId: "0190f1a2-0000-7000-8000-00000000a0a1",
  pesertaId: "0190f1a2-0000-7000-8000-00000000a0a2",
  alamatId: "0190f1a2-0000-7000-8000-00000000a0a3",
  pesananIndividuId: "0190f1a2-0000-7000-8000-00000000a0a4",
  lingkaranId: "0190f1a2-0000-7000-8000-00000000a0a5",
  undanganId: "0190f1a2-0000-7000-8000-00000000a0a6",
};

const IDOR: Readonly<Record<string, SpekIdor>> = {
  "POST /api/tagihan/:id/bayar": {
    minta: (c) => ({ url: `/api/tagihan/${c.tagihanId}/bayar`, payload: { metode: "QRIS" } }),
    kontrolA: 200,
  },
  "GET /api/tagihan/:id/pembayaran": {
    minta: (c) => ({ url: `/api/tagihan/${c.tagihanId}/pembayaran` }),
    kontrolA: 200,
  },
  // T-065: pemilik tanpa pembayaran LUNAS_TERLAMBAT → 409 BAYAR_SALDO_TIDAK_TERSEDIA; akun lain → 404.
  "POST /api/tagihan/:id/bayar-saldo": {
    minta: (c) => ({
      url: `/api/tagihan/${c.tagihanId}/bayar-saldo`,
      payload: { jumlahDisetujuiRp: 1 },
    }),
    kontrolA: 409,
  },
  "GET /api/pesanan/:id": { minta: (c) => ({ url: `/api/pesanan/${c.pesertaId}` }), kontrolA: 200 },
  // T-067: grup A tidak dipindah slot → A sendiri 409 BATAL_TIDAK_DIPINDAH_SLOT (lolos lapis akses, ditolak
  // aturan domain, tanpa efek).
  "POST /api/pesanan/:id/minta-batal": {
    minta: (c) => ({ url: `/api/pesanan/${c.pesertaId}/minta-batal`, payload: {} }),
    kontrolA: 409,
  },
  "GET /api/pesanan-individu/:id": {
    minta: (c) => ({ url: `/api/pesanan-individu/${c.pesananIndividuId}` }),
    kontrolA: 200,
  },
  // T-062: kode ambil hanya untuk pemilik paket (paket belum ada → 200 tanpa kode untuk A).
  "GET /api/pesanan/:id/kode-ambil": {
    minta: (c) => ({ url: `/api/pesanan/${c.pesertaId}/kode-ambil` }),
    kontrolA: 200,
  },
  "GET /api/pesanan-individu/:id/kode-ambil": {
    minta: (c) => ({ url: `/api/pesanan-individu/${c.pesananIndividuId}/kode-ambil` }),
    kontrolA: 200,
  },
  "PUT /api/grup/:kode/keranjang/:satuanJualId": {
    minta: (c) => ({ url: `/api/grup/${c.kodeTerbuka}/keranjang/${c.sj}`, payload: { qty: 7 } }),
    // Kontrol A memakai qty yang sama dengan isi keranjang sekarang (lihat tes), bukan 7.
    kontrolA: null,
    kontrolSekali: { urutan: 1, status: 200 },
  },
  "DELETE /api/grup/:kode/keranjang/:satuanJualId": {
    minta: (c) => ({ url: `/api/grup/${c.kodeTerbuka}/keranjang/${c.sj}` }),
    kontrolA: null,
    kontrolSekali: { urutan: 4, status: 200 },
  },
  "POST /api/grup/:kode/keluar": {
    minta: (c) => ({ url: `/api/grup/${c.kodeTerbuka}/keluar` }),
    kontrolA: null,
    kontrolSekali: { urutan: 5, status: 200 },
  },
  "POST /api/grup/:kode/pindah-slot": {
    // O-09 (T-068). Kontrol A: slot tujuan yang tidak ada → 422 (A host, grup ada); B → 404 identik.
    minta: (c) => ({
      url: `/api/grup/${c.kodeTerbuka}/pindah-slot`,
      payload: { slotKirimId: "0190f1a2-0000-7000-8000-00000000a0af" },
    }),
    kontrolA: 422,
  },
  "GET /api/grup/:kode/checkout": {
    minta: (c) => ({ url: `/api/grup/${c.kodeTerbuka}/checkout` }),
    kontrolA: 200,
  },
  "PUT /api/grup/:kode/tujuan": {
    minta: (c) => ({
      url: `/api/grup/${c.kodeTerbuka}/tujuan`,
      payload: { tujuan: { jenis: "DROP_POINT", dropPointKode: "dp-akses" } },
    }),
    kontrolA: 204,
  },
  "PUT /api/grup/:kode/siap": {
    minta: (c) => ({ url: `/api/grup/${c.kodeTerbuka}/siap`, payload: { siap: false } }),
    kontrolA: null,
    kontrolSekali: { urutan: 2, status: 204 },
  },
  "POST /api/grup/:kode/tagihan": {
    minta: (c) => ({
      url: `/api/grup/${c.kodeTerbuka}/tagihan`,
      payload: { caraBayar: "SENDIRI", pakaiSaldo: false },
    }),
    kontrolA: null,
    // Grup 1 akun → 409 KURANG_AKUN: lolos lapis akses, ditolak aturan domain.
    kontrolSekali: { urutan: 3, status: 409 },
  },
  "PUT /api/grup/:kode/pilihan-gagal": {
    // T-069: pilihan K-11 belum dibuka J-04 → A (anggota) 409 PILIHAN_GAGAL_TIDAK_TERSEDIA; B → 404 identik.
    minta: (c) => ({
      url: `/api/grup/${c.kodeTerbuka}/pilihan-gagal`,
      payload: { pilihan: "LANJUT_SATUAN" },
    }),
    kontrolA: 409,
  },
  // T-075a: grup A sudah terbit (belum berhasil) → A sendiri 409 GRUP_BELUM_BERHASIL; B (bukan peserta) → 404
  // identik dengan kode yang tidak ada.
  "POST /api/grup/:kode/lingkaran": {
    minta: (c) => ({ url: `/api/grup/${c.kodeTerbit}/lingkaran`, payload: {} }),
    kontrolA: 409,
  },
  "GET /api/lingkaran/:id": {
    minta: (c) => ({ url: `/api/lingkaran/${c.lingkaranId}` }),
    kontrolA: 200,
  },
  "PATCH /api/lingkaran/:id": {
    minta: (c) => ({ url: `/api/lingkaran/${c.lingkaranId}`, payload: { nama: null } }),
    kontrolA: 200,
  },
  // Pemilik "Ya" ke lingkarannya sendiri → 409 PEMILIK_TIDAK_BISA_GABUNG (lolos lapis akses, tanpa efek).
  "POST /api/lingkaran/:id/persetujuan": {
    minta: (c) => ({
      url: `/api/lingkaran/${c.lingkaranId}/persetujuan`,
      payload: { setuju: true, sumber: "PENGATURAN" },
    }),
    kontrolA: 409,
  },
  "POST /api/lingkaran/:id/keluar": {
    minta: (c) => ({ url: `/api/lingkaran/${c.lingkaranId}/keluar`, payload: {} }),
    kontrolA: null,
    kontrolSekali: { urutan: 7, status: 200 },
  },
  // T-075b: pemilik tanpa anggota → 409 LINGKARAN_KOSONG (lolos lapis akses, tanpa efek).
  "POST /api/lingkaran/:id/belanja-lagi": {
    minta: (c) => ({
      url: `/api/lingkaran/${c.lingkaranId}/belanja-lagi`,
      payload: { tujuan: { jenis: "DROP_POINT", dropPointKode: "dp-akses" } },
    }),
    kontrolA: 409,
  },
  // T-075b: undangan A untuk grup yang A sudah ikuti → 409 UNDANGAN_SUDAH_DITERIMA (lolos lapis akses, tanpa efek).
  "POST /api/undangan/:id/tolak": {
    minta: (c) => ({ url: `/api/undangan/${c.undanganId}/tolak`, payload: {} }),
    kontrolA: 409,
  },
  // T-052a: kontrol A memakai alamat SEKALI PAKAI miliknya (alamat fixture A tetap utuh).
  "DELETE /api/alamat/:id": {
    minta: (c) => ({ url: `/api/alamat/${c.alamatId}` }),
    kontrolA: null,
    kontrolSekali: { urutan: 6, status: 204 },
  },
};

/**
 * `it` berkas ini = `it` vitest + afterEach yang MENUNGGU badan tes sebelumnya benar-benar selesai. Vitest tidak
 * membatalkan badan tes yang melewati batas waktu: tanpa penantian ini permintaan HTTP sisanya tetap berjalan dan
 * efeknya (log_admin, stok) bocor ke tes berikutnya (T-090: TC-MG-018c habis waktu 5 dtk → TC-MG-018 melihat
 * log_admin 2 → 4). Tes berat (banyak skenario HTTP berurutan) tetap WAJIB memberi batas waktu eksplisit.
 */
let badanTesTerakhir: Promise<unknown> = Promise.resolve();
const it = (nama: string, badan: () => unknown, batasMs?: number): void => {
  itVitest(
    nama,
    () => {
      const hasil = badan();
      badanTesTerakhir = Promise.resolve(hasil);
      return hasil;
    },
    batasMs,
  );
};

describe.skipIf(!URL_UJI)("T-044 API-G12 akses lintas akun semua rute (PostgreSQL nyata)", () => {
  let db: Db;
  const namaDb = `nekat_uji_akses_${randomBytes(4).toString("hex")}`;
  let app: ReturnType<typeof buatApp>;
  let gw: LogGateway;
  let jamAdmin = new Date();
  let nomorKe = 0;
  const id: Record<string, string> = {};
  const v = (k: string) => id[k] ?? "";
  const q = async (s: string, p: unknown[] = []) =>
    (await db.$client.query<Record<string, unknown>>(s, p)).rows;
  const satu = async (s: string, p: unknown[] = []) => String((await q(s, p))[0]?.["id"]);

  afterEach(async () => {
    await badanTesTerakhir.catch(() => undefined);
  }, 60_000);

  let A: SesiPembeli;
  let B: SesiPembeli;
  let milikA: MilikA;
  let kodeB = "";
  const rahasiaOwner = buatRahasiaTotp();
  const rahasiaRbac = buatRahasiaTotp();
  let adminRbac: Record<string, string> = {};
  // T-078b: admin operasional_gudang (cakupan gudang B saja) + owner (SEMUA).
  const rahasiaOps = buatRahasiaTotp();
  const penyandiAdmin = buatPenyandiKodeAmbil(randomBytes(32));
  let adminOps: Record<string, string> = {};
  let adminOwner: Record<string, string> = {};

  // ---------- Pembantu HTTP ----------

  const minta = async (
    sesi: { cookie: string; csrf?: string } | null,
    method: Method,
    url: string,
    payload?: Record<string, unknown>,
  ): Promise<Jawab> => {
    const r = await app.inject({
      method,
      url,
      headers: {
        ...(payload !== undefined ? { "content-type": "application/json" } : {}),
        ...(sesi ? { cookie: sesi.cookie } : {}),
        ...(sesi?.csrf ? { "x-csrf-token": sesi.csrf } : {}),
      },
      ...(payload !== undefined ? { payload } : {}),
    });
    let json: unknown;
    try {
      json = r.body === "" ? null : JSON.parse(r.body);
    } catch {
      json = null;
    }
    return { status: r.statusCode, body: r.body, json };
  };

  async function masukPembeli(nama: string): Promise<SesiPembeli> {
    const nomor = `+62812880${String(++nomorKe).padStart(5, "0")}`;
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
    const token = cookieDari(r.headers["set-cookie"], COOKIE_SESI_PEMBELI);
    const [a] = await q("SELECT id FROM akun WHERE nomor_hp_e164 = $1", [nomor]);
    const akunId = String(a?.["id"]);
    await q(`UPDATE akun SET nama_panggilan = $2 WHERE id = $1`, [akunId, nama]);
    // Gerbang S&K grup (T-017): setujui versi berlaku.
    await q(
      `INSERT INTO persetujuan_legal (akun_id, dokumen_legal_id, disetujui_pada, kanal)
       SELECT $1, id, now(), 'PWA' FROM dokumen_legal`,
      [akunId],
    );
    return {
      cookie: `${COOKIE_SESI_PEMBELI}=${token}`,
      csrf: r.json<{ csrfToken: string }>().csrfToken,
      akunId,
    };
  }

  async function masukAdmin(hp: string, rahasia: Buffer): Promise<Record<string, string>> {
    jamAdmin = new Date(jamAdmin.getTime() + 31_000);
    const r1 = await app.inject({
      method: "POST",
      url: "/api/admin/masuk",
      headers: { origin: ORIGIN },
      payload: { nomorHp: hp, kataSandi: SANDI },
    });
    expect(r1.statusCode).toBe(200);
    const pra = cookieDari(r1.headers["set-cookie"], COOKIE_PRA);
    const r2 = await app.inject({
      method: "POST",
      url: "/api/admin/masuk/totp",
      headers: {
        cookie: `${COOKIE_PRA}=${pra}`,
        "x-csrf-token": r1.json<{ csrfToken: string }>().csrfToken,
        origin: ORIGIN,
      },
      payload: { kode: kodeTotp(rahasia, langkahTotp(jamAdmin)) },
    });
    expect(r2.statusCode).toBe(200);
    return {
      cookie: `${COOKIE_SESI}=${cookieDari(r2.headers["set-cookie"], COOKIE_SESI)}`,
      "x-csrf-token": r2.json<{ csrfToken: string }>().csrfToken,
      origin: ORIGIN,
    };
  }

  /** Path inventaris → URL konkret dengan id acak (rute admin: id tidak perlu ada, ditolak sebelum handler). */
  const isiParam = (path: string) =>
    path
      .replace(/:kode\b/g, "MOTOR")
      .replace(/:jenis\b/g, "syarat-ketentuan")
      .replace(/:[A-Za-z]+/g, () => randomUUID());

  const mintaAdmin = (h: Record<string, string> | null, method: Method, url: string) =>
    app.inject({
      method,
      url,
      headers: {
        origin: ORIGIN,
        ...(method === "GET" ? {} : { "content-type": "application/json" }),
        ...(h ?? {}),
      },
      ...(method === "GET" ? {} : { payload: {} }),
    });

  /** Jejak data milik A yang tidak boleh berubah oleh permintaan B. */
  const jejakA = async () =>
    JSON.stringify(
      await q(
        `SELECT
           (SELECT json_agg(json_build_object('sj', ik.satuan_jual_id, 'qty', ik.qty) ORDER BY ik.satuan_jual_id)
              FROM item_keranjang ik JOIN keranjang k ON k.id = ik.keranjang_id WHERE k.akun_id = $1) AS item,
           (SELECT json_agg(json_build_object('id', p.id, 'status', p.status, 'cara', p.cara_kirim,
                    'dp', p.drop_point_id, 'alamat', p.alamat_id) ORDER BY p.id)
              FROM peserta_grup p WHERE p.akun_id = $1) AS peserta,
           (SELECT json_agg(json_build_object('id', k.id, 'siap', k.siap_pada, 'status', k.status) ORDER BY k.id)
              FROM keranjang k WHERE k.akun_id = $1) AS keranjang,
           (SELECT json_agg(json_build_object('id', g.id, 'status', g.status, 'terbit', g.tagihan_diterbitkan_pada,
                    'host', g.host_akun_id) ORDER BY g.id)
              FROM grup g WHERE g.id IN (SELECT grup_id FROM peserta_grup WHERE akun_id = $1)) AS grup,
           (SELECT json_agg(json_build_object('id', i.id, 'status', i.status) ORDER BY i.id)
              FROM invoice i WHERE i.pembayar_akun_id = $1) AS invoice,
           (SELECT count(*) FROM pembayaran pb JOIN invoice i ON i.id = pb.invoice_id
              WHERE i.pembayar_akun_id = $1) AS pembayaran,
           (SELECT json_agg(json_build_object('id', a.id, 'hapus', a.dihapus_pada) ORDER BY a.id)
              FROM alamat a WHERE a.akun_id = $1) AS alamat,
           (SELECT json_agg(json_build_object('id', l.id, 'nama', l.nama) ORDER BY l.id)
              FROM lingkaran l WHERE l.pemilik_akun_id = $1) AS lingkaran,
           (SELECT count(*) FROM anggota_lingkaran al JOIN lingkaran l ON l.id = al.lingkaran_id
              WHERE l.pemilik_akun_id = $1) AS anggota_lingkaran,
           (SELECT count(*) FROM peserta_grup WHERE grup_id IN
              (SELECT grup_id FROM peserta_grup WHERE akun_id = $1)) AS anggota`,
        [A.akunId],
      ),
    );

  beforeAll(async () => {
    const a = buatDb(URL_UJI ?? "");
    await a.$client.query(`CREATE DATABASE ${namaDb}`);
    await tutupDb(a);
    const u = new URL(URL_UJI ?? "");
    u.pathname = `/${namaDb}`;
    db = buatDb(u.toString());
    await jalankanMigrasi(db);
    await jalankanSeed(db);

    // ---- Lokasi, slot, produk, konfigurasi (fiktif) ----
    id["g"] = await satu(
      `INSERT INTO gudang (kode_konfig, nama, jenis) VALUES ('g-akses', 'Gudang Uji Akses', 'PUSAT') RETURNING id`,
    );
    id["zona"] = await satu(
      `INSERT INTO zona (kode_konfig, nama_kelurahan, gudang_id) VALUES ('z-akses', 'Kelurahan Uji Akses', $1) RETURNING id`,
      [v("g")],
    );
    id["dp"] = await satu(
      `INSERT INTO drop_point (kode_konfig, zona_id, gudang_id, nama, jam_ambil)
       VALUES ('dp-akses', $1, $2, 'DP Uji Akses', '08.00–17.00') RETURNING id`,
      [v("zona"), v("g")],
    );
    await q(`UPDATE zona SET drop_point_pusat_id = $1, aktif = true WHERE id = $2`, [
      v("dp"),
      v("zona"),
    ]);
    for (const [k, mulai] of [
      ["slotA", "09:00"],
      ["slotTerbit", "10:00"],
      ["slotB", "11:00"],
      ["slotSekali", "12:00"],
    ] as const) {
      id[k] = await satu(
        `INSERT INTO slot_kirim (zona_id, tanggal, mulai, selesai, cut_off_pada)
         VALUES ($1, '2099-01-02', $2, '23:00', '2099-01-01T00:00:00Z') RETURNING id`,
        [v("zona"), mulai],
      );
    }
    const p = await satu(
      `INSERT INTO produk (kategori_id, nama, bebas_ppn) SELECT id, 'Produk Uji Akses', true FROM kategori WHERE kode = 'gula' RETURNING id`,
    );
    const sku = await satu(
      `INSERT INTO sku (produk_id, kode_sku, satuan_dasar) VALUES ($1, 'AKS-1', 'pcs') RETURNING id`,
      [p],
    );
    id["sj"] = await satu(
      `INSERT INTO satuan_jual (sku_id, jenis, isi_satuan_dasar, berat_gram, tayang)
       VALUES ($1, 'PCS_1', 1, 500, true) RETURNING id`,
      [sku],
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
       VALUES ($1, $2, 100000, now(), now())`,
      [sku, v("g")],
    );
    const berkas: DokumenLegalBerkas[] = (["SYARAT_KETENTUAN", "KEBIJAKAN_PRIVASI"] as const).map(
      (jenis) => {
        const isi = `# ${jenis}\n\nTeks fiktif uji akses.`;
        return {
          jenis,
          versi: "uji-1",
          berkas: "x.md",
          berlakuMulai: new Date(Date.now() - 86_400_000),
          wajibSetujuUlang: true,
          draf: false,
          isi,
          hashIsi: hashIsiLegal(isi),
        };
      },
    );
    for (const b of berkas) {
      await q(
        `INSERT INTO dokumen_legal (jenis, versi, hash_isi, berlaku_mulai) VALUES ($1, $2, $3, $4)`,
        [b.jenis, b.versi, b.hashIsi, b.berlakuMulai],
      );
    }
    await q(`INSERT INTO konfigurasi (kunci, nilai) VALUES
      ('grup.minimum_belanja_rp', '5000'), ('invoice.ttl_menit', '60'),
      ('pembayaran.tenggang_detik', '0')`);
    await q(`UPDATE armada SET kapasitas_gram = 100000, aktif = true WHERE kode = 'MOTOR'`);
    await q(`INSERT INTO tarif_armada (armada_kode, tarif_dasar_rp, tarif_per_kg_rp, tarif_per_km_rp,
               sumber_adapter, berlaku_mulai) VALUES ('MOTOR', 5000, 1000, 2000, 'ADMIN', now() - interval '1 minute')`);

    // ---- Admin: owner (wajib pertama) + admin RBAC berperan uji yang izinnya diatur per tes ----
    const repoAuth = buatRepoAuthAdmin(db);
    for (const [hp, peran, rahasia] of [
      ["+6281300004401", "owner", rahasiaOwner],
      ["+6281300004402", "admin", rahasiaRbac],
    ] as const) {
      const dibuat = await buatAdminBaru(
        repoAuth,
        KONFIG_UJI,
        {
          nama: `Uji ${peran}`,
          nomorHpE164: hp,
          peran,
          kataSandi: SANDI,
          rahasiaTotp: rahasia,
          kodeKonfirmasi: kodeTotp(rahasia, langkahTotp(jamAdmin)),
        },
        { sekarang: jamAdmin, scrypt: SCRYPT_UJI },
      );
      id[`admin-${peran}`] = dibuat.id;
    }
    // T-078b: gudang B (tanpa zona aktif) + admin operasional_gudang bercakupan gudang B lewat jalur CLI.
    id["g2"] = await satu(
      `INSERT INTO gudang (kode_konfig, nama, jenis) VALUES ('g-akses-2', 'Gudang Uji Akses 2', 'CABANG') RETURNING id`,
    );
    await q(
      `INSERT INTO stok_lokasi (sku_id, gudang_id, tersedia, data_pada, disinkron_pada)
       VALUES ($1, $2, 50000, now(), now())`,
      [sku, v("g2")],
    );
    id["sku"] = sku;
    id["admin-ops"] = (
      await buatAdminBaru(
        repoAuth,
        KONFIG_UJI,
        {
          nama: "Uji Ops Gudang",
          nomorHpE164: "+6281300004403",
          peran: "admin",
          kataSandi: SANDI,
          rahasiaTotp: rahasiaOps,
          kodeKonfirmasi: kodeTotp(rahasiaOps, langkahTotp(jamAdmin)),
        },
        { sekarang: jamAdmin, scrypt: SCRYPT_UJI },
      )
    ).id;
    await gantiPeranAdmin(db, {
      adminId: v("admin-ops"),
      peran: ["operasional_gudang"],
      oleh: "uji",
      gudang: ["g-akses-2"],
    });
    await q(`INSERT INTO peran (kode, nama) VALUES ('uji_rbac', 'Uji RBAC')`);
    await q(`DELETE FROM admin_peran WHERE admin_id = $1`, [v("admin-admin")]);
    await q(`INSERT INTO admin_peran (admin_id, peran_kode) VALUES ($1, 'uji_rbac')`, [
      v("admin-admin"),
    ]);

    // ---- App dirangkai seperti server.ts ----
    gw = new LogGateway({ ttlKodeMs: 5 * 60_000 });
    const masuk = new LayananMasukPembeli({
      repo: buatRepoMasukPembeli(db),
      gateway: gw,
      konfig: KONFIG_MASUK,
    });
    const auth = { autentikasi: buatAutentikasiPembeli(masuk) };
    const katalog = new LayananKatalog({
      repo: buatRepoKatalog(db),
      snapshot: buatPembacaSnapshotInventori(db),
      sumber: "local",
      konfigurasiHarga: KONFIGURASI_HARGA_BAWAAN,
      maksUmurDataMenit: 15,
      cacheMs: 0,
    });
    const repoBayar = buatRepoPembayaran(db);
    // T-075b: layanan grup dengan repo lingkaran ("Belanja Bareng lagi" = jalur buat grup yang sama).
    const repoLingkaran = buatRepoLingkaran(db);
    const layananGrup = new LayananGrup({
      repo: buatRepoGrup(db),
      katalog,
      lingkaran: repoLingkaran,
    });
    app = buatApp({
      logger: false,
      lokasi: LOKASI,
      katalog,
      // T-057: endpoint kode OTP dev ikut didaftarkan (rute opsional DEV_TOKEN tercakup TC-G12-24).
      masuk: {
        layanan: masuk,
        originDiizinkan: [],
        kodeDev: (nomor) => gw.ambilKodeTerakhir(nomor),
        tokenDev: TOKEN_DEV,
      },
      legal: new LayananLegalPg({ repo: buatRepoPersetujuanLegal(db), berkas }),
      saldo: { repo: buatRepoSaldo(db), ...auth },
      cod: { repo: buatRepoCodPembeli(db), ...auth },
      pesanan: {
        repo: buatRepoStatusPesanan(db),
        mintaBatal: buatRepoMintaBatalAnggota(db),
        ...auth,
      },
      kodeAmbil: {
        repo: buatRepoKodeAmbil(db, buatPenyandiKodeAmbil(randomBytes(32))),
        ...auth,
        batasPerAkunPerMenit: 10_000,
      },
      tagihan: {
        repoBaca: repoBayar,
        repoBayarSaldo: buatRepoBayarSaldo(db),
        layanan: new LayananBayar({
          repo: repoBayar,
          gateway: new GatewayPalsu({ kanalVa: ["BNI"] }),
          namaMerchant: "PT Uji Merchant",
        }),
        ...auth,
        batasBayarPerAkunPerMenit: 1_000,
      },
      grup: {
        layanan: layananGrup,
        ...auth,
        batas: {
          enumerasiPerAkunPerMenit: 10_000,
          enumerasiPerIpPerMenit: 10_000,
          permintaanPerAkunPerMenit: 10_000,
          permintaanPerIpPerMenit: 100_000,
          buatPerAkunPerJam: 10_000,
        },
      },
      ongkir: {
        layanan: new LayananOngkir({
          repo: buatRepoPratinjauOngkir(db),
          lokasi: LOKASI,
          jarak: sumberJarakGarisLurus,
        }),
        ...auth,
        batasPerAkunPerMenit: 10_000,
        batasPerIpPerMenit: 100_000,
      },
      checkout: {
        layanan: new LayananCheckout({
          repo: buatRepoCheckout(db, { sumberStok: "local", maksUmurDataMenit: 15 }),
          katalog,
          konfigurasiHarga: KONFIGURASI_HARGA_BAWAAN,
          lokasi: LOKASI,
          jarak: sumberJarakGarisLurus,
          kunciVersiHarga: KUNCI_VERSI,
          batasUsiaModalMenit: null,
          jedaUlangMs: 0,
        }),
        ...auth,
        batas: { permintaanPerAkunPerMenit: 10_000, terbitPerAkunPerMenit: 10_000 },
      },
      pesananIndividu: {
        layanan: new LayananPesananIndividu({
          repo: buatRepoPesananIndividu(db, { sumberStok: "local", maksUmurDataMenit: 15 }),
          katalog,
          konfigurasiHarga: KONFIGURASI_HARGA_BAWAAN,
          lokasi: LOKASI,
          jarak: sumberJarakGarisLurus,
          kunciVersiHarga: KUNCI_VERSI,
          batasUsiaModalMenit: null,
          jedaUlangMs: 0,
        }),
        ...auth,
        batas: { permintaanPerAkunPerMenit: 10_000, terbitPerAkunPerMenit: 10_000 },
      },
      alamat: {
        repo: buatRepoAlamat(db),
        ...auth,
        batas: { permintaanPerAkunPerMenit: 10_000, ubahPerAkunPerMenit: 10_000 },
      },
      akun: {
        repo: buatRepoPengaturanAkun(db),
        ...auth,
        batas: { permintaanPerAkunPerMenit: 10_000, ubahPerAkunPerMenit: 10_000 },
      },
      // T-075a: batas lingkaran = angka uji (bukan LB-02).
      lingkaran: {
        repo: repoLingkaran,
        batas: { maksAnggota: 50, maksPerAkun: 50, maksUlangPerSlot: 5 },
        originDiizinkan: [],
        layananGrup,
        ...auth,
      },
      admin: {
        auth: new LayananAuthAdmin({
          repo: repoAuth,
          konfig: KONFIG_UJI,
          sekarang: () => jamAdmin,
          scrypt: SCRYPT_UJI,
        }),
        katalog: buatRepoAdminKatalog(db),
        ongkir: buatRepoAdminOngkir(db),
        promo: buatRepoAdminPromo(db),
        grup: buatRepoAdminGrup(db),
        aksiGrup: buatAksiGrupAdmin(db),
        // T-080a: kode ambil aktif agar serah-kode lintas gudang sampai ke pemeriksaan cakupan repo.
        pengiriman: buatRepoAdminPengiriman(db, { kodeAmbil: penyandiAdmin }),
        kodeAmbilAktif: true,
        laporan: buatRepoAdminLaporan(db),
        cod: buatRepoAdminCod(db),
        codPesanan: buatRepoPenyelesaianCod(db),
        pascaKirim: buatRepoPascaKirim(db, { sumberInventori: "local" }),
        imporProduk: buatRepoImporProduk(db),
        imporStok: buatRepoImporStok(db),
        harga: buatRepoAdminHarga(db),
        konfigurasiHarga: KONFIGURASI_HARGA_BAWAAN,
        promoHarga: buatRepoPromoKatalog(db),
        sumberInventori: "local",
        originDiizinkan: KONFIG_UJI.originDiizinkan,
        batasMasukPerMenit: 1_000,
        batasUmumPerMenit: 100_000,
      },
    });

    // ---- Pembeli A, B, C, D ----
    A = await masukPembeli("Ayu");
    B = await masukPembeli("Bima");
    const C = await masukPembeli("Citra");
    const D = await masukPembeli("Dewi");
    const dp = { jenis: "DROP_POINT", dropPointKode: "dp-akses" };

    // Grup terbuka milik A (A host, 1 item).
    const g1 = await minta(A, "POST", "/api/grup", { slotKirimId: v("slotA"), tujuan: dp });
    expect(g1.status).toBe(201);
    const kodeTerbuka = (g1.json as { grup: { kode: string } }).grup.kode;
    expect(
      (await minta(A, "PUT", `/api/grup/${kodeTerbuka}/keranjang/${v("sj")}`, { qty: 2 })).status,
    ).toBe(200);

    // Grup A yang sudah terbit tagihan: A host + C + D, semua siap, mode SENDIRI.
    const g2 = await minta(A, "POST", "/api/grup", { slotKirimId: v("slotTerbit"), tujuan: dp });
    expect(g2.status).toBe(201);
    const kodeTerbit = (g2.json as { grup: { kode: string } }).grup.kode;
    for (const s of [C, D]) {
      expect(
        (await minta(s, "POST", `/api/grup/${kodeTerbit}/gabung`, { tujuan: dp })).status,
      ).toBe(200);
    }
    for (const s of [A, C, D]) {
      expect(
        (await minta(s, "PUT", `/api/grup/${kodeTerbit}/keranjang/${v("sj")}`, { qty: 2 })).status,
      ).toBe(200);
    }
    for (const s of [C, D]) {
      const pr = await minta(s, "GET", `/api/grup/${kodeTerbit}/checkout`);
      const total = (pr.json as { tagihanSaya: { totalRp: number } }).tagihanSaya.totalRp;
      expect(
        (
          await minta(s, "PUT", `/api/grup/${kodeTerbit}/siap`, {
            siap: true,
            totalDilihatRp: total,
          })
        ).status,
      ).toBe(204);
    }
    const terbit = await minta(A, "POST", `/api/grup/${kodeTerbit}/tagihan`, {
      caraBayar: "SENDIRI",
      pakaiSaldo: false,
    });
    expect(terbit.status).toBe(201);
    const [inv] = await q(
      `SELECT i.id, ip.peserta_id FROM invoice i JOIN invoice_peserta ip ON ip.invoice_id = i.id
        JOIN grup g ON g.id = i.grup_id WHERE g.kode_link = $1 AND i.pembayar_akun_id = $2`,
      [kodeTerbit, A.akunId],
    );
    const alamatId = await satu(
      `INSERT INTO alamat (akun_id, zona_id, label, alamat_teks, lat, lng)
       VALUES ($1, $2, 'Rumah', 'Jalan Fiktif A 1', -6.2010, 106.8010) RETURNING id`,
      [A.akunId, v("zona")],
    );
    // T-051: pesanan individu A (Beli sendiri, drop point, Xendit).
    const pi = await minta(A, "POST", "/api/pesanan-individu", {
      baris: [{ satuanJualId: v("sj"), qty: 1 }],
      tujuan: { jenis: "DROP_POINT", dropPointId: v("dp") },
      slotId: v("slotA"),
      metode: "XENDIT",
      pakaiSaldo: false,
      totalDilihatRp: 1200,
      kunciIdempotensi: "akses-individu-a-1",
    });
    expect(pi.status).toBe(201);
    // T-075a: lingkaran milik A dari grup terbitnya (disisipkan langsung; jalur simpan diuji lingkaran.int).
    await q(`INSERT INTO konfigurasi (kunci, nilai) VALUES ('fitur.lingkaran', 'true')`);
    const lingkaranId = await satu(
      `INSERT INTO lingkaran (pemilik_akun_id, zona_id, dibuat_dari_grup_id)
       SELECT $1, g.zona_id, g.id FROM grup g WHERE g.kode_link = $2 RETURNING id`,
      [A.akunId, kodeTerbit],
    );
    const undanganId = await satu(
      `INSERT INTO undangan_grup (grup_id, akun_id, lingkaran_id)
       SELECT g.id, $1, $3 FROM grup g WHERE g.kode_link = $2 RETURNING id`,
      [A.akunId, kodeTerbit, lingkaranId],
    );
    milikA = {
      lingkaranId,
      undanganId,
      kodeTerbuka,
      kodeTerbit,
      sj: v("sj"),
      tagihanId: String(inv?.["id"]),
      pesertaId: String(inv?.["peserta_id"]),
      alamatId,
      pesananIndividuId: (pi.json as { pesanan: { invoiceId: string } }).pesanan.invoiceId,
    };

    // B punya grup sendiri (untuk uji id milik A di body).
    const g3 = await minta(B, "POST", "/api/grup", { slotKirimId: v("slotB"), tujuan: dp });
    expect(g3.status).toBe(201);
    kodeB = (g3.json as { grup: { kode: string } }).grup.kode;
    expect(
      (await minta(B, "PUT", `/api/grup/${kodeB}/keranjang/${v("sj")}`, { qty: 1 })).status,
    ).toBe(200);

    adminRbac = await masukAdmin("+6281300004402", rahasiaRbac);
    adminOps = await masukAdmin("+6281300004403", rahasiaOps);
    adminOwner = await masukAdmin("+6281300004401", rahasiaOwner);
  }, 120_000);

  afterAll(async () => {
    await app.close();
    await tutupDb(db);
    const a = buatDb(URL_UJI ?? "");
    await a.$client.query(`DROP DATABASE IF EXISTS ${namaDb} WITH (FORCE)`);
    await tutupDb(a);
  });

  const rute = (f: (k: KelasRute) => boolean) =>
    Object.entries(INVENTARIS_RUTE)
      .filter(([, k]) => f(k))
      .map(([kunci]) => {
        const [method = "", path = ""] = kunci.split(" ");
        return { kunci, method: method as Method, path };
      });

  it("TC-G12-10: tabel skenario IDOR mencakup SETIAP rute PEMBELI_ID di inventaris", () => {
    const wajib = rute((k) => k.jenis === "PEMBELI_ID").map((r) => r.kunci);
    expect(Object.keys(IDOR).sort()).toEqual(wajib.sort());
  });

  it("TC-G12-11: semua rute pembeli tanpa sesi → 401; dengan cookie sesi admin → 401", async () => {
    const pembeli = rute(
      (k) => k.jenis === "PEMBELI" || k.jenis === "PEMBELI_ID" || k.jenis === "PEMBELI_KAPABILITAS",
    );
    expect(pembeli.length).toBeGreaterThan(15);
    const gagal: string[] = [];
    for (const r of pembeli) {
      const spek = IDOR[r.kunci];
      const { url, payload } = spek
        ? spek.minta(milikA)
        : {
            url: r.path.replace(":kode", milikA.kodeTerbuka),
            payload: r.method === "GET" ? undefined : {},
          };
      const urlFinal = r.kunci === "GET /api/grup/slot-kirim" ? `${url}?zona=z-akses` : url;
      const tanpa = await minta(null, r.method, urlFinal, payload);
      if (tanpa.status !== 401) gagal.push(`${r.kunci} tanpa sesi → ${String(tanpa.status)}`);
      const admin = await minta(
        { cookie: adminRbac["cookie"] ?? "", csrf: adminRbac["x-csrf-token"] ?? "" },
        r.method,
        urlFinal,
        payload,
      );
      if (admin.status !== 401) gagal.push(`${r.kunci} cookie admin → ${String(admin.status)}`);
    }
    expect(gagal).toEqual([]);
  });

  it("TC-G12-12 (M10, TC-PAY-24, TC-GO-46): B memakai id milik A → 404 identik dengan id tidak ada; data A tetap", async () => {
    const sebelum = await jejakA();
    const beda: string[] = [];
    for (const [kunci, spek] of Object.entries(IDOR)) {
      const method = kunci.split(" ")[0] as Method;
      const a = spek.minta(milikA);
      const n = spek.minta(BUKAN_ID);
      const serang = await minta(B, method, a.url, a.payload);
      const pembanding = await minta(B, method, n.url, n.payload);
      if (serang.status !== 404)
        beda.push(`${kunci}: milik A → ${String(serang.status)} ${serang.body}`);
      if (serang.status !== pembanding.status || serang.body !== pembanding.body) {
        beda.push(
          `${kunci}: tidak identik (A: ${String(serang.status)} ${serang.body} | tidak ada: ${String(pembanding.status)} ${pembanding.body})`,
        );
      }
    }
    expect(beda).toEqual([]);
    expect(await jejakA()).toBe(sebelum);
  });

  it("TC-G12-13: kontrol positif — A sendiri dengan permintaan yang sama tidak mendapat 404", async () => {
    const hasil: string[] = [];
    for (const [kunci, spek] of Object.entries(IDOR)) {
      if (spek.kontrolA === null) continue;
      const method = kunci.split(" ")[0] as Method;
      const a = spek.minta(milikA);
      const r = await minta(A, method, a.url, a.payload);
      if (r.status !== spek.kontrolA) hasil.push(`${kunci}: A → ${String(r.status)} ${r.body}`);
    }
    // Keranjang: A mengirim qty yang sama dengan isinya (tanpa mengubah fixture).
    const put = await minta(A, "PUT", `/api/grup/${milikA.kodeTerbuka}/keranjang/${milikA.sj}`, {
      qty: 2,
    });
    if (put.status !== 200) hasil.push(`PUT keranjang: A → ${String(put.status)}`);

    // Rute yang merusak fixture: A menjalankannya di grup sekali pakai miliknya sendiri.
    const g = await minta(A, "POST", "/api/grup", {
      slotKirimId: v("slotSekali"),
      tujuan: { jenis: "DROP_POINT", dropPointKode: "dp-akses" },
    });
    expect(g.status).toBe(201);
    const alamatSekali = await satu(
      `INSERT INTO alamat (akun_id, zona_id, alamat_teks, lat, lng)
       VALUES ($1, $2, 'Jalan Fiktif Sekali 2', -6.2011, 106.8011) RETURNING id`,
      [A.akunId, v("zona")],
    );
    const kodeSekali = (g.json as { grup: { kode: string } }).grup.kode;
    const lingkaranSekali = await satu(
      `INSERT INTO lingkaran (pemilik_akun_id, zona_id, dibuat_dari_grup_id)
       SELECT $1, g.zona_id, g.id FROM grup g WHERE g.kode_link = $2 RETURNING id`,
      [A.akunId, kodeSekali],
    );
    const sekali: MilikA = {
      ...milikA,
      kodeTerbuka: kodeSekali,
      alamatId: alamatSekali,
      lingkaranId: lingkaranSekali,
    };
    const urut = Object.entries(IDOR)
      .filter(([, x]) => x.kontrolSekali !== undefined)
      .sort(([, a], [, b]) => (a.kontrolSekali?.urutan ?? 0) - (b.kontrolSekali?.urutan ?? 0));
    for (const [kunci, spek] of urut) {
      const method = kunci.split(" ")[0] as Method;
      const a = spek.minta(sekali);
      const r = await minta(A, method, a.url, a.payload);
      if (r.status !== spek.kontrolSekali?.status) {
        hasil.push(`${kunci} (grup sekali pakai): A → ${String(r.status)} ${r.body}`);
      }
    }
    // Setiap rute PEMBELI_ID punya kontrol positif.
    for (const [kunci, spek] of Object.entries(IDOR)) {
      if (spek.kontrolA === null && spek.kontrolSekali === undefined)
        hasil.push(`${kunci}: tanpa kontrol`);
    }
    expect(hasil).toEqual([]);
  });

  it("TC-G12-14 (TC-GO-46, K-32): GET /api/grup/:kode oleh non-anggota hanya ringkasan, tanpa data peserta A", async () => {
    const r = await minta(B, "GET", `/api/grup/${milikA.kodeTerbuka}`);
    expect(r.status).toBe(200);
    const j = r.json as { jenis: string };
    expect(j.jenis).toBe("BUKAN_ANGGOTA");
    for (const rahasia of [A.akunId, "Ayu", milikA.alamatId]) expect(r.body).not.toContain(rahasia);
    expect(r.body).not.toMatch(/keranjang|peserta|qty/i);
  });

  it("TC-G12-15: rute daftar (pesanan, grup saya, saldo, persetujuan, saya) milik B tidak memuat id A", async () => {
    const rahasia = [
      A.akunId,
      milikA.kodeTerbuka,
      milikA.kodeTerbit,
      milikA.tagihanId,
      milikA.pesertaId,
      milikA.alamatId,
      milikA.pesananIndividuId,
      milikA.lingkaranId,
      milikA.undanganId,
    ];
    for (const url of [
      "/api/alamat",
      "/api/pesanan-individu",
      "/api/pesanan",
      "/api/grup/saya",
      "/api/saldo",
      "/api/persetujuan",
      "/api/saya",
      "/api/cod/saya",
      "/api/akun/pengaturan",
      "/api/akun/ringkasan-aturan",
      "/api/lingkaran",
      "/api/lingkaran/tawaran",
      "/api/undangan",
    ]) {
      const r = await minta(B, "GET", url);
      expect(r.status, url).toBe(200);
      for (const x of rahasia) expect(r.body, `${url} memuat ${x}`).not.toContain(x);
    }
    // Kontrol: daftar milik A memang memuat kode grupnya.
    expect((await minta(A, "GET", "/api/grup/saya")).body).toContain(milikA.kodeTerbuka);
  });

  it("TC-G12-17 (T-071, W-05/N-10): pengaturan akun hanya milik sesi — B mencabut opt-in / mematikan pengingat tidak mengubah A; akunId di body → 400; tercatat di log", async () => {
    const status = async (akunId: string) =>
      (
        await q(
          `SELECT (wa_optin_pada IS NOT NULL AND (wa_optin_dicabut_pada IS NULL
                   OR wa_optin_dicabut_pada < wa_optin_pada)) AS optin, pengingat_ajak
             FROM akun_notifikasi WHERE akun_id = $1`,
          [akunId],
        )
      )[0] ?? null;
    // A opt-in (seperti centang di layar OTP).
    await q(
      `INSERT INTO akun_notifikasi (akun_id, wa_optin_pada, wa_optin_sumber) VALUES ($1, now(), 'LOGIN_OTP')
       ON CONFLICT (akun_id) DO UPDATE SET wa_optin_pada = now(), wa_optin_sumber = 'LOGIN_OTP',
         wa_optin_dicabut_pada = NULL, pengingat_ajak = true`,
      [A.akunId],
    );
    const sebelumA = JSON.stringify(await status(A.akunId));
    expect(
      (await minta(B, "PUT", "/api/akun/pengaturan", { akunId: A.akunId, waOptin: false })).status,
    ).toBe(400);
    const r = await minta(B, "PUT", "/api/akun/pengaturan", {
      waOptin: false,
      pengingatAjak: false,
    });
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ waOptin: false, pengingatAjak: false });
    expect(JSON.stringify(await status(A.akunId))).toBe(sebelumA);
    expect((await minta(A, "GET", "/api/akun/pengaturan")).json).toEqual({
      waOptin: true,
      pengingatAjak: true,
    });
    // Tanpa CSRF → 403, tanpa efek.
    expect(
      (await minta({ cookie: A.cookie }, "PUT", "/api/akun/pengaturan", { waOptin: false })).status,
    ).toBe(403);
    expect(JSON.stringify(await status(A.akunId))).toBe(sebelumA);
    // A mencabut sendiri (W-05: hanya lewat Pengaturan) lalu opt-in ulang; idempoten tanpa log ganda.
    expect((await minta(A, "PUT", "/api/akun/pengaturan", { waOptin: false })).json).toEqual({
      waOptin: false,
      pengingatAjak: true,
    });
    expect((await minta(A, "PUT", "/api/akun/pengaturan", { waOptin: false })).status).toBe(200);
    const log = await q(
      `SELECT jenis, data->>'sumber' AS sumber FROM log_audit
        WHERE ref_jenis = 'akun' AND ref_id = $1 AND jenis IN ('WA_OPTIN', 'WA_OPTIN_DICABUT')
        ORDER BY id`,
      [A.akunId],
    );
    expect(log.filter((x) => x["jenis"] === "WA_OPTIN_DICABUT")).toEqual([
      { jenis: "WA_OPTIN_DICABUT", sumber: "PENGATURAN" },
    ]);
    expect((await minta(A, "PUT", "/api/akun/pengaturan", { waOptin: true })).json).toEqual({
      waOptin: true,
      pengingatAjak: true,
    });
    expect(
      (
        await q(`SELECT wa_optin_sumber AS s FROM akun_notifikasi WHERE akun_id = $1`, [A.akunId])
      )[0]?.["s"],
    ).toBe("PENGATURAN");
  });

  it("TC-G12-16b (T-051): id alamat milik A di body pesanan individu B → identik dengan id tidak ada; tanpa efek", async () => {
    const sebelum = await jejakA();
    const badan = (alamatId: string) => ({
      baris: [{ satuanJualId: v("sj"), qty: 1 }],
      tujuan: { jenis: "ALAMAT", alamatId },
    });
    for (const [url, tambahan] of [
      ["/api/pesanan-individu/pratinjau", {}],
      [
        "/api/pesanan-individu",
        {
          slotId: v("slotB"),
          metode: "XENDIT",
          pakaiSaldo: false,
          totalDilihatRp: 1200,
          kunciIdempotensi: "akses-individu-b-serang",
        },
      ],
    ] as const) {
      const serang = await minta(B, "POST", url, { ...badan(milikA.alamatId), ...tambahan });
      const tidakAda = await minta(B, "POST", url, { ...badan(BUKAN_ID.alamatId), ...tambahan });
      expect(serang.status, url).not.toBe(200);
      expect(serang.status, url).not.toBe(201);
      expect(serang.status, url).toBe(tidakAda.status);
      expect(serang.body, url).toBe(tidakAda.body);
    }
    expect(
      await q(`SELECT count(*)::int AS n FROM pesanan_individu WHERE akun_id = $1`, [B.akunId]),
    ).toEqual([{ n: 0 }]);
    expect(await jejakA()).toBe(sebelum);
  });

  it("TC-G12-16 (TC-OS-29, TC-GO-57): id alamat milik A di body B (tujuan grup B, pratinjau ongkir) ditolak, alamat A tidak terpakai", async () => {
    const sebelum = await jejakA();
    const tujuan = await minta(B, "PUT", `/api/grup/${kodeB}/tujuan`, {
      tujuan: { jenis: "ALAMAT", alamatId: milikA.alamatId },
    });
    expect([400, 403, 404, 409, 422]).toContain(tujuan.status);
    const tidakAda = await minta(B, "PUT", `/api/grup/${kodeB}/tujuan`, {
      tujuan: { jenis: "ALAMAT", alamatId: BUKAN_ID.alamatId },
    });
    expect(tujuan.status).toBe(tidakAda.status);
    expect(tujuan.body).toBe(tidakAda.body);
    const ongkir = await minta(B, "POST", "/api/ongkir/pratinjau", {
      tujuan: { jenis: "ALAMAT", alamatId: milikA.alamatId },
      zonaKode: "z-akses",
      keranjang: [{ satuanJualId: v("sj"), qty: 1 }],
    });
    const ongkirTidakAda = await minta(B, "POST", "/api/ongkir/pratinjau", {
      tujuan: { jenis: "ALAMAT", alamatId: BUKAN_ID.alamatId },
      zonaKode: "z-akses",
      keranjang: [{ satuanJualId: v("sj"), qty: 1 }],
    });
    expect(ongkir.status).not.toBe(200);
    expect(ongkir.status).toBe(ongkirTidakAda.status);
    expect(ongkir.body).toBe(ongkirTidakAda.body);
    const [pb] = await q(
      `SELECT cara_kirim, alamat_id FROM peserta_grup p JOIN grup g ON g.id = p.grup_id
      WHERE g.kode_link = $1 AND p.akun_id = $2`,
      [kodeB, B.akunId],
    );
    expect(pb?.["alamat_id"]).toBeNull();
    expect(await jejakA()).toBe(sebelum);
  });

  // ---------- T-078b cakupan gudang (MG-I7) ----------

  const BODI_TANPA_IZIN = JSON.stringify({
    kode: "TANPA_IZIN",
    pesan: "Peranmu tidak punya akses ke menu ini.",
  });
  const mintaJson = (
    h: Record<string, string>,
    method: Method,
    url: string,
    payload?: Record<string, unknown>,
  ) =>
    app.inject({
      method,
      url,
      headers: { ...h, ...(method === "GET" ? {} : { "content-type": "application/json" }) },
      ...(method === "GET" ? {} : { payload: payload ?? {} }),
    });
  const b64 = (teks: string) => Buffer.from(teks, "utf8").toString("base64");
  /** Jejak efek admin ops: log admin/audit miliknya + stok kedua gudang. */
  /** T-080a: slot + paket + daftar antar milik gudang A (`g`), dibuat di TC-MG-018c. */
  const kirimA = { slot: "", paket: "", daftar: "" };
  const jejakOps = async () =>
    JSON.stringify(
      await q(
        `SELECT (SELECT count(*) FROM log_admin WHERE admin_id = $1) AS log_admin,
                (SELECT count(*) FROM log_audit WHERE ref_id = $1::text AND jenis NOT IN
                   ('LOGIN_ADMIN_BERHASIL', 'ALERT_ADMIN_TANPA_CAKUPAN')) AS log_audit,
                (SELECT json_agg(json_build_object('g', gudang_id, 't', tersedia) ORDER BY gudang_id)
                   FROM stok_lokasi WHERE sku_id = $2) AS stok,
                -- T-080a putaran 1 (CB-6): TOTP tidak boleh tersentuh oleh permintaan di luar cakupan.
                (SELECT count(*) FROM log_audit WHERE jenis = 'TINDAKAN_TOTP_GAGAL') AS totp_gagal,
                (SELECT json_build_object('langkah', totp_langkah_terakhir, 'gagal', gagal_beruntun,
                                          'kunci', dikunci_sampai)
                   FROM admin WHERE id = $1) AS totp,
                (SELECT json_build_object('s', status, 'u', diubah_pada) FROM paket WHERE id = $3::uuid)
                  AS paket`,
        [v("admin-ops"), v("sku"), kirimA.paket === "" ? null : kirimA.paket],
      ),
    );
  /** Kontrol positif: admin ops sementara bercakupan A juga (cakupan dimuat ulang tiap permintaan). */
  const denganCakupanA = async (f: () => Promise<void>) => {
    await q(`INSERT INTO admin_gudang (admin_id, gudang_id, dibuat_oleh) VALUES ($1, $2, 'uji')`, [
      v("admin-ops"),
      v("g"),
    ]);
    try {
      await f();
    } finally {
      await q(`DELETE FROM admin_gudang WHERE admin_id = $1 AND gudang_id = $2`, [
        v("admin-ops"),
        v("g"),
      ]);
    }
  };
  /**
   * Aksi paket gudang A dari cakupan B → 404 IDENTIK dengan paket acak di slot yang sama & dengan admin SEMUA pada
   * paket acak; tanpa efek/log. Kontrol positif (cakupan A): bukan 404 (lolos cakupan; aturan domain boleh menolak).
   */
  const paketLintasGudang = async (
    aksi: string,
    badan: Record<string, unknown>,
    badanPositif: () => Record<string, unknown> = () => badan,
  ) => {
    const sebelum = await jejakOps();
    const url = (paket: string) =>
      `/api/admin/pengiriman/slot/${kirimA.slot}/paket/${paket}/${aksi}`;
    const luar = await mintaJson(adminOps, "POST", url(kirimA.paket), badan);
    const acak = await mintaJson(adminOps, "POST", url(randomUUID()), badan);
    const acakOwner = await mintaJson(adminOwner, "POST", url(randomUUID()), badan);
    expect([luar.statusCode, acak.statusCode, acakOwner.statusCode]).toEqual([404, 404, 404]);
    expect(luar.body).toBe(acak.body);
    expect(luar.body).toBe(acakOwner.body);
    expect(await jejakOps()).toBe(sebelum);
    await denganCakupanA(async () => {
      const ok = await mintaJson(adminOps, "POST", url(kirimA.paket), badanPositif());
      expect(ok.statusCode, `${aksi}: ${ok.body}`).not.toBe(404);
      expect(ok.statusCode).toBeLessThan(500);
    });
  };

  /**
   * Skenario lintas gudang WAJIB untuk setiap rute kelas GUDANG (TC-MG-018c memastikan tabel ini = daftar rute
   * GUDANG di inventaris). Rute yang dipindah ke GUDANG tanpa skenario di sini → tes gagal.
   */
  const LINTAS_GUDANG: Readonly<Record<string, () => Promise<void>>> = {
    // TC-MG-019: hanya gudang cakupan (+ aktif, jumlahZonaAktif); admin SEMUA melihat semua.
    "GET /api/admin/gudang": async () => {
      const t = await mintaJson(adminOps, "GET", "/api/admin/gudang");
      expect(t.statusCode).toBe(200);
      expect(t.json<{ gudang: unknown[] }>().gudang).toEqual([
        {
          id: v("g2"),
          kode: "g-akses-2",
          nama: "Gudang Uji Akses 2",
          aktif: true,
          jumlahZonaAktif: 0,
        },
      ]);
      const o = await mintaJson(adminOwner, "GET", "/api/admin/gudang");
      const semua = o.json<{ gudang: { kode: string; jumlahZonaAktif: number }[] }>().gudang;
      expect(semua.map((g) => g.kode).sort()).toEqual(["g-akses", "g-akses-2"]);
      expect(semua.find((g) => g.kode === "g-akses")?.jumlahZonaAktif).toBe(1);
      expect(t.body).not.toContain(v("g"));
    },
    // TC-MG-040 (T-079): gudang A (di luar cakupan) → 404 IDENTIK dengan id acak; gudang B (cakupan) → 200.
    "GET /api/admin/stok": async () => {
      const luar = await mintaJson(adminOps, "GET", `/api/admin/stok?gudangId=${v("g")}`);
      const acak = await mintaJson(adminOps, "GET", `/api/admin/stok?gudangId=${randomUUID()}`);
      const acakOwner = await mintaJson(
        adminOwner,
        "GET",
        `/api/admin/stok?gudangId=${randomUUID()}`,
      );
      expect([luar.statusCode, acak.statusCode, acakOwner.statusCode]).toEqual([404, 404, 404]);
      expect(luar.body).toBe(acak.body);
      expect(luar.body).toBe(acakOwner.body);
      const b = await mintaJson(adminOps, "GET", `/api/admin/stok?gudangId=${v("g2")}&cari=AKS-1`);
      expect(b.statusCode).toBe(200);
      const isi = b.json<{
        gudang: unknown;
        stok: { skuId: string; tersedia: number; terikat: number; bebas: number }[];
      }>();
      expect(isi.gudang).toEqual({ kode: "g-akses-2", nama: "Gudang Uji Akses 2", aktif: true });
      expect(isi.stok.find((x) => x.skuId === v("sku"))).toMatchObject({
        tersedia: 50000,
        terikat: 0,
        bebas: 50000,
      });
      const a = await mintaJson(adminOwner, "GET", `/api/admin/stok?gudangId=${v("g")}`);
      expect(a.statusCode).toBe(200);
    },
    // TC-MG-040: ubah stok gudang A → 404 identik dengan SKU/gudang tak ada, A tidak berubah, tanpa log.
    "PUT /api/admin/stok": async () => {
      const sebelum = await jejakOps();
      const badan = (gudangId: string, tersediaSebelum: number | null) => ({
        skuId: v("sku"),
        gudangId,
        tersedia: 1,
        tersediaSebelum,
        alasan: "uji lintas gudang",
      });
      const luar = await mintaJson(adminOps, "PUT", "/api/admin/stok", badan(v("g"), 100000));
      const acakOwner = await mintaJson(
        adminOwner,
        "PUT",
        "/api/admin/stok",
        badan(randomUUID(), null),
      );
      expect([luar.statusCode, acakOwner.statusCode]).toEqual([404, 404]);
      expect(luar.body).toBe(acakOwner.body);
      expect(await jejakOps()).toBe(sebelum);
      // Gudang cakupan: berhasil, lalu dipulihkan.
      const ok = await mintaJson(adminOps, "PUT", "/api/admin/stok", {
        ...badan(v("g2"), 50000),
        tersedia: 49999,
      });
      expect(ok.statusCode).toBe(204);
      const pulih = await mintaJson(adminOps, "PUT", "/api/admin/stok", {
        ...badan(v("g2"), 49999),
        tersedia: 50000,
      });
      expect(pulih.statusCode).toBe(204);
    },
    "GET /api/admin/impor-stok/template": async () => {
      const t = await mintaJson(adminOps, "GET", "/api/admin/impor-stok/template");
      expect(t.statusCode).toBe(200);
      expect(t.body).toContain("kode_gudang");
      expect(t.body).not.toContain("g-akses");
    },
    // TC-MG-040: `kode_gudang` gudang A → GUDANG_TIDAK_DIKENAL identik dengan kode acak.
    "POST /api/admin/impor-stok/pratinjau": async () => {
      const r = await mintaJson(adminOps, "POST", "/api/admin/impor-stok/pratinjau", {
        berkasBase64: b64(
          "sku_sumber,kode_gudang,tersedia\nAKS-1,g-akses,1\nAKS-1,g-acak-x,1\nAKS-1,g-akses-2,50001\n",
        ),
      });
      expect(r.statusCode).toBe(200);
      const j = r.json<{
        baris: { aksi: string; galat: unknown[]; terikat: number | null; tersediaLama: unknown }[];
      }>();
      expect(j.baris[0]?.aksi).toBe("GALAT");
      expect(j.baris[0]?.galat).toEqual(j.baris[1]?.galat);
      expect(JSON.stringify(j.baris[0]?.galat)).toContain("GUDANG_TIDAK_DIKENAL");
      expect([j.baris[0]?.terikat, j.baris[0]?.tersediaLama]).toEqual([null, null]);
      expect(j.baris[2]).toMatchObject({ aksi: "UBAH", tersediaLama: 50000 });
    },
    // TC-MG-040: berkas yang menyebut gudang A → tidak bisa diterapkan; berkas gudang B → diterapkan + idempoten.
    "POST /api/admin/impor-stok/terapkan": async () => {
      const terapkan = async (csv: string) => {
        const berkasBase64 = b64(csv);
        const pr = await mintaJson(adminOps, "POST", "/api/admin/impor-stok/pratinjau", {
          berkasBase64,
        });
        const p = pr.json<{ hashBerkas: string; tandaPratinjau: string; kunci: string }>();
        jamAdmin = new Date(jamAdmin.getTime() + 31_000);
        const badan = {
          berkasBase64,
          hashBerkas: p.hashBerkas,
          tandaPratinjau: p.tandaPratinjau,
          kunci: p.kunci,
          alasan: "uji lintas gudang",
          kodeTotp: kodeTotp(rahasiaOps, langkahTotp(jamAdmin)),
        };
        return {
          badan,
          res: await mintaJson(adminOps, "POST", "/api/admin/impor-stok/terapkan", badan),
        };
      };
      const sebelum = await jejakOps();
      const luar = await terapkan("sku_sumber,kode_gudang,tersedia\nAKS-1,g-akses,1\n");
      expect(luar.res.statusCode).toBe(422);
      expect(luar.res.json<{ kode: string }>().kode).toBe("ADA_BARIS_GALAT");
      expect(await jejakOps()).toBe(sebelum);
      const ok = await terapkan("sku_sumber,kode_gudang,tersedia\nAKS-1,g-akses-2,50002\n");
      expect(ok.res.statusCode).toBe(200);
      expect(ok.res.json<{ diulang: boolean }>().diulang).toBe(false);
      const ulang = await mintaJson(adminOps, "POST", "/api/admin/impor-stok/terapkan", ok.badan);
      expect(ulang.json<{ diulang: boolean }>().diulang).toBe(true);
      const stok = await q(
        `SELECT gudang_id, tersedia FROM stok_lokasi WHERE sku_id = $1 ORDER BY gudang_id`,
        [v("sku")],
      );
      expect(stok.find((x) => x["gudang_id"] === v("g"))?.["tersedia"]).toBe("100000");
      expect(stok.find((x) => x["gudang_id"] === v("g2"))?.["tersedia"]).toBe("50002");
      await q(`UPDATE stok_lokasi SET tersedia = 50000 WHERE sku_id = $1 AND gudang_id = $2`, [
        v("sku"),
        v("g2"),
      ]);
    },
    // ---------- T-080a: picking & antar (TC-MG-068/069) ----------
    // Slot/paket milik gudang A (`g`), admin ops bercakupan B (`g2`): 404 IDENTIK dengan id acak, tanpa efek & tanpa
    // log_admin; kontrol positif = cakupan A diberikan sementara.
    "GET /api/admin/pengiriman/slot": async () => {
      const luar = await mintaJson(
        adminOps,
        "GET",
        `/api/admin/pengiriman/slot?gudangId=${v("g")}`,
      );
      const acak = await mintaJson(
        adminOps,
        "GET",
        `/api/admin/pengiriman/slot?gudangId=${randomUUID()}`,
      );
      const acakOwner = await mintaJson(
        adminOwner,
        "GET",
        `/api/admin/pengiriman/slot?gudangId=${randomUUID()}`,
      );
      expect([luar.statusCode, acak.statusCode, acakOwner.statusCode]).toEqual([404, 404, 404]);
      expect(luar.body).toBe(acak.body);
      expect(luar.body).toBe(acakOwner.body);
      const daftar = await mintaJson(adminOps, "GET", "/api/admin/pengiriman/slot");
      expect(daftar.statusCode).toBe(200);
      const isi = daftar.json<{
        slot: { id: string; perGudang: { gudang: { id: string } }[] }[];
      }>();
      expect(
        isi.slot.flatMap((x) => x.perGudang.map((b) => b.gudang.id)).every((g) => g === v("g2")),
      ).toBe(true);
      expect(daftar.body).not.toContain(v("g"));
      const a = await mintaJson(adminOwner, "GET", `/api/admin/pengiriman/slot?gudangId=${v("g")}`);
      expect(a.statusCode).toBe(200);
      await denganCakupanA(async () => {
        const b = await mintaJson(adminOps, "GET", `/api/admin/pengiriman/slot?gudangId=${v("g")}`);
        expect(b.statusCode).toBe(200);
      });
    },
    "GET /api/admin/pengiriman/slot/:id": async () => {
      const url = `/api/admin/pengiriman/slot/${kirimA.slot}`;
      const luar = await mintaJson(adminOps, "GET", url);
      const luarGudang = await mintaJson(adminOps, "GET", `${url}?gudangId=${v("g")}`);
      const acak = await mintaJson(adminOps, "GET", `/api/admin/pengiriman/slot/${randomUUID()}`);
      const acakOwner = await mintaJson(
        adminOwner,
        "GET",
        `/api/admin/pengiriman/slot/${randomUUID()}`,
      );
      expect([
        luar.statusCode,
        luarGudang.statusCode,
        acak.statusCode,
        acakOwner.statusCode,
      ]).toEqual([404, 404, 404, 404]);
      for (const x of [luarGudang, acak, acakOwner]) expect(x.body).toBe(luar.body);
      expect((await mintaJson(adminOwner, "GET", url)).statusCode).toBe(200);
      await denganCakupanA(async () => {
        const ok = await mintaJson(adminOps, "GET", url);
        expect(ok.statusCode).toBe(200);
        expect(ok.body).toContain(kirimA.paket);
      });
    },
    "POST /api/admin/pengiriman/slot/:id/picking/unduh": async () => {
      const sebelum = await jejakOps();
      const luar = await mintaJson(
        adminOps,
        "POST",
        `/api/admin/pengiriman/slot/${kirimA.slot}/picking/unduh`,
        {
          format: "cetak",
        },
      );
      const luarGudang = await mintaJson(
        adminOps,
        "POST",
        `/api/admin/pengiriman/slot/${kirimA.slot}/picking/unduh`,
        { format: "cetak", gudangId: v("g") },
      );
      const acak = await mintaJson(
        adminOps,
        "POST",
        `/api/admin/pengiriman/slot/${randomUUID()}/picking/unduh`,
        {
          format: "cetak",
        },
      );
      expect([luar.statusCode, luarGudang.statusCode, acak.statusCode]).toEqual([404, 404, 404]);
      expect(luar.body).toBe(acak.body);
      expect(luarGudang.body).toBe(acak.body);
      expect(await jejakOps()).toBe(sebelum);
      await denganCakupanA(async () => {
        const ok = await mintaJson(
          adminOps,
          "POST",
          `/api/admin/pengiriman/slot/${kirimA.slot}/picking/unduh`,
          { format: "cetak" },
        );
        expect(ok.statusCode).toBe(200);
        expect(ok.json<{ gudang: { id: string } }>().gudang.id).toBe(v("g"));
      });
    },
    // TC-MG-069: berkontak gudang A + TOTP → 200 + log bergudang; dari cakupan B → 404 SEBELUM TOTP dipakai.
    "POST /api/admin/pengiriman/slot/:id/antar/unduh": async () => {
      const sebelum = await jejakOps();
      const totp = () => {
        jamAdmin = new Date(jamAdmin.getTime() + 31_000);
        return kodeTotp(rahasiaOps, langkahTotp(jamAdmin));
      };
      const luar = await mintaJson(
        adminOps,
        "POST",
        `/api/admin/pengiriman/slot/${kirimA.slot}/antar/unduh`,
        {
          format: "cetak",
          kontak: true,
          kodeTotp: totp(),
        },
      );
      const acak = await mintaJson(
        adminOps,
        "POST",
        `/api/admin/pengiriman/slot/${randomUUID()}/antar/unduh`,
        {
          format: "cetak",
          kontak: true,
          kodeTotp: totp(),
        },
      );
      expect([luar.statusCode, acak.statusCode]).toEqual([404, 404]);
      expect(luar.body).toBe(acak.body);
      expect(await jejakOps()).toBe(sebelum);
      await denganCakupanA(async () => {
        const ok = await mintaJson(
          adminOps,
          "POST",
          `/api/admin/pengiriman/slot/${kirimA.slot}/antar/unduh`,
          {
            format: "csv",
            kontak: true,
            kodeTotp: totp(),
          },
        );
        expect(ok.statusCode).toBe(200);
        expect(String(ok.headers["content-disposition"])).toContain("-g-akses-");
        const [log] = await q(
          `SELECT sesudah FROM log_admin WHERE admin_id = $1 AND entitas_jenis = 'daftar_antar'
            ORDER BY id DESC LIMIT 1`,
          [v("admin-ops")],
        );
        expect(log?.["sesudah"]).toMatchObject({ gudangId: v("g"), kontak: true });
      });
    },
    "POST /api/admin/pengiriman/slot/:slotId/paket/:paketId/status": async () => {
      await paketLintasGudang("status", {
        ke: "DIKIRIM",
        versiSebelum: "1",
        alasan: "uji lintas gudang",
      });
      // Putaran 1 (CB-6): status ber-TOTP (TIDAK_DIAMBIL) dengan kode salah → 404 SEBELUM TOTP; tanpa
      // TINDAKAN_TOTP_GAGAL, langkah/penguncian TOTP & paket tidak berubah (dicek jejakOps).
      const totp = () => {
        jamAdmin = new Date(jamAdmin.getTime() + 31_000);
        return kodeTotp(rahasiaOps, langkahTotp(jamAdmin));
      };
      await paketLintasGudang(
        "status",
        { ke: "TIDAK_DIAMBIL", versiSebelum: "1", alasan: "uji lintas gudang", kodeTotp: "000000" },
        () => ({
          ke: "TIDAK_DIAMBIL",
          versiSebelum: "1",
          alasan: "uji lintas gudang",
          kodeTotp: totp(),
        }),
      );
    },
    "POST /api/admin/pengiriman/slot/:slotId/paket/:paketId/verifikasi-titik": async () => {
      await paketLintasGudang("verifikasi-titik", { terverifikasi: true, versiSebelum: "1" });
    },
    "POST /api/admin/pengiriman/slot/:slotId/paket/:paketId/serah-kode": async () => {
      await paketLintasGudang("serah-kode", { kode: "ABC234", versiSebelum: "1" });
    },
    "POST /api/admin/pengiriman/slot/:slotId/paket/:paketId/kontak": async () => {
      const totp = () => {
        jamAdmin = new Date(jamAdmin.getTime() + 31_000);
        return kodeTotp(rahasiaOps, langkahTotp(jamAdmin));
      };
      await paketLintasGudang(
        "kontak",
        { alasan: "uji lintas gudang", kodeTotp: "000000" },
        () => ({
          alasan: "uji lintas gudang",
          kodeTotp: totp(),
        }),
      );
    },
  };

  it("TC-MG-018c: tabel skenario lintas gudang mencakup SETIAP rute GUDANG di inventaris; semua skenario lulus", async () => {
    const gudang = Object.entries(INVENTARIS_RUTE)
      .filter(
        ([, k]) => (k.jenis === "ADMIN_IZIN" || k.jenis === "ADMIN_SESI") && k.cakupan === "GUDANG",
      )
      .map(([kunci]) => kunci)
      .sort();
    expect(gudang.length).toBeGreaterThan(0);
    expect(Object.keys(LINTAS_GUDANG).sort()).toEqual(gudang);
    // T-080a: paket + daftar antar gudang A untuk peserta grup terbit A (bukan pesanan yang dipakai tes IDOR).
    const [gr] = await q(
      `SELECT g.id, g.slot_kirim_id, p.id AS peserta FROM grup g JOIN peserta_grup p ON p.grup_id = g.id
        WHERE g.kode_link = $1 AND p.id <> $2 ORDER BY p.id LIMIT 1`,
      [milikA.kodeTerbit, milikA.pesertaId],
    );
    kirimA.slot = String(gr?.["slot_kirim_id"]);
    kirimA.paket = await satu(
      `INSERT INTO paket (grup_id, peserta_id, slot_kirim_id, nomor, cara_kirim, drop_point_id)
       VALUES ($1, $2, $3, 1, 'DROP_POINT', $4) RETURNING id`,
      [gr?.["id"], gr?.["peserta"], kirimA.slot, v("dp")],
    );
    kirimA.daftar = await satu(
      `INSERT INTO daftar_antar (slot_kirim_id, versi, sumber, ringkasan) VALUES ($1, 1, 'SISTEM', '{}') RETURNING id`,
      [kirimA.slot],
    );
    await q(
      `INSERT INTO daftar_antar_stop (daftar_antar_id, paket_id, urutan, alasan_tanpa_armada)
       VALUES ($1, $2, 1, 'ARMADA_KOSONG')`,
      [kirimA.daftar, kirimA.paket],
    );
    try {
      for (const [kunci, skenario] of Object.entries(LINTAS_GUDANG)) {
        try {
          await skenario();
        } catch (e) {
          throw new Error(`${kunci}: ${(e as Error).message}`, { cause: e });
        }
      }
    } finally {
      // Fixture pengiriman dibuang (data uji; append-only dilewati dengan replica, superuser uji).
      const k = await db.$client.connect();
      try {
        await k.query("BEGIN");
        await k.query("SET LOCAL session_replication_role = replica");
        await k.query(`DELETE FROM daftar_antar_stop WHERE daftar_antar_id = $1`, [kirimA.daftar]);
        await k.query(`DELETE FROM daftar_antar WHERE id = $1`, [kirimA.daftar]);
        await k.query(`DELETE FROM kode_ambil_paket WHERE paket_id = $1`, [kirimA.paket]);
        await k.query(`DELETE FROM paket WHERE id = $1`, [kirimA.paket]);
        await k.query("COMMIT");
      } finally {
        k.release();
      }
    }
  }, 60_000);

  it("TC-MG-018 (M10): setiap rute GLOBAL → TERBATAS yang memegang SEMUA izin 403 identik dengan tanpa izin, tanpa efek; admin SEMUA tidak terdampak", async () => {
    const global = rute(
      (k) => (k.jenis === "ADMIN_IZIN" || k.jenis === "ADMIN_SESI") && k.cakupan === "GLOBAL",
    );
    expect(global.length).toBeGreaterThan(55);
    // Pembanding: admin tanpa izin di rute ber-izin.
    await q(`DELETE FROM peran_izin WHERE peran_kode = 'uji_rbac'`);
    const pembanding = await mintaAdmin(adminRbac, "GET", "/api/admin/stok");
    expect(pembanding.statusCode).toBe(403);
    expect(pembanding.body).toBe(BODI_TANPA_IZIN);
    const sebelum = await jejakOps();
    const gagal: string[] = [];
    try {
      // operasional_gudang sementara memegang SEMUA izin (DB uji ini saja).
      await q(`INSERT INTO peran_izin (peran_kode, izin_kode)
               SELECT 'operasional_gudang', kode FROM izin ON CONFLICT DO NOTHING`);
      for (const r of global) {
        const res = await mintaAdmin(adminOps, r.method, isiParam(r.path));
        if (res.statusCode !== 403 || res.body !== pembanding.body) {
          gagal.push(`${r.kunci} TERBATAS → ${String(res.statusCode)} ${res.body.slice(0, 80)}`);
        }
      }
    } finally {
      await q(`DELETE FROM peran_izin WHERE peran_kode = 'operasional_gudang'
                 AND izin_kode NOT IN ('stok.ubah', 'stok.impor', 'pengiriman.lihat', 'pengiriman.ubah_status',
                                       'pengiriman.serah_kode', 'pengiriman.unduh_kontak', 'pii.lihat')`);
    }
    expect(gagal).toEqual([]);
    expect(await jejakOps()).toBe(sebelum);
    // Admin SEMUA (owner) di rute GET yang sama: status PERSIS (id acak → 404, parameter wajib kosong → 400,
    // repo tak dirangkai di app uji ini → 503); tidak pernah 403.
    const STATUS_SEMUA: Readonly<Record<string, number>> = {
      "GET /api/admin/cod/akun/:id": 404,
      "GET /api/admin/cod/ambang": 200,
      "GET /api/admin/cod/pesanan/:id": 404,
      "GET /api/admin/cod/pesanan": 200,
      "GET /api/admin/cod/retur": 200,
      "GET /api/admin/cod": 200,
      "GET /api/admin/grup-opsi": 200,
      "GET /api/admin/grup/:id": 404,
      "GET /api/admin/grup": 200,
      "GET /api/admin/harga/produk/:id": 404,
      "GET /api/admin/harga": 200,
      "GET /api/admin/impor-produk/template": 200,
      "GET /api/admin/kategori": 200,
      "GET /api/admin/laporan/:tanggal": 400,
      "GET /api/admin/laporan": 200,
      "GET /api/admin/log": 200,
      "GET /api/admin/ongkir": 200,
      "GET /api/admin/pesanan": 200,
      "GET /api/admin/produk/:id": 404,
      "GET /api/admin/produk": 200,
      "GET /api/admin/promo": 200,
      "GET /api/admin/slot": 200,
      "GET /api/admin/tinjauan/:id/operasi": 503,
      "GET /api/admin/tinjauan": 200,
    };
    const getGlobal = global.filter((x) => x.method === "GET");
    expect(getGlobal.map((r) => r.kunci).sort()).toEqual(Object.keys(STATUS_SEMUA).sort());
    const statusSemua: Record<string, number> = {};
    for (const r of getGlobal) {
      statusSemua[r.kunci] = (await mintaAdmin(adminOwner, r.method, isiParam(r.path))).statusCode;
    }
    expect(statusSemua).toEqual(STATUS_SEMUA);
    // MG-12: /log GLOBAL → operasional_gudang 403.
    expect((await mintaAdmin(adminOps, "GET", "/api/admin/log")).statusCode).toBe(403);
    // DIRI tetap lolos: /saya memuat cakupan TERBATAS.
    const saya = await mintaAdmin(adminOps, "GET", "/api/admin/saya");
    expect(saya.statusCode).toBe(200);
    expect(saya.json<{ admin: { cakupan: unknown } }>().admin.cakupan).toEqual({
      jenis: "TERBATAS",
      gudang: [{ id: v("g2"), kode: "g-akses-2", nama: "Gudang Uji Akses 2" }],
    });
  }, 60_000);

  it("T-078b IDOR lintas gudang + TC-MG-070: pesanan & kontak peserta grup (GLOBAL) oleh admin gudang B → 403 identik walau pii.lihat, tanpa efek/log (MG-03)", async () => {
    const [grup] = await q(`SELECT id FROM grup WHERE kode_link = $1`, [milikA.kodeTerbit]);
    const grupId = String(grup?.["id"]);
    const skenario: [string, Method, string, Record<string, unknown>?][] = [
      // Stok gudang A: sejak T-079 kelas GUDANG → 404 identik (skenario di LINTAS_GUDANG, TC-MG-040).
      ["pesanan", "GET", "/api/admin/pesanan"],
      ["ekspor pesanan", "POST", "/api/admin/pesanan/ekspor", {}],
      // Picking & antar: sejak T-080a kelas GUDANG → 404 identik (skenario di LINTAS_GUDANG, TC-MG-068/069).
      [
        "kontak peserta grup gudang A",
        "POST",
        `/api/admin/grup/${grupId}/peserta/${milikA.pesertaId}/kontak`,
        { alasan: "uji idor", kode: "000000" },
      ],
    ];
    const sebelum = await jejakOps();
    const gagal: string[] = [];
    for (const [label, method, url, payload] of skenario) {
      const res = await mintaJson(adminOps, method, url, payload);
      if (res.statusCode !== 403 || res.body !== BODI_TANPA_IZIN) {
        gagal.push(`${label} → ${String(res.statusCode)} ${res.body.slice(0, 80)}`);
      }
    }
    expect(gagal).toEqual([]);
    expect(await jejakOps()).toBe(sebelum);
  }, 60_000);

  it("TC-MG-019: TERBATAS nol cakupan → GET /gudang 403 TANPA_IZIN + alert sekali per hari; cakupan dipulihkan → langsung berlaku", async () => {
    const alert = async () =>
      (
        await q(
          `SELECT count(*)::int AS n FROM log_audit WHERE jenis = 'ALERT_ADMIN_TANPA_CAKUPAN' AND ref_id = $1`,
          [v("admin-ops")],
        )
      )[0]?.["n"];
    await q(`DELETE FROM admin_gudang WHERE admin_id = $1`, [v("admin-ops")]);
    try {
      for (let i = 0; i < 2; i++) {
        const r = await mintaJson(adminOps, "GET", "/api/admin/gudang");
        expect(r.statusCode).toBe(403);
        expect(r.body).toBe(BODI_TANPA_IZIN);
      }
      expect(await alert()).toBe(1);
    } finally {
      await q(
        `INSERT INTO admin_gudang (admin_id, gudang_id, dibuat_oleh) VALUES ($1, $2, 'uji')`,
        [v("admin-ops"), v("g2")],
      );
    }
    expect((await mintaJson(adminOps, "GET", "/api/admin/gudang")).statusCode).toBe(200);
  }, 60_000);

  it("TC-G12-20: semua rute admin bersesi tanpa sesi → 401; dengan cookie pembeli → 401", async () => {
    const admin = rute((k) => k.jenis === "ADMIN_SESI" || k.jenis === "ADMIN_IZIN");
    expect(admin.length).toBeGreaterThan(40);
    const gagal: string[] = [];
    for (const r of admin) {
      const url = isiParam(r.path);
      const tanpa = await mintaAdmin(null, r.method, url);
      if (tanpa.statusCode !== 401)
        gagal.push(`${r.kunci} tanpa sesi → ${String(tanpa.statusCode)}`);
      const pembeli = await mintaAdmin({ cookie: A.cookie, "x-csrf-token": A.csrf }, r.method, url);
      if (pembeli.statusCode !== 401) {
        gagal.push(`${r.kunci} cookie pembeli → ${String(pembeli.statusCode)}`);
      }
    }
    expect(gagal).toEqual([]);
  });

  it("TC-G12-21: tiap rute ADMIN_IZIN → 403 TANPA_IZIN bagi admin yang memegang SEMUA izin kecuali izin rute itu", async () => {
    const admin = rute((k) => k.jenis === "ADMIN_IZIN");
    const semuaIzin = (await q(`SELECT kode FROM izin ORDER BY kode`)).map((x) =>
      String(x["kode"]),
    );
    const perIzin = new Map<string, typeof admin>();
    for (const r of admin) {
      const k = INVENTARIS_RUTE[r.kunci];
      if (k?.jenis !== "ADMIN_IZIN") continue;
      perIzin.set(k.izin, [...(perIzin.get(k.izin) ?? []), r]);
    }
    const gagal: string[] = [];
    try {
      for (const [izinRute, daftar] of perIzin) {
        expect(semuaIzin, `izin ${izinRute} ada di seed`).toContain(izinRute);
        await q(`DELETE FROM peran_izin WHERE peran_kode = 'uji_rbac'`);
        await q(
          `INSERT INTO peran_izin (peran_kode, izin_kode) SELECT 'uji_rbac', kode FROM izin WHERE kode <> $1`,
          [izinRute],
        );
        for (const r of daftar) {
          const res = await mintaAdmin(adminRbac, r.method, isiParam(r.path));
          const kode = res.json<{ kode?: string }>().kode;
          if (res.statusCode !== 403 || kode !== "TANPA_IZIN") {
            gagal.push(`${r.kunci} tanpa ${izinRute} → ${String(res.statusCode)} ${String(kode)}`);
          }
        }
      }
    } finally {
      await q(`DELETE FROM peran_izin WHERE peran_kode = 'uji_rbac'`);
    }
    expect(gagal).toEqual([]);
  });

  it("TC-G12-23: izin di dalam handler (izinHandler, mis. nominal laporan) → 403 TANPA_IZIN bagi admin yang memegang izin rute tetapi tidak izin handler", async () => {
    const BODI: Readonly<Record<string, { url: string; payload: Record<string, unknown> }>> = {
      "POST /api/admin/laporan/:tanggal/nominal": {
        url: "/api/admin/laporan/2030-01-02/nominal",
        payload: {},
      },
      "POST /api/admin/laporan/unduh": {
        url: "/api/admin/laporan/unduh",
        payload: { dari: "2030-01-01", sampai: "2030-01-02", nominal: true },
      },
    };
    const daftar = Object.entries(INVENTARIS_RUTE).flatMap(([kunci, k]) =>
      k.jenis === "ADMIN_IZIN" && k.izinHandler !== undefined
        ? [{ kunci, izinHandler: k.izinHandler }]
        : [],
    );
    expect(daftar.map((d) => d.kunci).sort()).toEqual(Object.keys(BODI).sort());
    const gagal: string[] = [];
    try {
      for (const d of daftar) {
        await q(`DELETE FROM peran_izin WHERE peran_kode = 'uji_rbac'`);
        await q(
          `INSERT INTO peran_izin (peran_kode, izin_kode) SELECT 'uji_rbac', kode FROM izin WHERE kode <> $1`,
          [d.izinHandler],
        );
        const b = BODI[d.kunci];
        if (!b) continue;
        const res = await app.inject({
          method: "POST",
          url: b.url,
          headers: { ...adminRbac, "content-type": "application/json" },
          payload: b.payload,
        });
        const kode = res.json<{ kode?: string }>().kode;
        if (res.statusCode !== 403 || kode !== "TANPA_IZIN") {
          gagal.push(
            `${d.kunci} tanpa ${d.izinHandler} → ${String(res.statusCode)} ${String(kode)}`,
          );
        }
      }
    } finally {
      await q(`DELETE FROM peran_izin WHERE peran_kode = 'uji_rbac'`);
    }
    expect(gagal).toEqual([]);
  });

  it("TC-G12-22: rute ADMIN_SESI tetap bisa dipakai admin TANPA izin apa pun (bukan 401/403)", async () => {
    await q(`DELETE FROM peran_izin WHERE peran_kode = 'uji_rbac'`);
    const daftar = rute((k) => k.jenis === "ADMIN_SESI").filter(
      (r) => r.kunci !== "POST /api/admin/keluar",
    );
    for (const r of daftar) {
      const res = await mintaAdmin(adminRbac, r.method, isiParam(r.path));
      expect(res.statusCode, r.kunci).toBe(200);
    }
    // log harga (memuat modal) disaring bagi non-harga.ubah.
    const log = await mintaAdmin(adminRbac, "GET", "/api/admin/log?entitasJenis=harga_produk");
    expect(log.json<{ log: unknown[] }>().log).toEqual([]);
    // keluar terakhir: sesi dicabut → rute sesi berikutnya 401.
    const keluar = await mintaAdmin(adminRbac, "POST", "/api/admin/keluar");
    expect([200, 204]).toContain(keluar.statusCode);
    expect((await mintaAdmin(adminRbac, "GET", "/api/admin/saya")).statusCode).toBe(401);
  });

  it("TC-G12-24 (T-057): rute DEV_TOKEN tanpa/salah token → 404 identik rute tak dikenal (sesi pembeli/admin tidak membuka); token benar → 200", async () => {
    const dev = rute((k) => k.jenis === "DEV_TOKEN");
    expect(dev.map((r) => r.kunci)).toEqual(["POST /api/dev/otp-terakhir"]);
    const nomor = "+6281288099999";
    await minta(null, "POST", "/api/masuk/otp", { nomorHp: nomor });
    const tidakDikenal = await minta(null, "POST", "/api/dev/tidak-ada", { nomorHp: nomor });
    expect(tidakDikenal.status).toBe(404);
    for (const r of dev) {
      for (const [label, headers] of [
        ["tanpa sesi", {}],
        ["sesi pembeli A", { cookie: A.cookie, "x-csrf-token": A.csrf }],
        ["sesi admin", adminRbac],
        ["token salah", { "x-nekat-dev-token": `${TOKEN_DEV}x` }],
      ] as const) {
        const res = await app.inject({
          method: r.method,
          url: r.path,
          headers: { "content-type": "application/json", ...headers },
          payload: { nomorHp: nomor },
        });
        expect(res.statusCode, `${r.kunci} ${label}`).toBe(404);
        expect(res.body, `${r.kunci} ${label}`).toBe(tidakDikenal.body);
      }
      const ok = await app.inject({
        method: r.method,
        url: r.path,
        headers: { "content-type": "application/json", "x-nekat-dev-token": TOKEN_DEV },
        payload: { nomorHp: nomor },
      });
      expect(ok.statusCode).toBe(200);
      expect(ok.json<{ kode: string | null }>().kode).toBe(gw.ambilKodeTerakhir(nomor));
    }
  });
});
