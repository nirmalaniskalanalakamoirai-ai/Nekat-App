// Logika murni ajakan "Tambah ke layar utama" (H-06, T-024). Tanpa DOM: dites di Node.

export const KUNCI_DITUTUP = "nekat:ajakan-pasang-ditutup";
/** Ditutup → tidak muncul lagi selama 7 hari (T-007 H-06). */
export const JEDA_DITUTUP_MS = 7 * 24 * 60 * 60 * 1000;

/** Nilai localStorage → waktu ditutup (ms) atau null bila kosong/rusak. */
export function bacaDitutupPada(mentah: string | null): number | null {
  if (mentah === null || !/^\d{1,15}$/.test(mentah)) return null;
  const t = Number(mentah);
  return Number.isFinite(t) && t > 0 ? t : null;
}

/**
 * iPhone/iPad (Safari tidak punya `beforeinstallprompt`; petunjuk manual). iPadOS 13+ mengaku
 * "Macintosh": dikenali dari layar sentuh.
 */
export function deteksiIos(userAgent: string, maxTouchPoints: number): boolean {
  if (/iphone|ipad|ipod/i.test(userAgent)) return true;
  return /macintosh/i.test(userAgent) && maxTouchPoints > 1;
}

export type ModeAjakan = "PROMPT" | "PETUNJUK_IOS" | null;

export interface KeadaanAjakan {
  readonly terpasang: boolean;
  readonly ditutupPada: number | null;
  readonly sekarang: number;
  readonly adaPrompt: boolean;
  readonly ios: boolean;
}

/** null = jangan tampilkan. */
export function modeAjakan(k: KeadaanAjakan): ModeAjakan {
  if (k.terpasang) return null;
  if (
    k.ditutupPada !== null &&
    k.sekarang - k.ditutupPada < JEDA_DITUTUP_MS &&
    k.sekarang >= k.ditutupPada
  )
    return null;
  if (k.adaPrompt) return "PROMPT";
  if (k.ios) return "PETUNJUK_IOS";
  return null;
}
