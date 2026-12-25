# T-009 — Kontrak `InventorySource`

Status: usulan v0.5 (26 Nov 2026, T-019: §12 implementasi GudangApiInventory) · v0.4 (19 Nov 2026, T-018: §2 disamakan dengan skema DB T-004 & kode; lihat Riwayat versi) · v0.3 (15 Nov 2026, T-047: sinkron `keputusan.md` §11–§13 — snapshot saat invoice K-15/P-08, modal per satuan jual K-01, K-02, K-03; v0.2 12 Nov: keputusan PR #9 + temuan keamanan) · Squad: Build & QA (Joseph) · Dasar: `keputusan.md` #8, §11–§13, ADR-0001 §4.1
Tergantung: T-001 (selesai). Dipakai oleh: T-018 (`LocalInventory`), T-019 (`GudangApiInventory`), T-022, T-023, T-040.

Inti: NEKAT membaca SKU, stok, dan harga modal dari satu antarmuka. Ada dua implementasi, `LocalInventory` (default) dan `GudangApiInventory`. Modul lain **hanya** membaca snapshot lokal dan tidak pernah memanggil Gudang langsung.

## 1. Batas tanggung jawab

| Milik `InventorySource` (adapter) | Milik NEKAT (modul `inventori`, bukan adapter) |
|---|---|
| Mengambil daftar SKU, stok tersedia, harga modal dari sumber | Snapshot lokal + kolom `disinkron_pada` |
| Cek stok cabang saat invoice terbit & konfirmasi stok riil saat cut-off | Reservasi stok per baris invoice, dibuat **saat invoice terbit** (stok snapshot − reservasi aktif); barang yang hanya di keranjang tidak memotong stok (P-08) |
| Mengirim permintaan picking per grup | Outbox `picking:{grup_id}`, retry, status di panel admin |
| Memetakan format sumber ke tipe NEKAT (anti-corruption layer) | Validasi modal, aturan "tidak tayang", pagar harga |

Reservasi **tidak** dikirim ke Gudang. Gudang baru tahu tentang pesanan setelah harga grup dikunci saat cut-off (flow T-002 v0.6 §6).

## 2. Tipe data (di `packages/shared`, divalidasi Zod)

Semua uang memakai tipe bermerek `Rupiah` dari `packages/shared` (integer aman ≥ 0, dicek `Number.isSafeInteger`; ADR §5.1). Adapter **tidak membulatkan** nilai apa pun (H6: tanpa pembulatan). Modal dibaca **per satuan jual** (K-01); modal yang bukan integer ditangani menurut §7. Semua waktu ISO-8601 dengan offset eksplisit, disimpan `timestamptz`.

```ts
type SkuId = string;            // ID SKU milik NEKAT (stabil)
type SkuSumberId = string;      // ID SKU di sumber (Gudang); dipetakan lewat tabel pemetaan

interface SkuSumber {
  skuId: SkuId;
  skuSumberId: SkuSumberId | null;   // null untuk LocalInventory
  nama: string;                      // 1–200 karakter (Zod), di-escape saat tampil di panel admin
  kategori: string;                  // kode kategori sumber, dipakai filter rokok/bir (§7)
  satuanDasar: 'pcs' | 'gram' | 'ml'; // sama dengan `sku.satuan_dasar` (T-004 §3.5). Sumber yang memakai kg/liter
                                     // dikonversi adapter Gudang ke gram/ml (×1000) TANPA pembulatan; hasil bukan
                                     // integer → baris ditolak (`DATA_TIDAK_VALID`)
  konversiSatuan: Array<{            // P-03: satuan kuantitas yang tersedia per produk
    satuan: 'PCS_3' | 'LUSIN' | 'DUS' | 'KOLI';   // kode kanonik P-03 (PCS_1 = satuanDasar)
    isi: number;                     // integer ≥ 1, dalam satuanDasar (mis. dus isi 24 pcs, koli isi 4 dus = 96)
    beratGram: number | null;        // berat 1 satuan ini (gram, integer ≥ 0) bila sumber memberinya
                                     // (LocalInventory: `satuan_jual.berat_gram`); null → pemakai menghitung isi × beratGram
  }>;                                // boleh kosong (produk hanya dijual 1 pcs); tiap satuan maks. sekali
  beratGram: number | null;          // berat 1 satuanDasar (gram, integer ≥ 0), dipakai kalkulator ongkir (T-031).
                                     // null = tidak diketahui (LocalInventory: SKU tanpa satuan jual PCS_1); tidak ditebak
  barcode: string | null;
  aktifDiSumber: boolean;            // false → produk tidak tayang
  diubahPada: string;                // waktu perubahan terakhir di sumber
}

interface StokSumber {
  skuId: SkuId;
  lokasiId: string;                  // gudang/toko cabang (F-20)
  tersedia: number;                  // integer ≥ 0, dalam satuanDasar
  dataPada: string;                  // waktu data stok menurut sumber
}

interface ModalSumber {
  skuId: SkuId;
  satuan: 'PCS_1' | 'PCS_3' | 'LUSIN' | 'DUS' | 'KOLI';   // K-01: modal per satuan jual, tanpa pembagian karton
  modalPerSatuan: Rupiah | null;     // null / ≤ 0 / pecahan → satuan jual TIDAK TAYANG (bukan harga nol)
  dataPada: string;
}

interface KonfirmasiStok {
  grupId: string;
  skuId: SkuId;
  lokasiId: string;                  // cabang penerima pesanan (F-20)
  qtyDibutuhkan: number;             // total qty baris anggota lunas pada grup (dalam satuanDasar)
  kunciIdempotensi: string;          // `konfirmasi:{grup_id}:v{versi}`
}

interface StokTerkonfirmasi {
  grupId: string;
  skuId: SkuId;
  qtyTersedia: number;               // bisa < qtyDibutuhkan → alokasi parsial (flow B-09)
  dataPada: string;
}

interface PermintaanPicking {
  grupId: string;
  lokasiId: string;                  // cabang yang menyiapkan barang (F-20)
  kunciIdempotensi: string;          // `picking:{grup_id}:v{versi_alokasi}`; versi naik bila alokasi dikoreksi admin
  slotKirim: { tanggal: string; mulai: string; selesai: string }; // WIB
  baris: Array<{
    anggotaId: string;               // id anggota grup (bukan data pribadi)
    skuId: SkuId;
    qty: number;                     // qty teralokasi, bukan qty dipesan
    caraKirim: 'ANTAR_RUMAH' | 'DROP_POINT';
    dropPointId: string | null;
  }>;                                // TANPA nama, nomor HP, atau alamat pembeli
}

interface HasilPicking {
  grupId: string;
  status: 'DITERIMA' | 'DUPLIKAT';   // DUPLIKAT = kunci idempotensi sudah pernah diterima
  referensiSumber: string | null;    // nomor dokumen picking di Gudang; maks. 100 karakter, di-escape saat tampil
}
```

Data pribadi pembeli tidak pernah dikirim ke Gudang. Gudang cukup tahu barang, jumlah, slot, dan drop point.

## 3. Antarmuka

```ts
interface InventorySource {
  readonly nama: 'local' | 'gudang';
  listSku(sejak?: Date): Promise<SkuSumber[]>;
  getStok(skuIds: SkuId[], lokasiId: string): Promise<StokSumber[]>;
  getHargaModal(skuIds: SkuId[]): Promise<ModalSumber[]>;
  konfirmasiStok(req: KonfirmasiStok): Promise<StokTerkonfirmasi>;
  kirimPermintaanPicking(req: PermintaanPicking): Promise<HasilPicking>;
}
```

Aturan umum:
- `skuIds` maksimal **200** per panggilan; pemanggil memecah batch.
- SKU yang tidak dikenal sumber tidak dilempar sebagai error; SKU itu tidak muncul di hasil. Pemanggil memperlakukannya sebagai stok 0 dan modal kosong (tidak tayang).
- `konfirmasiStok` dan `kirimPermintaanPicking` **wajib idempoten** berdasarkan `kunciIdempotensi`. "Isi sama" = hash SHA-256 dari payload kanonik (kunci JSON terurut, baris diurutkan `anggotaId`,`skuId`); kunci sama dengan hash berbeda → `KONFLIK_IDEMPOTENSI`.
- Ketersediaan barang dicek di cabang penerima pesanan (`lokasiId`) **saat invoice terbit** (checkout grup) dan dikonfirmasi lagi saat cut-off (F-20, P-08). Masuk keranjang tidak memanggil adapter dan tidak memotong stok.
- Adapter tidak menulis ke database NEKAT. Penulisan snapshot dilakukan modul `inventori`.

## 4. Error

Semua adapter melempar `InventoryError` dengan kode tetap:

| Kode | Arti | Boleh retry? | Perilaku pemanggil |
|---|---|---|---|
| `SUMBER_TIDAK_TERJANGKAU` | timeout, koneksi gagal, HTTP 5xx, redirect | ya | job sinkron: coba lagi; checkout: **tahan checkout** (H14, §6) |
| `DIBATASI` | HTTP 429 | ya, ikuti `Retry-After` (maks. 60 dtk) | sama dengan baris di atas |
| `DITOLAK` | HTTP 401/403 (kredensial salah) | tidak | alarm admin; checkout ditahan (H14) |
| `DATA_TIDAK_VALID` | respons tidak lolos skema Zod, atau melebihi batas ukuran | tidak | baris SKU/stok diabaikan dan dicatat; baris **modal** yang gagal → SKU **tidak tayang** (snapshot modal lama TIDAK dipakai) sampai baris valid diterima |
| `KONFLIK_IDEMPOTENSI` | kunci sama dengan isi berbeda | tidak | alarm admin, grup tidak diproses ulang otomatis |

## 5. Timeout & retry (hanya `GudangApiInventory`)

| Panggilan | Timeout | Retry |
|---|---|---|
| `listSku`, `getStok`, `getHargaModal` (job sinkron) | 10 dtk | 3× backoff 2–8 dtk + jitter |
| `getStok` on-demand saat checkout | 2 dtk | tanpa retry; gagal → tahan checkout (H14, §6) |
| `konfirmasiStok` (cut-off) | 10 dtk | 5× backoff hingga 60 dtk; gagal semua → grup `DITAHAN` |
| `kirimPermintaanPicking` (worker outbox) | 10 dtk | retry pg-boss dengan backoff eksponensial sampai 6 jam, lalu status `GAGAL` di panel admin |

### 5.1 Koneksi ke Gudang (keamanan)

- `GUDANG_API_URL` wajib skema `https://` dan divalidasi saat start (nilai lain → aplikasi gagal start). Host diambil dari konfigurasi saja, tidak pernah dari data respons.
- Token dikirim hanya lewat header `Authorization: Bearer …`, tidak pernah di URL/query. Path log `headers.authorization` diredaksi (sama dengan API, PR #8).
- HTTP client **tidak mengikuti redirect** (redirect diperlakukan `SUMBER_TIDAK_TERJANGKAU`), agar token tidak terkirim ke host lain (CWE-918).
- Batas ukuran respons per panggilan (default teknis 5 MB) → lebih besar = `DATA_TIDAK_VALID`.
- Cara autentikasi final mengikuti spesifikasi Gudang (I-01); aturan di atas tetap berlaku.

## 6. Snapshot & batas usia data

- Job sinkron berkala menyimpan hasil ke snapshot lokal (`sku_snapshot`, `stok_snapshot`, `modal_snapshot`) beserta `disinkron_pada`.
- Katalog, engine harga, dan reservasi **selalu** membaca snapshot lokal.
- Batas usia data = konfigurasi `INVENTORY_MAKS_UMUR_DATA_MENIT`, default **15 menit** (P-10, diputuskan 12 Nov).
- Perilaku saat Gudang tak terjangkau = konfigurasi `INVENTORY_SAAT_GANGGUAN`, default **`tahan_checkout`** (H14, diputuskan 12 Nov):
  - `tahan_checkout` (default): pengecekan stok di cabang saat checkout gagal (`SUMBER_TIDAK_TERJANGKAU`/`DIBATASI`/`DITOLAK`) → checkout ditahan dengan pesan "Stok sedang dicek, coba lagi sebentar"; tidak ada invoice Xendit yang dibuat. Katalog tetap tampil dari snapshot;
  - `jual_snapshot` (opsi, hanya bila manusia mengubah H14): snapshot dalam batas usia → tetap jual;
  - snapshot lewat batas usia → checkout grup (penerbitan invoice) ditolak dengan pesan "Coba lagi sebentar" (flow T-002 v0.6 M-03), apa pun modenya; menambah barang ke keranjang tetap boleh (tidak mengikat stok, P-08);
  - saat cut-off tanpa konfirmasi stok → grup `DITAHAN`, tidak dikirim ke picking.
- `LocalInventory` tidak pernah kedaluwarsa (sumber = database NEKAT sendiri).

## 7. Validasi data masuk

- Modal `null` atau ≤ 0 → produk tidak tayang, dicatat di log admin. Tidak pernah diubah menjadi 0.
- Modal bukan integer → **tidak dibulatkan** (H6); satuan jual masuk antrean "perlu ditinjau: modal pecahan" di panel admin dan tidak tayang (K-01, diputuskan 13 Nov). Modal wajib diinput/dikirim per satuan jual; adapter tidak membagi modal karton.
- Penurunan modal dibanding snapshot sebelumnya → **hanya dicatat** di log admin, tanpa ambang tahan (K-02, diputuskan 13 Nov).
- Stok negatif dari sumber → dianggap 0, dicatat.
- `konversiSatuan[].isi` < 1, satuan ganda, atau berat negatif → baris ditolak (`DATA_TIDAK_VALID`).
- Kategori rokok/bir dari sumber (field `kategori`) → SKU tidak diimpor di Fase 1 (`keputusan.md` #7). Pada `listSku(sejak)` (sinkron inkremental), SKU yang **berubah** ke kategori terlarang tetap dikirim dengan `aktifDiSumber: false` agar snapshot menonaktifkannya; pada `listSku()` penuh SKU itu tidak muncul.
- ID (`skuId`, `lokasiId`) dipakai persis seperti diminta, tanpa normalisasi. `LocalInventory`: ID wajib UUID kanonik huruf kecil; di `getStok`/`getHargaModal` ID lain = tidak dikenal (tidak muncul), di `konfirmasiStok`/`kirimPermintaanPicking` → `DATA_TIDAK_VALID` sebelum hasil disimpan di kunci idempotensi.
- `KonfirmasiStok`/`PermintaanPicking`: segmen grup pada `kunciIdempotensi` wajib sama dengan `grupId`; `PermintaanPicking.baris` tidak boleh memuat pasangan (`anggotaId`, `skuId`) ganda → `DATA_TIDAK_VALID`.
- **Snapshot harga & modal saat invoice (K-15, P-08; menggantikan F-08 "saat grup dibuka"):** tidak ada `modal_snapshot_grup`. Saat invoice barang terbit, setiap baris invoice menyimpan salinan modal (nilai, sumber `gudang`/`local`/`timpaan`, `dataPada`) dan harga dari tabel harga terkini, dengan syarat data modal ≤ batas usia (P-10). Perubahan modal sesudahnya tidak mengubah invoice itu. Barang yang hanya di keranjang memakai harga live dan tidak memotong stok. Bila stok habis sebelum invoice lunas, invoice dibatalkan (P-08; flow T-002 A5).
- **Saat cut-off:** pagar ≥ modal memakai **modal terkini** dari snapshot lokal (≤ batas usia); modal terkini di atas harga dibayar → grup `DITAHAN` untuk admin (P-09/P-26, diputuskan 14 Nov).
- **Timpaan modal saat mode Gudang (P-25):** admin dengan izin `harga.ubah` (login OTP + TOTP, H9) boleh menimpa modal per satuan jual lewat panel/CSV. Disimpan terpisah (`modal_timpaan`: nilai, alasan wajib, siapa, kapan, `kedaluwarsa_pada` opsional); nilai Gudang tetap disinkron untuk perbandingan. Selama timpaan aktif, timpaan dipakai dan panel menampilkan selisih terhadap nilai Gudang. Timpaan berlaku **sampai dicabut admin** (K-03); bila `kedaluwarsa_pada` diisi dan tercapai, sistem mengirim **pemberitahuan otomatis** ke admin untuk barang itu beserta catatannya (timpaan tidak dicabut otomatis). Timpaan wajib integer > 0 dan memicu pemeriksaan ulang pagar harga; setiap perubahan tercatat di log admin.
- Invoice yang sudah terbit **tetap** memakai snapshot barisnya; timpaan baru, modal tidak valid, atau sinkron baru berlaku untuk harga live, invoice berikutnya, dan pemeriksaan pagar saat cut-off.
- Pemetaan `skuSumberId` → `skuId` disimpan di tabel `pemetaan_sku_sumber`; SKU sumber baru tanpa pemetaan masuk antrean "perlu dipetakan" di panel admin dan tidak tayang.

## 8. Konfigurasi (environment variable, tanpa nilai rahasia di repo)

| Variabel | Contoh | Catatan |
|---|---|---|
| `INVENTORY_SOURCE` | `local` | `local` atau `gudang`; dibaca saat start, nilai lain → aplikasi gagal start |
| `GUDANG_API_URL` | `https://gudang.contoh.id/api` | wajib bila `gudang`; harus `https://` (§5.1). Nama sama dengan `.env.example` PR #8 |
| `GUDANG_API_TOKEN` | — | rahasia, hanya di secret store |
| `INVENTORY_MAKS_UMUR_DATA_MENIT` | `15` | P-10 (diputuskan) |
| `INVENTORY_SAAT_GANGGUAN` | `tahan_checkout` | H14 (diputuskan) |
| `INVENTORY_INTERVAL_SINKRON_MENIT` | `5` | job sinkron berkala |

## 9. Perbedaan dua implementasi

| Perilaku | `LocalInventory` | `GudangApiInventory` |
|---|---|---|
| Sumber data | tabel NEKAT (panel admin / CSV, T-036/T-038) | API Gudang-Repo |
| `listSku` | baca tabel produk NEKAT | tarik dari Gudang + pemetaan SKU |
| `konfirmasiStok` | kembalikan stok tabel NEKAT saat itu | panggil Gudang |
| `kirimPermintaanPicking` | buat daftar picking internal (tampilan admin / PDF) | kirim ke Gudang, simpan `referensiSumber` |
| Gangguan | tidak ada | §5 dan §6 |
| Arti `stok_lokasi.tersedia` | stok fisik di rak yang **belum dipicking** (T-066) | snapshot `tersedia` dari Gudang (semantik milik Gudang) |
| Picking diterima | `tersedia` dikurangi unit yang dipicking di transaksi yang sama (§9.1) | `tersedia` tidak disentuh; turun saat sinkron berikutnya |
| Stok bebas di checkout | `tersedia` − Σ reservasi AKTIF − unit teralokasi grup `HARGA_TERKUNCI` (belum dipicking) | `tersedia` − Σ reservasi AKTIF |

### 9.1 Stok keluar saat picking (mode lokal, T-066)

Sebelum T-066, picking hanya memindah reservasi AKTIF → TERPAKAI sementara `tersedia` tetap angka absolut dari
admin, sehingga unit yang sudah dipicking terhitung tersedia lagi sampai admin menghitung ulang (oversell).
Aturan sekarang (hanya `INVENTORY_SOURCE=local`):

1. **Titik keluar = picking diterima** (`tandaiTerkirim` outbox picking, DITERIMA/DUPLIKAT):
   - grup: transisi `HARGA_TERKUNCI → DIPROSES` mengurangi `tersedia` sebesar Σ `qty_teralokasi × isi_satuan_dasar`
     baris yang reservasinya TERPAKAI (rumus yang sama dengan klaim CO-06 sebelum picking);
   - pesanan individu: reservasi yang benar-benar berpindah `AKTIF → TERPAKAI` (`RETURNING`) mengurangi
     `tersedia` sebesar `qty_satuan_dasar`-nya.
2. **Idempoten**: pengurangan hanya terjadi bila transisi status itu terjadi di transaksi yang sama, di bawah
   kunci grup / reservasi. Kiriman ulang, replay outbox, atau dua worker paralel → 0 transisi → 0 pengurangan.
3. **Urutan kunci** (pembayaran.md §3.5): `stok_lokasi` FOR UPDATE urut `(gudang_id, sku_id)` — grup: sesudah
   `grup`, sebelum `peserta_grup`; individu: `slot_kirim` pesanan FOR KEY SHARE (T-063, termasuk loop baca
   ulang) → `stok_lokasi` → `reservasi_stok` invoice → invoice FOR SHARE. Sama dengan checkout, sehingga
   checkout dan picking pada SKU yang sama berurutan dan stok bebas tidak pernah melonjak di antaranya.
4. **Tidak pernah negatif**: bila `tersedia` < unit keluar, `tersedia` dijepit ke 0 dan `log_audit`
   `STOK_NEGATIF` (data: SKU, gudang, `tersediaSebelum`, `keluar`, `kurang`, `tindakan = HITUNG_ULANG_STOK`)
   ditulis — tanda admin perlu hitung ulang. Setiap pengurangan dicatat `STOK_LOKAL_KELUAR_PICKING`. (Antrean
   tinjauan khusus `STOK_NEGATIF` butuh migrasi CHECK `tinjauan_jenis`; ditunda.)
5. **Sebelum picking** unit teralokasi grup `HARGA_TERKUNCI` (reservasi sudah TERPAKAI sejak cut-off) tetap
   dikurangkan dari stok bebas checkout/pesanan individu; setelah picking unit itu pindah menjadi pengurangan
   `tersedia`. Contoh: stok 100, pesanan 6 → bebas 94 → picking → `tersedia` 94, bebas 94.
6. **Atur stok admin (T-036) / impor CSV (T-038) tetap absolut** = hasil hitung ulang fisik barang di rak yang
   **belum dipicking** (barang yang sudah dipicking/dikemas/di jalan tidak dihitung; reservasi AKTIF dan unit
   grup terkunci yang belum dipicking tetap dihitung karena masih di rak). Atur stok memakai pemeriksaan
   `tersediaSebelum` sehingga picking yang mengurangi stok sejak halaman dimuat → `KONFLIK`, muat ulang.
7. **Barang kembali** (COD ditolak, paket gagal antar, picking diterima untuk grup/pesanan yang sudah batal)
   tidak menambah `tersedia` otomatis: admin menghitung ulang. Picking diterima untuk grup yang tidak lagi
   `HARGA_TERKUNCI`/`DIPROSES`/`SELESAI` atau pesanan individu yang tidak lagi boleh diproses → `tersedia`
   tidak diubah + `log_audit` `HITUNG_ULANG_STOK` (sinyal hitung ulang SKU).
8. **Cut-off grup lain (CO-06)**: `tersedia` dan klaim grup lain dibaca dalam **satu pernyataan**
   (`stokLokalDanKlaim`, satu snapshot); hasil `konfirmasiStok` hanya batas atas: stok bebas =
   min(konfirmasi, `tersedia` snapshot) − klaim snapshot. Picking yang commit di antara konfirmasi dan klaim
   (mengurangi `tersedia` sekaligus menghapus klaimnya) atau konfirmasi replay yang lebih tua tidak bisa
   menyebabkan alokasi berlebih; paling buruk alokasi kurang (refund).
9. **Indeks (ditunda)**: suku "unit teralokasi grup `HARGA_TERKUNCI`" di checkout dimulai dari tabel `grup`
   (status tanpa indeks); indeks parsial `grup (id) WHERE status = 'HARGA_TERKUNCI'` butuh migrasi — ditunda,
   cukup untuk skala pilot.

## 10. Tes kontrak (dibuat di T-018/T-019)

Satu set tes yang sama dijalankan terhadap `LocalInventory` dan `GudangApiInventory` (dengan mock server Gudang):
1. `listSku` mengembalikan data yang lolos skema; SKU berkategori rokok/bir tidak muncul.
2. Modal kosong/≤ 0 menghasilkan `modalPerSatuan: null`, bukan 0.
3. SKU tak dikenal tidak muncul di hasil dan tidak melempar error.
4. `konfirmasiStok` dua kali dengan kunci sama → hasil sama.
5. `kirimPermintaanPicking` dua kali dengan kunci sama → kedua `DITERIMA`/`DUPLIKAT`, picking hanya satu.
6. Kunci sama, isi berbeda → `KONFLIK_IDEMPOTENSI`.
7. (Gudang) timeout → `SUMBER_TIDAK_TERJANGKAU`; 429 → `DIBATASI`; 401 → `DITOLAK`.
8. `PermintaanPicking` tidak memuat nama, nomor HP, atau alamat (dicek skema).
9. (Gudang) redirect 3xx tidak diikuti; respons > batas ukuran → `DATA_TIDAK_VALID`; token tidak muncul di log.
10. Baris modal tidak valid → satuan jual tidak tayang walau snapshot lama ada; modal pecahan tidak dibulatkan dan masuk antrean tinjau (K-01).
11. `getStok` memakai `lokasiId`; stok cabang lain tidak dipakai.
12. `getHargaModal` mengembalikan modal per satuan jual (`satuan`), bukan per karton yang dibagi.
13. `PermintaanPicking` memakai `anggotaId` dan qty teralokasi; tidak ada field `pesananId` atau data pribadi.

## 11. Butuh keputusan / data dari manusia

| # | Pertanyaan | Pemilik | Default sementara |
|---|---|---|---|
| I-01 | Spesifikasi API Gudang-Repo (endpoint SKU, stok, modal, konfirmasi stok, picking; cara autentikasi). Repo Gudang belum bisa diakses agen NEKAT | Joseph (tim Gudang) | `GudangApiInventory` dibuat terhadap mock sesuai kontrak ini; dipetakan ulang saat spesifikasi tersedia |
| I-02 | Apakah Gudang mendukung kunci idempotensi untuk picking? Bila tidak, NEKAT menyimpan `referensiSumber` dan mengecek dulu sebelum mengirim ulang | Joseph | NEKAT cek dulu sebelum kirim ulang |

Sudah diputuskan dan diterapkan di dokumen ini: P-10 = 15 menit, H14 = tahan checkout, F-20 = cek stok di cabang, P-03 = satuan 1 pcs/3 pcs/lusin/dus/koli, P-25 = modal boleh ditimpa (12 Nov); K-01 = modal per satuan jual, pecahan → tidak tayang + tinjau; K-02 = penurunan modal hanya dicatat; K-03 = timpaan sampai dicabut + kedaluwarsa opsional dengan pemberitahuan; K-15/P-08 = snapshot harga & modal saat invoice, menggantikan F-08 (13 Nov); P-09/P-26 = DITAHAN (14 Nov). ADR-0001 §4.1/§9 H14 masih menyebut default "jual snapshot" — di luar cakupan T-047 (hanya H9), diusulkan sebagai task lanjutan.

## 12. Implementasi T-019 (`GudangApiInventory`) — default sementara

Kode: `packages/adapters/src/inventori/{gudang-api-inventory,http-gudang}.ts`, snapshot & outbox `packages/db/src/repo/{snapshot-inventori,outbox-picking}.ts`, job `apps/worker/src/inventori/{sinkron,picking}.ts`. Mock server Gudang hanya untuk tes: `packages/adapters/src/inventori/mock-gudang.test-util.ts`.

**Format kawat Gudang — DEFAULT SEMENTARA (I-01, menunggu spesifikasi Gudang-Repo).** Base = `GUDANG_API_URL`; header `Authorization: Bearer`; field tambahan diabaikan; kg/liter dikonversi ×1000 tanpa pembulatan.

| Method kontrak | HTTP | Body / query | Respons |
|---|---|---|---|
| `listSku(sejak?)` | `GET v1/sku?sejak=&kursor=` | — | `{ data: [{ id, nama, kategori, satuanDasar, konversi[], beratGram, barcode, aktif, diubahPada }], berikutnya }` |
| `getStok` | `POST v1/stok/cari` | `{ lokasi, skuIds }` (ID Gudang) | `{ data: [{ skuId, lokasi, tersedia, satuan, dataPada }] }` |
| `getHargaModal` | `POST v1/modal/cari` | `{ skuIds }` | `{ data: [{ skuId, satuan (PCS_1…KOLI), modal, dataPada }] }` |
| `konfirmasiStok` | `POST v1/stok/konfirmasi` + `Idempotency-Key` | `{ grupId, skuId, lokasi, qtyDibutuhkan }` | `{ qtyTersedia, dataPada }`; 409 = konflik |
| `kirimPermintaanPicking` | `POST v1/picking` + `Idempotency-Key` | `{ grupId, lokasi, slotKirim, baris[{ anggotaId, skuId, qty, caraKirim, dropPointId }] }` | `{ status: DITERIMA\|DUPLIKAT, referensi }`; 409 = konflik |

**Snapshot & data basi.** Job sinkron worker (`INVENTORY_INTERVAL_SINKRON_MENIT`) menulis `stok_lokasi` dan `modal_satuan_jual` (sumber `GUDANG`, `disinkron_pada`). Katalog membaca snapshot lewat `PembacaSnapshotInventori` (tidak memanggil adapter per request). Umur data = yang tertua dari `data_pada` dan `disinkron_pada`. Status stok katalog: `TERSEDIA`, `HABIS` (sumber menyatakan 0, K-20), `TIDAK_DIKETAHUI` (snapshot lewat batas usia P-10 atau belum pernah disinkron; label "Stok sedang dicek, coba lagi sebentar"). Respons stok berisi baris tidak valid → SKU yang hilang tidak dianggap 0.

**Usia modal (P-10).** Katalog TIDAK menegakkan usia modal agar tetap tampil dari snapshot saat Gudang terganggu (§6); stok basi tetap tampil "tidak diketahui" dan tombol beli nonaktif. **Wajib:** use case penerbitan tagihan/checkout (K-15) menolak modal yang lebih tua dari `INVENTORY_MAKS_UMUR_DATA_MENIT` — belum ada di kode (TODO di `apps/api/src/server.ts`, `apps/worker/src/inventori/sinkron.ts`).

**Picking.** Outbox `PICKING` (kunci `picking:{grup_id}:v{n}`) diklaim dengan lease max(2 menit, batas × (timeout 10 dtk + cadangan 5 dtk)) (`FOR UPDATE SKIP LOCKED`); hanya pemegang klaim (status `MENUNGGU` + `percobaan` sama) yang boleh menandai hasil, dikirim lewat `InventorySource`, retry 30 dtk × 2^(n−1) (maks. 30 menit, jitter ≤ 10 %, `Retry-After` dihormati) sampai 6 jam sejak masuk outbox → `GAGAL` + antrean `PICKING_GAGAL`; `KONFLIK_IDEMPOTENSI` → antrean `KONFLIK_IDEMPOTENSI`; `DITOLAK`/`DATA_TIDAK_VALID` → `GAGAL` tanpa retry. I-02: NEKAT cek penyimpan idempotensi dulu, lalu kirim dengan `Idempotency-Key`; referensi Gudang disimpan di `idempotensi_inventori`.

**Keputusan terbuka baru.** Status resmi & jawaban: lihat `project-specs/keputusan-terbuka.md` (IG-01–IG-07 dicatat koordinator). Tabel di bawah = ringkasan default sementara yang dipakai kode.

| # | Pertanyaan | Pemilik | Default sementara (dipakai kode) | Rekomendasi agen |
|---|---|---|---|---|
| IG-01 | Data master SKU dari Gudang (nama, kategori, satuan, berat, barcode) ikut ditulis ke tabel NEKAT? | Joseph | Hanya `sku.aktif_di_sumber` yang disinkron; master tetap dari panel admin/CSV. Satuan dasar Gudang ≠ NEKAT → SKU dinonaktifkan + `log_audit` `SINKRON_GUDANG_SATUAN_BEDA` | Pertahankan sampai I-01; tampilkan selisih master di panel admin (T-036) |
| IG-02 | Stok "tidak diketahui" (data basi/belum sinkron): tombol beli & keranjang? | Randy | Produk tetap tampil & dihitung di kategori; tombol beli **nonaktif**; label "Stok sedang dicek, coba lagi sebentar" | Izinkan masuk keranjang (tidak mengikat stok, P-08, §6) tetapi tagihan ditahan sampai data segar |
| IG-03 | Kode lokasi cabang di Gudang | Joseph | `gudang.kode_konfig` = kode lokasi Gudang | Ikuti spesifikasi Gudang; bila beda, tambah kolom pemetaan lokasi |
| IG-04 | Satuan qty pada konfirmasi stok & picking ke Gudang | Joseph | Satuan dasar NEKAT (pcs/gram/ml) | Konfirmasi dengan tim Gudang (terutama barang curah kg/liter) |
| IG-05 | SKU terpetakan yang hilang dari daftar SKU Gudang / dari respons stok | Joseph | Hilang dari `listSku()` penuh → `aktif_di_sumber=false`; hilang dari respons stok yang valid → stok 0 (`HABIS`) | Pertahankan (sesuai §3 "tak dikenal = stok 0") |
| IG-06 | Modal di mode Gudang vs modal MANUAL lama | Efan | Sinkron menimpa `modal_satuan_jual` (sumber `GUDANG`); satuan jual tanpa modal valid dari Gudang → modal kosong (tidak tayang). Timpaan admin tetap lewat `modal_timpaan` (P-25) | Pertahankan; panel admin menampilkan modal Gudang vs timpaan |
| IG-07 | Mekanisme retry picking | Joseph | Outbox NEKAT (`kirim_setelah`, `percobaan`) diproses job pg-boss tiap menit, bukan retry bawaan pg-boss (lihat di atas) | Pertahankan: status & riwayat terlihat di panel admin |
| IG-08 | Ambang anomali penonaktifan SKU saat sinkron penuh | Joseph | Calon nonaktif > `INVENTORY_BATAS_NONAKTIF_SKU` (50) atau > `INVENTORY_BATAS_NONAKTIF_PERSEN` (20 %) SKU terpetakan → penonaktifan ditahan + `log_audit` `SINKRON_GUDANG_ANOMALI_NONAKTIF`; baris SKU cacat / daftar kosong → sinkron tidak penuh; respons stok/modal `data: []` → anomali (tidak diisi 0 / tidak dikosongkan) | Pertahankan; tampilkan anomali di panel admin |

## Riwayat versi

| Versi | Tanggal | Perubahan |
|---|---|---|
| v0.6 | 26 Des 2026 | T-066: §9 arti `tersedia` mode lokal + §9.1 stok keluar saat picking (idempoten, urutan kunci, jepit 0 + `STOK_NEGATIF`, atur stok admin = hitung ulang) |
| v0.5 | 26 Nov 2026 | T-019: §12 implementasi `GudangApiInventory` (format kawat sementara, snapshot & status `TIDAK_DIKETAHUI`, outbox picking), keputusan terbuka IG-01–IG-07; `PenyimpanIdempotensi.ambil` |
| v0.4 | 19 Nov 2026 | T-018: `satuanDasar` = `pcs`/`gram`/`ml` (selaras T-004; kg/liter dikonversi adapter tanpa pembulatan); `beratGram` nullable; field baru `konversiSatuan[].beratGram`; aturan `listSku(sejak)` untuk SKU yang pindah ke kategori terlarang; ID tanpa normalisasi; kunci idempotensi terikat `grupId`; baris picking ganda ditolak (§2, §7) |
| v0.3 | 15 Nov 2026 | T-047: snapshot saat invoice (K-15/P-08), modal per satuan jual (K-01), K-02, K-03 |
| v0.2 | 12 Nov 2026 | Keputusan PR #9 + temuan keamanan |
