// Klien API panel admin (T-036). Same-origin `/api/admin` (dev: proxy Vite). Cookie sesi HttpOnly
// dikelola browser; token CSRF hanya di memori (tidak di localStorage) dan dikirim di header.

import type { NominalLaporanWeb, RingkasLaporanWeb } from "./laporan";

export class GalatAdmin extends Error {
  constructor(
    readonly status: number,
    readonly kode: string,
    pesan: string,
    readonly isian: readonly string[] = [],
    /** Isi respons galat apa adanya (mis. daftar galat per isian T-037). */
    readonly rincian: unknown = null,
  ) {
    super(pesan);
  }
}

/** Nilai teks isian form (FormDataEntryValue File → ""), sudah di-trim. */
export function nilaiForm(f: FormData, nama: string): string {
  const v = f.get(nama);
  return typeof v === "string" ? v.trim() : "";
}

/** Nomor HP ke E.164: "0812…", "62812…", "+62 812-…" → "+62812…". Lainnya apa adanya. */
export function normalisasiHp(masukan: string): string {
  const d = masukan.replace(/[\s().-]/g, "");
  if (d.startsWith("+")) return d;
  if (d.startsWith("62")) return `+${d}`;
  if (d.startsWith("0")) return `+62${d.slice(1)}`;
  if (d.startsWith("8")) return `+62${d}`;
  return d;
}

let csrfToken: string | null = null;
export function aturCsrf(token: string | null): void {
  csrfToken = token;
}

/** Dipanggil saat sesi habis (401) agar UI kembali ke halaman masuk. */
let saatSesiHabis: (() => void) | null = null;
export function aturSaatSesiHabis(fn: (() => void) | null): void {
  saatSesiHabis = fn;
}

