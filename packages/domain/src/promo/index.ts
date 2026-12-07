// Aturan diskon & gratis ongkir (T-032). Fungsi murni; lihat docs/spec/T-032-diskon-gratis-ongkir.md.
export * from "./tipe.js";
export {
  alokasiSisaTerbesar,
  barisPagarValid,
  batasBawahValid,
  lantaiPagarPromo,
  lolosPagarPromo,
  pengurangMaksPagar,
  type NilaiBarisPagar,
} from "./pagar.js";
export {
  barisDalamCakupan,
  cekAturanDiskonBerlaku,
  cekAturanGratisOngkirBerlaku,
  evaluasiDiskon,
  evaluasiGratisOngkir,
  JALAN_KELUAR_GRATIS_ONGKIR,
  levelDariJenisPelanggan,
  nilaiDiskonValid,
  PESAN_BATAS_BELUM_DIATUR,
  pesanAlasanGratisOngkir,
  potonganKotor,
} from "./evaluasi.js";
export {
  LABEL_PROMO_BAWAAN,
  pratinjauDampakDiskon,
  promoUntukProduk,
  statusDampakSatu,
  type BarisDampak,
  type HargaLevelDampak,
  type HasilDampak,
  type PromoKartu,
  type SatuanDampak,
  type StatusDampak,
} from "./dampak.js";
export { promoProdukKatalog, satuanDampakDariKatalog, semuaSatuanDampak } from "./katalog.js";
export {
  cekAturanDiskonAdmin,
  cekAturanGratisOngkirAdmin,
  type DataAturanDiskonAdmin,
  type DataAturanGratisOngkirAdmin,
  type HasilCekAdmin,
} from "./admin.js";
export type {
  AlasanReservasiGagal,
  HasilReservasiPromo,
  JenisAturanPromo,
  PerintahReservasiPromo,
  PortKuotaPromo,
} from "./port.js";
