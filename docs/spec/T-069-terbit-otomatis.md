# T-069 — J-04 terbit otomatis tagihan grup (K-39)

| | |
|---|---|
| Status | dibangun (27–28 Des 2026), fix putaran 1 (28 Des 2026), branch `task/T-069-terbit-otomatis-v2`, migrasi `0036_terbit_otomatis_t069.sql` (dinomori ulang dari 0035 saat ditumpuk di atas T-070) |
| Squad | Build & QA (Joseph) |
| Sumber wajib | `keputusan.md` §17 (SEMENTARA 24 Des 2026): CO-01, GR-02, N-06, N-07, O-08, CK-12, AL-02; K-11, K-33, K-39; T-010 §4.3 J-04; `pembayaran.md` §3.5 (urutan kunci) |
| Angka bisnis | Tidak ada yang diisi agen. N menit perlindungan Siap (`grup.menit_perlindungan_siap`) **kosong → perlindungan penuh**. 5 menit peringatan = K-39 (diputuskan). 60 dtk retry = DEFAULT teknis N-07 (`TERBIT_OTOMATIS_MAKS_DETIK`). |

## 1. Alur (`apps/worker/src/terbit-otomatis/job.ts`, antrean `grup-batas-terbit`, cron tiap menit, `singleton`)

`batas = cut_off − invoice.ttl_menit`. TTL kosong → J-04 tidak berjalan (cut-off J-05 membatalkan grup tanpa tagihan, CO-01 default).

| Fase | Langkah (satu transaksi; kunci grup FOR UPDATE → slot FOR SHARE → peserta FOR UPDATE) |
|---|---|
| `batas − 5 ≤ sekarang < batas` | WA-06c `grup_peringatan_keluar` (sekali per akun, `peserta_grup.diperingatkan_pada`) ke anggota/host berbarang belum Siap yang **tidak** dilindungi CK-12 — hanya bila syarat akun diperkirakan terpenuhi. **CO-01:** bila akun siap bayar < `min_akun` → `grup.pilihan_gagal_dibuka_pada` + WA-08c `grup_gagal_pilih` ke semua anggota berbarang AKTIF (sekali per grup), tanpa WA-06c (grup < minimum tidak bisa menekan Siap karena tagihan tidak terhitung). |
| `batas ≤ sekarang < cut_off` | Lease `job_run(terbit-otomatis:{grup})` (singleton per grup; SELESAI/GAGAL tidak diambil lagi; lease habis diambil alih dengan `mulai_pada` yang sama). **Persiapan:** tulis penanda `grup.persiapan_j04_pada` (CWE-367, lihat §3). **GR-02:** syarat akun dihitung dari akun siap bayar (Siap atau dilindungi). Terpenuhi → keluarkan berbarang belum Siap tidak dilindungi → `DIKELUARKAN` alasan `BELUM_SIAP` + WA-06d (N-06: termasuk host; host pindah ke anggota hidup paling awal, pola K-33). Tidak terpenuhi (grup < minimum: Siap mustahil, WA-06c tidak dikirim) → **tidak ada yang dikeluarkan `BELUM_SIAP`**, langsung **K-11**: pilihan belum pernah ditawarkan atau tidak ada `LANJUT_SATUAN` → grup `BATAL` `SYARAT_GRUP_TIDAK_TERPENUHI`, semua peserta hidup `BATAL`, WA-08b ke setiap peserta berbarang (akun AKTIF); ada → memilih lanjut = persetujuan harga satuan, setiap peserta berbarang lain (Siap atau tidak) `BATAL` alasan `K11_TIDAK_LANJUT` + WA-08b; lanjut terbit harga satuan. **Terbit:** `LayananCheckout.terbitkanOtomatis` = use case tombol host (snapshot katalog segar, ongkir O-03, promo, `susunTagihanGrup`, `repo.terbitkan` berkunci), aktor SISTEM, cara bayar `SENDIRI`. |