export async function minta<T>(
  method: "GET" | "POST" | "PATCH" | "PUT",
  path: string,
  body?: unknown,
): Promise<T> {
  const headers = new Headers({ accept: "application/json" });
  if (body !== undefined) headers.set("content-type", "application/json");
  if (method !== "GET" && csrfToken) headers.set("x-csrf-token", csrfToken);
  const r = await fetch(`/api/admin${path}`, {
    method,
    headers,
    credentials: "same-origin",
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  if (r.status === 204) return undefined as T;
  const isi = (await r.json().catch(() => null)) as
    (T & { kode?: string; pesan?: string; isian?: string[] }) | null;
  if (!r.ok) {
    // 401 di /masuk* = gagal masuk; di /saya = memang belum masuk (bukan "sesi habis").
    if (r.status === 401 && !path.startsWith("/masuk") && path !== "/saya") saatSesiHabis?.();
    throw new GalatAdmin(
      r.status,
      isi?.kode ?? `HTTP_${String(r.status)}`,
      isi?.pesan ?? "Terjadi gangguan. Coba lagi.",
      isi?.isian ?? [],
      isi,
    );
  }
  return isi as T;
}

/** POST yang membalas teks (CSV ekspor T-039). */
async function mintaTeks(
  path: string,
  body: unknown,
): Promise<{ isi: string; terpotong: boolean }> {
  const headers = new Headers({ accept: "text/csv", "content-type": "application/json" });
  if (csrfToken) headers.set("x-csrf-token", csrfToken);
  const r = await fetch(`/api/admin${path}`, {
    method: "POST",
    headers,
    credentials: "same-origin",
    body: JSON.stringify(body),
  });
  if (!r.ok) {
    const isi = (await r.json().catch(() => null)) as { kode?: string; pesan?: string } | null;
    if (r.status === 401) saatSesiHabis?.();
    throw new GalatAdmin(
      r.status,
      isi?.kode ?? `HTTP_${String(r.status)}`,
      isi?.pesan ?? "Terjadi gangguan. Coba lagi.",
    );
  }
  return { isi: await r.text(), terpotong: r.headers.get("x-baris-terpotong") === "1" };
}

// ---------- Tipe respons (selaras apps/api/src/admin/rute.ts) ----------

export interface Saya {
  admin: {
    id: string;
    nama: string;
    peran: string[];
    izin: string[];
    /** T-078b: cakupan gudang (TERBATAS = operasional_gudang). */
    cakupan:
      | { jenis: "SEMUA" }
      | { jenis: "TERBATAS"; gudang: { id: string; kode: string; nama: string }[] };
  };
  csrfToken: string;
  sesiBerakhir: string;
  sumberInventori: "local" | "gudang";
}

export interface Kategori {
  id: string;
  kode: string;
  nama: string;
  aktif: boolean;
  indukId: string | null;
  indukNama: string | null;
  terlarang: boolean;
}

export interface ProdukRingkas {
  id: string;
  kategoriId: string;
  kategoriNama: string;
  indukKategoriNama: string | null;
  nama: string;
  deskripsi: string | null;
  gambarUrl: string | null;
  aktif: boolean;
  bebasPpn: boolean;
  tinjauanKategori: "TIDAK_PERLU" | "MENUNGGU" | "DISETUJUI";
  jumlahSku: number;
  diubahPada: string;
}

export type JenisSatuan = "PCS_1" | "PCS_3" | "LUSIN" | "DUS" | "KOLI";

export interface Satuan {
  id: string;
  skuId: string;
  jenis: JenisSatuan;
  isiSatuanDasar: number;
  beratGram: number;
  tayang: boolean;
  alasanTidakTayang: string[];
}

export interface Sku {
  id: string;
  produkId: string;
  kodeSku: string;
  barcode: string | null;
  namaVarian: string | null;
  satuanDasar: "pcs" | "gram" | "ml";
  aktifDiSumber: boolean;
  satuan: Satuan[];
}

export interface BarisStok {
  skuId: string;
  kodeSku: string;
  namaProduk: string;
  namaVarian: string | null;
  satuanDasar: string;
  gudangId: string;
  tersedia: number | null;
  dataPada: string | null;
  /** T-079: Σ reservasi aktif (+ unit grup terkunci belum dipicking); bebas = tersedia − terikat. */
  terikat: number;
  bebas: number | null;
}

export interface BarisLog {
  id: number;
  waktu: string;
  adminNama: string;
  izinKode: string;
  entitasJenis: string;
  entitasId: string | null;
  sebelum: Record<string, unknown> | null;
  sesudah: Record<string, unknown> | null;
  alasan: string | null;
}

export interface TarifArmada {
  id: string;
  tarifDasarRp: number | null;
  tarifPerKgRp: number | null;
  tarifPerKmRp: number | null;
  berlakuMulai: string;
  sumber: string;
}

export interface ZonaOngkirWeb {
  kode: string;
  namaKelurahan: string;
  aktif: boolean;
  ongkirMinimumRp: number | null;
  versi: string;
}

export interface ArmadaOngkir {
  kode: string;
  nama: string;
  kapasitasGram: number | null;
  aktif: boolean;
  diubahPada: string;
  /** Versi baris untuk kunci optimistik PATCH (`versiSebelum`). */
  versi: string;
  tarif: TarifArmada | null;
  siapDipakai: boolean;
}

/** Aturan diskon (T-032, selaras apps/api/src/admin/rute-promo.ts). */
export interface AturanDiskonAdmin {
  id: string;
  nama: string;
  labelTampil: string | null;
  jenis: "PERSEN" | "NOMINAL";
  nilaiBp: number | null;
  nilaiRp: number | null;
  cakupanJenis: "SEMUA" | "PRODUK" | "KATEGORI" | "LEVEL" | "ZONA";
  cakupanIds: string[];
  level: "SATUAN" | "MITRA_GROSIR" | "FRANCHISE" | null;
  minimalBelanjaRp: number | null;
  berlakuMulai: string;
  berlakuSampai: string;
  kuota: number | null;
  terpakai: number;
  maksPerAkun: number | null;
  aktif: boolean;
  versi: string;
}

export interface AturanGratisOngkirAdmin {
  id: string;
  nama: string;
  minimalBelanjaRp: number | null;
  zonaId: string | null;
  level: "SATUAN" | "MITRA_GROSIR" | "FRANCHISE" | null;
  berlakuMulai: string;
  berlakuSampai: string;
  subsidiJenis: "PENUH" | "MAKS";
  subsidiMaksRp: number | null;
  kuota: number | null;
  terpakai: number;
  maksPerAkun: number | null;
  aktif: boolean;
  versi: string;
}

export interface DampakPromo {
  batasBawahDiatur: boolean;
  jumlahTerdampak: number;
  aman: number;
  dibatasi: number;
  terblokir: number;
  tolak: boolean;
  peringatan: {
    idSatuanJual: string;
    idProduk: string;
    namaProduk: string;
    labelSatuan: string;
    level: string;
    status: "AMAN" | "DIBATASI" | "TERBLOKIR";
  }[];
  peringatanTerpotong: boolean;
}

/** Aktifkan/nonaktifkan aturan promo (T-032); `kodeTotp` wajib sejak T-057. */
export interface StatusPromo {
  aktif: boolean;
  versiSebelum: string;
  alasan: string;
  kodeTotp: string;
}

export interface DataPromo {
  konfigurasi: { batasBawahBp: number | null; rusak: boolean; versi: string | null };
  diskon: AturanDiskonAdmin[];
  gratisOngkir: AturanGratisOngkirAdmin[];
  batas: { nominalRpMaks: number; kuotaMaks: number; batasBawahBpMaks: number };
}

// ---------- Panggilan ----------

export const apiAdmin = {
  masuk: (nomorHp: string, kataSandi: string) =>
    minta<{ langkah: "TOTP"; csrfToken: string }>("POST", "/masuk", { nomorHp, kataSandi }),
  masukTotp: (faktor: { kode: string } | { kodePemulihan: string }) =>
    minta<{ csrfToken: string; sesiBerakhir: string }>("POST", "/masuk/totp", faktor),
  keluar: () => minta<undefined>("POST", "/keluar", {}),
  /** null = belum masuk / sesi habis (401). Galat lain tetap dilempar. */
  saya: async (): Promise<Saya | null> => {
    try {
      return await minta<Saya>("GET", "/saya");
    } catch (err) {
      if (err instanceof GalatAdmin && err.status === 401) return null;
      throw err;
    }
  },

  kategori: () => minta<{ kategori: Kategori[] }>("GET", "/kategori"),
  daftarProduk: (cari: string, halaman: number) =>
    minta<{ produk: ProdukRingkas[]; total: number; halaman: number }>(
      "GET",
      `/produk?${new URLSearchParams({ ...(cari ? { cari } : {}), halaman: String(halaman) }).toString()}`,
    ),
  produk: (id: string) => minta<{ produk: ProdukRingkas; sku: Sku[] }>("GET", `/produk/${id}`),
  buatProduk: (data: Record<string, unknown>) => minta<{ id: string }>("POST", "/produk", data),
  ubahProduk: (id: string, data: Record<string, unknown>) =>
    minta<undefined>("PATCH", `/produk/${id}`, data),
  buatSku: (produkId: string, data: Record<string, unknown>) =>
    minta<{ id: string }>("POST", `/produk/${produkId}/sku`, data),
  ubahSku: (id: string, data: Record<string, unknown>) =>
    minta<undefined>("PATCH", `/sku/${id}`, data),
  buatSatuan: (skuId: string, data: Record<string, unknown>) =>
    minta<{ id: string }>("POST", `/sku/${skuId}/satuan`, data),
  ubahSatuan: (id: string, data: Record<string, unknown>) =>
    minta<undefined>("PATCH", `/satuan/${id}`, data),

  gudang: () =>
    minta<{ gudang: { id: string; kode: string; nama: string; aktif: boolean }[] }>(
      "GET",
      "/gudang",
    ),
  stok: (gudangId: string, cari: string, halaman: number) =>
    minta<{
      sumber: "local" | "gudang";
      dapatDiubah: boolean;
      /** Carry-over T-079: pemegang `stok.impor` (opsional untuk server lama → dianggap tidak). */
      dapatImpor?: boolean;
      gudang: { kode: string; nama: string; aktif: boolean };
      stok: BarisStok[];
      total: number;
    }>(
      "GET",
      `/stok?${new URLSearchParams({ gudangId, ...(cari ? { cari } : {}), halaman: String(halaman) }).toString()}`,
    ),
  aturStok: (data: {
    skuId: string;
    gudangId: string;
    tersedia: number;
    tersediaSebelum: number | null;
    alasan: string;
    konfirmasiDiBawahTerikat?: boolean;
  }) => minta<undefined>("PUT", "/stok", data),

  ongkir: () =>
    minta<{
      armada: ArmadaOngkir[];
      /** T-071 AL-02: ongkir minimum antar rumah per zona (null = belum diisi → antar rumah nonaktif). */
      zona?: ZonaOngkirWeb[];
      batas: { kapasitasGramMaks: number; tarifRpMaks: number };
    }>("GET", "/ongkir"),
  /** T-071 AL-02: isi / kosongkan (null) ongkir minimum zona. TOTP ulang + alasan. */
  ubahOngkirMinimumZona: (
    kode: string,
    data: {
      ongkirMinimumRp: number | null;
      versiSebelum: string;
      alasan: string;
      kodeTotp: string;
    },
  ) => minta<undefined>("PATCH", `/ongkir/zona/${encodeURIComponent(kode)}`, data),
  ubahArmada: (
    kode: string,
    data: {
      kapasitasGram?: number | null;
      aktif?: boolean;
      versiSebelum: string;
      alasan: string;
      /** T-057: TOTP ulang (tindakan uang). */
      kodeTotp: string;
    },
  ) => minta<undefined>("PATCH", `/ongkir/armada/${encodeURIComponent(kode)}`, data),
  simpanTarif: (
    kode: string,
    data: {
      tarifDasarRp: number | null;
      tarifPerKgRp: number | null;
      tarifPerKmRp: number | null;
      tarifIdSebelum: string | null;
      alasan: string;
      kodeTotp: string;
    },
  ) => minta<{ id: string }>("POST", `/ongkir/armada/${encodeURIComponent(kode)}/tarif`, data),

  promo: () => minta<DataPromo>("GET", "/promo"),
  aturBatasPromo: (data: {
    batasBawahBp: number | null;
    versiSebelum: string | null;
    alasan: string;
    kodeTotp: string;
  }) => minta<undefined>("PUT", "/promo/konfigurasi", data),
  pratinjauDiskon: (data: Record<string, unknown>) =>
    minta<DampakPromo>("POST", "/promo/diskon/pratinjau", data),
  // T-057: semua mutasi promo wajib `kodeTotp` (TOTP ulang, tindakan uang).
  buatDiskon: (data: Record<string, unknown> & { alasan: string; kodeTotp: string }) =>
    minta<{ id: string; dampak: DampakPromo | null }>("POST", "/promo/diskon", data),
  ubahDiskon: (
    id: string,
    data: Record<string, unknown> & { versiSebelum: string; alasan: string; kodeTotp: string },
  ) => minta<{ dampak: DampakPromo | null }>("PUT", `/promo/diskon/${id}`, data),
  statusDiskon: (id: string, data: StatusPromo) =>
    minta<{ dampak: DampakPromo | null }>("PATCH", `/promo/diskon/${id}/status`, data),
  buatGratisOngkir: (data: Record<string, unknown> & { alasan: string; kodeTotp: string }) =>
    minta<{ id: string }>("POST", "/promo/gratis-ongkir", data),
  ubahGratisOngkir: (
    id: string,
    data: Record<string, unknown> & { versiSebelum: string; alasan: string; kodeTotp: string },
  ) => minta<undefined>("PUT", `/promo/gratis-ongkir/${id}`, data),
  statusGratisOngkir: (id: string, data: StatusPromo) =>
    minta<undefined>("PATCH", `/promo/gratis-ongkir/${id}/status`, data),

  log: (sebelumId?: number) =>
    minta<{ log: BarisLog[]; berikutnya: number | null }>(
      "GET",
      `/log${sebelumId ? `?sebelumId=${String(sebelumId)}` : ""}`,
    ),
};

// ---------- T-039 grup & pesanan (selaras apps/api/src/admin/rute-grup.ts) ----------

export interface SlotRingkasAdmin {
  id: string;
  tanggal: string;
  mulai: string;
  selesai: string;
  cutOffPada: string;
  status: string;
}

export interface GrupRingkasAdmin {
  id: string;
  kode: string;
  status: string;
  alasanStatus: string | null;
  zona: { id: string; nama: string };
  slot: SlotRingkasAdmin;
  minAkun: number;
  akunBerbarang: number;
  akunLunas: number;
  totalBelanjaRp: number | null;
  caraBayar: string;
  tinjauanTerbuka: number;
  permintaanMenunggu: boolean;
  dibuatPada: string;
}

export interface TinjauanAdmin {
  id: string;
  jenis: string;
  entitasJenis: string;
  entitasId: string;
  status: string;
  alasan: string | null;
  catatan: string | null;
  dibuatPada: string;
  selesaiPada: string | null;
  grup: { id: string; kode: string; status: string } | null;
  tindakan: ("LEPAS_TAHAN" | "BATALKAN_GRUP" | "TUTUP_CATATAN" | "TUTUP_TAGIHAN" | "LEPAS_DANA")[];
  menungguKeputusan: string | null;
}

export interface DetailGrupAdmin extends GrupRingkasAdmin {
  versi: string;
  gudang: string;
  menitSiapPicking: number | null;
  batasTahan: string | null;
  peserta: {
    id: string;
    label: string;
    peran: string;
    status: string;
    caraKirim: string | null;
    dropPoint: string | null;
    akunStatus: string;
    danaDitahan: boolean;
    bergabungPada: string;
    namaSamaran?: string;
    hpSamaran?: string | null;
  }[];
  tagihan: {
    id: string;
    nomor: string;
    status: string;
    gabungan: boolean;
    pembayar: string;
    biayaAdminRp: number | null;
    ongkirRp: number | null;
    totalRp: number | null;
    saldoDipakaiRp: number | null;
    sisaBayarRp: number | null;
    diterbitkanPada: string;
    lunasPada: string | null;
  }[];
  pembayaran: {
    id: string;
    invoiceId: string;
    metode: string;
    kanal: string | null;
    jumlahRp: number | null;
    status: string;
    paidAtGateway: string | null;
  }[];
  ledger: {
    id: number;
    jenis: string;
    jumlahRp: number | null;
    akun: string;
    kunci: string;
    dibuatPada: string;
  }[];
  tinjauan: TinjauanAdmin[];
  permintaanLepasTahan: {
    id: string;
    status: string;
    hasil: string | null;
    percobaan: number;
    dibuatPada: string;
  }[];
  /** T-067 (AG-09): anggota yang minta batal setelah slot dipindah. */
  batalAnggota?: {
    peserta: string;
    penerimaDana: string;
    jumlahRp: number;
    slotBatalId: string;
    dibuatPada: string;
  }[];
}

export interface SlotAdminWeb extends SlotRingkasAdmin {
  zona: { id: string; nama: string };
  kapasitasGram: number | null;
  menitSiapPicking: number | null;
  versi: string;
  grupPerStatus: Record<string, number>;
}

export interface PesananAdminWeb {
  id: string;
  nomor: string;
  status: string;
  gabungan: boolean;
  grup: { id: string; kode: string; status: string };
  zona: string;
  slot: { tanggal: string; mulai: string; selesai: string };
  jumlahPeserta: number;
  totalRp: number | null;
  saldoDipakaiRp: number | null;
  sisaBayarRp: number | null;
  diterbitkanPada: string;
  lunasPada: string | null;
  pembayaranTerakhir: { metode: string; status: string } | null;
}

export interface TindakanUangGrup {
  versiSebelum: string;
  alasan: string;
  kodeTotp: string;
}

/** Query string tanpa nilai kosong. */
export function qs(o: Record<string, string | number | undefined | null>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o))
    if (v !== undefined && v !== null && v !== "") p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
}

