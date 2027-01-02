// Klien API Lingkaran Belanja (T-076; docs/spec/T-074-lingkaran-belanja.md v0.3 §7.1). Memakai `mintaGrup`
// (cookie sesi + token CSRF pembeli, ambil ulang token SEKALI pada 403 CSRF_TIDAK_VALID — pola T-024 api.ts).
// Respons divalidasi ringan: entri rusak dibuang, bentuk akar salah → 502 RESPONS_TIDAK_VALID. Tidak ada id
// akun, HP, atau alamat di respons mana pun (server membuangnya; validasi di sini hanya mengambil field yang dipakai).
import {
  GalatGrup,
  mintaGrup,
  type GrupAnggota,
  type SlotGrup,
  type TujuanKirim,
} from "../grup/api";

export type PeranLingkaran = "PEMILIK" | "ANGGOTA" | "CALON";

export interface RingkasanLingkaran {
  readonly id: string;
  readonly nama: string;
  readonly samaranPemilik: string;
  readonly jumlahAnggota: number;
  readonly peranSaya: PeranLingkaran;
}

export interface DaftarLingkaran {
  readonly dimiliki: readonly RingkasanLingkaran[];
  readonly anggota: readonly RingkasanLingkaran[];
  readonly ditolak: readonly RingkasanLingkaran[];
}

export interface TawaranLingkaran {
  readonly lingkaranId: string;
  readonly nama: string;
  readonly samaranPemilik: string;
  readonly jumlahAnggota: number;
}

export type AlasanTidakBisa =
  "BUKAN_PEMILIK" | "AKUN_DIBEKUKAN" | "LINGKARAN_KOSONG" | "LINGKARAN_BELUM_SIAP";

export type DetailLingkaran =
  | {
      readonly jenis: "PENUH";
      readonly id: string;
      readonly nama: string;
      readonly peranSaya: "PEMILIK" | "ANGGOTA";
      readonly samaranPemilik: string;
      readonly anggota: readonly string[];
      readonly jumlahAnggota: number;
      readonly bisaBelanjaLagi: boolean;
      /** Kode tak dikenal dari server versi lebih baru → `null` dengan `bisaBelanjaLagi` apa adanya. */
      readonly alasanTidakBisa: AlasanTidakBisa | null;
    }
  | {
      readonly jenis: "CALON";
      readonly id: string;
      readonly nama: string;
      readonly samaranPemilik: string;
      readonly jumlahAnggota: number;
    };

export interface RingkasanUndanganBelanja {
  /** Samaran yang diundang. Beda zona & belum bisa hanya jumlah (§5.3). */
  readonly diundang: readonly string[];
  readonly bedaZona: number;
  readonly belumBisa: number;
}

export interface HasilBelanjaLagi {
  readonly hasil: "BARU" | "SUDAH_ADA";
  readonly grup: Omit<GrupAnggota, "jenis">;
  readonly pathLink: string;
  readonly undangan: RingkasanUndanganBelanja;
}

export type KeadaanUndangan = "BARU" | "DITERIMA" | "KEDALUWARSA" | "BENTROK_SLOT";

export interface Undangan {
  readonly id: string;
  /** null = lingkaran sudah dihapus; undangan tetap bisa dipakai selama grup mengumpulkan. */
  readonly lingkaran: { readonly nama: string; readonly samaranPemilik: string } | null;
  readonly grup: {
    readonly kode: string;
    readonly pathLink: string;
    readonly slot: SlotGrup;
    readonly jamTutup: string;
  };
  readonly keadaan: KeadaanUndangan;
}

export type SumberPersetujuan = "HALAMAN_GRUP" | "STATUS_PESANAN" | "PENGATURAN";

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === "object" && x !== null && !Array.isArray(x);
const isStr = (x: unknown): x is string => typeof x === "string";
const isNat = (x: unknown): x is number => Number.isSafeInteger(x) && (x as number) >= 0;
const tidakValid = () => new GalatGrup(502, "RESPONS_TIDAK_VALID", "Terjadi gangguan. Coba lagi.");

