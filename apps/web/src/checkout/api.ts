// Klien API checkout grup (T-033c; kontrak T-033b docs/spec/T-033b-checkout-tagihan.md §2).
// Transport, CSRF (ambil dari /api/saya, 403 CSRF_TIDAK_VALID → segarkan + ulang SEKALI), Retry-After,
// dan galat memakai `mintaGrup` (grup/api.ts) agar perilaku sama dengan rute grup.
// Semua nominal DARI SERVER; klien hanya mengirim total yang DILIHAT pembeli sebagai batas persetujuan
// (probe R4: `totalDilihatRp` saat Siap, `totalDisetujuiRp` saat host menerbitkan).
import { GalatGrup, mintaGrup, type TujuanKirim } from "../grup/api";
import { pathApiGrup } from "../grup/kode";

export type CaraKirim = "ANTAR_RUMAH" | "DROP_POINT";
export type CaraBayar = "SENDIRI" | "HOST";
export type JenisHargaBaris = "GRUP" | "GROSIR_MOQ" | "SATUAN";

export interface UangCheckout {
  readonly subtotalBarangRp: number;
  /** DS-11(b)/K-21: hanya total potongan. */
  readonly potonganRp: number;
  readonly biayaAdminRp: number;
  readonly ongkirRp: number;
  readonly subsidiOngkirRp: number;
  readonly totalRp: number;
}

export interface SaldoPerkiraan {
  readonly tersediaRp: number;
  readonly dipakaiPerkiraanRp: number;
  readonly sisaBayarPerkiraanRp: number;
}

export interface BarisTagihan {
  readonly satuanJualId: string;
  readonly nama: string;
  readonly qty: number;
  readonly hargaRp: number;
  readonly jenisHarga: JenisHargaBaris;
  readonly subtotalRp: number;
}

export interface TagihanSaya extends UangCheckout {
  readonly baris: readonly BarisTagihan[];
  readonly caraKirim: CaraKirim;
  /** ONG-04: selalu true sebelum terbit. */
  readonly ongkirPerkiraan: true;
  readonly ppn: { readonly status: "BEBAS_PPN" | "MENUNGGU_KONSULTAN" };
  readonly gratisOngkir: {
    readonly status: "BERLAKU" | "TIDAK_BERLAKU" | "TIDAK_MEMENUHI_SYARAT";
    readonly alasan: readonly { readonly kode: string; readonly pesan: string }[];
    readonly jalanKeluar: readonly ("AMBIL_DI_DROP_POINT" | "BAYAR_ONGKIR_NORMAL")[];
  };
  readonly saldo: SaldoPerkiraan;
}

export interface BayarSemua extends UangCheckout {
  readonly anggota: readonly {
    readonly samaran: string;
    readonly saya: boolean;
    readonly totalRp: number;
  }[];
  readonly saldo: SaldoPerkiraan;
}

export interface TagihanRingkas {
  readonly id: string;
  readonly nomor: string;
  readonly status: string;
  readonly gabungan: boolean;
  readonly totalRp: number;
  readonly saldoDipakaiRp: number;
  readonly sisaBayarRp: number;
  readonly kedaluwarsaPada: string;
}

export interface MasalahCheckout {
  readonly kode: string;
  readonly pesan: string;
}

export interface Pratinjau {
  readonly grup: {
    readonly kode: string;
    readonly status: string;
    readonly tagihanTerbit: boolean;
    readonly peranSaya: "HOST" | "ANGGOTA";
    readonly cutOffPada: string;
    /** CU-03: kode zona grup; null = server lama tanpa field (antar rumah tidak ditawarkan). */
    readonly zonaKode: string | null;
    /** AL-02: false = ongkir minimum zona belum diisi (antar rumah nonaktif). Tidak ada → false (gagal tertutup). */
    readonly antarRumahTersedia: boolean;
  };
  readonly tujuanSaya: {
    readonly caraKirim: CaraKirim | null;
    readonly dropPoint: {
      readonly kode: string;
      readonly nama: string;
      readonly jamAmbil: string | null;
    } | null;
    readonly alamat: { readonly id: string; readonly label: string | null } | null;
  };
  readonly siap: {
    readonly saya: boolean;
    readonly pakaiSaldo: boolean;
    readonly belumSiap: number;
    readonly totalDisetujuiRp: number | null;
  };
  readonly jenisHarga: "GRUP" | "SATUAN" | null;
  readonly syarat: {
    readonly akunBerbarang: number;
    readonly minAkun: number;
    readonly totalGrup: number;
    readonly minTotal: number | null;
    readonly terpenuhi: boolean;
  } | null;
  readonly tagihanSaya: TagihanSaya | null;
  readonly bayarSemua: BayarSemua | null;
  readonly tagihan: readonly TagihanRingkas[];
  readonly masalah: MasalahCheckout | null;
  /** T-071: perkiraan kapasitas slot (SLOT_PENUH / BERAT_BELUM_DIISI); informasi, tidak menghalangi Siap. */
  readonly peringatan: MasalahCheckout | null;
  /**
   * T-069 (K-11 / CO-01): grup diperkirakan tidak memenuhi syarat sampai batas terbit → pilih lanjut harga satuan
   * atau batal (tanpa pilihan = batal). null = tidak berlaku / server lama.
   */
  readonly pilihanGagal: PilihanGagal | null;
}

