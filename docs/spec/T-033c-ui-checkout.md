# T-033c — UI checkout grup + "Ikut grup" / "Buat grup" di web

| Atribut | Nilai |
|---|---|
| Task | T-033c (sub-task T-033), branch `task/T-033c-ui-checkout` |
| Basis | `origin/main` + merge `origin/task/T-033b-checkout-tagihan` (PR #55) + `origin/task/T-028-detail-produk` (PR #54). **Merge setelah #54 dan #55** |
| Penyusun | Frontend Developer (squad Build & QA, pemilik: Joseph) |
| Status | Draf, menunggu review |
| Sumber wajib | `CLAUDE.md` (aturan harga), T-033b §2/§3a (pratinjau, tujuan, Siap `totalDilihatRp`, terbit `totalDisetujuiRp`, 409 `CHECKOUT_BERUBAH`), T-007 H-04/H-05/H-09, T-008, T-024 (LG-01), T-027, T-028 (DP-04), T-029 (H-10), K-12, K-17, K-25, U-09, ONG-04, CK-01, CK-03, CK-11 |
| Keputusan baru | CU-01–CU-08, CK-14 di `project-specs/keputusan-terbuka.md` |

Tidak ada harga sungguhan dan tidak ada hitungan uang di klien: setiap angka di layar berasal dari `GET /api/grup/:kode/checkout` (T-033b) dan hanya dipetakan ke label.

## 1. Lingkup

| Bagian | Berkas |
|---|---|
| Klien API checkout (pratinjau, tujuan, Siap, terbit) + validasi respons | `apps/web/src/checkout/api.ts` |
| Logika murni (keadaan halaman, rincian, aksi anggota/host, 409, galat) | `apps/web/src/checkout/logika.ts`, `teks.ts` |
| Halaman H-09 `/checkout/:kode` (lazy) | `apps/web/src/checkout/HalamanCheckout.tsx`, `checkout.css` |
| Sumber tujuan web (LG-01/CK-01) + pilihan slot | `apps/web/src/grup/tujuan.ts`, `PilihDropPoint.tsx` |
| Layar Buat Grup `/grup/baru` (lazy) | `apps/web/src/grup/HalamanBuatGrup.tsx` |
| Radio kartu bersama | `apps/web/src/komponen/PilihanKartu/` |
| H-05: "Ikut grup" aktif + tombol ke checkout | `apps/web/src/grup/HalamanGrup.tsx`, `tampilan.ts` |
| H-03: "Buat grup baru" aktif (lembar Belanja Bareng) | `apps/web/src/halaman/DetailProduk.tsx` |
| Klien grup: PUT, 204, `rincian` galat, `buat`, `slotKirim` | `apps/web/src/grup/api.ts` |
| API minimal slot (CU-02) | `apps/api/src/grup/{rute,layanan}.ts`, `packages/domain/src/grup/port.ts`, `packages/db/src/repo/grup.ts` |

## 2. Ikut grup & Buat grup (LG-01, CK-01)

- Body `tujuan` = `{ jenis: "DROP_POINT", dropPointKode }`. Opsi = drop point zona dari `GET /api/zona` (kunci query `["zona"]`, sama dengan H-01). **Bawaan = drop point pertama = pusat zona** (CU-01). Bila daftar zona gagal dimuat, cadangan = drop point yang tersimpan bersama zona di HP. Server tetap memetakan kode → id dan menolak zona lain (403 `ZONA_BERBEDA`).
- H-05 bukan anggota: kartu pilihan drop point + "Ikut grup" (dulu nonaktif "Segera bisa ikut"). Tanpa zona → ajakan pilih zona (kembali ke `/g/KODE`). **Putaran 2:** selama daftar zona pertama kali dimuat, kartu diganti skeleton "Memuat tempat ambil…" dan "Ikut grup" `aria-disabled` (`langkahIkut` → `MEMUAT_ZONA`), agar bawaan pusat zona (CU-01) yang dipakai, bukan cadangan dari HP.
- Buat grup `/grup/baru`: jadwal kirim dari `GET /api/grup/slot-kirim?zona=` (CU-02), slot tempat akun sudah punya grup ditandai dan diberi tautan ke grupnya (U-03 DEFAULT), drop point, info bayar, "Buat grup & ajak tetangga" → `POST /api/grup` → H-05 (bagikan WhatsApp). Galat S&K/masuk/zona memakai `pesanGalatAksi` H-05.
- Dari detail produk ("Buat grup baru"), path produk dibawa lewat state navigasi (hanya `/p/{uuid}`). Setelah grup dibuat, H-05 menampilkan petunjuk "Grup sudah dibuat. Barang yang kamu lihat tadi belum masuk grup. Tambahkan produk dari halaman produk." + "Kembali ke produk" (selama keranjang grup kosong). Catatan: menambah barang ke keranjang grup dari web masih menunggu DP-04/U-03.
- Tombol "Buat grup & ajak tetangga" memakai `aria-disabled` + alasan terbaca (offline, belum ada jadwal, sudah punya grup di jadwal itu, belum pilih tempat ambil).
- Alamat rumah **ditunda** (belum ada API alamat): opsi "Antar ke rumah" tampil nonaktif "Segera hadir" di checkout (CU-03).

### API baru `GET /api/grup/slot-kirim?zona=KODE`

Sesi pembeli + batas laju umum grup (bukan jatah enumerasi kode). Endpoint menerima **kode zona publik mana pun** (kode yang sama dengan `GET /api/zona`, bukan hanya zona akun): yang dibuka hanya jadwal slot (tanpa data akun/grup), sehingga tidak ada kebocoran; zona akun tetap ditegakkan saat `POST /api/grup` lewat zona drop point (putaran 1). Batas grup baru (`max(TTL, slot.min_menit_grup_baru)`) diterapkan di SQL (`cut_off_pada > sekarang + menit`) sebelum LIMIT, lalu disaring ulang dengan `cekSlotBolehGabung`. Query ketat (`zona` = pola kode konfigurasi; field lain → 400). Jawab `{ slot: [{ id, tanggal, mulai, selesai, cutOffPada }] }`: slot DIBUKA di zona aktif, cut-off setelah sekarang, lolos `cekSlotBolehGabung` (TTL / `slot.min_menit_grup_baru`), maks 10, urut cut-off. Zona tidak ada/nonaktif → 404 `ZONA_TIDAK_DITEMUKAN`. Tanpa data akun/grup lain. `POST /api/grup` tetap memeriksa ulang di dalam kunci.

## 3. Checkout `/checkout/:kode` (H-09)

Urutan blok: kepala (kembali ke grup, jam tutup, chip "Harga Belanja Bareng berlaku" / "Harga satuan") → kartu "Total berubah" (409) → masalah server (+ "Lihat grup") → cara kirim (drop point zona peserta; ganti = `PUT tujuan`, catatan "membatalkan tanda Siap semua anggota") → barang (lipat; qty × harga + jenis harga) → rincian (subtotal, Diskon = satu baris total potongan tanpa nominal promo per barang (K-21/U-09), biaya admin bila > 0, **Ongkir (perkiraan)** + "Ongkir ditagih di tagihan final" (ONG-04) atau "Ongkir (ambil di drop point)", Gratis ongkir bila ada, total, status PPN "Harga sudah termasuk PPN"/"Bebas PPN", alasan gratis ongkir tidak memenuhi syarat) → host: Siapa yang bayar → Pakai Saldo NEKAT → CTA lengket.

- **Anggota:** CTA "Siap · Rp{total}" mengirim `{ siap: true, pakaiSaldo, totalDilihatRp }` dengan `totalDilihatRp` = `tagihanSaya.totalRp` yang sedang ditampilkan. Sudah Siap → kartu "Kamu sudah Siap" + total yang disetujui + "Batal Siap".
- **Host:** jumlah anggota belum Siap (tanpa nama), pilihan "Tiap orang bayar sendiri" / "Saya bayar untuk semua (n orang)" (K-17/K-25). Bayar semua memuat `?mode=HOST` (R-1) → daftar samaran + total per anggota + rincian gabungan + "Selisih harga nanti masuk Saldo NEKAT kamu". Tombol "Terbitkan tagihan · Rp{total}" → konfirmasi dua langkah (CU-06) → `POST tagihan` dengan kunci idempotensi `web:<hex>` (dipakai ulang saat dicoba lagi) dan `totalDisetujuiRp` hanya bila HOST atau pakai saldo (kontrak T-033b). Tombol `aria-disabled` + alasan terbaca bila ada anggota belum Siap / masalah / total belum tersedia.
- **Putaran 1 (review):** logika terbit dipindah ke `apps/web/src/checkout/terbit.ts` (murni, dites `terbit.test.ts`): `NiatTerbit` (kunci idempotensi dipakai ulang setelah galat jaringan/409/503, dibuang setelah sukses), `tanganiGalatAksi`, `reduksiPilihanHost` (ganti cara bayar atau saldo → konfirmasi dibatalkan), `dataHostSegar` (data `?mode=HOST` lebih tua dari saat mode diganti tidak dipakai → skeleton, tombol tertahan), `keadaanKartuBerubah`, `modelCta`. Konfirmasi terbit kini **di dalam bilah CTA** ("Terbitkan tagihan sekarang?" + "Ya, terbitkan · RpX" + Batal; fokus ke tombol Ya). `?mode=HOST` memakai polling 30 detik yang sama dengan pratinjau.
- **Putaran 2 (review):**
  - **Ganti tempat ambil (WCAG 3.2.2)** — `apps/web/src/checkout/ganti-tujuan.ts`: memilih radio hanya mengubah draf lokal (`reduksiDrafTujuan`); `PUT tujuan` dikirim lewat tombol eksplisit "Simpan tempat ambil" (+ "Batalkan perubahan"). Bila ada yang sudah Siap (`risikoGantiTujuan`: host tahu jumlah pasti = `akunBerbarang` − host berbarang − `belumSiap`; anggota hanya tahu pasti bila 0, selebihnya teks tanpa angka) muncul konfirmasi "Mengganti tempat ambil membatalkan tanda Siap N anggota. Lanjutkan?" (fokus ke "Ya, ganti tempat ambil"; Batal kembali ke tombol Simpan). Selama mutasi radio hanya `aria-disabled` (prop `sibuk` di `PilihanKartu`), tidak `disabled`, agar fokus tidak hilang. Selama ada draf belum disimpan, CTA Siap/Terbitkan ditahan dengan alasan "Simpan tempat ambil dulu sebelum lanjut."
  - **Konfirmasi terbit terikat total**: `MINTA_KONFIRMASI` menyimpan total saat "Terbitkan" ditekan; `konfirmasiBerlaku` palsu bila total berubah (polling) atau status jadi tidak boleh → konfirmasi dibatalkan (tidak hidup lagi walau total kembali).
  - `?mode=HOST` gagal → pesan galat + "Coba lagi" (Retry-After dihormati).
  - Label ongkir rincian gabungan: `caraKirimGabungan` — ongkir gabungan Rp0 = semua drop point → "Ongkir (ambil di drop point)"; ada ongkir → "Ongkir (perkiraan)" + catatan tagihan final.
  - Kartu "Total berubah" ber-`key={padaMs}`: 409 berikutnya memfokus ulang kartu.
  - Mode SENDIRI tanpa saldo: tombol & konfirmasi terbit **tanpa nominal**, karena server tidak menegakkan total di mode itu (CK-14).
- **409 `CHECKOUT_BERUBAH`** (Siap atau terbit): pratinjau dimuat ulang, kartu `role="alert"` (fokus) "Tadi kamu melihat RpA. Total terbaru RpB." + "Setuju & Siap · RpB" / "Setuju & terbitkan · RpB" (B = total pratinjau yang diterima SETELAH 409; sebelum itu `rincian.totalTerbaruRp`) + Batal yang selalu tampil. Bila setelah dimuat ulang total tetap tidak tersedia (pratinjau ber-`masalah`, atau bayar semua tanpa `bayarSemua`), kartu ditutup otomatis dan blok masalah yang tampil. CTA bawah disembunyikan selama kartu terbuka.
- **Setelah terbit:** diarahkan ke `/tagihan/:id` (T-029; gabungan lebih dulu). Membuka checkout grup yang sudah terbit → daftar tagihan dengan "Bayar Rp{sisa}" / "Lihat tagihan"; anggota tanpa tagihan → "Tagihanmu dibayar oleh host" (CU-08).
- **Saldo:** toggle tampil bila saldo tersedia > 0. Klien tidak menghitung saldo dipakai (CU-05).
- **Keadaan:** memuat (skeleton), 401 → "Masuk" (`?kembali=/checkout/KODE`), 403 akun dibekukan/dihapus (tanpa coba lagi), 404/kode salah → "Checkout tidak ditemukan", 429 & 503 → pesan server + "Coba lagi" nonaktif selama Retry-After, offline / jaringan → "Gagal terhubung", galat aksi 422 (`STOK_KURANG`, `PRODUK_TIDAK_TAYANG` → "Lihat grup"), 409 lain → "Muat ulang", CSRF → muat ulang (setelah satu ulang otomatis).
- Polling 30 detik selama pengumpulan (host melihat Siap anggota; anggota melihat tagihan terbit).
- H-05 anggota: tombol "Checkout & tandai Siap" / "Checkout & terbitkan tagihan" / "Lihat tagihan".

## 4. Tes

| Berkas | Isi |
|---|---|
| `apps/web/src/checkout/logika.test.ts` | keadaan 401/403/404/429/503/0/502; rincian label (diskon, ongkir perkiraan, subsidi); PPN; aksi anggota; status terbit host (belum Siap, masalah, HOST tanpa total); body terbit (total hanya bila wajib); kunci idempotensi sesuai pola; tagihan tujuan; 409; pesan galat |
| `apps/web/src/checkout/terbit.test.ts` | kunci idempotensi sama setelah galat jaringan & 409, baru setelah sukses; reset konfirmasi saat cara bayar/saldo berubah; data HOST basi; kartu berubah (memuat / terbaruRp vs data setelah 409 / tutup); model CTA host-konfirmasi/anggota/offline; (putaran 2) konfirmasi batal saat total berubah/status tidak boleh, SENDIRI tanpa saldo tanpa nominal, CTA ditahan saat tempat ambil belum disimpan |
| `apps/web/src/checkout/ganti-tujuan.test.ts` | (putaran 2) memilih opsi tidak mengirim PUT; Simpan mengirim; konfirmasi bila ada yang Siap (Batal tidak mengirim, Ya sekali); jumlah Siap host pasti / anggota tanpa angka; model tombol simpan (offline, selama PUT) |
| `apps/web/src/checkout/api.test.ts` | fetch palsu: path & mode HOST, validasi 502, PUT tujuan 204 + CSRF dari `/api/saya`, body Siap, rincian 409, **CSRF retry sekali** dengan body/kunci sama, tidak berputar, Retry-After, jaringan; `apiGrup.buat`/`slotKirim` |
| `apps/web/src/checkout/HalamanCheckout.test.ts` | render statis (pola Katalog.test.ts): anggota, antar rumah, sudah Siap, masalah, host belum/semua Siap, saldo, terbit, kode salah, Buat Grup tanpa zona |
| `apps/web/src/grup/tujuan.test.ts` | bawaan pusat zona, cadangan, zona hilang, opsi mengikuti zona tujuan peserta, slot U-03 |
| `apps/web/src/zona/simpanan.test.ts` | kembali ke `/checkout/KODE` & `/grup/baru` |
| `apps/api/src/grup/rute.test.ts` | slot-kirim: 401/503, 200 field publik, 404, query ketat |
| `apps/api/src/grup/grup.int.test.ts` (PG16) | slot zona: urutan, DITUTUP/terlalu dekat/zona lain tidak ada, 404, 401; buat grup via `dropPointKode` → 201 |

Screenshot mobile (data fiktif, 390×844 terang & gelap, 320 px; tanpa scroll samping) disimpan di luar repo.

## 5. Ditunda

| Hal | Bergantung |
|---|---|
| Antar ke rumah / alamat | API alamat (CU-03) |
| Perkiraan saldo sebelum Siap | CU-05 |
| Nama grup, barang ikut saat buat grup / tambah dari detail | LG-04, DP-04, U-03 (CU-07) |
| Pindah ke bayar semua setelah terbit | CK-08 |
| Tes end-to-end Playwright di CI (T-043): klik nyata yang tidak tercakup tes murni/render statis — fokus & `scrollIntoView` kartu "Total berubah", fokus tombol "Ya, terbitkan" di bilah CTA, kartu tertutup otomatis setelah refetch, skeleton saat ganti ke bayar semua, navigasi ke `/tagihan/:id` setelah terbit, petunjuk "Kembali ke produk" setelah Buat Grup dari detail | T-043 |
