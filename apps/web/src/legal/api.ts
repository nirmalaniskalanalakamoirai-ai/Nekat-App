// Klien API dokumen & persetujuan legal (T-017). Memakai `minta` login pembeli (cookie sesi + CSRF).
import type { JenisLegal, KanalPersetujuan, SlugLegal } from "@nekat/shared";
import { minta } from "../masuk/api";
import type { DokumenDikirim } from "./keputusan";

export interface DokumenLegal {
  jenis: JenisLegal;
  slug: SlugLegal;
  judul: string;
  versi: string;
  berlakuMulai: string;
  hashIsi: string;
  /** Markdown; dirender lewat `uraiMarkdown` (bukan HTML). */
  isi: string;
}

export interface StatusJenisLegal {
  jenis: JenisLegal;
  slug: SlugLegal;
  judul: string;
  versiBerlaku: string | null;
  berlakuMulai: string | null;
  perluSetuju: boolean;
  alasan: "DOKUMEN_BELUM_ADA" | "BELUM_PERNAH_SETUJU" | "VERSI_BARU" | null;
  versiDisetujui: string | null;
}

export interface StatusPersetujuan {
  perluSetuju: boolean;
  dokumen: StatusJenisLegal[];
}

export const apiLegal = {
  /**
   * `versi` diisi (H-08) → teks versi itu saja; URL per versi sehingga cache HTTP tidak pernah
   * menyajikan versi lama. Versi sudah tidak berlaku → 409 VERSI_BERUBAH.
   */
  dokumen: (slug: SlugLegal, versi?: string) =>
    minta<DokumenLegal>(
      "GET",
      versi === undefined ? `/legal/${slug}` : `/legal/${slug}?versi=${encodeURIComponent(versi)}`,
    ),
  status: () => minta<StatusPersetujuan>("GET", "/persetujuan"),
  /**
   * Setujui versi + hash teks yang DITAMPILKAN. 409 VERSI_BERUBAH = versi/hash bukan yang berlaku:
   * muat ulang status.
   */
  setujui: (dokumen: readonly DokumenDikirim[], kanal: KanalPersetujuan = "PWA") =>
    minta<StatusPersetujuan & { baru: number }>("POST", "/persetujuan", { dokumen, kanal }),
};