### Penerbitan otomatis (`repo.terbitkan` mode `sistem`)
- `cekBolehTerbitOtomatis`: grup mengumpulkan, slot DIBUKA, TTL terisi, `sekarang < cut_off` (tanpa syarat host/Siap).
- CWE-367: wajib `persiapan_j04_pada` terisi; di bawah kunci (sesudah peserta FOR UPDATE) `rencanaPersiapan` dijalankan ulang pada anggota terkini — ada anggota AKTIF berbarang yang kini akan dikeluarkan / BATAL K-11, host berubah, atau hasil berbeda (mis. akun beku diaktifkan lagi sesudah persiapan) → `RencanaBasi` (ulang → `CHECKOUT_BERUBAH` → N-07).
- **N-07:** `invoice.terbit_otomatis = true`, `kedaluwarsa_pada = cut_off_pada` (≤ terbit + TTL; CHECK `invoice_kedaluwarsa_ttl` dilonggarkan hanya untuk baris ini). A-04 tidak pernah dilonggarkan.
- Saldo: semua peserta (termasuk host) hanya didebit bila memilih pakai saldo saat Siap dan total ≤ total yang disetujui (CK-11). Anggota dilindungi CK-12 (belum Siap) ditagih tanpa saldo.
- **K-11 lanjut satuan:** `susunTagihanGrup({ hargaSatuanPaksa })` tidak melempar `KURANG_AKUN`, harga grup tidak berlaku; `grup.lanjut_satuan = true`. Cut-off/J-01: G4 dilewati — grup hanya batal bila **tanpa** akun lunas; harga final tetap level baris `SATUAN`, F = min(D, harga cut-off).
- **O-08 / AL-02:** ongkir antar tidak bisa dihitung karena tarif/ongkir minimum tidak tersedia (`kodeOngkir` ∈ `ONGKIR_TIDAK_TERSEDIA`, `ONGKIR_MINIMUM_KOSONG`, `ARMADA_KOSONG`, `TARIF_TIDAK_VALID`; `bolehAlihkanKeDropPoint`) → peserta antar rumah berbarang dialihkan ke drop point (paling banyak dipakai peserta grup, seri → kode terkecil; selain itu drop point aktif zona kode terkecil) **di transaksi penerbitan** (ongkir 0) + WA-04c `tagihan_kirim_dialihkan`. Zona tanpa drop point aktif → galat FINAL. Masalah data per peserta (`ALAMAT_BUTUH_TITIK`, `ZONA_BERBEDA`, `BERAT_BELUM_DIISI`, jarak, armada tidak cukup, …) **tidak** dialihkan → galat FINAL (N-07).
- Galat: `TUTUP` (GRUP_TUTUP, SLOT_DITUTUP, TAGIHAN_SUDAH_TERBIT, MELEWATI_BATAS_TERBIT) → tanpa efek; `SEMENTARA` (CHECKOUT_BERUBAH, STOK_SEDANG_DICEK, katalog 503, deadlock/lock timeout/koneksi) → diulang maks 3 percobaan dalam 60 dtk sejak percobaan pertama dan sebelum cut-off; selain itu / habis → `BATAL` `TERBIT_OTOMATIS_GAGAL` (tanpa dana: penerbitan satu transaksi) + WA-08b + `log_audit ALERT_TERBIT_OTOMATIS_GAGAL` + log error `alert: true`; `job_run` GAGAL.

## 2. CK-12 (pencatatan & perlindungan)
`keranjang.siap_dicabut_pada / _penyebab / _oleh_akun_id` diisi `cabutSiapSemua` (KERANJANG, GABUNG, KELUAR, TUJUAN, PINDAH_SLOT; keranjang pelaku sendiri = `SENDIRI`) dan batal Siap sendiri (`SENDIRI`); dikosongkan saat Siap lagi. Dilindungi = belum Siap, penyebab ≠ SENDIRI, pelaku ≠ pemilik (null = admin/sistem), dan (N kosong **atau** dicabut dalam N menit sebelum batas). Nilai N rusak → diperlakukan kosong (perlindungan penuh) + log.

## 3. Pembekuan setelah batas
Ubah keranjang, keluar, Siap/batal Siap, ubah tujuan, pindah slot host, pilihan K-11 → `409 MELEWATI_BATAS_CHECKOUT` bila `sekarang ≥ batas` (TTL terisi). Gabung sudah ditolak `batasGabung`. Terbit manual setelah batas tetap `MELEWATI_BATAS_TERBIT`.

**CWE-367 (balapan di batas):** `sekarang` permintaan diambil sebelum kunci, jadi pemeriksaan waktu saja bisa dilewati permintaan yang dimulai di batas − ε lalu menunggu kunci grup yang dipegang persiapan J-04. Karena itu persiapan menulis `grup.persiapan_j04_pada` di bawah kunci grup, dan setiap jalur perubahan (ubah keranjang, keluar, gabung, pindah slot host, Siap/batal Siap, ubah tujuan, pilihan K-11) memeriksanya di bawah kunci yang sama → `409 MELEWATI_BATAS_CHECKOUT`; terbit manual → `MELEWATI_BATAS_TERBIT`.

