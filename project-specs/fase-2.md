# Spesifikasi Fase 2 — Belanja Bareng berulang, multi-gudang, dan akun usaha (B2B)

| Atribut | Nilai |
|---|---|
| Status | **Draf (sementara)**. Disusun dari rekomendasi agen, atas persetujuan pemilik proyek di chat 28 Des 2026. Randy (produk & flow) dan Joseph (teknis & operasional) boleh mengubah isinya kapan saja; setiap perubahan dicatat sebagai butir baru di `keputusan-terbuka.md` |
| Penyusun | Product Manager (squad Produk & flow, pemilik: Randy) |
| Tanggal | 28 Des 2026 |
| Sumber wajib | `CLAUDE.md`, `keputusan.md` (§1–§17, wajib diikuti), `keputusan-terbuka.md`, `fase-1-mvp.md`, `backlog.md` |
| Dibaca | `docs/spec/T-004-model-data.md` (§3.1 `jenis_pelanggan`, §3.4 `gudang`/`zona`/`drop_point`, §3.7 level harga), `docs/spec/engine-harga.md` (§1.2, §2.2, §4 PG-2, §5.2), `docs/spec/T-009-kontrak-inventory-source.md`, `docs/flow/ongkir-slot.md`, `docs/flow/pembayaran.md`, `docs/referensi/group-order/README.md` (G-02) |
| Keputusan baru | Ringkasan di §10, butir F2-01 s.d. F2-36 di `keputusan-terbuka.md` bagian "Dari PRD Fase 2 — 28 Des" |

**Agen tidak menulis angka bisnis di dokumen ini atau di kode.** Harga, margin, MOQ, minimum order, limit kredit, jangka waktu tempo, biaya, dan target KPI semuanya berupa **field kosong yang diisi pemilik** lewat panel/konfigurasi. Selama field kosong, fitur terkait **gagal tertutup**: fitur itu tidak tersedia. Tidak ada nilai bawaan yang diam-diam berlaku.

---

## 0. Ringkasan untuk pengguna (uji "siaran pers")

> **Belanja Bareng makin gampang, dan warung kini bisa kulakan di NEKAT.** Grup belanja yang berhasil bisa disimpan sebagai *Lingkaran Belanja*, jadi minggu depan cukup satu ketukan "Belanja Bareng lagi" untuk mengundang tetangga yang sama, tanpa menyebar link dari awal. NEKAT juga melayani lebih dari satu gudang, sehingga lebih banyak kelurahan terjangkau dengan stok dan pengiriman dari gudang terdekat. Pemilik warung dan toko bisa mendaftar sebagai **Mitra Grosir** untuk belanja dengan harga grosir tanpa perlu membentuk grup. Outlet **Franchise** NEKAT dilayani dengan akun khusus. Bagi mitra yang sudah terbukti lancar, NEKAT menyiapkan pembayaran **tempo** secara bertahap dan hati-hati.

---

## 1. Konteks & posisi Fase 2

- Kode Fase 1 (MVP pembeli individu, 1 zona) **selesai**, tetapi **pilot belum berjalan**. Ada dua penghalang di luar kendali agen: server staging (K-19/T-045) dan persetujuan Meta untuk OTP serta template WhatsApp (N-01, W-04).
- Pemilik proyek menyetujui agar Fase 2 **dibangun sekarang**. Belum ada data pilot, jadi setiap hipotesis di dokumen ini berkeyakinan **rendah–sedang** dan wajib ditinjau ulang setelah pilot (lihat §8, R-01).
- **Aturan rilis Fase 2 (F2-30):** kode Fase 2 boleh di-merge ke `main` di balik flag yang **mati bawaan**. Fitur Fase 2 baru boleh dinyalakan di production bila tiga syarat terpenuhi: (1) pilot Fase 1 lulus gerbang T-046, (2) Reality Checker meluluskan gelombang Fase 2 yang bersangkutan, (3) pemilik squad menyetujuinya (CLAUDE.md aturan 3).
- Tanpa staging dan tanpa template Meta, pengujian memakai lingkungan Codespaces (DV-01) dengan data palsu dan kunci test mode. Fitur yang butuh WhatsApp **wajib** punya jalur in-app yang tetap berfungsi tanpa template WA.

---

## 2. Tujuan & kriteria sukses

### 2.1 Tujuan

| # | Tujuan | Hipotesis | Area |
|---|---|---|---|
| T1 | Menaikkan pembelian berulang lewat grup | Bila host bisa mengundang ulang grup yang pernah berhasil dengan satu ketukan, waktu membentuk grup turun dan grup yang tercapai per minggu naik | A |
| T2 | Melayani lebih dari satu gudang tanpa kesalahan stok/picking | Bila stok, picking, dan daftar antar dipisah per gudang, NEKAT bisa membuka zona baru tanpa menambah risiko oversell | B |
| T3 | Membuka segmen warung/toko (B2B) dengan aman | Bila warung bisa mendaftar dan diverifikasi sebagai Mitra Grosir, NEKAT mendapat volume dus/koli yang stabil, tanpa pernah menjual di bawah modal | C, D |
| T4 | Menyiapkan tempo tanpa membahayakan arus kas | Bila tempo dibuka hanya untuk mitra terverifikasi yang punya riwayat bayar baik, dengan limit dan plafon dari pemilik, kerugian piutang tetap terkendali | E |

### 2.2 Kriteria selesai (fungsional, bisa diuji agen)

Fase 2 dianggap **selesai dibangun** bila:
1. Host dapat menyimpan grup yang berhasil sebagai Lingkaran Belanja dan membuat grup baru untuk slot berikutnya dari lingkaran itu. Anggota yang tidak setuju tidak pernah tersimpan (E2E).
2. Dua gudang atau lebih, masing-masing dengan ≥ 1 zona, berjalan dalam satu instalasi. Stok, reservasi, cut-off, picking, dan daftar antar tidak pernah tercampur antar gudang. Dibuktikan dengan tes kontrak dan E2E dua gudang (mode `local` dan mode `gudang` mock).
3. Warung dapat mengajukan diri sebagai Mitra Grosir, admin dapat memverifikasi atau menolak, dan Mitra terverifikasi dapat berbelanja di jalur pesanan Mitra. **Semua itu tetap gagal tertutup selama angka pemilik kosong.**
4. Admin (owner) dapat mendaftarkan outlet Franchise. Level harga FRANCHISE dapat diaktifkan setelah dry-run pagar harga, dan pagar `individu ≥ Mitra Grosir ≥ Franchise` ditegakkan di semua titik (panel, CSV, engine, DB).
5. Tempo tahap E0 (skema piutang dan flag mati) sudah ada di `main`. Tahap E1 lengkap secara kode, dengan tes, tetapi **tidak aktif** sampai syarat §4.E.4 terpenuhi.
6. Tidak ada jalur kode yang bisa menghasilkan harga ≤ modal atau melanggar pagar level. Ini dibuktikan dengan matriks uji harga yang diperluas (T-044) untuk level FRANCHISE dan jalur pesanan B2B.

### 2.3 Metrik bisnis (target diisi pemilik)

