// Entry proses API. Tidak diimpor oleh tes (tes memakai `buatApp` + `inject`).
import {
  bacaKonfigInventory,
  bacaKonfigPembayaran,
  bacaKonfigWhatsApp,
  buatPaymentGateway,
  buatPemeriksaTokenCallback,
  buatWhatsAppGateway,
  LogGateway,
  type KonfigInventory,
  type KonfigPembayaran,
  type KonfigWhatsApp,
} from "@nekat/adapters";
import {
  bacaDokumenLegal,
  bacaStatusLokasiDb,
  buatDb,
  buatPembacaSnapshotInventori,
  buatRepoAdminHarga,
  buatRepoAlamat,
  buatRepoPengaturanAkun,
  buatRepoImporProduk,
  buatRepoImporStok,
  buatRepoAdminKatalog,
  buatRepoAdminOngkir,
  buatAksiGrupAdmin,
  buatRepoAdminGrup,
  buatRepoAdminPengiriman,
  buatRepoAdminCod,
  buatRepoAdminLaporan,
  buatRepoAdminPromo,
  buatRepoAuthAdmin,
  buatRepoCheckout,
  buatRepoPascaKirim,
  buatRepoPenyelesaianCod,
  buatRepoPesananIndividu,
  buatRepoMintaBatalAnggota,
  buatRepoStatusPesanan,
  buatRepoKodeAmbil,
  buatRepoGrup,
  buatRepoLingkaran,
  buatRepoKatalog,
  buatRepoKonfirmasi,
  buatRepoMasukPembeli,
  buatRepoBayarSaldo,
  buatRepoOperasiPembayaran,
  buatRepoPembayaran,
  buatRepoPersetujuanLegal,
  buatRepoPratinjauOngkir,
  buatRepoPromoKatalog,
  buatRepoCodPembeli,
  buatRepoSaldo,
  catatPembatalanGagalDb,
  GalatSetelanPeran,
  jadwalkanCekDb,
  periksaSetelanPeran,
  rencanakanSinkronLokasi,
  bacaMultiGudangAktif,
  teksPerubahanLokasi,
  type Db,
  type RepoSaldo,
} from "@nekat/db";
import {
  bacaBatasLingkaran,
  batasUsiaModalP10,
  KONFIGURASI_HARGA_BAWAAN,
  LayananBayar,
  LayananKonfirmasi,
  sumberJarakGarisLurus,
} from "@nekat/domain";
import { z } from "zod";
import { alamatAtauCidr, bacaKonfigAdmin, type KonfigAdmin } from "./admin/konfig.js";
import { LayananAuthAdmin } from "./admin/layanan-auth.js";
import type { OpsiRuteAdmin } from "./admin/rute.js";
import { buatApp } from "./app.js";
import { LayananCheckout } from "./checkout/layanan.js";
import type { OpsiRuteCheckout } from "./checkout/rute.js";
import { LayananPesananIndividu } from "./pesanan-individu/layanan.js";
import type { OpsiRutePesananIndividu } from "./pesanan-individu/rute.js";
import { LayananGrup } from "./grup/layanan.js";
import { buatKonteksHargaSesi } from "./katalog/konteks-sesi.js";
import { BATAS_GRUP_BAWAAN, type OpsiRuteGrup } from "./grup/rute.js";
import type { OpsiRuteLingkaran } from "./lingkaran/rute.js";
import { LayananKatalog } from "./katalog/layanan.js";
import { LayananPromoKatalog, sumberDampakKatalog } from "./katalog/promo.js";
import { LayananLegalPg, type LayananLegal } from "./legal/layanan.js";
import { cekKonfigJaringan, hostBawaan } from "./konfig-jaringan.js";
import { muatKonfigLokasi } from "./lokasi.js";
import { buatAutentikasiPembeli } from "./masuk/autentikasi.js";
import { bacaKonfigMasuk, type KonfigMasuk } from "./masuk/konfig.js";
import { buatPenyandiKodeAmbil } from "./kode-ambil/kripto.js";
import { bacaKonfigKodeAmbil, type KonfigKodeAmbil } from "./kode-ambil/konfig.js";
import { hmacHp } from "./masuk/kripto.js";
import { LayananMasukPembeli, type PeristiwaMasuk } from "./masuk/layanan.js";
import { bolehEndpointDev, type OpsiRuteMasuk } from "./masuk/rute.js";
import { LayananOngkir } from "./ongkir/layanan.js";
import type { OpsiRuteOngkir } from "./ongkir/rute.js";
import { BATAS_BAYAR_PER_AKUN_PER_MENIT_BAWAAN, type OpsiRuteTagihan } from "./tagihan/rute.js";
import type { OpsiRuteWebhookXendit } from "./webhook/xendit.js";

/** Bilangan bulat dari env; string kosong = default. */
const angkaEnv = (min: number, maks: number, bawaan: number) =>
  z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.coerce.number().int().min(min).max(maks).default(bawaan),
  );

