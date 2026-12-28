// Data FIKTIF untuk tes checkout (T-033c). Angka rupiah = data uji, bukan harga/margin NEKAT.
import type { BayarSemua, Pratinjau, TagihanSaya } from "./api";

export const tagihanSayaContoh = (o: Partial<TagihanSaya> = {}): TagihanSaya => ({
  subtotalBarangRp: 22_222,
  potonganRp: 1_111,
  biayaAdminRp: 0,
  ongkirRp: 0,
  subsidiOngkirRp: 0,
  totalRp: 21_111,
  baris: [
    {
      satuanJualId: "sj-1",
      nama: "Gula Fiktif 1 kg",
      qty: 2,
      hargaRp: 11_111,
      jenisHarga: "GRUP",
      subtotalRp: 22_222,
    },
  ],
  caraKirim: "DROP_POINT",
  ongkirPerkiraan: true,
  ppn: { status: "MENUNGGU_KONSULTAN" },
  gratisOngkir: { status: "TIDAK_BERLAKU", alasan: [], jalanKeluar: [] },
  saldo: { tersediaRp: 0, dipakaiPerkiraanRp: 0, sisaBayarPerkiraanRp: 21_111 },
  ...o,
});

export const bayarSemuaContoh = (o: Partial<BayarSemua> = {}): BayarSemua => ({
  subtotalBarangRp: 66_666,
  potonganRp: 3_333,
  biayaAdminRp: 0,
  ongkirRp: 0,
  subsidiOngkirRp: 0,
  totalRp: 63_333,
  anggota: [
    { samaran: "Bu Ani", saya: true, totalRp: 21_111 },
    { samaran: "Pak Budi", saya: false, totalRp: 21_111 },
    { samaran: "Mbak Citra", saya: false, totalRp: 21_111 },
  ],
  saldo: { tersediaRp: 5_000, dipakaiPerkiraanRp: 5_000, sisaBayarPerkiraanRp: 58_333 },
  ...o,
});

export const pratinjauContoh = (o: Partial<Pratinjau> = {}): Pratinjau => ({
  grup: {
    kode: "QW7RTY",
    status: "AKTIF",
    tagihanTerbit: false,
    peranSaya: "ANGGOTA",
    cutOffPada: "2030-01-09T13:00:00Z",
    zonaKode: "zona-a",
    antarRumahTersedia: true,
  },
  tujuanSaya: {
    caraKirim: "DROP_POINT",
    dropPoint: { kode: "dp-a-pusat", nama: "Toko Pusat A", jamAmbil: "08.00–20.00" },
    alamat: null,
  },
  siap: { saya: false, pakaiSaldo: false, belumSiap: 1, totalDisetujuiRp: null },
  jenisHarga: "GRUP",
  syarat: { akunBerbarang: 3, minAkun: 3, totalGrup: 66_666, minTotal: 55_555, terpenuhi: true },
  tagihanSaya: tagihanSayaContoh(),
  bayarSemua: null,
  tagihan: [],
  masalah: null,
  peringatan: null,
  pilihanGagal: null,
  ...o,
});