Definisi metrik ditetapkan agen. **Baseline diambil dari pilot Fase 1, dan target diisi Randy** (F2-31). Selama target kosong, laporan hanya menampilkan nilai aktual.

| Metrik | Definisi | Baseline | Target | Jendela |
|---|---|---|---|---|
| Grup dari lingkaran | % grup baru yang dibuat lewat "Belanja Bareng lagi" | pilot | *diisi pemilik* | 30 hari setelah A aktif |
| Repeat rate | Definisi LH-05 (pembeli dengan ≥ 2 pesanan selesai dalam 30 hari ÷ pembeli dengan ≥ 1) | pilot | *diisi pemilik* | per bulan |
| Grup tercapai per zona per minggu | Grup yang mencapai HARGA_TERKUNCI | pilot | *diisi pemilik* | mingguan |
| Selisih stok per gudang | Jumlah `STOK_NEGATIF` + koreksi hitung ulang per gudang | 0 (target teknis) | 0 | mingguan |
| Waktu verifikasi Mitra | Median waktu dari pengajuan sampai diputuskan | — | *diisi pemilik* | mingguan |
| Mitra aktif | Mitra dengan ≥ 1 pesanan lunas dalam 30 hari | — | *diisi pemilik* | bulanan |
| Piutang lewat jatuh tempo | Nilai dan jumlah tagihan tempo yang lewat jatuh tempo (aging 1–7, 8–30, > 30 hari) | — | *diisi pemilik* | harian (panel ber-TOTP) |

---

## 3. Persona Fase 2

| Persona | Konteks | Kebutuhan utama |
|---|---|---|
| **Bu Rina**, ibu rumah tangga (host) | Sudah 2× jadi host grup bersama 4 tetangga | Mengundang orang yang sama lagi tanpa repot menyebar link |
| **Pak Darto**, pemilik warung kelontong | Kulakan mingguan dus/koli, selama ini ke pasar/agen | Harga grosir tanpa harus membentuk grup, barang diantar sesuai slot; kelak bisa bayar tempo |
| **Outlet Franchise NEKAT** | Terikat perjanjian dengan NEKAT, pesanan rutin bervolume besar | Harga level Franchise, pemesanan cepat berulang |
| **Admin gudang cabang** | Mengurus satu gudang | Hanya melihat picking, stok, dan daftar antar gudangnya sendiri |
| **Owner / keuangan** | Mengawasi margin dan arus kas | Kontrol penuh atas angka, plafon tempo, dan aging piutang |

---

## 4. Fitur per area

Format kriteria penerimaan: **Diberikan** (konteks) / **Ketika** (aksi) / **Maka** (hasil).

### A. Lingkaran Belanja: grup/tetangga tersimpan untuk diundang ulang (G-02)

**Masalah.** Saat ini setiap grup dibentuk dari nol: host membuat grup, menyebar link, lalu menunggu ≥ 3 akun. Grup yang pernah berhasil justru merupakan sinyal terkuat bahwa grup berikutnya akan berhasil, tetapi sinyal itu belum dimanfaatkan.

**Solusi.** Setelah grup mencapai HARGA_TERKUNCI atau SELESAI, host dan anggota ditawari "Simpan sebagai Lingkaran Belanja". Lingkaran adalah daftar akun **yang masing-masing setuju disimpan** (F2-01). Dari halaman lingkaran, host menekan **"Belanja Bareng lagi"**. Grup baru dibuat untuk slot terdekat yang masih DIBUKA di zona host, lalu anggota lingkaran mendapat undangan in-app dan link untuk dibagikan host lewat WhatsApp miliknya sendiri.

**Cerita & kriteria penerimaan**

**A-1.** Sebagai host, saya ingin menyimpan grup yang berhasil agar minggu depan bisa mengundang orang yang sama.
- [ ] Diberikan grup berstatus HARGA_TERKUNCI/DIPROSES/SELESAI, ketika host membuka halaman grup, maka tampil tombol "Simpan sebagai Lingkaran". Grup berstatus lain tidak menampilkan tombol ini.
- [ ] Ketika host menyimpan, maka lingkaran dibuat dengan host sebagai pemilik. **Anggota lain belum masuk** sampai masing-masing menyetujui (F2-01).
- [ ] Nama lingkaran bisa diubah (1–40 karakter), bawaannya "Lingkaran {nama samaran host}".

**A-2.** Sebagai anggota, saya ingin memutuskan sendiri apakah boleh diundang lagi.
- [ ] Diberikan host sudah menyimpan lingkaran, ketika anggota membuka halaman grup/status pesanan, maka tampil ajakan "Gabung Lingkaran {nama}?" dengan pilihan Ya/Tidak. **Bawaannya tidak tergabung.**
- [ ] Persetujuan dicatat (waktu, sumber, versi Kebijakan Privasi) dan bisa dicabut kapan saja dari Pengaturan → Lingkaran.
- [ ] Anggota hanya melihat nama samaran anggota lain. Tidak ada nomor HP, alamat, atau isi keranjang yang ditampilkan (K-32, F2-02).

**A-3.** Sebagai host, saya ingin membuat grup baru dari lingkaran dengan satu ketukan.
- [ ] Diberikan lingkaran dengan ≥ 1 anggota yang setuju, ketika host menekan "Belanja Bareng lagi", maka sistem membuat grup baru (aturan U-03: maks. 1 grup per akun per slot) pada slot DIBUKA terdekat di zona host, lalu membuka lembar bagikan (R9) dengan link grup baru.
- [ ] Anggota lingkaran yang setuju dan berada di **zona yang sama** menerima undangan in-app (kotak "Undangan"). Anggota yang zonanya berbeda ditandai "Beda zona" dan tidak diundang (F2-04).
- [ ] WhatsApp dari NEKAT ke anggota lingkaran hanya dikirim bila anggota itu punya opt-in WA (N-13) **dan** template sudah disetujui Meta. Template ini diperlakukan sebagai pesan marketing (pola N-01), sehingga mengikuti opt-in promo dan batas N-04. Tanpa template, undangan tetap berjalan lewat in-app dan link yang dibagikan host (F2-03).
- [ ] Undangan tidak memotong aturan grup: syarat ≥ 3 akun, minimum Rp100.000, S&K, "Siap", dan terbit tagihan tetap mengikuti keputusan §11–§17.

**A-4.** Sebagai pengguna, saya ingin keluar dari lingkaran atau menghapus akun tanpa jejak.
- [ ] Ketika anggota keluar, maka keanggotaannya dihapus dan pemilik tidak diberi tahu siapa yang keluar. Jumlah anggota tetap diperbarui.
- [ ] Ketika host keluar, maka kepemilikan pindah ke anggota yang paling awal bergabung (pola K-33). Bila tidak ada anggota lain, lingkaran dihapus.
- [ ] Hapus akun (K-35) menghapus semua keanggotaan lingkaran akun itu dalam transaksi yang sama (F2-05).

**A-5. Batas & anti-penyalahgunaan**
- [ ] Batas teknis (env, bukan angka bisnis): maks. anggota per lingkaran, maks. lingkaran per akun, maks. "Belanja Bareng lagi" per lingkaran per slot (F2-33).
- [ ] Ajakan berulang ke akun yang menolak tidak dikirim lagi sampai akun itu sendiri bergabung.
- [ ] Rate limit pembuatan grup GR-03 tetap berlaku.

