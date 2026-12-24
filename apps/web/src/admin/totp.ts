// Kode TOTP ulang untuk tindakan uang di panel admin (T-057). Fungsi murni (dites tanpa DOM).
import { nilaiForm } from "./api";

export class GalatKodeTotp extends Error {
  constructor() {
    super("Isi kode authenticator 6 digit (kode baru).");
  }
}

/** Kode TOTP dari form; spasi dibuang ("123 456" dari aplikasi authenticator). Tidak sah → melempar. */
export function kodeTotpDariForm(f: FormData): string {
  const kode = nilaiForm(f, "kodeTotp").replace(/\s+/g, "");
  if (!/^\d{6}$/.test(kode)) throw new GalatKodeTotp();
  return kode;
}
