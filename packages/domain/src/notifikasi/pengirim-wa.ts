// Pengirim outbox WhatsApp `wa-kirim` (T-010 §3.3, §2.2; T-035). Murni orkestrasi: DB lewat `RepoPengirimWa`,
// kirim lewat port `WhatsAppGateway`, waktu dari argumen. Tanpa modul Node.
//
// JAMINAN:
// - Satu kunci outbox = paling banyak satu panggilan gateway yang mungkin sampai. Baris `pesan_wa` (UK kunci)
//   ditulis status ANTRE SEBELUM gateway dipanggil; pengirim lain yang menemukan baris ANTRE tidak mengirim
//   ulang (hasil tidak diketahui → GAGAL `HASIL_TIDAK_DIKETAHUI`, SP-03). Klaim batch memakai lease +
//   `FOR UPDATE SKIP LOCKED`, sehingga pengirim paralel tidak mengambil baris yang sama.
// - Nomor HP hanya hidup di variabel lokal `kirimSatu` dan objek pesan ke gateway. Tidak pernah masuk
//   `catat`, galat, DB, atau payload.
// - Opt-in (N-13) wajib untuk SEMUA template di katalog (T-010 §2.1 catatan: hanya OTP yang bebas opt-in,
//   dan OTP tidak lewat outbox).

import { formatTanggalLaporan, tanggalWibSah } from "../laporan/laporan-harian.js";
import {
  KATALOG_TEMPLATE_WA,
  TEKS_ALASAN_BATAL_WA,
  TEKS_ALASAN_KPI_COD_WA,
  AKHIRAN_ALASAN_LAIN_KPI_COD_WA,
  definisiTemplateWaPengirim,
  type DefinisiTemplateWa,
} from "./templat.js";
import { nasibGagalWa, WaGalat, type KelasGalatWa, type WhatsAppGateway } from "./whatsapp.js";

const DETIK_MS = 1000;
const MENIT_MS = 60_000;
const JAM_MS = 3_600_000;
const WIB_MS = 7 * JAM_MS;

// ---------------------------------------------------------------- konfigurasi (DEFAULT T-010 §2.2, N-04)

export interface KonfigPengirimWa {
  /** Jam tenang WIB untuk template tidak kritis, [mulai, selesai) dalam jam (0–23). DEFAULT 21 → 7. */
  readonly jamTenangMulai: number;
  readonly jamTenangSelesai: number;
  /** Maks pesan tidak kritis terkirim per akun per hari WIB. DEFAULT 6. */
  readonly maksTidakKritisPerHari: number;
  /** Maks percobaan untuk galat SEMENTARA. DEFAULT 8. */
  readonly maksPercobaan: number;
  /** Ukuran batch klaim. DEFAULT 50. */
  readonly ukuranBatch: number;
  /** Lease klaim (detik). DEFAULT 120. */
  readonly leaseDetik: number;
  /** Laju kirim (pesan/detik) per proses. DEFAULT 20 (`WA_KIRIM_PER_DETIK`). */
  readonly kirimPerDetik: number;
  /** Penundaan pesan template yang dijeda / kirim dijeda (menit). DEFAULT 15. */
  readonly tundaJedaMenit: number;
}

export const KONFIG_PENGIRIM_WA_BAWAAN: KonfigPengirimWa = {
  jamTenangMulai: 21,
  jamTenangSelesai: 7,
  maksTidakKritisPerHari: 6,
  maksPercobaan: 8,
  ukuranBatch: 50,
  leaseDetik: 120,
  kirimPerDetik: 20,
  tundaJedaMenit: 15,
};

// ---------------------------------------------------------------- tipe repo

export interface PesanOutboxWa {
  readonly id: string;
  readonly kunci: string;
  readonly akunId: string | null;
  /** T-041: `payload.adminId` untuk template penerima admin (WA-30). Bukan PII (id acak). */
  readonly adminId?: string | null;
  /** `payload.template` (tanpa versi). */
  readonly template: string;
  readonly percobaan: number;
  readonly kedaluwarsaPesan: Date | null;
  /** `payload.parameter` mentah (hanya id / nominal / kode alasan; tanpa PII). */
  readonly parameter: Readonly<Record<string, unknown>>;
  /** `payload.ref`. */
  readonly ref: { readonly jenis: string; readonly id: string } | null;
}

export interface PenerimaWa {
  /** `akun.status`; nomor dianonimkan → `DIHAPUS`. */
  readonly status: string;
  readonly optin: boolean;
  readonly waTidakTersedia: boolean;
  readonly pengingatAjak: boolean;
  /** Jumlah pesan WA TIDAK kritis yang sudah TERKIRIM ke akun ini pada hari WIB berjalan. */
  readonly terkirimTidakKritisHariIni: number;
}

/** Data tampilan yang diambil tepat sebelum kirim (tanpa PII orang lain). */
export interface KonteksWa {
  readonly namaGrup: string | null;
  readonly kodeGrup: string | null;
  /** id `peserta_grup` milik penerima (tombol `/pesanan/{id}`). */
  readonly pesertaId: string | null;
  readonly kedaluwarsaTagihan: Date | null;
  readonly cutOffPada: Date | null;
  /** Batas terbit tagihan = cut_off − `invoice.ttl_menit` (A-04, K-39). */
  readonly batasTerbit: Date | null;
  /** Mulai slot kirim grup (WIB, instan UTC). */
  readonly slotMulai: Date | null;
  /** Batas tahan F-13 = mulai slot − `menit_siap_picking` (T-039, 0016); null = kolom kosong → mulai slot. */
  readonly batasTahan: Date | null;
  readonly jadwalBaru: { readonly mulai: Date; readonly selesai: Date } | null;
  readonly namaDropPoint: string | null;
  readonly namaProduk: string | null;
  /** T-053a: slot kirim pesanan individu (`pesanan_individu` → `slot_kirim`, WIB); kosong untuk grup. */
  readonly jadwalKirim?: { readonly mulai: Date; readonly selesai: Date } | null;
}

