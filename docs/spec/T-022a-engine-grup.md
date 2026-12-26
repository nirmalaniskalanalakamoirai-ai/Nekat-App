# T-022a — Engine group order inti (domain + repo + API)

| Atribut | Nilai |
|---|---|
| Task | T-022a (bagian inti T-022), branch `task/T-022a-engine-grup` |
| Penyusun | Backend Architect (squad Build & QA, pemilik: Joseph) |
| Status | Draf, menunggu review |
| Sumber | `project-specs/keputusan.md` (§3, G-01, K-09, K-14, K-17, K-18, K-22, K-23, K-32, K-33, F-15, F-16, F-19, F-25, P-04), `keputusan-terbuka.md` (U-02, U-03, U-08, C-02, IG-02), `docs/flow/group-order.md` v0.6, `docs/flow/ongkir-slot.md` §5.2, `docs/flow/pembayaran.md` §3.5, `docs/spec/engine-harga.md` §5, `docs/spec/T-004-model-data.md` §3.8/§4, `docs/spec/T-008-komponen-ui.md` §1.3/§7 |
| Di luar cakupan | Terbit tagihan & tombol "Siap" (T-033), cut-off (T-023), link/deep link & halaman `/g/{kode}` (T-024), UI (T-027/T-028), ganti tujuan kirim (T-022b) |

Tidak ada angka harga/margin/minimum belanja di kode. Harga selalu dari engine harga (T-020) atas snapshot katalog (T-025) yang sama dengan kartu & detail (PG-6). Minimum total grup (K-23) dibaca dari konfigurasi `grup.minimum_belanja_rp`; **kosong = syarat total tidak pernah terpenuhi** (harga satuan).

## 1. Status & syarat

- Tahap pengumpulan: `DIBUKA` (akun berbarang < `grup.min_akun`) ⇄ `AKTIF` (≥ `min_akun`, istilah UI "terbuka", F-15). Dihitung ulang otomatis di setiap gabung/ubah barang/keluar, di dalam kunci grup.
- Syarat harga grup (`StatusSyaratGrup`): akun berbarang ≥ `min_akun` **dan** total ≥ minimum. Total K-23 = Σ Harga Belanja Bareng (= Harga Mitra Grosir; Harga Satuan bila tidak berlaku, K-27/P-21) × qty, sebelum diskon, tanpa biaya admin & ongkir.
- Baris yang satuannya tidak tayang tidak dihitung. Akun dibekukan tidak dihitung (B-13.2) dan tidak bisa menambah barang.
- Total dihitung dengan BigInt. Jumlah di atas batas bilangan bulat aman ditampilkan jenuh (`totalGrup` = batas, `totalJenuh: true`) dan dianggap ≥ minimum — jalur baca, hapus barang, keluar, dan gabung **tidak pernah** gagal karena nilai. Hanya penambahan qty yang membuat subtotal akun itu sendiri jenuh yang ditolak (422 `QTY_TIDAK_VALID`), dicek di dalam transaksi sebelum commit. Batas qty teknis per baris `QTY_MAKS_TEKNIS` (bukan aturan bisnis F-06; batas bisnis = GR-01).
- **Prasyarat pemakaian:** buat/gabung mewajibkan persetujuan S&K & Kebijakan Privasi (keputusan §3, F-23), gagal tertutup bila `dokumen_legal` belum ada. Grup baru bisa dipakai setelah seed `dokumen_legal` dan layar persetujuan T-017 tersedia.
- Kolom cache `grup.akun_menambah_barang`, `total_belanja_rp`, `harga_grup_berlaku` ditulis di transaksi yang sama. GET menghitung ulang syarat dari harga terkini.
- **Wajib untuk T-023 & penerbitan tagihan (T-033):** saat jenuh, cache `grup.total_belanja_rp` menyimpan `Number.MAX_SAFE_INTEGER`, bukan total sebenarnya. Cache ini hanya untuk tampilan/laporan; keputusan syarat, harga, dan nominal tagihan WAJIB dihitung ulang dari baris di dalam kunci dengan BigInt (atau menolak baris yang melewati batas), tidak pernah dari cache.

