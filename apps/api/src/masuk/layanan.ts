// Use case login OTP WhatsApp pembeli (T-016; T-010 §3.3a; ADR-0001 §4.3, §7).
//
// Alur kirim: batas laju per IP (memori) → satu transaksi DB (jeda kirim ulang, anggaran global, batas
// harian per nomor, OTP lama batal, simpan HMAC kode) → commit → DI LUAR transaksi kirim lewat gateway
// (nomor & kode hanya di variabel request). Kirim ulang otomatis HANYA untuk 429/5xx eksplisit (maks 2
// percobaan, T-010 §3.3a; tiap percobaan memakai anggaran global). Status tidak diketahui (timeout,
// jaringan, 2xx tanpa wamid) → TIDAK dikirim ulang dan OTP tetap berlaku (pesan mungkin tiba). Ditolak
// eksplisit (4xx) → OTP dibatalkan & jatah kirim harian dikembalikan; 5xx akhir → OTP dibatalkan saja.
// Permintaan kirim TIDAK PERNAH membaca tabel akun: respons & waktu sama untuk nomor terdaftar/belum.
//
// Alur verifikasi: batas laju per IP → repo memesan jatah percobaan ATOMIK lalu membandingkan HMAC kode
// constant-time → akun dibuat bila belum ada (1 akun per nomor) → sesi baru (ID baru, sesi lama di
// perangkat ini dicabut).
//
// T-072 W-06 (DIPUTUSKAN 24 Des 2026 sementara): gagal dihitung per (nomor, IP) + jeda bertahap (repo), bukan per
// nomor saja. Captcha: port `PemeriksaCaptcha` diminta saat pemakaian anggaran OTP global ≥ ambang teknis
// (`OTP_CAPTCHA_AMBANG_PERSEN`, usulan 70). Belum ada penyedia captcha → port null → gagal TERBUKA ke jeda bertahap
// & batas laju saja (tidak ada rahasia penyedia di kode; penyedia dipasang lewat env saat dipilih).
import type { RepoMasukPembeli, RingkasanAkunSaya, SesiPembeliAktif } from "@nekat/db";
import {
  awalHariWib,
  bolehUlangKirimWa,
  nasibGagalWa,
  perluCaptchaOtp,
  tanggalWib,
  WaGalat,
  type KelasGalatWa,
  type WhatsAppGateway,
} from "@nekat/domain";
import { BatasLaju } from "../admin/http-util.js";
import type { KonfigMasuk } from "./konfig.js";
import {
  buatKodeOtp,
  hmac,
  hmacHp,
  hmacKodeOtp,
  kunciIp,
  samaBuffer,
  sha256,
  tokenAcak,
} from "./kripto.js";

export type HasilMintaOtp =
  | { readonly ok: true; readonly kedaluwarsaDetik: number; readonly kirimUlangDetik: number }
  | { readonly ok: false; readonly alasan: "TERLALU_CEPAT" | "BATAS"; readonly tungguDetik: number }
  | { readonly ok: false; readonly alasan: "TIDAK_TERKIRIM" }
  | { readonly ok: false; readonly alasan: "SIBUK" }
  /** W-06: anggaran OTP global melewati ambang dan token captcha tidak ada / tidak sah. */
  | { readonly ok: false; readonly alasan: "CAPTCHA" };

export type HasilVerifikasi =
  | {
      readonly ok: true;
      readonly token: string;
      readonly kedaluwarsaPada: Date;
      readonly akunId: string;
    }
  | { readonly ok: false; readonly alasan: "KODE_SALAH"; readonly sisaPercobaan: number }
  | {
      readonly ok: false;
      readonly alasan: "TIDAK_BERLAKU" | "AKUN_TIDAK_AKTIF" | "SIBUK";
    }
  | { readonly ok: false; readonly alasan: "BATAS"; readonly tungguDetik: number };

