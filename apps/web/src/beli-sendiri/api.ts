// Klien API pesanan individu "Beli sendiri" (F-27, T-051; kontrak apps/api/src/pesanan-individu/rute.ts).
// Transport, CSRF (ambil dari /api/saya, 403 CSRF_TIDAK_VALID → segarkan + ulang SEKALI), Retry-After, dan
// galat memakai `mintaGrup` agar perilakunya sama dengan checkout grup.
// Semua nominal DARI SERVER; klien hanya mengirim total yang DILIHAT pembeli (probe R4: `totalDilihatRp`).
import { mintaGrup } from "../grup/api";

export type MetodeBayar = "XENDIT" | "COD";

export interface BarisPesanan {
  readonly satuanJualId: string;
  readonly qty: number;
}

/** Ambil di drop point zona terpilih (kode drop point, LG-01). */
export interface TujuanDropPoint {
  readonly jenis: "DROP_POINT";
  readonly dropPointKode: string;
}

/** T-052a: antar rumah ke alamat tersimpan milik akun sesi (server memeriksa kepemilikan & zona). */
export interface TujuanAlamat {
  readonly jenis: "ALAMAT";
  readonly alamatId: string;
}

export type TujuanIndividu = TujuanDropPoint | TujuanAlamat;

export interface SlotPesanan {
  readonly id: string;
  readonly tanggal: string;
  readonly mulai: string;
  readonly selesai: string;
  readonly cutOffPada: string;
}

export interface StatusCod {
  readonly tersedia: boolean;
  readonly kode: string | null;
  readonly pesan: string | null;
  readonly batasRp: number | null;
}

export interface PratinjauIndividu {
  readonly tujuan: {
    readonly caraKirim: "ANTAR_RUMAH" | "DROP_POINT";
    readonly label: string | null;
    /** AL-02: false = ongkir minimum zona belum diisi → antar rumah tidak tersedia di zona ini. */
    readonly antarRumahTersedia?: boolean;
  };
  readonly rincian: {
    readonly baris: readonly {
      readonly satuanJualId: string;
      readonly nama: string;
      readonly qty: number;
      readonly hargaRp: number;
      readonly jenisHarga: "GRUP" | "GROSIR_MOQ" | "SATUAN";
      readonly subtotalRp: number;
    }[];
    readonly subtotalBarangRp: number;
    readonly ongkirRp: number;
    readonly biayaAdminRp: number;
    /** CD-07: diskon promo & subsidi gratis ongkir (tampil terpisah dari harga barang). */
    readonly potonganRp: number;
    readonly subsidiOngkirRp: number;
    readonly totalRp: number;
    readonly ppn: { readonly status: "BEBAS_PPN" | "MENUNGGU_KONSULTAN" };
    readonly gratisOngkir: {
      readonly status: "BERLAKU" | "TIDAK_BERLAKU" | "TIDAK_MEMENUHI_SYARAT";
      readonly alasan: readonly { readonly kode: string; readonly pesan: string }[];
      readonly jalanKeluar: readonly ("AMBIL_DI_DROP_POINT" | "BAYAR_ONGKIR_NORMAL")[];
    };
  } | null;
  readonly masalah: {
    readonly kode: string;
    readonly pesan: string;
    readonly rincian?: { readonly satuanJualIds?: readonly string[] };
  } | null;
  readonly saldo: { readonly tersediaRp: number };
  readonly slot: readonly SlotPesanan[];
  readonly metode: { readonly xendit: { readonly tersedia: boolean }; readonly cod: StatusCod };
}

export interface PesananIndividu {
  readonly invoiceId: string;
  readonly nomor: string;
  readonly status: string;
  readonly metodeBayar: MetodeBayar;
  readonly caraKirim: "ANTAR_RUMAH" | "DROP_POINT";
  readonly totalRp: number;
  readonly saldoDipakaiRp: number;
  readonly sisaBayarRp: number;
  readonly kedaluwarsaPada: string | null;
  readonly slot: SlotPesanan;
  /** T-063 IND-04: berapa kali pengantaran dijadwalkan ulang. */
  readonly jumlahJadwalUlang?: number;
  /** T-063 IND-08: dibatalkan karena jadwal kirim dibatalkan NEKAT (Xendit LUNAS tetap LUNAS, dana ke saldo). */
  readonly alasanBatal?: "SLOT_BATAL" | "ADMIN_COD" | null;
}

export interface PesananIndividuRingkas extends PesananIndividu {
  readonly ongkirRp: number;
  /** CD-07: 0 bila tanpa promo. */
  readonly potonganRp: number;
  readonly subsidiOngkirRp: number;
}

/** T-053a: detail satu pesanan (`GET /api/pesanan-individu/:id`; bukan milik → 404). */
export interface PesananIndividuDetail extends PesananIndividuRingkas {
  readonly diterbitkanPada: string;
  readonly lunasPada: string | null;
  /** Paket individu (T-052c); null = belum dikemas. */
  readonly paket: {
    readonly status:
      "DIKEMAS" | "DIKIRIM" | "SIAP_DIAMBIL" | "DITERIMA" | "TIDAK_DIAMBIL" | "KEMBALI";
    readonly dikemasPada: string;
    readonly dikirimPada: string | null;
    readonly siapDiambilPada: string | null;
    readonly diterimaPada: string | null;
    readonly tidakDiambilPada: string | null;
    /** T-063 IND-05: barang kembali ke gudang. */
    readonly kembaliPada?: string | null;
  } | null;
  readonly baris: readonly {
    readonly nama: string;
    readonly qty: number;
    readonly hargaRp: number;
    readonly subtotalRp: number;
    readonly dibatalkan: boolean;
  }[];
}

export interface PermintaanTerbit {
  readonly baris: readonly BarisPesanan[];
  readonly tujuan: TujuanIndividu;
  readonly slotId: string;
  readonly metode: MetodeBayar;
  readonly pakaiSaldo: boolean;
  readonly totalDilihatRp: number;
  readonly kunciIdempotensi: string;
}

export const apiBeliSendiri = {
  pratinjau: (baris: readonly BarisPesanan[], tujuan: TujuanIndividu) =>
    mintaGrup<PratinjauIndividu>("POST", "/api/pesanan-individu/pratinjau", { baris, tujuan }),
  daftar: () => mintaGrup<{ pesanan: PesananIndividuRingkas[] }>("GET", "/api/pesanan-individu"),
  detail: (id: string) =>
    mintaGrup<PesananIndividuDetail>("GET", `/api/pesanan-individu/${encodeURIComponent(id)}`),
  terbit: (p: PermintaanTerbit) =>
    mintaGrup<{ ulang: boolean; pesanan: PesananIndividu }>("POST", "/api/pesanan-individu", p),
};