const skemaEnv = z.object({
  // Kosong = bawaan per NODE_ENV (T-057): development/test → 127.0.0.1, staging/production → 0.0.0.0.
  HOST: z.preprocess((v) => (v === "" ? undefined : v), z.string().min(1).optional()),
  // String kosong diperlakukan sebagai "tidak diisi" → default.
  PORT: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.coerce.number().int().min(1).max(65535).default(3000),
  ),
  // Path config zona (T-015). File tidak ada = zona belum diatur (rute zona 503).
  LOKASI_CONFIG: z.string().min(1).default("config/lokasi.json"),
  // T-078a (K7, F2-30): pagar multi-gudang; hanya "true" yang menyalakan. Dipakai cek selisih config → DB saat start.
  MULTI_GUDANG_AKTIF: z.string().optional(),
  // Folder dokumen legal + manifes versi.json (T-017). Teks dibaca sekali saat start.
  LEGAL_DIR: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.string().min(1).default("docs/legal"),
  ),
  // Katalog (T-025). Kosong = katalog belum siap (rute katalog 503).
  DATABASE_URL: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z
      .string()
      .regex(/^postgres(ql)?:\/\//)
      .optional(),
  ),
  // Batas tunggu kunci & pernyataan SQL (ms). 0 = tanpa batas.
  DB_LOCK_TIMEOUT_MS: angkaEnv(0, 600_000, 2_000),
  DB_STATEMENT_TIMEOUT_MS: angkaEnv(0, 3_600_000, 15_000),
  // Batas laju teknis rute grup (T-022a); lihat .env.example.
  GRUP_BATAS_ENUMERASI_AKUN_PER_MENIT: angkaEnv(
    1,
    10_000,
    BATAS_GRUP_BAWAAN.enumerasiPerAkunPerMenit,
  ),
  GRUP_BATAS_ENUMERASI_IP_PER_MENIT: angkaEnv(1, 100_000, BATAS_GRUP_BAWAAN.enumerasiPerIpPerMenit),
  GRUP_BATAS_PERMINTAAN_AKUN_PER_MENIT: angkaEnv(
    1,
    100_000,
    BATAS_GRUP_BAWAAN.permintaanPerAkunPerMenit,
  ),
  GRUP_BATAS_PERMINTAAN_IP_PER_MENIT: angkaEnv(
    1,
    1_000_000,
    BATAS_GRUP_BAWAAN.permintaanPerIpPerMenit,
  ),
  GRUP_BATAS_BUAT_AKUN_PER_JAM: angkaEnv(1, 10_000, BATAS_GRUP_BAWAAN.buatPerAkunPerJam),
  // Umur cache snapshot katalog (detik), 0 = tanpa cache.
  KATALOG_CACHE_DETIK: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.coerce.number().int().min(0).max(300).default(10),
  ),
  // Alamat/CIDR reverse proxy tepercaya, dipisah koma (mis. "127.0.0.1" atau "10.0.0.0/8").
  // Kosong = X-Forwarded-For diabaikan. Lihat .env.example (wajib HOST=127.0.0.1 / firewall).
  TRUST_PROXY: z.preprocess(
    (v) =>
      typeof v === "string"
        ? v
            .split(",")
            .map((x) => x.trim())
            .filter((x) => x !== "")
        : [],
    z.array(z.string().refine(alamatAtauCidr)).max(16),
  ),
  // T-057: opt-out penjaga TRUST_PROXY ("1" = API langsung di internet tanpa reverse proxy).
  TRUST_PROXY_TIDAK_ADA: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.enum(["0", "1"]).optional(),
  ),
  // T-033b: kunci HMAC `baris_invoice.versi_harga` (engine-harga §7). Kosong = checkout 503.
  VERSI_HARGA_KUNCI: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.string().min(32).max(512).optional(),
  ),
  // T-050: token pembuka endpoint kode OTP dev (header x-nekat-dev-token). Kosong = tanpa token (dev lokal).
  DEV_OTP_TOKEN: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z
      .string()
      .regex(/^[A-Za-z0-9_+/=.-]{24,512}$/)
      .optional(),
  ),
  // X-06 (T-016c): maks POST /api/tagihan/:id/bayar per akun per menit; lihat .env.example.
  TAGIHAN_BATAS_BAYAR_AKUN_PER_MENIT: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.coerce.number().int().min(1).max(1_000).default(BATAS_BAYAR_PER_AKUN_PER_MENIT_BAWAAN),
  ),
});

const env = skemaEnv.safeParse(process.env);
if (!env.success) {
  // Sebut nama variabel saja, bukan nilainya (ADR-0001 §6).
  const nama = [...new Set(env.error.issues.map((isu) => isu.path.join(".")))].join(", ");
  console.error(`Konfigurasi API tidak valid: ${nama}`);
  process.exit(1);
}