/** Kontrak yang dipakai rute & hook autentikasi (mudah dipalsukan di tes). */
export interface LayananMasuk {
  readonly sesiHari: number;
  mintaOtp(nomorE164: string, ip: string, captchaToken?: string): Promise<HasilMintaOtp>;
  verifikasi(i: {
    nomorE164: string;
    kode: string;
    waOptin: boolean;
    ip: string;
    tokenLama: string | null;
  }): Promise<HasilVerifikasi>;
  /**
   * Sesi hidup atau null, beserta `statusAkun` (AKTIF/DIBEKUKAN/DIHAPUS). Menyentuh waktu aktif terakhir
   * (kecuali akun DIHAPUS). Pemanggil wajib memeriksa `statusAkun`.
   */
  sesi(token: string): Promise<SesiPembeliAktif | null>;
  /** Token CSRF terikat token sesi. */
  csrf(token: string): string;
  keluar(token: string): Promise<void>;
  saya(akunId: string): Promise<RingkasanAkunSaya | null>;
}

/** Peristiwa operasional tanpa PII (nomor/kode/IP mentah tidak pernah ada di sini). */
export type PeristiwaMasuk =
  | { readonly jenis: "OTP_ANGGARAN_HABIS"; readonly cakupan: "JAM" | "HARI" }
  | {
      readonly jenis: "OTP_GAGAL_KIRIM";
      readonly kelas: KelasGalatWa | "TAK_TERDUGA";
      readonly kodePenyedia: string | undefined;
      readonly percobaan: number;
      readonly kritis: boolean;
    }
  | { readonly jenis: "OTP_TERKIRIM"; readonly percobaan: number; readonly mode: string }
  | {
      readonly jenis: "OTP_STATUS_TIDAK_DIKETAHUI";
      readonly kodePenyedia: string | undefined;
      readonly percobaan: number;
    }
  | { readonly jenis: "OTP_SIBUK" }
  | { readonly jenis: "OTP_CAPTCHA_DIMINTA"; readonly lolos: boolean };

/**
 * Port captcha (W-06). Implementasi penyedia (mis. Turnstile/hCaptcha) dipasang saat penyedia dipilih; kunci
 * rahasia penyedia hanya dari env. `ipHmac` = HMAC IP (bukan IP mentah). Galat → dianggap tidak lolos.
 */
export interface PemeriksaCaptcha {
  periksa(token: string, ipHmac: Buffer): Promise<boolean>;
}

export interface OpsiLayananMasuk {
  readonly repo: RepoMasukPembeli;
  readonly gateway: WhatsAppGateway;
  readonly konfig: KonfigMasuk;
  readonly sekarang?: () => Date;
  readonly tidur?: (ms: number) => Promise<void>;
  readonly lapor?: (p: PeristiwaMasuk) => void;
  /** Batas total waktu kirim OTP dalam satu request (ms). DEFAULT 12 dtk (T-010 §3.3a). */
  readonly batasKirimMs?: number;
  /** Timeout per panggilan gateway (ms) = WA_TIMEOUT_MS; syarat kirim ulang: sisa > tunda + ini. */
  readonly timeoutKirimMs?: number;
  /** W-06: null/tidak diisi = belum ada penyedia → captcha tidak pernah diminta (gagal terbuka ke jeda bertahap). */
  readonly captcha?: PemeriksaCaptcha | null;
}

/** W-06: ambang captcha bawaan (persen pemakaian anggaran OTP global) bila konfigurasi tidak menyebutnya. */
const AMBANG_CAPTCHA_BAWAAN = 70;

/** T-010 §3.3a: maks 2 percobaan per request. */
const MAKS_PERCOBAAN_KIRIM = 2;

type HasilKirim = "TERKIRIM" | "TIDAK_DIKETAHUI" | "DITOLAK" | "GAGAL_SERVER";
const KELAS_KRITIS: readonly KelasGalatWa[] = ["TEMPLATE", "OTENTIKASI", "KEBIJAKAN"];