export type HasilMulaiKirim =
  /** Baris `pesan_wa` baru dibuat; pengirim ini satu-satunya yang boleh memanggil gateway. */
  | "LANJUT"
  /** Kunci sudah terkirim sebelumnya; outbox ditandai TERKIRIM oleh repo. */
  | "SUDAH_TERKIRIM"
  /** Percobaan sebelumnya berhenti di tengah (hasil tidak diketahui); outbox GAGAL oleh repo. */
  | "TIDAK_DIKETAHUI"
  /** Lease sudah diambil pengirim lain / status bukan MENUNGGU. */
  | "LEASE_HILANG";

export type AlasanTidakDikirim =
  | "BASI"
  | "JAM_TENANG_BASI"
  | "BATAS_HARIAN"
  | "TANPA_OPTIN"
  | "OPT_OUT"
  | "NOMOR_TIDAK_WA"
  | "PENERIMA_TIDAK_AKTIF"
  | "DIBLOKIR_SANDBOX";

export interface RepoPengirimWa {
  /** Jeda aktif: `semua` (OTENTIKASI/KEBIJAKAN) dan nama template yang dijeda. */
  jeda(): Promise<{ readonly semua: boolean; readonly template: ReadonlySet<string> }>;
  pasangJeda(cakupan: "SEMUA" | `template:${string}`, alasan: KelasGalatWa): Promise<void>;
  klaim(o: {
    readonly pemegang: string;
    readonly batas: number;
    readonly leaseDetik: number;
    readonly sekarang: Date;
  }): Promise<readonly PesanOutboxWa[]>;
  /** Lepas lease tanpa mengubah hal lain. */
  lepas(id: string, pemegang: string): Promise<void>;
  penerima(akunId: string, awalHariWib: Date): Promise<PenerimaWa | null>;
  konteks(p: PesanOutboxWa): Promise<KonteksWa>;
  /** Nomor E.164 penerima, HANYA untuk dikirim ke gateway (jangan disimpan/dicatat). */
  nomor(akunId: string): Promise<string | null>;
  /** T-041: status admin penerima template admin (`admin.status`); null = tidak ada. */
  penerimaAdmin(adminId: string): Promise<{ readonly status: string } | null>;
  /** T-041: nomor E.164 admin, HANYA untuk gateway (jangan disimpan/dicatat). */
  nomorAdmin(adminId: string): Promise<string | null>;
  /** outbox → KEDALUWARSA + alasan (hanya bila masih dipegang). */
  tidakDikirim(
    p: PesanOutboxWa,
    pemegang: string,
    alasan: AlasanTidakDikirim,
    sekarang: Date,
  ): Promise<void>;
  /** Tunda tanpa kirim (jam tenang / jeda): kirim_setelah baru, lease dilepas. */
  tunda(p: PesanOutboxWa, pemegang: string, kirimSetelah: Date): Promise<void>;
  mulaiKirim(
    p: PesanOutboxWa,
    pemegang: string,
    def: DefinisiTemplateWa,
    sekarang: Date,
  ): Promise<HasilMulaiKirim>;
  selesaiKirim(
    p: PesanOutboxWa,
    hasil: { readonly idPesanPenyedia: string; readonly mode: WhatsAppGateway["mode"] },
    sekarang: Date,
  ): Promise<void>;
  /**
   * Galat kirim. `ulangPada` terisi = baris `pesan_wa` ANTRE dihapus dan outbox dijadwalkan ulang;
   * kosong = final (outbox GAGAL / KEDALUWARSA bila `alasan`).
   */
  gagal(
    p: PesanOutboxWa,
    pemegang: string,
    o: {
      readonly kode: string;
      readonly ulangPada: Date | null;
      readonly naikPercobaan: boolean;
      readonly alasan?: AlasanTidakDikirim;
      readonly tandaiNomorTidakWa?: boolean;
    },
    sekarang: Date,
  ): Promise<void>;
}

/** Peristiwa log/metrik. TANPA nomor HP, nama, alamat, parameter pesan. */
export interface PeristiwaPengirimWa {
  readonly kode:
    | "WA_TERKIRIM"
    | "WA_TIDAK_DIKIRIM"
    | "WA_DITUNDA"
    | "WA_DIULANG"
    | "WA_GAGAL"
    | "WA_DILEWATI"
    | "WA_JEDA";
  readonly outboxId?: string;
  readonly template?: string;
  readonly alasan?: string;
  readonly kelas?: KelasGalatWa;
  readonly kodePenyedia?: string;
  /** true = alert operasional (WA_TEMPLATE / WA_TOKEN / WA_KEBIJAKAN). */
  readonly alert?: string;
}

export interface DependensiPengirimWa {
  readonly repo: RepoPengirimWa;
  readonly gateway: WhatsAppGateway;
  readonly pemegang: string;
  readonly jam: () => Date;
  readonly konfig?: Partial<KonfigPengirimWa>;
  readonly catat?: (p: PeristiwaPengirimWa) => void;
  /** Tidur antar kirim (pembatas laju). Domain tanpa timer: wajib disuntik pemanggil. */
  readonly tidur: (ms: number) => Promise<void>;
  /** Acak [0,1) untuk jitter. */
  readonly acak?: () => number;
}

