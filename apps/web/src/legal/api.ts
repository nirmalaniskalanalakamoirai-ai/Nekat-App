// Klien API dokumen & persetujuan legal (T-017). Memakai `minta` login pembeli (cookie sesi + CSRF).
import type { JenisLegal, KanalPersetujuan, SlugLegal } from "@nekat/shared";
import { minta } from "../masuk/api";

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
  dokumen: (slug: SlugLegal) => minta<DokumenLegal>("GET", `/legal/${slug}`),
  status: () => minta<StatusPersetujuan>("GET", "/persetujuan"),
  /** Setujui versi yang ditampilkan. 409 VERSI_BERUBAH = ada versi baru: muat ulang status. */
  setujui: (dokumen: { jenis: JenisLegal; versi: string }[], kanal: KanalPersetujuan = "PWA") =>
    minta<StatusPersetujuan & { baru: number }>("POST", "/persetujuan", { dokumen, kanal }),
};