// Toggle InventorySource (T-018/T-019): dibaca & divalidasi saat start; nilai salah → gagal start.
let konfigInventory: KonfigInventory;
try {
  konfigInventory = bacaKonfigInventory(process.env);
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}

// Panel admin (T-036): aktif bila DATABASE_URL + ADMIN_TOTP_KUNCI + ADMIN_HMAC_KUNCI diisi.
let konfigAdmin: KonfigAdmin | null;
try {
  konfigAdmin = bacaKonfigAdmin(process.env);
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}

// Gateway pembayaran (T-029): pagar mode test/live dari NODE_ENV + prefiks kunci (FP-02). Salah → gagal start.
// T-062 kode ambil drop point (PK-11): KODE_AMBIL_KUNCI kosong → fitur nonaktif (gagal tertutup); terisi
// tetapi tidak sah / sama dengan kunci lain → gagal start. Nilai kunci tidak pernah dicetak.
let konfigKodeAmbil: KonfigKodeAmbil | null;
try {
  konfigKodeAmbil = bacaKonfigKodeAmbil(process.env);
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}
const penyandiKodeAmbil = konfigKodeAmbil
  ? buatPenyandiKodeAmbil(konfigKodeAmbil.kunci, konfigKodeAmbil.versi)
  : null;

let konfigPembayaran: KonfigPembayaran;
// Login OTP pembeli (T-016): aktif bila DATABASE_URL + HP_HMAC_KUNCI + OTP_KODE_KUNCI + SESI_PEMBELI_KUNCI.
let konfigMasuk: KonfigMasuk | null;
// Gateway WhatsApp (T-016, T-010 §3.2): penjaga start — NODE_ENV wajib dikenal, production wajib
// WA_MODE=meta, log/sandbox ditolak di production, meta ditolak di luar production.
let konfigWa: KonfigWhatsApp;
try {
  konfigMasuk = bacaKonfigMasuk(process.env);
  konfigWa = bacaKonfigWhatsApp(process.env, {
    versiKunciHp: konfigMasuk ? [...konfigMasuk.kunciHp.keys()] : [],
  });
  konfigPembayaran = bacaKonfigPembayaran(process.env);
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}
const kunciHpMasuk = konfigMasuk?.kunciHp;
const gatewayWa = buatWhatsAppGateway(konfigWa, {
  hmacHp: (versi, nomor) => {
    const k = kunciHpMasuk?.get(versi);
    return k ? hmacHp(k, nomor) : null;
  },
  ttlKodeMs: (konfigMasuk?.kebijakan.kedaluwarsaMenit ?? 5) * 60_000,
  // Tanpa nomor/kode: hanya jenis, template, kunci idempotensi.
  catatLog: (c) => {
    app.log.info({ wa: c }, "wa(log): pesan tidak dikirim keluar");
  },
});

let katalog: LayananKatalog | null = null;
let promoKatalog: LayananPromoKatalog | null = null;
let admin: OpsiRuteAdmin | null = null;
let db: Db | null = null;
let repoSaldo: RepoSaldo | null = null;
if (env.data.DATABASE_URL !== undefined) {
  db = buatDb(env.data.DATABASE_URL, {
    // 0 = tanpa batas (nilai PostgreSQL 0 juga berarti nonaktif).
    lockTimeoutMs: env.data.DB_LOCK_TIMEOUT_MS,
    statementTimeoutMs: env.data.DB_STATEMENT_TIMEOUT_MS,
  });
  // T-021: rute saldo tetap 401 untuk semua permintaan sampai autentikasi pembeli (T-016) disuntikkan.
  repoSaldo = buatRepoSaldo(db);
  katalog = new LayananKatalog({
    repo: buatRepoKatalog(db),
    // T-019: katalog membaca snapshot lokal, tidak memanggil Gudang per request (T-009 §6). Snapshot
    // diisi job sinkron worker (mode gudang) atau panel admin/CSV (mode local).
    snapshot: buatPembacaSnapshotInventori(db),
    sumber: konfigInventory.sumber,
    // Konfigurasi harga dari panel admin menyusul (T-037); bawaan: PPN belum dikonfigurasi.
    // Batas usia modal SENGAJA tidak dipakai untuk tampilan katalog: saat Gudang terganggu katalog
    // tetap tampil dari snapshot (T-009 §6), stok basi = "sedang dicek" & tombol beli nonaktif.
    // P-10: penerbitan tagihan (T-033b, LayananCheckout) menolak modal yang lebih tua dari
    // INVENTORY_MAKS_UMUR_DATA_MENIT (mode gudang) → "stok sedang dicek".
    konfigurasiHarga: KONFIGURASI_HARGA_BAWAAN,
    maksUmurDataMenit: konfigInventory.maksUmurDataMenit,
    cacheMs: env.data.KATALOG_CACHE_DETIK * 1000,
    // K-42: laporkan ke admin. Antrean tinjauan/panel admin menyusul (T-037); sementara log terstruktur.
    laporDitahan: (ditahan) => {
      const perKode: Record<string, number> = {};
      for (const d of ditahan) for (const k of d.kode) perKode[k] = (perKode[k] ?? 0) + 1;
      app.log.warn(
        { jumlah: ditahan.length, perKode, satuanJual: ditahan.slice(0, 50) },
        "katalog: satuan jual ditahan (tidak tayang)",
      );
    },
  });
}