**Data (usulan, final di spec T-074):** `lingkaran(id, pemilik_akun_id, nama, zona_id, dibuat_dari_grup_id)`, `anggota_lingkaran(lingkaran_id, akun_id, status SETUJU/DIUNDANG/KELUAR, disetujui_pada, sumber)`, `undangan_grup(grup_id, akun_id, lingkaran_id, status)`. Tidak ada kolom PII baru.

---

### B. Multi-gudang: beberapa gudang, beberapa zona per gudang, stok per lokasi, picking per gudang

**Masalah.** Model data sudah mendukung `gudang` (PUSAT/CABANG), `zona.gudang_id`, `drop_point.gudang_id`, dan `stok_lokasi (sku_id, gudang_id)`. Namun Fase 1 hanya diuji dengan 1 gudang dan 1 zona. Panel, job picking, daftar antar, laporan, dan peran admin belum memisahkan data per gudang.

**Solusi.** Menjadikan gudang sebagai dimensi kelas satu di konfigurasi, panel, job, dan laporan, **tanpa mengubah aturan harga**. Harga dan modal tetap global, satu harga untuk semua gudang (F2-06). Drop point tetap ikut gudang zonanya (Z-02, F2-07).

**Cerita & kriteria penerimaan**

**B-1. Konfigurasi lokasi multi-gudang**
- [ ] `config/lokasi.json` mendukung N gudang, masing-masing dengan N zona, dan setiap zona punya drop point. Koordinat hanya ada di config (M7) dan diisi Joseph.
- [ ] Sinkron config → DB (Z-01) memvalidasi: setiap zona aktif punya tepat satu gudang aktif dan ≥ 1 drop point, `kode_konfig` unik, dan drop point mengikuti gudang zonanya (Z-02).
- [ ] Zona yang radiusnya tumpang tindih: alamat masuk ke zona yang drop point-nya paling dekat; bila seri, `kode_konfig` urut alfabet. Sinkron memberi peringatan untuk setiap tumpang tindih (F2-08).
- [ ] Memindahkan zona ke gudang lain saat masih ada slot/grup berjalan mengikuti Z-03: ditolak, kecuali dipaksa admin, dan tercatat.

**B-2. Stok per gudang**
- [ ] Panel stok menampilkan dan mengubah `stok_lokasi` per (SKU, gudang). Filter gudang wajib bila gudang > 1.
- [ ] Impor CSV stok punya kolom `kode_gudang`. Bila kolom kosong dan gudang > 1, baris ditolak (tidak ada tebakan).
- [ ] Katalog dan checkout membaca stok **dari gudang zona pembeli** (F-20). Stok gudang lain tidak pernah dipakai (T-009 tes 11).
- [ ] Mode `gudang`: `lokasiId` = `gudang.kode_konfig` (IG-03). Sinkron per gudang menulis `stok_lokasi` per lokasi. Gudang yang gagal sinkron hanya membuat zonanya `TIDAK_DIKETAHUI`; zona gudang lain tidak terdampak.
- [ ] Mode `local`: stok keluar saat picking (T-066) dikurangkan dari gudang yang melakukan picking.

**B-3. Picking & daftar antar per gudang**
- [ ] Job pasca cut-off (T-040) menghasilkan daftar picking **per gudang** dan daftar antar **per gudang × slot × armada**. Permintaan picking ke Gudang API selalu memakai `lokasiId` gudang zona grup itu.
- [ ] Pesanan individu dan COD mengikuti gudang zona alamat atau drop point pesanan itu.
- [ ] Unduhan daftar antar (O-12) tetap dari panel ber-TOTP dan tercatat. Admin gudang hanya bisa mengunduh daftar gudangnya sendiri (B-4).

**B-4. Peran admin per gudang**
- [ ] Peran baru `operasional_gudang` dengan cakupan `gudang_id`: melihat dan mengubah stok, picking, daftar antar, dan paket hanya untuk gudangnya (F2-09). Aksi harga, saldo, konfigurasi, dan COD tetap milik owner/admin pusat.
- [ ] Setiap query admin yang berlingkup gudang difilter `gudang_id` dari sesi, dan ada tes akses lintas gudang per endpoint (pola M10).

**B-5. Kapasitas & armada**
- [ ] Kapasitas tetap ditegakkan per slot per zona (CD-06). Bila jumlah kapasitas slot zona-zona dalam satu gudang di jendela waktu yang sama melebihi kapasitas armada gudang itu, panel memberi **peringatan** (bukan blokir) (F2-10). Angka kapasitas diisi admin.
- [ ] Ongkir dihitung dari gudang zona (O-02). Tarif tetap dari adapter eksternal atau fallback admin; agen tidak mengisi tarif.

**B-6. Laporan**
- [ ] Laporan harian (T-041) menambah rincian per gudang (hitungan saja di WA, nominal hanya di panel ber-TOTP, sesuai N-11).

---

### C. Akun Mitra Grosir: pengajuan, verifikasi, level harga grosir, minimum order

**Masalah.** Level harga `MITRA_GROSIR` sudah ada, tetapi hanya dipakai sebagai harga grup (K-14) dan harga grosir dengan MOQ per satuan jual (P-05). Belum ada **akun usaha**. `akun.jenis_pelanggan` sudah punya nilai `MITRA_GROSIR`, tetapi tidak pernah diisi.

**Solusi.** Warung mengajukan diri dari aplikasi, lalu admin memverifikasi. Mitra terverifikasi mendapat **jalur pesanan Mitra**: pesanan perorangan tanpa syarat grup, dengan harga level `MITRA_GROSIR` (K-08, F2-14), bila total pesanan memenuhi **minimum order Mitra** yang diisi pemilik (F2-16, F2-22). Selama minimum order kosong, jalur pesanan Mitra **tidak tersedia**. Mitra tetap bisa berbelanja sebagai pembeli biasa.

> **Catatan harga (butuh keputusan pemilik, F2-15).** Saat ini harga grup individu = harga Mitra Grosir (K-14). Akibatnya Mitra Grosir mendapat harga yang **sama** dengan pembeli grup, dan pembedanya hanya "tanpa perlu membentuk grup". Bila pemilik ingin Mitra lebih murah dari grup, perlu level baru atau pemisahan level. Itu keputusan harga, jadi agen tidak memutuskannya. Kode T-085 dibangun memakai level `MITRA_GROSIR` yang sudah ada, tanpa level baru.

**Cerita & kriteria penerimaan**

