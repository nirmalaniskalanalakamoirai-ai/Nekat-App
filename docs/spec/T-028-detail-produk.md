# T-028 — Halaman detail produk H-03 `/p/:slug`

| Atribut | Nilai |
|---|---|
| Task | T-028 (`task/T-028-detail-produk`) |
| Tanggal | 12 Des 2026 |
| Penyusun | Frontend Developer (squad Build & QA, pemilik: Joseph) |
| Sumber | CLAUDE.md (aturan harga), `keputusan.md` G-01, K-20, K-27, K-32, PG-6; `keputusan-terbuka.md` U-03, U-09, KP-01..KP-05, LG-01; T-007 H-03; T-008 §0, §1.4, §2, §4; T-017; T-024; T-025; T-027 |
| API | **Tidak diubah.** `GET /api/katalog/produk/:id` (T-025) sudah cukup. Sumber harga tidak disentuh |
| Angka | Semua contoh FIKTIF. Tidak ada harga, margin, atau syarat grup di kode |

## 1. Judul backlog vs dokumen

Backlog: "pilih satuan jual (1 pcs, grup 6+, grup 12+), progress grup, tombol 'Ikut grup' (cek S&K), tombol 'Ajak tetangga via WhatsApp'". Ini bertentangan dengan G-01 (grup = keranjang campur, tidak ada tangga kuantitas per produk), sesuai catatan T-008 §0 dan U-02. **Yang dibangun mengikuti T-007 H-03 / T-008 §2:**

- "Pilih satuan jual" = satuan P-03 yang tayang (1 pcs, 3 pcs, lusin, dus, koli), **bukan** "grup 6+/12+".
- "Progress grup" = progres grup milik pengguna (`PitaGrup` + `ChipProgres` T-027), bukan progres per produk.
- "Ikut grup" = tombol **"Belanja Bareng"** (nama di T-007 H-03), dengan gerbang masuk → S&K.

PM masih perlu menyelaraskan judul backlog T-028 (U-02).

## 2. Yang dibangun (apps/web)

