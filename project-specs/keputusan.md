# Keputusan bisnis (ditetapkan pemilik, 10 Nov 2026)

Agen WAJIB mengikuti keputusan ini. Perubahan hanya oleh manusia.

## 1. Model pendapatan — DIPUTUSKAN
Closed ecosystem: hanya NEKAT yang menjual. Tidak ada penjual luar, komisi, atau listing fee.

## 2. Pembayaran & COD — DIPUTUSKAN
- Default: **bayar di muka** (Xendit).
- COD hanya untuk pengguna yang **lolos evaluasi KPI mingguan 3 minggu berturut-turut**.
- Batas COD: **maksimal Rp500.000 per pesanan**.
- Evaluasi otomatis setiap minggu; gagal 1 minggu → status COD dicabut dan hitungan 3 minggu mulai lagi.
- KPI usulan (nilai bisa diubah admin, belum final):
  - minimal 2 pesanan selesai per minggu,
  - tingkat sukses pesanan ≥ 95%,
  - 0 penolakan barang saat diantar,
  - 0 pembatalan setelah barang dikirim.
- Admin bisa mencabut COD manual dengan alasan tercatat.

## 3. Group order — DIPUTUSKAN
- Grup baru **terbuka** jika minimal **3 akun berbeda** ikut. Di bawah 3 akun, harga grup tidak berlaku.
- Setiap grup punya **link unik** (contoh: `nekat.id/g/AB12CD`).
- Klik link: jika aplikasi terpasang → langsung buka halaman grup; jika belum → halaman install, lalu setelah install kembali otomatis ke grup yang sama (deferred deep link). Untuk PWA: buka halaman grup di browser + ajakan "Tambah ke layar utama".
- Akun dihitung unik per nomor HP terverifikasi OTP (cegah satu orang banyak akun).
- Pengguna wajib menyetujui S&K dan Kebijakan Privasi sebelum bergabung (lihat `docs/legal/`).

## 4. Ongkir & diskon — DIPUTUSKAN (dibuat sebagai opsi yang diatur admin)
Semua angka diatur admin di panel, tidak di-hardcode. Opsi:
- **Kirim ke rumah**: ongkir = tarif dasar armada + (berat kg × tarif/kg) + (jarak km × tarif/km).
- **Armada**: motor / tossa / pickup, masing-masing punya kapasitas kg, tarif dasar, tarif per km; sistem memilih armada terkecil yang cukup.
- **Ambil di drop point**: ongkir ke rumah 0; pesanan yang dikumpulkan di drop point dihitung sebagai **pesanan tingkat Mitra** (harga mengikuti level Mitra bila total memenuhi syarat).
- **Gratis ongkir**: aturan opsional (minimal belanja, zona, periode, level member).
- **Diskon**: aturan opsional (% atau nominal, per produk/kategori/level/periode, kuota).
- Pagar: diskon + gratis ongkir tidak boleh membuat harga akhir di bawah harga modal; sistem menolak dan memberi peringatan.

## 5. Zona pilot — DIPUTUSKAN
- Radius **2–3 km, skala kelurahan, dari drop point**.
- Gudang/toko pusat: https://maps.app.goo.gl/ndmvgK8wARYJbabZ7 (koordinat diisi Joseph di `config/lokasi.json`; link tidak bisa dibuka otomatis).

## 6. Margin & harga — KOSONG, DIISI PEMILIK
Agen TIDAK BOLEH mengisi persentase margin atau harga produk. Sediakan field kosong di panel admin & import CSV. Produk tanpa harga tidak boleh tayang.

## 7. Rokok & bir — DIPUTUSKAN
Tidak dijual di Fase 1. Masuk paling cepat Fase 3 setelah verifikasi umur (KTP, 21+) dan izin beres. Dilarang jual rokok per batang (PP 28/2024 Pasal 434).

## 8. Integrasi dengan Gudang — DIPUTUSKAN
NEKAT berdiri sendiri (repo & database sendiri) dan menyediakan **modul integrasi** ke sistem Gudang (Gudang-Repo):
- Interface `InventorySource` dengan dua implementasi: `LocalInventory` (default) dan `GudangApiInventory`.
- Data yang disinkron: SKU, stok tersedia, harga modal; arah balik: pesanan terkonfirmasi → permintaan picking ke Gudang.
- Integrasi bisa dinyalakan/dimatikan lewat konfigurasi.

## 9. Payment gateway — DIPUTUSKAN
**Xendit**: QRIS, Virtual Account, e-wallet. Webhook untuk status bayar, refund/selisih harga masuk saldo pengguna.

## 10. Tech stack (ADR-0001) — DIPUTUSKAN 11 Nov 2026
- **H1:** stack inti **TypeScript/Node.js + Fastify + PostgreSQL + React PWA** (Opsi A di `docs/adr/0001-tech-stack.md`), sesuai rekomendasi agen. Laravel tidak dipakai.
- **H10:** ADR-0001 **diterima**; PR #1 di-merge 11 Nov 2026. Task kode yang tergantung T-001 boleh dikerjakan.
- Butir H5, H11–H13 tetap terbuka (default sementara di ADR §9 berlaku sampai diputuskan). H2–H4, H6–H9, H14, H15 diputuskan 12 Nov (lihat §11).

