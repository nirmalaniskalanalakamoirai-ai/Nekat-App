// Sumber `tujuan` dari web (LG-01 / CK-01, T-033c). Fungsi murni: daftar zona (GET /api/zona) → pilihan
// drop point. Drop point PUSAT zona = drop point PERTAMA di daftar zona (konvensi config/lokasi.json yang
// juga dipakai sinkron lokasi T-015b untuk `zona.drop_point_pusat_id`), dan menjadi pilihan bawaan.
// Server tetap memetakan kode → id dan mewajibkan zona drop point = zona grup (403 ZONA_BERBEDA).
import type { ZonaTerpilih } from "../zona/simpanan";
import type { DropPointPublik, ZonaPublik } from "../zona/api";
import type { SlotGrup, TujuanKirim } from "./api";

export interface OpsiDropPoint {
  /** Kosong = belum ada sumber drop point (zona belum dipilih / daftar zona gagal & tanpa cadangan). */
  readonly opsi: readonly DropPointPublik[];
  /** Kode drop point pusat zona (bawaan CK-01) atau null bila `opsi` kosong. */
  readonly bawaan: string | null;
}

/** Nilai opsi "Antar ke rumah" di daftar tempat ambil (bukan kode drop point). */
export const NILAI_ANTAR_RUMAH = "__antar_rumah__";

const KOSONG: OpsiDropPoint = { opsi: [], bawaan: null };

/**
 * Pilihan drop point untuk zona `zonaKode`. Bila daftar zona belum/gagal dimuat, cadangan = drop point
 * yang tersimpan bersama zona di HP (sudah berasal dari GET /api/zona atau POST /api/zona/cek).
 */
export function opsiDropPoint(
  daftar: readonly ZonaPublik[] | undefined,
  zona: Pick<ZonaTerpilih, "zonaKode" | "dropPointKode" | "dropPointNama"> | null,
): OpsiDropPoint {
  if (!zona) return KOSONG;
  const z = daftar?.find((x) => x.kode === zona.zonaKode);
  if (z && z.dropPoint.length > 0)
    return { opsi: z.dropPoint, bawaan: z.dropPoint[0]?.kode ?? null };
  if (daftar && !z) return KOSONG; // zona tersimpan sudah tidak ada di konfigurasi
  if (!zona.dropPointKode) return KOSONG;
  return {
    opsi: [
      { kode: zona.dropPointKode, nama: zona.dropPointNama, alamatPublik: null, jamAmbil: null },
    ],
    bawaan: zona.dropPointKode,
  };
}

/**
 * Checkout (T-033c): pilihan drop point mengikuti zona drop point yang SUDAH dipilih peserta (zona grup),
 * bukan zona yang tersimpan di HP; cadangan zona tersimpan bila belum ada tujuan.
 */
export function opsiDropPointUntukTujuan(
  daftar: readonly ZonaPublik[] | undefined,
  kodeTujuan: string | null,
  zonaTersimpan: ZonaTerpilih | null,
): OpsiDropPoint {
  if (kodeTujuan && daftar) {
    const z = daftar.find((x) => x.dropPoint.some((d) => d.kode === kodeTujuan));
    if (z) return { opsi: z.dropPoint, bawaan: z.dropPoint[0]?.kode ?? null };
  }
  return opsiDropPoint(daftar, zonaTersimpan);
}

/** Kode terpilih yang sah: pilihan pengguna bila masih ada di opsi, selain itu bawaan (pusat zona). */
export function kodeTerpilih(o: OpsiDropPoint, pilihan: string | null): string | null {
  if (pilihan !== null && o.opsi.some((d) => d.kode === pilihan)) return pilihan;
  return o.bawaan;
}

/**
 * Path detail produk asal (state navigasi "Buat grup baru" dari H-03, T-033c). Hanya `/p/{uuid}`; nilai
 * lain (state bisa diisi apa saja oleh riwayat browser) → null.
 */
export function produkAsal(state: unknown): string | null {
  if (typeof state !== "object" || state === null) return null;
  const x = (state as { dariProduk?: unknown }).dariProduk;
  // T-064 (DP-01): `/p/{uuid}` (link lama) atau `/p/{slug}`. Hanya path internal produk (tanpa open redirect).
  return typeof x === "string" &&
    x.length <= 110 &&
    (/^\/p\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(x) ||
      /^\/p\/[a-z0-9]+(-[a-z0-9]+)*$/.test(x))
    ? x
    : null;
}

/**
 * T-064 (CU-07 / U-03): satuan jual dari detail produk yang ikut masuk ke grup yang baru dibuat. Hanya
 * UUID; selain itu null (tidak ada barang ikut).
 */
export function satuanAsal(state: unknown): string | null {
  if (typeof state !== "object" || state === null) return null;
  const x = (state as { satuanJualId?: unknown }).satuanJualId;
  return typeof x === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(x)
    ? x
    : null;
}

/** T-064: state H-05 dari Buat Grup — barang dari detail gagal dimasukkan ke grup baru. */
export function barangAsalGagal(state: unknown): boolean {
  return (
    typeof state === "object" &&
    state !== null &&
    (state as { barangGagal?: unknown }).barangGagal === true
  );
}

/** Body `tujuan` LG-01; null bila belum ada drop point. */
export function tujuanDropPoint(kode: string | null): TujuanKirim | null {
  return kode ? { jenis: "DROP_POINT", dropPointKode: kode } : null;
}

export interface SlotPilihan {
  readonly slot: SlotGrup;
  /** U-03 DEFAULT (maks 1 grup per akun per slot, T-008 §3.3 F-16): kode grup saya di slot ini. */
  readonly kodeGrupSaya: string | null;
}

/** Tandai slot tempat akun sudah punya grup berjalan (data `GET /api/grup/saya`). */
export function tandaiSlot(
  slot: readonly SlotGrup[],
  grupSaya:
    readonly { readonly kode: string; readonly slot: { readonly id: string } }[] | null | undefined,
): SlotPilihan[] {
  return slot.map((s) => ({
    slot: s,
    kodeGrupSaya: grupSaya?.find((g) => g.slot.id === s.id)?.kode ?? null,
  }));
}

/** Slot terpilih yang sah: pilihan bila masih ada, selain itu slot pertama yang belum punya grup saya. */
export function slotTerpilih(
  daftar: readonly SlotPilihan[],
  pilihan: string | null,
): string | null {
  if (pilihan !== null && daftar.some((s) => s.slot.id === pilihan)) return pilihan;
  return (daftar.find((s) => s.kodeGrupSaya === null) ?? daftar[0])?.slot.id ?? null;
}
