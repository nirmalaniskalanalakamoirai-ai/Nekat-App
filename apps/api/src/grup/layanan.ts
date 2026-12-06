// Use case grup (T-022a): rangkai RepoGrup (PostgreSQL, transaksi berkunci) + snapshot katalog (T-025,
// harga engine T-020 + stok snapshot lokal) → KonteksBelanja untuk klien.
//
// Harga SELALU dari engine harga + data DB (snapshot katalog yang sama dengan kartu/detail, PG-6);
// klien tidak pernah mengirim harga/nominal/akun. Snapshot disiapkan SEBELUM transaksi (tanpa I/O lain
// di dalam transaksi); syarat dihitung ulang di dalam kunci grup oleh repo.
import {
  cekGrupMasihMengumpulkan,
  cekSlotBolehGabung,
  GalatGrup,
  hitungSyaratGrup,
  rincianKeranjangGrup,
  type HasilKeluar,
  type KeadaanAnggota,
  type KeadaanGrup,
  type KonfigurasiGrup,
  type RepoGrup,
  type SatuanPerId,
  type StatusSyaratGrup,
  type TujuanMasukan,
} from "@nekat/domain";
import type { LayananKatalog } from "../katalog/layanan.js";

/** Snapshot katalog gagal dimuat (H14: sumber stok/DB tak terjangkau) → 503. */
export class GalatKatalogGrup extends Error {
  constructor(options?: { cause?: unknown }) {
    super("katalog tidak tersedia", options);
    this.name = "GalatKatalogGrup";
  }
}

export interface OpsiLayananGrup {
  readonly repo: RepoGrup;
  readonly katalog: Pick<LayananKatalog, "snapshot">;
  readonly sekarang?: () => Date;
}

export interface KonteksGrup {
  readonly keadaan: KeadaanAnggota;
  readonly syarat: StatusSyaratGrup;
  readonly satuan: SatuanPerId;
}

export type HasilBaca =
  | { readonly jenis: "ANGGOTA"; readonly konteks: KonteksGrup }
  | {
      readonly jenis: "BUKAN_ANGGOTA";
      readonly keadaan: Extract<KeadaanGrup, { jenis: "BUKAN_ANGGOTA" }>;
      readonly syarat: StatusSyaratGrup;
      /** Status & waktu masih mengizinkan gabung (zona/S&K dicek saat gabung). */
      readonly bisaGabung: boolean;
    };

export class LayananGrup {
  readonly #o: OpsiLayananGrup;
  readonly #sekarang: () => Date;

  constructor(o: OpsiLayananGrup) {
    this.#o = o;
    this.#sekarang = o.sekarang ?? (() => new Date());
  }

  async #satuan(gudangId: string): Promise<SatuanPerId> {
    try {
      return (await this.#o.katalog.snapshot(gudangId)).satuanPerId;
    } catch (err) {
      throw new GalatKatalogGrup({ cause: err });
    }
  }

  /** Gudang grup dari kode (tanpa kunci) → snapshot. `null` = kode tidak ada. */
  async #siapkan(kode: string): Promise<{ satuan: SatuanPerId; konfig: KonfigurasiGrup } | null> {
    const g = await this.#o.repo.cariGrup(kode);
    if (!g) return null;
    const [satuan, konfig] = await Promise.all([
      this.#satuan(g.gudangId),
      this.#o.repo.konfigurasi(),
    ]);
    return { satuan, konfig };
  }

  #syarat(k: KeadaanGrup, satuan: SatuanPerId, konfig: KonfigurasiGrup): StatusSyaratGrup {
    return hitungSyaratGrup(k.barisSemua, satuan, {
      minAkun: k.grup.minAkun,
      minTotalRp: konfig.minTotalRp,
    });
  }

  #konteks(k: KeadaanAnggota, satuan: SatuanPerId, konfig: KonfigurasiGrup): KonteksGrup {
    return { keadaan: k, satuan, syarat: this.#syarat(k, satuan, konfig) };
  }

  async buat(akunId: string, slotKirimId: string, tujuan: TujuanMasukan): Promise<KonteksGrup> {
    const konfig = await this.#o.repo.konfigurasi();
    const k = await this.#o.repo.buatGrup({
      akunId,
      slotKirimId,
      tujuan,
      sekarang: this.#sekarang(),
      konfig,
    });
    return this.#konteks(k, await this.#satuan(k.grup.gudangId), konfig);
  }

  /** `null` = kode tidak ada (404). */
  async gabung(akunId: string, kode: string, tujuan: TujuanMasukan): Promise<KonteksGrup | null> {
    const s = await this.#siapkan(kode);
    if (!s) return null;
    const k = await this.#o.repo.gabung({
      akunId,
      kode,
      tujuan,
      sekarang: this.#sekarang(),
      konfig: s.konfig,
      satuan: s.satuan,
    });
    return this.#konteks(k, s.satuan, s.konfig);
  }

  async ubahItem(
    akunId: string,
    kode: string,
    satuanJualId: string,
    qty: number,
  ): Promise<KonteksGrup | null> {
    const s = await this.#siapkan(kode);
    if (!s) return null;
    const k = await this.#o.repo.ubahItem({
      akunId,
      kode,
      satuanJualId,
      qty,
      sekarang: this.#sekarang(),
      konfig: s.konfig,
      satuan: s.satuan,
    });
    return this.#konteks(k, s.satuan, s.konfig);
  }

  async keluar(akunId: string, kode: string): Promise<HasilKeluar | null> {
    const s = await this.#siapkan(kode);
    if (!s) return null;
    return this.#o.repo.keluar({
      akunId,
      kode,
      sekarang: this.#sekarang(),
      konfig: s.konfig,
      satuan: s.satuan,
    });
  }

  async baca(akunId: string, kode: string): Promise<HasilBaca | null> {
    const k = await this.#o.repo.baca({ akunId, kode });
    if (!k) return null;
    const [satuan, konfig] = await Promise.all([
      this.#satuan(k.grup.gudangId),
      this.#o.repo.konfigurasi(),
    ]);
    if (k.jenis === "BUKAN_ANGGOTA") {
      let bisaGabung = true;
      try {
        cekGrupMasihMengumpulkan(k.grup);
        cekSlotBolehGabung({ ...k.slot, zonaId: k.grup.zonaId }, this.#sekarang(), konfig);
      } catch (e) {
        if (!(e instanceof GalatGrup)) throw e;
        bisaGabung = false;
      }
      return {
        jenis: "BUKAN_ANGGOTA",
        keadaan: k,
        syarat: this.#syarat(k, satuan, konfig),
        bisaGabung,
      };
    }
    return { jenis: "ANGGOTA", konteks: this.#konteks(k, satuan, konfig) };
  }
}

/** Rincian keranjang akun sesi (K-32: hanya milik sendiri) untuk DTO. */
export function rincianSaya(k: KonteksGrup) {
  return rincianKeranjangGrup(k.keadaan.barisSaya, k.satuan, k.syarat);
}