## 11. Jawaban issue keputusan — DIPUTUSKAN 12 Nov 2026
Sumber: komentar di issue #5 (Randy), #6 (Efan), #7 (Joseph). Tim memakai satu akun GitHub bersama; pemilik mengonfirmasi 12 Nov bahwa jawaban dari akun itu sah sebagai jawaban masing-masing pemilik. Riwayat di `keputusan-terbuka.md`.

**Group order & pembayaran**
- **F-01:** grup dilunasi di awal memakai Virtual Account atau QRIS. **P-04:** masuk/membuat grup tanpa bayar. (Batas pelunasan: lihat F-29.)
- **F-02:** grup gagal (<3 akun) → harga satuan, dan pesanan tidak bisa diproses/terkunci.
- **F-06:** tidak ada batas kuantitas per akun; 1 grup minimal 3 akun dengan minimum pembelian Rp100.000 (per akun/per grup dibuka sebagai F-30).
- **F-08:** harga modal di-snapshot saat grup dibuka.
- **F-09:** stok parsial mengikuti default dokumen T-002 §12.
- **F-11:** keterlambatan bayar memakai `paid_at` dari Xendit; waktu webhook tetap disimpan.
- **F-12:** drop point & antar rumah dalam satu grup.
- **F-20:** ketersediaan barang dicek dulu di gudang/toko cabang penerima pesanan sebelum pesanan diterima/diproses; ongkir berlaku setelah terkunci; dibayar di muka.
- **F-26:** batas bayar (TTL invoice) 60 menit.
- **F-29:** ikut/buat grup tanpa bayar; batas pelunasan 60 menit; bila belum lunas, **seluruh grup** dibatalkan (bukan hanya akun yang belum lunas) dan tercatat di riwayat sebagai "batal" (dikonfirmasi pemilik 12 Nov malam).
- **G-05:** biaya admin flat (Rupiah) per pesanan; nilai dikosongkan, diinput admin nanti.
- **G-01:** grup **per keranjang**, bisa campur produk (bukan satu grup per produk).
- **G-03:** selisih harga/refund masuk ke **loyalty point senilai Rupiah**; loyalty point menjadi salah satu opsi pembayaran di checkout dan bisa dikombinasikan dengan metode lain (nominal dipotong poin, sisanya dilunasi metode lain). Rincian (sama dengan saldo ledger? akun penerima saat host bayar semua? masa berlaku? pencairan?) dibuka sebagai G-06.

**Harga** (agen tetap tidak mengisi angka harga/margin)
- **#1:** data produk diserahkan Efan sebagai 3 file CSV (issue #6) untuk import (T-038).
- **P-01:** margin per produk dalam persen (tidak sama tiap produk); admin bisa input persen **atau** harga jual rupiah secara manual.
- **H6 / P-02:** tidak ada pembulatan rupiah.
- **P-03 / F-04:** price level berdasarkan satuan kuantitas: 1 pcs, 3 pcs, lusin, dus, koli; tiap produk memilih satuan yang tersedia. Minimum kuantitas Mitra berbeda per barang.
- **P-05:** tingkatan harga paling bawah bernama **"grosir"**; syarat kuantitasnya diatur per produk.
- **P-22:** pagar KETAT saja (individu ≥ Mitra ≥ Franchise), tanpa pemeriksaan per tier.
- **P-25:** modal boleh ditimpa dari panel/CSV saat mode Gudang.
- **P-28:** info harga Mitra drop point hanya di checkout (kartu = detail).

**Teknis & operasional**
- **#3 koordinat** dan **#6 domain:** diisi setelah aplikasi jadi (tetap dari konfigurasi).
- **#4 tarif ongkir:** akan diintegrasikan dengan aplikasi eksternal.
- **H2:** gateway WhatsApp jalur resmi Meta (Cloud API/BSP resmi).
- **H3:** 1 VPS + PostgreSQL terkelola.
- **H4:** n8n hanya di tepi (tanpa PII), host terpisah dari DB production.
- **H7:** semua akun atas nama badan usaha, min. 2 admin dengan 2FA.
- **H8:** error tracking SaaS dengan penyamaran data pribadi.
- **H9:** login admin **tidak hanya OTP WA**: wajib faktor kedua, yaitu TOTP (aplikasi authenticator) sesuai rekomendasi ADR-0001 §9. Mengganti jawaban awal "cukup OTP WA" (dikonfirmasi pemilik 12 Nov malam, setelah temuan keamanan K-04).
- **H14:** API Gudang tidak bisa dihubungi → tahan checkout. **P-10:** batas usia data modal 15 menit.
- **H15:** Node 22 sekarang; bump ke Active LTS di T-045 sebelum pilot.

## 12. Jawaban issue keputusan — DIPUTUSKAN 13 Nov 2026
Sumber: komentar issue #5, #6, #7 tanggal 13 Nov. Riwayat di `keputusan-terbuka.md`.