export interface HasilBatchWa {
  readonly diklaim: number;
  readonly terkirim: number;
  readonly tidakDikirim: number;
  readonly ditunda: number;
  readonly diulang: number;
  readonly gagal: number;
  readonly dijeda: boolean;
}

// ---------------------------------------------------------------- fungsi murni

const jamWibDari = (t: Date) => new Date(t.getTime() + WIB_MS).getUTCHours();

/** Awal hari WIB (instan UTC). */
export function awalHariWibWa(t: Date): Date {
  const w = new Date(t.getTime() + WIB_MS);
  return new Date(Date.UTC(w.getUTCFullYear(), w.getUTCMonth(), w.getUTCDate()) - WIB_MS);
}

/** Dalam jam tenang [mulai, selesai) WIB? (mendukung lintas tengah malam). */
export function dalamJamTenang(
  t: Date,
  k: Pick<KonfigPengirimWa, "jamTenangMulai" | "jamTenangSelesai">,
) {
  const j = jamWibDari(t);
  if (k.jamTenangMulai === k.jamTenangSelesai) return false;
  return k.jamTenangMulai > k.jamTenangSelesai
    ? j >= k.jamTenangMulai || j < k.jamTenangSelesai
    : j >= k.jamTenangMulai && j < k.jamTenangSelesai;
}

/** Instan pertama setelah `t` saat jam tenang berakhir (jam `selesai`:00 WIB). */
export function akhirJamTenang(t: Date, jamSelesai: number): Date {
  const awal = awalHariWibWa(t).getTime() + jamSelesai * JAM_MS;
  return new Date(awal > t.getTime() ? awal : awal + 24 * JAM_MS);
}

export type KeputusanKirimWa =
  | { readonly jenis: "KIRIM" }
  | { readonly jenis: "TIDAK_DIKIRIM"; readonly alasan: AlasanTidakDikirim }
  | { readonly jenis: "TUNDA"; readonly kirimSetelah: Date };

/** Urutan evaluasi T-010 §2.2 (tanpa jeda penerima & anggaran: SP-05). */
export function evaluasiKirimWa(
  p: Pick<PesanOutboxWa, "kedaluwarsaPesan">,
  def: DefinisiTemplateWa,
  penerima: PenerimaWa | null,
  sekarang: Date,
  k: Pick<KonfigPengirimWa, "jamTenangMulai" | "jamTenangSelesai" | "maksTidakKritisPerHari">,
): KeputusanKirimWa {
  if (penerima?.status !== "AKTIF") {
    return { jenis: "TIDAK_DIKIRIM", alasan: "PENERIMA_TIDAK_AKTIF" };
  }
  if (!penerima.optin) return { jenis: "TIDAK_DIKIRIM", alasan: "TANPA_OPTIN" };
  if (def.pengingatAjak && !penerima.pengingatAjak) {
    return { jenis: "TIDAK_DIKIRIM", alasan: "OPT_OUT" };
  }
  if (penerima.waTidakTersedia) return { jenis: "TIDAK_DIKIRIM", alasan: "NOMOR_TIDAK_WA" };
  const basi = p.kedaluwarsaPesan;
  if (basi !== null && sekarang.getTime() >= basi.getTime()) {
    return { jenis: "TIDAK_DIKIRIM", alasan: "BASI" };
  }
  if (!def.kritis) {
    if (dalamJamTenang(sekarang, k)) {
      const setelah = akhirJamTenang(sekarang, k.jamTenangSelesai);
      if (basi !== null && setelah.getTime() >= basi.getTime()) {
        return { jenis: "TIDAK_DIKIRIM", alasan: "JAM_TENANG_BASI" };
      }
      return { jenis: "TUNDA", kirimSetelah: setelah };
    }
    if (penerima.terkirimTidakKritisHariIni >= k.maksTidakKritisPerHari) {
      return { jenis: "TIDAK_DIKIRIM", alasan: "BATAS_HARIAN" };
    }
  }
  return { jenis: "KIRIM" };
}

/**
 * Evaluasi template ber-penerima ADMIN (T-041, LH-04): admin wajib AKTIF; tanpa opt-in pembeli (N-13) dan tanpa
 * batas harian per akun; basi & jam tenang (template tidak kritis) tetap berlaku seperti §2.2.
 */
export function evaluasiKirimWaAdmin(
  p: Pick<PesanOutboxWa, "kedaluwarsaPesan">,
  def: DefinisiTemplateWa,
  admin: { readonly status: string } | null,
  sekarang: Date,
  k: Pick<KonfigPengirimWa, "jamTenangMulai" | "jamTenangSelesai">,
): KeputusanKirimWa {
  if (admin?.status !== "AKTIF") return { jenis: "TIDAK_DIKIRIM", alasan: "PENERIMA_TIDAK_AKTIF" };
  const basi = p.kedaluwarsaPesan;
  if (basi !== null && sekarang.getTime() >= basi.getTime()) {
    return { jenis: "TIDAK_DIKIRIM", alasan: "BASI" };
  }
  if (!def.kritis && dalamJamTenang(sekarang, k)) {
    const setelah = akhirJamTenang(sekarang, k.jamTenangSelesai);
    if (basi !== null && setelah.getTime() >= basi.getTime()) {
      return { jenis: "TIDAK_DIKIRIM", alasan: "JAM_TENANG_BASI" };
    }
    return { jenis: "TUNDA", kirimSetelah: setelah };
  }
  return { jenis: "KIRIM" };
}