/** T-072 AG-06: kontak penuh satu penerima (hanya lewat tombol tercatat; null = tidak ada). */
export interface KontakPenuhWeb {
  nama: string | null;
  hp: string | null;
  caraKirim: string | null;
  alamat: string | null;
  patokan: string | null;
  catatanKurir: string | null;
}

export const apiGrup = {
  opsi: () =>
    minta<{ zona: { id: string; nama: string }[]; statusGrup: string[]; statusSlot: string[] }>(
      "GET",
      "/grup-opsi",
    ),
  daftar: (f: Record<string, string | number | undefined>) =>
    minta<{ total: number; grup: GrupRingkasAdmin[] }>("GET", `/grup${qs(f)}`),
  detail: (id: string) =>
    minta<{
      grup: DetailGrupAdmin;
      bolehLepasTahan: boolean;
      bolehBatalkan: boolean;
      /** T-072 AG-06 (opsional untuk server lama). */
      bolehKontakPenuh?: boolean;
    }>("GET", `/grup/${id}`),
  /** T-072 AG-06: kontak penuh satu peserta (pii.lihat + alasan + kode authenticator; tercatat). */
  kontakPeserta: (grupId: string, pesertaId: string, d: { alasan: string; kodeTotp: string }) =>
    minta<{ kontak: KontakPenuhWeb }>("POST", `/grup/${grupId}/peserta/${pesertaId}/kontak`, d),
  lepasTahan: (id: string, d: TindakanUangGrup) =>
    minta<{ permintaanId: string }>("POST", `/grup/${id}/lepas-tahan`, d),
  batalkan: (id: string, d: TindakanUangGrup) =>
    minta<{ refundRp: number; danaDitahan: number }>("POST", `/grup/${id}/batalkan`, d),
  slot: (f: { zonaId?: string; status?: string; halaman: number }) =>
    minta<{ total: number; slot: SlotAdminWeb[] }>("GET", `/slot${qs(f)}`),
  batalkanSlot: (
    id: string,
    d: TindakanUangGrup & { slotTujuanId: string; abaikanKapasitas: boolean },
  ) =>
    minta<{
      slotDibatalkan: boolean;
      dipindah: string[];
      perluSlotLain: string[];
      /** T-063 IND-08: pesanan individu di slot yang dibatalkan (opsional untuk server lama). */
      individu?: {
        dibatalkan: number;
        direfund: number;
        danaKembaliRp: number;
        danaDitahan: number;
      };
    }>("POST", `/slot/${id}/batalkan`, d),
  tinjauan: (f: { jenis?: string; status?: string; halaman: number }) =>
    minta<{ total: number; tinjauan: TinjauanAdmin[] }>("GET", `/tinjauan${qs(f)}`),
  tutupTinjauan: (id: string, alasan: string) =>
    minta<undefined>("POST", `/tinjauan/${id}/tutup`, { alasan }),
  pesanan: (f: Record<string, string | number | undefined>) =>
    minta<{ total: number; pesanan: PesananAdminWeb[] }>("GET", `/pesanan${qs(f)}`),
  ekspor: (f: Record<string, string | undefined>) =>
    mintaTeks(
      "/pesanan/ekspor",
      Object.fromEntries(Object.entries(f).filter(([, v]) => v !== undefined && v !== "")),
    ),
};

