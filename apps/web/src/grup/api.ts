// Klien API grup (T-022a, docs/spec/T-022a-engine-grup.md §4). Same-origin `/api`, cookie sesi.
// Mutasi membawa token CSRF pembeli (memori, T-016); bila belum ada (halaman baru dibuka), diambil
// lewat GET /api/saya dulu. `kode` selalu lewat encodeURIComponent (kode.ts).
import { ambilCsrfPembeli, apiMasuk, aturCsrfPembeli } from "../masuk/api";
import { pathApiGrup } from "./kode";

export class GalatGrup extends Error {
  constructor(
    readonly status: number,
    readonly kode: string,
    pesan: string,
    /** Dari header Retry-After (429 / 503 GRUP_SIBUK); null bila tidak ada. */
    readonly cobaLagiDetik: number | null = null,
  ) {
    super(pesan);
    this.name = "GalatGrup";
  }
}

export const PESAN_JARINGAN_GRUP = "Gagal terhubung. Periksa sinyal lalu coba lagi.";

export interface SlotGrup {
  id: string;
  tanggal: string;
  mulai: string;
  selesai: string;
  cutOffPada: string;
}

export interface SyaratGrup {
  akunBerbarang: number;
  minAkun: number;
  kurangAkun: number;
  totalGrup: number;
  totalJenuh: boolean;
  minTotal: number | null;
  kurangRupiah: number | null;
  terpenuhi: boolean;
}

export interface BarisKeranjangGrup {
  satuanJualId: string;
  qty: number;
  tayang: boolean;
  namaProduk: string | null;
  namaVarian: string | null;
  labelSatuan: string | null;
  bisaDitambah: boolean;
  labelStok: string | null;
  harga: { hargaAktif: number; subtotal: number } | null;
}

export interface AnggotaSamaran {
  samaran: string;
  peran: "HOST" | "ANGGOTA";
  saya: boolean;
}

export interface GrupAnggota {
  jenis: "ANGGOTA";
  grup: {
    kode: string;
    pathLink: string;
    status: string;
    tagihanTerbit: boolean;
    peranSaya: "HOST" | "ANGGOTA";
    slot: SlotGrup;
    syarat: SyaratGrup;
  };
  keranjang: {
    baris: BarisKeranjangGrup[];
    total: number;
    perbandingan: { totalSendiri: number; totalGrup: number; hemat: number };
  };
  anggota: AnggotaSamaran[];
}

export interface GrupBukanAnggota {
  jenis: "BUKAN_ANGGOTA";
  grup: {
    kode: string;
    pathLink: string;
    status: string;
    tagihanTerbit: boolean;
    bisaGabung: boolean;
    slot: SlotGrup;
    akunBerbarang: number;
    minAkun: number;
  };
}

export type BacaGrup = GrupAnggota | GrupBukanAnggota;

/** Satu entri `GET /api/grup/saya` (T-027). K-32: tanpa keranjang/anggota. */
export interface GrupSaya {
  readonly kode: string;
  readonly pathLink: string;
  readonly status: string;
  readonly tagihanTerbit: boolean;
  readonly peranSaya: "HOST" | "ANGGOTA";
  readonly slot: SlotGrup;
  readonly syarat: SyaratGrup;
}

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === "object" && x !== null && !Array.isArray(x);
const isStr = (x: unknown): x is string => typeof x === "string";
const isNat = (x: unknown): x is number => Number.isSafeInteger(x) && (x as number) >= 0;
const isNatAtauNull = (x: unknown): x is number | null => x === null || isNat(x);

function keSlotGrup(x: unknown): SlotGrup | null {
  if (!isObj(x)) return null;
  const { id, tanggal, mulai, selesai, cutOffPada } = x;
  return isStr(id) && isStr(tanggal) && isStr(mulai) && isStr(selesai) && isStr(cutOffPada)
    ? { id, tanggal, mulai, selesai, cutOffPada }
    : null;
}

function keSyaratGrup(x: unknown): SyaratGrup | null {
  if (!isObj(x)) return null;
  const s = x;
  if (
    !isNat(s["akunBerbarang"]) ||
    !isNat(s["minAkun"]) ||
    s["minAkun"] < 1 ||
    !isNat(s["kurangAkun"]) ||
    !isNat(s["totalGrup"]) ||
    typeof s["totalJenuh"] !== "boolean" ||
    !isNatAtauNull(s["minTotal"]) ||
    !isNatAtauNull(s["kurangRupiah"]) ||
    typeof s["terpenuhi"] !== "boolean"
  )
    return null;
  return {
    akunBerbarang: s["akunBerbarang"],
    minAkun: s["minAkun"],
    kurangAkun: s["kurangAkun"],
    totalGrup: s["totalGrup"],
    totalJenuh: s["totalJenuh"],
    minTotal: s["minTotal"],
    kurangRupiah: s["kurangRupiah"],
    terpenuhi: s["terpenuhi"],
  };
}