if (db) {
  // T-032: chip promo kartu/detail (U-09). Konfigurasi harga SAMA dengan katalog (φ PPN pagar promo).
  promoKatalog = new LayananPromoKatalog({
    repo: buatRepoPromoKatalog(db),
    konfigurasiHarga: KONFIGURASI_HARGA_BAWAAN,
    cacheMs: env.data.KATALOG_CACHE_DETIK * 1000,
  });
}

if (db && konfigAdmin) {
  admin = {
    auth: new LayananAuthAdmin({ repo: buatRepoAuthAdmin(db), konfig: konfigAdmin }),
    katalog: buatRepoAdminKatalog(db),
    // T-031: armada & tarif ongkir (izin ongkir.ubah).
    ongkir: buatRepoAdminOngkir(db),
    // T-032: aturan diskon & gratis ongkir (izin promo.ubah; β K-16: konfigurasi.ubah).
    promo: buatRepoAdminPromo(db),
    // T-039: grup, slot, tinjauan, pesanan + tindakan G7/G8 (izin terpisah + TOTP ulang).
    grup: buatRepoAdminGrup(db),
    aksiGrup: buatAksiGrupAdmin(db),
    // T-040: picking & daftar antar per slot + status kirim (izin pengiriman.*, kontak: pii.lihat).
    pengiriman: buatRepoAdminPengiriman(db, { kodeAmbil: penyandiKodeAmbil }),
    // T-062: serah drop point dengan kode ambil (izin pengiriman.serah_kode); tanpa kunci → 503.
    kodeAmbilAktif: penyandiKodeAmbil !== null,
    // T-041: laporan harian (izin laporan.lihat; nominal: laporan.keuangan + TOTP ulang).
    laporan: buatRepoAdminLaporan(db),
    // T-034: COD (izin cod.lihat; cabut manual cod.cabut & nilai KPI cod.ambang_ubah + TOTP ulang).
    cod: buatRepoAdminCod(db),
    // T-051: penyelesaian pesanan COD (tunai four-eyes K-60, gagal antar/penolakan; izin cod.* + TOTP ulang).
    codPesanan: buatRepoPenyelesaianCod(db),
    // T-063: jadwal ulang COD (IND-04), barang kembali (IND-05; retur stok lokal / tinjauan Gudang), selisih tunai
    // (AC-02, owner four-eyes). Izin cod.jadwal_ulang / pengiriman.retur / cod.selisih_* + TOTP ulang.
    pascaKirim: buatRepoPascaKirim(db, { sumberInventori: konfigInventory.sumber }),
    // T-065: operasi pembayaran four-eyes (tutup tagihan TT-04/AG-02, lepas dana ditahan AG-03).
    operasiPembayaran: buatRepoOperasiPembayaran(db),
    sumberInventori: konfigInventory.sumber,
    originDiizinkan: konfigAdmin.originDiizinkan,
    batasMasukGlobalPerMenit: konfigAdmin.masukGlobalPerMenit,
    // T-037: harga & margin per level (izin harga.ubah + TOTP ulang). Engine & konfigurasi SAMA dengan
    // katalog (pratinjau = kartu = detail); simpan mengosongkan cache katalog.
    harga: buatRepoAdminHarga(db),
    konfigurasiHarga: KONFIGURASI_HARGA_BAWAAN,
    promoHarga: buatRepoPromoKatalog(db),
    setelahSimpanHarga: () => katalog?.kosongkanCache(),
    // T-038: impor CSV produk (izin produk.impor + TOTP ulang; kolom harga butuh harga.ubah).
    imporProduk: buatRepoImporProduk(db),
    // T-079: impor CSV stok per gudang (izin stok.impor + TOTP ulang; mode lokal; kelas cakupan GUDANG).
    imporStok: buatRepoImporStok(db),
  };
}

// T-057: HOST bawaan per NODE_ENV (dev/test loopback). NODE_ENV sudah divalidasi bacaKonfigWhatsApp.
const host = env.data.HOST ?? hostBawaan(konfigWa.nodeEnv);
// Endpoint kode OTP dev hanya mode log + NODE_ENV development/test (bukan staging/production).
const endpointDev =
  gatewayWa instanceof LogGateway && bolehEndpointDev(konfigWa.nodeEnv, konfigWa.mode);
{
  const cek = cekKonfigJaringan({
    nodeEnv: konfigWa.nodeEnv,
    host,
    trustProxy: env.data.TRUST_PROXY,
    tanpaProxy: env.data.TRUST_PROXY_TIDAK_ADA === "1",
    // Didaftarkan hanya bila login pembeli aktif (DB + kunci masuk), sama dengan blok `masuk` di bawah.
    endpointDev: endpointDev && db !== null && konfigMasuk !== null,
    adaTokenDev: env.data.DEV_OTP_TOKEN !== undefined,
  });
  for (const p of cek.peringatan) console.warn(`Peringatan konfigurasi API: ${p}`);
  if (cek.galat.length > 0) {
    for (const p of cek.pesan) console.error(p);
    console.error(`Konfigurasi API tidak valid: ${cek.galat.join(", ")}`);
    process.exit(1);
  }
}