**C-1. Pengajuan Mitra**
- [ ] Diberikan pengguna sudah login OTP dan alamat usaha berada dalam zona, ketika ia membuka "Daftar Mitra Grosir", maka formulir meminta data minimum (F2-12): nama usaha, jenis usaha (pilihan), alamat usaha dan titik lokasi, foto tempat usaha (1–3), serta NIB/NPWP (opsional). **KTP/NIK tidak diminta di area C.**
- [ ] Persetujuan S&K Mitra dan Kebijakan Privasi versi berlaku wajib diberikan sebelum mengirim (pola T-017, F-23). Teks hukum disusun konsultan; agen hanya menyiapkan mekanisme berversi.
- [ ] Satu nomor HP = satu akun (keputusan §3). Akun yang sama berubah `jenis_pelanggan` setelah disetujui; tidak ada akun kedua (F2-17).
- [ ] Ketika `mitra.pengajuan_aktif` mati, menu pengajuan tidak tampil dan API menolak `FITUR_NONAKTIF`.

**C-2. Verifikasi oleh admin**
- [ ] Antrean tinjauan baru `PENGAJUAN_MITRA` di panel. Izin baru `mitra.verifikasi` (owner, admin).
- [ ] Admin bisa **Setujui**, **Tolak** (alasan wajib, dikirim ke pemohon), atau **Minta perbaikan**. Semua aksi tercatat di `log_admin` (F2-13).
- [ ] Pemohon yang ditolak boleh mengajukan ulang setelah jeda teknis (env).
- [ ] Foto disimpan di object storage region Indonesia (H12), hanya bisa diakses lewat URL bertanda tangan berumur pendek dari panel. Masa simpan untuk foto pengajuan yang ditolak diatur env, ditetapkan bersama hukum (F2-35).
- [ ] Admin bisa **mencabut** status Mitra (alasan wajib). Pesanan Mitra yang sudah lunas tetap diproses.

**C-3. Jalur pesanan Mitra**
- [ ] Diberikan akun `MITRA_GROSIR` terverifikasi dan `mitra.min_order_rp` sudah diisi pemilik, ketika keranjang memenuhi minimum order, maka checkout menawarkan "Pesanan Mitra" dengan harga `H(s, MITRA_GROSIR)` per baris dari engine harga yang sama (PG-6).
- [ ] Dasar hitung minimum order mengikuti pola K-23: jumlah harga termasuk PPN, sebelum diskon, tanpa biaya admin dan ongkir (F2-16).
- [ ] Baris yang sel `MITRA_GROSIR`-nya kosong atau tidak valid memakai harga satuan dan ditandai (K-27). Baris itu **tidak** ikut menutup kekurangan minimum order kecuali dengan harga satuan yang benar-benar dibayar.
- [ ] Bila `mitra.min_order_rp` kosong, "Pesanan Mitra" tidak tampil dan API menolak `MINIMUM_ORDER_BELUM_DIATUR` (gagal tertutup).
- [ ] Pembayaran di muka saja (QRIS/VA, K-36). **Tidak ada COD** untuk pesanan Mitra (F2-18).
- [ ] Pesanan Mitra memakai alur pesanan individu (F-27/T-051): snapshot harga dan modal saat tagihan terbit (K-15), tagihan tidak pernah naik (P-19), stok habis setelah tagihan terbit → baris itu ke saldo (K-29/K-49), slot dan kapasitas mengikuti CD-06.
- [ ] Biaya admin pesanan B2B memakai kunci `biaya_admin.pesanan_b2b`. Bila kosong, biaya tidak ditagih (pola A-09/RT-09: harus dikonfirmasi pemilik sebagai "sengaja kosong") (F2-32).
- [ ] Pagar harga tetap berlaku penuh: tidak ada harga ≤ modal, dan promo dibatasi β (K-16).

**C-4. Mitra di grup konsumen**
- [ ] Mitra boleh ikut grup konsumen sebagai anggota biasa dan mendapat harga grup biasa. Level B2B hanya berlaku di jalur pesanan B2B (F2-17).

---

### D. Akun Franchise

**Masalah.** Level `FRANCHISE` sudah ada sebagai sel harga yang divalidasi tetapi tidak dipakai checkout (engine-harga §1.2, §2.2 "○"). Pelanggaran pagar yang melibatkan FRANCHISE baru berupa peringatan `PAGAR_LEVEL_NONAKTIF`.

**Solusi.** Franchise didaftarkan **hanya oleh owner** berdasarkan perjanjian di luar aplikasi; tidak ada pendaftaran mandiri (F2-19). Level FRANCHISE dinyalakan lewat flag `franchise.aktif` (owner + TOTP) **setelah dry-run pagar**. Model pendapatan franchise (biaya waralaba, royalti) berada di luar aplikasi dan bukan keputusan agen (F2-23).

**Cerita & kriteria penerimaan**

**D-1. Pendaftaran Franchise**
- [ ] Owner membuat entitas `outlet_franchise` (nama outlet, alamat usaha dalam zona, nomor perjanjian/rujukan, status) lalu menautkannya ke satu akun terverifikasi OTP. Fase 2: satu akun per outlet; multi-staf di luar cakupan.
- [ ] Pendaftaran dan pencabutan memerlukan izin `franchise.kelola` (owner saja) dan tercatat.

**D-2. Aktivasi level FRANCHISE**
- [ ] Sebelum flag `franchise.aktif` dinyalakan, panel menjalankan **dry-run**: daftar satuan jual yang sel FRANCHISE-nya terisi tetapi melanggar PG-1/PG-2/P-14, serta jumlah satuan jual yang akan terdampak. Flag tidak bisa dinyalakan selama dry-run belum dijalankan untuk versi harga terkini (F2-21).
- [ ] Setelah aktif, pelanggaran pagar yang melibatkan FRANCHISE menjadi **error** (bukan peringatan) dan mengikuti K-42: kedua harga ditahan dan dilaporkan ke admin.
- [ ] Panel harga (T-037) dan impor CSV (T-038) membuka kolom Franchise dengan validasi yang sama. Agen tidak mengisi nilai.

**D-3. Jalur pesanan Franchise**
- [ ] Akun Franchise aktif berbelanja lewat jalur pesanan B2B yang sama dengan C-3, dengan harga `H(s, FRANCHISE)`.
- [ ] Sel FRANCHISE kosong atau tidak valid → baris memakai `H(s, MITRA_GROSIR)`, atau `H(s, SATUAN)` bila sel itu juga kosong, dan ditandai di panel (pola K-27, F2-20). Pagar tetap terpenuhi karena fallback selalu ke harga yang lebih tinggi atau sama.
- [ ] Minimum order Franchise memakai kunci terpisah `franchise.min_order_rp`. Bila kosong, jalur pesanan Franchise tidak tersedia (gagal tertutup).
- [ ] Franchise di grup konsumen diperlakukan sama dengan C-4.

---

### E. Tempo (bayar belakangan untuk B2B), bertahap dan hati-hati

**Masalah.** Warung terbiasa kulakan tempo dari agen. Tanpa tempo, NEKAT kalah bersaing di segmen ini. Namun tempo adalah **kredit**, dengan risiko gagal bayar, penipuan identitas, beban arus kas, dan aspek hukum. Selain itu, tempo menyimpang dari keputusan §2 ("default bayar di muka") dan invarian pembayaran.md §3.2 ("tidak ada mekanisme utang ke pembeli").

