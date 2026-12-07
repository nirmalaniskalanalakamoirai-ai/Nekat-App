# T-027 — Kartu produk final + progres grup

| Atribut | Nilai |
|---|---|
| Task | T-027 (`task/T-027-kartu-produk-grup`) |
| Tanggal | 7 Des 2026 |
| Penyusun | Frontend Developer (squad Build & QA, pemilik: Joseph) |
| Sumber | CLAUDE.md (aturan harga), `keputusan.md` (G-01, K-09, K-14, K-20, K-23, K-27, K-32, K-38, P-17, F-15, F-16), `docs/spec/T-008-komponen-ui.md` §0, §1, `engine-harga.md` PG-6 & §7, T-022a, T-024, T-025, T-026 |
| Angka | Semua contoh FIKTIF. Tidak ada harga, margin, atau minimum belanja di kode |

## 1. Judul backlog vs dokumen

Backlog T-027 masih menulis progres "X/Y di zona kamu · Z lagi → harga". Ini bertentangan dengan G-01/K-09/K-14 (grup = keranjang campur dengan syarat jumlah orang + minimum belanja, **tidak ada** progres per produk per zona). Sesuai aturan task, **dokumen yang menang**. Yang dibangun mengikuti T-008 §1.6 (`ProgresGrupRingkas`, DEFAULT SEMENTARA U-02):

- **Pita** di atas grid katalog berisi teks lengkap + dua batang progres (jumlah orang, total belanja grup).
- **Chip pendek** di kartu ("Kurang {n} orang" / "Tambah Rp… lagi"). Chip "✓ Harga Belanja Bareng berlaku" **disembunyikan** di kartu sampai KP-01/U-03 diputuskan (putaran review 1).
- Frasa "di zona kamu" dihapus. Nama grup belum ada di API (LG-04), jadi teksnya "Grupmu".

PM sebaiknya menyelaraskan judul backlog T-027/T-028 (U-02).

## 2. Yang dibangun

### 2.1 API: `GET /api/grup/saya` (apps/api/src/grup)
- Endpoint baca minimal di belakang `autentikasiPembeli` (401 bila belum masuk, 403 T-016c untuk akun dibekukan/dihapus). Respons memakai `Cache-Control: no-store`.
- Mengembalikan `{ grup: [{ kode, pathLink, status, tagihanTerbit, peranSaya, slot, syarat }] }`. Isinya hanya grup **tahap pengumpulan** (`status IN (DIBUKA, AKTIF) AND tagihan_diterbitkan_pada IS NULL`, disaring di SQL) tempat akun sesi menjadi peserta hidup. Urutannya dari cut-off slot terdekat, maksimal 5 grup (`MAKS_GRUP_SAYA`). Saringan di SQL mencegah grup pasca cut-off memakan batas 5 dan menyembunyikan grup yang masih dibuka. Tiap grup dibaca paralel (`Promise.all`).
- **K-32:** respons tidak memuat keranjang, daftar anggota atau samaran, id akun, gudang, maupun zona. `syarat` hanya berisi agregat grup, sama dengan yang sudah dilihat anggota di `GET /api/grup/:kode`.
- Repo: `RepoGrup.daftarKodeGrupSaya` (tanpa kunci). Layanan memakai ulang `baca()` untuk setiap kode, jadi syarat dihitung dari engine dan snapshot katalog yang sama (PG-6). Grup yang ditinggalkan di antara dua pembacaan akan dilewati.
- Rute statis `saya` (kode grup selalu 6 karakter) tidak memakai jatah anti-enumerasi kode. Di log akses, path ini juga tidak disamarkan menjadi `[kode]`.

### 2.2 Web
| Berkas | Isi |
|---|---|
| `harga/format.ts` | `TampilanHargaKartu` (hargaAktif, hargaCoret, hargaGrup, keterangan), `tampilanDariKatalog`, `teksHarga`. Aturan T-008 §1.4 no. 1–7: harga coret hanya bila lebih besar dari harga aktif (P-17/R3); `GRUP_BERLAKU` menampilkan label; `GROSIR_TIDAK_TERSEDIA` menampilkan catatan tanpa harga coret (K-27); kalimat untuk pembaca layar dibuat satu kali |
| `katalog/api.ts` | `tampilanSatuan(satuan)`: **satu-satunya** jalan ke harga yang tampil di kartu, detail (T-028), dan keranjang (PG-6). Ada juga `kePromo` dan tipe `PromoKartu` |
| `komponen/Harga` | Varian `kartu`, `detail`, dan `baris`. `<s>` diletakkan sebelum harga aktif. Ada satu `.sr-only`; angka visual diberi `aria-hidden` |
| `komponen/KartuProduk` | Keputusan tampilan dipindah ke fungsi murni `tampilan.ts` (`putuskanKartu`, `teksPromo`). Chip promo berada **di luar** blok `Harga`. Chip progres datang dari induk. Stok habis (K-20) tetap berupa teks, bukan tombol |
| `komponen/ProgresGrup` | `PitaGrup` (satu baris per grup berjalan, `role="progressbar"` dengan label sendiri, tautan "Lihat grupmu" 48 px) dan `ChipProgres` (nada success memakai ikon centang + teks) |
| `grup/progres.ts` | Teks pita/chip, `grupBerjalan`, `chipKartu`, `batangProgres`. Semua angka berasal dari server; tidak ada pengurangan di klien; `minAkun` tidak di-hardcode |
| `grup/api.ts` | `apiGrup.saya()` dengan validasi ringan. 401/403 → `null`, artinya **tampilan netral** |
| `grup/sesi.ts` | `KUNCI_GRUP_SAYA`; `segarkanGrupSaya` (invalidate setelah gabung/keluar grup di H-05); `aturUlangGrupSaya` (reset setelah masuk OTP, sehingga data akun/tamu lama dibuang); `keluarPembeli` (keluar akun + reset). Belum ada tombol "Keluar" pembeli di UI (H-13), jadi pemanggil berikutnya wajib memakai `keluarPembeli` |
| `halaman/Katalog.tsx` | Query `["grup","saya"]`. Pita hanya tampil bila online dan ada grup berjalan. Setiap kartu menerima `chipKartu(...)` |