## 2. Konfigurasi (tabel `konfigurasi`, tidak diisi agen)

| Kunci | Kosong | Dipakai untuk |
|---|---|---|
| `grup.min_akun` | 3 (keputusan §3); < 3 ditolak | snapshot `grup.min_akun` saat dibuat |
| `grup.minimum_belanja_rp` | syarat total tidak terpenuhi | K-23, `kurangRupiah` |
| `invoice.ttl_menit` | hanya dicek cut-off > sekarang | batas buat/gabung |
| `slot.min_menit_grup_baru` | tidak dipakai | batas buat/gabung |

Nilai rusak → 503 `KONFIGURASI_TIDAK_VALID` (gagal tertutup).

## 3. Transaksi & kunci

Urutan kunci semua mutasi (dicatat di `pembayaran.md` §3.5 butir 5 dan ADR §3.2): `grup` FOR UPDATE → `slot_kirim` FOR SHARE → [stok SKU] → advisory xact lock `(akun, slot)` → `peserta_grup` (FOR UPDATE / insert) → `akun` FOR SHARE. Buat grup mulai dari `slot_kirim` (belum ada baris grup). Transaksi yang mengubah slot wajib mengunci grup-grup slot itu lebih dulu (urut `grup_id`) atau tidak memegang kunci slot saat mengunci grup. Baca (GET) = satu transaksi `REPEATABLE READ READ ONLY` tanpa kunci. Tidak ada stok yang dikunci/dipotong (P-08); stok dibaca dari snapshot sebelum transaksi. Kunci advisory menegakkan U-03 (maks 1 grup hidup per akun per slot) karena tidak bisa dijadikan unique index lintas tabel.

Idempotensi: ubah barang = **PUT qty absolut** (permintaan sama diulang → tanpa efek); hapus diulang → 200.

## 4. API (di belakang hook `AutentikasiPembeli`; bawaan 401 sampai T-016)

Prasyarat: login pembeli (T-016), seed `dokumen_legal` + persetujuan T-017 (tanpa itu buat/gabung = 403 `BELUM_SETUJU_SK`).

| Metode & path | Body | Sukses | Galat utama |
|---|---|---|---|
| `POST /api/grup` | `{ slotKirimId, tujuan }` | 201 KonteksBelanja | 403 `LUAR_ZONA`/`ZONA_BERBEDA`/`BELUM_SETUJU_SK`/`AKUN_DIBEKUKAN`, 404 `SLOT_TIDAK_DITEMUKAN`, 409 `SLOT_DITUTUP`/`SLOT_TERLALU_DEKAT_CUTOFF`/`SUDAH_PUNYA_GRUP_DI_SLOT`, 422 `TUJUAN_TIDAK_VALID` |
| `POST /api/grup/:kode/gabung` | `{ tujuan }` | 200 KonteksBelanja | + 409 `SUDAH_ANGGOTA`/`GRUP_TUTUP` |
| `GET /api/grup/:kode` | — | 200 `{ jenis: "ANGGOTA", …KonteksBelanja }` atau `{ jenis: "BUKAN_ANGGOTA", grup: { kode, status, slot, akunBerbarang, minAkun, bisaGabung, … } }` | 404 |
| `PUT /api/grup/:kode/keranjang/:satuanJualId` | `{ qty }` (≥ 1) | 200 KonteksBelanja | 404 (bukan anggota), 409 `GRUP_TUTUP`/`SLOT_DITUTUP`, 422 `PRODUK_TIDAK_TAYANG`/`STOK_TIDAK_TERSEDIA`/`QTY_TIDAK_VALID` |
| `DELETE /api/grup/:kode/keranjang/:satuanJualId` | — | 200 KonteksBelanja | sama |
| `POST /api/grup/:kode/keluar` | — | 200 `{ keluar, hostDipindah, grupBatal }` | 404, 409 `GRUP_TUTUP`/`SLOT_DITUTUP` |

