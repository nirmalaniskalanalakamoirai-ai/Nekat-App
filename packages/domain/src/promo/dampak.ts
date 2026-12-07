// Pratinjau dampak aturan diskon (panel admin, engine-harga §6.4) dan promo untuk kartu katalog (U-09).
// Keduanya memakai pagar yang SAMA dengan evaluasi tagihan (`pengurangMaksPagar`).
import type { Rasional } from "../harga/tipe.js";
import { barisDalamCakupan, cekAturanDiskonBerlaku, potonganKotor } from "./evaluasi.js";
import { batasBawahValid, pengurangMaksPagar } from "./pagar.js";
import type { AturanDiskon, KonfigurasiPromo, KonteksPromo } from "./tipe.js";

/** Harga satu satuan jual pada satu level harga (dari `TabelHarga` sel yang valid). */
export interface HargaLevelDampak {
  /** Level HARGA baris (SATUAN = harga satuan; MITRA_GROSIR = harga Belanja Bareng/grup). */
  readonly level: "SATUAN" | "MITRA_GROSIR";
  readonly hargaRp: number;
}

export interface SatuanDampak {
  readonly idSatuanJual: string;
  readonly idProduk: string;
  readonly kategoriIds: readonly string[];
  readonly modalRp: number;
  readonly phi: Rasional;
  readonly harga: readonly HargaLevelDampak[];
}

/**
 * AMAN: potongan terburuk (keranjang hanya 1 unit satuan ini) lolos pagar penuh.
 * DIBATASI: potongan akan dikurangi sampai pagar (PROMO_DIBATASI).
 * TERBLOKIR: barang sudah di batas bawah; potongan selalu 0.
 */
export type StatusDampak = "AMAN" | "DIBATASI" | "TERBLOKIR";

export interface BarisDampak {
  readonly idSatuanJual: string;
  readonly idProduk: string;
  readonly level: HargaLevelDampak["level"];
  readonly status: StatusDampak;
}

export interface HasilDampak {
  /** null = batas bawah β belum diatur → aturan tidak bisa diaktifkan. */
  readonly batasBawahDiatur: boolean;
  readonly jumlahTerdampak: number;
  readonly aman: number;
  readonly dibatasi: number;
  readonly terblokir: number;
  /** Hanya baris DIBATASI / TERBLOKIR (untuk peringatan admin). */
  readonly peringatan: readonly BarisDampak[];
  /**
   * true bila aturan PASTI melanggar pagar untuk SEMUA satuan terdampak (engine-harga §6.4,
   * `PROMO_DI_BAWAH_BATAS`) → aktivasi ditolak. Tidak ada satuan terdampak = tidak ditolak (peringatan).
   */
  readonly tolak: boolean;
}

/** Status satu (satuan, level) untuk keranjang terburuk: 1 unit satuan itu saja. */
export function statusDampakSatu(
  a: Pick<AturanDiskon, "jenis" | "nilaiBp" | "nilaiRp">,
  hargaRp: number,
  modalRp: number,
  phi: Rasional,
  batasBawahBp: number,
): StatusDampak {
  const b = { hargaRp, qty: 1, modalRp, phi };
  const maks = pengurangMaksPagar(b, batasBawahBp);
  if (maks === 0n) return "TERBLOKIR";
  return potonganKotor(a, BigInt(hargaRp)) <= maks ? "AMAN" : "DIBATASI";
}

/**
 * Pratinjau dampak aturan atas satuan jual yang tayang. Cakupan PRODUK/KATEGORI menyaring satuan;
 * SEMUA/LEVEL/ZONA mengenai semua satuan. Syarat periode/kuota/zona tidak dicek di sini (pratinjau
 * bentuk aturan, bukan keadaan saat ini). Level member aturan tidak menyaring level HARGA: pembeli
 * PERORANGAN di grup tetap membayar harga Belanja Bareng, jadi kedua level harga dinilai.
 */