### 2.3 Aturan tampil progres
- Hanya grup tahap pengumpulan (DIBUKA/AKTIF, tagihan belum terbit, K-22) yang ditampilkan.
- Chip kartu hanya muncul bila: tepat **satu** grup berjalan, satuan punya Harga Belanja Bareng, satuan bisa dibeli, dan pengguna online (lihat KP-02, KP-03). Chip nada success tidak pernah tampil di kartu (KP-01).
- Batang orang: "{n} dari {minAkun} orang", atau "{minAkun} orang tercapai" bila syarat sudah lewat.
- Chip "Harga Belanja Bareng Rp…" dibuat dua bagian (label 13 px / nominal tanpa patah). Di kartu 390 px chip terbagi tepat di antara label dan nominal, tidak di tengah frasa. Teks lengkap 1 baris tidak muat di lebar kartu 390 px tanpa mengubah teks K-38.
- Promo yang `berlakuSampai`-nya sudah lewat tidak ditampilkan.
- Minimum belanja belum dikonfigurasi (`minTotal = null`): tanpa angka rupiah dan tanpa batang total.
- Kata "terbuka" hanya dipakai bila syarat jumlah orang tercapai (F-15).

## 3. Penyimpangan kecil dari T-008 (dicatat)
1. **Harga kartu tetap konteks KATALOG** walau pengguna punya grup (KP-01). T-008 §1.5 menggambarkan state "Konteks grup, syarat terpenuhi" (label + harga grup + coret). Kemampuan itu sudah ada di `Harga` dan teruji, tetapi belum dipakai di katalog.
2. `aria-valuetext` batang progres memakai teks per batang ("2 dari 3 orang", "Rp… dari Rp…"), bukan teks pita lengkap seperti di §1.6. Teks lengkap sudah tampil tepat di atasnya, jadi bila diulang di setiap batang pembaca layar akan membacanya tiga kali.
3. Teks pita memakai "Grupmu" sebagai pengganti "Grup {nama}" (LG-04).
4. **KP-05:** teks pita terpenuhi T-008 §1.6 "Harga Belanja Bareng berlaku untuk semua barang" bertentangan dengan K-27 (satuan tanpa harga Mitra Grosir tetap harga satuan). Diganti "… berlaku untuk barang bertanda Harga Belanja Bareng". PM perlu menyetujui.
5. Chip kartu "Harga Belanja Bareng berlaku" (T-008 §1.6) tidak ditampilkan (KP-01).

## 4. Tes
- Logika murni: `harga/format.test.ts` (format, coret, keterangan, kalimat SR), `grup/progres.test.ts` (semua keadaan pita/chip, minAkun 4, "terbuka", >1 grup, batang), `komponen/KartuProduk/tampilan.test.ts` (keputusan kartu, promo).
- Komponen (render statis): promo terpisah dari `Harga`, chip progres, coret + keterangan, varian detail.
- **Kesetaraan harga kartu vs detail (PG-6):** satu entri satuan API dipakai di respons daftar dan detail, diurai oleh `keKartu`/`keDetail`, lalu dirender sebagai kartu dan sebagai `Harga varian="detail"`. Kalimat pembaca layar dan teks yang terlihat identik untuk 3 satuan. Promo tidak mengubah harga.
- Wiring Katalog (`halaman/Katalog.test.ts`, render statis dengan cache TanStack Query terisi): pita + chip netral hanya di kartu ber-Harga Belanja Bareng; terpenuhi → pita tanpa chip; tanpa login/data/grup → netral.
- `grup/sesi.test.ts`: invalidate setelah gabung/keluar, reset setelah masuk/keluar akun (juga bila POST keluar gagal).
- API: `rute.test.ts` (401/503, 403 AKUN_DIBEKUKAN/AKUN_DIHAPUS tanpa memanggil layanan, DTO tepat, K-32 tanpa PII, tidak memakai jatah enumerasi, log), `grup.int.test.ts` (PostgreSQL 16 nyata: urutan cut-off, hanya grup milik sendiri, keluar/BATAL hilang, tanpa nama/id akun lain; 5 grup pasca cut-off/bertagihan dengan cut-off lebih awal + 1 grup DIBUKA → hanya grup DIBUKA yang tampil).
- Screenshot Playwright 390×844 (terang & gelap) + 320 px dengan data mock FIKTIF. Tidak ada scroll horizontal, dan semua target sentuh kartu/pita ≥ 44 px (diukur).

## 5. Keputusan terbuka baru
KP-01..KP-05 ada di `project-specs/keputusan-terbuka.md` (section "Dari T-027").