const PERAN = new Set<string>(["PEMILIK", "ANGGOTA", "CALON"]);
const ALASAN = new Set<string>([
  "BUKAN_PEMILIK",
  "AKUN_DIBEKUKAN",
  "LINGKARAN_KOSONG",
  "LINGKARAN_BELUM_SIAP",
]);
const KEADAAN = new Set<string>(["BARU", "DITERIMA", "KEDALUWARSA", "BENTROK_SLOT"]);

export function keRingkasan(x: unknown): RingkasanLingkaran | null {
  if (!isObj(x)) return null;
  const { id, nama, samaranPemilik, jumlahAnggota, peranSaya } = x;
  if (!isStr(id) || !isStr(nama) || !isStr(samaranPemilik) || !isNat(jumlahAnggota)) return null;
  if (!isStr(peranSaya) || !PERAN.has(peranSaya)) return null;
  return { id, nama, samaranPemilik, jumlahAnggota, peranSaya: peranSaya as PeranLingkaran };
}

function daftarDari<T>(x: unknown, f: (v: unknown) => T | null): T[] {
  if (!Array.isArray(x)) return [];
  const hasil: T[] = [];
  for (const v of x as unknown[]) {
    const y = f(v);
    if (y !== null) hasil.push(y);
  }
  return hasil;
}

export function keDaftar(x: unknown): DaftarLingkaran {
  if (!isObj(x)) throw tidakValid();
  return {
    dimiliki: daftarDari(x["dimiliki"], keRingkasan),
    anggota: daftarDari(x["anggota"], keRingkasan),
    ditolak: daftarDari(x["ditolak"], keRingkasan),
  };
}

export function keTawaran(x: unknown): TawaranLingkaran[] {
  if (!isObj(x) || !Array.isArray(x["tawaran"])) throw tidakValid();
  return daftarDari(x["tawaran"], (t) => {
    if (!isObj(t)) return null;
    const { lingkaranId, nama, samaranPemilik, jumlahAnggota } = t;
    return isStr(lingkaranId) && isStr(nama) && isStr(samaranPemilik) && isNat(jumlahAnggota)
      ? { lingkaranId, nama, samaranPemilik, jumlahAnggota }
      : null;
  });
}

export function keDetail(x: unknown): DetailLingkaran {
  if (!isObj(x)) throw tidakValid();
  const { id, nama, peranSaya, pemilik, jumlahAnggota } = x;
  const samaranPemilik = isObj(pemilik) ? pemilik["samaran"] : undefined;
  if (!isStr(id) || !isStr(nama) || !isStr(samaranPemilik) || !isNat(jumlahAnggota)) {
    throw tidakValid();
  }
  if (peranSaya === "CALON") return { jenis: "CALON", id, nama, samaranPemilik, jumlahAnggota };
  if (peranSaya !== "PEMILIK" && peranSaya !== "ANGGOTA") throw tidakValid();
  const anggota = daftarDari(x["anggota"], (a) =>
    isObj(a) && isStr(a["samaran"]) ? a["samaran"] : null,
  );
  const alasan = x["alasanTidakBisa"];
  return {
    jenis: "PENUH",
    id,
    nama,
    peranSaya,
    samaranPemilik,
    anggota,
    jumlahAnggota,
    bisaBelanjaLagi: x["bisaBelanjaLagi"] === true,
    alasanTidakBisa: isStr(alasan) && ALASAN.has(alasan) ? (alasan as AlasanTidakBisa) : null,
  };
}

function keSlot(x: unknown): SlotGrup | null {
  if (!isObj(x)) return null;
  const { id, tanggal, mulai, selesai, cutOffPada } = x;
  return isStr(id) && isStr(tanggal) && isStr(mulai) && isStr(selesai) && isStr(cutOffPada)
    ? { id, tanggal, mulai, selesai, cutOffPada }
    : null;
}