**Group order & pembayaran**
- **F-30:** minimum Rp100.000 dihitung dari **total grup**.
- **K-07:** batas pelunasan 60 menit (F-29) dihitung **sejak invoice diterbitkan**.
- **K-09:** dalam pesanan grup, setiap barang langsung mendapat **harga termurah dari tingkatan harga** meskipun hanya 1 pcs per jenis, dengan syarat minimum Rp100.000 total belanja grup. (Arti "termurah": K-14 di bawah.)
- **K-10:** ongkir ditagih di **invoice setelah final** (bukan di invoice awal).
- **K-06:** biaya admin flat (G-05) **per akun per grup** (mengganti kata "per pesanan" di §11).
- **G-06:** loyalty point (G-03) = **saldo ledger yang sama**, 1 poin = Rp1, tanpa pembulatan; bila host bayar semua, poin masuk ke **akun host/pembayar**; **tanpa masa berlaku**; **bisa dicairkan** ke rekening bank, virtual account, atau e-wallet (ShopeePay, GoPay, DANA, dsb.). Tinjauan hukum (H5, aturan uang elektronik BI) tetap disarankan sebelum pencairan dibuka.
- **G-04:** PPN: tarif & DPP dari konfigurasi (tidak di-hardcode), flag "bebas PPN" per produk, harga tampil sudah termasuk PPN, rincian PPN di checkout/nota.

**Harga** (agen tetap tidak mengisi angka harga/margin)
- **K-01:** modal diinput manual **per satuan jual**; modal pecahan → SKU tidak tayang + antrean "perlu ditinjau", tanpa pembulatan.
- **K-02:** penurunan modal dari Gudang hanya dicatat di log admin (tanpa ambang tahan).
- **K-03:** timpaan modal (P-25) berlaku sampai dicabut admin; ada kolom tanggal kedaluwarsa opsional, dan saat tanggal itu tercapai sistem mengirim pemberitahuan otomatis untuk barang tersebut beserta catatannya.
- **K-05:** rumus ongkir §4 tetap; angka tarif dari adapter aplikasi eksternal.
- **K-08:** tingkat "grosir" (P-05) = level **Mitra Grosir**; pagar individu ≥ Mitra Grosir ≥ Franchise.
- **P-06:** margin Mitra tidak wajib agar produk tayang.
- **P-07:** promo dibatasi dengan **batas bawah margin 5%** (basis 5%: K-16 di bawah).
- **P-08:** harga di-snapshot **ketika sudah jadi invoice**; bila stok habis invoice dibatalkan; barang yang hanya di keranjang tidak memotong stok. (Menggantikan F-08: K-15 di bawah.)