export const LABEL_STATUS_GRUP: Record<string, string> = {
  DIBUKA: "Dibuka",
  AKTIF: "Mengumpulkan",
  TAGIHAN_TERBIT: "Tagihan terbit",
  CUT_OFF: "Cut-off",
  DITAHAN: "Ditahan",
  HARGA_TERKUNCI: "Harga terkunci",
  LANJUT_SATUAN: "Lanjut harga satuan",
  GAGAL: "Gagal",
  BATAL: "Batal",
  DIPROSES: "Diproses",
  SELESAI: "Selesai",
};

export const LABEL_JENIS_TINJAUAN: Record<string, string> = {
  GRUP_DITAHAN: "Grup ditahan",
  DANA_DITAHAN: "Dana ditahan",
  PEMBAYARAN_YATIM: "Pembayaran tanpa tagihan",
  NOMINAL_TIDAK_COCOK: "Nominal tidak cocok",
  INVOICE_FINAL_BELUM_LUNAS: "Tagihan final belum lunas",
  MODAL_PECAHAN: "Modal pecahan",
  HARGA_PECAHAN: "Harga pecahan",
  KATEGORI: "Kategori",
  SKU_BELUM_DIPETAKAN: "SKU belum dipetakan",
  TIMPAAN_KEDALUWARSA: "Timpaan modal kedaluwarsa",
  PICKING_GAGAL: "Picking gagal",
  KONFLIK_IDEMPOTENSI: "Konflik idempotensi",
  RETUR_STOK: "Barang kembali ke gudang (hitung ulang stok)",
  KODE_AMBIL_TERKUNCI: "Kode ambil salah berulang",
};