let masuk: OpsiRuteMasuk | null = null;
if (db && konfigMasuk) {
  // Alert bila status kirim OTP "tidak diketahui" berulang (mis. jaringan ke Meta putus):
  // pengguna tetap mendapat 200, jadi tanpa alert masalah ini tidak terlihat.
  const ambangTidakDiketahui = Math.max(
    1,
    Number(process.env["OTP_ALERT_TIDAK_DIKETAHUI_PER_5MNT"] ?? 10) || 10,
  );
  const jejakTidakDiketahui: number[] = [];
  const lapor = (p: PeristiwaMasuk) => {
    if (p.jenis === "OTP_TERKIRIM") app.log.info({ otp: p }, "otp: terkirim");
    else if (p.jenis === "OTP_ANGGARAN_HABIS")
      app.log.error({ otp: p, alert: "OTP_ANGGARAN" }, "otp: anggaran habis");
    else if (p.jenis === "OTP_SIBUK") app.log.warn({ otp: p }, "otp: DB sibuk (lock_timeout)");
    else if (p.jenis === "OTP_STATUS_TIDAK_DIKETAHUI") {
      app.log.warn({ otp: p }, "otp: status kirim tidak diketahui (tidak dikirim ulang)");
      const kini = Date.now();
      jejakTidakDiketahui.push(kini);
      while (jejakTidakDiketahui.length > 0 && kini - (jejakTidakDiketahui[0] ?? kini) > 5 * 60_000)
        jejakTidakDiketahui.shift();
      if (jejakTidakDiketahui.length === ambangTidakDiketahui)
        app.log.error(
          {
            alert: "OTP_STATUS_TIDAK_DIKETAHUI_BERULANG",
            jumlah5Menit: jejakTidakDiketahui.length,
          },
          "otp: status kirim tidak diketahui berulang",
        );
    } else if (p.jenis === "OTP_CAPTCHA_DIMINTA")
      app.log.warn({ otp: p }, "otp: captcha diminta (anggaran OTP di atas ambang, W-06)");
    else if (p.kritis) app.log.error({ otp: p, alert: "WA_GATEWAY" }, "otp: gagal kirim (kritis)");
    else app.log.warn({ otp: p }, "otp: gagal kirim");
  };
  const layanan = new LayananMasukPembeli({
    repo: buatRepoMasukPembeli(db),
    gateway: gatewayWa,
    konfig: konfigMasuk,
    lapor,
    timeoutKirimMs: konfigWa.meta?.timeoutMs ?? 5_000,
    // W-06: belum ada penyedia captcha → null (gagal terbuka ke jeda bertahap per (nomor, IP) + batas laju).
    captcha: null,
  });
  masuk = {
    layanan,
    originDiizinkan: konfigMasuk.originDiizinkan,
    kodeDev:
      endpointDev && gatewayWa instanceof LogGateway
        ? (nomor) => gatewayWa.ambilKodeTerakhir(nomor)
        : null,
    tokenDev: env.data.DEV_OTP_TOKEN ?? null,
  };
}

// T-016c: rute pembeli (saldo T-021, tagihan T-029) memakai sesi login OTP T-016 (cookie + CSRF untuk
// mutasi; akun dibekukan/dihapus 403). Login nonaktif → tanpa `autentikasi` → bawaan 401 (gagal tertutup).
// Pola sama dengan rute grup T-022a.
const autentikasiPembeli = masuk?.layanan
  ? { autentikasi: buatAutentikasiPembeli(masuk.layanan) }
  : {};