export class LayananMasukPembeli implements LayananMasuk {
  readonly #repo: RepoMasukPembeli;
  readonly #gw: WhatsAppGateway;
  readonly #k: KonfigMasuk;
  readonly #sekarang: () => Date;
  readonly #tidur: (ms: number) => Promise<void>;
  readonly #lapor: (p: PeristiwaMasuk) => void;
  readonly #batasKirimMs: number;
  readonly #timeoutKirimMs: number;
  readonly #lajuKirim: BatasLaju;
  readonly #lajuVerifikasi: BatasLaju;
  readonly #captcha: PemeriksaCaptcha | null;

  constructor(o: OpsiLayananMasuk) {
    this.#captcha = o.captcha ?? null;
    this.#repo = o.repo;
    this.#gw = o.gateway;
    this.#k = o.konfig;
    this.#sekarang = o.sekarang ?? (() => new Date());
    this.#tidur = o.tidur ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.#lapor = o.lapor ?? (() => undefined);
    this.#batasKirimMs = o.batasKirimMs ?? 12_000;
    this.#timeoutKirimMs = o.timeoutKirimMs ?? 5_000;
    const jam = () => this.#sekarang().getTime();
    this.#lajuKirim = new BatasLaju({
      maks: o.konfig.kebijakan.maksKirimPerIpPerJam,
      jendelaMs: 3_600_000,
      sekarang: jam,
    });
    this.#lajuVerifikasi = new BatasLaju({
      maks: o.konfig.kebijakan.maksVerifikasiPerIpPerMenit,
      jendelaMs: 60_000,
      sekarang: jam,
    });
  }

  get sesiHari(): number {
    return this.#k.sesiHari;
  }

  #hpHmac(nomor: string): Buffer {
    const kunci = this.#k.kunciHp.get(this.#k.kunciHpVersi);
    if (!kunci) throw new Error("kunci HMAC HP versi aktif tidak ada");
    return hmacHp(kunci, nomor);
  }

  #ipHmac(ip: string): Buffer {
    return hmac(this.#k.kunciSesi, "ip", kunciIp(ip));
  }

  csrf(token: string): string {
    return hmac(this.#k.kunciSesi, "csrf-pembeli", token).toString("base64url");
  }

  /** W-06: true = boleh lanjut. Tanpa port captcha → selalu true (gagal terbuka). */
  async #lolosCaptcha(kini: Date, ip: string, token: string | undefined): Promise<boolean> {
    if (!this.#captcha) return true;
    const pakai = await this.#repo.pemakaianAnggaran(kini, tanggalWib(kini));
    if (
      !perluCaptchaOtp(
        pakai,
        this.#k.kebijakan,
        this.#k.captchaAmbangPersen ?? AMBANG_CAPTCHA_BAWAAN,
      )
    )
      return true;
    let lolos = false;
    if (token !== undefined && token !== "") {
      try {
        lolos = await this.#captcha.periksa(token, this.#ipHmac(ip));
      } catch {
        lolos = false;
      }
    }
    this.#lapor({ jenis: "OTP_CAPTCHA_DIMINTA", lolos });
    return lolos;
  }

  async mintaOtp(nomorE164: string, ip: string, captchaToken?: string): Promise<HasilMintaOtp> {
    const kIp = kunciIp(ip);
    if (!this.#lajuKirim.ambil(kIp)) {
      return { ok: false, alasan: "BATAS", tungguDetik: this.#lajuKirim.sisaDetik(kIp) };
    }
    const kini = this.#sekarang();
    const keb = this.#k.kebijakan;
    if (!(await this.#lolosCaptcha(kini, ip, captchaToken))) {
      return { ok: false, alasan: "CAPTCHA" };
    }
    const hpHmac = this.#hpHmac(nomorE164);
    const kode = buatKodeOtp();
    const h = await this.#repo.buatOtp({
      hpHmac,
      kodeHmac: hmacKodeOtp(this.#k.kunciKode, hpHmac, kode),
      kodeKunciVersi: this.#k.kunciKodeVersi,
      ipHmac: this.#ipHmac(ip),
      sekarang: kini,
      tanggalWib: tanggalWib(kini),
      awalHariWib: awalHariWib(kini),
      batas: keb,
    });
    if (!h.ok) {
      if (h.alasan === "SIBUK") {
        this.#lapor({ jenis: "OTP_SIBUK" });
        return { ok: false, alasan: "SIBUK" };
      }
      if (h.alasan === "TERLALU_CEPAT") {
        return { ok: false, alasan: "TERLALU_CEPAT", tungguDetik: h.tungguDetik };
      }
      if (h.alasan === "BATAS_HP") {
        // Sampai hari WIB berikutnya.
        const besok = awalHariWib(kini).getTime() + 86_400_000;
        return {
          ok: false,
          alasan: "BATAS",
          tungguDetik: Math.max(60, Math.ceil((besok - kini.getTime()) / 1000)),
        };
      }
      this.#lapor({
        jenis: "OTP_ANGGARAN_HABIS",
        cakupan: h.alasan === "ANGGARAN_JAM" ? "JAM" : "HARI",
      });
      return { ok: false, alasan: "TIDAK_TERKIRIM" };
    }

    const hasil = await this.#kirim(nomorE164, kode, `otp:${h.id}`, kini);
    if (hasil === "DITOLAK" || hasil === "GAGAL_SERVER") {
      // Jatah kirim harian hanya dikembalikan bila pasti tidak terkirim (penolakan eksplisit 4xx).
      await this.#repo.batalkanOtpGagalKirim(
        h.id,
        hpHmac,
        tanggalWib(kini),
        this.#sekarang(),
        hasil === "DITOLAK",
      );
      return { ok: false, alasan: "TIDAK_TERKIRIM" };
    }
    // TERKIRIM atau TIDAK_DIKETAHUI (pesan mungkin tiba): OTP tetap berlaku; bila tidak tiba, pengguna
    // memakai "Kirim ulang" setelah jeda.
    return {
      ok: true,
      kedaluwarsaDetik: keb.kedaluwarsaMenit * 60,
      kirimUlangDetik: keb.jedaKirimUlangDetik,
    };
  }

  /** Kirim sinkron: maks 2 percobaan, ulang hanya untuk 429/5xx eksplisit dan bila waktu & anggaran cukup. */
  async #kirim(
    nomorE164: string,
    kode: string,
    kunciIdempotensi: string,
    kini: Date,
  ): Promise<HasilKirim> {
    const mulai = Date.now();
    for (let n = 1; n <= MAKS_PERCOBAAN_KIRIM; n++) {
      try {
        await this.#gw.kirimOtp({ nomorE164, kode, kunciIdempotensi });
        this.#lapor({ jenis: "OTP_TERKIRIM", percobaan: n, mode: this.#gw.mode });
        return "TERKIRIM";
      } catch (err) {
        const kodePenyedia = err instanceof WaGalat ? err.kodePenyedia : undefined;
        const nasib = nasibGagalWa(err);
        if (nasib === "TIDAK_DIKETAHUI") {
          this.#lapor({ jenis: "OTP_STATUS_TIDAK_DIKETAHUI", kodePenyedia, percobaan: n });
          return "TIDAK_DIKETAHUI";
        }
        const tunda = Math.min(
          err instanceof WaGalat && err.tundaDetik ? err.tundaDetik * 1000 : 500 * n,
          3_000,
        );
        const sisa = this.#batasKirimMs - (Date.now() - mulai);
        const lanjut =
          bolehUlangKirimWa(err) &&
          n < MAKS_PERCOBAAN_KIRIM &&
          sisa > tunda + this.#timeoutKirimMs &&
          (await this.#repo.ambilAnggaranKirim(kini, tanggalWib(kini), this.#k.kebijakan));
        if (!lanjut) {
          const kelas = err instanceof WaGalat ? err.kelas : "TAK_TERDUGA";
          this.#lapor({
            jenis: "OTP_GAGAL_KIRIM",
            kelas,
            kodePenyedia,
            percobaan: n,
            kritis: !(err instanceof WaGalat) || KELAS_KRITIS.includes(kelas as KelasGalatWa),
          });
          return nasib === "PASTI_TIDAK_TERKIRIM" ? "DITOLAK" : "GAGAL_SERVER";
        }
        await this.#tidur(tunda);
      }
    }
    return "GAGAL_SERVER";
  }

  async verifikasi(i: {
    nomorE164: string;
    kode: string;
    waOptin: boolean;
    ip: string;
    tokenLama: string | null;
  }): Promise<HasilVerifikasi> {
    const kIp = kunciIp(i.ip);
    if (!this.#lajuVerifikasi.ambil(kIp)) {
      return { ok: false, alasan: "BATAS", tungguDetik: this.#lajuVerifikasi.sisaDetik(kIp) };
    }
    const kini = this.#sekarang();
    const keb = this.#k.kebijakan;
    const hpHmac = this.#hpHmac(i.nomorE164);
    const semuaVersi = [...this.#k.kunciHp.values()].map((k) => hmacHp(k, i.nomorE164));
    const harap = hmacKodeOtp(this.#k.kunciKode, hpHmac, i.kode);
    const token = tokenAcak();
    const kedaluwarsaPada = new Date(kini.getTime() + this.#k.sesiHari * 86_400_000);
    const h = await this.#repo.verifikasiOtp({
      hpHmac,
      hpHmacKunciVersi: this.#k.kunciHpVersi,
      hpHmacSemuaVersi: semuaVersi,
      nomorHpE164: i.nomorE164,
      // Selalu bandingkan (constant-time), lalu baru periksa versi kunci.
      cocok: (kodeHmac, versi) => samaBuffer(harap, kodeHmac) && versi === this.#k.kunciKodeVersi,
      sekarang: kini,
      tanggalWib: tanggalWib(kini),
      maksPercobaan: keb.maksPercobaan,
      maksGagalPerHari: keb.maksGagalPerHari,
      ipHmac: this.#ipHmac(i.ip),
      jedaGagal: keb,
      sesiBaru: { idHash: sha256(token), kedaluwarsaPada },
      sesiLamaHash: i.tokenLama ? sha256(i.tokenLama) : null,
      waOptin: i.waOptin,
      ipRingkas: this.#ipHmac(i.ip).toString("hex").slice(0, 16),
    });
    if (h.ok) return { ok: true, token, kedaluwarsaPada, akunId: h.akunId };
    if (h.alasan === "SIBUK") {
      this.#lapor({ jenis: "OTP_SIBUK" });
      return { ok: false, alasan: "SIBUK" };
    }
    if (h.alasan === "KODE_SALAH") {
      return { ok: false, alasan: "KODE_SALAH", sisaPercobaan: h.sisaPercobaan };
    }
    if (h.alasan === "TUNGGU") {
      return { ok: false, alasan: "BATAS", tungguDetik: h.tungguDetik };
    }
    if (h.alasan === "BATAS_HARIAN") {
      const besok = awalHariWib(kini).getTime() + 86_400_000;
      return {
        ok: false,
        alasan: "BATAS",
        tungguDetik: Math.max(60, Math.ceil((besok - kini.getTime()) / 1000)),
      };
    }
    return { ok: false, alasan: h.alasan };
  }

  async sesi(token: string): Promise<SesiPembeliAktif | null> {
    const kini = this.#sekarang();
    const hash = sha256(token);
    const s = await this.#repo.cariSesi(hash, kini, this.#k.sesiIdleHari * 86_400_000);
    if (!s) return null;
    // Sesi akun DIHAPUS dikembalikan (agar hook menjawab 403 AKUN_DIHAPUS) tapi tidak diperpanjang.
    if (s.statusAkun !== "DIHAPUS") await this.#repo.sentuhSesi(hash, kini);
    return s;
  }

  async keluar(token: string): Promise<void> {
    await this.#repo.cabutSesi(sha256(token), this.#sekarang());
  }

  saya(akunId: string): Promise<RingkasanAkunSaya | null> {
    return this.#repo.ringkasanAkun(akunId);
  }
}
