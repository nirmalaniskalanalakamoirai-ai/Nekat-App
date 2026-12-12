// Aturan simpan panel admin "Diskon & Gratis Ongkir" (T-032), fungsi murni. Field angka boleh kosong
// (null = belum diisi) selama aturan NONAKTIF; aturan AKTIF wajib lengkap. Agen tidak mengisi angka.
import type { LevelHarga } from "../harga/tipe.js";
import { nilaiDiskonValid } from "./evaluasi.js";
import type { CakupanDiskon, JenisDiskon, JenisSubsidiOngkir } from "./tipe.js";

export interface DataAturanDiskonAdmin {
  readonly nama: string;
  readonly labelTampil: string | null;
  readonly jenis: JenisDiskon;
  readonly nilaiBp: number | null;
  readonly nilaiRp: number | null;
  readonly cakupanJenis: CakupanDiskon;
  readonly cakupanIds: readonly string[];
  readonly level: LevelHarga | null;
  readonly minimalBelanjaRp: number | null;
  readonly berlakuMulai: Date;
  readonly berlakuSampai: Date;
  readonly kuota: number | null;
  readonly maksPerAkun: number | null;
  readonly aktif: boolean;
}

export interface DataAturanGratisOngkirAdmin {
  readonly nama: string;
  readonly minimalBelanjaRp: number | null;
  readonly zonaId: string | null;
  readonly level: LevelHarga | null;
  readonly berlakuMulai: Date;
  readonly berlakuSampai: Date;
  readonly subsidiJenis: JenisSubsidiOngkir;
  readonly subsidiMaksRp: number | null;
  readonly kuota: number | null;
  readonly maksPerAkun: number | null;
  readonly aktif: boolean;
}

export type HasilCekAdmin = { readonly ok: true } | { readonly ok: false; readonly alasan: string };

function cekPeriodeKuota(
  d: { berlakuMulai: Date; berlakuSampai: Date; kuota: number | null },
  terpakai: number,
): HasilCekAdmin {
  if (!(d.berlakuSampai.getTime() > d.berlakuMulai.getTime())) {
    return { ok: false, alasan: "Akhir periode harus setelah awal periode." };
  }
  if (d.kuota !== null && d.kuota < terpakai) {
    return {
      ok: false,
      alasan: "Kuota tidak boleh lebih kecil dari jumlah yang sudah terpakai/direservasi.",
    };
  }
  return { ok: true };
}

/** `terpakai` = reservasi hidup saat ini (0 untuk aturan baru). */
export function cekAturanDiskonAdmin(d: DataAturanDiskonAdmin, terpakai = 0): HasilCekAdmin {
  if (d.jenis === "PERSEN" && d.nilaiRp !== null) {
    return { ok: false, alasan: "Diskon persen tidak memakai nilai rupiah." };
  }
  if (d.jenis === "NOMINAL" && d.nilaiBp !== null) {
    return { ok: false, alasan: "Diskon nominal tidak memakai nilai persen." };
  }
  const butuhId =
    d.cakupanJenis === "PRODUK" || d.cakupanJenis === "KATEGORI" || d.cakupanJenis === "ZONA";
  if (butuhId && d.cakupanIds.length === 0) {
    return { ok: false, alasan: "Pilih minimal satu produk/kategori/zona untuk cakupan ini." };
  }
  if (!butuhId && d.cakupanIds.length > 0) {
    return { ok: false, alasan: "Cakupan ini tidak memakai daftar produk/kategori/zona." };
  }
  if (new Set(d.cakupanIds).size !== d.cakupanIds.length) {
    return { ok: false, alasan: "Daftar cakupan berisi duplikat." };
  }
  if (d.cakupanJenis === "LEVEL" && d.level === null) {
    return { ok: false, alasan: "Cakupan level wajib memilih level member." };
  }
  const pk = cekPeriodeKuota(d, terpakai);
  if (!pk.ok) return pk;
  if (d.aktif && !nilaiDiskonValid(d)) {
    return {
      ok: false,
      alasan: "Aturan aktif wajib punya nilai diskon. Isi nilai dulu atau simpan nonaktif.",
    };
  }
  return { ok: true };
}

export function cekAturanGratisOngkirAdmin(
  d: DataAturanGratisOngkirAdmin,
  terpakai = 0,
): HasilCekAdmin {
  if (d.subsidiJenis === "PENUH" && d.subsidiMaksRp !== null) {
    return { ok: false, alasan: "Subsidi penuh tidak memakai batas maksimal." };
  }
  if (d.aktif && d.subsidiJenis === "MAKS" && d.subsidiMaksRp === null) {
    return {
      ok: false,
      alasan: "Aturan aktif dengan subsidi maksimal wajib mengisi batas subsidi.",
    };
  }
  return cekPeriodeKuota(d, terpakai);
}