/** Jeda ulang galat SEMENTARA: 15 dtk × 2^(n−1), maks 10 menit, jitter ±20% (T-010 §3.3). */
export function jedaUlangWaMs(percobaanKe: number, acak: number): number {
  const n = Math.max(1, Math.floor(percobaanKe));
  const dasar = Math.min(15 * DETIK_MS * 2 ** (n - 1), 10 * MENIT_MS);
  const faktor = 0.8 + 0.4 * Math.min(Math.max(acak, 0), 1);
  return Math.round(dasar * faktor);
}

/** Karakter kendali (U+0000–U+001F, U+007F) dibangun dari kode agar regex literal tidak memuatnya. */
const POLA_KENDALI = new RegExp(
  `[${String.fromCharCode(0)}-${String.fromCharCode(31)}${String.fromCharCode(127)}]+`,
  "g",
);

/** Potong ke maks `n` code point (nama grup/produk: aksara Latin; emoji gabungan boleh terpotong). */
function potong(s: string, n: number): string {
  return Array.from(s).slice(0, n).join("").trim();
}

const POLA_URL = /(https?:\/\/|www\.|wa\.me|[a-z0-9-]+\.(com|id|net|org|me|co|link|ly)\b)/i;
const POLA_DERET_ANGKA = /\d{6,}/;

/**
 * T-075a: teks bebas buatan pengguna (nama grup / nama lingkaran) dirapikan ke satu baris: karakter kendali
 * (baris baru, tab, …) jadi spasi, spasi beruntun disatukan, lalu di-trim. Aturan SAMA dengan sanitasi WA.
 */
export function rapikanTeksSatuBaris(s: string): string {
  return s.replace(POLA_KENDALI, " ").replace(/\s+/g, " ").trim();
}

/** T-010 §1.1: true bila teks memuat pola URL atau deret angka ≥ 6 (nomor HP/link disisipkan lewat nama). */
export function memuatUrlAtauNomor(s: string): boolean {
  return POLA_URL.test(s) || POLA_DERET_ANGKA.test(s.replace(/[\s.-]/g, ""));
}

/**
 * Sanitasi nama grup untuk variabel WA (T-010 §1.1): buang baris baru/tab, maks 30 karakter, tolak URL dan
 * deret angka ≥ 6 (nomor HP/link lewat nama grup). Kosong/ditolak → "Belanja Bareng" (TC-NJ-26).
 */
export function sanitasiNamaGrupWa(nama: string | null | undefined): string {
  const BAWAAN = "Belanja Bareng";
  if (typeof nama !== "string") return BAWAAN;
  const bersih = nama.replace(POLA_KENDALI, " ").replace(/\s+/g, " ").trim();
  if (
    bersih === "" ||
    POLA_URL.test(bersih) ||
    POLA_DERET_ANGKA.test(bersih.replace(/[\s.-]/g, ""))
  ) {
    return BAWAAN;
  }
  return potong(bersih, 30);
}

/** Teks bebas pendek (nama produk / drop point): satu baris, maks `maks` karakter, tanpa URL/nomor. */
function teksAman(s: string | null, maks: number): string | null {
  if (s === null) return null;
  const bersih = s.replace(POLA_KENDALI, " ").replace(/\s+/g, " ").trim();
  if (
    bersih === "" ||
    POLA_URL.test(bersih) ||
    POLA_DERET_ANGKA.test(bersih.replace(/[\s.-]/g, ""))
  ) {
    return null;
  }
  return potong(bersih, maks);
}

const dua = (n: number) => String(n).padStart(2, "0");
const BULAN = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];

/** "14.30" (WIB). */
export function formatJamWibWa(t: Date): string {
  const w = new Date(t.getTime() + WIB_MS);
  return `${dua(w.getUTCHours())}.${dua(w.getUTCMinutes())}`;
}

/** "14 Des pukul 08.00" (WIB). */
export function formatTanggalJamWibWa(t: Date): string {
  const w = new Date(t.getTime() + WIB_MS);
  return `${String(w.getUTCDate())} ${BULAN[w.getUTCMonth()] ?? ""} pukul ${formatJamWibWa(t)}`;
}