`tujuan` = `{ jenis: "DROP_POINT", dropPointId }` atau `{ jenis: "ALAMAT", alamatId }` (alamat wajib milik akun sesi). Zona selalu diturunkan server. Body ketat: field lain (mis. `akunId`, `harga`) → 400. Kode format salah / tidak ada → 404 tanpa info lain. JSON rusak / content-type salah → 400 `INPUT_TIDAK_VALID`. 401 memakai pesan khusus grup. Semua respons `Cache-Control: no-store`; segmen kode di URL log akses disamarkan (`/api/grup/[kode]`, termasuk path bergaris miring ganda), dan 404 rute tidak dikenal tidak mencatat URL mentah. Batas waktu database (SQLSTATE 55P03 `lock_timeout`, 57014 `statement_timeout`) → 503 `GRUP_SIBUK` + `Retry-After`, dicatat sebagai peringatan.

Batas laju teknis (memori per proses, env dengan default; bukan aturan bisnis): enumerasi = hasil 404 pada rute ber-kode, per akun (`GRUP_BATAS_ENUMERASI_AKUN_PER_MENIT`, 20) & per IP (`GRUP_BATAS_ENUMERASI_IP_PER_MENIT`, 60) per menit — setelah tercapai semua rute ber-kode 429; semua permintaan grup per akun (`GRUP_BATAS_PERMINTAAN_AKUN_PER_MENIT`, 120/menit) dan per IP (`GRUP_BATAS_PERMINTAAN_IP_PER_MENIT`, 600/menit); jatah enumerasi direservasi atomik di awal permintaan dan dikembalikan bila hasilnya bukan 404 (tanpa celah TOCTOU untuk permintaan paralel); buat grup per akun (`GRUP_BATAS_BUAT_AKUN_PER_JAM`, 20/jam).

**KonteksBelanja** (usulan T-008 §1.3/§7 diterapkan): `grup { kode, pathLink, status, tagihanTerbit, peranSaya, slot, syarat { akunBerbarang, minAkun, kurangAkun, totalGrup, minTotal, kurangRupiah, terpenuhi } }`, `keranjang { baris[] { satuanJualId, qty, tayang, namaProduk, kodeSatuan, bisaDitambah, statusStok, harga { hargaAktif, jenisHarga, hargaSatuan, hargaGrup, hargaCoret, keteranganHarga, subtotal } }, total, perbandingan { totalSendiri, totalGrup, hemat } }`, `qtyDiKeranjang`, `anggota[] { samaran, peran, saya }`.

**K-32**: respons anggota hanya memuat keranjang akun sesi; anggota lain hanya nama samaran + peran (tanpa id akun, HP, alamat, isi barang). Host juga tidak melihat isi barang anggota di T-022a — rincian untuk "bayar semua" dibuat di T-033.

## 5. Keluar & host (K-33)

K-33 **menggantikan** `group-order.md` A2 ("host tidak bisa KELUAR"); A2 sudah diberi rujukan. Keluar hanya selama grup mengumpulkan, slot DIBUKA, dan sebelum cut-off (409 `GRUP_TUTUP` / `SLOT_DITUTUP`).

Anggota keluar → peserta `BATAL` (skema belum punya status `KELUAR`, lihat GR-03), keranjang `DITINGGALKAN`, syarat dihitung ulang. Host keluar → peran host pindah ke anggota hidup yang paling awal bergabung (seri: id terkecil), **hanya akun berstatus AKTIF**; bila semua anggota sisa dibekukan → grup `BATAL` (`alasan_status = TIDAK_ADA_HOST_AKTIF`, peserta sisa `BATAL`, tanpa dana, tanpa WA ke akun beku; GR-04 DIPUTUSKAN 24 Des 2026 sementara, T-068); tanpa anggota lain → grup `BATAL` (`alasan_status = HOST_KELUAR_TANPA_ANGGOTA`, tanpa dana). Ikut lagi setelah keluar = peserta & keranjang baru selama grup masih mengumpulkan.