**Prinsip.** (1) Piutang **tidak pernah** dicatat di ledger saldo; saldo tetap ≥ 0. (2) Semua angka (limit per akun, plafon total, jangka waktu, syarat riwayat) diisi pemilik. Selama kosong, nilainya dianggap 0 dan tempo tidak tersedia. (3) Tempo baru boleh aktif setelah manusia menambahkannya ke `keputusan.md` §2. (4) Ada tombol mati global.

**E.1 Tahapan (F2-25)**

| Tahap | Isi | Kapan aktif | Butuh angka pemilik? |
|---|---|---|---|
| **E0 — Fondasi (dibangun sekarang)** | Skema piutang append-only terpisah dari saldo, status tagihan `TEMPO`, flag `tempo.aktif = false`, tanpa UI pembeli | Tidak pernah "aktif"; hanya struktur | Tidak |
| **E1 — Tempo terbatas berbasis undangan** | Hanya Mitra/Franchise terverifikasi yang diundang admin; limit per akun disetujui empat mata; maks. 1 tagihan tempo terbuka per akun (pola CD-10); pelunasan via VA/QRIS atau saldo; job jatuh tempo; blokir otomatis saat lewat jatuh tempo; panel aging | Setelah syarat §E.4 terpenuhi **dan** C sudah berjalan di production dengan riwayat pesanan lunas | **Ya**: limit, plafon, jangka waktu, syarat riwayat |
| **E2 — Lanjutan (di luar Fase 2)** | Penilaian otomatis, kenaikan limit otomatis, cicilan, denda/bunga, integrasi biro kredit, beberapa tagihan terbuka | Fase 3+, setelah data E1 | Ya |

**E.2 Cerita & kriteria penerimaan (E1)**

**E-1. Kelayakan & pengajuan**
- [ ] Hanya akun `MITRA_GROSIR`/`FRANCHISE` terverifikasi yang memenuhi syarat riwayat pemilik (`tempo.syarat_min_pesanan_lunas`, `tempo.syarat_min_umur_mitra_hari`; kosong → tidak ada yang layak) yang bisa **diundang** admin.
- [ ] Undangan tempo meminta data KYC tambahan (F2-28): NIK dan foto KTP pemilik usaha, NIB. Data ini disimpan terenkripsi aplikasi ([RAHASIA]/[PII], kunci di env), diakses lewat tombol tercatat (pola AG-06), dan **hanya dibangun setelah pendapat hukum**.
- [ ] Persetujuan perjanjian tempo berversi wajib diberikan (teks dari konsultan hukum).

**E-2. Persetujuan limit (empat mata)**
- [ ] Admin pengaju mengusulkan limit untuk satu akun, lalu owner lain menyetujui (pengaju ≠ penyetuju, pola `pengajuan_koreksi_saldo`). Limit ≤ `tempo.limit_maks_per_akun_rp`; kosong → pengajuan ditolak.
- [ ] Σ limit terpakai semua akun ≤ `tempo.plafon_total_rp`; kosong → tempo tidak tersedia untuk siapa pun.

**E-3. Belanja dengan tempo**
- [ ] Diberikan akun punya limit tersedia ≥ total tagihan dan tidak punya tagihan tempo terbuka, ketika memilih "Bayar tempo" di checkout B2B, maka tagihan terbit berstatus `TEMPO` dengan `jatuh_tempo_pada` = terbit + `tempo.jangka_hari` (kosong → opsi tidak tampil). Satu entri piutang `TERBIT` ditulis dalam transaksi yang sama.
- [ ] Harga, pagar modal, snapshot, dan stok sama persis dengan pesanan bayar di muka. Tempo tidak mengubah harga dan tidak menambah biaya (biaya atau denda tempo di luar Fase 2, F2-25).
- [ ] Barang diproses dan dikirim seperti pesanan lunas.

**E-4. Pelunasan**
- [ ] Pembeli melunasi lewat VA/QRIS (Xendit, webhook T-030) dan/atau saldo. Pelunasan sebagian tidak tersedia di E1. Entri piutang `LUNAS` idempoten (pola §8.2 pembayaran.md).
- [ ] Refund atau kredit atas tagihan tempo (stok habis K-29, slot batal F-21) **mengurangi piutang lebih dulu**, dan sisanya baru ke saldo (F2-26).

**E-5. Jatuh tempo & penagihan**
- [ ] Pengingat in-app pada H−3, H−1, dan hari H (hari pengingat diatur env). Pengingat WA dikirim setelah template utility disetujui Meta.
- [ ] Lewat jatuh tempo → status akun tempo `DIBEKUKAN_TEMPO`. Semua pesanan B2B baru (tempo maupun bayar di muka) ditolak sampai lunas, kecuali pesanan untuk melunasi. Antrean tinjauan `TEMPO_LEWAT` dibuat (F2-27).
- [ ] Penagihan lanjutan dilakukan manual oleh owner di luar aplikasi. Penghapusan piutang (write-off) hanya lewat aksi empat mata owner, tercatat, dan tidak menyentuh saldo.
- [ ] Tombol mati `tempo.aktif = false` menghentikan penerbitan tempo baru seketika. Tagihan tempo yang sudah ada tetap bisa dilunasi.

**E.3 Panel & laporan**
- [ ] Panel piutang (izin `laporan.keuangan` + TOTP ulang, LH-02): daftar tagihan tempo, aging 1–7 / 8–30 / > 30 hari, limit terpakai vs plafon. WA laporan ke owner hanya berisi hitungan, tanpa nominal (N-11).

**E.4 Syarat sebelum E1 boleh dinyalakan (gerbang manusia)**
1. Manusia menambahkan tempo ke `keputusan.md` §2 (pengecualian "bayar di muka").
2. Pendapat hukum: perjanjian tempo, KYC/UU PDP, dan status hukum kredit dagang (mirip H5).
3. Angka pemilik terisi: limit per akun, plafon total, jangka waktu, syarat riwayat (F2-29).
4. Finance Tracker menyusun proyeksi arus kas dengan plafon terisi, lalu owner menyetujuinya.
5. Reality Checker meluluskan E1 di lingkungan uji.

---

## 5. Di luar Fase 2 (eksplisit)

| Tidak dibangun | Alasan | Kapan ditinjau |
|---|---|---|
| Harga atau modal berbeda per gudang | Keputusan harga; menambah kompleksitas pagar (F2-06) | Bila modal antar gudang terbukti berbeda signifikan |
| Pemenuhan lintas gudang, transfer stok antar gudang | Z-02; butuh alur logistik baru (F2-07) | Setelah ≥ 2 gudang berjalan 1 bulan |
| Drop point dikelola Mitra (warung sebagai drop point) | Butuh model operasional & insentif (angka bisnis) | Fase 3, usulan Growth/Operations |
| Multi-staf per outlet Franchise atau per Mitra | Butuh model izin akun usaha | Setelah D berjalan |
| Franchise menjual lewat aplikasi NEKAT | Bertentangan dengan keputusan #1 (closed ecosystem) | Hanya bila pemilik mengubah #1 |
| Biaya waralaba, royalti, komisi | Model pendapatan, bukan keputusan agen (F2-23) | Keputusan pemilik di luar aplikasi |
| COD untuk B2B | K-31 dan risiko tunai besar (F2-18) | Setelah E1 dievaluasi |
| Tempo tahap E2 (otomatis, cicilan, denda, bunga, biro kredit) | Risiko kredit dan hukum | Fase 3+ |
| e-Faktur / faktur pajak B2B | Butuh status PKP dan konsultan pajak (F2-24) | Sebelum Mitra PKP pertama minta faktur |
| Referral berhadiah / poin ajak teman | Melibatkan nominal (angka bisnis); loop Growth terpisah | PRD Growth terpisah setelah pilot |
| WA undangan lingkaran tanpa opt-in | UU PDP dan kebijakan Meta (N-01, N-13) | — |
| Aplikasi native, deferred deep link iOS | Fase 5 (H11) | Fase 5 |
| Rokok & bir | Keputusan #7: paling cepat Fase 3 | Fase 3 |

