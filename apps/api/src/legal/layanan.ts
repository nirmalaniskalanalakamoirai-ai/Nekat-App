// Layanan dokumen & persetujuan legal (T-017).
//
// Teks dokumen dibaca dari berkas (manifes docs/legal/versi.json) saat start; versi yang BERLAKU
// ditentukan dari tabel `dokumen_legal`. Teks hanya disajikan bila hash berkas = `hash_isi` versi
// berlaku: pengguna tidak pernah melihat/menyetujui teks yang berbeda dari yang tercatat.
import type { DokumenLegalBerkas, HasilSetuju, RepoPersetujuanLegal } from "@nekat/db";
import { statusPersetujuanLegal, type StatusPersetujuanJenis } from "@nekat/domain";
import type { JenisLegal, KanalPersetujuan } from "@nekat/shared";

export type HasilDokumenBerlaku =
  | {
      readonly ok: true;
      readonly jenis: JenisLegal;
      readonly versi: string;
      readonly berlakuMulai: Date;
      readonly hashIsi: Buffer;
      readonly isi: string;
    }
  | { readonly ok: false; readonly alasan: "BELUM_ADA" | "TEKS_TIDAK_TERSEDIA" }
  /** Versi yang diminta (`?versi=`) bukan versi berlaku sekarang. */
  | { readonly ok: false; readonly alasan: "VERSI_BERUBAH"; readonly versiBerlaku: string };

export interface DokumenDisetujui {
  readonly jenis: JenisLegal;
  readonly versi: string;
  /** SHA-256 isi yang ditampilkan ke pengguna (dari `GET /api/legal/:jenis`). */
  readonly hashIsi: Buffer;
}

export type HasilSetujuLayanan =
  HasilSetuju | { readonly ok: false; readonly alasan: "TEKS_TIDAK_TERSEDIA" };

export interface LayananLegal {
  /** `versi` diisi → hanya versi itu, dan hanya bila masih berlaku (lain → VERSI_BERUBAH). */
  dokumenBerlaku(jenis: JenisLegal, versi?: string): Promise<HasilDokumenBerlaku>;
  status(akunId: string): Promise<StatusPersetujuanJenis[]>;
  setujui(
    akunId: string,
    dokumen: readonly DokumenDisetujui[],
    kanal: KanalPersetujuan,
  ): Promise<HasilSetujuLayanan>;
}

export interface PeristiwaLegal {
  readonly jenis: "TEKS_TIDAK_COCOK";
  readonly dokumen: JenisLegal;
  readonly versi: string;
}

export interface OpsiLayananLegal {
  readonly repo: RepoPersetujuanLegal;
  /** Hasil `bacaDokumenLegal` saat start. */
  readonly berkas: readonly DokumenLegalBerkas[];
  readonly sekarang?: () => Date;
  /** Umur cache daftar `dokumen_legal` untuk rute publik (ms). 0 = tanpa cache. */
  readonly cacheMs?: number;
  /** Alert operasional (tanpa PII). */
  readonly lapor?: (p: PeristiwaLegal) => void;
}

export class LayananLegalPg implements LayananLegal {
  private readonly sekarang: () => Date;
  private cache: {
    sampai: number;
    data: Awaited<ReturnType<RepoPersetujuanLegal["daftarDokumen"]>>;
  } | null = null;
  private readonly sudahDilapor = new Set<string>();
  private segarTerakhir = 0;

  constructor(private readonly o: OpsiLayananLegal) {
    this.sekarang = o.sekarang ?? (() => new Date());
  }