## 4. API & web
- `PUT /api/grup/:kode/pilihan-gagal { pilihan: LANJUT_SATUAN | BATAL_KE_SALDO }` → 204 (peserta berbarang, setelah pilihan dibuka, sebelum batas; selain itu 409 `PILIHAN_GAGAL_TIDAK_TERSEDIA`; bukan peserta 404).
- `GET /api/grup/:kode/checkout` menambah `pilihanGagal: { batasPada, pilihanSaya, perkiraanSatuanRp } | null` (perkiraan total akun sesi dengan harga satuan, dihitung server dengan susun yang sama). Halaman checkout menampilkan kartu dua tombol + perkiraan (tanpa pilihan = batal); teks menyatakan nominal itu perkiraan dan bisa berubah saat tagihan terbit.
- Host kini punya tombol sekunder "Saya Siap · Rp…" di checkout (cadangan bila tagihan tidak sempat ia terbitkan; N-06 mengeluarkan host berbarang yang belum Siap). Memakai `PUT /siap` yang sama dengan anggota.

## 5. Arsitektur
`LayananCheckout` & `LayananKatalog` dipindah dari `apps/api` ke `@nekat/db` (`packages/db/src/layanan/`) agar worker memanggil use case penerbitan yang sama (ADR §3.1: app tidak mengimpor app lain); `apps/api` mengekspor ulang. Worker butuh `VERSI_HARGA_KUNCI` (validasi sama dengan API: 32–512 karakter), `LOKASI_CONFIG` (mount `./konfig`), batas P-10 sah; salah satu kosong/tidak sah → hanya J-04 yang tidak didaftarkan (peringatan saat start; job lain tetap jalan).

## 6. Template WA
Dipakai (sudah di katalog, MENUNGGU persetujuan Meta N-01 sampai disetujui hanya mode log): WA-06c `grup_peringatan_keluar_v1`, WA-06d `grup_dikeluarkan_belum_siap_v1`, WA-08c `grup_gagal_pilih_v1`, WA-04c `tagihan_kirim_dialihkan_v1`. WA-08b memakai kode alasan baru `SYARAT_GRUP_TIDAK_TERPENUHI` ("grup tidak memenuhi syarat") — teks parameter baru **menunggu persetujuan Randy**.

## 7. Tes
Unit: `packages/domain/src/grup/terbit-otomatis.test.ts`, `checkout/susun.test.ts` (hargaSatuanPaksa, cekBolehTerbitOtomatis), `grup/cutoff.test.ts` (lanjut satuan), `apps/worker/src/terbit-otomatis/job.test.ts`, `worker.test.ts`, web `checkout/api.test.ts` & `HalamanCheckout.test.ts`. Integrasi PG16: `apps/worker/src/terbit-otomatis/terbit-otomatis.int.test.ts` (20 skenario: TC-NJ-17..20, N-06, CK-12, K-11 lanjut/default/tanpa tawaran/tanpa seorang pun Siap, O-08, N-07, lease, dua run bersamaan, persiapan bersamaan, balapan terbit manual vs J-04, pembekuan, balapan ubah keranjang vs J-04, CWE-367 perubahan batas − 1 ms sesudah persiapan, CWE-367 akun beku diaktifkan lagi, F-21 pindah slot / slot ditutup, lewat cut-off), `apps/api/src/checkout/checkout.int.test.ts` (rute pilihan + perkiraan harga satuan), `akses-lintas-akun.int.test.ts` (IDOR). E2E (Playwright, worker nyata dipicu sekali, RT-02 a): `apps/e2e/tests/terbit-otomatis.spec.ts` — E2E-J04a (pengeluaran + terbit otomatis, kedaluwarsa = cut-off, keranjang dibekukan), E2E-J04b (kartu pilihan K-11 di checkout → tagihan harga satuan).

## 8. Sisa / tindak lanjut
- Cara bayar terbit otomatis selalu `SENDIRI` (pilihan "bayar semua" host tidak tersimpan sebelum terbit dan butuh persetujuan total gabungan, probe R4).
- Barang tidak tayang / stok kurang di batas membatalkan seluruh grup (`TERBIT_OTOMATIS_GAGAL`); mengeluarkan hanya peserta bermasalah = usulan lanjutan.
- Grup < minimum dengan akun berbarang ≥ minimum tetapi akun siap bayar < minimum juga diperlakukan K-11 (tanpa pengeluaran BELUM_SIAP dan tanpa WA-06c), konsisten dengan `rencanaPeringatan`.
- Peringatan 5 menit tidak sampai ke anggota yang membatalkan Siap sendiri / menambah barang < 5 menit sebelum batas (dikeluarkan tanpa WA-06c).