| Berkas | Isi |
|---|---|
| `halaman/DetailProduk.tsx`, `detail-produk.css` | Halaman H-03: foto/placeholder, kategori, nama, label stok, `Harga varian="detail"`, chip promo, chip progres, pemilih satuan, catatan zona, kartu Belanja Bareng (pita progres + ajak tetangga), keterangan, bilah CTA lengket di atas navigasi, lembar Belanja Bareng |
| `katalog/detail.ts` | Logika murni: slug → id, urutan & label opsi, satuan bawaan/terpilih, keadaan halaman (memuat/404/offline/429/503/zona/galat), alasan tombol beli nonaktif, langkah "Belanja Bareng", kode dari link grup yang ditempel |
| `komponen/PemilihSatuan/` | `PemilihSatuan` T-008 §2: `fieldset` + radio native (panah bekerja, opsi habis dilewati), kartu opsi ≥ 56 px, tanda pilihan bentuk + warna, harga opsi lewat `Harga` + `tampilanSatuan` |
| `katalog/api.ts` | `DetailProdukApi` + `deskripsi`, `kategori`, `satuanUtamaId`, `namaVarian`, `promo` (null atau bentuk PR #52 `{ label, berlakuSampai }`; bentuk lain → null). `kunciDetail` dipakai bersama keranjang |
| `api/klien.ts` | `GalatApi.tungguDetik` dari `Retry-After` (429/503) |
| `main.tsx` | Rute `/p/:slug`. Ruang bawah untuk bilah CTA = elemen `.detail__ruang-cta` di halaman yang memang punya bilah (layar galat/404 tidak) |
| `legal/api.ts` | `KUNCI_STATUS_PERSETUJUAN` + `ambilStatusPersetujuan` (satu `queryFn` bersama H-08 dan detail; hasil `StatusPersetujuan \| "BELUM_MASUK"`) |
| `zona/simpanan.ts` | `tujuanSetelahZona` juga menerima `/p/{uuid}` (pola ketat) → kembali ke detail setelah pilih zona |
| `halaman/Katalog.tsx` | Snackbar kartu "Ditambahkan 1 {satuan}" kini punya aksi **"Ganti satuan"** → detail (T-008 §1.7), bila produk punya > 1 satuan |

### 2.1 Harga (PG-6, CLAUDE.md)
- Harga hanya lewat `tampilanSatuan(satuan)`, fungsi yang sama dengan kartu & keranjang. Detail tidak menghitung harga, tidak mengalikan jumlah (U-04 tidak dipakai: total ada di server/checkout).
- Satuan bawaan = `satuanUtamaId` dari server = satuan yang tampil di kartu, **apa adanya, juga bila HABIS** (DP-03). Server sudah memilihnya (satuan pertama yang tersedia, atau satuan pertama bila tidak ada yang tersedia, domain `katalog/susun.ts`); klien tidak memilih ulang. Cadangan (terkecil yang tidak habis) hanya bila `satuanUtamaId` tidak dikirim / tidak ada di daftar. Jadi satuan & harga pertama yang terlihat di detail **sama persis** dengan kartu.
- Promo = chip label terpisah di luar blok `Harga` ("Promo: " untuk pembaca layar, "s.d. {hari}" bila ada batas). `promo: null` → tidak ada chip. Offline → promo & harga disembunyikan ("—").

### 2.2 Stok (K-20)
- Semua satuan habis: foto diabukan, label "Stok habis, segera distok", `fieldset` nonaktif (satuan kartu tetap bertanda terpilih), kedua tombol CTA nonaktif, kartu Belanja Bareng: "Produk ini sedang habis, jadi belum bisa masuk grup."
- Paragraf alasan stok dirender dari status stok satuan terpilih (`alasanStok`), bukan dari alasan tombol beli; setiap `aria-describedby` menunjuk elemen yang ada (dites).
- Satu satuan habis: opsi itu nonaktif ("Stok habis"), bawaan pindah ke satuan lain. Bila pilihan pengguna menjadi habis setelah data diperbarui, pilihan pindah ke bawaan dan diumumkan `aria-live` ("{lama} habis. Pilihan diganti ke {baru}.").
- "Stok sedang dicek" (IG-02): opsi bisa dipilih, tombol beli nonaktif dengan alasan.

### 2.3 Tambah ke keranjang
Keranjang sementara per zona (sama dengan kartu T-026). Sudah ada di keranjang → stepper di bilah CTA. Zona belum dipilih → tombol nonaktif merujuk catatan zona, tautan "Pilih zona" membawa `kembali=/p/{id}`.

### 2.4 Belanja Bareng ("Ikut grup", cek S&K)
Urutan gerbang (`langkahBelanjaBareng`): offline / stok tidak bisa dibeli → nonaktif; status login / persetujuan belum diketahui → nonaktif sesaat; **belum masuk** (`GET /api/grup/saya` 401/403, atau status persetujuan `"BELUM_MASUK"` dari cache bersama H-08) → `linkMasuk('/p/{id}')`; **perlu setuju S&K** (`GET /api/persetujuan`, aturan sama dengan `arahSetelahMasuk` T-017) → `linkPersetujuan('/p/{id}')`; selain itu lembar Belanja Bareng:
- Punya grup berjalan → daftar grupmu (teks pita + jadwal bila > 1) dengan tombol "Lihat grup" (`/g/KODE`) + keterangan bahwa barang belum bisa langsung masuk grup dari detail (DP-04).
- Lembar dibuka dengan fokus ke judul (bukan kolom isian: keyboard HP tidak langsung muncul); isian tempel dikosongkan setiap lembar ditutup.
- Belum punya grup → "Punya link grup? Tempel di sini" (link `…/g/KODE` atau kode saja; hanya kode yang dipakai, navigasi tetap di aplikasi) + "Buat grup baru" nonaktif ("segera hadir", LG-01 / H-04 mode grup belum ada).

Server tetap menjadi gerbang terakhir (403 `BELUM_SETUJU_SK` di gabung, T-024).

### 2.5 Progres grup & ajak tetangga
- `PitaGrup` (T-027) di kartu Belanja Bareng bila online dan punya grup berjalan. `ChipProgres` di bawah harga memakai `chipKartu` dengan aturan yang sama dengan kartu (KP-01/02/03).
- `AjakTetangga` (T-024, varian sekunder) hanya bila **tepat satu** grup berjalan (DP-05); link dari `linkGrup(baseUrlLinkGrup(), kode, pathLink)`.
- K-27: satuan tanpa Harga Belanja Bareng diberi catatan "Satuan ini tidak dapat Harga Belanja Bareng; di grup tetap harga satuan". Tidak ada angka "3 orang" di teks (TC-UI-12g), tidak ada kata "Mitra"/"drop point" (R2).

### 2.6 Keadaan halaman
| Keadaan | Tampilan |
|---|---|
| Slug bukan UUID | "Produk ini sudah tidak tersedia" + "Ke katalog", **tanpa** memanggil API |
| Memuat | Skeleton + `role="status"` "Memuat produk…" (`aria-busy`) |
| 404 / 400 | "Produk ini sudah tidak tersedia" + "Ke katalog" |
| 400 `ZONA_TIDAK_DIKENAL` | Pesan zona + "Pilih zona" |
| Offline tanpa data (query dijeda) | Pesan offline (bukan skeleton tanpa akhir) |
| Offline dengan data | Isi tetap tampil, harga "—", tombol nonaktif merujuk pita offline |
| 429 | "Terlalu banyak permintaan…" + hitung mundur `Retry-After`. Pembaca layar: "Coba lagi dalam N detik" diumumkan SEKALI bersama galat (`role="alert"`), angka berjalan `aria-hidden`, dan "Sekarang bisa coba lagi." sekali saat tombol aktif. Tombol memakai `aria-disabled` (bukan `disabled`) dan layar galat dipertahankan selama memuat ulang, sehingga fokus tetap di "Coba lagi" setelah percobaan gagal lagi |
| 503 | Pesan server katalog (aman untuk pembeli) + "Coba lagi" (+ hitung mundur bila ada `Retry-After`) |
| Galat lain / jaringan | "Gagal memuat. Periksa sinyal lalu coba lagi." + "Coba lagi" (tanpa detail internal) |

Ulang otomatis: tidak untuk 400/404/429, maksimal 1× untuk lainnya.

## 3. Penyimpangan dari T-007/T-008 (dicatat)
1. Galeri geser/zoom (T-007 blok 1): API hanya mengirim satu `gambarUrl` → satu foto, alt "Foto {nama}".
2. Merek, isi/berat, "Bebas PPN" (G-04), `setaraPerPcs` (U-01), stok `TERBATAS`/`sisa`: belum ada di API → tidak dirender.
3. Stepper jumlah + "Total Rp —" sebelum menambah (T-007 blok 5, U-04): diganti stepper keranjang di bilah CTA (sama dengan kartu); total tetap dari server.
4. "Belanja Bareng" belum memasukkan barang ke keranjang grup (DP-04); "Buat grup baru" nonaktif (LG-01).
5. Harga detail tetap konteks KATALOG walau punya grup (KP-01 DEFAULT, sama dengan kartu).

## 4. Tes
- `katalog/detail.test.ts` (logika murni): slug, urutan opsi (TC-UI-20), varian bernama, bawaan/terpilih (TC-UI-21, DP-03), keadaan 404/400/zona/429/503/offline/galat, `bolehUlang`, `bacaTunggu`, alasan tombol, label stok, langkah Belanja Bareng (masuk / S&K / dokumen belum dimuat / lembar), tempel link grup, `keDetail` (field baru, promo null & bentuk PR #52, respons lama).
- `halaman/DetailProduk.test.ts` (render statis, pola `Katalog.test.ts`): isi & CTA, radiogroup + pilihan bawaan, promo null / label terpisah tanpa mengubah harga, satu satuan (TC-UI-24), semua habis (K-20), zona belum dipilih, kata terlarang & tanpa "grup 6+/12+", K-27, pita + ajak tetangga + chip, tamu/tanpa grup, > 1 grup, keadaan 404/429/503/memuat.
- **Kesetaraan end-to-end kartu vs detail:** dari respons API mentah yang sama, halaman `Katalog` dan halaman `DetailProduk` dirender penuh; blok `.harga` kartu dan `.harga--detail` dibandingkan (kalimat pembaca layar + teks terlihat) untuk 3 kasus (pcs + harga grup, dus nominal besar tanpa harga grup, satuan pertama habis → utama lusin), masing-masing dengan dan tanpa promo. Diulang di browser lewat Playwright (klik kartu → detail): identik.
- Putaran 1: kasus PG-6 `[A: HABIS, B: TIDAK_DIKETAHUI]` (utama = A di kartu & detail) dan promo dengan `berlakuSampai` (teks chip identik); rujukan `aria-describedby` selalu ada; cache `"BELUM_MASUK"` tidak melewati gerbang S&K; Retry-After live region.
- **Tes interaksi** (ganti satuan klik & panah, auto-pindah saat satuan terpilih jadi HABIS + pengumuman, fokus "Coba lagi" setelah 429 berulang, lembar tanpa autofokus & reset isian): repo belum punya jsdom/Playwright, jadi dijalankan sebagai skrip Playwright di luar repo (semua lulus). **Catatan untuk Test Automation (T-043):** pindahkan skenario ini ke suite E2E repo.
- `zona/simpanan.test.ts` (kembali ke `/p/{uuid}`, tolak bentuk lain).
- Screenshot Playwright 390×844 terang & gelap, 320 px, tamu, stok habis, 404, lembar grup, setelah tambah lusin (data mock FIKTIF). Tanpa scroll horizontal; semua target sentuh terlihat ≥ 44 px (diukur).

## 5. Keputusan terbuka baru
DP-01..DP-06 di `project-specs/keputusan-terbuka.md` (section "Dari T-028").