export const LABEL_SATUAN: Record<JenisSatuan, string> = {
  PCS_1: "1 pcs",
  PCS_3: "3 pcs",
  LUSIN: "Lusin (12)",
  DUS: "Dus",
  KOLI: "Koli",
};

export const LABEL_ENTITAS: Record<string, string> = {
  produk: "Produk",
  sku: "SKU",
  satuan_jual: "Satuan jual",
  stok_lokasi: "Stok",
  armada: "Armada",
  tarif_armada: "Tarif ongkir",
  zona: "Ongkir minimum zona",
  aturan_diskon: "Aturan diskon",
  aturan_gratis_ongkir: "Aturan gratis ongkir",
  konfigurasi: "Konfigurasi",
  grup: "Grup",
  slot_kirim: "Slot kirim",
  antrean_tinjauan: "Antrean tinjauan",
  pesanan_ekspor: "Ekspor pesanan",
  paket: "Paket kirim",
  daftar_antar: "Daftar antar",
  daftar_picking: "Daftar picking",
  harga_produk: "Harga produk",
  impor_produk: "Impor CSV produk",
  status_cod: "Status COD akun",
  ambang_kpi_cod: "Nilai KPI COD",
  pengajuan_tinjauan: "Pengajuan operasi pembayaran",
};