let tagihan: OpsiRuteTagihan = {
  layanan: null,
  repoBaca: null,
  ...autentikasiPembeli,
  batasBayarPerAkunPerMenit: env.data.TAGIHAN_BATAS_BAYAR_AKUN_PER_MENIT,
};
let webhookXendit: OpsiRuteWebhookXendit = { layanan: null, periksaToken: null };
const gatewayBayar = buatPaymentGateway(konfigPembayaran);
if (db) {
  const dbBayar = db;
  const repoPembayaran = buatRepoPembayaran(db);
  tagihan = {
    ...tagihan,
    repoBaca: repoPembayaran,
    // T-065: lunasi dengan saldo (tidak memanggil gateway → aktif walau gateway belum dikonfigurasi).
    repoBayarSaldo: buatRepoBayarSaldo(db),
    layanan: gatewayBayar
      ? new LayananBayar({
          repo: repoPembayaran,
          gateway: gatewayBayar,
          namaMerchant: konfigPembayaran.namaMerchant,
          // Hanya id & kode (tanpa QR string / nomor VA / data pembeli).
          catat: (p) => {
            app.log.info({ pembayaranId: p.pembayaranId, jenis: p.jenis, kode: p.kode }, "pay");
          },
          // T-030 (X-05): gateway sudah PAID → job durable cek; batal gagal → rekonsiliasi.
          jadwalkanCek: (id) => jadwalkanCekDb(dbBayar, id, new Date()),
          catatPembatalanGagal: (id, ref) => catatPembatalanGagalDb(dbBayar, id, ref, new Date()),
        })
      : null,
  };
  // T-030 webhook: aktif hanya bila gateway + token callback ada (bacaKonfigPembayaran mewajibkan token
  // untuk xendit). Selain itu 503.
  const token = konfigPembayaran.ambilTokenCallback;
  if (gatewayBayar && token) {
    webhookXendit = {
      periksaToken: buatPemeriksaTokenCallback(token()),
      layanan: new LayananKonfirmasi({
        repo: buatRepoKonfirmasi(db),
        gateway: gatewayBayar,
        // Hanya id & kode; alert = log level error untuk error tracking/alert (N-08).
        catat: (p) => {
          const isi = { pembayaranId: p.pembayaranId, jenis: p.jenis, kode: p.kode };
          if (p.alert) app.log.error({ ...isi, alert: true }, "webhook-xendit");
          else app.log.info(isi, "webhook-xendit");
        },
      }),
    };
  }
}

// T-017: teks S&K/Kebijakan Privasi dari berkas; versi berlaku dari dokumen_legal (`pnpm db:muat-legal`).
// Berkas/manifes rusak → API tetap jalan, rute legal 503 (gerbang grup tetap gagal tertutup).
let legal: LayananLegal | null = null;
let galatLegal: string | null = null;
if (db) {
  try {
    const berkas = await bacaDokumenLegal(env.data.LEGAL_DIR);
    legal = new LayananLegalPg({
      repo: buatRepoPersetujuanLegal(db),
      berkas,
      cacheMs: 60_000,
      lapor: (p) => {
        app.log.error(
          { legal: p, alert: "LEGAL_TEKS_TIDAK_COCOK" },
          "legal: isi berkas tidak cocok dengan hash versi berlaku (buat versi baru, jangan ubah isi)",
        );
      },
    });
  } catch (err) {
    galatLegal = (err as Error).message;
  }
}

// T-022a: rute grup memakai sesi login OTP T-016 (cookie + CSRF untuk mutasi). Login nonaktif → 401.
// T-016c: instance autentikasi yang SAMA dengan saldo & tagihan (403 CSRF / akun dibekukan / dihapus).
// T-075b: repo lingkaran dipasang ke layanan grup ("Belanja Bareng lagi" = jalur buat grup yang sama).
const repoLingkaran = db ? buatRepoLingkaran(db) : null;
const layananGrup =
  db && katalog
    ? new LayananGrup({
        repo: buatRepoGrup(db),
        katalog,
        ...(repoLingkaran ? { lingkaran: repoLingkaran } : {}),
      })
    : null;
// T-064 (KP-01): harga grup per sesi di kartu & detail (tepat satu grup berjalan, syarat terpenuhi).
const konteksHargaKatalog =
  layananGrup && autentikasiPembeli.autentikasi
    ? buatKonteksHargaSesi({
        autentikasi: autentikasiPembeli.autentikasi,
        grupTunggal: (akunId) => layananGrup.grupTunggal(akunId),
      })
    : null;
const grup: OpsiRuteGrup = {
  layanan: layananGrup,
  ...autentikasiPembeli,
  batas: {
    enumerasiPerAkunPerMenit: env.data.GRUP_BATAS_ENUMERASI_AKUN_PER_MENIT,
    enumerasiPerIpPerMenit: env.data.GRUP_BATAS_ENUMERASI_IP_PER_MENIT,
    permintaanPerAkunPerMenit: env.data.GRUP_BATAS_PERMINTAAN_AKUN_PER_MENIT,
    permintaanPerIpPerMenit: env.data.GRUP_BATAS_PERMINTAAN_IP_PER_MENIT,
    buatPerAkunPerJam: env.data.GRUP_BATAS_BUAT_AKUN_PER_JAM,
  },
};

// T-075a Lingkaran Belanja: batas teknis = env `LINGKARAN_MAKS_*` (F2-33) TANPA nilai bawaan; kosong / tidak sah →
// bagian fitur terkait gagal tertutup (503), API tetap jalan. Flag `fitur.lingkaran` di tabel konfigurasi (mati →
// 404). Ember batas laju = ember rute grup (GR-03).
const batasLingkaran = bacaBatasLingkaran(process.env);
const lingkaran: Omit<OpsiRuteLingkaran, "pembatas"> = {
  repo: repoLingkaran,
  batas: batasLingkaran.batas,
  layananGrup,
  originDiizinkan: masuk?.originDiizinkan ?? [],
  ...autentikasiPembeli,
};

