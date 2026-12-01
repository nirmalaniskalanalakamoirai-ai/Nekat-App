// Tujuan setelah layar persetujuan H-08 (T-017). Memakai validasi yang sama dengan layar masuk
// (`tujuanSetelahMasuk`: hanya path relatif same-origin) + mencegah putaran ke /persetujuan sendiri.
import { tujuanSetelahMasuk } from "../masuk/tujuan";

const BAWAAN = "/";

function keLayarPersetujuan(t: string): boolean {
  let jalur: string;
  try {
    jalur = decodeURIComponent(t.split("?")[0] ?? "").toLowerCase();
  } catch {
    return true;
  }
  return jalur === "/persetujuan" || jalur.startsWith("/persetujuan/");
}

/** Tujuan aman setelah setuju (atau bila ternyata tidak perlu setuju). */
export function tujuanSetelahSetuju(kembali: string | null): string {
  const t = tujuanSetelahMasuk(kembali);
  return keLayarPersetujuan(t) ? BAWAAN : t;
}

/** Link ke layar persetujuan yang membawa halaman asal. */
export function linkPersetujuan(asal: string): string {
  const t = tujuanSetelahSetuju(asal);
  return t === BAWAAN ? "/persetujuan" : `/persetujuan?kembali=${encodeURIComponent(t)}`;
}

/** Bentuk minimal status persetujuan yang dibutuhkan keputusan arah (lihat `api.ts`). */
export interface RingkasStatusPersetujuan {
  readonly perluSetuju: boolean;
  readonly dokumen: readonly { readonly versiBerlaku: string | null }[];
}

/**
 * H-07 cabang (T-007): sukses masuk + belum setuju versi terkini → H-08; sudah → tujuan.
 * Dokumen belum dimuat di server (versi null) → langsung ke tujuan: gerbang grup tetap menolak di
 * server, dan layar H-08 tidak bisa menampilkan apa pun untuk disetujui.
 */
export function arahSetelahMasuk(status: RingkasStatusPersetujuan | null, tujuan: string): string {
  if (!status?.perluSetuju) return tujuan;
  if (status.dokumen.some((d) => d.versiBerlaku === null)) return tujuan;
  return linkPersetujuan(tujuan);
}