---

## 6. Ketergantungan pada Fase 1

| Butuh dari Fase 1 | Task | Status (backlog 28 Des) | Dipakai oleh |
|---|---|---|---|
| Engine grup, siklus host, link grup | T-022a, T-068, T-069, T-024 | done (T-022b sisa) | A |
| Login OTP, opt-in WA, S&K berversi | T-016, T-017 | done; **template Meta belum disetujui** | A, C, D, E |
| Notifikasi & template WA | T-010, T-035 | done di kode; **menunggu Meta** | A (opsional), E (pengingat) |
| Sinkron lokasi config → DB | T-015, T-015b | done | B |
| `InventorySource` per `lokasiId`, Gudang API | T-018, T-019, T-066 | done | B |
| Picking & daftar antar | T-040, T-062 | done | B |
| Ongkir & slot, kapasitas | T-031, T-060 | done | B, C |
| Engine harga (level FRANCHISE disiapkan), panel harga, CSV | T-020, T-037, T-038 | done | C, D |
| Jalur pesanan individu (basis pesanan B2B) | T-051, T-052, T-063 | done (T-053 sebagian) | C, D, E |
| Ledger saldo, Xendit, webhook | T-021, T-029, T-030, T-065 | done (**X-01 belum diuji ke Xendit nyata**) | C, D, E |
| Panel admin, peran & izin, tinjauan | T-036, T-039, T-072 | done | B, C, D, E |
| Laporan harian | T-041, T-070 | done | B, E |
| Staging & gerbang rilis | T-045, T-046 | **blocked / todo** | Semua rilis production Fase 2 |

Penghalang rilis (bukan penghalang build): T-045 (server staging), persetujuan template Meta, T-046 (gerbang pilot), dan angka pemilik Fase 1 yang masih kosong (PPN K-46, tarif ongkir, dll.).

---

## 7. Urutan bangun yang direkomendasikan

Prinsip: bangun dulu yang **tidak butuh angka pemilik**. Kerangka C/D dibangun dengan field harga dan minimum order kosong (gagal tertutup). E dibangun terakhir, di balik flag. Satu task = satu branch = satu PR, dengan alur Project Manager Senior → developer → Evidence Collector → Code Reviewer.

| Gelombang | ID | Judul | Squad / agen | Jenis | Tergantung | Butuh input pemilik untuk **build**? |
|---|---|---|---|---|---|---|
| 1 — A | T-074 | Spec Lingkaran Belanja: flow, persetujuan, privasi, data, kasus uji | Workflow Architect + UX Architect | non-kode | — | Tidak |
| 1 — A | T-075 | Skema & API lingkaran, undangan in-app, "Belanja Bareng lagi" | Backend Architect | kode | T-074 | Tidak |
| 1 — A | T-076 | UI lingkaran (simpan, setuju/tolak, kotak Undangan, lembar bagikan) + E2E | Frontend Developer + Test Automation | kode | T-075 | Tidak |
| 1 — B | T-077 | Spec multi-gudang (ADR-0002): config, validasi zona tumpang tindih, cakupan peran, picking per gudang | Software Architect + Operations Manager | non-kode | — | Tidak (koordinat diisi Joseph saat deploy) |
| 1 — B | T-078 | Config & sinkron N gudang × N zona, validasi, peran `operasional_gudang` berlingkup gudang | Backend Architect | kode | T-077 | Tidak |
| 1 — B | T-079 | Stok per gudang: panel, CSV `kode_gudang`, sinkron Gudang API per lokasi | Backend Architect + Frontend Developer | kode | T-078 | Tidak |
| 1 — B | T-080 | Picking, daftar antar, laporan per gudang; peringatan kapasitas armada; E2E dua gudang | Automation Governance Architect + Test Automation | kode | T-079 | Tidak |
| 2 — C/D | T-081 | Spec akun usaha B2B (Mitra & Franchise): status akun, jalur pesanan B2B, fallback harga, mekanisme S&K Mitra berversi | Workflow Architect + Pricing Analyst | non-kode | — | Tidak |
| 2 — C | T-082 | Pengajuan & verifikasi Mitra: skema, object storage foto, antrean `PENGAJUAN_MITRA`, izin `mitra.verifikasi`, UI pemohon & panel | Backend Architect + Frontend Developer | kode | T-081 | Tidak (flag `mitra.pengajuan_aktif` mati bawaan) |
| 2 — C | T-083 | Jalur pesanan Mitra: harga `MITRA_GROSIR` via engine, `mitra.min_order_rp` kosong → gagal tertutup, `biaya_admin.pesanan_b2b`, tanpa COD; matriks uji harga diperluas | Backend Architect + API Tester | kode | T-082 | Tidak untuk build; **ya untuk dipakai** (F2-22, F2-32) |
| 2 — D | T-084 | Franchise: entitas outlet, izin `franchise.kelola`, dry-run pagar, flag `franchise.aktif`, kolom Franchise di panel & CSV | Backend Architect + Frontend Developer | kode | T-081 | Tidak untuk build; **ya untuk aktif** (F2-34) |
| 2 — D | T-085 | Jalur pesanan Franchise: harga `FRANCHISE` + fallback, `franchise.min_order_rp`, E2E pagar 3 level | Backend Architect + Test Automation | kode | T-083, T-084 | Tidak untuk build; **ya untuk dipakai** |
| 3 — E | T-086 | Spec tempo E0/E1 + daftar periksa hukum & arus kas | Workflow Architect + Payments & Billing Engineer + Finance Tracker | non-kode | T-081 | Tidak |
| 3 — E | T-087 | E0: skema piutang append-only terpisah dari saldo, status `TEMPO`, flag `tempo.aktif=false`, tanpa UI | Payments & Billing Engineer | kode | T-086 | Tidak |
| 3 — E | T-088 | E1: undangan & KYC, limit empat mata, checkout tempo, pelunasan, job jatuh tempo, blokir, panel aging (flag tetap mati) | Payments & Billing Engineer + Backend Architect | kode | T-087, T-083, **pendapat hukum** | **Ya**: KYC menunggu hukum; aktivasi menunggu F2-29 |
| 4 — Rilis | T-089 | Gerbang rilis Fase 2 per gelombang: audit keamanan (akses lintas gudang/akun, PII KYC, foto), Reality Checker | AI-Generated Code Auditor + Reality Checker | non-kode | gelombang terkait + T-046 | Persetujuan pemilik squad |