export function pratinjauDampakDiskon(
  a: Pick<AturanDiskon, "jenis" | "nilaiBp" | "nilaiRp" | "cakupanJenis" | "cakupanIds">,
  satuan: readonly SatuanDampak[],
  konfig: KonfigurasiPromo,
): HasilDampak {
  const beta = konfig.batasBawahBp;
  if (!batasBawahValid(beta)) {
    return {
      batasBawahDiatur: false,
      jumlahTerdampak: 0,
      aman: 0,
      dibatasi: 0,
      terblokir: 0,
      peringatan: [],
      tolak: true,
    };
  }
  const hasil: BarisDampak[] = [];
  for (const s of satuan) {
    if (!barisDalamCakupan(a, s)) continue;
    for (const h of s.harga) {
      hasil.push({
        idSatuanJual: s.idSatuanJual,
        idProduk: s.idProduk,
        level: h.level,
        status: statusDampakSatu(a, h.hargaRp, s.modalRp, s.phi, beta),
      });
    }
  }
  const hitung = (st: StatusDampak) => hasil.filter((x) => x.status === st).length;
  const terblokir = hitung("TERBLOKIR");
  return {
    batasBawahDiatur: true,
    jumlahTerdampak: hasil.length,
    aman: hitung("AMAN"),
    dibatasi: hitung("DIBATASI"),
    terblokir,
    peringatan: hasil.filter((x) => x.status !== "AMAN"),
    tolak: hasil.length > 0 && terblokir === hasil.length,
  };
}

/** Label bawaan chip promo bila admin tidak mengisi `labelTampil` (U-09: label saja, tanpa nominal). */
export const LABEL_PROMO_BAWAAN = "Promo";

export interface PromoKartu {
  readonly aturanId: string;
  readonly label: string;
  readonly berlakuSampai: Date;
}

/**
 * Promo untuk kartu & detail produk (PG-6: SATU fungsi untuk keduanya). U-09 DEFAULT SEMENTARA:
 * label saja + "s.d. tanggal", tanpa nominal & tanpa harga setelah promo (diskon K-21 dihitung atas
 * total tagihan). Konteks katalog anonim = level SATUAN (DS-03). Aturan yang pasti terblokir pagar
 * untuk SEMUA satuan produk tidak ditampilkan (chip tidak menjanjikan potongan yang tidak mungkin).
 * Beberapa aturan → berakhir paling awal, lalu id (deterministik).
 */
export function promoUntukProduk(
  aturan: readonly AturanDiskon[],
  produk: {
    readonly idProduk: string;
    readonly kategoriIds: readonly string[];
    readonly satuan: readonly SatuanDampak[];
  },
  k: Pick<KonteksPromo, "sekarang" | "zonaId">,
  konfig: KonfigurasiPromo,
): PromoKartu | null {
  const beta = konfig.batasBawahBp;
  if (!batasBawahValid(beta)) return null;
  const konteks: KonteksPromo = { sekarang: k.sekarang, zonaId: k.zonaId, levelAkun: "SATUAN" };
  const cocok = aturan.filter((a) => {
    if (cekAturanDiskonBerlaku(a, konteks) !== null) return false;
    if (!barisDalamCakupan(a, produk)) return false;
    return produk.satuan.some((s) =>
      s.harga.some((h) => statusDampakSatu(a, h.hargaRp, s.modalRp, s.phi, beta) !== "TERBLOKIR"),
    );
  });
  cocok.sort(
    (x, y) =>
      x.berlakuSampai.getTime() - y.berlakuSampai.getTime() ||
      (x.id < y.id ? -1 : x.id > y.id ? 1 : 0),
  );
  const a = cocok[0];
  if (!a) return null;
  const label = a.labelTampil?.trim();
  return {
    aturanId: a.id,
    label: label && label.length > 0 ? label : LABEL_PROMO_BAWAAN,
    berlakuSampai: a.berlakuSampai,
  };
}
