// Port gateway WhatsApp (T-010 §3.1, ADR-0001 §4.3, H2 jalur resmi Meta). Implementasi di
// `@nekat/adapters` (mode log / sandbox / meta). Domain hanya mengenal kontrak ini.
//
// ATURAN DATA: nomor & kode OTP hanya hidup di memori pemanggil dan adapter. Tidak pernah masuk
// log, error tracking, outbox, pg-boss, atau tabel mana pun (T-010 §3.3a).

export type ModeWhatsApp = "log" | "sandbox" | "meta";

export type KategoriTemplate = "AUTHENTICATION" | "UTILITY" | "MARKETING";

export interface PesanTemplate {
  /** Hanya di memori adapter; tidak pernah di log. */
  readonly nomorE164: string;
  /** Mis. "tagihan_terbit_v1". */
  readonly namaTemplate: string;
  readonly bahasa: "id";
  /** Sudah disanitasi, urut {{1}}..{{n}}. */
  readonly parameterBody: readonly string[];
  /** Sufiks URL dinamis (kode grup / id pesanan). */
  readonly parameterTombolUrl?: string;
  /** = outbox.kunci_idempotensi. */
  readonly kunciIdempotensi: string;
}

export interface PesanOtp {
  readonly nomorE164: string;
  /** 6 digit. Hanya di memori; dibuang setelah panggilan. */
  readonly kode: string;
  /** `otp:{otp_permintaan_id}` — satu id OTP paling banyak satu pesan terkirim. */
  readonly kunciIdempotensi: string;
}

export type KelasGalatWa =
  /** Jaringan, 5xx, timeout → boleh dicoba lagi. */
  | "SEMENTARA"
  /** Rate limit (throughput / pasangan / tier harian) → tunda. */
  | "BATAS"
  /** Nomor tidak bisa menerima / bukan pengguna WA / diblokir daftar izin sandbox → berhenti. */
  | "PENERIMA"
  /** Pengguna berhenti menerima marketing → berhenti, promo_wa=false. */
  | "OPT_OUT_MARKETING"
  /** Template tidak ada / parameter salah / PAUSED / DISABLED → hentikan template + alert. */
  | "TEMPLATE"
  /** Token kedaluwarsa / izin dicabut → hentikan semua kirim + alert. */
  | "OTENTIKASI"
  /** Akun dibatasi Meta → hentikan semua + alert. */
  | "KEBIJAKAN";

/** Kelas yang boleh dicoba ulang di dalam satu request OTP (T-010 §3.3a langkah 3). */
export const KELAS_GALAT_WA_BOLEH_ULANG: readonly KelasGalatWa[] = ["SEMENTARA", "BATAS"];

export class WaGalat extends Error {
  readonly kelas: KelasGalatWa;
  /** Kode galat penyedia (mis. "131026") atau penanda internal ("DIBLOKIR_SANDBOX", "TIMEOUT"). */
  readonly kodePenyedia: string | undefined;
  /** Saran tunda dari penyedia (detik). */
  readonly tundaDetik: number | undefined;
  /** Status HTTP respons penyedia; undefined = tidak ada respons (timeout/jaringan/diblokir lokal). */
  readonly statusHttp: number | undefined;

  constructor(
    kelas: KelasGalatWa,
    opsi: { kodePenyedia?: string; tundaDetik?: number; statusHttp?: number } = {},
  ) {
    // Pesan tanpa nomor/kode/isi respons penyedia.
    super(`WhatsApp gagal: ${kelas}${opsi.kodePenyedia ? ` (${opsi.kodePenyedia})` : ""}`);
    this.name = "WaGalat";
    this.kelas = kelas;
    this.kodePenyedia = opsi.kodePenyedia;
    this.tundaDetik = opsi.tundaDetik;
    this.statusHttp = opsi.statusHttp;
  }
}

/**
 * Nasib pesan setelah galat:
 * - PASTI_TIDAK_TERKIRIM: penyedia menolak eksplisit (4xx, termasuk 429) atau diblokir daftar izin sandbox.
 * - GAGAL_SERVER: 5xx eksplisit (tidak diterima, tetapi tidak dijamin).
 * - TIDAK_DIKETAHUI: timeout, jaringan putus, 2xx tanpa wamid, galat lain → pesan MUNGKIN terkirim;
 *   jangan kirim ulang otomatis (cegah kode ganda) dan jangan kembalikan jatah.
 */
export type NasibGagalWa = "PASTI_TIDAK_TERKIRIM" | "GAGAL_SERVER" | "TIDAK_DIKETAHUI";

export function nasibGagalWa(err: unknown): NasibGagalWa {
  // Galat yang bukan WaGalat = bug adapter/kode, bukan status pengiriman: perlakukan sebagai gagal server (alert).
  if (!(err instanceof WaGalat)) return "GAGAL_SERVER";
  if (err.kodePenyedia === "DIBLOKIR_SANDBOX") return "PASTI_TIDAK_TERKIRIM";
  const s = err.statusHttp;
  if (s !== undefined && s >= 400 && s < 500) return "PASTI_TIDAK_TERKIRIM";
  if (s !== undefined && s >= 500 && s < 600) return "GAGAL_SERVER";
  return "TIDAK_DIKETAHUI";
}

/** Boleh dikirim ulang di dalam request: hanya 429 / 5xx eksplisit dengan kelas sementara/batas. */
export function bolehUlangKirimWa(err: unknown): boolean {
  return (
    err instanceof WaGalat &&
    KELAS_GALAT_WA_BOLEH_ULANG.includes(err.kelas) &&
    err.statusHttp !== undefined &&
    (err.statusHttp === 429 || (err.statusHttp >= 500 && err.statusHttp < 600))
  );
}

export interface HasilKirimWa {
  /** wamid (Meta) atau id buatan adapter log. */
  readonly idPesanPenyedia: string;
}

export interface WhatsAppGateway {
  readonly mode: ModeWhatsApp;
  /** Melempar WaGalat. */
  kirimTemplate(p: PesanTemplate): Promise<HasilKirimWa>;
  /** Melempar WaGalat. Kunci idempotensi sama → tidak mengirim dua kali (dalam umur proses). */
  kirimOtp(p: PesanOtp): Promise<HasilKirimWa>;
}