/** Validasi ringan respons `GET /api/grup/saya`; entri tidak valid dibuang (tanpa log PII). */
export function keDaftarGrupSaya(x: unknown): GrupSaya[] {
  if (!isObj(x) || !Array.isArray(x["grup"])) throw new GalatGrup(502, "RESPONS_TIDAK_VALID", "");
  const hasil: GrupSaya[] = [];
  for (const g of x["grup"] as unknown[]) {
    if (!isObj(g)) continue;
    const slot = keSlotGrup(g["slot"]);
    const syarat = keSyaratGrup(g["syarat"]);
    const peran = g["peranSaya"];
    if (
      !isStr(g["kode"]) ||
      !isStr(g["pathLink"]) ||
      !isStr(g["status"]) ||
      typeof g["tagihanTerbit"] !== "boolean" ||
      (peran !== "HOST" && peran !== "ANGGOTA") ||
      slot === null ||
      syarat === null
    )
      continue;
    hasil.push({
      kode: g["kode"],
      pathLink: g["pathLink"],
      status: g["status"],
      tagihanTerbit: g["tagihanTerbit"],
      peranSaya: peran,
      slot,
      syarat,
    });
  }
  return hasil;
}

/** `tujuan` gabung (T-022a §4). Sumber id untuk web belum ada: lihat LG-01 di docs/spec/T-024-link-grup.md. */
export type TujuanKirim =
  { jenis: "DROP_POINT"; dropPointId: string } | { jenis: "ALAMAT"; alamatId: string };

export interface HasilKeluar {
  keluar: true;
  hostDipindah: boolean;
  grupBatal: boolean;
}

/** Retry-After (detik) → angka 1–600; selain itu null. */
export function bacaRetryAfter(nilai: string | null): number | null {
  if (nilai === null || !/^\d{1,4}$/.test(nilai.trim())) return null;
  const n = Number(nilai.trim());
  return n >= 1 ? Math.min(n, 600) : null;
}

/** Token CSRF: dari memori, atau (kosong / `segarkan`) diambil ulang lewat GET /api/saya. */
async function pastikanCsrf(segarkan: boolean): Promise<string | null> {
  if (segarkan) aturCsrfPembeli(null);
  const ada = ambilCsrfPembeli();
  if (ada) return ada;
  try {
    await apiMasuk.saya();
  } catch {
    // Biarkan server yang menjawab (401/403) dengan pesan grup.
  }
  return ambilCsrfPembeli();
}

async function kirim<T>(
  method: "GET" | "POST",
  path: string,
  body: unknown,
  segarkanCsrf: boolean,
): Promise<T> {
  const headers = new Headers({ accept: "application/json" });
  if (method !== "GET") {
    headers.set("content-type", "application/json");
    const csrf = await pastikanCsrf(segarkanCsrf);
    if (csrf) headers.set("x-csrf-token", csrf);
  }
  let r: Response;
  try {
    r = await fetch(path, {
      method,
      headers,
      credentials: "same-origin",
      cache: "no-store",
      ...(method !== "GET" ? { body: JSON.stringify(body ?? {}) } : {}),
    });
  } catch {
    throw new GalatGrup(0, "JARINGAN", PESAN_JARINGAN_GRUP);
  }
  const isi = (await r.json().catch(() => null)) as unknown;
  if (!r.ok) {
    const g = isi as { kode?: unknown; pesan?: unknown } | null;
    throw new GalatGrup(
      r.status,
      typeof g?.kode === "string" ? g.kode : `HTTP_${String(r.status)}`,
      typeof g?.pesan === "string" ? g.pesan : "Terjadi gangguan. Coba lagi.",
      bacaRetryAfter(r.headers.get("retry-after")),
    );
  }
  if (isi === null || typeof isi !== "object") {
    throw new GalatGrup(502, "RESPONS_TIDAK_VALID", "Terjadi gangguan. Coba lagi.");
  }
  return isi as T;
}

/**
 * Mutasi: 403 CSRF_TIDAK_VALID (token kedaluwarsa/berganti, T-016c) → token dikosongkan, diambil ulang
 * dari /api/saya, lalu dicoba SEKALI lagi (pola tagihan/api.ts). CSRF dicek server sebelum aksi, jadi
 * percobaan pertama yang ditolak tidak pernah dijalankan.
 */
async function minta<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  if (method === "GET") return kirim<T>(method, path, body, false);
  try {
    return await kirim<T>(method, path, body, false);
  } catch (e) {
    if (e instanceof GalatGrup && e.status === 403 && e.kode === "CSRF_TIDAK_VALID") {
      return kirim<T>(method, path, body, true);
    }
    throw e;
  }
}

/**
 * T-027: grup berjalan milik akun sesi untuk pita/kartu katalog. `null` = belum masuk (401) atau akun
 * tidak boleh ikut grup (403) → katalog tampil netral. Galat lain diteruskan (katalog juga netral).
 */
async function grupSaya(): Promise<GrupSaya[] | null> {
  try {
    return keDaftarGrupSaya(await minta<unknown>("GET", "/api/grup/saya"));
  } catch (e) {
    if (e instanceof GalatGrup && (e.status === 401 || e.status === 403)) return null;
    throw e;
  }
}

export const apiGrup = {
  saya: grupSaya,
  baca: (kode: string) => minta<BacaGrup>("GET", pathApiGrup(kode)),
  gabung: (kode: string, tujuan: TujuanKirim) =>
    minta<Omit<GrupAnggota, "jenis">>("POST", pathApiGrup(kode, "/gabung"), { tujuan }),
  keluar: (kode: string) => minta<HasilKeluar>("POST", pathApiGrup(kode, "/keluar"), {}),
};
