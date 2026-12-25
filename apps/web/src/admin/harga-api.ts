// Klien API panel "Harga & Margin" (T-037), selaras apps/api/src/admin/rute-harga.ts.
import { minta } from "./api";

export type LevelHarga = "SATUAN" | "MITRA_GROSIR" | "FRANCHISE";
export const LEVEL_HARGA: readonly LevelHarga[] = ["SATUAN", "MITRA_GROSIR", "FRANCHISE"];

export type IsianSel = { mode: "PERSEN"; persen: string } | { mode: "RUPIAH"; rupiah: number };
export type StatusProdukHarga = "TAYANG" | "KURANG_LENGKAP" | "TIDAK_TAYANG";
export type FilterStatus = "semua" | "tidak_tayang" | "kurang_lengkap" | "tayang";

export interface KonteksPanelHarga {
  sumberInventori: "local" | "gudang";
  ppnDikonfigurasi: boolean;
  levelAktif: LevelHarga[];
  mitraWajibUntukTayang: boolean;
}

export interface ProdukHargaRingkas {
  id: string;
  nama: string;
  aktif: boolean;
  bebasPpn: boolean;
  status: StatusProdukHarga;
  satuan: number;
  satuanTayang: number;
  tanpaHargaGrup: number;
  alasan: string[];
}

export interface DaftarHarga {
  konteks: KonteksPanelHarga;
  total: number;
  halaman: number;
  terpotong: boolean;
  jumlahStatus: { tidakTayang: number; kurangLengkap: number; tayang: number };
  produk: ProdukHargaRingkas[];
}

export interface MasalahSel {
  kode: string;
  jenis: "ERROR" | "PERINGATAN" | "INFO";
  pesan: string;
}

export interface SelHasil {
  hargaTerhitung: number | null;
  harga: number | null;
  margin: number | null;
  markupBp: number | null;
  valid: boolean;
  aktif: boolean;
  masalah: MasalahSel[];
}

export interface TimpaanModal {
  modalRp: number;
  catatan: string;
  kedaluwarsaPada: string | null;
}

export interface SatuanHasil {
  id: string;
  jenis: string;
  label: string;
  isi: number;
  isian: Record<LevelHarga, IsianSel | null> | null;
  moqMitraGrosir: number | null;
  bolehGrup: boolean;
  modal: {
    efektifRp: number | null;
    sumber: "TIMPAAN" | "MANUAL" | "GUDANG" | null;
    tersimpanRp: number | null;
    sumberTersimpan: "MANUAL" | "GUDANG" | null;
    dataPada: string | null;
  };
  timpaan: TimpaanModal | null;
  /** T-059: timpaan aktif < modal Gudang terkini (hanya penanda tinjau; tidak mengubah apa pun). */
  timpaanDiBawahModalGudang?: boolean;
  sel: Record<LevelHarga, SelHasil>;
  tayang: boolean;
  statusTayang: "TAYANG" | "TIDAK_TAYANG" | "PERLU_DITINJAU";
  alasan: { kode: string; pesan: string }[];
  tampilan: { hargaSatuan: number; hargaBelanjaBareng: number | null } | null;
  hematGrupRp: number | null;
}

export interface HasilHarga {
  status: StatusProdukHarga;
  ringkas: { satuan: number; tayang: number; tanpaHargaGrup: number; status: StatusProdukHarga };
  bebasPpn: boolean;
  sku: {
    id: string;
    kodeSku: string;
    namaVarian: string | null;
    aktif: boolean;
    satuan: SatuanHasil[];
  }[];
}

export interface GalatIsian {
  satuanJualId: string | null;
  level: LevelHarga | null;
  bidang: "sel" | "modal" | "timpaan" | "moq" | "produk" | "satuan";
  kode: string;
  pesan: string;
}

export interface Peringatan {
  satuanJualId: string | null;
  level: LevelHarga | null;
  kode: string;
  pesan: string;
}

export interface PerubahanTayang {
  satuanJualId: string;
  label: string;
  dari: boolean;
  ke: boolean;
}

export interface DampakPromo {
  aturanId: string;
  namaAturan: string;
  satuanJualId: string;
  level: "SATUAN" | "MITRA_GROSIR";
  status: "DIBATASI" | "TERBLOKIR";
}

export interface DetailHarga {
  konteks: KonteksPanelHarga;
  produk: { id: string; nama: string; aktif: boolean; bebasPpn: boolean; kategoriKode: string };
  versi: string;
  hasil: HasilHarga;
  peringatan: Peringatan[];
  info: Peringatan[];
  galat: GalatIsian[];
}

export interface Pratinjau {
  versi: string;
  hasil: HasilHarga;
  galat: GalatIsian[];
  peringatan: Peringatan[];
  info: Peringatan[];
  perubahanTayang: PerubahanTayang[];
  dampakPromo: DampakPromo[];
  tandaKonfirmasi: string;
  bisaDisimpan: boolean;
}

export interface UbahSatuan {
  id: string;
  sel: Record<LevelHarga, IsianSel | null>;
  moqMitraGrosir: number | null;
  bolehGrup: boolean;
  modalRp?: number | null;
  timpaan?: TimpaanModal | null;
}

export interface BadanUbah {
  bebasPpn?: boolean;
  satuan: UbahSatuan[];
}

export const apiHarga = {
  daftar: (cari: string, status: FilterStatus, halaman: number) =>
    minta<DaftarHarga>(
      "GET",
      `/harga?${new URLSearchParams({ cari, status, halaman: String(halaman) }).toString()}`,
    ),
  detail: (id: string) => minta<DetailHarga>("GET", `/harga/produk/${encodeURIComponent(id)}`),
  pratinjau: (id: string, badan: BadanUbah) =>
    minta<Pratinjau>("POST", `/harga/produk/${encodeURIComponent(id)}/pratinjau`, badan),
  simpan: (
    id: string,
    badan: BadanUbah & {
      versiSebelum: string;
      alasan: string;
      kodeTotp: string;
      tandaKonfirmasi: string;
    },
  ) => minta<{ versi: string }>("PUT", `/harga/produk/${encodeURIComponent(id)}`, badan),
};
