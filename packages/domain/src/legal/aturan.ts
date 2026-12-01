// Aturan persetujuan S&K & Kebijakan Privasi (T-017; keputusan §3, F-23).
//
// SATU SUMBER aturan "sudah setuju" untuk layar persetujuan (T-017) DAN gerbang buat/gabung grup
// (T-022a, PR #43 `sudahSetujuSk`). Semantik identik dengan #43:
//   Per jenis dokumen, akun wajib punya persetujuan atas dokumen yang SUDAH BERLAKU
//   (`berlaku_mulai ≤ sekarang`) dengan `berlaku_mulai ≥` versi `wajib_setuju_ulang = true`
//   terbaru yang sudah berlaku. Tanpa versi wajib sama sekali: persetujuan atas versi berlaku mana
//   pun cukup. Belum ada dokumen berlaku → gagal tertutup (perlu setuju, tetapi belum bisa).
//   Dokumen yang belum berlaku (jadwal ke depan) tidak memengaruhi apa pun.
import type { JenisLegal } from "@nekat/shared";
import { JENIS_LEGAL } from "@nekat/shared";

export interface DokumenLegalRingkas {
  readonly id: string;
  readonly jenis: JenisLegal;
  readonly versi: string;
  readonly berlakuMulai: Date;
  readonly wajibSetujuUlang: boolean;
}

export type AlasanPerluSetuju =
  /** Belum ada dokumen jenis ini yang berlaku (seed `muat-legal` belum dijalankan). */
  | "DOKUMEN_BELUM_ADA"
  /** Akun belum pernah menyetujui versi berlaku mana pun. */
  | "BELUM_PERNAH_SETUJU"
  /** Pernah setuju, tetapi versi wajib setuju ulang yang lebih baru sudah berlaku (F-23). */
  | "VERSI_BARU";

export interface StatusPersetujuanJenis {
  readonly jenis: JenisLegal;
  /** Versi yang berlaku sekarang (yang ditampilkan & yang boleh disetujui), null bila belum ada. */
  readonly berlaku: DokumenLegalRingkas | null;
  /** Versi wajib setuju ulang terbaru yang sudah berlaku (batas bawah persetujuan sah). */
  readonly wajibSejak: DokumenLegalRingkas | null;
  /** Persetujuan sah terbaru milik akun (null bila tidak ada). */
  readonly disetujui: DokumenLegalRingkas | null;
  readonly perluSetuju: boolean;
  readonly alasan: AlasanPerluSetuju | null;
}

/** Terbaru dulu. Seri `berlaku_mulai` dicegah loader (`muat-legal`); bila ada, versi dibandingkan. */
function urutTerbaru(a: DokumenLegalRingkas, b: DokumenLegalRingkas): number {
  const d = b.berlakuMulai.getTime() - a.berlakuMulai.getTime();
  return d !== 0 ? d : b.versi.localeCompare(a.versi, "en", { numeric: true });
}

/**
 * Status persetujuan per jenis (urutan `JENIS_LEGAL`).
 * @param dokumen semua baris `dokumen_legal` (tabel kecil; boleh termasuk versi masa depan)
 * @param idDisetujui id `dokumen_legal` yang pernah disetujui akun
 */
export function statusPersetujuanLegal(
  dokumen: readonly DokumenLegalRingkas[],
  idDisetujui: ReadonlySet<string>,
  sekarang: Date,
): StatusPersetujuanJenis[] {
  const t = sekarang.getTime();
  return JENIS_LEGAL.map((jenis): StatusPersetujuanJenis => {
    const berlakuSemua = dokumen
      .filter((d) => d.jenis === jenis && d.berlakuMulai.getTime() <= t)
      .sort(urutTerbaru);
    const berlaku = berlakuSemua[0] ?? null;
    if (!berlaku) {
      return {
        jenis,
        berlaku: null,
        wajibSejak: null,
        disetujui: null,
        perluSetuju: true,
        alasan: "DOKUMEN_BELUM_ADA",
      };
    }
    const wajibSejak = berlakuSemua.find((d) => d.wajibSetujuUlang) ?? null;
    const batas = wajibSejak ? wajibSejak.berlakuMulai.getTime() : Number.NEGATIVE_INFINITY;
    const pernah = berlakuSemua.filter((d) => idDisetujui.has(d.id));
    const disetujui = pernah.find((d) => d.berlakuMulai.getTime() >= batas) ?? null;
    if (disetujui) {
      return { jenis, berlaku, wajibSejak, disetujui, perluSetuju: false, alasan: null };
    }
    return {
      jenis,
      berlaku,
      wajibSejak,
      disetujui: null,
      perluSetuju: true,
      alasan: pernah.length > 0 ? "VERSI_BARU" : "BELUM_PERNAH_SETUJU",
    };
  });
}

/** Gerbang ikut/buat grup (keputusan §3, F-23): semua jenis sudah disetujui. */
export function sudahSetujuSemuaLegal(status: readonly StatusPersetujuanJenis[]): boolean {
  return status.length === JENIS_LEGAL.length && status.every((s) => !s.perluSetuju);
}

export type HasilCekVersiDisetujui =
  | { readonly ok: true; readonly dokumen: DokumenLegalRingkas }
  | { readonly ok: false; readonly alasan: "DOKUMEN_BELUM_ADA" | "VERSI_BUKAN_YANG_BERLAKU" };

/** Persetujuan hanya untuk versi yang berlaku SEKARANG (bukan versi lama / jadwal ke depan). */
export function cekVersiDisetujui(
  status: readonly StatusPersetujuanJenis[],
  jenis: JenisLegal,
  versi: string,
): HasilCekVersiDisetujui {
  const s = status.find((x) => x.jenis === jenis);
  if (!s?.berlaku) return { ok: false, alasan: "DOKUMEN_BELUM_ADA" };
  if (s.berlaku.versi !== versi) return { ok: false, alasan: "VERSI_BUKAN_YANG_BERLAKU" };
  return { ok: true, dokumen: s.berlaku };
}