let lokasi;
try {
  lokasi = await muatKonfigLokasi(env.data.LOKASI_CONFIG);
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}

// T-032: pratinjau dampak promo memakai snapshot katalog gudang PUSAT (config lokasi).
const kodePusat = lokasi?.gudang.find((g) => g.jenis === "PUSAT")?.kode ?? null;
if (admin && katalog && kodePusat) {
  admin = {
    ...admin,
    dampakPromo: sumberDampakKatalog(katalog, kodePusat, KONFIGURASI_HARGA_BAWAAN),
  };
}

// T-031: pratinjau ongkir. Butuh DB (tarif/armada/alamat) DAN config lokasi (koordinat gudang asal);
// salah satu kosong → 503 setelah login. Jarak sementara garis lurus (ONG-02), tarif ADMIN (ONG-04).
const ongkir: OpsiRuteOngkir = {
  layanan:
    db && lokasi
      ? new LayananOngkir({
          repo: buatRepoPratinjauOngkir(db),
          lokasi,
          jarak: sumberJarakGarisLurus,
          // Tanpa PII: hanya hasil, cara kirim, nama sumber jarak, jumlah unit.
          catat: (p) => {
            if (p.hasil === "OK") return;
            app.log.info({ ongkir: p }, "ongkir: pratinjau gagal");
          },
        })
      : null,
  ...autentikasiPembeli,
};

// T-033b: checkout grup / penerbitan tagihan. Butuh DB + katalog + config lokasi (ongkir antar) + kunci
// versi harga (env). Salah satu kosong → 503 setelah login. Batas usia modal P-10 dari sumber yang SAMA
// dengan worker cut-off (`batasUsiaModalP10`); tidak sah → 503 (gagal tertutup).
const batasModalP10 = batasUsiaModalP10(konfigInventory.sumber, konfigInventory.maksUmurDataMenit);
const checkout: OpsiRuteCheckout = {
  layanan:
    db && katalog && lokasi && env.data.VERSI_HARGA_KUNCI && batasModalP10 !== undefined
      ? new LayananCheckout({
          repo: buatRepoCheckout(db, {
            sumberStok: konfigInventory.sumber,
            maksUmurDataMenit: konfigInventory.maksUmurDataMenit,
          }),
          katalog,
          konfigurasiHarga: KONFIGURASI_HARGA_BAWAAN,
          lokasi,
          jarak: sumberJarakGarisLurus,
          kunciVersiHarga: env.data.VERSI_HARGA_KUNCI,
          batasUsiaModalMenit: batasModalP10,
        })
      : null,
  ...autentikasiPembeli,
};

// T-051: pesanan individu "Beli sendiri" (Xendit/COD). Kebutuhan sama dengan checkout grup; kosong → 503.
const pesananIndividu: OpsiRutePesananIndividu = {
  layanan:
    db && katalog && lokasi && env.data.VERSI_HARGA_KUNCI && batasModalP10 !== undefined
      ? new LayananPesananIndividu({
          repo: buatRepoPesananIndividu(db, {
            sumberStok: konfigInventory.sumber,
            maksUmurDataMenit: konfigInventory.maksUmurDataMenit,
          }),
          katalog,
          konfigurasiHarga: KONFIGURASI_HARGA_BAWAAN,
          lokasi,
          jarak: sumberJarakGarisLurus,
          kunciVersiHarga: env.data.VERSI_HARGA_KUNCI,
          batasUsiaModalMenit: batasModalP10,
        })
      : null,
  ...autentikasiPembeli,
};

const app = buatApp({
  lokasi,
  katalog,
  promoKatalog,
  konteksHargaKatalog,
  admin,
  masuk,
  trustProxy: env.data.TRUST_PROXY,
  saldo: { repo: repoSaldo, ...autentikasiPembeli },
  cod: { repo: db ? buatRepoCodPembeli(db) : null, ...autentikasiPembeli },
  tagihan,
  pesanan: {
    repo: db ? buatRepoStatusPesanan(db) : null,
    // T-067 (AG-09): anggota minta batal setelah jadwal grup dipindah F-21.
    mintaBatal: db ? buatRepoMintaBatalAnggota(db) : null,
    ...autentikasiPembeli,
  },
  // T-062 kode ambil drop point (H-11): butuh DB + KODE_AMBIL_KUNCI; kosong → 503 KODE_AMBIL_NONAKTIF.
  kodeAmbil: {
    repo: db && penyandiKodeAmbil ? buatRepoKodeAmbil(db, penyandiKodeAmbil) : null,
    ...autentikasiPembeli,
  },
  legal,
  webhookXendit,
  grup,
  lingkaran,
  ongkir,
  checkout,
  pesananIndividu,
  // T-052a alamat pembeli: zona alamat dari config lokasi (tanpa config → tambah alamat 503).
  alamat: { repo: db ? buatRepoAlamat(db) : null, ...autentikasiPembeli },
  // T-071 pengaturan akun H-13 + ringkasan aturan H-08.
  akun: { repo: db ? buatRepoPengaturanAkun(db) : null, ...autentikasiPembeli },
});
app.log.info({ waMode: konfigWa.mode, nodeEnv: konfigWa.nodeEnv }, "gateway WhatsApp");
if (!masuk) {
  app.log.warn(
    "Login pembeli belum dikonfigurasi (DATABASE_URL/HP_HMAC_KUNCI/OTP_KODE_KUNCI/SESI_PEMBELI_KUNCI): /api/masuk 503, rute saldo & tagihan 401",
  );
}
if (galatLegal)
  app.log.error({ legal: galatLegal }, "legal: manifes/berkas tidak bisa dibaca: rute legal 503");