export type NilaiPilihanGagal = "LANJUT_SATUAN" | "BATAL_KE_SALDO";

export interface PilihanGagal {
  readonly batasPada: string;
  readonly pilihanSaya: "BELUM_MEMILIH" | NilaiPilihanGagal;
  /** Perkiraan total tagihanmu dengan harga satuan (server); null = tidak terhitung. */
  readonly perkiraanSatuanRp: number | null;
}

export interface HasilTerbit {
  readonly caraBayar: CaraBayar;
  readonly ulang: boolean;
  readonly jumlahTagihan: number;
  readonly tagihanSaya: readonly TagihanRingkas[];
}

// ---- Validasi ringan (respons rusak → 502, tidak pernah menampilkan angka yang tidak valid) ----

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === "object" && x !== null && !Array.isArray(x);
const isStr = (x: unknown): x is string => typeof x === "string";
const isRp = (x: unknown): x is number => Number.isSafeInteger(x) && (x as number) >= 0;
const isBool = (x: unknown): x is boolean => typeof x === "boolean";

const rusak = () => new GalatGrup(502, "RESPONS_TIDAK_VALID", "Terjadi gangguan. Coba lagi.");

const KUNCI_UANG = [
  "subtotalBarangRp",
  "potonganRp",
  "biayaAdminRp",
  "ongkirRp",
  "subsidiOngkirRp",
  "totalRp",
] as const;

function uangValid(x: Obj): boolean {
  return KUNCI_UANG.every((k) => isRp(x[k]));
}

function saldoValid(x: unknown): boolean {
  return (
    isObj(x) &&
    isRp(x["tersediaRp"]) &&
    isRp(x["dipakaiPerkiraanRp"]) &&
    isRp(x["sisaBayarPerkiraanRp"])
  );
}

function tagihanRingkasValid(t: unknown): t is TagihanRingkas {
  return (
    isObj(t) &&
    isStr(t["id"]) &&
    isStr(t["nomor"]) &&
    isStr(t["status"]) &&
    isBool(t["gabungan"]) &&
    isRp(t["totalRp"]) &&
    isRp(t["saldoDipakaiRp"]) &&
    isRp(t["sisaBayarRp"]) &&
    isStr(t["kedaluwarsaPada"])
  );
}

function tagihanSayaValid(t: unknown): t is TagihanSaya {
  if (!isObj(t) || !uangValid(t) || !Array.isArray(t["baris"])) return false;
  const barisOk = (t["baris"] as unknown[]).every(
    (b) =>
      isObj(b) &&
      isStr(b["satuanJualId"]) &&
      isStr(b["nama"]) &&
      Number.isSafeInteger(b["qty"]) &&
      (b["qty"] as number) > 0 &&
      isRp(b["hargaRp"]) &&
      isRp(b["subtotalRp"]) &&
      (b["jenisHarga"] === "GRUP" ||
        b["jenisHarga"] === "GROSIR_MOQ" ||
        b["jenisHarga"] === "SATUAN"),
  );
  const g = t["gratisOngkir"];
  const ppn = t["ppn"];
  return (
    barisOk &&
    (t["caraKirim"] === "ANTAR_RUMAH" || t["caraKirim"] === "DROP_POINT") &&
    t["ongkirPerkiraan"] === true &&
    isObj(ppn) &&
    (ppn["status"] === "BEBAS_PPN" || ppn["status"] === "MENUNGGU_KONSULTAN") &&
    isObj(g) &&
    isStr(g["status"]) &&
    Array.isArray(g["alasan"]) &&
    Array.isArray(g["jalanKeluar"]) &&
    saldoValid(t["saldo"])
  );
}

function bayarSemuaValid(b: unknown): b is BayarSemua {
  return (
    isObj(b) &&
    uangValid(b) &&
    saldoValid(b["saldo"]) &&
    Array.isArray(b["anggota"]) &&
    (b["anggota"] as unknown[]).every(
      (a) => isObj(a) && isStr(a["samaran"]) && isBool(a["saya"]) && isRp(a["totalRp"]),
    )
  );
}