  /**
   * Daftar `dokumen_legal` (cache singkat). Versi pengganti wajib dimuat ≥ 5 menit sebelum berlaku
   * (CLI), lebih lama dari cache, sehingga versi berlaku dihitung benar dari cache. `segarkan` hanya
   * untuk versi yang belum ada di cache, dibatasi 1×/5 dtk (tidak bisa dipakai membanjiri DB).
   */
  private async daftar(kini: number, segarkan = false) {
    const ms = this.o.cacheMs ?? 0;
    const bolehSegar = segarkan && kini - this.segarTerakhir >= 5_000;
    if (ms > 0 && this.cache && this.cache.sampai > kini && !bolehSegar) return this.cache.data;
    if (bolehSegar) this.segarTerakhir = kini;
    const data = await this.o.repo.daftarDokumen();
    if (ms > 0) this.cache = { sampai: kini + ms, data };
    return data;
  }

  /** Teks berkas untuk versi tertentu, hanya bila hash cocok dengan yang tercatat di DB. */
  private teks(jenis: JenisLegal, versi: string, hashDb: Buffer): string | null {
    const b = this.o.berkas.find((x) => x.jenis === jenis && x.versi === versi);
    if (b?.hashIsi.equals(hashDb)) return b.isi;
    const k = `${jenis}/${versi}`;
    if (!this.sudahDilapor.has(k)) {
      this.sudahDilapor.add(k);
      this.o.lapor?.({ jenis: "TEKS_TIDAK_COCOK", dokumen: jenis, versi });
    }
    return null;
  }

  async dokumenBerlaku(jenis: JenisLegal, versi?: string): Promise<HasilDokumenBerlaku> {
    const sekarang = this.sekarang();
    const cari = (semua: Awaited<ReturnType<typeof this.daftar>>) => {
      const s = statusPersetujuanLegal(semua, new Set(), sekarang).find((x) => x.jenis === jenis);
      return s?.berlaku ? semua.find((x) => x.id === s.berlaku?.id) : undefined;
    };
    let semua = await this.daftar(sekarang.getTime());
    let d = cari(semua);
    if (versi !== undefined && d?.versi !== versi && !semua.some((x) => x.versi === versi)) {
      semua = await this.daftar(sekarang.getTime(), true);
      d = cari(semua);
    }
    if (!d) return { ok: false, alasan: "BELUM_ADA" };
    if (versi !== undefined && d.versi !== versi) {
      return { ok: false, alasan: "VERSI_BERUBAH", versiBerlaku: d.versi };
    }
    const isi = this.teks(jenis, d.versi, d.hashIsi);
    if (isi === null) return { ok: false, alasan: "TEKS_TIDAK_TERSEDIA" };
    return {
      ok: true,
      jenis,
      versi: d.versi,
      berlakuMulai: d.berlakuMulai,
      hashIsi: d.hashIsi,
      isi,
    };
  }

  status(akunId: string): Promise<StatusPersetujuanJenis[]> {
    return this.o.repo.status(akunId, this.sekarang());
  }

  async setujui(
    akunId: string,
    dokumen: readonly DokumenDisetujui[],
    kanal: KanalPersetujuan,
  ): Promise<HasilSetujuLayanan> {
    // Satu jam untuk seluruh permintaan (cek teks & pencatatan memakai `sekarang` yang sama).
    const sekarang = this.sekarang();
    // Hanya versi yang teksnya bisa dibaca pengguna yang boleh disetujui (data segar, tanpa cache).
    // Versi selain yang berlaku / hash berbeda tidak diperiksa di sini: repo menolaknya (409).
    const semua = await this.o.repo.daftarDokumen();
    const berlaku = statusPersetujuanLegal(semua, new Set(), sekarang);
    for (const d of dokumen) {
      const kini = berlaku.find((s) => s.jenis === d.jenis)?.berlaku;
      const baris = kini?.versi === d.versi ? semua.find((x) => x.id === kini.id) : undefined;
      if (baris && this.teks(d.jenis, d.versi, baris.hashIsi) === null) {
        return { ok: false, alasan: "TEKS_TIDAK_TERSEDIA" };
      }
    }
    return this.o.repo.setujui({ akunId, dokumen, kanal, sekarang });
  }
}
