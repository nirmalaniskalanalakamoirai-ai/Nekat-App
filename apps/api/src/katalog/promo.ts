// Promo katalog (T-032, U-09): aturan diskon aktif + konfigurasi β, di-cache singkat seperti snapshot
// katalog. Gagal memuat promo TIDAK menggagalkan katalog: kartu tetap tampil dengan `promo: null`
// (harga tidak pernah bergantung pada promo, PG-6).
import type { RepoPromoKatalog } from "@nekat/db";
import type { SatuanDampakBernama } from "../admin/rute-promo.js";
import type { LayananKatalog } from "./layanan.js";
import {
  promoProdukKatalog,
  satuanDampakDariKatalog,
  type AturanDiskon,
  type KonfigurasiHarga,
  type KonfigurasiPromo,
  type ProdukTampil,
  type PromoKartu,
  type SnapshotKatalog,
} from "@nekat/domain";

/**
 * Sumber pratinjau dampak panel admin (T-032): satuan tayang di snapshot katalog gudang PUSAT, dengan
 * harga & modal dari tabel harga yang SAMA dengan kartu (PG-6). Internal admin; tanpa nominal di DTO.
 */
export function sumberDampakKatalog(
  katalog: Pick<LayananKatalog, "idGudang" | "snapshot">,
  kodeGudangPusat: string,
  konfigurasiHarga: KonfigurasiHarga,
): () => Promise<SatuanDampakBernama[]> {
  return async () => {
    const id = await katalog.idGudang(kodeGudangPusat);
    if (id === null) return [];
    const s = await katalog.snapshot(id);
    const hasil: SatuanDampakBernama[] = [];
    for (const info of s.satuanPerId.values()) {
      const x = satuanDampakDariKatalog(info, konfigurasiHarga);
      if (!x) continue;
      hasil.push({
        ...x,
        namaProduk: info.namaVarian ? `${info.namaProduk} — ${info.namaVarian}` : info.namaProduk,
        labelSatuan: info.satuan.label,
      });
    }
    return hasil;
  };
}

export interface OpsiLayananPromoKatalog {
  readonly repo: Pick<RepoPromoKatalog, "aturanDiskonAktif" | "konfigurasi" | "idZona">;
  /** Konfigurasi harga yang SAMA dengan LayananKatalog (faktor PPN untuk pagar). */
  readonly konfigurasiHarga: KonfigurasiHarga;
  /** Umur cache (ms). 0 = tanpa cache. */
  readonly cacheMs?: number;
  readonly sekarang?: () => Date;
}

export interface DataPromoKatalog {
  readonly aturan: readonly AturanDiskon[];
  readonly konfig: KonfigurasiPromo;
}

interface Entri<T> {
  readonly kedaluwarsa: number;
  readonly janji: Promise<T>;
}

export class LayananPromoKatalog {
  readonly #o: OpsiLayananPromoKatalog;
  readonly #cacheMs: number;
  readonly #sekarang: () => Date;
  #data: Entri<DataPromoKatalog> | null = null;
  readonly #zona = new Map<string, Entri<string | null>>();

  constructor(o: OpsiLayananPromoKatalog) {
    this.#o = o;
    this.#cacheMs = o.cacheMs ?? 10_000;
    this.#sekarang = o.sekarang ?? (() => new Date());
  }

  sekarang(): Date {
    return this.#sekarang();
  }

  data(): Promise<DataPromoKatalog> {
    const kini = this.#sekarang().getTime();
    if (this.#data && this.#data.kedaluwarsa > kini) return this.#data.janji;
    const janji = Promise.all([this.#o.repo.aturanDiskonAktif(), this.#o.repo.konfigurasi()]).then(
      ([aturan, k]) => ({ aturan, konfig: { batasBawahBp: k.batasBawahBp } }),
    );
    if (this.#cacheMs > 0) {
      const entri = { kedaluwarsa: kini + this.#cacheMs, janji };
      this.#data = entri;
      janji.catch(() => {
        if (this.#data === entri) this.#data = null;
      });
    }
    return janji;
  }

  idZona(kode: string): Promise<string | null> {
    const kini = this.#sekarang().getTime();
    const ada = this.#zona.get(kode);
    if (ada && ada.kedaluwarsa > kini) return ada.janji;
    const janji = this.#o.repo.idZona(kode);
    if (this.#cacheMs > 0) {
      this.#zona.set(kode, { kedaluwarsa: kini + this.#cacheMs, janji });
      janji.catch(() => {
        if (this.#zona.get(kode)?.janji === janji) this.#zona.delete(kode);
      });
    }
    return janji;
  }

  /** Promo untuk satu produk (kartu & detail memanggil fungsi yang SAMA). */
  promo(
    p: ProdukTampil,
    s: SnapshotKatalog,
    d: DataPromoKatalog,
    zonaId: string | null,
  ): PromoKartu | null {
    return promoProdukKatalog(
      p,
      s,
      d.aturan,
      { sekarang: this.#sekarang(), zonaId },
      this.#o.konfigurasiHarga,
      d.konfig,
    );
  }
}