export function keUndangan(x: unknown): Undangan[] {
  if (!isObj(x) || !Array.isArray(x["undangan"])) throw tidakValid();
  return daftarDari(x["undangan"], (u) => {
    if (!isObj(u) || !isStr(u["id"]) || !isStr(u["keadaan"]) || !KEADAAN.has(u["keadaan"])) {
      return null;
    }
    const g = u["grup"];
    if (!isObj(g) || !isStr(g["kode"]) || !isStr(g["pathLink"]) || !isStr(g["jamTutup"])) {
      return null;
    }
    const slot = keSlot(g["slot"]);
    if (!slot) return null;
    const l = u["lingkaran"];
    const lingkaran =
      isObj(l) && isStr(l["nama"]) && isStr(l["samaranPemilik"])
        ? { nama: l["nama"], samaranPemilik: l["samaranPemilik"] }
        : null;
    return {
      id: u["id"],
      lingkaran,
      grup: { kode: g["kode"], pathLink: g["pathLink"], slot, jamTutup: g["jamTutup"] },
      keadaan: u["keadaan"] as KeadaanUndangan,
    };
  });
}

export function keRingkasUndanganBelanja(x: unknown): RingkasanUndanganBelanja {
  if (!isObj(x)) throw tidakValid();
  const diundang = daftarDari(x["diundang"], (s) => (isStr(s) ? s : null));
  const { bedaZona, belumBisa } = x;
  if (!isNat(bedaZona) || !isNat(belumBisa)) throw tidakValid();
  return { diundang, bedaZona, belumBisa };
}

export function keHasilBelanjaLagi(x: unknown): HasilBelanjaLagi {
  if (!isObj(x)) throw tidakValid();
  const { hasil, grup, pathLink } = x;
  if ((hasil !== "BARU" && hasil !== "SUDAH_ADA") || !isStr(pathLink) || !isObj(grup)) {
    throw tidakValid();
  }
  const g = grup["grup"];
  if (!isObj(g) || !isStr(g["kode"])) throw tidakValid();
  return {
    hasil,
    grup: grup as unknown as Omit<GrupAnggota, "jenis">,
    pathLink,
    undangan: keRingkasUndanganBelanja(x["undangan"]),
  };
}

const enc = encodeURIComponent;

export const apiLingkaran = {
  daftar: async () => keDaftar(await mintaGrup<unknown>("GET", "/api/lingkaran")),
  tawaran: async () => keTawaran(await mintaGrup<unknown>("GET", "/api/lingkaran/tawaran")),
  detail: async (id: string) =>
    keDetail(await mintaGrup<unknown>("GET", `/api/lingkaran/${enc(id)}`)),
  simpan: async (kodeGrup: string, nama: string | null) => {
    const r = await mintaGrup<unknown>("POST", `/api/grup/${enc(kodeGrup)}/lingkaran`, {
      ...(nama !== null ? { nama } : {}),
    });
    const l = isObj(r) ? keRingkasan(r["lingkaran"]) : null;
    if (!l) throw tidakValid();
    return l;
  },
  ubahNama: async (id: string, nama: string | null) => {
    const r = await mintaGrup<unknown>("PATCH", `/api/lingkaran/${enc(id)}`, { nama });
    const l = isObj(r) ? keRingkasan(r["lingkaran"]) : null;
    if (!l) throw tidakValid();
    return l;
  },
  persetujuan: (id: string, setuju: boolean, sumber: SumberPersetujuan) =>
    mintaGrup<{ statusSaya: "SETUJU" | "DITOLAK"; jumlahAnggota: number }>(
      "POST",
      `/api/lingkaran/${enc(id)}/persetujuan`,
      { setuju, sumber },
    ),
  keluar: (id: string) =>
    mintaGrup<{ keluar: true; pemilikDipindah: boolean; lingkaranDihapus: boolean }>(
      "POST",
      `/api/lingkaran/${enc(id)}/keluar`,
      {},
    ),
  belanjaLagi: async (id: string, tujuan: TujuanKirim, slotKirimId: string | null) =>
    keHasilBelanjaLagi(
      await mintaGrup<unknown>("POST", `/api/lingkaran/${enc(id)}/belanja-lagi`, {
        tujuan,
        ...(slotKirimId !== null ? { slotKirimId } : {}),
      }),
    ),
  undangan: async () => keUndangan(await mintaGrup<unknown>("GET", "/api/undangan")),
  tolakUndangan: (id: string) =>
    mintaGrup<{ ditolak: true }>("POST", `/api/undangan/${enc(id)}/tolak`, {}),
};
