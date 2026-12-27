// Klien API akun pembeli (T-071; kontrak apps/api/src/akun/rute.ts & apps/api/src/saldo/rute.ts).
// Transport, CSRF (403 CSRF_TIDAK_VALID → segarkan + ulang SEKALI) dan galat memakai `mintaGrup`.
// Respons divalidasi sebelum dipakai (rusak → 502). Nominal saldo DARI SERVER; klien tidak menghitung.
import { GalatGrup, mintaGrup } from "../grup/api";

export interface PengaturanAkun {
  readonly waOptin: boolean;
  readonly pengingatAjak: boolean;
}

export interface RingkasanAturan {
  /** null = konfigurasi kosong → teks netral tanpa angka (SK-08 d). */
  readonly minAkun: number | null;
  readonly batasBayarMenit: number | null;
}

export interface EntriSaldo {
  readonly id: string;
  readonly waktu: string;
  readonly jenisTampil: string;
  readonly jumlahRp: number;
  readonly saldoSesudahRp: number;
  readonly referensiTampil: string | null;
}

export interface RiwayatSaldo {
  readonly saldoRp: number;
  readonly entri: readonly EntriSaldo[];
  readonly cursorBerikut: string | null;
}

const rusak = () => new GalatGrup(502, "RESPONS_TIDAK_VALID", "Terjadi gangguan. Coba lagi.");
const isObj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null;
const isBool = (x: unknown): x is boolean => typeof x === "boolean";
const isStr = (x: unknown): x is string => typeof x === "string";
const isInt = (x: unknown): x is number => typeof x === "number" && Number.isSafeInteger(x);
const isRp = (x: unknown): x is number => isInt(x) && x >= 0;
const angkaAtauNull = (x: unknown): number | null | undefined =>
  x === null ? null : isInt(x) && x > 0 ? x : undefined;

export function kePengaturan(x: unknown): PengaturanAkun {
  if (!isObj(x) || !isBool(x["waOptin"]) || !isBool(x["pengingatAjak"])) throw rusak();
  return { waOptin: x["waOptin"], pengingatAjak: x["pengingatAjak"] };
}

export function keRingkasanAturan(x: unknown): RingkasanAturan {
  if (!isObj(x)) throw rusak();
  const minAkun = angkaAtauNull(x["minAkun"]);
  const batasBayarMenit = angkaAtauNull(x["batasBayarMenit"]);
  if (minAkun === undefined || batasBayarMenit === undefined) throw rusak();
  return { minAkun, batasBayarMenit };
}

export function keRiwayatSaldo(x: unknown): RiwayatSaldo {
  if (
    !isObj(x) ||
    !isRp(x["saldoRp"]) ||
    !Array.isArray(x["entri"]) ||
    !(x["cursorBerikut"] === null || isStr(x["cursorBerikut"]))
  ) {
    throw rusak();
  }
  const entri = (x["entri"] as unknown[]).map((e): EntriSaldo => {
    if (
      !isObj(e) ||
      !isStr(e["id"]) ||
      !isStr(e["waktu"]) ||
      !isStr(e["jenisTampil"]) ||
      !isInt(e["jumlahRp"]) ||
      !isRp(e["saldoSesudahRp"]) ||
      !(e["referensiTampil"] === null || isStr(e["referensiTampil"]))
    ) {
      throw rusak();
    }
    return {
      id: e["id"],
      waktu: e["waktu"],
      jenisTampil: e["jenisTampil"],
      jumlahRp: e["jumlahRp"],
      saldoSesudahRp: e["saldoSesudahRp"],
      referensiTampil: e["referensiTampil"],
    };
  });
  return { saldoRp: x["saldoRp"], entri, cursorBerikut: x["cursorBerikut"] };
}

export const apiAkun = {
  pengaturan: async () => kePengaturan(await mintaGrup<unknown>("GET", "/api/akun/pengaturan")),
  ubah: async (u: Partial<PengaturanAkun>) =>
    kePengaturan(await mintaGrup<unknown>("PUT", "/api/akun/pengaturan", u)),
  ringkasanAturan: async () =>
    keRingkasanAturan(await mintaGrup<unknown>("GET", "/api/akun/ringkasan-aturan")),
  saldo: async (cursor: string | null = null) =>
    keRiwayatSaldo(
      await mintaGrup<unknown>(
        "GET",
        cursor === null ? "/api/saldo" : `/api/saldo?cursor=${encodeURIComponent(cursor)}`,
      ),
    ),
};
