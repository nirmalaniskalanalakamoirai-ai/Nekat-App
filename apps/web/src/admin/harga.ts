// Logika form "Harga & Margin" (T-037). Isian KOSONG = null (belum diisi → tidak tayang), BUKAN 0: panel
// tidak pernah mengisi angka bawaan atau menyalin antar level. Rupiah harus bulat (H6: tidak dibulatkan).
// Server tetap memvalidasi ulang dengan engine harga T-020.
import type {
  BadanUbah,
  DetailHarga,
  GalatIsian,
  IsianSel,
  LevelHarga,
  SatuanHasil,
  TimpaanModal,
} from "./harga-api";
import { LEVEL_HARGA } from "./harga-api";

export const LABEL_LEVEL: Record<LevelHarga, string> = {
  SATUAN: "Harga Satuan",
  MITRA_GROSIR: "Harga Mitra Grosir (Belanja Bareng)",
  FRANCHISE: "Harga Franchise",
};

export const LABEL_STATUS: Record<string, string> = {
  TAYANG: "Tayang",
  KURANG_LENGKAP: "Kurang lengkap",
  TIDAK_TAYANG: "Tidak tayang",
  PERLU_DITINJAU: "Perlu ditinjau",
};

/** Label singkat kode alasan (lencana daftar). Pesan lengkap datang dari server. */
export const LABEL_ALASAN: Record<string, string> = {
  MODAL_KOSONG: "Modal kosong",
  MODAL_TIDAK_VALID: "Modal tidak valid",
  MODAL_PECAHAN: "Modal pecahan",
  MODAL_KEDALUWARSA: "Modal kedaluwarsa",
  SEL_KOSONG: "Harga Satuan kosong",
  HARGA_PECAHAN: "Harga pecahan",
  MARGIN_NEGATIF: "Di bawah modal",
  MARGIN_NOL: "Sama dengan modal",
  HARGA_DI_BAWAH_MODAL: "Di bawah modal (tanpa PPN)",
  PAGAR_LEVEL_DILANGGAR: "Urutan harga salah",
  PAGAR_KEMASAN_DILANGGAR: "Harga kemasan salah",
  PPN_BELUM_DIKONFIGURASI: "PPN belum dikonfigurasi",
  KATEGORI_DILARANG: "Kategori terlarang",
  PERLU_TINJAUAN_KATEGORI: "Kategori perlu ditinjau",
  SATUAN_TIDAK_VALID: "Satuan tidak valid",
  PRODUK_NONAKTIF: "Produk nonaktif",
  SKU_NONAKTIF: "SKU nonaktif",
  KATEGORI_TIDAK_TAYANG: "Kategori tidak tayang",
  KONFIGURASI_TIDAK_VALID: "Konfigurasi harga rusak",
  TIDAK_TAYANG: "Tidak tayang",
};

export type ModeIsian = "PERSEN" | "RUPIAH";

export interface FormSel {
  mode: ModeIsian;
  /** Teks apa adanya dari input; "" = kosong. */
  teks: string;
}

export interface FormSatuan {
  sel: Record<LevelHarga, FormSel>;
  moq: string;
  bolehGrup: boolean;
  /** Mode lokal: modal per satuan jual (K-01). */
  modal: string;
  /** Mode Gudang: timpaan (P-25). */
  timpaanModal: string;
  timpaanCatatan: string;
  timpaanKedaluwarsa: string;
}

export interface FormHarga {
  bebasPpn: boolean;
  satuan: Record<string, FormSatuan>;
}

const fmt = new Intl.NumberFormat("id-ID");

export function rupiah(n: number | null | undefined): string {
  return n === null || n === undefined ? "—" : `Rp${fmt.format(n)}`;
}

/** Basis poin → "12,5 %" (tampilan saja). */
export function persenDariBp(bp: number | null): string {
  if (bp === null) return "—";
  return `${(bp / 100).toLocaleString("id-ID", { maximumFractionDigits: 2 })} %`;
}

function teksIsian(isi: IsianSel | null): FormSel {
  if (isi === null) return { mode: "RUPIAH", teks: "" };
  return isi.mode === "PERSEN"
    ? { mode: "PERSEN", teks: isi.persen }
    : { mode: "RUPIAH", teks: String(isi.rupiah) };
}

function formSatuan(s: SatuanHasil): FormSatuan {
  const isian = s.isian ?? { SATUAN: null, MITRA_GROSIR: null, FRANCHISE: null };
  return {
    sel: {
      SATUAN: teksIsian(isian.SATUAN),
      MITRA_GROSIR: teksIsian(isian.MITRA_GROSIR),
      FRANCHISE: teksIsian(isian.FRANCHISE),
    },
    moq: s.moqMitraGrosir === null ? "" : String(s.moqMitraGrosir),
    bolehGrup: s.bolehGrup,
    modal:
      s.modal.sumberTersimpan === "MANUAL" && s.modal.tersimpanRp !== null
        ? String(s.modal.tersimpanRp)
        : "",
    timpaanModal: s.timpaan ? String(s.timpaan.modalRp) : "",
    timpaanCatatan: s.timpaan?.catatan ?? "",
    timpaanKedaluwarsa: s.timpaan?.kedaluwarsaPada ?? "",
  };
}

/** State form awal dari data tersimpan. Isian kosong tetap kosong (tidak ada nilai bawaan). */
export function formDariDetail(d: DetailHarga): FormHarga {
  const satuan: Record<string, FormSatuan> = {};
  for (const k of d.hasil.sku) for (const s of k.satuan) satuan[s.id] = formSatuan(s);
  return { bebasPpn: d.produk.bebasPpn, satuan };
}