**Tambahan 13 Nov siang** (issue #5, #6)
- **G-07:** Fase 1 **tiap akun bayar sendiri**; saat invoice tersedia **pilihan host yang membayar**. (Syarat 3 akun bila host bayar: K-17, terbuka.)
- **K-12:** akun yang tidak melunasi dalam 60 menit **dikeluarkan otomatis** dari grup; grup **batal bila akun lunas < 3** (memperhalus F-29 "seluruh grup batal").
- **K-13:** **satu ledger**, loyalty point = saldo (istilah §9 "saldo" dan G-03 "loyalty point" adalah hal yang sama).
- **K-14:** harga grup individu **= harga Mitra Grosir** (harga grosir tanpa MOQ); pagar "individu ≥ Mitra Grosir" terpenuhi dengan sama. (Grup < Rp100.000: K-18, terbuka.)
- **K-15:** harga & modal di-snapshot **saat invoice** (menggantikan F-08 "saat grup dibuka").
- **K-16:** batas bawah 5% dihitung **dari modal** (harga setelah promo ≥ modal × 1,05), berlaku untuk promo & gratis ongkir; angka 5% disimpan di konfigurasi.

## 13. Jawaban issue keputusan — DIPUTUSKAN 14 Nov 2026
Sumber: komentar issue #5 & #6 (14 Nov malam). Status juga di `keputusan-terbuka.md`.
- **K-17:** grup tetap wajib **minimal 3 akun berbeda yang menambah barang**; host hanya memilih cara bayar. Bila host membayar seluruhnya → invoice **langsung disatukan** dan QR code dikirim ke host.
- **K-18:** grup dengan total < Rp100.000 memakai **harga satuan**; aplikasi tetap menyarankan mencari grup dan menampilkan **perbandingan harga grup vs sendiri**.
- **P-09 / P-26:** modal saat cut-off melewati harga dibayar, atau nilai bersih setelah promo & subsidi ongkir < modal → grup **DITAHAN** untuk keputusan admin; tidak pernah jual di bawah modal.
- **P-11:** sel CSV kosong pada produk lama = nilai tersimpan **tidak berubah** (tafsiran agen; soal produk stok habis → K-20, terbuka).
- **P-12:** pembulatan & tarif ongkir mengikuti aplikasi eksternal (#4, K-05); engine harga hanya menerima ongkir jadi.
- **P-13:** minimal belanja gratis ongkir dihitung **sesudah diskon**.
- **P-15:** diskon **tidak menumpuk**; diskon dihitung secara keseluruhan (arti persis: K-21, terbuka); tanpa pembulatan (H6).
- **P-16:** **margin 0 tidak diizinkan**; bila perlu, kekurangan dimasukkan sebagai biaya admin.
- **P-23:** kredit selisih di cut-off **dibatasi** agar bersih ≥ modal, dengan keterangan sebagai biaya admin.
- **P-27:** bila gratis ongkir gagal pagar modal, pesanan **tidak langsung dibatalkan**: tampilkan "tidak memenuhi syarat", alasannya, dan rekomendasi jalan keluar agar pembeli bisa meneruskan pesanan grup.
- Catatan (bukan jawaban P-21): barang ber-rating usia tidak boleh masuk grup dengan akun yang tidak memenuhi syarat — relevan Fase 3.

## 14. Jawaban issue keputusan — DIPUTUSKAN 16–19 Nov 2026

Sumber: komentar manusia di issue #5 (Randy), #6 (Efan), #7 (Joseph) 16–19 Nov; dicatat di `keputusan-terbuka.md` 19 Nov. Bila satu ID dijawab dua kali, dipakai jawaban terakhir.

**Alur grup & tagihan**
- **K-22:** host menekan **"Terbitkan tagihan"** bila semua anggota memenuhi syarat dan sudah menekan **"Siap"** di keranjangnya; setelah tagihan terbit **tidak bisa** tambah anggota atau barang. (Bila host/anggota tidak aktif → K-39, terbuka.)
- **F-05:** gabung lewat link undangan host → pilih pesanan; tagihan terbit bila ≥3 akun, tiap akun ≥1 barang, dan minimum qty atau total ≥ Rp100.000; tagihan sudah harga final termasuk biaya lain. Grup wajib bayar lewat aplikasi. Pesanan diproses bila semua akun lunas (bayar sendiri) atau host lunas (host bayar semua).
- **K-31:** COD **tidak** berlaku di pesanan grup; COD hanya pesanan retail/individu sesuai syarat keputusan #2.
- **2:** nilai KPI COD final = usulan di §2.
- **K-36:** tagihan grup hanya **QRIS/VA**; e-wallet menyusul bila kerja sama memungkinkan.
- **K-37:** host bayar semua → tagihan digabung (total semua anggota), batas waktu ikut tagihan paling awal.
- **K-25** (menggantikan K-10): ongkir **masuk satu tagihan** bersama barang saat tagihan terbit; pembeli memilih diantar atau ambil di drop point dengan perbandingan harga; host bayar semua → satu ongkir, bayar sendiri → ongkir dibagi rata.
- **K-26:** biaya admin flat per akun peserta, masuk tagihan barang, kembali ke saldo bila grup batal; yang ditampilkan hanya **total** biaya admin.
- **K-23:** minimum Rp100.000 = jumlah harga grup termasuk PPN, sebelum diskon, tanpa biaya admin & ongkir.
- **K-24:** akun tak lunas dikeluarkan, sisa ≥3 akun tapi total < Rp100.000 → harga grup yang sudah dibayar tetap berlaku tanpa tagihan tambahan, asal ≥ modal.
- **F-07:** **tidak bisa batal setelah bayar** (pesanan sudah diproses). Bertentangan dengan jawaban K-30 → **K-40 terbuka**; S&K §7.1 menunggu K-40.
- **K-11:** grup gagal → pengguna memilih; default = pesanan dibatalkan; yang sudah bayar → dana ke loyalty point/saldo, yang belum bayar → hanya dibatalkan.
- **K-33:** host keluar sebelum tagihan terbit → peran host pindah ke anggota yang masuk grup paling awal setelah host.
- **K-32:** anggota tidak melihat isi barang anggota lain; host melihat rincian (nama samaran, tanpa alamat/HP) hanya saat memilih bayar semua.
- **F-03:** semua refund & selisih masuk saldo (= loyalty point, K-13).

**Harga & stok**
- **P-19:** pembeli hanya bisa bayar setelah harga final; tagihan = harga final + biaya + ongkir; perubahan harga saat tagihan terbit tidak memengaruhi tagihan itu; pembeli **tidak pernah ditagih tambahan** (selisih ditanggung NEKAT selama ≥ modal + ongkir).
- **K-28:** tanpa pembulatan: harga pecahan dari margin % → tidak tayang + "perlu ditinjau"; potongan diskon pecahan dibuang; rincian PPN ikut konsultan pajak; cek modal memakai harga tanpa PPN.
- **K-21:** satu diskon atas total belanja; dibagi ke tiap barang hanya untuk cek modal.
- **P-20:** subsidi gratis ongkir dibagi ke baris menurut **harga barang**.
- **P-21:** tier grup boleh dipilih per produk oleh admin; **harga satuan wajib**.
- **P-14:** pagar harga antar kemasan (dus vs pcs) **perlu**.
- **K-27:** satuan jual tanpa harga Mitra Grosir → di grup memakai harga satuan, ditandai di panel admin.
- **K-38:** kartu & detail menampilkan "Harga Belanja Bareng"; kata "Mitra" & info drop point hanya di checkout.
- **K-20:** produk stok habis tetap tampil dengan label "Stok habis, segera distok", tombol beli nonaktif, tidak bisa masuk keranjang/grup.
- **K-29:** stok habis setelah tagihan terbit → hanya baris barang itu dibatalkan, nilainya ke saldo, notifikasi ke admin untuk stok ulang.

**Saldo, akun, hukum, operasional**
- **K-34:** pencairan saldo: OTP ulang, tujuan atas nama pemilik akun, jeda setelah tujuan baru/ganti HP, saldo baru ditahan, limit harian; angka diisi pemilik. **H5:** fitur pencairan dibuka setelah pendapat hukum (uang elektronik BI).
- **K-35:** hapus akun → saldo wajib dicairkan dulu; hash nomor HP disimpan, masa simpan ditetapkan hukum.
- **H13:** Fase 1 daftar antar per slot dibagikan admin, tanpa akun kurir; akun kurir nanti lewat integrasi pihak ketiga.
- **H11:** deferred deep link iOS ditunda ke Fase 5. **G-02:** daftar grup/tetangga tersimpan → Fase 2.
- **K-19:** untuk saat ini **tanpa server staging**; preview dibuat di Claude dulu; penyedia server menyusul.

## 15. Jawaban issue keputusan — DIPUTUSKAN 19–26 Nov 2026

Sumber: issue #5 (Randy), #6 (Efan), #7 (Joseph); riwayat di `keputusan-terbuka.md`. Bila ada dua jawaban, dipakai yang terakhir. "Rekomendasi" = DEFAULT/rekomendasi yang tertulis di `docs/flow/group-order.md` §12, `docs/spec/engine-harga.md` §11, atau `docs/spec/T-007-ux-halaman.md` §9.

**Group order & pembatalan**
- **K-40** (menggantikan K-30): ikut F-07 — **tidak bisa batal setelah bayar**; dana kembali ke saldo hanya bila grup batal / stok habis. S&K §7.1 disesuaikan.
- **K-39:** host tidak menerbitkan tagihan → anggota yang belum "Siap" 60 menit sebelum grup tutup dikeluarkan otomatis, dengan **peringatan 5 menit** sebelumnya; syarat terpenuhi → tagihan terbit otomatis, tidak → grup batal (K-11).
- **K-45:** grup batal setelah sebagian lunas → tagihan LUNAS tetap LUNAS (bukti bayar); dana kembali lewat ledger REFUND.
- **F-10:** dana akun curang ditahan; barang tetap dikirim.
- **F-13:** grup DITAHAN sampai sebelum picking slot → BATAL + refund ke saldo.
- **F-14:** grup per keranjang campur produk (G-01). **F-16:** boleh ikut produk yang sama di slot berbeda.
- **F-15:** istilah resmi grup ≥3 akun = **"terbuka"**; S&K §4.2 diselaraskan.
- **F-17, F-19, F-22, F-24:** ikut rekomendasi (pengingat WA, pengguna zona lain, atribusi pengundang, keluhan barang).
- **F-18:** daftar tunggu WhatsApp untuk pengguna di luar zona.
- **F-21:** slot dibatalkan operasional setelah harga dikunci → admin memindahkan slot, harga tetap, anggota boleh minta batal → saldo pembayar.
- **F-23:** S&K/Kebijakan Privasi berubah → persetujuan ulang wajib sebelum gabung berikutnya.
- **F-25:** ganti alamat setelah tagihan terbit tidak bisa; dalam zona sama sebelum checkout boleh.
- **F-27:** ada jalur "Beli sendiri" di luar grup (harga satuan).
- **F-28:** barang yang sudah dikirim ke drop point dan pesanan berstatus selesai dianggap berhasil diterima.

**Harga**
- **K-41:** margin minimum 5% tidak berlaku untuk harga dasar; cukup harga > modal.
- **K-42:** pagar dilanggar → **tahan kedua harga** dan laporkan ke admin.
- **P-17:** harga coret = harga satuan riil. **P-18:** batas COD dibandingkan dengan total sebelum saldo.
- **K-46:** tarif & DPP PPN diisi Efan/konsultan pajak lewat panel admin (T-037) sebelum pilot; sampai itu hanya produk bebas PPN yang tayang.

**Produk, data, hukum**
- **P-24:** kategori terlarang Fase 1 = semua tembakau/nikotin & alkohol.
- **H12:** data disimpan di region Indonesia. **K-43:** log & error tracking SaaS luar negeri boleh dengan penyamaran data pribadi aktif; data transaksi & data pribadi tetap di region Indonesia.
- **#5:** data badan usaha & [kurung siku] di `docs/legal/` dibiarkan kosong dulu, diisi kemudian.

Masih terbuka: **K-44** (sisa pembagian ongkir) — dialihkan dari Efan ke Randy (issue #5).

## 16. Butir Efan & Joseph disetujui sesuai default — DIPUTUSKAN 21 Des 2026

Sumber: instruksi pemilik proyek di chat (21 Des 2026). Efan sudah keluar dari tim; keputusan Efan sebelumnya tetap berlaku. Semua butir terbuka milik Joseph (85), Efan (36), dan Efan + Joseph (15), plus SK-08 (a)(b), disetujui **sesuai DEFAULT/rekomendasi** yang tertulis di baris masing-masing di `keputusan-terbuka.md` (teks lengkap ada di sana dan di dokumen sumber tiap section). Bila baris menyebut DEFAULT dan rekomendasi berbeda, yang berlaku DEFAULT; rekomendasi lanjutan tetap usulan backlog.

**Angka bisnis tidak diisi agen.** Butir yang nilainya diisi pemilik tetap kosong dan **gagal tertutup sampai diisi pemilik lewat panel/konfigurasi**: β promo (`promo.batas_bawah_bp`, DS-06), `invoice.ttl_menit` (TT-02), `pembayaran.tenggang_detik` (TT-01), tarif ongkir armada (ONG-01: kosong → antar rumah tidak tersedia), tarif & DPP PPN (CK-06, AH-07: kosong → hanya produk bebas PPN tayang), batas koreksi saldo `saldo.koreksi_maks_rp` (L-05: rute koreksi tidak dibuka), ambang four-eyes COD (K-60).

**Pembayaran & COD** (K-50, K-51, K-55, K-57, K-58, K-59, K-60, X-01, X-02, X-04, X-05, X-06, WH-01–WH-04, TT-01, TT-02, TT-05–TT-08)
- Biaya transaksi Xendit ditanggung NEKAT di Fase 1 (K-51); ongkir COD gagal tidak ditagih di Fase 1 (K-55); COD hanya antar rumah (K-59).
- Uang masuk tanpa pasangan tidak pernah otomatis LUNAS; admin tinjau (K-58). Sisa bayar < minimum kanal → pemakaian saldo dikurangi otomatis (K-50).
- Kanal VA bawaan BNI/BRI/MANDIRI/PERMATA, final ikut kanal aktif (X-04); rate limit, webhook, secret store, dan job TTL seperti tertulis.

**Ongkir, slot, operasional** (O-01, O-02, O-05, O-06, O-07, O-12, Z-01, Z-02, U-06, ONG-01–ONG-03, ONG-05–ONG-09, CK-02, CK-09, CU-01, AG-04, AG-11, PK-05, PK-06, PK-10)
- Pecahan ongkir < Rp1 dibuang (pembeli diuntungkan) (O-01); jarak dari gudang penerima zona, garis lurus sampai adapter eksternal tersambung (O-02, ONG-02).
- O-05 tafsiran (a): harga Mitra di drop point hanya lewat syarat grup; flag `hargaMitraDropPoint` tetap mati (ONG-07).
- Ongkir tetap setelah alokasi parsial, tanpa tagihan tambahan (O-07); drop point selalu ikut gudang zona (Z-02); kapasitas armada berat saja di Fase 1 (O-06).
- Daftar antar diunduh/dicetak dari panel ber-TOTP, setiap unduhan dicatat (O-12).

**Harga, promo, panel, impor** (U-01, U-09, IG-06, A-02, DS-01, DS-02, DS-04–DS-10, AH-01–AH-04, AH-06–AH-12, IC-01–IC-04, IC-06–IC-09)
- Pagar harga juga di DB (AH-01); harga ≤ modal dan pelanggaran urutan level ditolak di semua level termasuk yang belum aktif (AH-02, AH-03); persen menghasilkan pecahan ditolak di panel & impor (AH-04, IC-07).
- Chip promo kartu = label saja + "s.d. tanggal", tanpa nominal (U-09, DS-04); diskon & gratis ongkir boleh berdampingan, antar-diskon tetap satu (DS-01).
- Modal Gudang menimpa modal manual; tanpa modal valid → produk tidak tayang (IG-06). Data master: nama/kategori/deskripsi milik NEKAT, kode SKU/satuan/status milik Gudang (A-02).
- Impor CSV: satu transaksi, SAVEPOINT per produk (IC-01); sel formula ditolak (IC-02); satu galat → seluruh baris produk itu tidak diterapkan (IC-03); tanpa salin harga otomatis (AH-11).

**Grup, cut-off, checkout, picking** (CO-02, CO-06–CO-08, CO-11, GR-03, GR-05, LG-01, LG-03, LG-05, KP-04, DP-06, C-02, CK-01, CK-04, CK-05, CK-07, CK-13, CU-02, CU-08, AG-05, AG-07, AG-12, AG-13, PK-01, PK-07, PK-12, U-04)
- Cut-off konservatif: lebih baik refund daripada menjual stok ganda (CO-06); grup → DIPROSES saat permintaan picking diterima Gudang (PK-01).
- "Ikut grup" web dengan drop point pusat zona sebagai bawaan (LG-01, CK-01); atribusi install Android lewat Play Install Referrer saja (LG-05).

**Platform, keamanan, notifikasi** (A-01, A-03, A-05, IG-01, IG-03–IG-05, IG-07, IG-08, L-01, L-03–L-05, N-03, N-08, N-09, N-11, N-12, W-02, W-04, W-07, AD-01, C16-03, SP-03, SP-05–SP-08)
- Login admin kata sandi + TOTP (A-01); sesi & penguncian admin seperti tertulis, dapat diubah lewat env (A-05).
- WhatsApp Meta sebagai pemroses dengan isi minimal, disebut di Kebijakan Privasi (N-03); notifikasi ringkasan tanpa angka uang (N-11); retensi status kirim & payload terredaksi seperti tertulis (N-12).
- SALDO_BALIK ke akun beku tetap dikredit, debit tetap terblokir (L-01).

**Tindakan manusia yang tetap ada (bukan keputusan, milik Joseph):** cek VA di sandbox Xendit (X-01), uji & persetujuan template WhatsApp di Meta (N-03, W-04, AG-13), server staging (K-19/T-045), merge PR.

**Masih terbuka untuk Randy:** semua butir yang melibatkan Randy (dirangkum di issue #5); SK-08 (c)(d). Butir Efan/Joseph di PR yang belum di-merge (mis. LH-* di T-041) otomatis disetujui sesuai default saat PR itu di-merge.

## 17. Butir Randy & Joseph disetujui sementara sesuai rekomendasi — DIPUTUSKAN 24 Des 2026 (sementara, dapat diubah)

Sumber: instruksi pemilik proyek di chat (24 Des 2026): "jika bisa dilakukan tanpa keputusan Randy lanjutkan saja dengan memakai rekomendasimu, nanti ketika memang tidak sesuai dengan keputusan dikemudian hari baru kita ganti dan sesuaikan" dan "sama halnya dengan keputusan Joseph". Semua 134 butir yang masih terbuka di `keputusan-terbuka.md` (Randy 132 termasuk LH-03 & SK-08 (c)(d), Randy + Joseph 1 (LH-04), Joseph 1 (TT-09)) disetujui **sementara sesuai rekomendasi** (atau DEFAULT bila baris tidak punya rekomendasi). Teks lengkap ada di kolom Status tiap baris. **Sementara**: Randy/Joseph dapat mengubah kapan saja; perubahan dicatat sebagai butir baru dan kode disesuaikan.

**Angka bisnis tidak diisi agen.** Kosong → gagal tertutup sampai diisi pemilik lewat panel/konfigurasi: ongkir minimum per zona (AL-02: antar rumah zona itu tidak tersedia), `cod.maks_jadwal_ulang` (CD-09: tanpa jadwal ulang otomatis), N hari pemberitahuan versi legal (SK-06: versi baru tidak bisa dijadwalkan), N menit perlindungan Siap (CK-12: perlindungan berlaku penuh), X% peringatan konsentrasi grup (GR-01: tanpa peringatan; batas bisnis kosong = hanya batas teknis), `pembayaran.tenggang_detik` (K-47/TT-01). Angka yang sudah tertulis sebagai batas teknis/nilai env tetap: 10 alamat (AL-01), 500 karakter pesan ajakan (U-05), angka OTP/sesi (W-01), jam tenang & pengingat WA (N-04, N-05).

**Pembayaran, tagihan, saldo** (K-47, K-48, K-49, WH-05, TT-03, TT-04, CK-03, CK-08, CK-10, CK-11, CK-14, CU-05, CU-06, L-02, AG-02, AG-03, C16-01, C16-02)
- K-47: cek status Xendit + masa tenggang sebelum mengeluarkan anggota; setelah dikeluarkan tidak dihidupkan kembali, nominal penuh ke saldo. WH-05: pembayaran baru ditolak bila ada tinjauan nominal/LUNAS_TERLAMBAT.
- K-49: stok baris habis sebelum lunas → tagihan tetap, nilai baris REFUND setelah lunas, pembeli diberi tahu sebelum bayar.
- CK-08: Fase 1 host tidak bisa pindah ke "bayar semua" setelah tagihan SENDIRI terbit; K-48 berlaku saat I6 dibangun.
- CK-14: server menegakkan `totalDisetujuiRp` di semua mode. CU-05: pratinjau `?pakaiSaldo=1`.
- TT-04/AG-02: aksi admin "tutup tagihan" four-eyes (T-039b). AG-03: `DANA_DITAHAN` dilepas setelah akun AKTIF, four-eyes.
- C16-01: akun beku boleh baca saldo & status tagihan, mutasi ditolak. C16-02: hapus akun mencabut semua sesi; pembekuan tidak.

**Grup, cut-off, keranjang** (U-03, U-07, U-08, GR-01, GR-02, GR-04, CO-01, CO-03, CO-04, CO-05, CO-09, CO-10, N-06, N-07, CK-12, IG-02, C-01, C-03, C-04, AD-02)
- U-03: 1 grup → langsung; >1 → lembar "Masukkan ke mana?"; maks. 1 grup per akun per slot. U-08: "<3 Kurang {x} orang / ≥3 Grup terbuka".
- GR-02: syarat dihitung ulang saat terbit dari akun siap bayar. GR-04: grup BATAL bila tidak ada akun AKTIF pengganti host.
- CO-01: pilihan K-11 ditawarkan sebelum batas terbit. CO-03: F = min(D, harga cut-off), tidak pernah naik. CO-04: biaya admin ikut kembali pada A8. CO-05: kunci harga per peserta, peserta beku dana ditahan. CO-10: invarian Σ baris aktif.
- IG-02: stok "tidak diketahui" boleh masuk keranjang, tagihan ditahan.
- AD-02: aturan menjadi "harga final di tagihan, tidak pernah naik; selisih ke saldo" — teks CLAUDE.md diubah manusia.

**Ongkir, slot, alamat** (K-44, O-03, O-04, O-08, O-09, O-10, O-11, O-13, ONG-04, Z-03, CU-03, CD-06, AL-01, AL-02, AL-03, AG-08, AG-09, IND-08)
- K-44: sisa rupiah pembagian ongkir ke host; ongkir dibagi hanya ke anggota antar rumah. O-04: host ambil di drop point → sisa ke anggota antar rumah paling awal. O-03: ongkir per grup.
- O-08: terbit otomatis tanpa tarif → peserta antar rumah dialihkan ke drop point + WA. O-09: host boleh pindah slot sebelum terbit. O-10 = F-21. O-11: antar gagal → drop point tanpa ongkir tambahan.
- O-13: pagar keras hanya barang ≥ modal; kekurangan ongkir dicatat di `penanggungan_ongkir`.
- CD-06: kapasitas slot ditegakkan di checkout grup & individu. AL-02: verifikasi titik oleh kurir + ongkir minimum per zona (angka pemilik). CU-03: antar rumah di checkout web memakai API alamat.
- AG-09/IND-08: minta batal saat slot batal (pembeli) dan slot batal berisi pesanan individu → task lanjutan.

**COD & pesanan individu** (K-52, K-53, K-54, K-56, CD-01, CD-02, CD-03, CD-07, CD-08, CD-09, CD-10, CD-12, AC-02, IND-02–IND-05, IND-07)
- K-52/CD-12: KPI COD grup + individu, minggu Senin–Minggu WIB; minggu tanpa versi KPI dilewati; TIDAK_DIAMBIL = gagal. K-53: cabut manual reset 0, admin tidak beri COD manual. K-54: pesanan COD lama tetap COD. K-56: total batas COD termasuk ongkir & biaya admin, sebelum saldo.
- CD-01: `cod.ambang_ubah` hanya owner. CD-02: versi KPI berlaku minggu berikutnya. CD-10: maks. 1 pesanan COD terbuka per akun.
- CD-07: pesanan individu ikut promo (tampil terpisah), tanpa biaya admin. CD-08: harga individu ikut engine (kartu = detail).
- AC-02: selisih tunai COD → task lanjutan (piutang/kerugian, persetujuan owner). IND-04/IND-05: jadwal ulang & retur stok (status KEMBALI) → task lanjutan.

**Katalog, detail, checkout web** (U-02, KP-01, KP-02, KP-03, KP-05, DP-01–DP-05, DS-03, DS-11, CU-04, CU-07, LG-02, LG-04, LG-06, RT-06, AH-05, IC-05, A-04)
- DP-01: slug unik produk. DP-04: tombol Belanja Bareng memasukkan barang ke grup (pola U-03). KP-01: harga grup per sesi setelah field server tersedia di katalog **dan** detail sekaligus.
- Lainnya DEFAULT seperti tertulis (chip, satuan bawaan, level member promo, oracle margin, wajib masuk untuk lihat grup, tanpa nama grup Fase 1).

**Picking, pengiriman, admin** (PK-02, PK-03, PK-04, PK-08, PK-09, PK-11, PK-13, PK-14, AG-01, AG-06, AG-10, AG-14, LH-03, LH-04)
- PK-11: kode ambil drop point terenkripsi (AES-GCM) + tampilan H-11 + pencocokan panel. PK-14/LH-03: `kuotasi_ongkir`/`penanggungan_ongkir` + biaya kirim per order (pembagi = pesanan lunas).
- AG-01: `grup.batalkan` & `slot.batalkan` owner + operasional senior; ekspor bukan untuk CS. AG-06: tampil-penuh kontak per peserta lewat tombol tercatat.
- Lainnya DEFAULT seperti tertulis.

**Notifikasi, login, hukum** (N-01, N-02, N-04, N-05, N-10, N-13, U-05, W-01, W-03, W-05, W-06, SP-01, SP-02, SP-04, SP-09, X-03, SK-01–SK-07, SK-08 (c)(d), TT-09)
- N-02: Fase 1 tanpa SMS. N-13/SP-01: opt-in WA di layar OTP, bawaan tidak dicentang, berlaku untuk semua template pembeli. W-06: gagal OTP dihitung per (nomor, IP) + jeda bertahap + captcha.
- SK-02/SK-03/SK-07: DEFAULT (draf tidak ke production, data minimum, penarikan lewat CS). SK-05: opt-in promo bersama fitur promo. SK-08 (c)(d): tautan legal & judul H-08 bersama H-13/T-028. TT-09: diterima (sudah diperbaiki).

**Tetap menunggu tindakan luar (bukan keputusan agen):** teks hukum final konsultan (SK-01, SK-04; S&K §4–§8 & Kebijakan Privasi), nama badan usaha & kontak (#5, X-03), domain (#6, SP-02), persetujuan template WhatsApp di Meta (N-01, PK-11/WA-13, CD-04), server staging/production & kunci (K-19), perubahan teks CLAUDE.md (AD-02), angka pemilik di atas.