else if (!legal) app.log.warn("DATABASE_URL belum diisi: rute legal & persetujuan menjawab 503");
if (!lokasi) app.log.warn("config/lokasi.json belum ada: rute zona menjawab 503");
for (const p of batasLingkaran.peringatan) {
  // Nama variabel & alasan saja (bukan nilainya).
  app.log.warn(
    { alert: "KONFIGURASI_TIDAK_VALID", env: p.env, alasan: p.alasan },
    "lingkaran: batas env kosong/tidak sah, bagian fitur terkait gagal tertutup (503)",
  );
}
if (!penyandiKodeAmbil) {
  app.log.warn(
    "KODE_AMBIL_KUNCI belum diisi: kode ambil drop point nonaktif (pembeli 503, serah hanya tanpa kode + TOTP)",
  );
}
if (!katalog) app.log.warn("DATABASE_URL belum diisi: rute katalog menjawab 503");
if (!checkout.layanan) {
  app.log.warn(
    "Checkout belum dikonfigurasi (DATABASE_URL/config lokasi/VERSI_HARGA_KUNCI): rute checkout 503",
  );
}
if (!tagihan.layanan) {
  app.log.warn(
    "Gateway pembayaran nonaktif (PEMBAYARAN_GATEWAY/DATABASE_URL): POST bayar menjawab 503",
  );
} else {
  app.log.info(
    { gateway: gatewayBayar?.nama, mode: gatewayBayar?.mode },
    "gateway pembayaran aktif",
  );
}
if (!webhookXendit.layanan) {
  app.log.warn(
    "Webhook Xendit nonaktif (gateway/token/DATABASE_URL): POST /api/webhook/xendit 503",
  );
}
if (!admin) app.log.warn("Panel admin belum dikonfigurasi (DATABASE_URL/ADMIN_*): /api/admin 503");

// T-015b: koordinat tetap dibaca dari config (M7); tabel gudang/zona/drop_point hanya cerminan
// untuk FK. Saat start, peringatkan bila cerminan belum sesuai config (tidak menahan start).
if (db && lokasi) {
  const dbLokasi = db;
  const konfigLokasi = lokasi;
  void (async () => {
    try {
      const rencana = rencanakanSinkronLokasi(konfigLokasi, await bacaStatusLokasiDb(dbLokasi), {
        multiGudangAktif: bacaMultiGudangAktif(env.data.MULTI_GUDANG_AKTIF),
      });
      if (rencana.langkah.length > 0 || rencana.konflik.length > 0) {
        app.log.warn(
          {
            selisih: rencana.langkah.map(teksPerubahanLokasi),
            konflik: rencana.konflik,
            konflikPemakaian: rencana.konflikPemakaian,
          },
          "lokasi: DB belum sesuai config/lokasi.json — jalankan `pnpm db:sinkron-lokasi`",
        );
      }
    } catch (err) {
      app.log.warn({ err }, "lokasi: cek sinkron config → DB gagal");
    }
  })();
}
// T-056 (audit B1): role DB dengan setelan per-role (mis. search_path) → tolak start. DB tidak terjangkau saat
// start tidak menggagalkan API (rute DB menjawab galat seperti biasa); hanya dicatat.
if (db) {
  try {
    await periksaSetelanPeran(db);
  } catch (err) {
    if (err instanceof GalatSetelanPeran) {
      app.log.fatal({ msg: err.message }, "API menolak start: setelan role database");
      process.exit(1);
    }
    app.log.warn(
      { type: (err as Error).name },
      "cek setelan role database gagal (DB tidak terjangkau?)",
    );
  }
}
try {
  await app.listen({ host, port: env.data.PORT });
} catch (err) {
  // Mis. EADDRINUSE / ENOTFOUND: catat terstruktur lalu keluar, jangan stack mentah.
  app.log.fatal({ err }, "API gagal listen");
  process.exit(1);
}

const berhenti = async (): Promise<void> => {
  await app.close();
  process.exit(0);
};
process.once("SIGTERM", () => void berhenti());
process.once("SIGINT", () => void berhenti());
