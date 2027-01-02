// @nekat/db — skema Drizzle, migrasi SQL, repositori, seed (ADR-0001 §3.1).
// T-013a: akun & autentikasi, legal, admin & peran, lokasi, katalog, stok, modal & harga, log.
// T-013b: keranjang, grup, invoice, reservasi, pembayaran & webhook, saldo, ongkir, promo, COD, outbox,
//         job_run, idempotensi InventorySource.
// T-015b: sinkron config/lokasi.json → gudang/zona/drop_point.

export const NAMA_PAKET = "@nekat/db";

export * as skema from "./skema/index.js";
export {
  bacaJurnalMigrasi,
  buatDb,
  jalankanMigrasi,
  periksaJurnalMigrasi,
  FOLDER_MIGRASI,
  type Db,
  type EntriJurnal,
  type OpsiDb,
} from "./koneksi.js";
export {
  jalankanSeed,
  pasanganPeranIzinSeed,
  SEED_ARMADA,
  SEED_IZIN,
  SEED_IZIN_CS,
  SEED_IZIN_OPERASIONAL_GUDANG,
  SEED_IZIN_PERAN_KHUSUS,
  SEED_KATEGORI,
  SEED_PERAN,
  KATA_TERLARANG,
} from "./seed.js";
// T-016c: tutup pool dengan aman (teardown tes / shutdown).
export { tutupDb, periksaSetelanPeran, GalatSetelanPeran, OPSI_SESI_DB } from "./koneksi.js";
export { buatRepoInventoriLokal } from "./repo/inventori-lokal.js";
export { buatPenyimpanIdempotensiPg } from "./repo/idempotensi-inventori.js";
export { buatRepoKatalog } from "./repo/katalog.js";
export {
  sinkronLokasi,
  rencanakanSinkronLokasi,
  bacaStatusLokasiDb,
  teksPerubahanLokasi,
  sidikIsiKonfig,
  periksaFkLokasi,
  STATUS_GRUP_FINAL,
  GalatSinkronLokasi,
  JENIS_LOG_SINKRON,
  KUNCI_VERSI_SINKRON_LOKASI,
  ENV_MULTI_GUDANG,
  bacaMultiGudangAktif,
  ringkasPerGudang,
  type HitunganPemakaian,
  type OpsiRencanaLokasi,
  type RingkasGudangSinkron,
  type HasilSinkronLokasi,
  type LangkahSinkronLokasi,
  type OpsiSinkronLokasi,
  type PemakaianAktifLokasi,
  type PerubahanLokasi,
  type RencanaSinkronLokasi,
  type StatusLokasiDb,
} from "./sinkron-lokasi.js";
export {
  adaPelanggaranMultiGudang,
  periksaMultiGudang,
  teksTemuanMultiGudang,
  MAKS_ID_TEMUAN,
  type AturanMultiGudang,
  type HasilPeriksaMultiGudang,
  type TemuanMultiGudang,
} from "./periksa-multi-gudang.js";
export {
  buatRepoAuthAdmin,
  gantiPeranAdmin,
  GalatGantiPeran,
  type AdminUntukMasuk,
  type DataAdminBaru,
  type RepoAuthAdmin,
  type SesiAdminAktif,
} from "./repo/admin-auth.js";
export {
  buatRepoAdminKatalog,
  GalatRepoAdmin,
  GalatStokDiBawahTerikat,
  type BarisLogAdmin,
  type BarisStokAdmin,
  type DaftarStokGudang,
  type CekProdukRepo,
  type DataProduk,
  type DataSku,
  type Halaman,
  type KategoriAdmin,
  type KodeGalatRepoAdmin,
  type KonteksLog,
  type ProdukAdmin,
  type RepoAdminKatalog,
  type SatuanAdmin,
  type SkuAdmin,
} from "./repo/admin-katalog.js";
// T-019: snapshot lokal inventori (pemetaan sumber, pembaca katalog, penulis job sinkron), outbox picking.
export {
  buatPemetaanSumberPg,
  buatPembacaSnapshotInventori,
  buatPembacaVersiHarga,
  buatRepoSinkronInventori,
  uuidDariTeks,
} from "./repo/snapshot-inventori.js";
export { buatRepoOutboxPicking, type OpsiRepoOutboxPicking } from "./repo/outbox-picking.js";
export {
  buatRepoAdminPengiriman,
  buatRepoPengirimanWorker,
  type BagianGudangSlot,
  type BarisPickingAdmin,
  type BarisUnduhAntar,
  type DaftarAntarAdmin,
  type DetailPengirimanSlot,
  type FilterSlotPengiriman,
  type GudangPengiriman,
  type HasilSerahKode,
  type HasilUbahStatusPaket,
  type OpsiRepoAdminPengiriman,
  type PaketAdmin,
  type PickingBelumTerkirim,
  type PickingGrupAdmin,
  type RepoAdminPengiriman,
  type RepoPengirimanWorker,
  type SaringanGudangPengiriman,
  type SlotCalonDaftarAntar,
  type SlotPengirimanAdmin,
  type StopAdmin,
  PESAN_KODE_KUNCI_LAMA,
  PESAN_SERAH_BUTUH_BUKTI,
} from "./repo/pengiriman.js";
export {
  buatRepoKodeAmbil,
  GalatKodeAmbilTidakTerbaca,
  type KodeAmbilPembeli,
  type PenyandiKodeAmbil,
  type RefPaketPembeli,
  type RepoKodeAmbil,
} from "./repo/kode-ambil.js";
// T-052c: pesanan individu (COD terbit / Xendit lunas) → outbox picking → paket & daftar antar.
export {
  buatRepoPesananIndividuSiap,
  siapkanPickingIndividuDalamTx,
  type HasilPutaranSiap,
  type HasilSiapIndividu,
  type RepoPesananIndividuSiap,
} from "./repo/pesanan-individu-siap.js";
// T-016: login OTP WhatsApp pembeli (OTP, penghitung harian, akun 1 per nomor, sesi).
export {
  buatRepoMasukPembeli,
  type BatasKirimOtp,
  type DataOtpBaru,
  type DataVerifikasiOtp,
  type HasilBuatOtp,
  type HasilVerifikasiOtp,
  type RepoMasukPembeli,
  type RingkasanAkunSaya,
  type SesiPembeliAktif,
  type StatusAkunPembeli,
} from "./repo/masuk-pembeli.js";
// T-029: pembayaran Xendit (siapkan/simpan instruksi/gagal/ganti metode).
export {
  buatRepoBayarSaldo,
  buatRepoPembayaran,
  type HasilBayarSaldo,
  type RepoBayarSaldo,
} from "./repo/pembayaran.js";
// T-065: operasi pembayaran admin four-eyes (tutup tagihan TT-04/AG-02, lepas dana ditahan AG-03).
export {
  buatRepoOperasiPembayaran,
  type DetailOperasiTinjauan,
  type HasilOperasi,
  type KelompokOperasi,
  type PengajuanTinjauanAdmin,
  type RencanaTindakan,
  type RepoOperasiPembayaran,
  type SumberDanaDitahan,
} from "./repo/operasi-pembayaran.js";
// T-030: konfirmasi pembayaran (webhook / job cek), outbox cek & batal Xendit, job worker pembayaran.
export {
  buatRepoKonfirmasi,
  catatPembatalanGagalDb,
  jadwalkanCekDb,
  kunciBatalXendit,
  kunciCek,
  kunciWaPembayaran,
} from "./repo/konfirmasi-pembayaran.js";
export {
  buatRepoJobPembayaran,
  type AngkaRekon,
  type KandidatRekon,
  type KlaimOutboxPembayaran,
  type RepoJobPembayaran,
} from "./repo/rekonsiliasi-pembayaran.js";
// T-021: ledger saldo pengguna (dipanggil di dalam transaksi pemanggil) + pembaca riwayat.
export {
  ajukanKoreksiSaldo,
  BATAS_RIWAYAT_MAKS,
  buatRepoSaldo,
  cariSelisihSaldo,
  debitCheckout,
  debitPelunasanSaldo,
  kembalikanSaldoInvoice,
  kredit,
  kunciLedgerBatch,
  KUNCI_KONFIG_KOREKSI_MAKS,
  PANJANG_ALASAN_KOREKSI_MAKS,
  putuskanKoreksiSaldo,
  STATUS_PEMBAYARAN_TERLAMBAT,
  type EntriRiwayat,
  type HalamanRiwayat,
  type HasilDebitCheckout,
  type HasilKeputusanKoreksi,
  type HasilKredit,
  type MasukanDebitCheckout,
  type MasukanKredit,
  type RepoSaldo,
  type Tx,
} from "./repo/ledger-saldo.js";
// T-017: dokumen legal (manifes docs/legal/versi.json → dokumen_legal) & persetujuan S&K/Kebijakan
// Privasi. `sudahSetujuSk` = gerbang F-23 yang sama untuk grup (pengganti salinan di PR #43).
export {
  bacaDokumenLegal,
  GalatManifesLegal,
  hashIsiLegal,
  NAMA_MANIFES_LEGAL,
  normalisasiIsiLegal,
  periksaManifesLegal,
  type DokumenLegalBerkas,
  type EntriManifesLegal,
} from "./legal/manifes.js";
export {
  buatRepoPersetujuanLegal,
  daftarDokumenLegal,
  JEDA_MINIMAL_PENGGANTI_MS,
  muatDokumenLegal,
  statusPersetujuanAkun,
  sudahSetujuSk,
  type DokumenLegalTersimpan,
  type HasilMuatLegal,
  type HasilSetuju,
  type OpsiMuatLegal,
  type PermintaanSetuju,
  type RepoPersetujuanLegal,
} from "./repo/persetujuan-legal.js";
// T-022a: engine grup inti (buat/gabung/keluar, keranjang grup, syarat grup).
export { buatRepoGrup, KUNCI_KONFIG_GRUP, type OpsiRepoGrup } from "./repo/grup.js";
// T-075a: Lingkaran Belanja (simpan, persetujuan, keluar, bacaan). Port `RepoLingkaran` di @nekat/domain.
export { buatRepoLingkaran, type OpsiRepoLingkaran } from "./repo/lingkaran.js";
// T-031: armada & tarif ongkir (panel admin, versi append-only) + data pratinjau ongkir pembeli.
export {
  buatRepoAdminOngkir,
  buatRepoPratinjauOngkir,
  KUNCI_KONFIG_ONGKIR,
  SUMBER_TARIF_ADMIN,
  type ArmadaAdmin,
  type ZonaOngkirAdmin,
  type DataTarifAdmin,
  type RepoAdminOngkir,
  type RepoPratinjauOngkir,
  type TarifTersimpan,
  type TujuanPratinjau,
  type TujuanPratinjauMasukan,
  type UbahArmada,
} from "./repo/ongkir.js";
// T-032: aturan diskon & gratis ongkir (panel admin, konfigurasi β K-16, bacaan katalog, kuota).
export {
  aturanDiskonSama,
  aturanGratisOngkirSama,
  buatKuotaPromo,
  buatRepoAdminPromo,
  buatRepoPromoKatalog,
  KUNCI_KONFIG_PROMO,
  type AturanDiskonTersimpan,
  type AturanGratisOngkirTersimpan,
  type EksekutorPromo,
  type KonfigPromoTersimpan,
  type RepoAdminPromo,
  type RepoPromoKatalog,
} from "./repo/promo.js";
// T-023: cut-off grup (job J-05): lease job_run, evaluasi & transaksi kunci harga / batal / ditahan.
export {
  ambilLeaseJob,
  batalkanGrupKurangLunasDalamTx,
  buatRepoCutoff,
} from "./repo/cutoff-grup.js";
// T-033a: job TTL tagihan J-01 + alert CUTOFF_TERTAHAN.
export { buatPencatatAlert, buatRepoTtl, type OpsiRepoTtl } from "./repo/ttl-tagihan.js";
// T-033b: checkout grup / penerbitan tagihan (pratinjau, tujuan, Siap, terbit; LG-01 kode drop point).
export {
  buatRepoCheckout,
  JENIS_AUDIT_TERBIT,
  KUNCI_KONFIG_CHECKOUT,
  RencanaBasi,
  UlangiTanpaPromo,
  type DataCheckout,
  type DataOngkirGrup,
  type DataPromoCheckout,
  type GrupCheckout,
  type HasilTerbit,
  type KonfigurasiCheckoutTersimpan,
  type OpsiRepoCheckout,
  type PerintahTerbit,
  type PesertaOngkir,
  type RepoCheckout,
  type TagihanRingkas,
  type UnitKuotasiOngkir,
  SUMBER_KUOTASI_TARIF,
} from "./repo/checkout.js";
// T-072 AG-06: kontak penuh peserta/paket lewat tombol tercatat.
export { type KontakPenuhAdmin } from "./repo/kontak-admin.js";
// T-039: admin grup & pesanan (bacaan tersamar, batal slot F-21, tinjauan) + jalan keluar DITAHAN (G7/G8, J-10).
export {
  buatRepoAdminGrup,
  type DetailGrupAdmin,
  type FilterGrupAdmin,
  type FilterPesananAdmin,
  type FilterSlotAdmin,
  type FilterTinjauanAdmin,
  type GrupRingkasAdmin,
  type HasilBatalSlot,
  type LedgerAdmin,
  type PembayaranAdmin,
  type PermintaanLepasTahanAdmin,
  type PesananAdmin,
  type PesertaAdmin,
  type RepoAdminGrup,
  type SlotAdmin,
  type SlotRingkas,
  type TagihanAdmin,
  type TinjauanAdmin,
} from "./repo/admin-grup.js";
export {
  ajukanLepasTahan,
  batalkanGrupDitahanAdmin,
  batalkanGrupDitahanDalamTx,
  buatAksiGrupAdmin,
  buatRepoBatasTahan,
  buatRepoLepasTahan,
  JENIS_AUDIT_TAHANAN,
  type AlasanBatalDitahan,
  type HasilBatalDitahan,
  type HasilLepasTahan,
  type OpsiBatalDitahan,
  type PermintaanLepasTahanSiap,
  type RepoBatasTahan,
  type RepoLepasTahan,
} from "./repo/tahanan-grup.js";
export { buatRepoOutboxWa, type OpsiRepoOutboxWa } from "./repo/outbox-wa.js";
export { buatRepoPengingatWa, type RepoPengingatWa } from "./repo/pengingat-wa.js";
export {
  buatRepoStatusPesanan,
  type BarisPesananMentah,
  type DetailPesananMentah,
  type RepoStatusPesanan,
} from "./repo/status-pesanan.js";
// T-067 anggota minta batal setelah slot dibatalkan (AG-09, F-21 langkah 4).
export {
  bacaInfoSlotDipindah,
  buatRepoMintaBatalAnggota,
  daftarBatalAnggotaGrup,
  mintaBatalAnggota,
  type HasilMintaBatal,
  type InfoSlotDipindah,
  type KodeTolakMintaBatal,
  type RepoMintaBatalAnggota,
} from "./repo/minta-batal-anggota.js";
// T-037 panel admin "Harga & Margin".
export {
  buatRepoAdminHarga,
  GalatSimpanHarga,
  MAKS_PRODUK_PANEL_HARGA,
  type DataHargaTersimpan,
  type HasilCekSimpanHarga,
  type RepoAdminHarga,
} from "./repo/admin-harga.js";
// T-059 (audit T-046 #7): timpaan modal aktif di bawah modal Gudang (job harian worker, alert admin).
export {
  buatRepoTimpaanModal,
  type HasilTimpaanDiBawahModal,
  type RepoTimpaanModal,
} from "./repo/timpaan-modal.js";
// T-038 impor CSV produk (pratinjau → konfirmasi, idempoten, savepoint per produk + pagar DB IMMEDIATE).
export {
  buatRepoImporProduk,
  GalatImpor,
  type BarisRingkasImpor,
  type DataKonteksImpor,
  type HasilTerapkanImpor,
  type ImporTersimpan,
  type KodeGalatImpor,
  type PerintahTerapkanImpor,
  type RepoImporProduk,
  type RingkasanImpor,
} from "./repo/impor-produk.js";
// T-079: impor CSV stok per gudang (S-16) + stok terikat (MG-10).
export {
  buatRepoImporStok,
  GalatImporStok,
  type DataKonteksImporStok,
  type HasilTerapkanImporStok,
  type ImporStokTersimpan,
  type PerintahTerapkanImporStok,
  type RepoImporStok,
  type RingkasanImporStok,
} from "./repo/impor-stok.js";
export { bacaTerikat, kunciTerikat } from "./repo/stok-terikat.js";
// T-041 laporan harian owner (J-16): snapshot per tanggal WIB + outbox WA-30; panel tanpa/dengan nominal.
export {
  buatRepoAdminLaporan,
  buatRepoLaporanHarian,
  kumpulkanAgregatLaporan,
  penerimaLaporan,
  JENIS_KREDIT_LAPORAN,
  KUNCI_KONFIG_PENERIMA_LAPORAN,
  MAKS_PENERIMA_LAPORAN,
  type HasilBuatLaporan,
  type RepoAdminLaporan,
  type RepoLaporanHarian,
  type RingkasLaporanAdmin,
} from "./repo/laporan-harian.js";
// T-034 COD: kelayakan per akun (cek di dalam transaksi penerbitan), status pembeli, panel admin
// (cabut manual, nilai KPI append-only) + port T-042 (`ambangBerlakuPada`).
export {
  buatRepoAdminCod,
  buatRepoCodPembeli,
  cekKelayakanCodDalamTx,
  KATEGORI_COD,
  kategoriCod,
  type AmbangCodTersimpan,
  type BarisCodAdmin,
  type DetailCodAdmin,
  type FilterCodAdmin,
  type KategoriCod,
  type LogCodAdmin,
  type MasukanCekCodTx,
  type PanelAmbangCod,
  type RepoAdminCod,
  type RepoCodPembeli,
  type StatusCodPembeli,
} from "./repo/cod.js";
// T-042 J-11 evaluasi KPI COD mingguan: port sumber pesanan (grup + individu COD, T-053a),
// lease/cursor `job_run(kpi-cod:{YYYY-Www})`, satu transaksi per akun (akun → status_cod → log → UPDATE).
export {
  buatRepoKpiCod,
  rentangMingguKpi,
  SUMBER_KPI_COD_BAWAAN,
  SUMBER_KPI_COD_GRUP,
  SUMBER_KPI_COD_INDIVIDU,
  type HasilEvaluasiAkunKpi,
  type RentangMingguKpi,
  type RepoKpiCod,
  type StatusJobKpiCod,
  type SumberKpiCod,
} from "./repo/kpi-cod.js";
// T-051 pesanan individu "Beli sendiri" (F-27) + penyelesaian COD (konfirmasi tunai four-eyes K-60,
// gagal antar / penolakan). Penerbitan COD memanggil `cekKelayakanCodDalamTx` di dalam transaksi.
export {
  buatRepoPesananIndividu,
  GalatCodTerbit,
  type DataPromoIndividu,
  type HasilTerbitIndividu,
  type PerintahTerbitIndividu,
  type PesananIndividuRingkas,
  type RepoPesananIndividu,
  type SlotIndividu,
  type TujuanTerbaca,
} from "./repo/pesanan-individu.js";
export {
  buatRepoPenyelesaianCod,
  bolehBatalManualCod,
  PESAN_BATAL_MANUAL_SUDAH_KIRIM,
  type DetailPesananCodAdmin,
  type HasilTindakanCod,
  type KejadianAntarAdmin,
  type KonfirmasiTunaiAdmin,
  type PesananCodAdmin,
  type RepoPenyelesaianCod,
} from "./repo/cod-penyelesaian.js";
// T-063 pasca-terbit pesanan individu: jadwal ulang COD, barang kembali, selisih tunai, slot batal (IND-08).
export {
  batalkanPesananIndividuSlotDalamTx,
  buatRepoPascaKirim,
  type DetailPascaKirim,
  type HasilBatalSlotIndividu,
  type HasilPascaKirim,
  type JadwalUlangAdmin,
  type OpsiRepoPascaKirim,
  type PerluReturAdmin,
  type RepoPascaKirim,
  type SelisihTunaiAdmin,
  type SlotPascaKirim,
} from "./repo/pasca-kirim.js";
// T-052a alamat pembeli (daftar, tambah dalam zona, hapus lunak) untuk antar rumah / COD dari web.
export {
  buatRepoAlamat,
  type AlamatPembeli,
  type DataAlamatBaru,
  type HasilHapusAlamat,
  type HasilTambahAlamat,
  type RepoAlamat,
} from "./repo/alamat.js";
// T-071 pengaturan akun H-13 (W-05 cabut opt-in WA, N-10 pengingat ajak) + ringkasan aturan H-08 (SK-08 d).
export {
  angkaKonfigPositif,
  buatRepoPengaturanAkun,
  type PengaturanAkun,
  type RepoPengaturanAkun,
  type RingkasanAturanGrup,
  type UbahPengaturanAkun,
} from "./repo/pengaturan-akun.js";
// T-056: role database terpisah (opsional; migrator DDL vs aplikasi DML).
export {
  appMasihBisaTulisJurnal,
  siapkanPeran,
  sqlSiapkanPeran,
  PERAN_APP_BAWAAN,
  PERAN_MIGRATOR_BAWAAN,
  SKEMA_ANTREAN_BAWAAN,
  type OpsiPeran,
} from "./peran.js";
// T-072: job pembersihan harian (AL-04 alamat terhapus, W-06 penghitung gagal OTP per IP).
export {
  buatRepoPembersihan,
  BATCH_PEMBERSIHAN,
  RETENSI_ALAMAT_TERHAPUS_HARI,
  RETENSI_OTP_GAGAL_IP_HARI,
  type HasilPembersihanAlamat,
  type RepoPembersihan,
} from "./repo/pembersihan.js";
// T-069: use case katalog & checkout (dipakai API dan worker J-04 terbit otomatis).
export { LayananKatalog, type OpsiLayananKatalog } from "./layanan/katalog.js";
export {
  GalatKatalogCheckout,
  LayananCheckout,
  muatanSatuTujuan,
  ongkirDariMuatan,
  type HasilPratinjau,
  type OngkirGrup,
  type OpsiLayananCheckout,
} from "./layanan/checkout.js";
export { type HasilTerbitOtomatis } from "./layanan/checkout.js";
// T-069 J-04 terbit otomatis (K-39).
export {
  buatRepoTerbitOtomatis,
  kunciJobTerbitOtomatis,
  KUNCI_KONFIG_TERBIT_OTOMATIS,
  type HasilLease,
  type HasilPeringatanDb,
  type HasilPersiapanDb,
  type KandidatTerbitOtomatis,
  type KonfigTerbitOtomatis,
  type RepoTerbitOtomatis,
} from "./repo/terbit-otomatis.js";