// ---------- Picking & daftar antar (T-040; selaras apps/api/src/admin/rute-pengiriman.ts) ----------

export interface SlotPengirimanWeb {
  id: string;
  tanggal: string;
  mulai: string;
  selesai: string;
  status: string;
  zona: { id: string; nama: string };
  menitSiapPicking: number | null;
  grupPerStatus: Record<string, number>;
  pickingPerStatus: Record<string, number>;
  paketPerStatus: Record<string, number>;
  versiDaftarAntar: number | null;
  /** T-080a: rincian per gudang pemenuhan yang terlihat (opsional untuk server lama). */
  perGudang?: {
    gudang: GudangPengirimanWeb;
    paketPerStatus: Record<string, number>;
    versiDaftarAntar: number | null;
  }[];
}

export interface GudangPengirimanWeb {
  id: string;
  kode: string;
  nama: string;
}

export interface BarisPickingWeb {
  /** T-080a: baris per (gudang, SKU) — tidak pernah dijumlah lintas gudang. */
  gudangId?: string;
  kodeGudang?: string;
  skuId: string;
  kodeSku: string;
  nama: string;
  satuanDasar: string;
  qty: number;
  rincian: { kode: string; qty: number; caraKirim: string; dropPoint: string | null }[];
}

export interface StopWeb {
  paketId: string;
  kode: string;
  urutan: number;
  caraKirim: string;
  dropPoint: string | null;
  beratGram: number;
  status: string;
  /** T-052c: COD belum dikonfirmasi tunai → jumlah yang ditagih kurir; selain itu null. */
  bayarTunaiRp: number | null;
}

