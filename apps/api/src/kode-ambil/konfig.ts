// T-062 (PK-11): konfigurasi kode ambil drop point dari env. Pesan galat hanya menyebut NAMA variabel.
//   KODE_AMBIL_KUNCI        base64 (standar/url-safe) TEPAT 32 byte. Kosong → fitur nonaktif (gagal tertutup:
//                           kode tidak tampil ke pembeli, serah dengan kode 503; serah tanpa kode tetap TOTP).
//   KODE_AMBIL_KUNCI_VERSI  1..32767 (bawaan 1), dicatat per kode untuk rotasi kunci menyusul.
// Terisi tetapi tidak sah, atau sama dengan kunci lain (ADMIN_*, OTP/HP/SESI, VERSI_HARGA) → gagal start.

type Env = Readonly<Record<string, string | undefined>>;

export interface KonfigKodeAmbil {
  readonly kunci: Buffer;
  readonly versi: number;
}

export class KonfigKodeAmbilTidakValidError extends Error {
  constructor(readonly variabel: readonly string[]) {
    super(`Konfigurasi kode ambil tidak valid: ${variabel.join(", ")}`);
    this.name = "KonfigKodeAmbilTidakValidError";
  }
}

const POLA_B64 = /^[A-Za-z0-9+/_-]+={0,2}$/;
const ambil = (env: Env, n: string) => {
  const v = env[n]?.trim();
  return v === undefined || v === "" ? undefined : v;
};
const dekode = (v: string) => Buffer.from(v.replace(/-/g, "+").replace(/_/g, "/"), "base64");

/** Kunci lain yang TIDAK boleh sama dengan KODE_AMBIL_KUNCI (pemisahan fungsi). */
const KUNCI_LAIN = [
  "ADMIN_TOTP_KUNCI",
  "ADMIN_HMAC_KUNCI",
  "HP_HMAC_KUNCI",
  "OTP_KODE_KUNCI",
  "SESI_PEMBELI_KUNCI",
  "VERSI_HARGA_KUNCI",
] as const;

export function bacaKonfigKodeAmbil(env: Env): KonfigKodeAmbil | null {
  const v = ambil(env, "KODE_AMBIL_KUNCI");
  const sVersi = ambil(env, "KODE_AMBIL_KUNCI_VERSI");
  if (v === undefined) {
    if (sVersi !== undefined) throw new KonfigKodeAmbilTidakValidError(["KODE_AMBIL_KUNCI"]);
    return null;
  }
  const salah: string[] = [];
  const kunci = POLA_B64.test(v) ? dekode(v) : null;
  if (kunci?.length !== 32) salah.push("KODE_AMBIL_KUNCI");
  let versi = 1;
  if (sVersi !== undefined) {
    versi = /^\d{1,5}$/.test(sVersi) ? Number(sVersi) : Number.NaN;
    if (!Number.isSafeInteger(versi) || versi < 1 || versi > 32767) {
      salah.push("KODE_AMBIL_KUNCI_VERSI");
    }
  }
  if (kunci?.length === 32) {
    for (const n of KUNCI_LAIN) {
      const lain = ambil(env, n);
      if (lain === undefined) continue;
      if (lain === v || (POLA_B64.test(lain) && dekode(lain).equals(kunci))) {
        salah.push("KODE_AMBIL_KUNCI");
        break;
      }
    }
  }
  if (salah.length > 0 || !kunci) throw new KonfigKodeAmbilTidakValidError(salah);
  return { kunci, versi };
}
