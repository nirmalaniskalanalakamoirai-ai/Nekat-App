// Teks UI checkout grup (T-033c, T-007 H-09). Satu tempat agar mudah diubah tanpa menyentuh logika.
import { rupiah } from "../tagihan/format";

export const T = {
  judul: "Checkout Belanja Bareng",
  kembaliKeGrup: "Kembali ke grup",
  grupTutup: (jam: string) => `Grup tutup ${jam} WIB`,
  hargaGrupBerlaku: "Harga Belanja Bareng berlaku",
  hargaSatuanBerlaku: "Harga satuan (syarat grup belum terpenuhi)",

  // Tujuan
  caraKirim: "Cara kirim",
  ambilDi: "Ambil sendiri di drop point",
  antarRumah: "Antar ke rumah",
  antarRumahSegera: "Segera hadir: alamat rumah belum bisa diisi dari aplikasi web.",
  // CU-03 (keputusan.md §17): antar ke rumah di checkout grup memakai alamat tersimpan (API alamat T-052a).
  antarRumahKet:
    "Ongkir dihitung dari jarak gudang ke titik rumahmu, dibagi rata dengan anggota yang diantar.",
  antarRumahTidakTersedia:
    "Antar ke rumah belum tersedia di zona ini. Pilih ambil sendiri di drop point.",
  pilihAlamatDulu: "Pilih atau tambah alamat antar dulu, lalu simpan.",
  zonaGrup: "zona grup ini",
  alamatGagalDimuat: "Alamat belum bisa dimuat. Coba lagi sebentar lagi.",
  dropPointPusat: "Drop point pusat zona",
  jamAmbil: (jam: string) => `Jam ambil ${jam}`,
  gantiTujuanCatatan: "Mengganti cara kirim membatalkan tanda Siap semua anggota.",
  tujuanTersimpan: "Cara kirim disimpan.",
  simpanTujuan: "Simpan cara kirim",
  menyimpanTujuan: "Menyimpan…",
  batalkanPerubahan: "Batalkan perubahan",
  tujuanBelumDisimpan: "Cara kirim yang kamu pilih belum disimpan.",
  simpanTujuanDulu: "Simpan cara kirim dulu sebelum lanjut.",
  konfirmasiTujuan: (n: number, saya: boolean) =>
    saya
      ? `Mengganti cara kirim membatalkan tanda Siap kamu dan ${String(n)} anggota lain. Lanjutkan?`
      : `Mengganti cara kirim membatalkan tanda Siap ${String(n)} anggota. Lanjutkan?`,
  konfirmasiTujuanSaya: "Mengganti cara kirim membatalkan tanda Siap kamu. Lanjutkan?",
  konfirmasiTujuanTanpaAngka: (saya: boolean) =>
    saya
      ? "Mengganti cara kirim membatalkan tanda Siap kamu dan anggota lain yang sudah Siap. Lanjutkan?"
      : "Mengganti cara kirim membatalkan tanda Siap anggota yang sudah Siap. Lanjutkan?",
  yaGantiTujuan: "Ya, ganti cara kirim",
  belumAdaDropPoint: "Pilih zonamu dulu supaya kami tahu tempat ambil barang terdekat.",
  pilihZona: "Pilih zona",

  // Barang & rincian
  barangKamu: "Barang kamu",
  qtyHarga: (qty: number, harga: number) => `${String(qty)} × ${rupiah(harga)}`,
  hargaGrup: "Harga Belanja Bareng",
  hargaGrosir: "Harga grosir",
  hargaSatuan: "Harga satuan",
  rincian: "Rincian biaya",
  subtotal: "Subtotal barang",
  diskon: "Diskon",
  biayaAdmin: "Biaya admin",
  ongkirPerkiraan: "Ongkir (perkiraan)",
  ongkirDropPoint: "Ongkir (ambil di drop point)",
  ongkirFinal: "Ongkir ditagih di tagihan final",
  gratisOngkir: "Gratis ongkir",
  ppnBebas: "Bebas PPN",
  ppnTermasuk: "Harga sudah termasuk PPN",
  totalKamu: "Total kamu",
  totalGrup: "Total semua anggota",
  totalPerkiraan: "Angka bisa berubah sampai tagihan terbit.",

  // Saldo
  pakaiSaldo: "Pakai Saldo NEKAT",
  saldoTersedia: (rp: number) => `${rupiah(rp)} tersedia`,
  saldoDipakai: "Saldo dipakai (perkiraan)",
  sisaBayar: "Sisa bayar (perkiraan)",
  saldoCatatan: "Saldo dipotong saat tagihan terbit, paling banyak sebesar tagihanmu.",

  // Anggota
  siapJudul: "Tandai Siap",
  siapPenjelasan:
    "Dengan menekan Siap, kamu setuju dengan total di atas. Host menerbitkan tagihan setelah semua anggota Siap.",
  tombolSiap: (rp: number) => `Siap · ${rupiah(rp)}`,
  sudahSiap: "Kamu sudah Siap",
  sudahSiapTotal: (rp: number) => `Total yang kamu setujui: ${rupiah(rp)}`,
  batalSiap: "Batal Siap",
  menungguHost: "Menunggu host menerbitkan tagihan.",
  tanpaBarang: "Kamu belum menambah barang di grup ini.",
  pilihTujuanDulu: "Pilih cara kirim barang dulu.",
  keGrup: "Lihat grup",

  // Host
  hanyaHost: "Hanya host yang bisa menerbitkan tagihan.",
  siapaBayar: "Siapa yang bayar?",
  bayarSendiri: "Tiap orang bayar sendiri",
  bayarSemua: (n: number) => `Saya bayar untuk semua (${String(n)} orang)`,
  rincianAnggota: "Tagihan per anggota",
  galatHost: "Rincian bayar semua belum bisa dimuat.",
  kamu: "(kamu)",
  selisihKeSaldo: "Selisih harga nanti masuk Saldo NEKAT kamu.",
  menungguSiap: (n: number) => `Menunggu ${String(n)} anggota menekan Siap.`,
  semuaSiap: "Semua anggota yang berbelanja sudah Siap.",
  totalBelumTersedia: "Total belum bisa dihitung. Muat ulang lalu coba lagi.",
  peringatanTerbit:
    "Setelah tagihan terbit, keranjang grup dikunci dan tiap tagihan harus dibayar sebelum batas waktunya. Yang belum bayar dikeluarkan dari grup.",
  terbitkan: "Terbitkan tagihan",
  terbitkanTotal: (rp: number) => `Terbitkan tagihan · ${rupiah(rp)}`,
  konfirmasiTerbitJudul: "Terbitkan tagihan sekarang?",
  konfirmasiTerbitTotal: (rp: number) => `Yang kamu bayar: ${rupiah(rp)}`,
  yaTerbitkan: "Ya, terbitkan",
  yaTerbitkanTotal: (rp: number) => `Ya, terbitkan · ${rupiah(rp)}`,
  batal: "Batal",
  memproses: "Memproses…",

  // 409 total berubah
  berubahJudul: "Total berubah",
  berubahIsi: (lama: number, baru: number | null) =>
    baru === null
      ? `Tadi kamu melihat ${rupiah(lama)}. Isi grup baru saja berubah; cek total terbaru di bawah.`
      : `Tadi kamu melihat ${rupiah(lama)}. Total terbaru ${rupiah(baru)}.`,
  setujuSiap: (rp: number) => `Setuju & Siap · ${rupiah(rp)}`,
  setujuTerbit: (rp: number) => `Setuju & terbitkan · ${rupiah(rp)}`,
  memuatTotal: "Memuat total terbaru…",

  // Setelah terbit
  tagihanTerbit: "Tagihan sudah terbit",
  bayarTagihan: (rp: number) => `Bayar ${rupiah(rp)}`,
  lihatTagihan: "Lihat tagihan",
  tagihanLunas: "Sudah lunas",
  dibayarHost: "Tagihanmu dibayar oleh host.",
  tanpaTagihan: "Tidak ada tagihan untukmu di grup ini.",
  gabungan: "Tagihan gabungan grup",

  // Keadaan
  memuat: "Memuat checkout…",
  tidakDitemukanJudul: "Checkout tidak ditemukan",
  tidakDitemukanIsi: "Grup tidak ditemukan atau kamu belum ikut grup ini.",
  keKatalog: "Ke katalog",
  belumMasukJudul: "Masuk dulu",
  belumMasukIsi: "Masuk dengan nomor WhatsApp untuk melihat checkout grupmu.",
  masuk: "Masuk",
  akunTidakAktifJudul: "Akun tidak aktif",
  belumTersediaJudul: "Checkout belum bisa dibuka",
  terlaluSeringJudul: "Terlalu banyak percobaan",
  galatJudul: "Checkout belum bisa dibuka",
  offline: "Gagal terhubung. Periksa sinyal lalu coba lagi.",
  cobaLagi: "Coba lagi",
  cobaLagiDalam: (d: number) => `Coba lagi dalam ${String(d)} detik.`,
  muatUlang: "Muat ulang",
  gagalTerhubung: "Gagal terhubung. Periksa sinyal lalu coba lagi.",
  sesiHabis: "Sesi kamu habis. Masuk lagi untuk lanjut.",
  csrf: "Permintaan ditolak. Muat ulang halaman lalu coba lagi.",
  zonaBerbeda: "Drop point ini di luar zona grup. Pilih drop point lain.",
  terlaluSering: "Terlalu banyak permintaan. Coba lagi sebentar lagi.",
  offlineAksi: "Sedang offline. Aksi checkout butuh sinyal.",

  // T-069 K-11 / CO-01: grup diperkirakan tidak memenuhi syarat sampai batas terbit.
  pilihanGagalJudul: "Grup belum memenuhi syarat",
  pilihanGagalIsi: (jam: string) =>
    `Bila sampai pukul ${jam} WIB anggota yang siap bayar masih kurang, pilih: lanjut dengan harga satuan, atau batalkan pesananmu. Tanpa pilihan, pesanan dibatalkan.`,
  pilihanLanjut: "Lanjut dengan harga satuan",
  pilihanBatal: "Batalkan pesananku",
  pilihanLanjutTersimpan: "Pilihanmu: lanjut dengan harga satuan bila grup tidak memenuhi syarat.",
  pilihanBatalTersimpan: "Pilihanmu: batalkan pesanan bila grup tidak memenuhi syarat.",
  // T-069 N-06: host juga bisa Siap agar ikut tagihan terbit otomatis (host berbarang yang belum Siap dikeluarkan).
  hostSiapJudul: "Bila tagihan tidak sempat kamu terbitkan",
  hostSiapIsi:
    "Tagihan terbit otomatis saat batas waktu. Tekan Siap agar pesananmu ikut; host yang punya barang tetapi belum Siap dikeluarkan dan peran host pindah.",
  hostSiapTombol: (rp: number) => `Saya Siap · ${rupiah(rp)}`,
  pilihanPerkiraan: (rp: string) =>
    `Perkiraan tagihanmu dengan harga satuan: ${rp}. Ini perkiraan; nominal akhir bisa berubah karena harga, ongkir, dan isi keranjang dihitung ulang saat tagihan terbit.`,
  pilihanCatatan:
    "Pilihan ini hanya dipakai bila grup tidak memenuhi syarat. Bila syarat terpenuhi, pesananmu ikut harga Belanja Bareng setelah kamu menekan Siap.",
} as const;