/** Bilangan bulat ribuan bertitik: 125000 → "125.000" (untuk "Rp{{n}}" dan "{{n}} poin"). */
export function formatAngkaWa(n: number): string {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

const bulatPositif = (v: unknown): number | null =>
  typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : null;
/** Hitungan laporan (WA-30): 0 sah ("0 grup tutup"). */
const bulatNonNeg = (v: unknown): number | null =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null;

function waktuParam(v: unknown): Date | null {
  if (typeof v !== "string") return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? new Date(t) : null;
}

export type HasilSusunWa =
  | {
      readonly ok: true;
      readonly parameterBody: readonly string[];
      readonly parameterTombolUrl: string | undefined;
    }
  | { readonly ok: false; readonly kode: "PARAMETER_TIDAK_LENGKAP"; readonly parameter: string };

/** Isi {{1}}..{{n}} + sufiks tombol dari payload & konteks. Nilai kosong → tidak dikirim (tanpa tebakan). */
export function susunParameterWa(
  def: DefinisiTemplateWa,
  parameter: Readonly<Record<string, unknown>>,
  k: KonteksWa,
): HasilSusunWa {
  const nilai: string[] = [];
  for (const nama of def.parameter) {
    let v: string | null = null;
    switch (nama) {
      case "namaGrup":
        v = sanitasiNamaGrupWa(k.namaGrup);
        break;
      case "jumlahAkun": {
        const n = bulatPositif(parameter["kurangAkun"]);
        v = n === null ? null : String(n);
        break;
      }
      case "kurangRp": {
        const n = bulatPositif(parameter["kurangRp"]);
        v = n === null ? null : formatAngkaWa(n);
        break;
      }
      case "jamBatas":
      case "jamKeluar": {
        const t = waktuParam(parameter["batasPada"]) ?? k.batasTerbit;
        v = t === null ? null : formatJamWibWa(t);
        break;
      }
      case "jamKedaluwarsa":
        v = k.kedaluwarsaTagihan === null ? null : formatJamWibWa(k.kedaluwarsaTagihan);
        break;
      case "jamTutup":
        v = k.cutOffPada === null ? null : formatJamWibWa(k.cutOffPada);
        break;
      case "nominalRp":
      case "poin": {
        const n = bulatPositif(parameter["nominalRp"]);
        v = n === null ? null : formatAngkaWa(n);
        break;
      }
      case "alasan": {
        const kode = parameter["alasan"];
        v = typeof kode === "string" ? (TEKS_ALASAN_BATAL_WA[kode] ?? null) : null;
        break;
      }
      case "waktuKabar":
        // F-13: batas tahan = mulai slot − menit siap picking (T-039); kolom kosong → mulai slot (DEFAULT J-10).
        {
          const batas = k.batasTahan ?? k.slotMulai;
          v = batas === null ? null : formatTanggalJamWibWa(batas);
        }
        break;
      case "jadwalBaru":
        v =
          k.jadwalBaru === null
            ? null
            : `${formatTanggalJamWibWa(k.jadwalBaru.mulai)}–${formatJamWibWa(k.jadwalBaru.selesai)} WIB`;
        break;
      case "jadwalKirim":
        v =
          k.jadwalKirim === null || k.jadwalKirim === undefined
            ? null
            : `${formatTanggalJamWibWa(k.jadwalKirim.mulai)}–${formatJamWibWa(k.jadwalKirim.selesai)}`;
        break;
      case "namaDropPoint":
        v = teksAman(k.namaDropPoint, 40);
        break;
      case "namaProduk":
        v = teksAman(k.namaProduk, 60);
        break;
      case "tanggalLaporan": {
        const t = parameter["tanggal"];
        v = tanggalWibSah(t) ? formatTanggalLaporan(t) : null;
        break;
      }
      case "tanggalCod": {
        const t = parameter["tanggal"];
        v = tanggalWibSah(t) ? formatTanggalLaporan(t) : null;
        break;
      }
      case "alasanKpiCod": {
        const kode = parameter["alasanKpi"];
        const teks =
          typeof kode === "string" && Object.hasOwn(TEKS_ALASAN_KPI_COD_WA, kode)
            ? (TEKS_ALASAN_KPI_COD_WA[kode] ?? null)
            : null;
        v =
          teks === null
            ? null
            : parameter["alasanLain"] === true
              ? `${teks}${AKHIRAN_ALASAN_LAIN_KPI_COD_WA}`
              : teks;
        break;
      }
      case "jumlahGrupTutup":
      case "jumlahPesanan":
      case "jumlahButir": {
        const kunci =
          nama === "jumlahGrupTutup" ? "grupTutup" : nama === "jumlahPesanan" ? "pesanan" : "butir";
        const n = bulatNonNeg(parameter[kunci]);
        v = n === null ? null : formatAngkaWa(n);
        break;
      }
    }
    if (v === null || v === "")
      return { ok: false, kode: "PARAMETER_TIDAK_LENGKAP", parameter: nama };
    nilai.push(v);
  }
  let tombol: string | undefined;
  if (def.tombol === "grup") {
    if (k.kodeGrup === null || !/^[A-HJ-NP-Z2-9]{6}$/.test(k.kodeGrup)) {
      return { ok: false, kode: "PARAMETER_TIDAK_LENGKAP", parameter: "tombol" };
    }
    tombol = k.kodeGrup;
  } else if (def.tombol === "pesanan") {
    if (k.pesertaId === null) {
      return { ok: false, kode: "PARAMETER_TIDAK_LENGKAP", parameter: "tombol" };
    }
    tombol = k.pesertaId;
  }
  return { ok: true, parameterBody: nilai, parameterTombolUrl: tombol };
}

// ---------------------------------------------------------------- orkestrasi

/** Satu putaran pengirim: klaim batch → evaluasi → kirim. Aman dijalankan paralel di banyak proses. */
export async function kirimBatchWa(d: DependensiPengirimWa): Promise<HasilBatchWa> {
  const k: KonfigPengirimWa = { ...KONFIG_PENGIRIM_WA_BAWAAN, ...d.konfig };
  const catat = d.catat ?? (() => undefined);
  const tidur = d.tidur;
  const acak = d.acak ?? Math.random;
  const hasil = {
    diklaim: 0,
    terkirim: 0,
    tidakDikirim: 0,
    ditunda: 0,
    diulang: 0,
    gagal: 0,
    dijeda: false,
  };

  const jeda = await d.repo.jeda();
  if (jeda.semua) {
    catat({ kode: "WA_JEDA", alasan: "SEMUA" });
    return { ...hasil, dijeda: true };
  }
  const templateDijeda = new Set(jeda.template);
  const batch = await d.repo.klaim({
    pemegang: d.pemegang,
    batas: k.ukuranBatch,
    leaseDetik: k.leaseDetik,
    sekarang: d.jam(),
  });
  hasil.diklaim = batch.length;
  const jarakMs = k.kirimPerDetik > 0 ? Math.ceil(1000 / k.kirimPerDetik) : 0;
  let kirimTerakhir = 0;

  for (const [i, p] of batch.entries()) {
    if (hasil.dijeda) {
      // OTENTIKASI/KEBIJAKAN di tengah batch: sisa dilepas, diambil lagi setelah jeda dibuka.
      await d.repo.lepas(p.id, d.pemegang);
      continue;
    }
    const sekarang = d.jam();
    const def = definisiTemplateWaPengirim(p.template);
    if (def === null) {
      await d.repo.gagal(
        p,
        d.pemegang,
        { kode: "TEMPLATE_TIDAK_DIKENAL", ulangPada: null, naikPercobaan: false },
        sekarang,
      );
      hasil.gagal++;
      catat({ kode: "WA_GAGAL", outboxId: p.id, alasan: "TEMPLATE_TIDAK_DIKENAL" });
      continue;
    }
    if (templateDijeda.has(def.nama)) {
      await d.repo.tunda(p, d.pemegang, new Date(sekarang.getTime() + k.tundaJedaMenit * MENIT_MS));
      hasil.ditunda++;
      catat({ kode: "WA_DITUNDA", outboxId: p.id, template: def.nama, alasan: "TEMPLATE_DIJEDA" });
      continue;
    }
    if (def.penerima === "admin") {
      const r = await kirimAdmin(d, k, p, def, sekarang, i, kirimTerakhir, jarakMs);
      kirimTerakhir = r.kirimTerakhir;
      if (r.hitung !== null) hasil[r.hitung]++;
      if (r.jedaSemua) hasil.dijeda = true;
      if (r.jedaTemplate) templateDijeda.add(def.nama);
      catat(r.peristiwa);
      continue;
    }
    if (p.akunId === null) {
      await d.repo.tidakDikirim(p, d.pemegang, "PENERIMA_TIDAK_AKTIF", sekarang);
      hasil.tidakDikirim++;
      catat({
        kode: "WA_TIDAK_DIKIRIM",
        outboxId: p.id,
        template: def.nama,
        alasan: "PENERIMA_TIDAK_AKTIF",
      });
      continue;
    }
    const penerima = await d.repo.penerima(p.akunId, awalHariWibWa(sekarang));
    const keputusan = evaluasiKirimWa(p, def, penerima, sekarang, k);
    if (keputusan.jenis === "TIDAK_DIKIRIM") {
      await d.repo.tidakDikirim(p, d.pemegang, keputusan.alasan, sekarang);
      hasil.tidakDikirim++;
      catat({
        kode: "WA_TIDAK_DIKIRIM",
        outboxId: p.id,
        template: def.nama,
        alasan: keputusan.alasan,
      });
      continue;
    }
    if (keputusan.jenis === "TUNDA") {
      await d.repo.tunda(p, d.pemegang, keputusan.kirimSetelah);
      hasil.ditunda++;
      catat({ kode: "WA_DITUNDA", outboxId: p.id, template: def.nama, alasan: "JAM_TENANG" });
      continue;
    }

    const konteks = await d.repo.konteks(p);
    const susun = susunParameterWa(def, p.parameter, konteks);
    if (!susun.ok) {
      await d.repo.gagal(
        p,
        d.pemegang,
        { kode: susun.kode, ulangPada: null, naikPercobaan: false },
        sekarang,
      );
      hasil.gagal++;
      catat({
        kode: "WA_GAGAL",
        outboxId: p.id,
        template: def.nama,
        alasan: `${susun.kode}:${susun.parameter}`,
      });
      continue;
    }
    const nomor = await d.repo.nomor(p.akunId);
    if (nomor === null) {
      await d.repo.tidakDikirim(p, d.pemegang, "PENERIMA_TIDAK_AKTIF", sekarang);
      hasil.tidakDikirim++;
      catat({
        kode: "WA_TIDAK_DIKIRIM",
        outboxId: p.id,
        template: def.nama,
        alasan: "PENERIMA_TIDAK_AKTIF",
      });
      continue;
    }

    const mulai = await d.repo.mulaiKirim(p, d.pemegang, def, sekarang);
    if (mulai !== "LANJUT") {
      if (mulai === "SUDAH_TERKIRIM") hasil.terkirim++;
      else if (mulai === "TIDAK_DIKETAHUI") hasil.gagal++;
      catat({ kode: "WA_DILEWATI", outboxId: p.id, template: def.nama, alasan: mulai });
      continue;
    }

    // Pembatas laju per proses (T-010 §3.3 langkah 5).
    if (jarakMs > 0 && i > 0) {
      const sisa = kirimTerakhir + jarakMs - d.jam().getTime();
      if (sisa > 0) await tidur(sisa);
    }
    kirimTerakhir = d.jam().getTime();

    try {
      const r = await d.gateway.kirimTemplate({
        nomorE164: nomor,
        namaTemplate: def.nama,
        bahasa: "id",
        parameterBody: susun.parameterBody,
        ...(susun.parameterTombolUrl === undefined
          ? {}
          : { parameterTombolUrl: susun.parameterTombolUrl }),
        kunciIdempotensi: p.kunci,
      });
      await d.repo.selesaiKirim(
        p,
        { idPesanPenyedia: r.idPesanPenyedia, mode: d.gateway.mode },
        d.jam(),
      );
      hasil.terkirim++;
      catat({ kode: "WA_TERKIRIM", outboxId: p.id, template: def.nama });
    } catch (e) {
      const t = await tanganiGalat(d, k, p, def, e, acak);
      hasil[t.hitung]++;
      if (t.jedaSemua) hasil.dijeda = true;
      if (t.jedaTemplate) templateDijeda.add(def.nama);
      catat(t.peristiwa);
    }
  }
  return hasil;
}

const POLA_UUID_ADMIN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface HasilKirimAdmin {
  /** null = lease hilang (diambil pengirim lain): tidak dihitung, sama seperti jalur pembeli. */
  readonly hitung: "terkirim" | "tidakDikirim" | "ditunda" | "diulang" | "gagal" | null;
  readonly peristiwa: PeristiwaPengirimWa;
  readonly kirimTerakhir: number;
  readonly jedaSemua?: boolean;
  readonly jedaTemplate?: boolean;
}

/**
 * Satu pesan template ADMIN (T-041). Jalur sama dengan pembeli (mulaiKirim sebelum gateway → satu kunci paling
 * banyak satu kirim, galat lewat `tanganiGalat`), hanya penerima & nomor dari tabel `admin`.
 */
async function kirimAdmin(
  d: DependensiPengirimWa,
  k: KonfigPengirimWa,
  pesan: PesanOutboxWa,
  def: DefinisiTemplateWa,
  sekarang: Date,
  urutan: number,
  kirimTerakhirSebelum: number,
  jarakMs: number,
): Promise<HasilKirimAdmin> {
  // Penerima admin bukan akun pembeli: `akun_id` apa pun di baris outbox diabaikan, sehingga `pesan_wa`
  // (mulaiKirim) & jejak lain tidak pernah menautkan kiriman admin ke akun pembeli.
  const p: PesanOutboxWa = { ...pesan, akunId: null };
  let kirimTerakhir = kirimTerakhirSebelum;
  const dasar = { outboxId: p.id, template: def.nama };
  const adminId =
    typeof p.adminId === "string" && POLA_UUID_ADMIN.test(p.adminId) ? p.adminId : null;
  const tidak = async (alasan: AlasanTidakDikirim): Promise<HasilKirimAdmin> => {
    await d.repo.tidakDikirim(p, d.pemegang, alasan, sekarang);
    return {
      hitung: "tidakDikirim",
      kirimTerakhir,
      peristiwa: { kode: "WA_TIDAK_DIKIRIM", ...dasar, alasan },
    };
  };
  if (adminId === null) return tidak("PENERIMA_TIDAK_AKTIF");
  const keputusan = evaluasiKirimWaAdmin(p, def, await d.repo.penerimaAdmin(adminId), sekarang, k);
  if (keputusan.jenis === "TIDAK_DIKIRIM") return tidak(keputusan.alasan);
  if (keputusan.jenis === "TUNDA") {
    await d.repo.tunda(p, d.pemegang, keputusan.kirimSetelah);
    return {
      hitung: "ditunda",
      kirimTerakhir,
      peristiwa: { kode: "WA_DITUNDA", ...dasar, alasan: "JAM_TENANG" },
    };
  }
  const kosong: KonteksWa = {
    namaGrup: null,
    kodeGrup: null,
    pesertaId: null,
    kedaluwarsaTagihan: null,
    cutOffPada: null,
    batasTerbit: null,
    slotMulai: null,
    batasTahan: null,
    jadwalBaru: null,
    namaDropPoint: null,
    namaProduk: null,
  };
  const susun = susunParameterWa(def, p.parameter, kosong);
  if (!susun.ok) {
    await d.repo.gagal(
      p,
      d.pemegang,
      { kode: susun.kode, ulangPada: null, naikPercobaan: false },
      sekarang,
    );
    return {
      hitung: "gagal",
      kirimTerakhir,
      peristiwa: { kode: "WA_GAGAL", ...dasar, alasan: `${susun.kode}:${susun.parameter}` },
    };
  }
  const nomor = await d.repo.nomorAdmin(adminId);
  if (nomor === null) return tidak("PENERIMA_TIDAK_AKTIF");
  const mulai = await d.repo.mulaiKirim(p, d.pemegang, def, sekarang);
  if (mulai !== "LANJUT") {
    return {
      hitung:
        mulai === "SUDAH_TERKIRIM" ? "terkirim" : mulai === "TIDAK_DIKETAHUI" ? "gagal" : null,
      kirimTerakhir,
      peristiwa: { kode: "WA_DILEWATI", ...dasar, alasan: mulai },
    };
  }
  if (jarakMs > 0 && urutan > 0) {
    const sisa = kirimTerakhir + jarakMs - d.jam().getTime();
    if (sisa > 0) await d.tidur(sisa);
  }
  kirimTerakhir = d.jam().getTime();
  try {
    const r = await d.gateway.kirimTemplate({
      nomorE164: nomor,
      namaTemplate: def.nama,
      bahasa: "id",
      parameterBody: susun.parameterBody,
      kunciIdempotensi: p.kunci,
    });
    await d.repo.selesaiKirim(
      p,
      { idPesanPenyedia: r.idPesanPenyedia, mode: d.gateway.mode },
      d.jam(),
    );
    return { hitung: "terkirim", kirimTerakhir, peristiwa: { kode: "WA_TERKIRIM", ...dasar } };
  } catch (e) {
    const t = await tanganiGalat(d, k, p, def, e, d.acak ?? Math.random);
    return {
      hitung: t.hitung,
      kirimTerakhir,
      peristiwa: t.peristiwa,
      ...(t.jedaSemua ? { jedaSemua: true } : {}),
      ...(t.jedaTemplate ? { jedaTemplate: true } : {}),
    };
  }
}

interface HasilTangani {
  readonly hitung: "diulang" | "gagal" | "tidakDikirim";
  readonly peristiwa: PeristiwaPengirimWa;
  readonly jedaSemua?: boolean;
  readonly jedaTemplate?: boolean;
}

async function tanganiGalat(
  d: DependensiPengirimWa,
  k: KonfigPengirimWa,
  p: PesanOutboxWa,
  def: DefinisiTemplateWa,
  e: unknown,
  acak: () => number,
): Promise<HasilTangani> {
  const sekarang = d.jam();
  const dasar = { outboxId: p.id, template: def.nama };
  const final = async (
    kode: string,
    extra: { alasan?: AlasanTidakDikirim; tandaiNomorTidakWa?: boolean } = {},
  ) =>
    d.repo.gagal(p, d.pemegang, { kode, ulangPada: null, naikPercobaan: true, ...extra }, sekarang);
  const ulang = async (kode: string, ulangPada: Date, naik: boolean) =>
    d.repo.gagal(p, d.pemegang, { kode, ulangPada, naikPercobaan: naik }, sekarang);
  const masihSempat = (t: Date) =>
    p.kedaluwarsaPesan === null || t.getTime() < p.kedaluwarsaPesan.getTime();

  if (!(e instanceof WaGalat)) {
    // Bukan galat penyedia (bug adapter): hasil tidak diketahui → tidak dikirim ulang.
    await final("GALAT_INTERNAL");
    return { hitung: "gagal", peristiwa: { kode: "WA_GAGAL", ...dasar, alasan: "GALAT_INTERNAL" } };
  }
  const info = {
    ...dasar,
    kelas: e.kelas,
    ...(e.kodePenyedia === undefined ? {} : { kodePenyedia: e.kodePenyedia }),
  };
  const nasib = nasibGagalWa(e);
  switch (e.kelas) {
    case "SEMENTARA": {
      if (nasib === "TIDAK_DIKETAHUI") {
        // Timeout/jaringan: pesan MUNGKIN sampai. Tidak dikirim ulang (satu kunci = paling banyak satu, SP-03).
        await final("HASIL_TIDAK_DIKETAHUI");
        return {
          hitung: "gagal",
          peristiwa: { kode: "WA_GAGAL", ...info, alasan: "HASIL_TIDAK_DIKETAHUI" },
        };
      }
      const ke = p.percobaan + 1;
      const pada = new Date(sekarang.getTime() + jedaUlangWaMs(ke, acak()));
      if (ke >= k.maksPercobaan || !masihSempat(pada)) {
        await final("SEMENTARA_HABIS");
        return {
          hitung: "gagal",
          peristiwa: { kode: "WA_GAGAL", ...info, alasan: "SEMENTARA_HABIS" },
        };
      }
      await ulang("SEMENTARA", pada, true);
      return { hitung: "diulang", peristiwa: { kode: "WA_DIULANG", ...info } };
    }
    case "BATAS": {
      if (nasib === "TIDAK_DIKETAHUI") {
        await final("HASIL_TIDAK_DIKETAHUI");
        return {
          hitung: "gagal",
          peristiwa: { kode: "WA_GAGAL", ...info, alasan: "HASIL_TIDAK_DIKETAHUI" },
        };
      }
      const detik = e.tundaDetik !== undefined && e.tundaDetik > 0 ? e.tundaDetik : 60;
      const pada = new Date(sekarang.getTime() + detik * DETIK_MS);
      if (!masihSempat(pada)) {
        await final("BATAS_BASI", { alasan: "BASI" });
        return {
          hitung: "tidakDikirim",
          peristiwa: { kode: "WA_TIDAK_DIKIRIM", ...info, alasan: "BASI" },
        };
      }
      await ulang("BATAS", pada, false);
      return { hitung: "diulang", peristiwa: { kode: "WA_DIULANG", ...info } };
    }
    case "PENERIMA": {
      if (e.kodePenyedia === "DIBLOKIR_SANDBOX") {
        await final("DIBLOKIR_SANDBOX", { alasan: "DIBLOKIR_SANDBOX" });
        return {
          hitung: "tidakDikirim",
          peristiwa: { kode: "WA_TIDAK_DIKIRIM", ...info, alasan: "DIBLOKIR_SANDBOX" },
        };
      }
      await final("PENERIMA", { tandaiNomorTidakWa: true });
      return { hitung: "gagal", peristiwa: { kode: "WA_GAGAL", ...info, alasan: "PENERIMA" } };
    }
    case "OPT_OUT_MARKETING":
      await final("OPT_OUT_MARKETING");
      return {
        hitung: "gagal",
        peristiwa: { kode: "WA_GAGAL", ...info, alasan: "OPT_OUT_MARKETING" },
      };
    case "TEMPLATE":
      await final("TEMPLATE");
      await d.repo.pasangJeda(`template:${def.nama}`, "TEMPLATE");
      return {
        hitung: "gagal",
        jedaTemplate: true,
        peristiwa: { kode: "WA_GAGAL", ...info, alasan: "TEMPLATE", alert: "WA_TEMPLATE" },
      };
    case "OTENTIKASI":
    case "KEBIJAKAN": {
      // Bukan salah pesan ini: dijadwalkan ulang setelah jeda dibuka (pesan_wa ANTRE dihapus hanya bila
      // penyedia jelas menolak; bila hasil tidak diketahui, tetap final agar tidak ganda).
      if (nasib === "TIDAK_DIKETAHUI") await final("HASIL_TIDAK_DIKETAHUI");
      else await ulang(e.kelas, new Date(sekarang.getTime() + k.tundaJedaMenit * MENIT_MS), false);
      await d.repo.pasangJeda("SEMUA", e.kelas);
      return {
        hitung: nasib === "TIDAK_DIKETAHUI" ? "gagal" : "diulang",
        jedaSemua: true,
        peristiwa: {
          kode: "WA_JEDA",
          ...info,
          alasan: e.kelas,
          alert: e.kelas === "OTENTIKASI" ? "WA_TOKEN" : "WA_KEBIJAKAN",
        },
      };
    }
  }
}

/** Daftar nama template katalog (untuk tes & J-15 menyusul). */
export const NAMA_TEMPLATE_WA_PEMBELI: readonly string[] = Object.values(KATALOG_TEMPLATE_WA).map(
  (d) => d.nama,
);
