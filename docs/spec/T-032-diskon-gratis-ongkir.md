# T-032 — Aturan diskon & gratis ongkir

| Atribut | Nilai |
|---|---|
| Task | T-032 (kode) — Backend Architect |
| Branch | `task/T-032-diskon-gratis-ongkir` (berbasis `task/T-031-kalkulator-ongkir`, PR #50) |
| Urutan merge | **Merge setelah #49 (T-023) dan #50 (T-031).** Migrasi **0013** (`when` 1796300000000 > 0012). Konflik `_journal.json`: pertahankan entri 10, 11, 12, 13 berurutan |
| Sumber wajib | `keputusan.md` §4, P-07, K-16, K-41, P-13, P-15, K-21, K-23, K-28, P-20, P-23, P-26, P-27, K-25, K-37; `keputusan-terbuka.md` U-09; `docs/spec/engine-harga.md` §3.6, §4 (PG-3), §6, §7; T-004 §3.13; T-031 |
| Dipakai oleh | T-033 (checkout/penerbitan tagihan), J-01 (job kedaluwarsa), T-027 (chip promo kartu) |
| Keputusan baru | DS-01..DS-10 di `project-specs/keputusan-terbuka.md` |

**Tidak ada aturan, nilai diskon, kuota, minimal belanja, subsidi, atau β di kode, seed, maupun dokumen ini.** Angka di tes fiktif. Semua kosong bawaan; β kosong = tidak ada promo yang diterapkan (gagal tertutup, DS-06).

## 1. Ringkasan

| Butir | Lokasi |
|---|---|
| Domain murni: evaluasi diskon & gratis ongkir, pagar PG-3, alokasi sisa terbesar, pratinjau dampak, promo kartu, aturan simpan admin, port kuota | `packages/domain/src/promo/` |
| Migrasi 0013: kolom `label_tampil` & `minimal_belanja_rp`, izin `promo.ubah`, trigger kuota & jaring DB | `packages/db/migrasi/0013_promo_kuota_t032.sql` |
| Repo: admin (`buatRepoAdminPromo`), katalog (`buatRepoPromoKatalog`), kuota (`buatKuotaPromo`) | `packages/db/src/repo/promo.ts` |
| API admin `/api/admin/promo…` | `apps/api/src/admin/rute-promo.ts` (di dalam plugin `ruteAdmin`) |
| API katalog: field `promo` kartu & detail | `apps/api/src/katalog/{promo,rute}.ts` |
| Panel web "Diskon & Gratis Ongkir" | `apps/web/src/admin/{Promo.tsx,promo.ts}` |

## 2. Representasi & pagar

- Uang: rupiah integer; semua perkalian BigInt. Persen = basis poin (1 bp = 0,01 %; DB `numeric(9,4)`, presisi lebih halus → aturan tidak valid). β = `konfigurasi['promo.batas_bawah_bp']` (jsonb integer, 0..1.000.000; nilai rusak = belum diatur).
- **PG-3 (P-07, K-16, K-28)** per baris: `(D×q − P − S) × φ_penyebut × 10000 ≥ M × q × φ_pembilang × (10000 + β)` — nilai TANPA PPN dibanding modal × (1 + β). `lantaiPagarPromo` dibulatkan ke atas, `pengurangMaksPagar = max(0, D×q − lantai)`. Masukan rusak/β kosong → 0 (tanpa promo).
- Konsekuensi: harga akhir per baris tidak pernah di bawah modal, dan bila ada promo ≥ modal × (1+β). Diuji properti (2.000 kasus acak, PRNG berbenih).
- Alokasi (§3.6): metode sisa terbesar, Σ bagian = total persis, seri → id terkecil.

## 3. Diskon (`evaluasiDiskon`)

1. Syarat aturan: aktif; `berlakuMulai ≤ sekarang < berlakuSampai`; level member cocok (DS-03); cakupan ZONA berisi zona konteks; kuota tersisa (`terpakai < kuota`); `maksPerAkun` (pemeriksaan awal, penegak akhir = reservasi DB); nilai valid (PERSEN 1..9999 bp, NOMINAL > 0).
2. Barang dalam cakupan: SEMUA/LEVEL/ZONA = semua baris; PRODUK = id produk; KATEGORI = kategori produk atau induknya.
3. Subtotal cakupan `S = Σ D×q`; minimal belanja (opsional, DS-02) dibanding `S` sebelum diskon.
4. Potongan **atas total cakupan** (K-21): PERSEN `⌊S × bp / 10000⌋` (pecahan dibuang, K-28); NOMINAL `min(nilai, S)`.
5. Dibagi ke baris menurut `D×q` (sisa terbesar), lalu tiap bagian dipotong sampai `pengurangMaksPagar`; sisa **tidak** dipindah (DS-05). Baris yang dipotong → peringatan admin `PROMO_DIBATASI`; semua 0 → `TERBLOKIR_PAGAR_MODAL` + `PROMO_TERBLOKIR`.
6. **Tidak menumpuk** (P-15): dipakai SATU aturan dengan potongan terbesar SETELAH pagar; seri → id terkecil. Hasil berisi semua kandidat + alasan (untuk log/antrean).
7. Mode host (K-37): dipanggil per akun (engine-harga §6.1.5).

## 4. Gratis ongkir (`evaluasiGratisOngkir`)

- Masukan: baris yang sama + potongan diskon per baris + ongkir jadi T-031 (K-25: ongkir di tagihan barang). Ongkir 0 (drop point) → `TIDAK_BERLAKU`.
- Syarat: umum (aktif, periode, level, kuota, per akun) + zona (`null` = semua). Minimal belanja dihitung **sesudah diskon** atas seluruh barang (P-13).
- Subsidi: PENUH = ongkir; MAKS = `min(ongkir, maks)`. Dibagi ke baris menurut **harga barang** `D×q` (P-20).
- Pagar per baris atas potongan + subsidi. Satu baris gagal → **TIDAK_MEMENUHI_SYARAT**, pesanan tidak dibatalkan, ongkir normal, `alasan[]` (baris & pesan pembeli tanpa angka modal) + `jalanKeluar = [AMBIL_DI_DROP_POINT, BAYAR_ONGKIR_NORMAL]` (P-27).
- Satu aturan per tagihan: subsidi terbesar yang lolos; berdampingan dengan diskon (DS-01).

## 5. Kuota (port `PortKuotaPromo`, implementasi `buatKuotaPromo`)

- `reservasi(ex, {jenis, aturanId, invoiceId, akunId})` dipanggil DI DALAM transaksi penerbitan tagihan T-033 (ex = transaksi pemanggil → savepoint; ex = Db → transaksi sendiri). Urutan kunci: tagihan `FOR SHARE` (wajib `DITERBITKAN`) → aturan `FOR UPDATE` → pemakaian. Semua reservasi satu aturan berurutan; `CHECK terpakai <= kuota` menjadi lantai terakhir.
- Idempoten per (aturan, tagihan): panggilan ulang → `{ok, baru:false}`, `terpakai` tetap.
- Sekali pakai per tagihan: satu diskon & satu gratis ongkir hidup (`SUDAH_ADA_PROMO_LAIN`; balapan dua aturan berbeda ditangkap UK `promo_satu_*_per_invoice_uk` → 23505 → alasan yang sama).
- Gagal: `KUOTA_HABIS`, `BATAS_PER_AKUN_TERCAPAI`, `ATURAN_TIDAK_BERLAKU` (nonaktif/di luar periode, jam DB), `ATURAN_TIDAK_ADA`, `TAGIHAN_TIDAK_AKTIF`, `SUDAH_DILEPAS`. T-033 WAJIB menghitung ulang tagihan tanpa promo itu bila gagal.
- Akun reservasi wajib pembayar tagihan atau peserta aktif `invoice_peserta` tagihan itu (dicek di bawah `FOR SHARE`), selain itu `AKUN_BUKAN_PESERTA`.
- **Validasi K-37 di DB (0013):** tabel append-only `invoice_penggantian(lama_id PK, baru_id, grup_id)` diisi trigger saat tagihan gabungan disisipkan. Trigger `invoice_cek_penggantian`: setiap id di `menggantikan_invoice_ids` wajib ada, **grup sama** (P7), sudah **DIGANTI** (dikunci FOR UPDATE, P5), belum pernah digantikan (PK, P6); kolom itu tidak bisa diubah setelah insert. Constraint trigger DEFERRED: tagihan yang menjadi DIGANTI wajib sudah punya pengganti saat COMMIT.
- **Tagihan gabungan (K-37):** `rantai_invoice(G)` = G + semua tagihan yang digantikannya secara transitif, hanya lewat `invoice_penggantian` dan hanya tagihan berstatus DIGANTI (fungsi SQL 0013, rekursif, aman terhadap siklus). Reservasi hidup di rantai dianggap milik G: aturan & akun sama → idempoten (`baru: false`, id pemakaian lama); akun sama dengan aturan lain, atau G sendiri sudah punya promo jenis itu → `SUDAH_ADA_PROMO_LAIN`. Penggabungan tidak memakan kuota dua kali, termasuk penggantian bertingkat. Aktif/periode aturan dicek SEBELUM jalur idempoten: reservasi rantai lama yang aturannya sudah berakhir tidak dipakai ulang (`ATURAN_TIDAK_BERLAKU`). Pasangan yang tercatat `TIDAK_MEMENUHI` → `TIDAK_MEMENUHI_SYARAT` (bukan `SUDAH_DILEPAS`).
- **Pelepasan otomatis (trigger 0013 `invoice_sinkron_pemakaian_promo`)**: tagihan → KEDALUWARSA/DIBATALKAN ⇒ reservasi `DIRESERVASI` di seluruh `rantai_invoice` → `DILEPAS`; → LUNAS ⇒ `TERPAKAI`. DIGANTI sendiri tidak melepas. Pelepasan manual massal DIHAPUS (trigger sudah menangani). Satu-satunya pelepasan manual: `lepasPemakaian(ex, invoiceId, pemakaianId)` — sempit: tagihan wajib DITERBITKAN (FOR SHARE), pemakaian wajib `DIRESERVASI` dan berada di `rantai_invoice(invoiceId)`; men-set penanda transaksi `nekat.lepas_pemakaian` agar lolos jaring DB. `pemakaianAkun` untuk `KonteksPromo.pemakaianAkun`.
- **`terpakai` satu sumber kebenaran:** hanya trigger `pemakaian_promo_hitung_terpakai` (INSERT hidup +1; hidup → DILEPAS −1) yang menulisnya. Trigger `zz_aturan_*_jaga` menolak UPDATE `terpakai` di luar trigger (`pg_trigger_depth() > 1`) dan INSERT dengan `terpakai ≠ 0`.
- **Versi aturan:** kolom `versi bigint` (0013), dinaikkan +1 oleh trigger `zz_aturan_*_jaga` di setiap perubahan admin; perubahan yang hanya menyentuh `terpakai` tidak mengubah `versi` maupun `diubah_pada`. (Catatan: `diubah_pada` ditimpa `now()` oleh trigger 0002, jadi tidak dipakai sebagai versi.)
- **Jaring DB `pemakaian_promo` (putaran 3):** INSERT hanya status DIRESERVASI/TIDAK_MEMENUHI, tagihan DITERBITKAN, akun pembayar/peserta aktif, di bawah `maks_per_akun` (aturan FOR UPDATE). Perubahan status hanya dari trigger status tagihan (`pg_trigger_depth() >= 2`) atau `lepasPemakaian` (penanda SET LOCAL, hanya → DILEPAS). Penanda ini mencegah salah pakai kode aplikasi, bukan batas keamanan terhadap sesi DB yang sama.
- **Jaring `invoice_penggantian` & tagihan pengganti (putaran 3):** INSERT ke `invoice_penggantian` hanya dari trigger (`pg_trigger_depth() >= 2`) dan wajib konsisten (grup sama, `lama_id ∈ menggantikan_invoice_ids`); tagihan pengganti wajib lahir DITERBITKAN; tagihan baru tidak boleh lahir DIGANTI.
- **Urutan kunci (keputusan lintas branch, `docs/flow/pembayaran.md` §3 butir 5, ADR §3.2):** aturan promo (`aturan_diskon`/`aturan_gratis_ongkir`, lalu `pemakaian_promo`) dikunci SETELAH invoice/pembayaran dan SEBELUM `akun` (FOR SHARE) / `akun_saldo`. Reservasi: invoice FOR SHARE → aturan FOR UPDATE → pemakaian. Trigger status tagihan: invoice → pemakaian → aturan.
- Jaring DB: status `pemakaian_promo` hanya maju (DIRESERVASI → TERPAKAI | DILEPAS), kunci (aturan, tagihan, akun) tetap, baris tidak bisa dihapus; aturan tidak bisa dihapus (nonaktifkan saja).

## 5a. Kontrak wajib untuk T-033 (penerbitan tagihan) dan J-01 (job kedaluwarsa)

1. **Urutan K-37:** ubah status tagihan lama ke `DIGANTI` dan sisipkan tagihan gabungan (dengan `menggantikan_invoice_ids`) DULU, dalam transaksi yang sama, BARU panggil `reservasi` untuk tagihan gabungan. Reservasi tagihan lama otomatis dianggap milik gabungan. Mode host (UK satu promo per tagihan): reservasi per akun dibuat pada tagihan per akun SEBELUM digabung.
2. `reservasi` dipanggil di dalam transaksi penerbitan, setelah baris tagihan dibuat, sebelum commit. Hasil `ok: false` → hitung ulang tagihan tanpa promo itu; jangan pernah menulis potongan tanpa reservasi.
3. **J-01 berjalan tunggal dengan lease** (`job_run`, pola T-010) dan cukup mengubah status tagihan ke `KEDALUWARSA`; pelepasan kuota dilakukan trigger. UPDATE status invoice dilakukan SEBELUM `kunciLedgerBatch` (urutan kunci: promo sebelum akun/akun_saldo).
3a. **Reservasi promo SEBELUM debit saldo** (urutan kunci). Transaksi yang sudah memegang `akun`/`akun_saldo` tidak boleh lagi memanggil `reservasi`/`lepasPemakaian`.
3b. **Reservasi rantai yang tidak dipakai G WAJIB dilepas** oleh T-033 lewat `lepasPemakaian(tx, G, pemakaianId)` di transaksi yang sama (mis. akun memilih diskon lain, aturan lama berakhir, akun tidak lagi ditagih di G). Daftar reservasi hidup di rantai bisa dibaca dari `pemakaian_promo` ∩ `rantai_invoice(G)`.
3c. **Satu tagihan per transaksi, atau kunci semua invoice di awal.** J-01 dan T-033 memproses SATU tagihan per transaksi; bila harus banyak (grup, gabungan), kunci SEMUA invoice di awal (urut id) sebelum menyentuh promo. Tangkap SQLSTATE `40P01` (deadlock) dan `55P03` (lock timeout) → rollback + coba ulang seluruh transaksi (backoff, batas percobaan).
3d. **Reservasi berganda dalam satu transaksi:** kunci semua invoice dulu, lalu panggil `reservasi` berurutan DISKON → GRATIS_ONGKIR, dan di dalam jenis yang sama urut `aturanId` naik (urutan kunci aturan deterministik).
3e. **Aturan berakhir setelah reservasi lama:** `reservasi` gagal `ATURAN_TIDAK_BERLAKU` dan, bila ada reservasi hidup (aturan & akun sama) di rantai, mengembalikan `pemakaianIdRantai`. Pemanggil WAJIB `lepasPemakaian(tx, G, pemakaianIdRantai)` lalu menghitung ulang tanpa promo itu.
3f. **Asimetri akun baru di tagihan gabungan:** akun yang sudah punya reservasi di tagihan lama → idempoten (memakai reservasi itu); akun yang BELUM punya reservasi (mis. host yang tagihan sendirinya tanpa promo) → reservasi BARU pada G, tunduk kuota/`maks_per_akun` saat itu dan UK satu promo per jenis per tagihan: bila G sudah memegang promo jenis itu untuk akun lain, akun berikutnya ditolak `SUDAH_ADA_PROMO_LAIN`. Karena itu mode host WAJIB mereservasi per akun pada tagihan per akun SEBELUM digabung (butir 1).
4. **Tangkap `RupiahTidakValidError`** dari `evaluasiDiskon`/`evaluasiGratisOngkir` (nilai di luar integer aman) → tolak penerbitan dengan galat bisnis yang jelas, bukan 500.
5. **`labelTampil` adalah teks bebas admin:** klien WAJIB merendernya sebagai teks (React text node / `textContent`), tanpa `innerHTML`/`dangerouslySetInnerHTML`. Server tidak meng-escape (JSON). Konsumen non-React (template WA, n8n, e-mail) WAJIB meng-escape sesuai media.

## 6. Panel admin

Semua rute di dalam plugin `ruteAdmin` (T-036): sesi penuh ber-TOTP (H9), CSRF untuk mutasi, origin/`Sec-Fetch-Site`, JSON, batas laju, RBAC.

| Rute | Izin | Isi |
|---|---|---|
| `GET /api/admin/promo` | `promo.ubah` | konfigurasi β (`versi`, `rusak`), aturan diskon & gratis ongkir (`terpakai`, `versi`), batas teknis |
| `PUT /api/admin/promo/konfigurasi` | `konfigurasi.ubah` (owner) | `{batasBawahBp: int \| null, versiSebelum: string \| null, alasan}` → 204 |
| `POST /api/admin/promo/diskon/pratinjau` | `promo.ubah` | dampak tanpa menyimpan |
| `POST /api/admin/promo/diskon` | `promo.ubah` | semua kunci wajib (null = kosong) + `alasan` → 201 `{id, dampak}` |
| `PUT /api/admin/promo/diskon/:id` | `promo.ubah` | + `versiSebelum` → 200 `{dampak}` |
| `PATCH /api/admin/promo/diskon/:id/status` | `promo.ubah` | `{aktif, versiSebelum, alasan}` |
| `POST`/`PUT`/`PATCH …/promo/gratis-ongkir…` | `promo.ubah` | sama untuk gratis ongkir |

- Izin baru `promo.ubah` (owner & admin): migrasi 0013 (bila peran sudah ada) + seed. Konfigurasi β memakai `konfigurasi.ubah` (owner saja, DS-10).
- Alasan wajib (3–500). Body ketat (field asing → 400); angka integer dalam batas teknis (`BATAS_TEKNIS_PROMO`, bukan angka bisnis). Aturan simpan domain (`cekAturanDiskonAdmin`, `cekAturanGratisOngkirAdmin`): cakupan butuh id, LEVEL butuh level, periode maju, kuota ≥ terpakai, aktif wajib nilai → 422 `DITOLAK`. Id cakupan wajib ada di DB.
- **Gerbang aktivasi diskon**: β wajib (`BATAS_PROMO_BELUM_DIATUR` 422; repo juga mengecek di transaksi). Pratinjau dampak atas satuan TAYANG di snapshot katalog gudang PUSAT (harga dari sumber yang sama dengan kartu): per (satuan, level harga) `AMAN`/`DIBATASI`/`TERBLOKIR` untuk keranjang terburuk 1 unit. **Semua** terdampak terblokir → 422 `PROMO_DI_BAWAH_BATAS` (keputusan #4 "menolak dan memberi peringatan"); sebagian → disimpan + daftar peringatan (nama produk, satuan, level, status — tanpa modal/harga). Sumber pratinjau tidak tersedia → 503.
- Kunci optimistik `versi` = kolom `versi bigint` aturan yang dinaikkan trigger di setiap perubahan admin (selalu naik → tahan ABA) → 409 `KONFLIK`. Perubahan kuota oleh reservasi tidak mengubah `versi`. Konfigurasi β memakai `konfigurasi.diubah_pada` mikrodetik yang diisi `clock_timestamp()` (tabel `konfigurasi` dikecualikan dari trigger `set_diubah_pada` 0002).
- Audit satu transaksi: `log_admin` (izin, entitas `aturan_diskon`/`aturan_gratis_ongkir`/`konfigurasi`, sebelum/sesudah, alasan, ip_hmac) + `log_audit` (`PROMO_DISKON_DIBUAT|DIUBAH`, `PROMO_GRATIS_ONGKIR_DIBUAT|DIUBAH`, `KONFIGURASI_PROMO_DIUBAH`). Terbaca di `/api/admin/log?entitasJenis=…`.
- Web: menu "Diskon & Gratis Ongkir" (izin `promo.ubah`), form β (hanya bila `konfigurasi.ubah`), form buat diskon (+ tombol pratinjau dampak) & gratis ongkir, kartu aturan dengan aktifkan/nonaktifkan + alasan. Isian kosong = null; persen → basis poin tanpa float; waktu diisi sebagai WIB.

## 7. API katalog (U-09, PG-6)

- `promo` di kartu dan detail: `{label, berlakuSampai(ISO)} | null` — **tanpa** nominal, id aturan, atau harga setelah promo (DS-04). Satu fungsi (`promoProdukKatalog`) untuk kartu dan detail; harga tidak disentuh (diuji: harga kartu = detail = tanpa promo).
- Konteks anonim = level perorangan; `?zona=` dipetakan ke `zona.id` untuk aturan ZONA. Chip disembunyikan bila aturan pasti terblokir pagar untuk semua satuan produk, kuota habis, di luar periode, atau β belum diatur. Banyak aturan → berakhir paling awal, lalu id.
- Gagal memuat promo (DB) → katalog tetap 200 dengan `promo: null` + log galat. Cache = `KATALOG_CACHE_DETIK`.

## 8. Tes

| Lapis | Berkas | Isi |
|---|---|---|
| Unit domain | `packages/domain/src/promo/promo.test.ts` | pagar (PPN, pembulatan ke atas, gagal tertutup), alokasi, persen total + pecahan dibuang, nominal ≤ subtotal, cakupan produk/kategori induk, pembatasan per baris tanpa pindah sisa, terblokir, tidak menumpuk + seri, semua syarat, β kosong, gratis ongkir PENUH/MAKS/minimal sesudah diskon/P-27/pagar gabungan/drop point/zona, pratinjau dampak, promo kartu, aturan simpan admin. **Properti** (2.000 kasus): tidak pernah di bawah modal, ≥ β bila ada promo, Σ potongan ≤ subtotal, Σ subsidi ≤ ongkir; alokasi Σ = total |
| Integrasi PG16 repo | `packages/db/src/promo.int.test.ts` | K-37 gabungan (D1 → DIGANTI → G coba D2 ditolak, D1 idempoten, `terpakai` total 1), penggantian bertingkat (kedaluwarsa melepas, LUNAS → TERPAKAI), `lepasPemakaian` sempit (di luar rantai / tagihan tidak aktif ditolak), `pemakaianIdRantai` saat aturan berakhir, jaring putaran 3 (INSERT `invoice_penggantian` langsung ditolak termasuk lintas grup, pengganti lahir DIBATALKAN/LUNAS/DIGANTI ditolak, INSERT pemakaian bukan peserta/tagihan mati/status awal salah/melebihi maks per akun ditolak, ubah status langsung ditolak), aturan berakhir tidak dipakai ulang, validasi DB P5/P6/P7 + DIGANTI tanpa pengganti + kolom tidak bisa diubah + penggantian append-only, `terpakai` langsung ditolak, `versi` naik per ubahan, akun bukan peserta, versi tetap setelah reservasi; 0013 (izin, kolom, CHECK), β + KONFLIK + nilai rusak, versi/ABA, rujukan, log_admin + log_audit, larangan hapus; **race 24 reservasi paralel kuota 5 → tepat 5**; idempoten; per akun paralel; 2 diskon berbeda paralel → 1; gratis ongkir berdampingan; pelepasan KEDALUWARSA/DIBATALKAN, TERPAKAI saat LUNAS, gabungan K-37; rollback transaksi pemanggil; jaring status |
| Rute admin (palsu) | `apps/api/src/admin/promo.test.ts` | 401 tanpa sesi & sesi pra (belum TOTP), 403 CSRF/origin/tanpa izin/admin ubah β, 503, body ketat, 422 domain, gerbang aktivasi (β, semua terblokir, peringatan tanpa modal), pratinjau, status, 404/409 |
| Rute admin PG16 | `apps/api/src/admin/promo.int.test.ts` | login kata sandi + TOTP, izin dari seed DB, β owner vs admin, buat/aktif/nonaktif, 409, log & audit nyata, izin dicabut → 403 |
| Katalog | `apps/api/src/katalog.test.ts` | chip label+tanggal, kartu = detail, harga tidak berubah, tanpa nominal/id/nama internal, terblokir → tanpa chip, β kosong & repo gagal → null |
| Web | `apps/web/src/admin/promo.test.ts` | persen → bp, kosong = null, WIB ↔ ISO |

## 9. Ditunda (bukan T-032)

- Pemanggilan dari penerbitan tagihan (T-033): susun `BarisPromo` dari snapshot invoice, tulis `potongan_baris_rp`/`subsidi_ongkir_baris_rp`/baris `DISKON`/`SUBSIDI_ONGKIR`, panggil `reservasi`; job J-01 cukup mengubah status tagihan (trigger melepas kuota).
- Pencatatan `TIDAK_MEMENUHI` (P-27) di `pemakaian_promo` dan antrean admin untuk `PROMO_DIBATASI` — menunggu T-033.
- Promo di cut-off (P-23/P-26, `hitungHargaFinal`) — tetap di engine harga T-023.
- Render chip promo di kartu web (T-027/#51; klien sekarang mengabaikan field `promo`).
- Pemilih produk/kategori/zona di panel (sekarang isian id); kombinasi zona + kategori (DS-08); snapshot meta Drizzle 0013.

## 10. Keputusan baru

DS-01..DS-10 di `project-specs/keputusan-terbuka.md` (bagian "Dari T-032").
