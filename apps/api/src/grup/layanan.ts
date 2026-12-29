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
  type BatasLingkaran,
  type HasilKeluar,
  type KeadaanAnggota,
  type KeadaanGrup,
  type KonfigurasiGrup,
  type RepoGrup,
  type RepoLingkaran,
  type RingkasanUndangan,
  type HasilBelanjaLagiRepo,
  type SatuanPerId,
  type SlotTersimpan,
  type StatusSyaratGrup,
  type TujuanKirim,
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
  /** T-075b "Belanja Bareng lagi" (WF-3). Kosong → `belanjaLagi` tidak tersedia (rute 503). */
  readonly lingkaran?: Pick<RepoLingkaran, "belanjaLagi">;
}

/** T-075b: hasil `LayananGrup.belanjaLagi` (spec T-074 §10). */
export interface HasilBelanjaLagi {
  readonly hasil: "BARU" | "SUDAH_ADA";
  readonly konteks: KonteksGrup;
  readonly undangan: RingkasanUndangan;
  readonly wa: HasilBelanjaLagiRepo["wa"];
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

/** T-027: batas jumlah grup berjalan yang dibaca untuk pita katalog (F-16: bisa > 1, beda slot). */
export const MAKS_GRUP_SAYA = 5;

/** T-033c: batas jumlah slot yang ditawarkan di layar Buat Grup (teknis, bukan aturan bisnis). */
export const MAKS_SLOT_BUAT_GRUP = 10;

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

  async buat(akunId: string, slotKirimId: string, tujuan: TujuanKirim): Promise<KonteksGrup> {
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

  /** T-075b: `belanjaLagi` bisa dipanggil (repo lingkaran terpasang). */
  get bisaBelanjaLagi(): boolean {
    return this.#o.lingkaran !== undefined;
  }

  /**
   * T-075b WF-3 (spec T-074 §6.3, §10): konfigurasi grup disiapkan di sini lalu SATU transaksi repo lingkaran
   * (yang memanggil inti `buatGrup(tx)` T-022a). Snapshot katalog gudang grup → `KonteksBelanja` sama dengan
   * `POST /api/grup`. `akunId` dari sesi; zona selalu diturunkan server dari `tujuan`.
   */
  async belanjaLagi(m: {
    readonly akunId: string;
    readonly lingkaranId: string;
    readonly tujuan: TujuanKirim;
    readonly slotKirimId: string | null;
    readonly batas: BatasLingkaran;
  }): Promise<HasilBelanjaLagi> {
    const repoLingkaran = this.#o.lingkaran;
    if (!repoLingkaran) throw new Error("repo lingkaran belum dipasang");
    const konfig = await this.#o.repo.konfigurasi();
    const h = await repoLingkaran.belanjaLagi({ ...m, konfig, sekarang: this.#sekarang() });
    return {
      hasil: h.hasil,
      konteks: this.#konteks(h.keadaan, await this.#satuan(h.keadaan.grup.gudangId), konfig),
      undangan: h.undangan,
      wa: h.wa,
    };
  }

  /** `null` = kode tidak ada (404). */
  async gabung(akunId: string, kode: string, tujuan: TujuanKirim): Promise<KonteksGrup | null> {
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

  /** O-09 (T-068): host memindah grup ke slot lain sebelum tagihan terbit. `null` = kode tidak ada (404). */
  async pindahSlot(
    akunId: string,
    kode: string,
    slotTujuanId: string,
  ): Promise<KonteksGrup | null> {
    const s = await this.#siapkan(kode);
    if (!s) return null;
    const k = await this.#o.repo.pindahSlot({
      akunId,
      kode,
      slotTujuanId,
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

  /**
   * T-027: grup tahap pengumpulan milik akun sesi (peserta hidup, DIBUKA/AKTIF, tagihan belum terbit),
   * urut cut-off terdekat. Dibaca paralel (urutan hasil = urutan kode).
   * Grup yang ditinggalkan di antara dua baca (balapan keluar) dilewati.
   */
  async grupSaya(akunId: string): Promise<KonteksGrup[]> {
    const kode = await this.#o.repo.daftarKodeGrupSaya({ akunId, batas: MAKS_GRUP_SAYA });
    const hasil = await Promise.all(kode.map((k) => this.baca(akunId, k)));
    return hasil.flatMap((h) => (h?.jenis === "ANGGOTA" ? [h.konteks] : []));
  }

  /**
   * T-064 (KP-01, hemat): konteks grup SATU-SATUNYA milik akun. Daftar kode dibaca dulu (maks. 2); bukan
   * tepat satu → null tanpa membaca grup/snapshot.
   */
  async grupTunggal(akunId: string): Promise<KonteksGrup | null> {
    const kode = await this.#o.repo.daftarKodeGrupSaya({ akunId, batas: 2 });
    const satu = kode.length === 1 ? kode[0] : undefined;
    if (satu === undefined) return null;
    const h = await this.baca(akunId, satu);
    return h?.jenis === "ANGGOTA" ? h.konteks : null;
  }

  /**
   * T-033c (layar Buat Grup, T-007 H-04): slot zona yang SEKARANG masih boleh dipakai membuat grup
   * (`cekSlotBolehGabung`: DIBUKA dan sebelum batas grup baru). `null` = zona tidak dikenal/nonaktif.
   * Hanya penawaran: `POST /api/grup` tetap mengecek slot, zona tujuan, dan U-03 di dalam kunci.
   */
  async slotBuatGrup(zonaKode: string): Promise<SlotTersimpan[] | null> {
    const sekarang = this.#sekarang();
    const konfig = await this.#o.repo.konfigurasi();
    // Batas grup baru (TTL / `slot.min_menit_grup_baru`) diterapkan di SQL sebelum LIMIT, agar slot yang
    // terlalu dekat cut-off tidak menghabiskan jatah daftar. cut-off > sekarang + menit ⇔ sekarang < batasGabung.
    const menit = Math.max(konfig.ttlMenit ?? 0, konfig.minMenitGrupBaru ?? 0);
    const cutOffSetelah = new Date(sekarang.getTime() + menit * 60_000);
    const daftar = await this.#o.repo.daftarSlotZona({
      zonaKode,
      cutOffSetelah,
      batas: MAKS_SLOT_BUAT_GRUP,
    });
    if (daftar === null) return null;
    return daftar.filter((s) => {
      try {
        // zonaId tidak dipakai cekSlotBolehGabung; slot sudah disaring per zona oleh repo.
        cekSlotBolehGabung({ ...s, zonaId: "" }, sekarang, konfig);
        return true;
      } catch (e) {
        if (e instanceof GalatGrup) return false;
        throw e;
      }
    });
  }
}

/** Rincian keranjang akun sesi (K-32: hanya milik sendiri) untuk DTO. */
export function rincianSaya(k: KonteksGrup) {
  return rincianKeranjangGrup(k.keadaan.barisSaya, k.satuan, k.syarat);
}