**Jalur kritis Fase 2:** T-081 → T-082 → T-083 → T-085, lalu T-086 → T-087 → T-088. Gelombang A (T-074–T-076) dan B (T-077–T-080) bisa berjalan paralel sejak hari pertama.

**Kenapa A dan B lebih dulu.** Keduanya tidak menyentuh harga, langsung mendukung pilot (A untuk repeat, B untuk ekspansi zona), dan memperkuat fondasi yang dipakai C–E (cakupan gudang, jalur pesanan per lokasi).

---

## 8. Risiko

| # | Risiko | Kemungkinan | Dampak | Mitigasi |
|---|---|---|---|---|
| R-01 | Fase 2 dibangun sebelum ada data pilot, sehingga hipotesis bisa salah | Tinggi | Sedang | Semua di balik flag; tinjau ulang PRD 2 minggu setelah pilot; metrik §2.3 dengan baseline pilot |
| R-02 | Lingkaran mempermudah satu orang dengan beberapa nomor HP memenuhi syarat 3 akun (sybil, catatan 15 Nov) | Sedang | Sedang | Tidak mengubah syarat grup; harga tetap ≥ modal; sinyal admin GR-01 (X% diisi pemilik); laporan grup dari lingkaran |
| R-03 | Data relasi antar tetangga = data pribadi (UU PDP) | Sedang | Tinggi | Persetujuan dua arah bawaan mati, nama samaran, hapus saat keluar/hapus akun, disebut di Kebijakan Privasi |
| R-04 | Stok atau picking tercampur antar gudang (oversell, salah kirim) | Rendah | Tinggi | Filter `gudang_id` di semua query, tes kontrak per lokasi, E2E dua gudang, peran berlingkup |
| R-05 | Kapasitas armada satu gudang terbagi ke beberapa zona sehingga terjadi pemesanan ganda armada | Sedang | Sedang | Peringatan panel (F2-10); kapasitas per gudang menjadi task lanjutan bila terjadi |
| R-06 | Harga Mitra = harga grup (K-14), sehingga nilai lebih Mitra lemah dan pemilik ingin level terpisah | Sedang | Sedang | F2-15 sebagai keputusan harga pemilik; T-083 tidak mengunci desain level |
| R-07 | Aktivasi FRANCHISE membuat banyak produk tidak tayang akibat pagar (K-42) | Sedang | Tinggi | Dry-run wajib sebelum flag; laporan terdampak; flag owner-only |
| R-08 | Penipuan identitas saat pengajuan Mitra (warung fiktif untuk harga grosir) | Sedang | Rendah–Sedang | Harga Mitra tetap ≥ modal; verifikasi manual; cabut status; minimum order |
| R-09 | **Gagal bayar tempo** | Tinggi | Tinggi | E1 berbasis undangan, limit dan plafon dari pemilik, maks. 1 tagihan terbuka, blokir otomatis, tombol mati, empat mata, gerbang §E.4 |
| R-10 | Tempo dan KYC tanpa landasan hukum | Sedang | Tinggi | Pendapat hukum sebelum KYC dibangun; perjanjian berversi; tempo masuk `keputusan.md` oleh manusia |
| R-11 | Arus kas tertekan oleh piutang | Sedang | Tinggi | Plafon total; proyeksi Finance Tracker; aging harian di panel |
| R-12 | Tanpa template Meta, undangan dan pengingat tidak sampai | Tinggi (saat ini) | Sedang | Semua alur punya jalur in-app; WA hanya penguat |
| R-13 | Tanpa staging, uji integrasi (Xendit nyata, Gudang API nyata) tertunda | Tinggi | Sedang | Codespaces (DV-01), mock kontrak; gerbang T-089 menunggu T-045 |
| R-14 | Kewajiban faktur pajak untuk pelanggan B2B PKP | Sedang | Sedang | F2-24: nota dengan rincian PPN; konsultan pajak sebelum Mitra PKP pertama |
| R-15 | Lingkup melebar (referral, drop point Mitra, multi-staf) | Tinggi | Sedang | Daftar §5; setiap permintaan baru dicatat lalu diterima, ditunda, atau ditolak secara eksplisit |

---

## 9. Konfigurasi & flag baru (semua kosong/mati bawaan)

| Kunci | Bawaan | Arti bila kosong/mati | Diubah oleh |
|---|---|---|---|
| `fitur.lingkaran` | mati | Fitur A tidak tampil | owner |
| `lingkaran.maks_anggota`, `lingkaran.maks_per_akun`, `lingkaran.maks_ulang_per_slot` | batas teknis env | — | Joseph (env) |
| `mitra.pengajuan_aktif` | mati | Pengajuan Mitra tidak tersedia | owner |
| `mitra.min_order_rp` | kosong | Jalur pesanan Mitra tidak tersedia | owner (angka pemilik) |
| `franchise.aktif` | mati | Level FRANCHISE tetap nonaktif | owner + TOTP, setelah dry-run |
| `franchise.min_order_rp` | kosong | Jalur pesanan Franchise tidak tersedia | owner (angka pemilik) |
| `biaya_admin.pesanan_b2b` | kosong | Tidak ditagih (wajib dikonfirmasi "sengaja kosong", RT-09) | owner (angka pemilik) |
| `tempo.aktif` | mati | Tempo tidak tersedia | owner + TOTP, setelah §E.4 |
| `tempo.limit_maks_per_akun_rp`, `tempo.plafon_total_rp`, `tempo.jangka_hari`, `tempo.syarat_min_pesanan_lunas`, `tempo.syarat_min_umur_mitra_hari` | kosong | Dianggap 0, sehingga tempo tidak tersedia | owner (angka pemilik) |

---

## 10. Butuh keputusan pemilik

Status resmi ada di `keputusan-terbuka.md` bagian "Dari PRD Fase 2 — 28 Des". Butir **non-angka** sudah diputuskan **sementara** sesuai rekomendasi di bawah (persetujuan pemilik proyek 28 Des) dan dapat diubah Randy/Joseph. Butir **angka bisnis** (harga, margin, MOQ/minimum order, limit kredit, biaya, target) dan **keputusan harga/model pendapatan** tetap **TERBUKA, diisi pemilik**. Agen tidak mengisinya, dan fitur terkait gagal tertutup sampai diisi.

