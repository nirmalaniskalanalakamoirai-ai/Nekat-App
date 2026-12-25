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

/** Bentuk minimal form yang memuat isian `kodeTotp` (struktural agar dites tanpa DOM). */
export interface FormBerkodeTotp {
  readonly elements: { namedItem(nama: string): unknown };
}

/**
 * T-059: kosongkan isian kode setelah simpan BERHASIL. Kode sudah terpakai di server (sekali pakai), jadi
 * membiarkannya di isian hanya menghasilkan 403 pada simpan berikutnya.
 */
export function kosongkanKodeTotp(form: FormBerkodeTotp | null): void {
  const el = form?.elements.namedItem("kodeTotp");
  if (el !== null && typeof el === "object" && "value" in el) {
    (el as { value: string }).value = "";
  }
}