export type Bacaan<T> = { ok: true; nilai: T } | { ok: false; pesan: string };

/**
 * Rupiah bulat > 0: "1500", "1.500", "Rp1.500", "Rp 12.500". Koma/desimal ditolak (H6: tidak dibulatkan).
 * "" → null (kosong).
 */
export function bacaRupiah(teks: string): Bacaan<number | null> {
  const t = teks.trim().replace(/^rp\s*/i, "");
  if (t === "") return { ok: true, nilai: null };
  if (/[,]/.test(t)) return { ok: false, pesan: "Rupiah harus bulat (tanpa koma/desimal)." };
  if (!/^\d{1,3}(\.\d{3})+$|^\d+$/.test(t)) {
    return { ok: false, pesan: "Isi angka rupiah bulat (titik hanya pemisah ribuan)." };
  }
  const n = Number(t.replace(/\./g, ""));
  if (!Number.isSafeInteger(n) || n <= 0) return { ok: false, pesan: "Rupiah harus lebih dari 0." };
  return { ok: true, nilai: n };
}

/** Persen markup: "12", "12,5", "12.50" (maks 2 desimal). "" → null. */
export function bacaPersen(teks: string): Bacaan<string | null> {
  const t = teks.trim().replace(/\s*%$/, "");
  if (t === "") return { ok: true, nilai: null };
  if (!/^\d{1,5}([.,]\d{1,2})?$/.test(t)) {
    return { ok: false, pesan: "Isi persen dengan maksimal 2 desimal, mis. 12,5." };
  }
  return { ok: true, nilai: t.replace(".", ",") };
}

function bacaSel(s: FormSel): Bacaan<IsianSel | null> {
  if (s.mode === "PERSEN") {
    const p = bacaPersen(s.teks);
    if (!p.ok) return p;
    return { ok: true, nilai: p.nilai === null ? null : { mode: "PERSEN", persen: p.nilai } };
  }
  const r = bacaRupiah(s.teks);
  if (!r.ok) return r;
  return { ok: true, nilai: r.nilai === null ? null : { mode: "RUPIAH", rupiah: r.nilai } };
}

/** Kunci galat isian untuk UI: `<satuanId>:<LEVEL|bidang>`. */
export function kunciGalat(satuanId: string | null, bagian: string): string {
  return `${satuanId ?? "produk"}:${bagian}`;
}

/** Galat server → peta per isian (beberapa pesan per isian digabung). */
export function petaGalat(galat: readonly GalatIsian[]): Record<string, string[]> {
  const hasil: Record<string, string[]> = {};
  for (const g of galat) {
    const k = kunciGalat(g.satuanJualId, g.level ?? g.bidang);
    (hasil[k] ??= []).push(g.pesan);
  }
  return hasil;
}

/**
 * Form → badan API. Hanya satuan yang ada di form dikirim (lengkap tiga level). Galat format → per isian,
 * tanpa mengirim apa pun.
 */
export function badanDariForm(
  form: FormHarga,
  sumber: "local" | "gudang",
  timpaanAwal: Readonly<Record<string, TimpaanModal | null>>,
): { ok: true; badan: BadanUbah } | { ok: false; galat: Record<string, string[]> } {
  const galat: Record<string, string[]> = {};
  const tambah = (k: string, p: string) => (galat[k] ??= []).push(p);
  const satuan: BadanUbah["satuan"] = [];
  for (const [id, f] of Object.entries(form.satuan)) {
    const sel = {} as Record<LevelHarga, IsianSel | null>;
    for (const l of LEVEL_HARGA) {
      const b = bacaSel(f.sel[l]);
      if (!b.ok) tambah(kunciGalat(id, l), b.pesan);
      sel[l] = b.ok ? b.nilai : null;
    }
    let moq: number | null = null;
    if (f.moq.trim() !== "") {
      const n = Number(f.moq.trim());
      if (!Number.isSafeInteger(n) || n < 1)
        tambah(kunciGalat(id, "moq"), "MOQ bilangan bulat ≥ 1.");
      else moq = n;
    }
    const item: BadanUbah["satuan"][number] = {
      id,
      sel,
      moqMitraGrosir: moq,
      bolehGrup: f.bolehGrup,
    };
    if (sumber === "local") {
      const m = bacaRupiah(f.modal);
      if (!m.ok) tambah(kunciGalat(id, "modal"), m.pesan);
      else item.modalRp = m.nilai;
    } else {
      const m = bacaRupiah(f.timpaanModal);
      if (!m.ok) tambah(kunciGalat(id, "timpaan"), m.pesan);
      else if (m.nilai === null) {
        // Kosong: cabut timpaan aktif (bila ada); tanpa timpaan → tidak dikirim.
        if (timpaanAwal[id]) item.timpaan = null;
      } else {
        const catatan = f.timpaanCatatan.trim();
        if (catatan.length < 3)
          tambah(kunciGalat(id, "timpaan"), "Catatan timpaan wajib (≥ 3 huruf).");
        const k = f.timpaanKedaluwarsa.trim();
        if (k !== "" && !/^\d{4}-\d{2}-\d{2}$/.test(k)) {
          tambah(kunciGalat(id, "timpaan"), "Tanggal kedaluwarsa tidak valid.");
        }
        item.timpaan = { modalRp: m.nilai, catatan, kedaluwarsaPada: k === "" ? null : k };
      }
    }
    satuan.push(item);
  }
  if (Object.keys(galat).length > 0) return { ok: false, galat };
  return { ok: true, badan: { bebasPpn: form.bebasPpn, satuan } };
}