| ID | Pertanyaan | Pemilik | Rekomendasi agen | Jenis |
|---|---|---|---|---|
| F2-01 | Anggota masuk Lingkaran: otomatis atau persetujuan? | Randy | Persetujuan dua arah per anggota; bawaan **tidak** tergabung; bisa dicabut | non-angka |
| F2-02 | Data yang terlihat di Lingkaran | Randy | Nama samaran saja; tanpa HP, alamat, atau isi keranjang (K-32) | non-angka |
| F2-03 | Kanal undangan ulang | Randy | In-app + link yang dibagikan host lewat WA miliknya; WA dari NEKAT hanya bila ada opt-in dan template disetujui Meta, diperlakukan sebagai marketing (pola N-01) | non-angka |
| F2-04 | Anggota Lingkaran pindah zona | Randy | Tetap di lingkaran, ditandai "Beda zona", tidak diundang ke grup zona lain | non-angka |
| F2-05 | Keluar Lingkaran / hapus akun | Randy (+ hukum) | Keanggotaan dihapus seketika; host keluar → pemilik pindah ke anggota paling awal (pola K-33) | non-angka |
| F2-06 | Harga/modal per gudang? | Randy | Tidak: harga & modal tetap global di Fase 2 (status quo) | non-angka (mempertahankan aturan harga yang ada) |
| F2-07 | Pemenuhan lintas gudang & transfer stok | Joseph | Di luar Fase 2; drop point tetap ikut gudang zona (Z-02) | non-angka |
| F2-08 | Zona tumpang tindih | Joseph | Drop point terdekat; seri → `kode_konfig` alfabet; sinkron memberi peringatan | non-angka |
| F2-09 | Peran admin per gudang | Joseph | Peran `operasional_gudang` berlingkup `gudang_id`; harga/saldo/konfigurasi tetap pusat | non-angka |
| F2-10 | Kapasitas armada lintas zona dalam satu gudang | Joseph | Tetap per slot per zona + peringatan panel bila Σ melebihi kapasitas armada gudang | non-angka |
| F2-11 | Picking & daftar antar multi-gudang | Joseph | Dipisah per gudang (× slot × armada); `lokasiId` = `kode_konfig` (IG-03) | non-angka |
| F2-12 | Data pengajuan Mitra | Randy (+ hukum) | Nama & jenis usaha, alamat & titik dalam zona, 1–3 foto tempat usaha, NIB/NPWP opsional; **tanpa KTP** di area C | non-angka |
| F2-13 | Cara verifikasi Mitra | Randy | Manual oleh admin (`mitra.verifikasi`), setujui/tolak beralasan/minta perbaikan, ajukan ulang setelah jeda teknis, bisa dicabut | non-angka |
| F2-14 | Level harga akun Mitra Grosir | Randy | Memakai level `MITRA_GROSIR` yang ada (K-08) di jalur pesanan Mitra, tanpa syarat grup, dengan minimum order | non-angka (mengikuti K-08) |
| F2-15 | Perlukah harga Mitra lebih murah dari harga grup (level terpisah)? | Randy | Agen tidak memutuskan (keputusan harga). Bawaan kode: tidak ada level baru | **keputusan harga — TERBUKA** |
| F2-16 | Dasar hitung minimum order B2B | Randy | Pola K-23: harga termasuk PPN, sebelum diskon, tanpa biaya admin & ongkir | non-angka |
| F2-17 | Akun usaha vs akun konsumen; B2B di grup konsumen | Randy | Satu nomor HP = satu akun (ganti `jenis_pelanggan`); boleh ikut grup konsumen dengan harga grup biasa | non-angka |
| F2-18 | COD untuk B2B | Randy | Tidak; bayar di muka (QRIS/VA) sampai tempo E1 aktif | non-angka |
| F2-19 | Pendaftaran Franchise | Randy | Hanya oleh owner berdasarkan perjanjian di luar aplikasi; tanpa pendaftaran mandiri; 1 akun per outlet | non-angka |
| F2-20 | Sel FRANCHISE kosong | Randy | Fallback ke `MITRA_GROSIR`, lalu `SATUAN`, ditandai di panel (pola K-27) | non-angka (mengikuti K-27) |
| F2-21 | Aktivasi level FRANCHISE | Joseph | Flag owner + TOTP, wajib dry-run pagar; setelah aktif pelanggaran = error, K-42 | non-angka |
| F2-22 | Angka minimum order Mitra (`mitra.min_order_rp`) & MOQ per produk | Randy | — (kosong → jalur Mitra tidak tersedia) | **angka — TERBUKA** |
| F2-23 | Model pendapatan Franchise (biaya waralaba, royalti) | Randy | — (keputusan bisnis di luar aplikasi; tidak dibangun) | **model pendapatan — TERBUKA** |
| F2-24 | Faktur pajak B2B | Randy (+ konsultan pajak) | Fase 2: nota dengan rincian PPN (G-04); e-Faktur di luar Fase 2; konfirmasi konsultan | non-angka |
| F2-25 | Tahapan tempo | Randy | E0 sekarang; E1 berbasis undangan, empat mata, 1 tagihan terbuka, tanpa biaya/denda/bunga; E2 di luar Fase 2; aktif hanya setelah §E.4 | non-angka |
| F2-26 | Pencatatan piutang tempo | Joseph | Ledger piutang append-only terpisah; saldo tetap ≥ 0; refund atas tagihan tempo mengurangi piutang dulu; saldo boleh dipakai melunasi | non-angka |
| F2-27 | Lewat jatuh tempo | Randy | Tempo dibekukan + semua pesanan B2B baru ditolak sampai lunas; tinjauan `TEMPO_LEWAT`; penagihan & write-off manual empat mata | non-angka |
| F2-28 | KYC tempo | Randy (+ hukum) | NIK + foto KTP pemilik + NIB, terenkripsi, akses tercatat; dibangun hanya setelah pendapat hukum | non-angka |
| F2-29 | Angka tempo: limit per akun, plafon total, jangka hari, syarat riwayat | Randy | — (kosong → 0 → tempo tidak tersedia) | **angka — TERBUKA** |
| F2-30 | Merge & rilis Fase 2 sebelum pilot | Randy + Joseph | Boleh merge di balik flag mati; production hanya setelah T-046 pilot + Reality Checker + persetujuan pemilik squad | non-angka |
| F2-31 | Target KPI Fase 2 (§2.3) | Randy | — (baseline dari pilot) | **angka — TERBUKA** |
| F2-32 | Biaya admin pesanan B2B (`biaya_admin.pesanan_b2b`) | Randy | — (kosong = tidak ditagih, wajib dikonfirmasi "sengaja kosong") | **angka — TERBUKA** |
| F2-33 | Batas teknis Lingkaran | Joseph | Nilai env (batas teknis, bukan bisnis), ditinjau setelah pilot | non-angka |
| F2-34 | Harga/margin level FRANCHISE per produk & minimum order Franchise | Randy | — (kosong → fallback F2-20; `franchise.min_order_rp` kosong → jalur Franchise tidak tersedia) | **angka — TERBUKA** |
| F2-35 | Penyimpanan foto pengajuan & dokumen KYC | Joseph (+ hukum) | Object storage region Indonesia (H12), URL bertanda tangan berumur pendek, masa simpan dari env ditetapkan bersama hukum | non-angka |
| F2-36 | Tempo vs keputusan §2 "default bayar di muka" | Randy | Tempo baru aktif setelah manusia menambahkannya ke `keputusan.md` §2 (agen tidak mengubah keputusan.md) | non-angka |

**Tindakan luar yang tetap dibutuhkan (bukan keputusan agen):** teks S&K Mitra, perjanjian tempo, dan Kebijakan Privasi versi Fase 2 dari konsultan hukum; pendapat hukum tempo & KYC; koordinat gudang dan zona baru (Joseph); persetujuan template WA baru di Meta; server staging (T-045).
