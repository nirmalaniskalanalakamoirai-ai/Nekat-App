// Use case pratinjau ongkir pembeli (T-031, untuk checkout T-033). Flow: docs/flow/ongkir-slot.md §3–§6.
//
// - Tujuan dari server: alamat MILIK akun sesi (zona & koordinat dari DB) atau drop point aktif.
// - Berat dari `satuan_jual.berat_gram` di server; klien hanya mengirim id + qty (TC-OS-31).
// - Asal jarak = gudang penerima zona (F-20, O-02) dengan koordinat dari config/lokasi.json (M7).
// - Jarak lewat port `SumberJarak` (sementara garis lurus, ONG-02); tarif & armada lewat port
//   `SumberKonfigArmada` (sementara tarif ADMIN, ONG-04). Konfigurasi kosong → galat, TANPA angka bawaan.
// - Koordinat rumah tidak pernah masuk log / respons.
import {
  hitungOngkir,
  terapkanOngkirMinimum,
  type KodeGalatOngkir,
  type SumberJarak,
  QTY_MAKS_TEKNIS,
} from "@nekat/domain";
import type { RepoPratinjauOngkir, TujuanPratinjauMasukan } from "@nekat/db";
import type { KonfigLokasi } from "../lokasi.js";

export type KodeGalatPratinjau =
  | KodeGalatOngkir
  | "TUJUAN_TIDAK_VALID"
  | "LUAR_ZONA"
  | "ZONA_BERBEDA"
  | "ALAMAT_BUTUH_TITIK"
  | "SATUAN_TIDAK_DIKENAL"
  | "ZONA_BELUM_DIATUR"
  | "JARAK_TIDAK_TERSEDIA";

export interface BarisKeranjangPratinjau {
  readonly satuanJualId: string;
  readonly qty: number;
}

export interface PermintaanPratinjau {
  readonly tujuan: TujuanPratinjauMasukan;
  /**
   * Zona yang sedang dipilih pembeli (wajib). Alamat & drop point harus di zona ini, selain itu
   * ZONA_BERBEDA. T-033 memakai grup.zona sebagai nilai ini (kontrak dropPoint.zona == grup.zona).
   */
  readonly zonaKode: string;
  readonly keranjang: readonly BarisKeranjangPratinjau[];
}

export type HasilPratinjau =
  | {
      readonly ok: true;
      readonly caraKirim: "DROP_POINT";
      readonly ongkirRp: 0;
      readonly dropPoint: { readonly nama: string; readonly jamAmbil: string | null };
      /** Flag O-05 (bawaan false): T-033 meneruskannya ke engine harga. */
      readonly hargaMitraDropPoint: boolean;
    }
  | {
      readonly ok: true;
      readonly caraKirim: "ANTAR_RUMAH";
      readonly ongkirRp: number;
      readonly beratGram: number;
      readonly armada: readonly { readonly kode: string; readonly jumlahUnit: number }[];
    }
  | { readonly ok: false; readonly kode: KodeGalatPratinjau };

/** Peristiwa untuk log (tanpa PII: tanpa koordinat, alamat, akun). */
export interface PeristiwaPratinjau {
  readonly hasil: "OK" | KodeGalatPratinjau;
  readonly caraKirim: "ANTAR_RUMAH" | "DROP_POINT";
  readonly sumberJarak?: string;
  readonly jumlahUnitArmada?: number;
}

export interface OpsiLayananOngkir {
  readonly repo: RepoPratinjauOngkir;
  readonly lokasi: KonfigLokasi;
  readonly jarak: SumberJarak;
  readonly catat?: (p: PeristiwaPratinjau) => void;
}

const gagal = (kode: KodeGalatPratinjau) => ({ ok: false as const, kode });

export class LayananOngkir {
  readonly #o: OpsiLayananOngkir;
  constructor(o: OpsiLayananOngkir) {
    this.#o = o;
  }

