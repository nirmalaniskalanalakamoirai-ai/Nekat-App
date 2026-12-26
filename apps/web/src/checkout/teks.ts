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
  dropPointPusat: "Drop point pusat zona",
  jamAmbil: (jam: string) => `Jam ambil ${jam}`,
  gantiTujuanCatatan: "Mengganti tempat ambil membatalkan tanda Siap semua anggota.",
  tujuanTersimpan: "Tempat ambil disimpan.",
  simpanTujuan: "Simpan tempat ambil",
  menyimpanTujuan: "Menyimpan…",
  batalkanPerubahan: "Batalkan perubahan",
  tujuanBelumDisimpan: "Tempat ambil yang kamu pilih belum disimpan.",
  simpanTujuanDulu: "Simpan tempat ambil dulu sebelum lanjut.",
  konfirmasiTujuan: (n: number, saya: boolean) =>
    saya
      ? `Mengganti tempat ambil membatalkan tanda Siap kamu dan ${String(n)} anggota lain. Lanjutkan?`
      : `Mengganti tempat ambil membatalkan tanda Siap ${String(n)} anggota. Lanjutkan?`,
  konfirmasiTujuanSaya: "Mengganti tempat ambil membatalkan tanda Siap kamu. Lanjutkan?",
  konfirmasiTujuanTanpaAngka: (saya: boolean) =>
    saya
      ? "Mengganti tempat ambil membatalkan tanda Siap kamu dan anggota lain yang sudah Siap. Lanjutkan?"
      : "Mengganti tempat ambil membatalkan tanda Siap anggota yang sudah Siap. Lanjutkan?",
  yaGantiTujuan: "Ya, ganti tempat ambil",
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
  // T-069 (K-39, WA-06b): batas terbit tagihan (cut-off − TTL).
  menungguHostBatas: (jam: string) =>
    `Menunggu host menerbitkan tagihan. Bila belum terbit sampai ${jam} WIB, tagihan terbit otomatis pada jam itu.`,
  tanpaBarang: "Kamu belum menambah barang di grup ini.",
  pilihTujuanDulu: "Pilih tempat ambil barang dulu.",
  keGrup: "Lihat grup",

  // Host
  hanyaHost: "Hanya host yang bisa menerbitkan tagihan.",
  // T-069 (N-06, WA-06b/WA-06c): host juga menandai Siap untuk pesanannya sendiri.
  siapHostJudul: "Pesananmu sendiri",
  siapHostBelum: (jam: string | null) =>
    jam === null
      ? "Tandai Siap supaya pesananmu tetap ikut bila tagihan terbit otomatis. Bila kamu belum Siap dan belum menerbitkan tagihan sampai batas waktu, pesananmu dikeluarkan dari grup."
      : `Tandai Siap supaya pesananmu tetap ikut bila tagihan terbit otomatis pukul ${jam} WIB. Bila sampai jam itu kamu belum Siap dan belum menerbitkan tagihan, pesananmu dikeluarkan dari grup.`,
  siapHostSudah: (jam: string | null) =>
    jam === null
      ? "Kamu sudah Siap. Bila tagihan belum kamu terbitkan sampai batas waktu, tagihan terbit otomatis."
      : `Kamu sudah Siap. Terbitkan tagihan sebelum ${jam} WIB. Bila belum, tagihan terbit otomatis pada jam itu.`,
  tombolSiapHost: (rp: number) => `Tandai Siap · ${rupiah(rp)}`,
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
} as const;