/** GRUP = pesanan grup (T-040); INDIVIDU = pesanan "Beli sendiri" (T-052c). */
export type JenisPesananPengiriman = "GRUP" | "INDIVIDU";

export interface PaketWeb {
  id: string;
  kode: string;
  jenis: JenisPesananPengiriman;
  /** null untuk pesanan individu. */
  grupId: string | null;
  invoiceId: string | null;
  /** Kode grup; pesanan individu = nomor tagihan. */
  kodeGrup: string;
  bayarTunaiRp: number | null;
  caraKirim: string;
  dropPoint: string | null;
  status: string;
  antarGagal: boolean;
  beratGram: number;
  beratTidakLengkap: boolean;
  jumlahUnit: number;
  versi: string;
  /** AL-02: titik antar sudah diverifikasi kurir (ISO) / null. Hanya antar rumah. */
  titikDiverifikasiPada: string | null;
  statusBerikut: string[];
  /** T-062: keadaan kode ambil (tanpa kode). null = pembeli belum membuka kode / bukan drop point. */
  kodeAmbil: { dipakai: boolean; terkunciSampai: string | null; diblokir: boolean } | null;
}

export interface DetailPengirimanWeb {
  slot: SlotPengirimanWeb;
  /** T-080a: gudang pemenuhan di slot yang terlihat (pemilih bila > 1). Opsional untuk server lama. */
  gudang?: GudangPengirimanWeb[];
  /** Bagian gudang yang ditampilkan; null = semua gudang terlihat. */
  gudangDipilih?: GudangPengirimanWeb | null;
  picking: {
    jenis: JenisPesananPengiriman;
    grupId: string | null;
    invoiceId: string | null;
    /** Kode grup; pesanan individu = nomor tagihan. */
    kodeGrup: string;
    /** Status grup; pesanan individu = status tagihan. */
    statusGrup: string;
    kunci: string;
    status: string;
    percobaan: number;
    galatTerakhir: string | null;
    terkirimPada: string | null;
    kirimSetelah: string | null;
    jadwalBeda: boolean;
  }[];
  daftarPicking: BarisPickingWeb[];
  paket: PaketWeb[];
  daftarAntar: {
    versi: number;
    sumber: string;
    dibuatPada: string | null;
    unit: { unitKe: number; armadaKode: string; muatanGram: number; stop: StopWeb[] }[];
    tanpaArmada: (StopWeb & { alasan: string })[];
  } | null;
  bolehUbahStatus: boolean;
  /** Unduh/cetak daftar antar berkontak (pii.lihat + pengiriman.unduh_kontak, T-072). */
  bolehKontak: boolean;
  /** T-072 AG-06: tombol kontak penuh per paket (pii.lihat; opsional untuk server lama). */
  bolehKontakPerPaket?: boolean;
  /** T-062: izin pengiriman.serah_kode DAN kode ambil aktif di server. */
  bolehSerahKode: boolean;
}

export interface BarisAntarCetak {
  unitKe: number | null;
  armadaKode: string | null;
  urutan: number;
  kodePaket: string;
  caraKirim: string;
  dropPoint: string | null;
  status: string;
  beratGram: number;
  jumlahUnit: number;
  /** T-052c: "Bayar tunai Rp X" untuk kurir (hanya jumlah); null bila tidak ada tagihan tunai. */
  bayarTunaiRp: number | null;
  /** AL-02: antar rumah → PERLU / SUDAH (kurir memverifikasi titik); drop point null. */
  verifikasiTitik: "PERLU" | "SUDAH" | null;
  penerima: string | null;
  hp: string | null;
  alamat: string | null;
  patokan: string | null;
  catatanKurir: string | null;
}