  async pratinjau(akunId: string, p: PermintaanPratinjau): Promise<HasilPratinjau> {
    const caraKirim = p.tujuan.jenis === "ALAMAT" ? "ANTAR_RUMAH" : "DROP_POINT";
    const h = await this.#pratinjau(akunId, p);
    this.#o.catat?.({
      hasil: h.ok ? "OK" : h.kode,
      caraKirim,
      ...(h.ok && h.caraKirim === "ANTAR_RUMAH"
        ? {
            sumberJarak: this.#o.jarak.nama,
            jumlahUnitArmada: h.armada.reduce((s, a) => s + a.jumlahUnit, 0),
          }
        : {}),
    });
    return h;
  }

  async #pratinjau(akunId: string, p: PermintaanPratinjau): Promise<HasilPratinjau> {
    const { repo } = this.#o;
    const tujuan = await repo.tujuan(akunId, p.tujuan);
    if (tujuan === null) return gagal("TUJUAN_TIDAK_VALID");
    if (tujuan.zonaKode === null || !tujuan.zonaAktif) return gagal("LUAR_ZONA");
    if (p.zonaKode !== tujuan.zonaKode) return gagal("ZONA_BERBEDA");

    // Berat dari server. Id tak dikenal → galat (bukan dilewati diam-diam).
    const ids = p.keranjang.map((b) => b.satuanJualId);
    const berat = await repo.beratSatuan(ids);
    let total = 0;
    let terberat = 0;
    let adaBeratKosong = false;
    for (const b of p.keranjang) {
      const g = berat.get(b.satuanJualId);
      if (g === undefined) return gagal("SATUAN_TIDAK_DIKENAL");
      if (!Number.isSafeInteger(b.qty) || b.qty < 1 || b.qty > QTY_MAKS_TEKNIS) {
        return gagal("INPUT_TIDAK_VALID");
      }
      if (g === 0) adaBeratKosong = true;
      total += g * b.qty;
      terberat = Math.max(terberat, g);
    }
    if (!Number.isSafeInteger(total)) return gagal("INPUT_TIDAK_VALID");

    if (tujuan.jenis === "DROP_POINT") {
      // Ongkir 0 (keputusan §4); berat 0 tetap boleh (CG-08), tarif tidak dibaca sama sekali.
      const h = hitungOngkir({ caraKirim: "DROP_POINT" });
      if (!h.ok) return gagal(h.kode);
      return {
        ok: true,
        caraKirim: "DROP_POINT",
        ongkirRp: 0,
        dropPoint: { nama: tujuan.nama, jamAmbil: tujuan.jamAmbil },
        hargaMitraDropPoint: await repo.hargaMitraDropPoint(),
      };
    }

    // CG-08: satu baris berat 0 = belum diisi → antar rumah tidak bisa untuk keranjang ini.
    if (adaBeratKosong) return gagal("BERAT_BELUM_DIISI");
    if (tujuan.titik === null) return gagal("ALAMAT_BUTUH_TITIK");
    const asal = this.#o.lokasi.gudang.find((g) => g.kode === tujuan.gudangKode);
    if (!asal) return gagal("ZONA_BELUM_DIATUR");

    let jarakMeter: number;
    try {
      jarakMeter = await this.#o.jarak.jarakMeter({ lat: asal.lat, lng: asal.lng }, tujuan.titik);
    } catch {
      // Pesan galat sengaja tidak diteruskan (bisa memuat koordinat).
      return gagal("JARAK_TIDAK_TERSEDIA");
    }
    if (!Number.isSafeInteger(jarakMeter) || jarakMeter < 0) return gagal("JARAK_TIDAK_TERSEDIA");

    const h = hitungOngkir({
      caraKirim: "ANTAR_RUMAH",
      beratGram: total,
      beratUnitTerberatGram: terberat,
      jarakMeter,
      armada: await repo.bacaArmada(),
    });
    if (!h.ok) return gagal(h.kode);
    if (h.caraKirim !== "ANTAR_RUMAH") return gagal("INPUT_TIDAK_VALID");
    // AL-02: ongkir minimum zona (angka pemilik); kosong → antar rumah zona ini tidak tersedia.
    const m = terapkanOngkirMinimum(h.ongkirRp, tujuan.ongkirMinimumRp);
    if (!m.ok) return gagal(m.kode);
    return {
      ok: true,
      caraKirim: "ANTAR_RUMAH",
      ongkirRp: m.ongkirRp,
      beratGram: h.beratGram,
      armada: h.muatan.map((m) => ({ kode: m.armadaKode, jumlahUnit: m.jumlahUnit })),
    };
  }
}
