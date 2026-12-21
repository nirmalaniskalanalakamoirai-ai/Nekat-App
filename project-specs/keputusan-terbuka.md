# Keputusan terbuka (diisi manusia)

| # | Keputusan | Pemilik | Status |
|---|---|---|---|
| 1 | Persentase margin & harga tiap produk (diisi lewat panel/CSV) | Efan | **DIPUTUSKAN 12 Nov: data produk dilampirkan sebagai 3 file CSV (produk 1–1000, 1001–2000, 2001–3000) di komentar issue #6; diproses lewat import CSV (T-038) (issue #6)** |
| 2 | Nilai final KPI COD (usulan ada di keputusan.md #2) | Randy | **DIPUTUSKAN 18 Nov: setuju — nilai KPI COD final = usulan di keputusan.md #2 (issue #5)** |
| 3 | Koordinat gudang pusat & titik drop point pertama | Joseph | **DIPUTUSKAN 12 Nov: akan diisi kemudian setelah aplikasi jadi (issue #7)** |
| 4 | Tarif ongkir: per kg, per km, tarif dasar tiap armada | Efan | **DIPUTUSKAN 12 Nov: nanti diintegrasikan dengan aplikasi eksternal (tarif tidak diisi manual sekarang) (issue #6)** |
| 5 | Nama badan usaha, kontak, dan bagian [kurung siku] di docs/legal | Randy | **DIPUTUSKAN 20 Nov: lanjutkan dulu dengan [kurung siku] kosong, nama badan usaha & kontak ditambahkan nanti (issue #5)** |
| 6 | Domain aplikasi (contoh nekat.id) | Joseph | **DIPUTUSKAN 12 Nov: belum ada, akan diinput ketika aplikasi jadi (issue #7)** |

Catatan: bagian di bawah ditambahkan oleh sesi Build otomatis 10–11 Nov 2026. Detail opsi, rekomendasi, dan DEFAULT SEMENTARA ada di dokumen sumber: PR #1 (T-001), PR #2 (T-002), PR #3 (T-003). Isi kolom Status dengan jawaban, atau tulis keputusan di `keputusan.md`.

## Dari ADR-0001 (T-001) — `docs/adr/0001-tech-stack.md` bagian 9

| # | Keputusan | Pemilik | Status |
|---|---|---|---|
| H1 | Setujui stack inti TypeScript/Node + Fastify + PostgreSQL + React PWA (vs Laravel) | Joseph | **DIPUTUSKAN 11 Nov: setuju Opsi A (TypeScript), sesuai rekomendasi** → `keputusan.md` #10 |
| H2 | Gateway WhatsApp untuk OTP & notifikasi (Meta Cloud API / BSP resmi / tidak resmi), SMS sebagai cadangan? Verifikasi Meta tergantung #5 | Joseph + Randy | **DIPUTUSKAN 12 Nov: setuju rekomendasi: jalur resmi Meta (Cloud API/BSP resmi) (issue #7)** |
| H3 | Penyedia hosting & PostgreSQL self-managed vs managed (kelas biaya) | Joseph (+ Finance) | **DIPUTUSKAN 12 Nov: setuju rekomendasi: 1 VPS + PostgreSQL terkelola (issue #7)** |
| H4 | Peran n8n: laporan/tepi saja, atau juga boleh memicu job; lokasi hosting n8n | Joseph | **DIPUTUSKAN 12 Nov: setuju rekomendasi: n8n hanya di tepi (tanpa PII), host terpisah dari DB production (issue #7)** |
| H5 | Saldo bisa ditarik / refund ke metode asal atau tidak; perlu tinjauan hukum (aturan uang elektronik BI) | Randy (+ hukum) | **DIPUTUSKAN 18 Nov: setuju — minta pendapat hukum (aturan uang elektronik BI) sebelum fitur pencairan dibuka (issue #5)** |
| H6 | Aturan pembulatan rupiah (termasuk modal per satuan hasil bagi karton), tidak pernah di bawah modal | Efan | **DIPUTUSKAN 12 Nov: tidak boleh ada pembulatan rupiah (issue #6)** |
| H7 | Kepemilikan akun (GitHub org + paket GitHub untuk gerbang production, Xendit, hosting, domain, Meta Business, secret store), min. 2 admin | Joseph + Randy | **DIPUTUSKAN 12 Nov: setuju rekomendasi: semua akun atas nama badan usaha, min. 2 admin dengan 2FA (issue #7)** |
| H8 | Error tracking & log: SaaS vs self-host (masking PII) | Joseph | **DIPUTUSKAN 12 Nov: pakai SaaS (dengan penyamaran data pribadi) (issue #7)** |
| H9 | Login admin: wajib TOTP atau cukup OTP WA | Joseph | **DIPUTUSKAN ulang 12 Nov malam: tidak hanya OTP WA → admin wajib TOTP (rekomendasi ADR §9); menggantikan jawaban "cukup OTP WA" (lihat K-04)** |
| H10 | Terima ADR-0001 (merge PR T-001) — membuka semua task kode | Joseph | **DIPUTUSKAN 11 Nov: diterima, PR #1 di-merge** → `keputusan.md` #10 |
| H11 | (Fase 5) Deferred deep link iOS: layanan pihak ketiga vs fallback kode manual (selisih dengan keputusan #3) | Randy + Joseph | **DIPUTUSKAN 18 Nov: setuju — Fase 1 cukup link web + ajakan install; deferred deep link iOS ditunda ke Fase 5 (issue #5)** |
| H12 | Lokasi penyimpanan data (region Indonesia atau luar negeri) + isian "[lokasi]" di kebijakan privasi | Randy + Joseph (+ hukum) | **DIPUTUSKAN 19 Nov: region Indonesia (Joseph, issue #7)** |
| H13 | Cara kurir lokal & drop point menerima data antar (Fase 1: daftar antar dari admin, tanpa akun kurir?) | Randy (+ Operations) | **DIPUTUSKAN 18 Nov: setuju — Fase 1 daftar antar per slot dibagikan admin, tanpa akun kurir; nanti akun kurir diintegrasikan dengan pihak ketiga (16 Nov) (issue #5)** |
| H14 | Stok saat API Gudang tidak bisa dihubungi: tetap jual dengan snapshot di bawah batas umur (P-10) atau tahan checkout | Joseph + Efan | **DIPUTUSKAN 12 Nov: tahan checkout (issue #7)** |
| H15 | Versi Node: ADR minta Active LTS terbaru, scaffold T-012 dipin Node 22 (Maintenance LTS, EOL ±Apr 2027) karena hanya itu yang bisa diuji. Rekomendasi: terima 22 sekarang, bump ke Active LTS di T-045 sebelum pilot (PR #8, issue #7) | Joseph | **DIPUTUSKAN 12 Nov: setuju usulan: Node 22 sekarang, bump ke Active LTS di T-045 sebelum pilot (issue #7)** |

## Dari peta flow group order (T-002) — `docs/flow/group-order.md` §12

| # | Keputusan | Pemilik | Status |
|---|---|---|---|
| F-01 | Harga apa yang dibayar di muka saat ikut grup, dan bagaimana bila harga final lebih tinggi (paling mendesak; terkait S&K §4.5) | Efan + Randy | **DIPUTUSKAN 12 Nov: jika grup, pelunasan di awal memakai Virtual Account atau QRIS (issue #6)** |
| F-02 | Grup gagal (<3 akun): pilihan lanjut harga satuan atau refund, dan default bila pengguna diam | Randy | **DIPUTUSKAN 12 Nov: harga satuan, dan pesanan tidak bisa diproses atau terkunci (issue #5)** |
| F-03 | Tafsiran keputusan #9: apakah SEMUA refund & selisih masuk saldo (default dokumen), selaras S&K §7.1; saldo bisa dicairkan? (= H5) | Randy + Joseph | **DIPUTUSKAN 18 Nov: ya — semua refund & selisih masuk saldo (= loyalty point, K-13) (issue #5)** |
| F-04 | Satuan MOQ tier (total pcs di grup atau pcs per orang); ada harga grup dasar sebelum 6+? | Efan | **DIPUTUSKAN 12 Nov: minimum kuantitas untuk Mitra berbeda untuk setiap barang (issue #6)** |
| F-05 | Siapa yang dihitung ke 3 akun (hanya yang lunas?) dan perlakuan peserta COD | Randy | **DIPUTUSKAN 18 Nov: setuju — alur: gabung lewat link undangan host → pilih pesanan; tagihan terbit bila ≥3 akun, tiap akun ≥1 barang, dan minimum qty atau total ≥ Rp100.000; harga di tagihan sudah final (termasuk biaya lain); grup wajib bayar lewat aplikasi, COD hanya pesanan retail/individu sesuai syarat; pesanan diproses bila semua akun lunas (bayar sendiri) atau host lunas (host bayar semua) (issue #5, 16 & 18 Nov)** |
| F-06 | Batas kuantitas per akun per grup | Efan | **DIPUTUSKAN 12 Nov: tidak ada batas kuantitas per akun; 1 grup minimal 3 akun dengan minimum pembelian Rp100.000 (issue #6)** |
| F-07 | Batas akhir pembatalan setelah bayar; boleh kurangi kuantitas sebagian? admin boleh memajukan cut-off? | Randy | **DIPUTUSKAN 18 Nov: tidak bisa batal setelah bayar (pesanan sudah masuk fase diproses); bayar sendiri: akun yang belum lunas 60 menit sejak tagihan terbit dikeluarkan, dana yang sudah dibayar (bila grup batal) masuk loyalty point (16 Nov) (issue #5)** — bertentangan dengan K-30 → K-40 |
| F-08 | Harga modal berubah saat grup berjalan (snapshot saat grup dibuka atau tahan grup); MOQ di-snapshot per grup? | Efan | **DIPUTUSKAN 12 Nov: ya, snapshot saat grup dibuka (issue #6)** |
| F-09 | Stok parsial: urutan alokasi, harga tetap terkunci, dan bila tersisa <3 akun | Efan | **DIPUTUSKAN 12 Nov: setuju default dokumen (PR #2 §12) (issue #6)** |
| F-10 | Dana akun ganda/curang & evaluasi ulang grup | Randy | **DIPUTUSKAN 25 Nov: setuju rekomendasi — dana akun curang ditahan, barang tetap dikirim (group-order §12) (issue #5)** |
| F-11 | Basis waktu pembayaran terlambat: `paid_at` gateway atau waktu webhook diterima | Joseph | **DIPUTUSKAN 12 Nov: setuju rekomendasi: waktu bayar dari Xendit (paid_at); kedua waktu tetap disimpan (issue #7)** |
| F-12 | Drop point & antar rumah dalam satu grup atau terpisah (interaksi harga Mitra) | Efan | **DIPUTUSKAN 12 Nov: satu grup (drop point & antar rumah digabung) (issue #6)** |
| F-13 | Grup yang masih DITAHAN saat cut-off | Randy | **DIPUTUSKAN 25 Nov: setuju rekomendasi — grup DITAHAN sampai sebelum picking slot → BATAL + refund saldo (issue #5)** |
| F-14 | Satu grup atau beberapa per produk × zona × slot | Randy | **DIPUTUSKAN 25 Nov: per keranjang campur produk (sejalan G-01) (issue #5)** |
| F-15 | Istilah resmi ≥3 akun: "terbuka" (keputusan #3) atau "aktif" (S&K §4.2) | Randy | **DIPUTUSKAN 25 Nov: istilah resmi "terbuka" (menggantikan jawaban 20 Nov "aktif"; S&K §4.2 perlu diselaraskan) (issue #5)** |
| F-16 | Boleh ikut produk yang sama di slot berbeda | Randy | **DIPUTUSKAN 25 Nov: setuju — boleh ikut produk yang sama di slot berbeda (20 Nov: "Boleh") (issue #5)** |
| F-17 | Penerima pengingat (termasuk yang belum bayar?) & batas frekuensi WhatsApp | Randy | **DIPUTUSKAN 25 Nov: setuju rekomendasi/default di docs/flow/group-order.md (issue #5)** |
| F-18 | Daftar tunggu untuk pengguna di luar semua zona | Randy + Efan | **DIPUTUSKAN 25 Nov: setuju rekomendasi — daftar tunggu WhatsApp untuk pengguna di luar zona (T-007 §9 varian A) (issue #5)** |
| F-19 | Pengguna zona lain membuka link grup | Randy | **DIPUTUSKAN 25 Nov: setuju rekomendasi/default di docs/flow/group-order.md (issue #5)** |
| F-20 | Ongkir saat sebagian baris pesanan batal / grup gagal / alokasi parsial | Efan + Operations | **DIPUTUSKAN 12 Nov: gudang/toko cabang yang terpilih sebagai penerima pesanan dicek dulu ketersediaan barangnya sebelum pesanan diterima/diproses; ongkir baru diberlakukan setelah terkunci; dibayar di muka (issue #6)** |
| F-21 | Slot kirim dibatalkan karena operasional setelah harga dikunci | Randy + Operations | **DIPUTUSKAN 20 Nov: sesuai rekomendasi — admin memindahkan slot, harga tetap, anggota boleh minta batal → saldo pembayar (issue #5)** |
| F-22 | Atribusi pengundang (parameter ref) pada link grup | Randy + Growth | **DIPUTUSKAN 20 Nov: sesuai rekomendasi/default di docs/flow/group-order.md (issue #5)** |
| F-23 | Versi S&K / Kebijakan Privasi berubah: wajib persetujuan ulang? | Randy | **DIPUTUSKAN 20 Nov: sesuai rekomendasi — persetujuan ulang wajib sebelum gabung berikutnya (issue #5)** |
| F-24 | Keluhan barang rusak/kurang setelah diterima | Randy | **DIPUTUSKAN 20 Nov: sesuai rekomendasi/default di docs/flow/group-order.md (issue #5)** |
| F-25 | Ganti alamat/zona setelah ikut grup | Randy + Operations | **DIPUTUSKAN 20 Nov: sesuai rekomendasi — ganti alamat setelah invoice tidak bisa; dalam zona sama sebelum checkout boleh (issue #5)** |
| F-26 | Lama batas bayar (TTL invoice Xendit) per metode | Randy + Joseph | **DIPUTUSKAN 12 Nov: 60 menit (issue #5)** |
| F-27 | Ada/tidaknya jalur "beli biasa" di luar grup | Randy | **DIPUTUSKAN 20 Nov: sesuai rekomendasi — ada jalur "Beli sendiri" (T-007 §9 varian A) (issue #5)** |
| F-28 | Barang di drop point tidak diambil: status akhir peserta/grup dan perlakuan dana (refund ke saldo, biaya simpan, batas hari) — terkait T-006 (sesi QA 11 Nov) | Randy + Operations | **DIPUTUSKAN 20 Nov: barang yang sudah dikirim ke drop point dan pesanan berstatus selesai dianggap berhasil diterima (issue #5)** |

## Dari spesifikasi engine harga (T-003) — `docs/spec/engine-harga.md` §11

| # | Keputusan | Pemilik | Status |
|---|---|---|---|
| P-01 | Margin persen atau nominal; per produk atau per level; presisi persen | Efan | **DIPUTUSKAN 12 Nov: persen tidak sama tiap produk; sediakan input manual dalam persen DAN harga jual dalam rupiah (issue #6)** |
| P-02 | Mode pembulatan & kelipatan K (= H6) | Efan | **DIPUTUSKAN 12 Nov: mengikuti H6: tanpa pembulatan (issue #6)** |
| P-03 | Tier 6+/12+ dihitung per unit atau per akun; pembeli 1 pcs dihitung? (= F-04) | Efan + Randy | **DIPUTUSKAN 12 Nov: price level berdasarkan satuan kuantitas: 1 pcs, 3 pcs, lusin, dus, koli; tiap produk bisa memilih satuan yang tersedia (issue #6)** |
| P-04 | Harga yang dibayar saat ikut grup (= F-01) | Efan + Joseph | **DIPUTUSKAN 12 Nov: masuk/membuat grup tanpa bayar (lihat klarifikasi F-29) (issue #6)** |
| P-05 | Syarat "total memenuhi syarat" untuk harga Mitra di drop point — **WAJIB diisi sebelum pilot** (tanpa ini drop point tidak pernah dapat harga Mitra) | Efan + Operations | **DIPUTUSKAN 12 Nov: buat tingkatan harga paling bawah dengan istilah "grosir"; kuantitasnya disesuaikan per produk (issue #6)** |
| P-06 | Margin Mitra wajib diisi agar produk tayang? | Efan | **DIPUTUSKAN 13 Nov: setuju default dokumen: margin Mitra tidak wajib agar produk tayang (`mitra_wajib_untuk_tayang = false`) (issue #6)** |
| P-07 | Promo yang melanggar modal: tidak diterapkan atau dibatasi sampai modal | Efan | **DIPUTUSKAN 13 Nov: batas bawah 5% margin (promo dibatasi, margin tidak boleh di bawah 5%) (issue #6)** — basis 5% lihat K-16 |
| P-08 | Harga grup LIVE (ikut modal terkini) atau DIBEKUKAN sejak grup dibuka; ambang margin menipis (= F-08) | Efan | **DIPUTUSKAN 13 Nov: harga di-snapshot ketika sudah jadi invoice; bila stok habis invoice dibatalkan; barang yang hanya dimasukkan keranjang tidak memotong stok (issue #6)** — hubungan dengan F-08 lihat K-15 |
| P-09 | Tindakan bila modal saat cut-off melewati harga dibayar peserta | Efan + Randy | **DIPUTUSKAN 14 Nov: setuju rekomendasi A — grup DITAHAN untuk keputusan admin, tidak pernah jual di bawah modal (issue #6)** |
| P-10 | Batas usia data modal dari Gudang | Joseph + Efan | **DIPUTUSKAN 12 Nov: 15 menit (issue #7)** |
| P-11 | Sel CSV kosong pada produk lama: biarkan atau hapus | Efan + Joseph | **DIPUTUSKAN 14 Nov: biarkan (sel kosong = nilai tersimpan tidak berubah; tafsiran agen sesuai rekomendasi) (issue #6)** — tambahan jawaban soal stok habis → K-20 |
| P-12 | Pembulatan berat/jarak ongkir; tarif per kg global atau per armada | Efan + Operations | **DIPUTUSKAN 14 Nov: menunggu/mengikuti aplikasi eksternal ongkir (#4, K-05); engine harga hanya menerima ongkir jadi (issue #6)** |
| P-13 | Minimal belanja gratis ongkir dihitung sebelum atau sesudah diskon | Efan | **DIPUTUSKAN 14 Nov: sesudah diskon (issue #6)** |
| P-14 | Perlu pagar harga antar kemasan (dus vs pcs)? | Efan | **DIPUTUSKAN 16 Nov: perlu — pagar harga antar kemasan (dus vs pcs) diterapkan (issue #6)** |
| P-15 | Pembulatan diskon persen; boleh diskon menumpuk? | Efan | **DIPUTUSKAN 14 Nov: diskon tidak boleh menumpuk; diskon dihitung secara keseluruhan (issue #6)**; pembulatan mengikuti H6 (tanpa pembulatan) — arti "keseluruhan" lihat K-21 |
| P-16 | Margin nol diizinkan? | Efan | **DIPUTUSKAN 14 Nov: tidak — diskon/harga tidak boleh membuat margin 0; bila perlu, kekurangan dimasukkan sebagai biaya admin (issue #6)** |
| P-17 | Harga coret = harga 1 pcs riil? | Randy + Efan | **DIPUTUSKAN 20 Nov: benar — harga coret = harga satuan riil (issue #5)** |
| P-18 | Batas COD dibandingkan dengan total sebelum atau sesudah saldo | Randy + Joseph | **DIPUTUSKAN 20 Nov: sesuai rekomendasi — dibandingkan dengan total sebelum saldo (issue #5)** |
| P-19 | Siapa menanggung bila harga final > harga dibayar tapi masih ≥ modal | Efan + Randy | **DIPUTUSKAN 18 Nov: pembeli tidak pernah ditagih tambahan — pembeli hanya bisa bayar setelah harga final; tagihan = harga final + biaya + ongkir; perubahan harga saat tagihan terbit tidak memengaruhi tagihan itu; selisih ditanggung NEKAT selama harga ≥ modal + ongkir (Efan 16 Nov) (issue #5, #6)** |
| P-20 | Cara alokasi subsidi gratis ongkir ke baris pesanan untuk pagar modal | Efan + Joseph | **DIPUTUSKAN 16 Nov: setuju — subsidi gratis ongkir dibagi ke baris menurut harga barang (issue #6)** |
| P-21 | Tier grup (mis. 12+) boleh opsional per produk? | Efan | **DIPUTUSKAN 16 Nov: setuju — tier grup boleh dipilih per produk oleh admin; harga satuan wajib ada (issue #6)** |
| P-22 | Cakupan pagar "individu ≥ Mitra ≥ Franchise": pagar KETAT wajib (CLAUDE.md); yang diputuskan hanya apakah ditambah pemeriksaan per tier (`KETAT_PLUS_PER_TIER`). Opsi "per tier saja" dihapus di sesi QA 11 Nov karena melanggar CLAUDE.md | Efan | **DIPUTUSKAN 12 Nov: pagar KETAT (default), tanpa pemeriksaan per tier (issue #6)** |
| P-23 | Promo saat checkout lalu harga turun di cut-off: batasi kredit selisih agar bersih ≥ modal? | Efan + Randy | **DIPUTUSKAN 14 Nov: ya, dibatasi (A), dengan keterangan tambahan sebagai biaya admin (issue #6)** |
| P-24 | Cakupan kategori terlarang Fase 1 (hanya rokok & bir, atau semua tembakau/nikotin & alkohol) | Randy | **DIPUTUSKAN 20 Nov: sesuai rekomendasi — semua tembakau/nikotin & alkohol (issue #5)** |
| P-25 | Modal saat mode Gudang: boleh ditimpa dari panel/CSV? | Joseph + Efan | **DIPUTUSKAN 12 Nov: boleh (issue #7)** |
| P-26 | Grup DITAHAN bila nilai bersih setelah promo & subsidi ongkir < modal saat cut-off (perluasan P-09) | Efan + Randy | **DIPUTUSKAN 14 Nov: setuju rekomendasi A (issue #6)** |
| P-27 | Satu baris gagal pagar modal saat gratis ongkir: batalkan gratis ongkir seluruh pesanan? | Efan | **DIPUTUSKAN 14 Nov: jangan langsung dibatalkan; tampilkan keterangan "tidak memenuhi syarat" beserta alasannya dan rekomendasi jalan keluar agar pembeli bisa meneruskan pesanan grup (issue #6)** |
| P-28 | Halaman detail menampilkan info "Ambil di drop point: Rp{harga Mitra}" yang tidak ada di kartu? A) boleh sebagai info terpisah; B) hanya di checkout (DEFAULT SEMENTARA, patuh "harga kartu = detail"); C) di kartu & detail (sesi QA 11 Nov) | Randy + Efan | **DIPUTUSKAN 12 Nov: B — info harga Mitra drop point hanya di checkout (issue #5)** |

## Baru dari sesi Build 12 Nov (setelah jawaban issue)

| # | Keputusan | Pemilik | Status |
|---|---|---|---|
| F-29 | Klarifikasi F-01 vs P-04: ikut/buat grup tanpa bayar (P-04), tetapi grup wajib lunas di awal via VA/QRIS (F-01). Kapan batas pelunasan, dan apakah yang belum lunas dihitung ke 3 akun & Rp100.000? Rekomendasi: ikut tanpa bayar; pelunasan wajib dalam TTL invoice 60 menit (F-26) dan paling lambat sebelum cut-off; hanya peserta lunas yang dihitung | Efan + Randy | **DIPUTUSKAN 12 Nov: batas pelunasan 60 menit; bila belum lunas, group order dibatalkan dan tercatat di riwayat sebagai "batal" (issue #5)** |
| F-30 | Minimum pembelian Rp100.000 (F-06): per akun atau total grup? Rekomendasi: per akun per grup | Efan | **DIPUTUSKAN 13 Nov: total grup (issue #6)** |
| G-01 | Grup per produk atau per keranjang banyak produk (referensi Grab/Shopee, PR #10) | Randy | **DIPUTUSKAN 12 Nov: grup per keranjang, bisa campur produk (issue #5)** |
| G-02 | Daftar grup/tetangga tersimpan untuk diundang | Randy | **DIPUTUSKAN 18 Nov: setuju — Fase 2 (issue #5)** |
| G-03 | Cara bayar grup (jawaban 12 Nov issue #5): opsi 1 host pembuka grup bayar untuk semua, opsi 2 tiap akun bayar pesanannya. Perlu diputuskan: bila host bayar semua, selisih harga/refund masuk saldo siapa, dan apakah 3 akun tetap dihitung dari akun yang menambah pesanan? | Randy + Efan | **DIPUTUSKAN 12 Nov: selisih/refund masuk ke sistem loyalty point senilai Rupiah; loyalty point menjadi salah satu opsi pembayaran di checkout, bisa dikombinasikan dengan pembayaran lain (nominal dipotong poin, sisanya dilunasi metode lain) (issue #5)**. Rinciannya lihat G-06 |
| G-04 | PPN (jawaban 12 Nov: "sesuaikan kebijakan nasional"). Tarif 2026: 12% × DPP 11/12 (efektif 11%) untuk barang non-mewah; sebagian bahan pokok dibebaskan PPN. Perlu: status PKP badan usaha, harga tampil sudah termasuk PPN atau ditambahkan di checkout, tanda bebas PPN per produk | Efan (+ konsultan pajak) | **DIPUTUSKAN 13 Nov: setuju rekomendasi: tarif & DPP dari konfigurasi (tidak di-hardcode), flag "bebas PPN" per produk, harga tampil sudah termasuk PPN, rincian PPN di checkout/nota (issue #6)** |
| G-05 | Biaya admin flat (Rupiah) per pesanan: field kosong, diisi admin nanti (jawaban 12 Nov issue #5) | Efan | **DIPUTUSKAN 12 Nov: biaya admin flat Rupiah, nilai dikosongkan dan diinput admin nanti (issue #5)** |
| G-06 | Klarifikasi G-03 (baru 13 Nov): (a) loyalty point = saldo ledger yang sama (T-021, 1 poin = Rp1) atau sistem terpisah? (b) bila host bayar semua (opsi 1), poin selisih/refund masuk ke akun siapa? (c) poin punya masa berlaku? (d) poin bisa dicairkan (terkait H5)? | Randy + Efan | **DIPUTUSKAN 13 Nov: (a) loyalty point = saldo ledger yang sama, 1 poin = Rp1, tanpa pembulatan; (b) bila host bayar semua, poin ke akun host/pembayar; (c) tanpa masa berlaku; (d) bisa dicairkan ke rekening bank, virtual account, atau e-wallet (ShopeePay, GoPay, DANA, dsb.) (issue #5 & #6)** — lihat catatan H5 |
| G-07 | Sisa G-03 (baru 13 Nov, QA): jawaban G-03 menentukan ke mana selisih/refund (loyalty point) tetapi belum memilih **cara bayar**: (a) pembuat grup bayar semua, tiap akun bayar sendiri, atau keduanya tersedia? (b) bila host bayar semua, apakah syarat 3 akun dihitung dari akun yang menambah barang ke keranjang? | Randy + Efan | **DIPUTUSKAN 13 Nov: (a) Fase 1: tiap akun bayar sendiri; saat invoice tersedia pilihan host yang membayar (issue #5). (b) cara hitung syarat 3 akun bila host bayar: belum, lihat K-17** |
## Klarifikasi dari sesi QA 12 Nov (review PR #4 & PR #9)

| # | Keputusan | Pemilik | Status |
|---|---|---|---|
| K-01 | Modal per satuan pecahan (hasil bagi karton/dus) vs H6 "tanpa pembulatan", padahal nominal Xendit integer: simpan modal dengan presisi lebih tinggi, atau modal wajib diinput per satuan jual? | Efan + Joseph | **DIPUTUSKAN 13 Nov: modal diinput manual per satuan jual; modal pecahan → SKU tidak tayang + antrean "perlu ditinjau", tanpa pembulatan (issue #6 & #7)** |
| K-02 | Ambang penurunan modal dari Gudang yang ditahan untuk tinjauan admin (cegah modal salah membuat harga jatuh) | Efan | **DIPUTUSKAN 13 Nov: setuju default: penurunan modal dari Gudang hanya dicatat di log admin (issue #6)** |
| K-03 | Timpaan modal (P-25) berlaku sampai dicabut admin, atau kedaluwarsa bila nilai Gudang berubah? | Joseph + Efan | **DIPUTUSKAN 13 Nov: timpaan modal berlaku sampai dicabut admin; tambah kolom tanggal kedaluwarsa (opsional), dan saat tanggal itu tercapai kirim pemberitahuan otomatis untuk barang tersebut beserta catatannya (issue #6 & #7)** |
| K-04 | Tinjau ulang H9 (admin cukup OTP WA): satu faktor, rawan ambil-alih WA/SIM swap, padahal admin bisa menimpa modal & memproses refund (temuan Security Auditor) | Joseph | **DIPUTUSKAN 12 Nov malam: pemilik setuju admin tidak hanya OTP WA → TOTP wajib (H9 diperbarui di PR #9)** |
| K-05 | #4 "tarif ongkir diintegrasikan aplikasi eksternal": rumus ongkir di `keputusan.md` #4 diganti, atau tetap berlaku dengan tarif dari aplikasi eksternal? | Efan | **DIPUTUSKAN 13 Nov: setuju rekomendasi: rumus ongkir keputusan.md #4 tetap, angka tarif dari adapter aplikasi eksternal (issue #6)** |
| K-06 | G-05 biaya admin flat: per pesanan, per akun per grup, atau per grup? (kata "per pesanan" tambahan agen) | Efan | **DIPUTUSKAN 13 Nov: biaya admin flat per akun per grup (issue #6)** |
| K-07 | F-29 "belum lunas → group order dibatalkan": seluruh grup atau hanya pesanan akun yang belum lunas? 60 menit dihitung sejak akun ikut/membuat grup atau sejak invoice dibuat? | Randy + Efan | **DIPUTUSKAN 12–13 Nov: seluruh grup dibatalkan; 60 menit dihitung sejak invoice diterbitkan (issue #5 & #6)** |
| K-08 | P-05 "tingkatan paling bawah = grosir": apakah ini level **Mitra Grosir** di pagar CLAUDE.md (individu ≥ Mitra Grosir ≥ Franchise)? | Efan | **DIPUTUSKAN 13 Nov: ya, tingkat "grosir" = level Mitra Grosir; urutan pagar individu ≥ Mitra Grosir ≥ Franchise benar (issue #6)** |
| K-09 | P-03/F-04: tingkat harga dihitung dari kuantitas gabungan grup atau per akun? P-01 margin "per produk": tetap per level (individu/Mitra/Franchise) sesuai pagar? | Efan + Randy | **DIPUTUSKAN 13 Nov: dalam pesanan grup, setiap barang langsung mendapat harga termurah dari tingkatan harga meskipun hanya 1 pcs per jenis, dengan syarat minimum Rp100.000 total belanja grup (issue #6)** — hubungan dengan pagar Mitra Grosir lihat K-14 |
| K-10 | F-20 "ongkir berlaku setelah terkunci" vs bayar di muka 60 menit: ongkir ditagih di invoice awal, atau tagihan kedua setelah cut-off? | Randy + Efan | **DIPUTUSKAN 13 Nov: ongkir ditagih di invoice setelah final (bukan di invoice awal) (issue #6)** |
| K-11 | F-02 grup gagal: "harga satuan" atau "pesanan tidak diproses/terkunci"? Bila pengguna tidak memilih, apa default-nya? | Randy | **DIPUTUSKAN 18 Nov: pengguna memilih; default = pesanan dibatalkan; sudah bayar → dana ke loyalty point, belum bayar → hanya dibatalkan (issue #5)** |
| K-12 | (QA 13 Nov, auditor keamanan) F-29 "seluruh grup batal bila ada yang belum lunas" + P-04 ikut tanpa bayar → satu akun bisa sengaja ikut lalu tidak bayar dan membatalkan grup orang lain (griefing murah). Perlu mitigasi? | Randy + Efan | **DIPUTUSKAN 13 Nov: ikut rekomendasi: akun yang tidak melunasi dalam 60 menit dikeluarkan otomatis dari grup; grup batal bila akun lunas < 3 (issue #5)** |
| K-13 | (QA 13 Nov) G-03 "selisih/refund → loyalty point" vs keputusan.md §9 & CLAUDE.md "selisih kembali sebagai saldo": dua istilah untuk hal yang sama atau dua sistem? Sama dengan G-06(a); bila beda, §9 dan CLAUDE.md perlu diselaraskan oleh manusia | Randy + Efan + Joseph | **DIPUTUSKAN 13 Nov: setuju, satu ledger, loyalty point = saldo (issue #5); pencairan mengikuti G-06(d)** |
| K-14 | (13 Nov, dari jawaban K-09) "Harga termurah dari tingkatan harga" untuk pesanan grup ≥ Rp100.000: tingkat termurah **di antara tier grup individu**, atau termasuk tingkat Grosir/Mitra? Bila termasuk Grosir, pagar CLAUDE.md "harga grup individu ≥ Mitra Grosir" jadi sama persis (tidak ada selisih untuk drop point). Juga: grup < Rp100.000 memakai harga apa? | Efan + Randy | **DIPUTUSKAN 13 Nov: harga grup individu = harga Mitra Grosir (kemudahan dapat harga grosir tanpa MOQ) (issue #6, Randy ikut Efan di issue #5)** — pagar ≥ terpenuhi dengan sama; grup < Rp100.000 lihat K-18 |
| K-15 | (13 Nov) F-08 "snapshot saat grup dibuka" vs P-08 "snapshot ketika sudah jadi invoice": mana yang berlaku untuk harga & modal? | Efan | **DIPUTUSKAN 13 Nov: snapshot harga & modal saat invoice (menggantikan F-08) (issue #6)** |
| K-16 | (13 Nov) P-07 "batas bawah 5% margin": 5% dihitung dari modal (harga setelah promo ≥ modal × 1,05) atau dari harga jual? Berlaku juga untuk gratis ongkir (PG-4) dan untuk margin yang diinput admin (P-16)? Nilai disimpan sebagai konfigurasi | Efan | **DIPUTUSKAN 13 Nov: setuju rekomendasi: 5% dari modal, berlaku untuk promo & gratis ongkir, angka di konfigurasi (issue #6)** |
| K-17 | (13 Nov, dari G-07) Bila host memilih membayar semua saat invoice: syarat minimal 3 akun (F-29/K-12) dihitung dari akun yang menambah barang ke keranjang grup, atau cukup host? | Randy + Efan | **DIPUTUSKAN 14 Nov: tetap minimal 3 akun berbeda yang menambah barang; host hanya memilih cara bayar; bila host membayar seluruhnya → invoice langsung disatukan dan QR code dikirim (issue #5 & #6)** |
| K-18 | (13 Nov, dari K-14) Grup dengan total belanja < Rp100.000 (syarat K-09) memakai harga apa? | Efan | **DIPUTUSKAN 14 Nov: pakai harga satuan, tetap sarankan mencari grup; tampilkan perbandingan harga pesan grup vs sendiri (issue #6)** |
| K-19 | (13 Nov, T-045) Staging: penyedia VPS + PostgreSQL terkelola (H3 memilih bentuk, belum penyedia) dan siapa membuat server + secret deploy (SSH deploy key, `DATABASE_URL`, kunci backup) di GitHub Environment `staging` | Joseph (+ Finance) | **DIPUTUSKAN 19 Nov: untuk saat ini tanpa server staging — preview dibuat di Claude dulu; penyedia server/hosting menyusul (issue #7)** |
| K-20 | (14 Nov, dari jawaban P-11) Produk stok habis: tetap tampil dengan label "Stok habis, segera distok" (tombol beli nonaktif), atau disembunyikan seperti di backlog T-025 ("hanya produk berstok")? | Efan + Randy | **DIPUTUSKAN 18 Nov: tampil dengan label "Stok habis, segera distok", tombol beli nonaktif, tidak bisa masuk keranjang/grup (issue #5, #6)** |
| K-21 | (14 Nov, dari jawaban P-15) "Diskon dihitung secara keseluruhan": satu diskon atas total pesanan (lalu dibagi proporsional ke baris untuk cek modal), atau satu diskon per barang? | Efan | **DIPUTUSKAN 16 Nov: satu diskon atas total belanja; dibagi ke tiap barang hanya untuk cek tidak di bawah modal (issue #6)** |
| K-22 | (15 Nov, T-047/T-007) Kapan tagihan (invoice) grup terbit? Bolehkah ikut/menambah barang setelah tagihan terbit? | Randy | **DIPUTUSKAN 18 Nov: host menekan "Terbitkan tagihan" bila semua anggota sudah memenuhi syarat dan menekan "Siap" di keranjangnya; setelah tagihan terbit tidak bisa tambah anggota maupun barang (issue #5)** — tanpa terbit otomatis → K-39 |
| K-23 | (15 Nov, T-047) Dasar hitung minimum Rp100.000 (F-30): harga apa yang dijumlah? | Efan | **DIPUTUSKAN 17 Nov: jumlah harga grup termasuk PPN, sebelum diskon, tanpa biaya admin & ongkir (issue #6)** |
| K-24 | (15 Nov, T-047/T-007) Setelah akun tak lunas dikeluarkan (K-12), akun lunas masih ≥3 tetapi total < Rp100.000: harga apa? | Efan + Randy | **DIPUTUSKAN 18 Nov: harga grup yang sudah dibayar tetap berlaku tanpa tagihan tambahan, asal tidak di bawah modal (Randy; Efan ikut Randy) (issue #5, #6)** |
| K-25 | (15 Nov, T-047/T-004/T-007) K-10 ongkir: tagihan kedua setelah final — bila tagihan ongkir tidak lunas 60 menit, apa akibatnya? | Randy + Efan | **DIPUTUSKAN 18 Nov: ongkir tidak ditagih terpisah — masuk satu tagihan bersama barang saat tagihan terbit (menggantikan K-10); pembeli memilih diantar atau ambil di drop point dengan perbandingan harga; host bayar semua → satu ongkir, bayar sendiri → ongkir dibagi rata (issue #5, #6)** |
| K-26 | (15 Nov, T-004/T-047) Biaya admin flat (K-06): bila host bayar semua tetap dihitung per akun peserta? Masuk tagihan barang atau tagihan ongkir? Ikut dikembalikan bila grup batal? | Efan | **DIPUTUSKAN 17 Nov: per akun peserta; masuk tagihan barang; dikembalikan ke saldo bila grup batal; yang ditampilkan hanya total biaya admin (issue #6)** |
| K-27 | (15 Nov, T-047/T-004) Satuan jual yang harga Mitra Grosir-nya kosong: dalam grup memakai harga satuan? | Efan | **DIPUTUSKAN 16 Nov: setuju — satuan itu memakai harga satuan dan ditandai di panel admin (issue #6)** |
| K-28 | (15 Nov, T-047/T-004) H6 tanpa pembulatan vs hasil pecahan dari margin %, diskon %, rincian PPN. Pagar modal dibanding harga tanpa PPN? | Efan (+ konsultan pajak) + Joseph | **DIPUTUSKAN 17 Nov: setuju rekomendasi — harga pecahan dari margin % → tidak tayang + "perlu ditinjau"; potongan diskon pecahan dibuang; rincian PPN ikut konsultan pajak; cek modal memakai harga tanpa PPN (issue #6, #7)** |
| K-29 | (15 Nov, T-047) Stok habis setelah invoice (P-08): batalkan seluruh invoice atau hanya baris barang itu? | Efan | **DIPUTUSKAN 16 Nov: hanya baris barang itu dibatalkan, nilainya kembali ke saldo; kirim notifikasi ke admin untuk stok ulang (issue #6)** |
| K-30 | (15 Nov, T-047/T-007, F-07) Anggota boleh batal sendiri setelah tagihan terbit? S&K §7.1: batal sebelum cut-off = dana kembali penuh | Randy | **DIPUTUSKAN 19 Nov lewat K-40: ikut F-07 — anggota tidak bisa batal setelah bayar (issue #5)** |
| K-31 | (15 Nov, T-047, F-01 vs F-05) COD berlaku di pesanan grup? | Randy | **DIPUTUSKAN 18 Nov: COD tidak berlaku di pesanan grup (issue #5)** |
| K-32 | (15 Nov, T-007) Anggota boleh melihat isi barang anggota lain? | Randy | **DIPUTUSKAN 18 Nov: setuju rekomendasi — anggota tidak melihat isi barang anggota lain; host melihat rincian (nama samaran, tanpa alamat/HP) hanya saat memilih bayar semua (16 Nov sempat usul opsi tampil/sembunyi per anggota) (issue #5)** |
| K-33 | (15 Nov, T-007) Host keluar grup sebelum tagihan terbit | Randy | **DIPUTUSKAN 18 Nov: peran host pindah ke anggota yang masuk grup paling awal setelah host (menggantikan jawaban 16 Nov "grup batal") (issue #5)** |
| K-34 | (15 Nov, T-007/T-004, G-06d) Aturan pencairan saldo: minimal, biaya, limit harian, masa tahan saldo baru, verifikasi | Efan + Joseph | **DIPUTUSKAN 17 Nov: setuju rekomendasi — wajib OTP ulang, rekening/e-wallet atas nama pemilik akun, jeda setelah tujuan baru/ganti HP, saldo baru ditahan, limit harian; angka diisi pemilik; dibuka setelah H5 (issue #6, #7)** |
| K-35 | (15 Nov, T-004) Hapus akun yang saldonya > 0, dan nomor HP sama mendaftar lagi; retensi hash nomor HP (UU PDP) | Randy (+ hukum) | **DIPUTUSKAN 18 Nov: setuju — saldo wajib dicairkan dulu; hash nomor HP disimpan, masa simpan ditetapkan hukum (issue #5)** |
| K-36 | (15 Nov, T-004/T-007) E-wallet boleh untuk tagihan grup? (F-01 menyebut VA atau QRIS) | Randy + Joseph | **DIPUTUSKAN 19 Nov: hanya QRIS/VA dulu; e-wallet menyusul bila kerja sama memungkinkan (issue #5, #7)** |
| K-37 | (15 Nov, T-004) Host bayar semua → tagihan gabungan baru: batas 60 menit mulai ulang atau ikut tagihan tertua? | Randy | **DIPUTUSKAN 18 Nov: setuju — tagihan gabungan ikut batas waktu tagihan paling awal; total = semua pesanan anggota (issue #5)** |
| K-38 | (15 Nov, T-047/T-007) K-14 harga grup = Mitra Grosir vs P-28 (info harga Mitra hanya di checkout): harga Mitra Grosir tampil di kartu sebagai "Harga Belanja Bareng"? | Efan + Randy | **DIPUTUSKAN 18 Nov: ya — kartu & detail menampilkan "Harga Belanja Bareng"; kata "Mitra" & info drop point hanya di checkout (issue #5, #6)** |
| K-39 | (19 Nov, dari K-22) Bila sampai grup tutup host tidak menekan "Terbitkan tagihan" (atau ada anggota yang tidak pernah menekan "Siap"), apa yang terjadi? | Randy | **DIPUTUSKAN 19 Nov: ikut default (anggota yang belum "Siap" 60 menit sebelum grup tutup dikeluarkan otomatis; syarat terpenuhi → tagihan terbit otomatis, tidak → grup batal sesuai K-11), dengan tambahan: peringatan 5 menit sebelum peserta dikeluarkan (issue #5)** |
| K-40 | (19 Nov) Konflik K-30 vs F-07: K-30 "setuju" (anggota yang sudah bayar boleh batal sebelum grup tutup, dana ke saldo) vs F-07 "tidak bisa batal setelah bayar". Mana yang berlaku? S&K §7.1 perlu disesuaikan | Randy | **DIPUTUSKAN 19 Nov: ikut F-07 — tidak bisa batal setelah bayar; S&K §7.1 disesuaikan; dana kembali ke saldo hanya bila grup batal / stok habis (issue #5)** |
| K-41 | (19 Nov, T-020) Batas bawah margin 5% (P-07/K-16) hanya untuk promo & gratis ongkir, atau juga untuk harga dasar yang diisi admin per level? | Efan | **DIPUTUSKAN 19 Nov: ikut default — margin minimum 5% tidak berlaku untuk harga dasar; cukup harga > modal (issue #6)** |
| K-42 | (19 Nov, T-020) Bila pagar dilanggar (Mitra Grosir > harga satuan, atau harga per pcs kemasan besar > kemasan kecil), engine tidak tahu harga mana yang salah: tahan **kedua** harga (produk/satuan bisa tidak tayang) atau hanya yang lebih besar? | Efan | **DIPUTUSKAN 19 Nov: tahan kedua harga dan laporkan ke admin (issue #6)** |
| K-43 | (22 Nov, T-048) H12 = data di region Indonesia. Apakah juga berlaku untuk log & error tracking SaaS (H8, mis. Sentry) yang PII-nya sudah disamarkan? | Joseph | **DIPUTUSKAN 24 Nov: ikut rekomendasi — log & error tracking SaaS luar negeri boleh dengan penyamaran PII aktif; data transaksi & PII tetap di region Indonesia (issue #7)** |
| K-44 | (22 Nov, T-013b) Ongkir "dibagi rata" (K-25) bisa menghasilkan rupiah pecahan (mis. Rp10.000 ÷ 3), padahal H6 tanpa pembulatan. Sisa pembagian dibebankan ke siapa? Dibagi ke semua anggota atau hanya yang diantar ke rumah? | Randy (dialihkan dari Efan) | belum — 26 Nov Efan: "ikut jawaban Randy" → dialihkan ke issue #5. rekomendasi: sisa rupiah dibebankan ke host; ongkir dibagi hanya ke anggota yang memilih antar rumah |
| K-45 | (22 Nov, T-013b) Bila grup batal setelah sebagian anggota lunas: tagihan (invoice) yang sudah LUNAS tetap berstatus LUNAS (dana kembali ke saldo lewat refund) atau diubah jadi DIBATALKAN? | Randy | **DIPUTUSKAN 25 Nov: setuju — invoice LUNAS tetap LUNAS sebagai bukti bayar; dana kembali lewat ledger REFUND (issue #5)** |
| K-46 | (22 Nov, T-025) Tarif & DPP PPN (G-04) belum diisi di konfigurasi. Selama kosong, katalog hanya menampilkan produk bertanda "bebas PPN". Siapa mengisi dan kapan? | Efan | **DIPUTUSKAN 26 Nov: ikut rekomendasi — Efan/konsultan pajak mengisi tarif & DPP PPN lewat panel admin (T-037) sebelum pilot; sampai itu hanya produk bebas PPN tayang (issue #6)** |
Catatan: tim memakai satu akun GitHub bersama (dikonfirmasi pemilik 12 Nov malam); jawaban dari akun itu sah sebagai jawaban pemilik.



Catatan 13 Nov 02.20 WIB: K-01–K-11 yang masih terbuka kini juga dicantumkan di tabel issue #5/#6/#7 (sebelumnya hanya di file ini).

Catatan 13 Nov 12.20 WIB (sesi Build): 16 jawaban dicatat dari issue #5/#6/#7 (F-30, G-04, G-06, K-01–K-03, K-05–K-10, P-06–P-08); baru: K-14, K-15, K-16.

Catatan 13 Nov 14.20 WIB (sesi Tindak Lanjut): 6 jawaban dicatat dari issue #5/#6 (G-07, K-12–K-16); baru: K-17, K-18.

Catatan 14 Nov 02.15 WIB (sesi Build): tidak ada jawaban baru di issue #5–#7; baru: K-19 (issue #7).

Catatan 14 Nov 22.30 WIB (sesi Build): 11 jawaban dicatat dari issue #5/#6 (K-17, K-18, P-09, P-11, P-12, P-13, P-15, P-16, P-23, P-26, P-27); P-19, P-20, P-21 belum dipahami → ditulis ulang; baru: K-20, K-21.

Catatan 15 Nov (sesi Build): tidak ada jawaban baru di issue #5–#7; baru: K-22–K-38 dari T-047/T-004/T-007. Risiko dicatat (bukan keputusan): satu orang dengan 3 nomor HP bisa memenuhi syarat 3 akun; harga tetap ≥ modal.


Catatan 19 Nov (sesi Build): 33 jawaban 16–19 Nov dicatat dari issue #5/#6/#7 (2, H5, H11, H13, F-03, F-05, F-07, P-14, P-19, P-20, P-21, G-02, K-11, K-19, K-20–K-29, K-31–K-38). Jawaban terakhir dipakai bila ada dua jawaban (K-22, K-25, K-32, K-33, K-19). H12 dialihkan ke Joseph (issue #7). Baru: K-39, K-40 (konflik K-30 vs F-07).

Catatan 19 Nov sore (sesi Build): 5 jawaban dicatat dari issue #5/#6/#7 (H12, K-39, K-40 → K-30, K-41, K-42).

Catatan 22 Nov (sesi Build): baru K-43 (Joseph), K-44, K-46 (Efan), K-45 (Randy) dari T-013b, T-025, T-048. Pemindahan jawaban 19 Nov sore (H12, K-39, K-40, K-41, K-42) ke keputusan.md menunggu PR gabungan berikutnya.

Catatan 26 Nov (sesi Build): dicatat dari issue — Randy (20/23/25 Nov; bila dua jawaban dipakai yang terakhir): 5, F-10, F-13–F-19, F-21–F-25, F-27, F-28, P-17, P-18, P-24, K-45; Joseph (24 Nov): K-43; Efan (26 Nov): K-46. K-44 dialihkan ke Randy (Efan: "ikut jawaban Randy", Randy belum menjawab K-44). Pemindahan ke keputusan.md lewat PR gabungan.

## Dari T-005 (flow pembayaran, PR #29) dan T-008 (komponen UI, PR #30) — 26 Nov

DEFAULT SEMENTARA = rekomendasi, kecuali disebut lain. Detail: `docs/flow/pembayaran.md` §16, `docs/spec/T-008-komponen-ui.md` §8.

| # | Keputusan | Pemilik | Status |
|---|---|---|---|
| K-47 | Bayar dengan `paid_at` sebelum batas 60 menit, tetapi konfirmasi tiba setelah anggota dikeluarkan: hidupkan kembali atau dana ke saldo? | Randy | belum — rekomendasi: cek status ke Xendit + masa tenggang teknis singkat sebelum mengeluarkan; setelah dikeluarkan tidak dihidupkan kembali, nominal penuh ke saldo |
| K-48 | Host memilih "bayar semua" setelah sebagian anggota sudah/sedang bayar sendiri | Randy | belum — rekomendasi: tagihan gabungan hanya anggota yang belum lunas; QR/VA lama dibatalkan; bila tetap terbayar → ke saldo anggota itu |
| K-49 | Stok satu baris habis sebelum tagihan dilunasi: terbitkan ulang tagihan atau tetap & nilai baris ke saldo setelah lunas? | Randy | belum — rekomendasi: tagihan tetap; setelah lunas nilai baris dikreditkan REFUND; pembeli diberi tahu sebelum bayar (COD: sisa tunai dikurangi) |
| K-50 | Sisa bayar setelah saldo lebih kecil dari minimum kanal Xendit | Joseph | belum — rekomendasi: kurangi pemakaian saldo otomatis agar sisa = minimum kanal; kanal yang tetap tidak memenuhi disembunyikan |
| K-51 | Biaya transaksi Xendit ditanggung siapa, ditampilkan ke pembeli? | Efan | belum — rekomendasi: Fase 1 ditanggung NEKAT, tidak ditambahkan ke tagihan; dicatat sebagai biaya per order |
| K-52 | KPI COD: pesanan yang dihitung, penyebut tingkat sukses, definisi minggu | Randy | belum — rekomendasi: grup + individu; batal karena NEKAT tidak dihitung; Senin 00.00–Minggu 23.59 WIB menurut waktu status akhir |
| K-53 | Setelah COD dicabut manual: reset hitungan? boleh lolos lagi? admin boleh beri COD manual? | Randy | belum — rekomendasi: reset 0; boleh lolos lagi kecuali ditandai "blokir COD"; admin tidak bisa beri COD manual |
| K-54 | Pesanan COD yang sudah dibuat saat COD dicabut | Randy | belum — rekomendasi: tetap COD; admin boleh batalkan manual dengan alasan |
| K-55 | COD ditolak / gagal antar: ongkir dibebankan ke pembeli? | Efan | belum — rekomendasi: Fase 1 tidak ditagih; sanksi lewat KPI; ditinjau setelah pilot |
| K-56 | "Total" batas COD Rp500.000 termasuk ongkir & biaya admin? | Randy | belum — rekomendasi: ya (barang − diskon + biaya admin + ongkir − subsidi ongkir), sebelum saldo |
| K-57 | Skema untuk pesanan individu, COD, e-wallet, bayar terlambat | Joseph | belum — rekomendasi: migrasi expand (`invoice.grup_id` nullable + `jenis_pesanan`, `invoice.metode_bayar`, metode EWALLET/COD hanya individu, status `LUNAS_TERLAMBAT`, indeks TTL tanpa COD) sebelum T-034 |
| K-58 | Uang masuk tanpa pasangan / nominal tidak cocok | Joseph | belum — rekomendasi: tidak pernah otomatis LUNAS; admin tinjau; pemilik jelas → KOREKSI_ADMIN four-eyes; tidak jelas → refund di luar aplikasi, tercatat |
| K-59 | COD boleh untuk ambil di drop point? | Efan | belum — rekomendasi: Fase 1 hanya antar rumah |
| K-60 | Konfirmasi tunai COD perlu persetujuan admin kedua? | Joseph | belum — rekomendasi: tidak per transaksi di Fase 1; wajib bukti, peran, log, rekonsiliasi kas harian oleh admin lain; four-eyes di atas ambang konfigurasi (kosong) |
| U-01 | "Setara Rp —/pcs" untuk lusin/dus/koli bisa pecahan (H6) | Efan | belum — rekomendasi: tampil hanya bila habis dibagi isi; selain itu tidak tampil |
| U-02 | Judul T-008/T-027 "X/Y di zona kamu · Z lagi → harga" tidak cocok G-01 | Randy | belum — rekomendasi: progres lengkap di pita grup/keranjang/halaman grup; kartu cukup chip pendek; judul T-027/T-028 diselaraskan |
| U-03 | Akun punya >1 grup (F-16): tombol tambah masuk ke mana? boleh >1 grup di slot sama? | Randy | belum — rekomendasi: 1 grup → langsung; >1 → lembar "Masukkan ke mana?"; grup bertagihan tidak jadi pilihan; maks 1 grup per akun per slot |
| U-04 | Total di stepper detail boleh dihitung klien? | Joseph | belum — rekomendasi: boleh `hargaAktif × qty` setelah harga terbaru dimuat; total keranjang & tagihan dari server |
| U-05 | Pesan ajakan WhatsApp boleh diubah pengguna / memuat harga? | Randy (+ Growth) | belum — rekomendasi: boleh diubah ≤500 karakter, link otomatis sekali, tanpa nominal harga |
| U-06 | Slot tidak bisa dipilih: nonaktif atau disembunyikan, sisa kapasitas, berapa hari | Efan (+ Operations) | belum — rekomendasi: nonaktif + alasan, tanpa angka sisa ("Penuh"), 7 hari |
| U-07 | Stok cukup untuk pcs, tidak untuk dus/koli | Efan + Randy | belum — rekomendasi: opsi satuan itu nonaktif "Stok habis"; label K-20 hanya bila semua satuan habis |
| U-08 | Sebutan UI grup <3 akun (F-15 "terbuka" = ≥3 akun) | Randy | belum — rekomendasi: <3 "Kurang {x} orang"; ≥3 "Grup terbuka" |
| U-09 | Chip promo di kartu: nominal atau label saja? | Efan | belum — rekomendasi: label saja (+ "s.d. tanggal"); nominal hanya untuk promo per produk yang ditandai server |

## Dari T-015b (sinkron zona, PR #32) dan T-019 (Gudang API, PR berikutnya) — 27 Nov

DEFAULT SEMENTARA = rekomendasi, sudah dipakai di kode. Detail: `README.md` (sinkron lokasi), `docs/spec/T-009-kontrak-inventory-source.md` §12.

| # | Keputusan | Pemilik | Status |
|---|---|---|---|
| Z-01 | Sinkron `config/lokasi.json` → DB otomatis saat deploy atau manual? | Joseph | belum — rekomendasi: otomatis di pipeline deploy setelah migrasi (`--kering` lalu terapkan); staging pakai `--izinkan-uji` |
| Z-02 | Drop point boleh dilayani gudang berbeda dari gudang zonanya? | Efan (+ Operations) | belum — rekomendasi: tidak, drop point selalu ikut gudang zona (F-20) sampai ada kebutuhan nyata |
| Z-03 | Zona/drop point/gudang dihapus dari config atau zona pindah gudang saat masih ada slot DIBUKA / grup belum final / peserta aktif | Randy (+ Operations) | belum — DEFAULT SEMENTARA: sinkron ditolak, bisa dipaksa admin (`--paksa`, tercatat); grup/peserta yang terdampak belum punya alur (perlu Workflow Architect) |
| IG-01 | Data master SKU dari Gudang | Joseph | belum — DEFAULT: hanya `aktif_di_sumber` disinkron; satuan dasar beda → SKU dinonaktifkan + log audit |
| IG-02 | Stok "tidak diketahui" (data Gudang basi): tombol beli & keranjang | Randy | belum — DEFAULT: produk tampil, tombol beli nonaktif, label "Stok sedang dicek". Rekomendasi agen: izinkan masuk keranjang, tagihan ditahan |
| IG-03 | Kode lokasi cabang di sistem Gudang | Joseph | belum — DEFAULT: pakai `gudang.kode_konfig`; ikuti spesifikasi Gudang bila ada |
| IG-04 | Satuan jumlah saat konfirmasi stok/picking ke Gudang | Joseph | belum — DEFAULT: satuan dasar NEKAT (pcs/gram/ml); konfirmasi ke tim Gudang untuk barang curah |
| IG-05 | SKU yang hilang dari daftar/respons Gudang | Joseph | belum — DEFAULT: hilang dari daftar → nonaktif; hilang dari respons stok yang valid → stok 0 |
| IG-06 | Modal dari Gudang vs modal MANUAL lama | Efan | belum — DEFAULT: modal Gudang menimpa; tanpa modal valid → kosong, produk tidak tayang; timpaan admin tetap lewat `modal_timpaan` |
| IG-07 | Mekanisme retry permintaan picking | Joseph | belum — DEFAULT: lewat outbox NEKAT (backoff sampai 6 jam, lalu antrean admin) |
| IG-08 | Ambang anomali sinkron: berapa SKU boleh dinonaktifkan sekali sinkron sebelum ditahan untuk ditinjau | Joseph | belum — DEFAULT: min(50 SKU, 20%) dengan lantai untuk katalog kecil; dapat diubah lewat env |

## Dari T-006 (ongkir & slot, PR #34) dan T-036 (panel admin, PR #35) — 27 Nov

DEFAULT SEMENTARA = rekomendasi, kecuali disebut lain. Detail: `docs/flow/ongkir-slot.md` §13; deskripsi PR #35.

| # | Keputusan | Pemilik | Status |
|---|---|---|---|
| O-01 | Rumus ongkir fallback bisa menghasilkan pecahan < Rp1 (H6/K-28 tanpa pembulatan) | Efan | belum — rekomendasi: hitung eksak, pecahan < Rp1 dibuang (pembeli diuntungkan), dicatat per kuotasi |
| O-02 | "Jarak km" di rumus ongkir: titik asal & cara ukur untuk grup banyak alamat | Efan (+ Operations) | belum — rekomendasi: asal = gudang penerima zona; jarak rute multi-titik dari aplikasi eksternal; fallback garis lurus terjauh |
| O-03 | Ongkir dihitung per grup (satu rute, lalu dibagi K-25) atau per alamat? | Randy + Efan | belum — rekomendasi: per grup |
| O-04 | Sisa pembagian ongkir (K-44 "ke host") bila host sendiri ambil di drop point | Randy | belum — rekomendasi: sisa ke anggota antar rumah yang paling awal bergabung |
| O-05 | Keputusan §4 "pesanan di drop point dihitung tingkat Mitra bila total memenuhi syarat": tafsiran mana? (a) hanya lewat syarat grup; (b) total belanja akun di drop point ≥ ambang; (c) agregasi lintas akun per drop point per slot | Efan | belum — DEFAULT SEMENTARA (a); kode menyiapkan flag `hargaMitraDropPoint` (mati) |
| O-06 | Kapasitas armada hanya berat; volume belum ada | Joseph (+ Operations) | belum — rekomendasi: Fase 1 berat saja; kolom volume opsional nanti |
| O-07 | Ongkir setelah alokasi parsial / stok habis / anggota dikeluarkan: hitung ulang atau tetap? | Efan | belum — rekomendasi: tetap (tanpa tagihan tambahan); refund bagian ongkir hanya bila semua barang antar peserta batal |
| O-08 | Tagihan terbit otomatis (K-39) saat semua sumber tarif mati; perlu pengecualian F-25? | Randy | belum — rekomendasi: peserta antar rumah dialihkan ke drop point (ongkir 0) + WA; F-25 berlaku penuh sampai diputuskan |
| O-09 | Slot penuh saat tagihan akan terbit: boleh host pindah slot? | Randy (+ Operations) | belum — DEFAULT SEMENTARA: tagihan ditolak SLOT_PENUH; admin tambah kapasitas / pindah grup (tercatat). Rekomendasi: host boleh pindah sebelum terbit |
| O-10 | Slot dibatalkan operasional sebelum harga dikunci | Randy | belum — rekomendasi: sama dengan F-21 |
| O-11 | Antar rumah gagal (penerima tidak ada) | Randy (+ Operations) | belum — rekomendasi: paket ke drop point, WA "Siap diambil", tanpa ongkir tambahan; tidak diambil → F-28 |
| O-12 | Cara admin membagikan daftar antar (nama, HP, alamat) ke kurir tanpa akun (H13) & masa simpan | Joseph (+ hukum) | belum — rekomendasi: unduh/cetak dari panel admin ber-TOTP, setiap unduhan dicatat, data pribadi tidak disimpan di server |
| O-13 | P-19 "ditanggung NEKAT selama ≥ modal + ongkir": total bersih tagihan wajib ≥ modal + ongkir aktual? grup ditahan bila tidak? | Efan + Randy | belum — rekomendasi: pagar keras hanya pada barang (≥ modal); kekurangan ongkir tidak menahan grup, dicatat di `penanggungan_ongkir` & laporan harian |
| A-01 | Faktor pertama login admin: kata sandi atau OTP WA (H9 menyebut OTP WA; gateway WA belum ada) | Joseph | belum — DEFAULT SEMENTARA: kata sandi + TOTP; OTP WA ditambah setelah T-016 |
| A-02 | Mode Gudang: siapa pemilik data master produk/SKU | Joseph + Efan | belum — rekomendasi: nama/kategori/deskripsi milik NEKAT; kode SKU, satuan dasar, status aktif milik Gudang |
| A-03 | Izin baca terpisah (`log.lihat`, `produk.lihat`) | Joseph | belum — DEFAULT: log terbuka untuk semua admin bersesi; tambah `log.lihat` saat ada peran CS |
| A-04 | Daftar kata pemicu tinjauan nama produk (mirip kategori terlarang) | Randy + Efan | belum — DEFAULT: daftar longgar di kode, hanya memicu tinjauan, tidak menolak |
| A-05 | Umur sesi admin (240 menit absolut, idle 30 menit), SameSite=Strict, penguncian 5 gagal/15 menit | Joseph | belum — DEFAULT seperti tertulis, dapat diubah lewat env |

## Dari T-021 (ledger saldo, PR #36) dan T-026 (UI katalog, PR #37) — 27 Nov

| # | Keputusan | Pemilik | Status |
|---|---|---|---|
| L-01 | SALDO_BALIK (saldo pembeli sendiri yang kembali karena tagihan batal/kedaluwarsa) ke akun DIBEKUKAN: tetap dikredit atau ditahan? | Efan + Joseph | belum — DEFAULT SEMENTARA di kode: tetap dikredit (pemakaian tetap terblokir karena debit menolak akun beku) |
| L-02 | Kredit ke akun DIHAPUS (K-35) | Randy (+ hukum) | belum — DEFAULT: ditolak, masuk antrean tinjauan |
| L-03 | Koreksi saldo oleh admin (four-eyes) tetap berlaku untuk akun DIBEKUKAN? | Joseph | belum — DEFAULT: ya |
| L-04 | Peristiwa yang sama datang ulang dengan nominal berbeda | Joseph | belum — DEFAULT: ditolak (KUNCI_BENTROK) + rollback; rekomendasi: pasang alert |
| L-05 | Batas nominal koreksi saldo per pengajuan (`saldo.koreksi_maks_rp`) | Efan + Joseph | belum — kosong = tidak dibatasi; **wajib diisi sebelum rute koreksi admin dibuka** (lewat T-037) |
| C-01 | Produk boleh ditambah ke keranjang sebelum zona dipilih? | Randy | belum — DEFAULT: tidak, tombol + nonaktif dengan ajakan pilih zona |
| C-02 | Field API katalog tambahan (slug, sisa stok/TERBATAS, idVersiHarga, keteranganHarga) | Joseph | belum — rekomendasi: slug & sisa di T-027/T-028; keteranganHarga & KonteksBelanja di T-022 |
| C-03 | Keranjang sementara saat ganti zona | Randy | belum — DEFAULT: keranjang per zona, tidak dipindah (F-25); saat T-022 dimigrasi ke server sekali |
| C-04 | Kategori/subkategori tanpa produk: tampil atau disembunyikan di tab? | Randy | belum — DEFAULT: disembunyikan |

## Dari T-010 (notifikasi & job, PR #38) dan T-029 (Xendit, PR #39) — 27 Nov

DEFAULT SEMENTARA = rekomendasi. Detail: `docs/spec/T-010-notifikasi-job.md` §9; deskripsi PR #39 & header `packages/adapters/src/pembayaran/xendit.ts`.

| # | Keputusan | Pemilik | Status |
|---|---|---|---|
| N-01 | Pesan "kurang X orang" bisa digolongkan Meta sebagai marketing | Randy | belum — ajukan sebagai utility teks netral; bila marketing, hanya ke akun ber-opt-in promo |
| N-02 | SMS cadangan OTP | Joseph (+ Randy biaya) | belum — Fase 1 tanpa SMS; port siap |
| N-03 | Nomor HP + isi pesan ke Meta/BSP di luar negeri (H12/K-43) | Joseph (+ hukum) | belum — boleh sebagai pemroses dengan isi minimal, disebut di Kebijakan Privasi; **wajib dikonfirmasi sebelum production**; dev pakai mode log |
| N-04 | Jam tenang & batas kirim WA | Randy | belum — tidak kritis 21.00–07.00 WIB, maks 6/hari; marketing 09.00–19.00, maks 1/7 hari; pesan kritis bebas |
| N-05 | Waktu pengingat (bayar, siap/terbit, kurang akun) | Randy | belum — bayar −15 menit; siap/terbit −30 menit; kurang akun 10.07 WIB + batas −180 menit, maks 1/hari |
| N-06 | K-39: host berbarang yang belum "Siap" | Randy | belum — dikeluarkan seperti anggota lain; peran host pindah (pola K-33) |
| N-07 | Terbit otomatis K-39 gagal teknis; (b) A-04 vs K-07 bila terbit selesai beberapa detik setelah batas | Randy (+ Joseph) | belum — kedaluwarsa_pada = cut_off_pada; retry dalam satu run ≤60 dtk, lalu BATAL `TERBIT_OTOMATIS_GAGAL` |
| N-08 | Kanal alert operasional | Joseph | belum — error tracking + WA ke ≥2 admin jaga; default semua owner |
| N-09 | Jadwal job WIB | Efan + Joseph | belum — slot 00.37, KPI COD Senin 02.17, rekonsiliasi 03.17, cek saldo 03.47, pemeliharaan 04.17, laporan 06.07, timpaan modal 07.07 |
| N-10 | Pengingat "ajak teman" bisa dimatikan? Kode ambil drop point lewat WA? | Randy | belum — boleh dimatikan; kode ambil hanya di aplikasi |
| N-11 | Isi laporan harian di WA owner / n8n | Efan | belum — hanya hitungan + link panel; angka uang hanya di panel ber-TOTP |
| N-12 | Masa simpan pesan_wa, webhook WA, daftar tunggu | Joseph (+ hukum) | belum — status kirim 1 tahun; payload webhook terredaksi 90 hari; teks pesan masuk tidak disimpan |
| N-13 | Opt-in menerima pesan bisnis WA (selain OTP) | Randy (+ hukum) | belum — centang di layar OTP, bawaan tidak dicentang, dicatat waktu & sumber, bisa dicabut |
| X-01 | Verifikasi asumsi Xendit Payments API v3 (expires_at & display_name QRIS/VA ID, VA nominal tetap sekali pakai, idempotency-key, pencarian reference_id) | Joseph | belum — **wajib dicek di sandbox sebelum T-033/T-043**; bila VA nominal tetap tidak ada di v3, pakai API Fixed VA lama |
| X-02 | Format & prefiks kunci Xendit test/live sebagai pagar mode | Joseph | belum — `xnd_development_`/`xnd_production_`, karakter base64; konfirmasi dengan akun Xendit badan usaha |
| X-03 | Nama merchant pada VA (`PEMBAYARAN_NAMA_MERCHANT`) | Randy + Joseph | belum — nama badan usaha resmi (menunggu #5) |
| X-04 | Daftar bank VA | Efan + Joseph | belum — default BNI/BRI/MANDIRI/PERMATA; final ikut kanal aktif & fee (K-51) |
| X-05 | Ganti metode saat QR lama sudah dibayar / pembatalan Xendit gagal: perlu job cek & rekonsiliasi | Joseph | belum — T-030 menambah job durable `cek:{pembayaran_id}` dan rekonsiliasi tagihan yatim |
| X-06 | Rate limit POST /bayar per akun | Joseph | dikerjakan T-016c — DEFAULT 10/akun/menit (`TAGIHAN_BATAS_BAYAR_AKUN_PER_MENIT`, memori per proses); lihat C16-03 |

## Dari T-016 (login OTP, PR #41) dan T-049 (ADR, PR #40) — 29 Nov

| # | Keputusan | Pemilik | Status |
|---|---|---|---|
| W-01 | Angka OTP & sesi pembeli: kedaluwarsa OTP 5 menit, maks 5 percobaan, jeda kirim ulang 60 dtk, maks 8 kirim & 15 gagal per nomor per hari, 30 kirim/IP/jam, anggaran 600/jam & 5000/hari, sesi 30 hari (idle 14 hari) | Joseph (+ Randy UX) | belum — DEFAULT seperti tertulis (env); tinjau setelah pilot |
| W-02 | Migrasi tabel `akun_notifikasi`/`pesan_wa`/penghitung anggaran OTP (kini sementara di `otp_gagal_harian`) | Joseph | belum — satu migrasi expand setelah #36/#39, backfill opt-in dari `log_audit` |
| W-03 | Nomor dari akun yang sudah DIHAPUS boleh daftar ulang? (K-35) | Randy (+ hukum) | belum — DEFAULT: ditolak "Hubungi CS" sampai masa simpan hash ditetapkan |
| W-04 | Verifikasi asumsi Meta Cloud API (template authentication + tombol salin, format nomor, versi Graph, kode galat) | Joseph | belum — uji di sandbox Meta dengan nomor uji sebelum production; N-03 tetap wajib |
| W-05 | Opt-in WA tidak dicentang saat login ulang: mencabut opt-in sebelumnya? | Randy | belum — DEFAULT: tidak; pencabutan hanya lewat Pengaturan |
| W-06 | Penyerang yang tahu nomor korban bisa menghabiskan jatah gagal harian sehingga korban tidak bisa masuk sampai 00.00 WIB | Joseph + Randy | belum — DEFAULT: blokir sampai besok. Rekomendasi: hitung gagal per (nomor, IP) + jeda bertahap; captcha saat anggaran global > 70% |
| W-07 | Status kirim WA "tidak diketahui" (timeout ke Meta): API menjawab 200 dan OTP tetap berlaku walau pesan mungkin tidak sampai | Joseph | belum — DEFAULT: begitu (hindari kode ganda), alert bila berulang |
| AD-01 | `keputusan.md` §10 masih menulis "H5, H11–H13 tetap terbuka", padahal sudah diputuskan (§14, §15) | Joseph | belum — ganti jadi "semua H1–H15 diputuskan, lihat §11–§15" di PR gabungan keputusan berikutnya |
| AD-02 | CLAUDE.md "Harga final grup dikunci saat cut-off; jika tier lebih murah tercapai, selisih kembali sebagai saldo" vs K-15/K-22/P-19 (harga di-snapshot saat tagihan terbit, tidak pernah naik). Setelah tagihan terbit, boleh tier masih turun di cut-off? | Efan + Randy (harga), Joseph (CLAUDE.md) | belum — rekomendasi: teks CLAUDE.md "harga final di tagihan, tidak pernah naik; selisih (bila ada) ke saldo"; skema & ledger sudah mendukung penurunan (SELISIH_HARGA, P-23) |

## Dari T-030 (webhook Xendit, PR #42) dan T-022a (engine grup, PR #43) — 30 Nov

| # | Keputusan | Pemilik | Status |
|---|---|---|---|
| WH-01 | Ambang alert lonjakan webhook yatim (reference_id tak dikenal) | Joseph | belum — DEFAULT 20 per jam WIB + alert pada yatim pertama tiap jam; tinjau setelah pilot |
| WH-02 | Batas laju webhook per IP | Joseph | belum — DEFAULT token salah 30/menit, token benar 3000/menit (env, per proses); pindah ke Redis/PG/proxy bila API > 1 instance |
| WH-03 | Allowlist IP callback Xendit di reverse proxy untuk `/api/webhook/xendit` | Joseph | belum — rekomendasi: pasang sebagai lapis kedua; `TRUST_PROXY` wajib diisi di belakang proxy |
| WH-04 | Pemisahan token callback test/live (token Xendit tanpa prefiks mode) | Joseph | belum — rekomendasi: secret store terpisah per lingkungan, rotasi tercatat |
| WH-05 | Bayar ulang setelah NOMINAL_TIDAK_COCOK / LUNAS_TERLAMBAT selagi invoice masih DITERBITKAN | Randy + Joseph | belum — rekomendasi: T-029 menolak pembayaran baru bila ada tinjauan nominal terbuka atau LUNAS_TERLAMBAT pada invoice itu; diputuskan bersama K-47 |
| GR-01 | Batas bisnis qty per baris / subtotal per akun per grup (F-06 tidak membatasi; kini hanya batas teknis 1.000.000 per baris) | Efan + Randy | belum — rekomendasi: angka dari konfigurasi (kosong = hanya batas teknis) + peringatan admin bila satu akun menyumbang > X% total grup |
| GR-02 | Risiko sybil K-23: satu akun memasang qty besar (tidak dibatasi stok, P-08) agar minimum grup terpenuhi, lalu tidak membayar | Randy + Efan (+ Workflow Architect) | belum — rekomendasi: saat tagihan terbit (T-033) syarat dihitung ulang dari akun yang siap bayar; K-24 berlaku hanya bila total lunas memenuhi; UI "harga belum final sampai tagihan terbit" |
| GR-03 | Batas laju grup: buat grup & tebak kode | Joseph | belum — DEFAULT 20 grup/akun/jam, 20 kode salah/akun/menit, 120 permintaan/akun/menit, 600/IP/menit (env) |
| GR-04 | Host pengganti bila semua anggota sisa akunnya dibekukan | Randy | belum — DEFAULT kini: tetap anggota paling awal. Rekomendasi: grup BATAL bila tidak ada akun AKTIF |
| GR-05 | Status peserta `KELUAR` terpisah dari BATAL | Joseph | belum — rekomendasi: tambah lewat migrasi di T-022b agar laporan membedakan keluar sukarela dan grup batal |

## Dari T-023 (cut-off grup, branch `task/T-023-cutoff-grup`) — 2 Des

Rincian di `docs/spec/T-023-cutoff-grup.md`. Semua DEFAULT dipilih yang paling aman: gagal tertutup, uang tidak hilang, tidak ada harga di bawah modal.

| # | Keputusan | Pemilik | Status |
|---|---|---|---|
| CO-01 | Grup yang belum menerbitkan tagihan saat cut-off: pilihan K-11 "lanjut harga satuan" butuh tagihan baru setelah cut-off, padahal A-04 melarangnya | Randy | belum — DEFAULT: BATAL `TAGIHAN_TIDAK_TERBIT`, tanpa dana, WA-08b. Rekomendasi: tawarkan pilihan K-11 sebelum batas terbit (J-04/T-033), bukan saat cut-off |
| CO-02 | Status skema berbeda dengan flow: `TERKONFIRMASI` tidak ada; `CUT_OFF`, `GAGAL`, `LANJUT_SATUAN` tidak dipakai cut-off | Joseph | belum — DEFAULT: `TAGIHAN_TERBIT` → `HARGA_TERKUNCI`/`DITAHAN`/`BATAL` dalam satu transaksi. Rekomendasi: perbarui T-004 §4.1 & group-order §3 di sinkron dokumen berikutnya |
| CO-03 | (terkait AD-02) Arti "tier lebih murah tercapai" setelah K-09/K-14/K-22: anggota & barang terkunci saat tagihan terbit, jadi harga cut-off hanya bisa turun bila harga/modal berubah | Efan + Randy | belum — DEFAULT: `F = min(D, harga cut-off level sama)`, tidak pernah naik (P-19). Selisih masuk saldo dan dibatasi pagar modal (P-23). Alternatif: F = D selalu (selisih hanya dari stok) |
| CO-04 | A8 (semua barang peserta tidak teralokasi): biaya admin ikut kembali? K-26 hanya mengatur grup batal | Randy + Efan | belum — DEFAULT: barang + ongkir bersih kembali ke saldo; biaya admin tidak otomatis dikembalikan, tetapi dicatat di `log_audit` (`biayaAdminA8`). Rekomendasi: kembalikan juga, dengan kunci ledger baru `refund:{peserta}:BIAYA_ADMIN_A8:{grup}` |
| CO-05 | Akun peserta lunas atau pembayar dibekukan saat cut-off, sementara akun aktif lain ≥ 3 (F-10: dana ditahan, barang dikirim) | Randy + Joseph | belum — DEFAULT: seluruh grup DITAHAN `AKUN_TIDAK_AKTIF` untuk keputusan admin. Rekomendasi: kunci harga per peserta; peserta beku `dana_ditahan` dengan kredit tertahan |
| CO-06 | Stok cut-off = konfirmasi InventorySource − klaim grup lain (reservasi AKTIF + teralokasi HARGA_TERKUNCI yang belum dipicking) | Joseph + Efan (Operations) | belum — DEFAULT: konservatif; lebih baik refund daripada menjual stok ganda. Grup sejalan yang bersaing bisa sama-sama ter-refund sebagian. Rekomendasi: alokasi FIFO lintas grup per slot |
| CO-07 | Kontrak `konfirmasiStok` T-009 hanya punya satu segmen grup di kunci idempotensi, padahal grup campur produk (G-01) | Joseph (+ tim Gudang, I-01) | belum — DEFAULT: `konfirmasi:{grup}:v{putaran×1000+n}` (n = urutan SKU terurut, putaran = menit sejak cut-off, sehingga tiap putaran mengonfirmasi ulang); `dataPada` lebih tua dari P-10 ditolak; konflik → DITAHAN. Rekomendasi: kunci per SKU (dengan versi percobaan) atau konfirmasi batch per grup |
| CO-08 | Pemuatan snapshot katalog untuk harga cut-off menduplikasi `LayananKatalog` (risiko PG-6 menyimpang) | Joseph | belum — rekomendasi: pindahkan ke modul bersama di T-023b |
| CO-09 | Grup DITAHAN tidak punya jalan keluar otomatis (F-13 batas tahan → BATAL + refund, J-10; aksi admin G7/G8) | Randy + Joseph | belum — DEFAULT: tetap DITAHAN + tinjauan `GRUP_DITAHAN` sampai T-039/T-023b; tidak ada uang yang bergerak |
| CO-10 | Refund grup batal ketika Σ nilai baris aktif peserta ≠ dana invoice yang tersisa (mis. baris K-29 berpotongan) | Joseph + Randy | belum — DEFAULT: DITAHAN `DATA_TIDAK_KONSISTEN` (tidak menebak pembagian). Rekomendasi: T-033/K-29 menjaga Σ baris aktif = total − yang sudah kembali |
| CO-11 | Galat berulang & stok sementara saat cut-off: berapa percobaan sebelum grup DITAHAN | Joseph | belum — DEFAULT: 5 percobaan BERTURUT-TURUT lintas putaran (≈ 5 menit, sama dengan T-009 §4), direset saat ada kemajuan; galat balapan/beban DB & jaringan tidak dihitung; galat nominal langsung DITAHAN |

## Dari T-016c (login ke rute saldo & tagihan) — 30 Nov

| # | Keputusan | Pemilik | Status |
|---|---|---|---|
| C16-01 | Akun DIBEKUKAN (F-10, dana ditahan) kini ditolak 403 `AKUN_DIBEKUKAN` di SEMUA rute pembeli, termasuk GET saldo & GET status tagihan (baca saja). Pembeli dibekukan tidak bisa melihat saldonya sendiri | Randy (+ Joseph) | belum — DEFAULT kini: tolak semua (sesuai T-016c). Rekomendasi: izinkan GET baca saldo & status tagihan, tolak semua mutasi (bayar, grup, pencairan); ubahnya satu baris di hook |
| C16-02 | Sesi akun yang dibekukan/dihapus: dicabut otomatis saat status berubah? | Joseph + Randy | belum — DEFAULT kini: sesi tetap hidup, rute pembeli menjawab 403 (`AKUN_DIBEKUKAN`/`AKUN_DIHAPUS`); `/api/saya` & `/api/keluar` tetap jalan. Rekomendasi: alur hapus akun (UU PDP) mencabut semua sesi; pembekuan TIDAK mencabut sesi agar pembeli melihat status & bisa hubungi CS |
| C16-03 | Batas POST bayar per akun (X-06) | Joseph | belum — DEFAULT 10/akun/menit, 429 + Retry-After, memori per proses (reset saat restart; cukup untuk H3 1 VPS). Pindah ke penyimpanan bersama (PG/Redis) bila API > 1 instance |

## Dari T-017 (persetujuan S&K & Kebijakan Privasi, branch `task/T-017-persetujuan-sk`) — 30 Nov

Isi hukum `docs/legal/` tidak diubah agen; butir hukum di bawah adalah usulan untuk konsultan hukum. Detail: `docs/spec/T-017-persetujuan-sk.md`.

| # | Keputusan | Pemilik | Status |
|---|---|---|---|
| SK-01 | Nomor versi & tanggal berlaku pertama S&K/Kebijakan Privasi ("Berlaku sejak: [tanggal]"); `docs/legal/versi.json` memakai tanggal sementara 30 Nov 2026 | Randy (+ hukum) | belum — rekomendasi: versi "1" berlaku saat pilot dibuka, tanggal diisi bersama [kurung siku] (#5) sebelum `pnpm db:muat-legal` di production |
| SK-02 | Boleh memuat dokumen berstatus DRAF ke production? | Randy + Joseph (+ hukum) | belum — DEFAULT: tidak; CLI menolak entri `draf: true` tanpa `--izinkan-draf` (hanya dev/staging). Hapus tanda draf setelah tinjauan konsultan hukum |
| SK-03 | Bukti persetujuan: simpan `ip_hmac` / `user_agent_ringkas` (kolom sudah ada) atau tidak | Joseph + Randy (+ hukum) | belum — DEFAULT: tidak disimpan (data minimum); yang dicatat: akun, versi + hash isi, waktu, kanal, `log_audit`. Bila hukum meminta, simpan `ip_hmac` berkunci (bukan IP mentah) dengan masa simpan K-35 |
| SK-04 | Isi dokumen belum selaras keputusan: S&K §4.1 "satu produk" vs G-01 keranjang campur; §4.2 istilah "terbuka" (F-15); §4.4–4.5 tier/selisih vs K-09/K-14; §5.3 "dibatalkan otomatis" vs K-12/K-39; §7.1 pembatalan sebelum cut-off vs K-40; §7.3 [dapat/tidak dapat dicairkan] vs H5/K-34; §8 & Kebijakan Privasi §1 tembakau vs P-24; Kebijakan Privasi §5 [lokasi] vs H12, tanpa penyebutan K-43 (log SaaS luar negeri tersamar) dan pencatatan persetujuan | Randy (+ hukum) | belum — rekomendasi: konsultan hukum menyusun teks final sekaligus sebelum pilot. Selama versi 1 belum dimuat di production, berkasnya boleh langsung diperbaiki; setelah dimuat, perubahan = versi baru (`wajibSetujuUlang: true`) |
| SK-05 | Kotak opsional "bersedia menerima info promo melalui WhatsApp" di H-08 (teks ada di akhir Kebijakan Privasi) | Randy + Growth Hacker | belum — tidak dibangun di T-017 (belum ada penyimpanan; beda dari opt-in info pesanan N-13). Rekomendasi: dibangun bersama fitur promo/referral sebagai persetujuan pemasaran terpisah, tidak dicentang bawaan |
| SK-06 | Pemberitahuan sebelum versi baru berlaku (S&K §11, Kebijakan Privasi §9): kanal & jeda | Randy (+ hukum) | belum — rekomendasi: notifikasi aplikasi + WA (template lewat outbox T-010) N hari sebelum `berlakuMulai`; N diisi pemilik. Teknis: versi bisa dijadwalkan ke depan, persetujuan ulang diminta saat berlaku |
| SK-07 | Penarikan persetujuan (hak UU PDP, Kebijakan Privasi §6) | Randy + Joseph (+ hukum) | belum — rekomendasi Fase 1: lewat CS / hapus akun (K-35); tabel tetap append-only, penarikan nanti dicatat sebagai peristiwa baru |
| SK-08 | Tindak lanjut review T-017 (putaran 1), dicatat tanpa dikerjakan: (a) trigger append-only untuk `dokumen_legal` (UPDATE/DELETE ditolak) — perlu migrasi baru, urutan setelah #42 (0009) → 0010; (b) tes diferensial kesetaraan `sudahSetujuSk` T-017 vs #43 (sampai penyatuan §6 spes); (c) tautan footer/akun ke `/legal/syarat` & `/legal/privasi`; (d) judul H-08 yang netral (bukan hanya "Sebelum ikut grup") dan angka ringkasan "3 orang / 60 menit" dari konfigurasi, bukan teks tetap | Joseph (a, b) + Randy (c, d) | belum — rekomendasi: (a) sub-task migrasi 0010 setelah #42; (b) dikerjakan saat penyatuan dengan #43; (c)(d) bersama H-13 Akun / T-028 |

## Dari T-024 (link unik grup, branch `task/T-024-link-grup`) — 2 Des

Rincian di `docs/spec/T-024-link-grup.md` §7.

| # | Keputusan | Pemilik | Status |
|---|---|---|---|
| LG-01 | Sumber `tujuan` gabung dari web: API butuh `dropPointId`/`alamatId` (UUID) yang tidak pernah dikirim ke web (`GET /api/zona` hanya memberi `kode`) | Joseph (+ Efan untuk drop point bawaan) | belum — rekomendasi: API gabung menerima `{ jenis: "DROP_POINT", dropPointKode }` (server memetakan kode → id dalam zona sesi), bawaan drop point pusat zona; alamat di T-022b/T-033. **Memblokir "Ikut grup" dari web** (tombol kini nonaktif "Segera bisa ikut dari sini") |
| LG-02 | Pengunjung belum masuk: flow B-02.2 boleh melihat jam tutup & jumlah akun, tetapi `GET /api/grup/:kode` wajib login | Randy + Joseph | belum — rekomendasi: Fase 1 tetap wajib masuk (anti enumerasi, K-32); bila konversi rendah, ringkasan publik minimal dengan batas laju per IP |
| LG-03 | Cadangan base URL link: `location.origin` (task) vs T-008 §4.3 (tanpa bawaan, tombol disembunyikan) | Joseph | belum — rekomendasi: build production wajib mengisi `VITE_BASE_URL_PUBLIK` (cek CI); cadangan origin hanya dev/preview; jangka panjang server mengirim link lengkap dari `APP_BASE_URL` |
| LG-04 | Nama grup di pesan WhatsApp & kepala H-05 (API belum punya nama grup) | Randy | belum — DEFAULT sementara tanpa nama ("Belanja Bareng di NEKAT"); tambah nama terfilter (maks 30 huruf) di T-022b bila diinginkan |
| LG-05 | Deferred deep link Android | Joseph | belum — rekomendasi: Play Install Referrer saja (tanpa SDK atribusi pihak ketiga, tanpa fingerprinting/clipboard); iOS tetap ditunda (H11) |
| LG-06 | Ajakan "Tambah ke layar utama" untuk anggota tampil setiap buka H-05 (selama tidak ditutup 7 hari), bukan hanya tepat setelah ikut | Randy | belum — DEFAULT seperti sekarang; tinjau dengan UX Researcher |

## Dari T-027 (kartu produk + progres grup, branch `task/T-027-kartu-produk-grup`) — 7 Des

Rincian di `docs/spec/T-027-kartu-produk.md`.

| # | Keputusan | Pemilik | Status |
|---|---|---|---|
| KP-01 | Harga di kartu & detail saat pengguna punya grup yang syaratnya terpenuhi: tetap harga satuan + chip "Harga Belanja Bareng Rp…" (konteks KATALOG), atau harga grup aktif + coret harga satuan (T-008 §1.5)? Katalog publik belum mengirim `keteranganHarga` per sesi dan "+" kartu masih masuk keranjang sementara, bukan grup (U-03) | Randy (+ Joseph untuk API) | belum — DEFAULT: konteks KATALOG di kartu & detail (sama persis, PG-6); progres grup hanya lewat pita & chip netral. Chip kartu "✓ Harga Belanja Bareng berlaku" **disembunyikan** selama default ini berlaku, karena kartu masih menampilkan harga satuan dan chip itu menyesatkan (review T-027 putaran 1); pita tetap memberi tahu syarat terpenuhi. Rekomendasi: ubah setelah U-03 diputuskan, lewat field server `keteranganHarga`/`hargaCoret` per sesi di katalog **dan** detail sekaligus (komponen `Harga` sudah mendukung) |
| KP-02 | Chip progres di kartu untuk satuan tanpa Harga Belanja Bareng (K-27) atau stok habis/sedang dicek | Randy | belum — DEFAULT: tidak tampil (chip "Kurang 1 orang" di barang yang tidak dapat harga grup menyesatkan) |
| KP-03 | Pengguna punya > 1 grup berjalan (F-16): chip kartu milik grup mana? | Randy | belum — DEFAULT: chip kartu tidak tampil; pita menampilkan semua grup (maks 5) dengan jadwal kirim sebagai pembeda. Ikuti U-03 bila diputuskan |
| KP-05 | Teks pita grup terpenuhi: T-008 §1.6 "Harga Belanja Bareng berlaku untuk semua barang" bertentangan dengan K-27 (satuan tanpa harga Mitra Grosir tetap harga satuan) | Randy (PM) | belum — DEFAULT: "Grupmu terbuka · Harga Belanja Bareng berlaku untuk barang bertanda Harga Belanja Bareng". Mohon persetujuan PM + penyelarasan T-008 §1.6 |
| KP-04 | Katalog memanggil `GET /api/grup/saya` juga untuk tamu → 401 tercatat di konsol browser & log akses setiap buka katalog | Joseph | belum — DEFAULT: dibiarkan (tampilan netral, tanpa galat UI). Rekomendasi: penanda sesi non-rahasia (mis. cookie `nekat_masuk=1` non-HttpOnly tanpa isi) agar klien tidak memanggil saat jelas belum masuk |

## Dari T-031 (kalkulator ongkir & armada, branch `task/T-031-kalkulator-ongkir`) — 7 Des

Rincian di `docs/spec/T-031-kalkulator-ongkir.md`. Agen tidak mengisi angka tarif/kapasitas; semua field kosong bawaan.

| # | Keputusan | Pemilik | Status |
|---|---|---|---|
| ONG-01 | K-05/#4: angka tarif dari aplikasi eksternal, tetapi adapternya belum ada. Selama itu satu-satunya sumber = tarif panel admin (`sumber_adapter = 'ADMIN'`, flow §3.3 sumber #3). Boleh pilot berjalan dengan tarif panel admin saja? | Efan (+ Joseph) | belum — DEFAULT kini: tarif ADMIN dipakai, kosong → antar rumah tidak tersedia (drop point tetap). Rekomendasi: boleh untuk pilot, adapter eksternal disambung di port `SumberKonfigArmada` tanpa ubah domain |
| ONG-02 | Sumber jarak (O-02): belum ada jarak rute. Sementara jarak **garis lurus** (haversine) gudang penerima zona → titik alamat, dibulatkan ke meter terdekat. Jarak jalan nyata lebih panjang → ongkir cenderung di bawah biaya nyata | Efan (+ Operations) | belum — DEFAULT kini: garis lurus (port `SumberJarak`). Rekomendasi: jarak rute dari aplikasi eksternal (#4); selama garis lurus, selisih biaya dicatat sebagai penanggungan (O-13) |
| ONG-03 | Armada AKTIF dengan kapasitas/tarif kosong: flow §4.1 melewatinya (pakai armada lain), T-031 menolak seluruh antar rumah (503 `ONGKIR_TIDAK_TERSEDIA`) agar ongkir tidak diam-diam pindah ke armada lebih besar/mahal. Panel juga mencegah keadaan itu (aktif wajib lengkap) | Joseph | belum — DEFAULT kini: tolak (gagal tertutup). Rekomendasi: tetap |
| ONG-04 | `POST /api/ongkir/pratinjau` menghitung per keranjang satu akun ke satu alamat (label "perkiraan"); ongkir per grup (O-03) + pembagian K-25/K-44 baru dihitung T-033 saat tagihan terbit, sehingga angka akhir bisa beda dari perkiraan | Randy + Efan | belum — rekomendasi: tampilkan "perkiraan" + catatan "ongkir final di tagihan"; T-033 memakai `bagiOngkir` |
| ONG-05 | Batas TEKNIS isian panel (bukan angka bisnis): kapasitas 1–100.000.000 gram per unit; tarif 0–Rp1.000.000.000 per komponen | Joseph | belum — DEFAULT seperti tertulis (konstanta `BATAS_TEKNIS_ONGKIR`) |
| ONG-06 | Berat > armada terbesar dipecah tanpa batas jumlah unit (flow §4.3). Domain mengelompokkan unit (aman memori), tetapi `kuotasi_ongkir` (T-033) satu baris per unit | Joseph (+ Operations) | belum — rekomendasi: T-033 menolak kuotasi > N unit (N di konfigurasi, kosong bawaan → tanpa batas) atau menambah kolom `jumlah_unit` (migrasi expand) |
| ONG-07 | Flag O-05 `hargaMitraDropPoint` = kunci `konfigurasi` `ongkir.harga_mitra_drop_point`; hanya jsonb boolean `true` menyalakan, bawaan tidak ada = mati. T-031 hanya membaca & meneruskan (respons pratinjau drop point); engine harga belum memakainya | Efan | belum — menunggu O-05; flag tetap mati |
| ONG-08 | Izin baca panel ongkir memakai `ongkir.ubah` (tidak ada `ongkir.lihat`), sejalan A-03 | Joseph | belum — DEFAULT seperti sekarang; tambah izin baca saat ada peran CS |
| ONG-09 | Tarif bisa ditebak dari respons pratinjau: pembeli yang memvariasikan qty/alamat dapat menurunkan tarif dasar, tarif/kg, tarif/km dari `ongkirRp` (temuan Security Auditor T-031). Apakah tarif ongkir dianggap rahasia dagang? | Efan (+ Joseph) | belum — DEFAULT kini: tidak dianggap rahasia (ongkir memang ditampilkan ke pembeli; batas laju 60/akun/menit membatasi pengumpulan). Bila rahasia: perlu pembulatan tampilan atau ongkir jadi dari adapter (bertentangan H6 → butuh keputusan) |

## Dari T-028 (detail produk H-03, branch `task/T-028-detail-produk`) — 12 Des

Rincian di `docs/spec/T-028-detail-produk.md`.

| # | Keputusan | Pemilik | Status |
|---|---|---|---|
| DP-01 | Slug rute `/p/:slug` = id produk (UUID): API katalog (T-025) belum punya slug, kartu sudah menautkan `/p/{id}`. Link produk yang dibagikan jadi tidak terbaca manusia | Joseph (+ Randy) | belum — DEFAULT: id. Rekomendasi: kolom `slug` unik di produk + API menerima slug atau id; web cukup ganti `idProdukDariSlug`/`pathDetail` |
| DP-02 | Backlog T-028 "pilih satuan jual (1 pcs, grup 6+, grup 12+)" bertentangan dengan G-01 (tanpa tangga kuantitas per produk); diikuti T-007 H-03 / T-008 §2 (satuan P-03 + progres grup milik pengguna) | Randy (PM) | belum — mohon judul backlog diselaraskan (lanjutan U-02) |
| DP-03 | Satuan bawaan detail: T-008 §2.3 "satuan terkecil yang tidak HABIS" bisa berbeda dari satuan kartu (`satuanUtamaId` server) → harga pertama di detail beda dengan kartu. Dipilih satuan kartu apa adanya, juga bila HABIS (CLAUDE.md: harga kartu = detail; server sudah memilih yang tersedia lebih dulu) | Randy | belum — DEFAULT: `satuanUtamaId` apa adanya; cadangan satuan terkecil tersedia HANYA bila `satuanUtamaId` tidak ada. Mohon T-008 §2.3 diselaraskan |
| DP-04 | Tombol "Belanja Bareng" di detail belum memasukkan barang ke keranjang grup (PUT `/api/grup/:kode/keranjang/:satuanJualId` ada, tetapi target grup bergantung U-03 dan harga grup di detail bergantung KP-01); kini hanya gerbang masuk → S&K → lembar "grupmu / tempel link". "Buat grup baru" nonaktif (LG-01, H-04 mode grup) | Randy + Joseph | belum — rekomendasi: setelah U-03 & LG-01 diputuskan, 1 grup → PUT langsung + snackbar "Masuk ke Grupmu"; > 1 → lembar "Masukkan ke mana?" |
| DP-05 | "Ajak tetangga lewat WhatsApp" di detail hanya tampil bila pengguna punya **tepat satu** grup berjalan; > 1 grup → ajak dari H-05 (sejalan KP-03). Tanpa grup tombol tidak tampil (T-008 §4.4 meminta tetap tampil → alur Buat Grup, yang belum ada) | Randy | belum — DEFAULT seperti tertulis; ikuti U-03 |
| DP-06 | `GET /api/grup/saya` menjawab 403 untuk akun dibekukan/dihapus; web menyamakannya dengan "belum masuk" (null) sehingga "Belanja Bareng" mengarah ke layar masuk, bukan pesan akun tidak aktif | Joseph | belum — rekomendasi: `apiGrup.saya` membedakan 401 dan 403 (mis. `{ status: "TIDAK_AKTIF" }`) agar detail & katalog bisa menampilkan pesan T-016c |

## Dari T-032 (aturan diskon & gratis ongkir, branch `task/T-032-diskon-gratis-ongkir`) — 7 Des

Rincian di `docs/spec/T-032-diskon-gratis-ongkir.md`. Agen tidak mengisi aturan, nilai diskon, kuota, minimal belanja, subsidi, maupun β (batas bawah K-16); semua kosong bawaan. **Merge setelah #49 (T-023) dan #50 (T-031)** (migrasi 0013).

| # | Keputusan | Pemilik | Status |
|---|---|---|---|
| DS-01 | Diskon (P-15 "tidak menumpuk") dan gratis ongkir: boleh ada **satu diskon + satu gratis ongkir** di tagihan yang sama, asal pagar gabungan (potongan + subsidi) lolos K-16? Dokumen hanya melarang diskon menumpuk | Efan | belum — DEFAULT kini: boleh berdampingan (keputusan #4 menyebut "diskon + gratis ongkir" bersama dalam satu pagar); antar-diskon tetap satu (potongan terbesar setelah pagar, seri → id) |
| DS-02 | Backlog menyebut "minimal belanja" untuk diskon, keputusan #4 hanya untuk gratis ongkir. Bila diisi, dasar hitung minimal belanja diskon apa? | Efan | belum — DEFAULT kini: kolom `aturan_diskon.minimal_belanja_rp` (opsional, kosong bawaan) dibanding **jumlah harga barang dalam cakupan aturan, sebelum diskon** (selaras K-23). Gratis ongkir tetap sesudah diskon (P-13) atas seluruh barang |
| DS-03 | "Level" pada aturan = level **member akun** (`akun.jenis_pelanggan`: PERORANGAN → `SATUAN`, MITRA_GROSIR, FRANCHISE) atau level **harga baris** (harga satuan vs Belanja Bareng)? | Efan + Randy | belum — DEFAULT kini: level member (keputusan #4 "level member" untuk gratis ongkir). Katalog anonim dianggap PERORANGAN. Pembeli perorangan di grup tetap kena aturan "Perorangan" walau membayar harga Belanja Bareng |
| DS-04 | U-09 masih terbuka: chip promo di kartu | Efan | belum — DEFAULT kini (rekomendasi U-09): **label saja + "s.d. tanggal"**, tanpa nominal & tanpa harga setelah promo. Label = `label_tampil` admin (kolom baru, maks 40 karakter) atau "Promo". Chip disembunyikan bila semua satuan produk pasti terblokir pagar, kuota habis, di luar periode, level non-perorangan, atau zona tidak cocok. Gratis ongkir tidak ditampilkan di kartu |
| DS-05 | Ruang lingkup PG-3 per baris: bila satu baris tidak bisa menerima bagian diskonnya (sudah di batas), sisa bagian **tidak dipindah** ke baris lain (engine-harga §6.1.4), sehingga potongan total bisa lebih kecil dari nilai aturan | Efan | belum — DEFAULT kini: tidak dipindah (konservatif). Peringatan admin `PROMO_DIBATASI` per SKU |
| DS-06 | Aktivasi aturan saat **β (K-16) belum diatur pemilik**: K-16 menetapkan 5 %, tetapi aturan sesi melarang agen mengisi angka. Siapa mengisi `promo.batas_bawah_bp`? | Efan (owner) | belum — DEFAULT kini: gagal tertutup — aturan hanya bisa disimpan nonaktif, evaluasi tidak memberi potongan, katalog tanpa chip. Owner mengisi lewat panel (izin `konfigurasi.ubah`, nilai keputusan K-16 = 500 bp) |
| DS-07 | Kuota setelah tagihan **LUNAS lalu grup batal/refund** (K-45, K-29): kuota tetap terpakai atau kembali? | Efan | belum — DEFAULT kini: tetap TERPAKAI (dokumen hanya menyebut pelepasan saat tagihan kedaluwarsa/batal). Tagihan DIGANTI (K-37) membawa reservasinya ke tagihan gabungan |
| DS-08 | Cakupan ZONA tidak bisa digabung dengan PRODUK/KATEGORI dalam satu aturan (skema T-004: satu `cakupan_jenis`). Perlu kombinasi "kategori X di zona Y"? | Efan + Operations | belum — DEFAULT kini: tidak bisa (buat aturan ZONA terpisah). Bila perlu: kolom filter `zona_ids` (migrasi expand) |
| DS-09 | Pratinjau dampak memakai keranjang terburuk (1 unit satuan itu saja) dan menolak aktivasi hanya bila **semua** satuan terdampak terblokir (engine-harga §6.4). Aturan nominal besar akan tampil "dipotong pagar" untuk banyak SKU murah | Efan | belum — DEFAULT kini: seperti tertulis; aturan tetap bisa aktif dengan daftar peringatan |
| DS-10 | Izin: aturan promo = izin baru `promo.ubah` (owner & admin); β = `konfigurasi.ubah` (owner saja). Izin lama `harga.ubah` (keterangan seed menyebut "aturan promo") tidak dipakai untuk promo | Joseph | belum — DEFAULT kini: seperti tertulis |
| DS-11 | (Security Auditor, CWE-203; dikoreksi putaran 3) **Oracle margin.** (a) Chip kartu: chip disembunyikan bila SEMUA satuan produk pasti terblokir pagar β. Ada/tidaknya chip pada produk dalam cakupan aturan membocorkan produk yang marginnya ≤ β, **tanpa perlu mengetahui nilai aturan** (cukup membandingkan chip antar produk). (b) Checkout T-033: potongan per baris yang DIBATASI pagar mengungkap lantai `modal × (1+β)` baris itu (pembeli bisa menghitung modal dari harga − potongan). (c) Pratinjau dampak admin: status AMAN/DIBATASI/TERBLOKIR per SKU menjadi oracle modal bila `promo.ubah` diberikan ke peran tanpa akses modal | Randy + Efan (+ Joseph untuk c) | belum — DEFAULT kini: (a) chip disembunyikan untuk produk terblokir; (b) T-033 menampilkan potongan hanya sebagai TOTAL tagihan (K-21), rincian per baris hanya untuk cek modal dan tidak dikirim ke pembeli; (c) `promo.ubah` hanya untuk peran yang juga boleh melihat modal (owner/admin seed). Alternatif (a): chip untuk semua produk dalam cakupan (tanpa oracle, tetapi bisa menjanjikan potongan 0) |

## Dari T-033a (job TTL tagihan J-01, branch `task/T-033a-ttl-tagihan`) — 7 Des

Rincian di `docs/spec/T-033a-ttl-tagihan.md`. Tidak ada angka bisnis yang diisi agen.

| # | Keputusan | Pemilik | Status |
|---|---|---|---|
| TT-01 | Nilai `pembayaran.tenggang_detik` (masa tenggang teknis setelah `kedaluwarsa_pada` sebelum J-01 mengedaluwarsakan, K-47) | Joseph (+ Randy untuk K-47) | belum — kosong = J-01 **gagal tertutup** (tidak ada tagihan dikedaluwarsakan) + alert `TTL_KONFIGURASI` per jam. Rekomendasi: nilai kecil (puluhan detik), diisi sebelum pilot |
| TT-02 | `invoice.ttl_menit` kosong juga membuat J-01 berhenti (gagal tertutup), walaupun J-01 memakai snapshot `invoice.kedaluwarsa_pada` | Joseph | belum — DEFAULT seperti sekarang (konsisten dengan penerbit tagihan yang juga butuh nilai ini). Alternatif: J-01 hanya mensyaratkan tenggang |
| TT-03 | Grup dengan akun lunas < syarat dibatalkan **segera setelah tagihan terakhir kedaluwarsa** (sebelum cut-off), bukan menunggu J-05 | Randy | belum — DEFAULT mengikuti `pembayaran.md` §7 langkah 5 & K-12 (memakai fungsi T-023 yang sama). Syarat terpenuhi/DITAHAN tetap diputuskan J-05 saat cut-off |
| TT-04 | Tagihan dengan pembayaran NOMINAL_TIDAK_COCOK tidak pernah dikedaluwarsakan otomatis (tetap DITERBITKAN sampai admin, K-58), sehingga grup tertahan + `CUTOFF_TERTAHAN` | Randy + Joseph | belum — rekomendasi: aksi admin T-039 "tutup tagihan" (I5 + `SALDO_BALIK`) dengan four-eyes; sampai itu alert per jam |
| TT-05 | Penyimpanan alert sementara di `log_audit ALERT_{kode}` + advisory lock (tanpa migrasi); kanal alert = log terstruktur level error | Joseph | belum — rekomendasi: T-041 membuat `alert_operasional` (UK kode, ref, jam_WIB) + WA-31, lalu `buatPencatatAlert` dipindah ke sana |
| TT-06 | Grup batal oleh J-01 tercatat `log_audit CUTOFF_GRUP_BATAL` (dari fungsi T-023) + `TTL_GRUP_BATAL`; `grup.alasan_status = KURANG_AKUN_LUNAS` sama dengan jalur cut-off | Joseph | belum — DEFAULT seperti sekarang; laporan (T-041) membedakan lewat `TTL_GRUP_BATAL` |
| TT-07 | J-01 hanya berjalan bila gateway pembayaran aktif (GET wajib sebelum kedaluwarsa); dengan `PEMBAYARAN_GATEWAY=nonaktif` (dev) tagihan tidak pernah kedaluwarsa | Joseph | belum — DEFAULT seperti sekarang (gagal tertutup); alert `CUTOFF_TERTAHAN` tetap jalan |
| TT-08 | Tagihan dengan pembayaran tanpa `xendit_ref` hanya dikedaluwarsakan bila pencarian `reference_id` Xendit menjawab "tidak ada" secara sah (endpoint tidak terdokumentasi, X-05). Bila endpoint itu tidak tersedia di production, tagihan tersebut tertahan + alert `TTL_XENDIT` | Joseph | belum — rekomendasi: verifikasi endpoint pencarian di sandbox (X-01/X-05). Bila memang tidak ada, admin menutup manual lewat T-039 setelah memeriksa dasbor Xendit |
| TT-09 | Koneksi DB diputus server saat transaksi aktif (`pg_terminate_backend`, restart) sempat menjadi `uncaughtException` (pg-pool hanya memasang listener untuk klien idle) | Joseph | **diperbaiki di T-033a R2**: listener `error` per klien di `buatDb` (koneksi.ts). Catatan untuk task jsonb/#45: perilaku ini berlaku untuk API & worker |

## Dari T-033b (checkout backend: penerbitan tagihan, branch `task/T-033b-checkout-tagihan`) — 12 Des

Rincian di `docs/spec/T-033b-checkout-tagihan.md`. Agen tidak mengisi angka bisnis (harga, margin, biaya admin, minimum belanja, TTL, β, tarif). **Merge setelah #52 (T-032) dan #53 (T-033a)** (migrasi 0014).

| # | Keputusan | Pemilik | Status |
|---|---|---|---|
| CK-01 | LG-01: API buat/gabung/pilih tujuan menerima `{ jenis: "DROP_POINT", dropPointKode }` (server memetakan kode → id, zona wajib = zona grup). Drop point bawaan di web (pusat zona) belum dipilih | Joseph (+ Efan untuk bawaan) | belum — DEFAULT kini: API siap; tombol "Ikut grup" web diaktifkan di T-033c dengan drop point pusat zona sebagai bawaan (rekomendasi LG-01) |
| CK-02 | O-03 tanpa sumber rute multi-titik (O-02): ongkir grup = satu kiriman, berat Σ semua peserta antar rumah, jarak = jarak **terjauh** gudang penerima → alamat | Efan (+ Operations) | belum — DEFAULT seperti tertulis. Alternatif: Σ ongkir per alamat (lebih mahal bagi pembeli) |
| CK-03 | "Pakai Poin NEKAT" untuk tagihan mode SENDIRI: host memilih lewat tombol Terbitkan (tagihannya sendiri), anggota memilih saat menekan Siap (`keranjang.pakai_saldo`, 0014) | Randy | belum — DEFAULT seperti tertulis; bawaan tidak memakai saldo |
| CK-04 | Cek stok saat terbit memakai snapshot lokal `stok_lokasi` dikurangi reservasi AKTIF (di dalam kunci), bukan konfirmasi Gudang langsung (F-20/H14). Data basi (mode gudang) → tahan "stok sedang dicek"; konfirmasi riil tetap di cut-off | Joseph | belum — DEFAULT seperti tertulis |
| CK-05 | Job `tagihan-ttl` dengan `startAfter` tidak dijadwalkan saat terbit (API tidak punya pg-boss); sapuan J-01 tiap menit jadi jalur utama (telat ≤ ±1 menit + tenggang) | Joseph | belum — rekomendasi: cukup untuk pilot; bila perlu, outbox `JADWAL_TTL` disapu worker |
| CK-06 | Rincian PPN (G-04/K-28): baris bebas PPN = 0; baris kena PPN `ppn_baris_rp`/`ppn_rp` NULL + status `MENUNGGU_KONSULTAN` sampai aturan sub-rupiah dari konsultan pajak. Total tidak berubah (harga sudah termasuk PPN) | Efan (+ konsultan pajak) | belum — wajib sebelum produk kena PPN tayang (K-46) |
| CK-07 | Kontrak lantai harga DB: CHECK φ/β 0014 hanya berlaku bila snapshot φ terisi (expand-only). Jadikan φ NOT NULL untuk baris BARANG setelah semua penulis (fixture uji lama) mengisinya | Joseph | belum — rekomendasi: migrasi kontrak setelah T-034 |
| CK-08 | I6 (host pindah ke "bayar semua" SETELAH tagihan SENDIRI terbit: SALDO_BALIK anggota + batal pembayaran Xendit lama) belum dibangun; host memilih cara bayar sekali saat terbit (K-17 "langsung disatukan" sudah dibangun) | Randy + Joseph | belum — DEFAULT: tidak bisa pindah setelah terbit |
| CK-09 | `kuotasi_ongkir`/`kuotasi_invoice`/`penanggungan_ongkir` belum ditulis; rincian ongkir (armada, unit, sisa pecahan O-01) dicatat di `log_audit CHECKOUT_TAGIHAN_TERBIT` | Joseph (+ Operations) | belum — rekomendasi: ditulis di T-040 bersama ONG-06 |
| CK-10 | Ongkir tidak bisa dihitung (tarif/armada kosong, alamat tanpa titik) saat host menekan Terbitkan → penerbitan ditolak 503 (anggota antar rumah diminta pindah ke drop point); pengalihan otomatis O-08 hanya untuk terbit otomatis K-39 | Randy + Efan | belum — DEFAULT seperti tertulis (tidak mengubah pilihan pembeli diam-diam) |
| CK-11 | (Putaran 1, probe P11) Persetujuan "Siap" vs nominal: anggota menyetujui total perkiraan saat menekan Siap (`keranjang.siap_total_rp`); perubahan isi/anggota/tujuan siapa pun mencabut Siap semua anggota. Bila saat terbit total anggota > yang disetujui (mis. harga GRUP → SATUAN karena konfigurasi/harga berubah), apa yang dilakukan? | Randy | belum — DEFAULT kini (paling aman untuk uang): tagihan tetap terbit **tanpa memakai saldo** anggota itu (ia membayar sendiri atau membiarkan kedaluwarsa, K-12), dicatat `saldoTidakDipakai`. Alternatif: tolak seluruh penerbitan `CHECKOUT_BERUBAH` (lebih ketat, tetapi satu perubahan harga menahan grup). Putaran 2 (probe R4): anggota mengirim `totalDilihatRp` saat Siap dan host `totalDisetujuiRp` saat terbit (wajib bila bayar semua/pakai saldo); beda dengan hitungan server → 409. Nilai klien hanya batas atas persetujuan |
| CK-12 | Syarat J-04/K-39: anggota yang Siap-nya dicabut oleh perubahan anggota LAIN (keranjang, gabung/keluar, tujuan) dalam N menit terakhir tidak dikeluarkan otomatis, agar pencabutan massal tidak menjadi cara mengeluarkan orang (DoS) | Randy (+ Joseph untuk N) | belum — rekomendasi: catat `siap_dicabut_pada` + penyebab; N di konfigurasi (tidak diisi agen); ditegakkan saat J-04 dibangun |
| CK-13 | Performa `snapshotSegar`: penerbitan menyusun seluruh katalog gudang tanpa cache | Joseph | belum — rekomendasi: batasi ke satuan jual grup atau gabungkan permintaan serentak per gudang (single-flight) sebelum beban pilot naik |
| CK-14 | (T-033c putaran 2) Host menerbitkan mode SENDIRI tanpa saldo: kontrak T-033b tidak mewajibkan `totalDisetujuiRp`, jadi server tidak menegakkan persetujuan total host di mode itu (total tagihan host sendiri bisa berubah antara layar dan terbit). Web kini tidak menampilkan nominal di tombol "Terbitkan tagihan" mode itu agar tidak terkesan menyetujui angka tertentu | Joseph (+ Randy) | belum — rekomendasi: server menerima & menegakkan `totalDisetujuiRp` di **semua** mode (409 `CHECKOUT_BERUBAH` bila beda), lalu web menampilkan nominal lagi di semua mode |

## Dari T-033c (UI checkout grup + "Ikut grup"/"Buat grup" di web, branch `task/T-033c-ui-checkout`) — 13 Des

Rincian di `docs/spec/T-033c-ui-checkout.md`. Agen tidak mengisi angka bisnis; semua nominal di UI berasal dari pratinjau server T-033b. **Merge setelah #54 (T-028) dan #55 (T-033b)**.

| # | Keputusan | Pemilik | Status |
|---|---|---|---|
| CU-01 | Drop point bawaan web (CK-01/LG-01) = drop point **pertama** di daftar zona `GET /api/zona` (konvensi config lokasi = drop point pusat zona, sama dengan `zona.drop_point_pusat_id` dari sinkron T-015b), bukan drop point terdekat hasil cek lokasi yang tersimpan di HP. Pembeli boleh memilih drop point lain dalam zona | Efan (+ Joseph) | belum — DEFAULT seperti tertulis. Alternatif: bawaan = drop point terdekat (dari `POST /api/zona/cek`) |
| CU-02 | API baru minimal `GET /api/grup/slot-kirim?zona=KODE` (sesi pembeli) untuk layar Buat Grup: slot DIBUKA zona aktif yang lolos `cekSlotBolehGabung` (maks 10, urut cut-off). Usulan T-008 `GET /zona/{id}/slot-kirim?untuk=` (dengan `bisaDipilih`/`alasan`/kapasitas) belum dibangun | Joseph | belum — DEFAULT: endpoint minimal ini; slot tempat akun sudah punya grup ditandai di klien dari `GET /api/grup/saya` (U-03) |
| CU-03 | Antar ke rumah belum bisa dipilih di web (belum ada API alamat): opsi tampil nonaktif "Segera hadir". Checkout web hanya drop point | Randy + Joseph | belum — rekomendasi: API alamat (buat/daftar, titik peta, zona) di task tersendiri; UI cukup menambah opsi di `PilihDropPoint` |
| CU-04 | Rute checkout grup = `/checkout/:kode` (H-09 per grup). `/checkout` tanpa kode tetap "sedang disiapkan" (checkout non-grup menunggu F-27) | Randy | belum — DEFAULT seperti tertulis |
| CU-05 | "Pakai Saldo NEKAT" sebelum Siap: klien tidak menghitung saldo dipakai (aturan tanpa hitungan di klien). Perkiraan saldo dipakai/sisa bayar hanya ditampilkan bila server sudah menghitungnya dengan saldo (anggota yang sudah Siap dengan saldo; host mode bayar semua); selain itu catatan "dipotong saat tagihan terbit, paling banyak sebesar tagihanmu" | Randy | belum — rekomendasi: pratinjau menerima `?pakaiSaldo=1` agar perkiraan tampil sebelum Siap |
| CU-06 | Host menerbitkan dengan konfirmasi dua langkah (kartu "Terbitkan tagihan sekarang?" + total yang dibayar host). Kunci idempotensi dibuat sekali per niat terbit dan dipakai ulang saat dicoba lagi | Randy | belum — DEFAULT seperti tertulis |
| CU-07 | Layar Buat Grup belum punya nama grup (LG-04) dan barang dari detail produk belum ikut otomatis (DP-04/U-03); setelah dibuat pembeli diarahkan ke H-05 untuk mengajak tetangga | Randy | belum — ikuti LG-04 & U-03 |
| CU-08 | Anggota tanpa tagihan setelah terbit melihat "Tidak ada tagihan untukmu … Tagihanmu dibayar oleh host" karena pratinjau tidak membedakan "host bayar semua" dan "tidak berbelanja" | Joseph | belum — rekomendasi: pratinjau mengirim `caraBayar` grup setelah terbit |

## Dari T-035 (status pesanan + notifikasi WhatsApp, branch `task/T-035-status-pesanan`) — 13 Des

Rincian di `docs/spec/T-035-status-pesanan.md`. Agen tidak mengisi angka bisnis; offset/jam pengingat & batas kirim = DEFAULT SEMENTARA T-010 (N-04, N-05, N-09) yang masih menunggu keputusan. **Merge setelah #56**. Migrasi 0015.

| # | Keputusan | Pemilik | Status |
|---|---|---|---|
| SP-01 | Opt-in WA (N-13) diberlakukan untuk **semua** template pembeli, termasuk transaksi kritis (tagihan terbit, pengingat bayar, grup batal). Tanpa opt-in tidak ada WA sama sekali; info tetap di H-11 | Randy (+ hukum) | belum — DEFAULT seperti tertulis (T-010 §2.1). Alternatif: izinkan template utility transaksional tanpa opt-in bila kebijakan Meta & hukum membolehkan |
| SP-02 | Tombol URL WA ke pesanan memakai `/pesanan/{peserta_id}` (H-11), bukan `/p/{id}` (T-010 §1.1), karena `/p/:slug` sudah dipakai detail produk H-03 | Randy + Joseph | belum — DEFAULT `/pesanan/{id}`; template berisi tombol tetap menunggu domain (#6) |
| SP-03 | Satu kunci pesan = paling banyak satu kiriman. Timeout/jaringan putus ke Meta (hasil tidak diketahui) dan pengirim yang mati di tengah panggilan → pesan **tidak dikirim ulang** (GAGAL `HASIL_TIDAK_DIKETAHUI`), sehingga sebagian kecil pesan bisa hilang tetapi tidak pernah ganda. Hanya 5xx/429 eksplisit yang diulang | Joseph | belum — DEFAULT seperti tertulis (pola W-07). Alternatif: ulang juga timeout (pesan bisa ganda) |
| SP-04 | Nama grup di WA selalu "Belanja Bareng" sampai grup punya nama terfilter (LG-04) | Randy | belum — ikuti LG-04 |
| SP-05 | Belum dibangun: jeda 6 dtk per penerima, anggaran harian WA (`wa.anggaran_harian_pesan`), laju bersama OTP (`wa_laju`), webhook status (J-20), sinkron template (J-15). Laju hanya per proses (`WA_KIRIM_PER_DETIK`, DEFAULT 20) | Joseph | belum — rekomendasi: dibangun bersama webhook WA sebelum production (N-03/W-04 juga wajib) |
| SP-06 | J-02 (pengingat bayar WA-03a) memakai sapuan tiap menit atas tagihan DITERBITKAN di jendela `kedaluwarsa − 15 mnt`, bukan job per tagihan `startAfter` (API tidak punya pg-boss, sama seperti CK-05) | Joseph | belum — DEFAULT seperti tertulis |
| SP-07 | Worker tanpa `WA_MODE` → pengirim & pengingat WA tidak didaftarkan (peringatan saat start). API production sudah wajib `WA_MODE=meta`, jadi env bersama tetap aman | Joseph | belum — rekomendasi: env deploy worker = env API (satu secret store) |
| SP-08 | Jeda kirim (galat token/kebijakan Meta = semua; galat template = per template) disimpan di tabel `wa_jeda` dan dibuka **manual** dengan menghapus barisnya; belum ada tombol panel | Joseph | belum — rekomendasi: tombol "Buka jeda WA" di panel admin (izin owner, `log_admin`) |
| SP-09 | H-11: alamat rumah tidak ditampilkan di detail pesanan (cukup "Diantar ke alamatmu"); waktu langkah Dikunci/Disiapkan/Diantar/Diterima kosong sampai status antar T-039 dicatat; anggota non-pembayar di mode host tidak melihat nominal tagihan gabungan (K-32/K-37) | Randy | belum — DEFAULT seperti tertulis |

## Dari T-039 (admin grup & pesanan, branch `task/T-039-admin-grup-pesanan`) — 13 Des

Rincian di `docs/spec/T-039-admin-grup-pesanan.md`. Agen tidak mengisi angka bisnis dan tidak membuat aturan uang baru: tindakan uang memakai fungsi T-021/T-023 yang sudah ada. **Merge setelah #56 (T-033c)**; migrasi 0016 (0015 dipakai T-035).

| # | Keputusan | Pemilik | Status |
|---|---|---|---|
| AG-01 | Izin baru per tindakan: `grup.lihat`, `grup.lepas_tahan`, `grup.batalkan`, `slot.batalkan`, `pesanan.lihat`, `pesanan.ekspor` (memakai `tinjauan.tangani` & `pii.lihat` dari seed). Peran mana yang memegangnya? | Joseph (+ Randy) | belum — DEFAULT: owner & admin (sama dengan `grup.kelola`). Rekomendasi: `grup.batalkan` & `slot.batalkan` hanya owner + peran operasional senior; `pesanan.ekspor` tidak untuk peran CS |
| AG-02 | Tindakan untuk tinjauan `PEMBAYARAN_YATIM`, `NOMINAL_TIDAK_COCOK`, `INVOICE_FINAL_BELUM_LUNAS` ("tutup tagihan" + `SALDO_BALIK`, koreksi saldo four-eyes) belum ditetapkan (K-58, TT-04, TT-08, WH-05) | Randy + Joseph | belum — DEFAULT: hanya bisa DILIHAT di antrean, tanpa tombol. Rekomendasi TT-04: aksi "tutup tagihan" four-eyes di T-039b setelah K-58 diputuskan |
| AG-03 | Pelepasan `DANA_DITAHAN` (A11): F-10 menahan dana akun curang, tetapi kapan & ke mana dana dilepas (akun masih beku → ledger menolak kredit) belum ditetapkan | Randy + Joseph | belum — DEFAULT: tidak ada tombol; tinjauan hanya dilihat. Rekomendasi: lepas hanya setelah akun AKTIF kembali, kunci `refund:{peserta}:GRUP_BATAL:{grup}` yang sama, four-eyes |
| AG-04 | Kapasitas slot pengganti saat F-21: `pemakaian_slot` belum ada (T-040), jadi Σ muatan slot tujuan tidak bisa dihitung | Efan (+ Operations) | belum — DEFAULT: slot tujuan tanpa kapasitas → grup dipindah; berkapasitas → grup masuk "perlu slot lain" kecuali admin mencentang "abaikan kapasitas" (alasan + log, doc §5.4 mengizinkan override tercatat) |
| AG-05 | Permintaan picking (`picking:{grup}:v1`) grup yang dipindah F-21 masih memuat jadwal slot lama | Joseph (+ tim Gudang) | belum — DEFAULT: tidak diubah; `log_audit SLOT_DIBATALKAN.pickingPerluUlang` mencatat jumlahnya. Rekomendasi: T-040 menerbitkan `picking:{grup}:v2` bila slot berubah |
| AG-06 | Data peserta untuk admin: tanpa `pii.lihat` hanya label ("Anggota 2"); dengan `pii.lihat` inisial ("B***") + HP tersamar. Nomor HP/alamat penuh (untuk CS/kurir) belum ditampilkan | Joseph + Randy (+ hukum) | belum — DEFAULT seperti tertulis. Rekomendasi: tampil-penuh per peserta lewat tombol tercatat di `log_admin` bersama daftar antar O-12 (T-040) |
| AG-07 | Isi ekspor pesanan: nomor tagihan, kode grup, status, zona, jadwal, jumlah peserta, total, saldo dipakai, waktu terbit/lunas — tanpa nama/HP/alamat/ID akun; maks 5.000 baris per unduhan; setiap unduhan tercatat | Efan + Joseph | belum — DEFAULT seperti tertulis; kolom tambahan (mis. biaya admin, ongkir) bila keuangan butuh |
| AG-08 | Pembatalan slot SEBELUM harga dikunci (O-10), slot dengan grup DITAHAN, dan grup DIPROSES tidak diatur F-21 | Randy | belum — DEFAULT: ditolak dengan pesan (O-10 menunggu; DITAHAN diselesaikan dulu lewat G7/G8). Slot kosong boleh dibatalkan |
| AG-09 | "Anggota boleh minta batal → saldo pembayar" (F-21 langkah 4, `refund:{peserta}:SLOT_BATAL:{slot}`) adalah alur PEMBELI dan belum dibangun; nominal setelah cut-off (Σ nilai baris − yang sudah kembali via ALOKASI/SELISIH) perlu ditegaskan | Randy (+ Joseph) | belum — rekomendasi: task terpisah (halaman pesanan pembeli + tombol dari WA-16) dengan nominal = dana peserta yang tersisa, dijaga pagar ledger per peserta |
| AG-10 | Lepas tahanan (G7) diproses worker (butuh InventorySource + engine harga di luar transaksi), bukan seketika; hasil lain selain kunci harga (mis. akun lunas < 3) membuat grup TETAP DITAHAN, bukan dibatalkan otomatis | Randy | belum — DEFAULT seperti tertulis (G7 hanya mengunci harga; batal = G8 terpisah). Stok/data luar sementara gagal 5× → permintaan GAGAL, admin bisa mengajukan lagi |
| AG-11 | Batas tahan F-13 (J-10) memakai `slot_kirim.menit_siap_picking` (kolom baru 0016, kosong); kosong → batas = awal slot. Siapa mengisi & lewat panel apa? | Efan (Operations) | belum — DEFAULT T-010: awal slot; panel menampilkan "waktu siap picking belum diisi". Pengisian lewat panel slot (T-040/T-006 lanjutan) |
| AG-12 | Tinjauan `GRUP_DITAHAN` grup yang dibatalkan otomatis J-10 tetap TERBUKA (CHECK tabel mewajibkan admin penanggung) | Joseph | belum — DEFAULT: admin menutup catatan (izin `tinjauan.tangani`, alasan, tanpa uang). Alternatif: migrasi melonggarkan CHECK untuk penutupan sistem |
| AG-13 | Template WA-16 `slot_dipindah` ditulis ke outbox (kunci T-010 §2.1) dan dipetakan pengirim WA T-035 (katalog `slot_dipindah_v1`, parameter `slotTujuanId`) | Joseph | putaran 1: T-035 sudah di-merge ke branch ini; katalog memuat `slot_dipindah`. Tetap perlu persetujuan template di Meta |
| AG-14 | Teks `{{alasan}}` WA-08/08b saat grup DITAHAN dibatalkan otomatis oleh batas tahan F-13 (J-10, `alasan_status = DITAHAN_KEDALUWARSA`) | Randy | belum — DEFAULT: memakai teks tetap T-010 §1.5 "pesanan tidak dapat diproses" (`TEKS_ALASAN_BATAL_WA`); tanpa teks baru. Mohon persetujuan teks |

## Dari T-040 (picking & daftar antar pasca cut-off, branch `task/T-040-picking-daftar-antar`) — 14 Des

Dokumen diam soal butir di bawah; agen memakai DEFAULT agar kode berjalan, keputusan tetap di manusia. Rincian: `docs/spec/T-040-picking-daftar-antar.md` §9.

| ID | Pertanyaan | Pemilik | Status |
|---|---|---|---|
| PK-01 | Kapan grup HARGA_TERKUNCI → DIPROSES (G12 "picking diterima INV"): saat InventorySource menjawab DITERIMA/DUPLIKAT (permintaan diterima), atau menunggu konfirmasi "selesai dipicking" dari Gudang (belum ada di kontrak T-009)? | Joseph (+ tim Gudang, I-01) | belum — DEFAULT: saat permintaan diterima (DITERIMA/DUPLIKAT), di transaksi yang sama dengan outbox TERKIRIM. Mode lokal sama (daftar picking internal dibuat = diterima) |
| PK-02 | Status paket: dokumen hanya memuat DIPROSES → DIKIRIM / SIAP_DIAMBIL → DITERIMA. Agen menambah status paket awal `DIKEMAS` (= peserta DIPROSES, langkah "Disiapkan" H-11). Perlu status terpisah "sudah dikemas" vs "sedang dipicking"? | Randy (+ Operations) | belum — DEFAULT: satu status DIKEMAS sejak picking diterima |
| PK-03 | Paket per peserta (satu penerima = satu paket) walau mode HOST bayar semua; nomor paket = urut bergabung di grup (`{kode_grup}-{n}`) | Randy | belum — DEFAULT seperti tertulis |
| PK-04 | Status DITOLAK (penerima menolak paket saat diantar) belum punya alur; panel tidak menyediakannya. "Tidak diambil di drop point" kini dibangun mengikuti F-28 (lihat PK-13) | Randy | belum — DEFAULT: tanpa tombol DITOLAK sampai aturan uang/barang kembali ditetapkan |
| PK-05 | Muatan armada daftar antar: first-fit-decreasing per PAKET (paket tidak dibelah antar unit); paket > armada terbesar → "belum mendapat armada" untuk diatur manual. Barang drop point ikut dimuat (dari gudang ke drop point) | Efan (Operations) | belum — DEFAULT seperti tertulis |
| PK-06 | Penugasan ulang daftar antar oleh admin (versi `sumber = ADMIN`) belum dibangun; tabel sudah mendukung versi | Efan (+ Joseph) | belum — rekomendasi: task lanjutan bila pilot butuh |
| PK-07 | Izin baru `pengiriman.lihat` & `pengiriman.ubah_status` dipetakan ke owner & admin (seperti AG-01). Unduh/cetak berisi nama, HP & alamat memakai izin `pii.lihat` yang sudah ada **+ TOTP ulang** (pola T-039, satu langkah sekali pakai); tandai TIDAK_DIAMBIL juga TOTP ulang (status akhir). Transisi kirim lain tanpa TOTP ulang (frekuensi tinggi, tidak menggerakkan uang, sesi sudah ber-TOTP) | Joseph (+ hukum, O-12) | belum — DEFAULT seperti tertulis |
| PK-08 | Isi unduhan berkontak (O-12 "data minimum"): antar rumah = nama panggilan, HP, alamat teks, patokan, catatan kurir; serah drop point / antar gagal = nama samaran saja tanpa HP. Koordinat tidak disertakan | Joseph + Randy (+ hukum) | belum — DEFAULT seperti tertulis |
| PK-09 | Antar gagal (O-11 DEFAULT) memindah paket ke drop point **pusat zona** grup (`zona.drop_point_pusat_id`); zona tanpa drop point → admin tidak bisa menandai antar gagal | Randy (+ Operations) | belum — DEFAULT seperti tertulis |
| PK-10 | Daftar antar disusun setelah slot DITUTUP; selama masih ada picking yang diulang (MENUNGGU), penyusunan menunggu sampai waktu siap picking (`menit_siap_picking`, kosong → awal slot). Grup yang menyusul (mis. lepas tahanan G7, picking pulih) menambah versi baru | Efan (Operations) | belum — DEFAULT seperti tertulis |
| PK-11 | Kode ambil drop point (ongkir-slot §8: acak per paket, disimpan hash, dicocokkan saat serah) BELUM dibangun: hash saja tidak bisa ditampilkan ulang ke pembeli (N-10: kode hanya di aplikasi) sehingga perlu penyimpanan terenkripsi + halaman pembeli. WA-13 menyebut "kode ambil dari aplikasi" | Randy + Joseph | belum — rekomendasi: task terpisah (enkripsi AES-GCM seperti `daftar_tunggu.hp_enc` + tampilan H-11 + pencocokan di panel); sampai itu teks WA-13 perlu disesuaikan atau ditahan |
| PK-12 | Permintaan picking v2 untuk grup yang dipindah slot (AG-05) tidak dibuat; panel hanya menandai "jadwal di permintaan gudang masih jadwal lama" | Joseph (+ tim Gudang) | belum — mengikuti AG-05 |
| PK-13 | "Tidak diambil" (F-28): agen menambah status paket akhir `TIDAK_DIAMBIL` dari SIAP_DIAMBIL (drop point / antar gagal). F-28 "dianggap berhasil diterima" ditafsirkan: peserta → DITERIMA (bukan status peserta `TIDAK_DIAMBIL` yang di halaman pembeli tampil "Tidak diterima"), G13 menghitungnya selesai, **tanpa refund/ledger**, **tanpa WA** (katalog T-035 tidak punya template). Belum ditetapkan: batas hari sebelum boleh ditandai, nasib fisik barang (kembali ke gudang / disimpan / dimusnahkan), biaya simpan, perlu tidaknya WA pemberitahuan | Randy (+ Operations) | belum — DEFAULT: admin boleh menandai kapan saja setelah SIAP_DIAMBIL (alasan + TOTP, tercatat); tanpa uang & tanpa WA |
| PK-14 | `kuotasi_ongkir`/`penanggungan_ongkir` (CK-09, rekomendasi "ditulis di T-040") belum ditulis: angka per anggota bergantung pada K-44 (sisa pembagian ongkir) yang masih terbuka, dan ONG-06 (batas unit) belum diputuskan. Daftar antar memakai armada/berat paket saja (tanpa rupiah) | Joseph + Randy | belum — rekomendasi: ditulis bersama T-041 setelah K-44 diputuskan (migrasi expand terpisah) |

## Dari T-037 (panel admin Harga & Margin, branch `task/T-037-admin-harga`) — 19 Des

Rincian di `docs/spec/T-037-admin-harga.md`. Agen tidak mengisi angka harga/margin/modal/β; semua isian kosong sampai pemilik mengisi. Migrasi **0018** (0017 dipakai T-040): **merge setelah T-040** (branch ini sudah memuat merge `task/T-040-picking-daftar-antar`, sehingga jurnal 0016 → 0017 → 0018 berurutan).

| # | Keputusan | Pemilik | Status |
|---|---|---|---|
| AH-01 | Pagar harga juga di DB (mengubah M9 T-004 "pagar lintas baris hanya di domain"): constraint trigger `harga_level_pagar` (saat commit) menolak harga RUPIAH ≤ modal efektif dan urutan Satuan ≥ Mitra Grosir ≥ Franchise. PPN, pecahan, dan pagar kemasan (P-14) tetap hanya di domain. Perubahan MODAL (sinkron Gudang/timpaan) sengaja tidak diblokir: produk menjadi tidak tayang (gagal tertutup) | Joseph | belum — DEFAULT seperti tertulis |
| AH-02 | P-22 "pagar KETAT": di panel & DB urutan level juga berlaku untuk level yang **belum aktif** (Franchise Fase 1) → ditolak, bukan peringatan + konfirmasi. Engine katalog tetap menandai `PAGAR_LEVEL_NONAKTIF` sebagai peringatan untuk data dari jalur lain | Efan | belum — DEFAULT ditolak |
| AH-03 | Harga di bawah/sama dengan modal ditolak di SEMUA level, termasuk Franchise yang belum aktif (CLAUDE.md "tidak ada harga di bawah modal", P-16, K-41) | Efan | belum — DEFAULT seperti tertulis |
| AH-04 | Simpan DITOLAK untuk `HARGA_PECAHAN` (persen menghasilkan pecahan rupiah) dengan saran "isi harga Rupiah", bukan disimpan sebagai "perlu ditinjau" (K-28 untuk data dari sumber lain/CSV tetap antrean tinjauan). Tanpa pembulatan (H6) | Efan | belum — DEFAULT ditolak di panel |
| AH-05 | Perubahan status tayang, peringatan engine baru (mis. markup di atas batas), dan dampak diskon aktif (dibatasi/terblokir β) wajib dicentang konfirmasi; tercatat di `log_admin`. Dampak promo tidak menolak simpan karena promo selalu dibatasi pagar saat tagihan (PG-3) | Efan + Randy | belum — DEFAULT konfirmasi, bukan tolak |
| AH-06 | Riwayat harga: tabel baru `riwayat_harga_level` (append-only, diisi trigger untuk SEMUA jalur tulis termasuk import CSV T-038 dan SQL manual; `admin_id` terisi bila lewat panel). Modal & timpaan tidak punya tabel riwayat sendiri; jejaknya di `log_admin`/`log_audit` (sebelum/sesudah) dan baris `modal_timpaan` yang dicabut | Joseph | belum — rekomendasi: cukup untuk pilot |
| AH-07 | Input tarif & DPP PPN (K-46) belum dibangun: konfigurasi harga masih `KONFIGURASI_HARGA_BAWAAN` (PPN kosong) di katalog, checkout, worker, promo → hanya produk bebas PPN yang bisa tayang; panel menampilkan banner | Efan (+ konsultan pajak) + Joseph | belum — rekomendasi: task lanjutan T-037b (izin `konfigurasi.ubah`, TOTP, nilai kosong sampai diisi) |
| AH-08 | Izin baca harga terpisah (`harga.lihat`) belum ada: daftar & detail memakai `harga.ubah`. Log `harga_produk` (memuat modal) hanya terbaca pemegang `harga.ubah` | Joseph | belum — rekomendasi: tambah bila ada peran yang perlu melihat tanpa mengubah |
| AH-09 | Cache katalog: simpan harga mengosongkan cache snapshot katalog di instance API yang menyimpan; instance lain basi maks. umur cache (bawaan 10 dtk). Penerbitan tagihan selalu membaca tanpa cache (T-033b), jadi tagihan tidak pernah memakai harga basi | Joseph | belum — rekomendasi: cukup untuk 1 instance pilot; pub/sub invalidasi bila API > 1 instance |
| AH-10 | Hasil engine tidak disimpan ke `harga_terhitung`; `satuan_jual.tayang/alasan_tidak_tayang` ditulis saat simpan harga saja (mode Gudang bisa basi sampai simpan berikutnya; sumber kebenaran tayang tetap engine di katalog). Daftar panel menilai engine untuk maks. 5.000 produk per pencarian. **Catatan putaran 1:** `satuan_jual.tayang` juga dipakai untuk berat ongkir (`packages/db/src/repo/ongkir.ts` beratTayang, `packages/db/src/repo/checkout.ts` berat baris keranjang): bila basi, satuan yang sebenarnya sudah tidak tayang (mis. modal Gudang naik) masih dihitung beratnya, atau sebaliknya satuan tayang dianggap tidak dikenal sampai simpan harga berikutnya | Joseph | belum — rekomendasi: kolom status tersimpan + indeks bila katalog > 5.000 produk |
| AH-11 | Belum ada isi massal / salin harga antar satuan atau produk (sengaja: agen tidak menyalin angka otomatis); isi massal lewat import CSV T-038 | Efan | belum — DEFAULT tidak ada salin otomatis |
| AH-12 | Usulan task **T-045 pengerasan DB**: (a) `SET search_path = pg_catalog, public, pg_temp` untuk SEMUA fungsi plpgsql (0018 sudah; fungsi 0000–0017 seperti `tolak_ubah_append_only`, `cek_produk_di_subkategori`, ledger, belum) — CWE-426 penyamaran TEMP TABLE; (b) role aplikasi `app_rw` tanpa hak DDL dan tanpa `TEMP` (`REVOKE TEMP ON DATABASE … FROM app_rw`), pemilik skema hanya untuk migrasi; (c) trigger `BEFORE TRUNCATE` (FOR EACH STATEMENT) pada semua tabel append-only (`log_admin`, `log_audit`, `tarif_armada`, `riwayat_harga_level`, `persetujuan_legal`, `daftar_antar*`, ledger), karena trigger UPDATE/DELETE tidak menahan TRUNCATE | Joseph (+ DevOps) | belum — rekomendasi: kerjakan sebelum production (gerbang Reality Checker) |

## Dari T-038 (impor CSV produk, branch `task/T-038-import-csv`) — 19 Des

Rincian di `docs/spec/T-038-import-csv.md`. Agen tidak mengisi angka: template hanya berisi contoh fiktif tanpa modal/harga/MOQ; sel kosong = tidak berubah (P-11), produk baru tanpa harga = tidak tayang. Migrasi **0019** (izin `produk.impor` + tabel `impor_produk`): **merge setelah #59 (T-040) dan #60 (T-037)**.

| # | Keputusan | Pemilik | Status |
|---|---|---|---|
| IC-01 | Mode penerapan: **satu transaksi, SAVEPOINT per produk** — baris valid diterapkan, baris galat dilewati & dilaporkan (mengikuti engine-harga §8.2 / TC-HE-44 "9 dari 10 baris dalam satu transaksi"), dengan pagar DB 0018 `IMMEDIATE` sehingga pelanggaran DB hanya membatalkan produk itu. Alternatif: semua-atau-tidak (satu galat → seluruh berkas ditolak) | Efan + Joseph | belum — DEFAULT per produk (dokumen) |
| IC-02 | Sel diawali `= + - @` (termasuk spasi di depan & versi lebar penuh), tab, atau CR **ditolak** saat membaca (galat `SEL_FORMULA`), bukan dinetralisasi diam-diam (menambah `'` akan mengubah data, mis. nama produk). Laporan unduhan tetap dinetralisasi | Joseph | belum — DEFAULT tolak |
| IC-03 | Satu galat pada baris mana pun dari produk yang sama → **semua baris produk itu tidak diterapkan** (`BARIS_LAIN_GALAT`), karena pagar harga (≥ modal, urutan level, kemasan P-14) dinilai atas keadaan akhir seluruh produk | Efan | belum — DEFAULT seperti tertulis |
| IC-04 | Idempotensi: kunci per pratinjau (unik) + hash SHA-256 berkas; berkas yang sama persis **boleh** diterapkan lagi dengan pratinjau baru (hasilnya "Tetap"/409 karena data sudah sama), panel menampilkan info "pernah diterapkan". Alternatif: tolak hash yang sama selamanya | Joseph | belum — DEFAULT boleh + info |
| IC-05 | SKU baru dari CSV: `satuan_dasar = pcs` (kolom `isi` = pcs dasar, §8.2), satu SKU baru = satu produk baru (belum ada pengelompokan varian), `nama_varian`/barcode/deskripsi/gambar belum ada kolomnya. Kolom tambahan butuh keputusan format file Efan (#1) | Efan + Randy | belum — usulan: tambah kolom `kode_produk`, `nama_varian`, `barcode` bila 3 file CSV memerlukannya |
| IC-06 | Kolom tier grup `boleh_grup` (P-21) dan stok TIDAK ada di impor (tier grup tetap lewat panel harga; stok lewat panel stok/Gudang) | Efan | belum — DEFAULT tidak ada |
| IC-07 | Modal pecahan dari CSV **ditolak per baris** (`MODAL_PECAHAN`, sama dengan panel T-037), bukan disimpan + antrean tinjauan `MODAL_PECAHAN` (K-01, T-004 §555). Persen yang menghasilkan pecahan juga ditolak (AH-04) | Efan | belum — DEFAULT tolak (konsisten dengan panel) |
| IC-08 | Izin: rute impor butuh `produk.impor` (owner & admin); kolom modal/harga/MOQ/bebas PPN/timpaan **juga** butuh `harga.ubah`, dan kolom produk/satuan (nama, kategori, subkategori, isi, berat, aktif — termasuk membuat produk baru) **juga** butuh `produk.ubah` (keduanya ditolak per baris bila tidak punya; putaran 1 review), sehingga impor tidak pernah memberi hak lebih dari panel T-036/T-037. Entri log `harga_produk` dari impor (memuat modal) hanya terbaca pemegang `harga.ubah`; ringkasan `impor_produk` tanpa nominal terbaca semua admin | Joseph | belum — DEFAULT seperti tertulis |
| IC-09 | Batas berkas 2 MB / 5.000 baris / 1.000 karakter per sel, batas laju 20 pratinjau+konfirmasi per admin per menit (nilai keamanan, bukan angka bisnis). Isi satuan jual yang sudah ada tidak bisa diubah lewat impor (ubah di panel produk, aturan T-036) | Joseph | belum — rekomendasi: cukup untuk 3 berkas × 1.000 produk |

## Dari T-011 (rencana tes, branch `task/T-011-rencana-tes`) — 19 Des

Rincian di `docs/test/rencana-tes.md`. Agen tidak mengisi angka bisnis; semua nilai di lingkungan uji fiktif. Tidak ada kode/CI yang diubah di T-011 (kerangka Playwright hanya rancangan di lampiran A).

| # | Keputusan | Pemilik | Status |
|---|---|---|---|
| RT-01 | Cara E2E masuk (login) di **staging**: `POST /api/dev/otp-terakhir` hanya ada di development/test. Pilihan: (a) staging `WA_MODE=log` + endpoint OTP uji diaktifkan flag khusus non-production bertoken (ditolak start bila `NODE_ENV=production`); (b) fixture seed membuat sesi pembeli langsung; (c) `WA_MODE=sandbox` dengan nomor uji asli + baca OTP manual (tidak bisa otomatis) | Joseph | belum — rekomendasi (a): menguji jalur OTP sungguhan tanpa nomor asli; pagar start-up seperti TC-NJ-02 |
| RT-02 | Kontrol waktu E2E untuk cut-off & TTL (E2E-12, E2E-20–22): (a) fixture uji memajukan `slot.cut_off_pada` / `invoice.kedaluwarsa_pada` milik data tes sendiri lalu memicu job worker (J-05/J-01) sekali jalan; (b) jam server bisa disuntik lewat env di non-production; (c) menunggu jam nyata (ditolak: lambat & flaky) | Joseph | belum — rekomendasi (a): tanpa mengubah jalur kode production; trigger DB invarian waktu (mis. kedaluwarsa = terbit + TTL) perlu dicek apakah mengizinkan fixture, bila tidak → (b) |
| RT-03 | Fixture **seed uji** untuk E2E/staging (zona/slot/produk/stok/harga level/konfigurasi `invoice.ttl_menit`, β, tarif armada, PPN dll. bernilai FIKTIF, saldo awal, bekukan akun, baca `pesan_wa`): bentuk (CLI `db:seed-uji` vs endpoint internal bertoken) dan pagar (menolak jalan bila `NODE_ENV=production`) | Joseph (+ Efan: konfirmasi staging boleh memakai nilai fiktif ≠ production) | belum — rekomendasi: endpoint internal bertoken khusus non-production (bisa dipanggil runner CI dari luar), kode di paket terpisah yang tidak di-bundle ke build production |
| RT-04 | Versi PostgreSQL: CI memakai `postgres:17`, sedangkan progress/laporan & spesifikasi menyebut tes lokal PostgreSQL 16; staging & production belum ditentukan. Satu versi mayor untuk CI, staging, production (dipin per digest) | Joseph (+ DevOps) | belum — rekomendasi: pilih versi yang tersedia di penyedia staging/production (K-19), lalu samakan image CI |
| RT-05 | Kebijakan E2E di CI: lajur A (mock Xendit, `WA_MODE=log`, di runner) jalan setiap PR — mulai **tidak memblokir**, jadi pemblokir merge setelah 10 run beruntun hijau; lajur B (Xendit sandbox di staging) nightly + wajib hijau sebelum rilis. Termasuk biaya menit CI & retensi artefak | Joseph | belum — rekomendasi seperti tertulis; `retries: 0` di lajur pemblokir, tes flaky dikarantina ≤ 24 jam |
| RT-06 | E2E alur utama butuh menambah barang ke keranjang grup dari web, tetapi itu belum ada (DP-04/U-03, CU-07). Sampai tersedia: langkah "tambah barang" di E2E lewat API (`PUT /api/grup/:kode/keranjang/:satuanJualId`), langkah lain lewat UI | Randy + Joseph | belum — rekomendasi: terima sementara; E2E-08 dipindah ke UI saat DP-04 selesai |
| RT-07 | Alat & target uji beban ringan di staging (k6 vs autocannon; skenario cut-off massal, badai webhook, OTP, terbit paralel). Target hanya dari spesifikasi teknis (TC-NJ-37), bukan angka bisnis baru | Joseph (+ DevOps) | belum — rekomendasi: k6 (skrip di repo, biner di runner), dijalankan manual sebelum rilis pilot; tidak pernah ke production |
| RT-08 | DAST baseline (mis. OWASP ZAP baseline pasif) terhadap staging sebagai butir gerbang T-046 | Joseph | belum — rekomendasi: ya, mode pasif saja, temuan high diperiksa AI-Generated Code Auditor |
| RT-09 | Skrip **cek konfigurasi wajib** sebelum rilis (GR-05): read-only, melaporkan kunci kosong/tidak sah tanpa mencetak nilai. Perlu penanda eksplisit untuk kunci yang **sengaja kosong** (mis. `biaya_admin.per_akun_per_grup` = tanpa biaya admin, A-09) agar tidak dianggap lupa | Efan + Joseph | belum — rekomendasi: daftar kunci wajib + daftar "boleh kosong bila dikonfirmasi pemilik" di dokumen T-046 |