/** Validasi respons `GET /api/grup/:kode/checkout`. */
export function kePratinjau(x: unknown): Pratinjau {
  if (!isObj(x)) throw rusak();
  const g = x["grup"];
  const t = x["tujuanSaya"];
  const s = x["siap"];
  if (
    !isObj(g) ||
    !isStr(g["kode"]) ||
    !isStr(g["status"]) ||
    !isBool(g["tagihanTerbit"]) ||
    (g["peranSaya"] !== "HOST" && g["peranSaya"] !== "ANGGOTA") ||
    !isStr(g["cutOffPada"]) ||
    !isObj(t) ||
    !isObj(s) ||
    !isBool(s["saya"]) ||
    !isBool(s["pakaiSaldo"]) ||
    !isRp(s["belumSiap"]) ||
    !(s["totalDisetujuiRp"] === null || isRp(s["totalDisetujuiRp"])) ||
    !(x["tagihanSaya"] === null || tagihanSayaValid(x["tagihanSaya"])) ||
    !(x["bayarSemua"] === null || bayarSemuaValid(x["bayarSemua"])) ||
    !Array.isArray(x["tagihan"]) ||
    !(x["tagihan"] as unknown[]).every(tagihanRingkasValid)
  ) {
    throw rusak();
  }
  const m = x["masalah"];
  const w = x["peringatan"];
  const pg = x["pilihanGagal"];
  const dasar = x as unknown as Pratinjau;
  return {
    ...dasar,
    grup: {
      ...dasar.grup,
      zonaKode: isStr(g["zonaKode"]) ? g["zonaKode"] : null,
      antarRumahTersedia: g["antarRumahTersedia"] === true,
    },
    masalah:
      isObj(m) && isStr(m["kode"]) && isStr(m["pesan"])
        ? { kode: m["kode"], pesan: m["pesan"] }
        : null,
    peringatan:
      isObj(w) && isStr(w["kode"]) && isStr(w["pesan"])
        ? { kode: w["kode"], pesan: w["pesan"] }
        : null,
    // Rusak / tidak dikenal → null (pilihan tidak ditampilkan; tanpa pilihan = batal, sama dengan server).
    pilihanGagal:
      isObj(pg) &&
      isStr(pg["batasPada"]) &&
      (pg["pilihanSaya"] === "BELUM_MEMILIH" ||
        pg["pilihanSaya"] === "LANJUT_SATUAN" ||
        pg["pilihanSaya"] === "BATAL_KE_SALDO")
        ? {
            batasPada: pg["batasPada"],
            pilihanSaya: pg["pilihanSaya"],
            perkiraanSatuanRp: isRp(pg["perkiraanSatuanRp"]) ? pg["perkiraanSatuanRp"] : null,
          }
        : null,
  };
}

export function keHasilTerbit(x: unknown): HasilTerbit {
  if (
    !isObj(x) ||
    (x["caraBayar"] !== "SENDIRI" && x["caraBayar"] !== "HOST") ||
    !isBool(x["ulang"]) ||
    !isRp(x["jumlahTagihan"]) ||
    !Array.isArray(x["tagihanSaya"]) ||
    !(x["tagihanSaya"] as unknown[]).every(tagihanRingkasValid)
  ) {
    throw rusak();
  }
  return x as unknown as HasilTerbit;
}

export interface BodySiap {
  readonly siap: boolean;
  readonly pakaiSaldo: boolean;
  /** Wajib saat `siap = true`: total yang dilihat di pratinjau. */
  readonly totalDilihatRp?: number;
}

export interface BodyTerbit {
  readonly caraBayar: CaraBayar;
  readonly pakaiSaldo: boolean;
  readonly kunciIdempotensi: string;
  /** Wajib bila HOST atau pakai saldo. */
  readonly totalDisetujuiRp?: number;
}

/** Path pratinjau: `?mode=HOST` (R-1) dan/atau `?pakaiSaldo=1` (CU-05), hanya bila diminta. */
export function pathPratinjau(modeHost: boolean, pakaiSaldo: boolean): string {
  const q = [modeHost ? "mode=HOST" : null, pakaiSaldo ? "pakaiSaldo=1" : null].filter(
    (x): x is string => x !== null,
  );
  return q.length > 0 ? `/checkout?${q.join("&")}` : "/checkout";
}

export const apiCheckout = {
  /**
   * `pakaiSaldo` (CU-05): minta server menghitung perkiraan saldo dipakai / sisa bayar SEBELUM Siap
   * (`?pakaiSaldo=1`). Klien tidak pernah menghitung saldo sendiri.
   */
  pratinjau: async (kode: string, modeHost = false, pakaiSaldo = false) =>
    kePratinjau(
      await mintaGrup<unknown>("GET", pathApiGrup(kode, pathPratinjau(modeHost, pakaiSaldo))),
    ),
  ubahTujuan: (kode: string, tujuan: TujuanKirim) =>
    mintaGrup<null>("PUT", pathApiGrup(kode, "/tujuan"), { tujuan }),
  siap: (kode: string, body: BodySiap) => mintaGrup<null>("PUT", pathApiGrup(kode, "/siap"), body),
  terbitkan: async (kode: string, body: BodyTerbit) =>
    keHasilTerbit(await mintaGrup<unknown>("POST", pathApiGrup(kode, "/tagihan"), body)),
  /** T-069 K-11: pilihan bila grup tidak memenuhi syarat sampai batas terbit. */
  pilihanGagal: (kode: string, pilihan: NilaiPilihanGagal) =>
    mintaGrup<null>("PUT", pathApiGrup(kode, "/pilihan-gagal"), { pilihan }),
};