export const apiPengiriman = {
  slot: (f: { dariTanggal?: string; halaman: number }) =>
    minta<{ total: number; slot: SlotPengirimanWeb[] }>("GET", `/pengiriman/slot${qs(f)}`),
  /** T-080a: `gudangId` = bagian satu gudang pemenuhan. */
  detail: (id: string, gudangId?: string | null) =>
    minta<DetailPengirimanWeb>(
      "GET",
      `/pengiriman/slot/${id}${gudangId ? `?gudangId=${encodeURIComponent(gudangId)}` : ""}`,
    ),
  /** T-080a: slot > 1 gudang wajib `gudangId` (server 422 GUDANG_WAJIB). */
  unduhPicking: (id: string, gudangId?: string | null) =>
    mintaTeks(`/pengiriman/slot/${id}/picking/unduh`, {
      format: "csv",
      ...(gudangId ? { gudangId } : {}),
    }),
  cetakPicking: (id: string, gudangId?: string | null) =>
    minta<{ daftarPicking: BarisPickingWeb[] }>("POST", `/pengiriman/slot/${id}/picking/unduh`, {
      format: "cetak",
      ...(gudangId ? { gudangId } : {}),
    }),
  /** `kodeTotp` wajib bila `kontak` (TOTP ulang, PK-07); tanpa kontak tidak dikirim. */
  unduhAntar: (id: string, kontak: boolean, kodeTotp?: string, gudangId?: string | null) =>
    mintaTeks(`/pengiriman/slot/${id}/antar/unduh`, {
      format: "csv",
      kontak,
      ...(kontak && kodeTotp ? { kodeTotp } : {}),
      ...(gudangId ? { gudangId } : {}),
    }),
  cetakAntar: (id: string, kontak: boolean, kodeTotp?: string, gudangId?: string | null) =>
    minta<{ versi: number; kontak: boolean; baris: BarisAntarCetak[] }>(
      "POST",
      `/pengiriman/slot/${id}/antar/unduh`,
      {
        format: "cetak",
        kontak,
        ...(kontak && kodeTotp ? { kodeTotp } : {}),
        ...(gudangId ? { gudangId } : {}),
      },
    ),
  ubahStatus: (
    slotId: string,
    paketId: string,
    d: { ke: string; versiSebelum: string; alasan: string; kodeTotp?: string },
  ) =>
    minta<{ status: string; grupSelesai: boolean }>(
      "POST",
      `/pengiriman/slot/${slotId}/paket/${paketId}/status`,
      d,
    ),
  /** T-071 AL-02: tandai / lepas tanda "titik sudah diverifikasi" kurir (tercatat di server). */
  verifikasiTitik: (
    slotId: string,
    paketId: string,
    d: { terverifikasi: boolean; versiSebelum: string },
  ) =>
    minta<{ versi: string; titikDiverifikasiPada: string | null }>(
      "POST",
      `/pengiriman/slot/${slotId}/paket/${paketId}/verifikasi-titik`,
      d,
    ),
  /** T-072 AG-06: kontak penuh penerima satu paket (pii.lihat + alasan + kode authenticator; tercatat). */
  kontakPaket: (slotId: string, paketId: string, d: { alasan: string; kodeTotp: string }) =>
    minta<{ kontak: KontakPenuhWeb }>(
      "POST",
      `/pengiriman/slot/${slotId}/paket/${paketId}/kontak`,
      d,
    ),
  /** T-062: serah di drop point dengan kode ambil dari layar pembeli (422 salah, 423 terkunci). */
  serahKode: (slotId: string, paketId: string, d: { kode: string; versiSebelum: string }) =>
    minta<{ status: string; grupSelesai: boolean }>(
      "POST",
      `/pengiriman/slot/${slotId}/paket/${paketId}/serah-kode`,
      d,
    ),
};

export const LABEL_STATUS_PAKET: Record<string, string> = {
  DIKEMAS: "Dikemas",
  DIKIRIM: "Diantar",
  SIAP_DIAMBIL: "Siap diambil",
  DITERIMA: "Diterima",
  TIDAK_DIAMBIL: "Tidak diambil",
};

export const LABEL_CARA_KIRIM: Record<string, string> = {
  ANTAR_RUMAH: "Antar ke rumah",
  DROP_POINT: "Ambil di drop point",
};

// ---------- Laporan harian (T-041) ----------

export const apiLaporan = {
  daftar: (halaman: number) =>
    minta<{ total: number; laporan: RingkasLaporanWeb[]; bolehNominal: boolean }>(
      "GET",
      `/laporan${qs({ halaman, perHalaman: 25 })}`,
    ),
  detail: (tanggal: string) =>
    minta<{ laporan: RingkasLaporanWeb; bolehNominal: boolean }>("GET", `/laporan/${tanggal}`),
  /** Nominal uang: izin laporan.keuangan + kode authenticator BARU (TOTP ulang, N-11). */
  nominal: (tanggal: string, kodeTotp: string) =>
    minta<{ tanggal: string; nominal: NominalLaporanWeb }>("POST", `/laporan/${tanggal}/nominal`, {
      kodeTotp,
    }),
  unduh: (o: { dari: string; sampai: string; nominal: boolean; kodeTotp?: string }) =>
    mintaTeks("/laporan/unduh", {
      dari: o.dari,
      sampai: o.sampai,
      nominal: o.nominal,
      ...(o.nominal && o.kodeTotp ? { kodeTotp: o.kodeTotp } : {}),
    }),
};
