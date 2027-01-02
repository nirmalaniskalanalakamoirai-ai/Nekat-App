# Progress

**Update 2 Jan 2027 WIB:**
- Manusia (30 Des): #105, #106, #109, #110 di-merge.
- CI #107/#108 sempat merah karena dua tes tidak deterministik (statistik pg_stat dibaca lewat pool; tes lewat batas 5 dtk terus berjalan ke tes berikutnya) → **#111 T-090** memperbaiki akar masalah; perbaikan yang sama sudah di-merge ke #107 & #108. #108 image-deploy gagal karena port 443 runner → di-re-run.
- PR baru (Reviewer + Auditor LULUS): **#112 T-080a** paket & daftar antar per gudang (migrasi 0041, ditumpuk di #108), **#113 T-087** tempo E0 ledger piutang (flag mati), **#114 T-082a1** skema akun usaha.
- ⚠️ Nomor migrasi: #108 = 0040, #112 = 0041; #113 dan #114 juga memakai 0040 di branch masing-masing → dinomori ulang saat merge (urutan disarankan: #111, #107, #108, #112, #113, #114).
- Perlu konfirmasi Randy/Joseph: izin `mitra.verifikasi` untuk `operasional_senior` (T-082a1), spec multi-gudang v0.6 (T-080a).

**Update 30 Des WIB:**
- PR terbuka (urutan merge): #105 T-075b → #107 T-076 UI Lingkaran (ditumpuk di #105); #106 T-078b (migrasi 0039) → #108 T-079 stok per gudang (migrasi 0040, ditumpuk di #106). Semua Reviewer LULUS (Auditor LULUS untuk #105, #106, #108). CI #105 & #106 hijau.
- Spec Fase 2 lulus Reality Checker: T-081 akun usaha (v0.3.1) dan T-086 tempo (v0.4) → PR dokumen. Keputusan sementara baru AU-xx & TP-xx; **terbuka untuk pemilik**: AU-02/03/06/15/16/18/22/23, TP-01/02/12.
- ⚠️ AU-06: DS-03 (level promo = jenis_pelanggan) bertentangan dengan F2-17 — wajib diputuskan Randy sebelum Mitra pertama disetujui.
- Berikutnya: T-080a (paket & daftar antar per gudang), T-082a1 (skema akun usaha), T-087 (ledger piutang E0, flag mati).

**Update 29 Des WIB (malam):**
- Manusia: #100–#104 di-merge (T-073, T-077, T-074, T-078a, T-075a; migrasi 0037 multi-gudang, 0038 lingkaran).
- PR baru: **#105 T-075b** Lingkaran Belanja Bareng lagi & undangan (tanpa migrasi) dan **#106 T-078b** peran `operasional_gudang` & cakupan rute admin (migrasi 0039). Reviewer + Auditor LULUS. Keduanya tidak saling konflik.
- **Sedang dikerjakan sesi ini:** T-076 UI Lingkaran, T-079 stok per gudang, T-081 spec akun usaha, T-086 spec tempo.

**Update 29 Des WIB:**
- PR Fase 2 terbuka (semua Reviewer LULUS; Auditor LULUS bila data pribadi): #100 T-073 PRD → #101 T-077 spec multi-gudang → #103 T-078a sinkron multi-gudang (migrasi 0037); #100 → #102 T-074 spec Lingkaran → #104 T-075a Lingkaran dasar (migrasi → 0038 setelah #103).
- Urutan merge: #100, #101, #102, #103, lalu #104 (agen menomori ulang migrasinya).
- #100 image-deploy gagal karena port 443 runner terpakai → di-re-run.
- Keputusan sementara baru: MG-01..14, LB-01..18 (angka LB-02 & LB-17 terbuka).
- **Sedang dikerjakan sesi ini:** T-075b, T-078b.

**Update 28 Des WIB (sore):** Pemilik proyek menyetujui mulai Fase 2 tanpa menunggu staging & Meta (rekomendasi agen, sementara). Draf PRD Fase 2 → PR T-073; keputusan F2-01..36 di keputusan-terbuka; task T-074..T-089 di backlog. **Sedang dikerjakan sesi ini:** T-074..T-076 (Lingkaran Belanja) dan T-077..T-080 (multi-gudang). Rilis production Fase 2 tetap setelah pilot Fase 1 + T-046.

**Update 28 Des WIB (siang):** #98 T-070 dan #99 T-069 di-merge manusia. Tidak ada PR agen yang terbuka. Semua task yang bisa dibangun tanpa input luar selesai; sisa: T-045/T-046 (staging), KT-01..07, angka pemilik, persetujuan template WA Meta, teks legal.

**Update 28 Des WIB (sesi interaktif):**
- Selesai: #96 T-072 dan #97 T-071 di-merge manusia.
- PR baru: **#98 T-070** cut-off per peserta (migrasi 0035) dan **#99 T-069** terbit otomatis J-04 (migrasi 0036, ditumpuk di atas #98). Reviewer + Auditor LULUS setelah 1 putaran perbaikan (bayar ganda kredit ditahan + AG-09; race pembekuan batas CWE-367; K-11 grup di bawah minimum).
- Urutan merge: #98 → #99.
- ⚠️ Branch lama `task/T-069-terbit-otomatis` (2d4227e, tanpa PR) duplikat dan basi — digantikan #99; boleh dihapus manusia.
- ⚠️ Deploy #99: worker butuh `VERSI_HARGA_KUNCI` + `./konfig`; tanpa itu J-04 mati dan grup lewat batas batal di cut-off.
- Blocked tetap: T-045 staging (K-19), T-046 gerbang rilis, teks legal, persetujuan template WA Meta.
- Butuh keputusan baru: KT-01..KT-07 di keputusan-terbuka.

**Update 27 Des WIB (malam, sesi interaktif):**
- #95 T-068 di-merge (migrasi 0032).
- PR baru: **#96 T-072** admin/COD/login (migrasi 0033; CS tidak bisa unduh kontak massal) dan **#97 T-071** checkout & web pembeli (migrasi 0034, ditumpuk di atas #96). Reviewer + Auditor LULUS setelah perbaikan.
- ⚠️ #97: antar rumah mati di semua zona sampai owner mengisi ongkir minimum per zona (AL-02 gagal tertutup).
- Urutan merge: #96 → #97. Berikutnya: T-069 terbit otomatis J-04, T-070 cut-off per peserta + akuntansi ongkir.

**Update 27 Des WIB (sesi interaktif):**
- #92 (T-063), #93 (T-066), #94 (T-067) sudah di-merge. #95 T-068: sedang digabung dengan main + migrasi dinomori ulang 0030 → 0032.
- **Sedang dikerjakan sesi ini (hindari duplikasi oleh run terjadwal):** T-071 checkout & web pembeli (BS-04, AL-02, CU-03, CU-05, K-49, W-05/N-10/SK-08) dan T-072 admin/COD/login (AG-06, AG-01, K-53, K-54, W-06, AL-04).
- Menyusul setelah #95: T-069 terbit otomatis J-04 (CO-01, GR-02, N-06, N-07, O-08, CK-12) dan T-070 cut-off per peserta + akuntansi ongkir (CO-05, L-02, BS-02, PK-14/O-13/LH-03).

**Update 26 Des WIB (sore):**
- Manusia: #89 (kode ambil), #90 (UX katalog & grup), #91 (operasi pembayaran) di-merge.
- PR terbuka berurutan (tumpuk): **#92 T-063** (migrasi 0030) → **#93 T-066** → **#94 T-067** minta batal anggota (migrasi 0031). Semua Reviewer + Auditor LULUS; image-deploy #93 sempat gagal karena port 443 runner terpakai (di-re-run, hijau).
- Keputusan sementara baru: BT-01..03, ST-01.

**Update 26 Des WIB:**
- Manusia: #84–#88 di-merge.
- #89 (T-062) dinomori ulang ke migrasi 0027 setelah #87 masuk; #90 → 0028 dan #91 → 0029 dikerjakan setelah masing-masing pendahulunya masuk (jurnal migrasi wajib berurutan).
- PR baru: **#92 T-063** (jadwal ulang COD, barang kembali tanpa stok fiktif, slot batal individu, selisih tunai empat mata; deadlock batal slot vs picking ditemukan & diperbaiki) dan **#93 T-066** (stok lokal dikurangi saat picking, cut-off satu snapshot; ditumpuk di atas #92). Reviewer (+ Auditor) LULUS.
- Urutan merge: #89 → #90 → #91 → #92 → #93.
- Task baru T-067 (AG-09).

**Update 25 Des WIB:**
- Pemilik proyek: butir terbuka Randy & Joseph dijalankan dengan rekomendasi agen (sementara, bisa diubah) → 134 butir DIPUTUSKAN sementara (4e29aad), ringkasan §17 → PR #84.
- PR baru (semua Reviewer LULUS; Auditor LULUS bila uang/harga/PII):
  - #85 T-058 E2E lanjutan (21 tes), #86 T-059 tindak lanjut review.
  - #87 T-060 aturan checkout (kapasitas slot, promo pesanan individu, 1 COD terbuka, KPI owner-only) — migrasi 0026.
  - #88 T-061 penjaga bayar ulang + WA terlambat individu.
  - #89 T-062 kode ambil drop point (PK-11) — migrasi → 0027 saat merge.
  - #90 T-064 UX katalog & grup (harga grup per sesi, slug) — migrasi → 0028 saat merge.
  - #91 T-065 operasi pembayaran admin (tutup tagihan & lepas dana empat mata, bayar pakai saldo) — migrasi → 0029 saat merge; setelah #88.
- Urutan merge disarankan: #84, #85, #86, #87, #88, #89, #90, #91 (penomoran ulang migrasi dikerjakan agen saat merge main ke branch).
- Keputusan baru BS-01..05 (sementara).

**Update 24 Des WIB (malam, penutup):**
- Manusia: #78, #79, #80, #81 di-merge. Tidak ada PR terbuka dari agen.
- Backlog: 53 dari 59 task done. Sisa: T-045 staging (butuh server, K-19), T-046 gerbang rilis (butuh staging), T-053 sisa (menunggu keputusan IND-04/05/08, AC-02), dan task dokumen terpecah.
- Paket deploy (#79) lulus uji CI dengan image Docker asli → staging bisa dinyalakan begitu ada VM.

**Update 24 Des WIB (malam):**
- Manusia: #74 (T-054), #75 (T-043 E2E), #76 (T-053a), #77 (T-055) di-merge.
- **Audit keamanan pra-rilis (persiapan T-046): NEEDS WORK** — kode aplikasi baik (tanpa temuan kritis/tinggi), yang kurang: peran DB least-privilege, konfigurasi deploy (CSP/HSTS), penjagaan TRUST_PROXY. Ditindaklanjuti:
  - **#78 T-057** pengerasan aplikasi (TRUST_PROXY, TOTP pengaturan uang, OTP dev, header).
  - **#79 T-045b** paket deploy (Docker, Caddy, backup, panduan server) — siap dipakai begitu ada server.
  - **#80 T-056** pengerasan DB (peran nekat_app/nekat_migrator; auditor menemukan & ditutup: pembajakan search_path via skema pgboss, saldo tanpa ledger via set_config).
  - **#81 T-043b** perbaikan E2E-33 (job E2E merah sejak #76).
- Urutan merge: #81 dulu, lalu #78, #79, #80 (bebas konflik satu sama lain).
- Sisa menuju gerbang rilis T-046: server staging (K-19) → Reality Checker di staging.

**Update 24 Des WIB (sore):**
- Manusia: #72 (T-052b) dan #73 (T-052c) di-merge. Pemilik proyek: "tidak perlu membatasi diri" → batas 3 PR/hari tidak dipakai lagi.
- PR baru: **#74 T-054** (bug harga di bawah modal), **#75 T-043** (E2E, CI e2e hijau), **#76 T-053a** (KPI & WA pesanan individu; tes deadlock lama diberi batas 30 dtk karena timeout di runner CI), **#77 T-055** (CHECK PPN di DB, race timpaan, galat sementara; merge setelah #74). Semua Reviewer (+ Auditor bila harga/uang) LULUS.
- Task baru T-056 pengerasan DB (AH-12).

**Update 24 Des WIB (pagi):**
- Manusia: #70 (T-042) dan #71 (T-052a) di-merge. #73 sempat konflik dengan #70 → main digabung ke #73, CI hijau. #72 & #73 hijau, siap merge.
- **T-043 E2E Playwright** (branch `task/T-043-e2e`): 10 tes alur utama (zona, katalog, login, grup → cut-off → selisih ke saldo, grup gagal, TTL, beli sendiri) lulus lokal 100/100 berulang; job CI `e2e` (belum memblokir). Reviewer LULUS.
- **T-054 bug harga ditemukan lewat E2E**: cache harga cut-off 30 dtk bisa mengunci harga **di bawah modal** (direproduksi di PG16). Diperbaiki: cache berversi + baca ulang modal di transaksi cut-off. Reviewer + Auditor LULUS.
- PR T-043 & T-054 dibuka 25 Des (batas 3 PR/hari sudah terpakai #71–#73). Lanjutan pengerasan harga → T-055.

**Update 24 Des WIB (siang):**
- Kuota agen kembali; T-052 dipecah dan dikerjakan paralel:
  - **T-052a alamat antar rumah → PR #71** (COD bisa dipilih dari web). Reviewer LULUS putaran 2, Auditor LULUS, Evidence 14 skenario lulus.
  - **T-052b layar admin Penyelesaian COD → PR #72**. Reviewer LULUS, Evidence 12 skenario lulus.
  - **T-052c pesanan individu → picking & daftar antar → PR #73** (migrasi 0023; perbaikan klaim stok cut-off). Reviewer LULUS putaran 2, Auditor LULUS.
- #70 (T-042) hijau & siap merge. Urutan merge: #70, #71, #72, #73. #70 dan #73 saling konflik kecil — setelah #70 masuk, main digabung ke #73.
- Keputusan baru Randy: AL-01..03, AC-02, IND-02..05, IND-07, IND-08. Task baru T-053.

**Update 24 Des WIB:**
- Manusia: #67 (T-034 COD) dan #69 (T-051 pesanan individu + COD) di-merge → **47/52 done**.
- #70 (T-042) sempat konflik setelah #69; main digabung ke branch (kedua sisi dipertahankan), menunggu CI.
- Kuota agen mingguan kembali 26 Des 05.00 WIB. Berikutnya: T-052, lalu T-043/T-046.

**Update 22 Des WIB:**
- Manusia: #68 (T-050 Codespaces) di-merge. #67 (T-034 COD) hijau semua & siap merge.
- **T-051 pesanan individu + COD → PR #69** dan **T-042 KPI COD mingguan → PR #70** (ditumpuk di atas #67). Putaran 1: reviewer/auditor/evidence meminta perbaikan (search_path, four-eyes di DB, kunci idempoten, pengingat WA, UX; teks WA-21) — semua diperbaiki. Putaran 2 dibaca Orchestrator karena **kuota mingguan agen habis (reset 26 Des 05.00 WIB)**; CI sebagai konfirmasi tes.
- Urutan merge: **#67 → #69 → #70** (setelah #69 masuk, main digabung ke #70).
- Keputusan baru Randy: CD-06..CD-10, CD-12. Task baru T-052 (alamat di web, layar admin COD, sumber KPI individu).
- Sisa: T-052, T-043 E2E, T-046 gerbang rilis, T-045 staging.

**Update 21 Des WIB (sore):**
- Oracle Cloud menolak kartu pemilik → diganti **GitHub Codespaces** (tanpa kartu) sebagai lingkungan uji Xendit test mode.
- **T-034 COD → PR #67**: Code Reviewer + Security Auditor LULUS di putaran 2 (bypass trigger log status COD ditutup). Migrasi 0021. Penerbitan COD menunggu T-051 (pesanan individu).
- **T-050 Codespaces → PR #68**: Code Reviewer LULUS di putaran 2 (endpoint OTP dev dikunci token). Panduan HP: `docs/panduan/codespaces-xendit.md`.
- Keputusan baru untuk Randy: CD-01..CD-03 (COD). Catatan: hari ini 6 PR baru (#63–#68), melebihi batas 3/hari — atas permintaan langsung pemilik proyek.
- Sisa: T-042 KPI COD, T-051 pesanan individu + COD, T-043 E2E, T-046 gerbang rilis, T-045 staging.

**Update 21 Des WIB (siang):**
- Manusia: #62, #63, #64, #65, #66 di-merge → **43/50 done (86%)**. #66 sempat konflik setelah #65 masuk; main digabung ke branch, CI hijau.
- Staging: belum ada server berbayar. Usulan gratis ke Joseph/pemilik: (1) laptop + Cloudflare Quick Tunnel untuk uji webhook Xendit test mode; (2) Oracle Cloud Always Free (ARM 2 OCPU/12 GB sejak Jun 2026) untuk staging T-045. Neon free tidak cocok (pg-boss menghabiskan 100 CU-jam). Menunggu pilihan.
- Sisa: T-034 COD, T-042 KPI COD, T-043 E2E, T-046 gerbang rilis, T-045 staging.

**Update 21 Des WIB:**
- Manusia: #61 (T-038) di-merge → **41/50 done (82%)**. Efan keluar dari tim: keputusan lamanya tetap berlaku; semua butir terbuka Efan & Joseph **disetujui sesuai default** (136 butir) → keputusan-terbuka.md (7886ca2) + PR gabungan **#63** ke keputusan.md. Issue #6 ditutup, #7 diringkas (tinggal X-01, Meta WA, staging), #5 diringkas jadi tabel 111 butir Randy.
- **T-023b → PR #64**: perbaikan bug harga — cut-off memakai modal Gudang basi (ditemukan T-044). Code Reviewer LULUS.
- **T-041 laporan harian → PR #65**: Code Reviewer + Security Auditor LULUS. Migrasi 0020.
- **T-044 tes API & harga → PR #66** (setelah #62, #64, #65): inventaris akses G12, matriks 90/7/6.
- Urutan merge disarankan: **#62, #63, #64, #65 → #66**.
- Sisa: T-034 COD, T-042 KPI COD, T-043 E2E, T-046 gerbang rilis, T-045 staging (menunggu server).

**Update 20 Des WIB:**
- Manusia: #59 (T-040), #60 (T-037) di-merge → **40/50 done (80%)**.
- **T-038 impor CSV produk → PR #61**: 3 putaran; Code Reviewer + Security Auditor LULUS (amplifikasi respons 146 MB → 1,8 MB ditutup; IC-03 per produk; baris kosong; pagar harga tak bisa dilewati). Migrasi 0019. IC-01–IC-09.
- **T-011 rencana tes → PR #62** (non-kode): matriks E2E 28 skenario (20 siap), matriks API/harga 103 baris (81 tercakup), gerbang rilis GR-01–GR-20, prasyarat staging PL-01–PL-17. RT-01–RT-09.
- #61 dan #62 bebas urutan (konflik hanya keputusan-terbuka.md, pertahankan keduanya).
- Sisa: T-034 COD, T-041 laporan harian, T-042 KPI COD, T-043 E2E, T-044 tes API, T-046 gerbang rilis, T-045 staging (menunggu server).

**Update 19 Des WIB:**
- Manusia: #58 (T-039) di-merge → **38/50 done (~76%)**.
- **T-040 picking & daftar antar → PR #59**: Code Reviewer LULUS; Security Auditor menemukan injeksi CSV lewat `;` (Excel id-ID) → diperbaiki (e17ec3e). Migrasi 0017. PK-01–PK-14 (PK-11 teks WA kode ambil, PK-13 F-28).
- **T-037 panel harga & margin → PR #60** (merge setelah #59): pagar harga > modal & Satuan ≥ Mitra ≥ Franchise di domain + DB (trigger deferred, search_path aman), riwayat append-only. Code Reviewer + Security Auditor LULUS. Migrasi 0018. AH-01–AH-12 (AH-12: hardening DB sebelum production).
- Urutan merge: **#59 → #60**.
- Berikutnya: T-038 import CSV, T-034 COD, T-041/T-042 laporan, T-011/T-043/T-044 tes, T-046 gerbang rilis. T-045 tetap menunggu server (K-19).

**Update 14 Des WIB:**
- Manusia: #54 (T-028), #55 (T-033b), #56 (T-033c), #57 (T-035) di-merge → **37/50 done (~74% per task)**. Alur belanja bareng utuh di kode: katalog → detail → grup → checkout → tagihan → bayar → cut-off → status pesanan + WA.
- **T-039 admin grup & pesanan → PR #58**: Code Reviewer 2 putaran + Security Auditor LULUS (refund tepat sekali G8/J-10/J-05/G7, TOTP per tindakan, CSV aman). Migrasi 0016 + pagar urutan migrasi. AG-01–AG-14.
- Butuh manusia: merge #58; AG-01, AG-14, SP-01, CK-11, CK-14; konfigurasi (`invoice.ttl_menit`, β K-16, tarif ongkir); X-01, N-03/W-04 (Meta), SK-04, server staging (K-19).
- Berikutnya: T-040 picking & daftar antar, T-034 COD, T-037 admin harga, T-038 import CSV, T-041/T-042 laporan, T-043/T-044 tes.

**Update 13 Des siang WIB:**
- **T-033c UI checkout → PR #56** (merge setelah #54, #55): halaman checkout grup (simpan tempat ambil + konfirmasi, Siap dengan total dilihat, kartu 409, host terbitkan terikat total), tombol "Ikut grup"/"Buat grup" aktif di web (LG-01). Code Reviewer 2 putaran → LULUS. 1687 tes. CK-14 baru.
- Pratinjau artifact diperbarui (tab Checkout).
- Urutan merge: **#54 → #55 → #56**.
- Berikutnya: T-034 COD, T-035 status pesanan + notifikasi WA, T-039 admin grup & pesanan, T-040 picking.

**Update 13 Des WIB:**
- Manusia: #52 (T-032) dan #53 (T-033a J-01) di-merge → 34/50 done (~68% per task, ~62% bobot). Pratinjau artifact diperbarui.
- **T-028 detail produk → PR #54**: Code Reviewer 2 putaran → LULUS (PG-6 kartu = detail, termasuk satuan HABIS; ARIA; Retry-After). DP-01–DP-06.
- **T-033b checkout backend → PR #55**: 2 putaran; Code Reviewer + Security Auditor LULUS (TOCTOU Siap↔terbit, 10× terbit paralel → 1, saldo tidak terdebit ganda/tanpa persetujuan, lantai harga 0014, IDOR). Migrasi 0014. LG-01 di API. CK-01–CK-13.
- Butuh manusia: merge #54, #55; CK-11 (Randy), CK-01 (drop point bawaan web), isi konfigurasi `invoice.ttl_menit`, β K-16, tarif ongkir; X-01; SK-04.
- Berikutnya: T-033c UI checkout + aktifkan "Ikut grup"/"Buat grup" di web, lalu T-034 COD, T-035 status pesanan.

**Update 12 Des WIB:**
- Manusia: #49 (T-023), #50 (T-031), #51 (T-027) di-merge → 33/50 task done (~66% per task).
- **T-032 diskon & gratis ongkir → PR #52**: 3 putaran; Code Reviewer + Security Auditor LULUS (kuota race, promo ganda lewat pengganti, 5.000 keranjang acak tidak di bawah modal). Migrasi 0013. DS-01–DS-11 (β K-16 belum diisi → promo gagal tertutup).
- **T-033a job J-01 TTL tagihan → PR #53** (syarat rilis T-023): 3 putaran; Code Reviewer + Security Auditor LULUS (J-01 vs cut-off vs webhook PAID, tanpa dana ganda/hilang). TT-01–TT-09 (`invoice.ttl_menit` belum diisi → gagal tertutup).
- #52 dan #53 bebas urutan (konflik hanya keputusan-terbuka.md, pertahankan keduanya).
- Tindak lanjut kecil: alert agregat `jumlahRef` lintas jam (T-033a), tes gabungan J-01 + kuota promo, urutan kunci aturan di trigger 0013, CHECK lantai harga DB diperketat di T-033.
- Butuh manusia: merge #52, #53; LG-01, SK-04, GR-02, ONG-01, U-03/KP-01, X-01, CO-05, nilai β (K-16) dan `invoice.ttl_menit`.
- Berikutnya: **T-033 checkout** (tagihan terbit, ongkir grup, diskon, saldo, Xendit) dan T-028 detail produk.

**Update 7 Des WIB (mode kebut):**
- Manusia: #45 (T-016c), #46 (T-017), #47 (T-024 link grup) di-merge. 30/50 task done (~60% per task, ~55% per bobot).
- **T-023 cut-off grup → PR #49**: 3 putaran perbaikan (maks CLAUDE.md). Code Reviewer + Security Auditor LULUS. Probe PG16: job paralel/lease/crash → efek sekali, fuzz 20.000 kasus harga, pagar DB status/snapshot/invoice LUNAS, K-29. Migrasi 0010, 0011. 1224 tes. CO-01–CO-10. **Syarat rilis: J-01 + alert CUTOFF_TERTAHAN.**
- **T-031 kalkulator ongkir → PR #50** (merge setelah #49; migrasi 0012): Code Reviewer LULUS, Security Auditor 2 putaran LULUS. ONG-01–ONG-09.
- **T-027 kartu produk + progres grup → PR #51**: Code Reviewer 2 putaran LULUS. KP-01–KP-05 (KP-05 teks pita butuh PM).
- Urutan merge: **#49 → #50 → #51** (konflik teks keputusan-terbuka.md #50/#51 akan diselesaikan).
- Butuh manusia: LG-01 (ikut grup dari web), SK-04 (teks hukum), GR-02, ONG-01, U-03/KP-01, X-01, CO-05.
- Berikutnya: T-033 checkout (tagihan terbit, ongkir grup, saldo, Xendit), J-01 job TTL, T-028 detail produk.

**Update 1 Des WIB (mode kebut):**
- Manusia: #43 (T-022a engine grup) dan #44 (T-016b redirect) di-merge.
- **T-016c → PR #45**: saldo, tagihan & grup memakai login OTP (sesi + CSRF); CSRF gagal 403; akun dibekukan/dihapus 403; batas bayar per akun (X-06); klien tagihan kini mengirim CSRF; `pool.on("error")` + `tutupDb` (flake 57P01 di tes hilang). Code Reviewer + Security Auditor LULUS. 873 tes. Baru C16-01–C16-03.
- **T-017 S&K → PR #46** (merge setelah #45): pemuat dokumen hukum, API + layar persetujuan H-08, F-23 satu sumber (gerbang grup ikut). Code Reviewer + Security Auditor 2 putaran → LULUS. 975 tes. Baru SK-01–SK-08; **SK-04: isi dokumen hukum belum selaras keputusan → konsultan hukum sebelum pilot**.
- Butir C16-*/SK-* masuk `keputusan-terbuka.md` lewat PR #45/#46 dan sudah ada di tabel issue #5/#7.
- Butuh manusia: merge #37, #42, #45 → #46; X-01 kunci sandbox Xendit; N-03; SK-04; GR-02.
- Berikutnya: T-023 cut-off (hitung total BigInt dari baris, bukan cache), T-024 link grup, T-022b, T-027/T-028 UI grup.

**Update 30 Nov malam WIB (mode kebut):**
- Manusia: branch lama `task/T-016-otp-login` dihapus → gitleaks hijau lagi; #40 (T-049) dan #41 (T-016) di-merge.
- **T-030 webhook Xendit → PR #42**: Payments + Code Reviewer 2 putaran + Security Auditor 2 audit (probe PG16: token palsu, PAID palsu, nominal diubah, 30 webhook paralel → 1 LUNAS/1 kredit, banjir rate limit) → LULUS. 804 tes setelah merge main. Migrasi 0009. Baru WH-01–WH-05.
- **T-022a engine grup → PR #43**: Backend + Code Reviewer 1 putaran + Security Auditor 2 audit (overflow DoS satu anggota, bypass S&K F-23, enumerasi kode lewat burst paralel, kode grup di log — semua ditutup) → LULUS. 827 tes setelah merge main. Baru GR-01–GR-05 (GR-02 risiko sybil K-23 penting untuk Randy/Efan).
- **T-016b redirect → PR #44**: QA T-016 (Evidence Collector) 9/9 lulus + 1 bug `?kembali=/g/%2e%2e/…`; diperbaiki, Code Reviewer 1 putaran → LULUS.
- Catatan merge: #42 dan #43 sama-sama menyentuh `apps/api/src/app.ts`/`server.ts` → setelah satu di-merge, yang lain mungkin perlu merge main (aditif).
- Butuh manusia: merge #37, #42, #43, #44; kunci sandbox Xendit (X-01); N-03; AD-01/AD-02; GR-02.
- Berikutnya: T-016c (hook login ke saldo/tagihan + cek DIBEKUKAN), T-017 S&K (prasyarat grup), T-023 cut-off, T-024 link grup.

**Update 29 Nov malam WIB:** #36 (T-021), #38 (T-010), #39 (T-029) di-merge. PR #41 (T-016) konflik dengan main → digabung manual (rute masuk + saldo + tagihan, gateway WA + bayar), 742 tes lulus dengan PG16, di-push. Batas agen habis s.d. ±00.30 WIB. Masih butuh manusia: **hapus branch `task/T-016-otp-login`** (gitleaks merah di semua PR); merge #37, #40, #41. Berikutnya: T-016c (pasang hook login ke saldo/tagihan), T-030 webhook Xendit, T-022.

**Update 29 Nov WIB (lanjutan, mode kebut):**
- Pratinjau untuk tim: artifact "Pratinjau NEKAT" (status Fase 1 + screenshot asli katalog, bayar, admin). Pratinjau interaktif menunggu server (K-19).
- **T-049 ADR → PR #40**: Software Architect + Code Reviewer 2 putaran, LULUS. Baru AD-01, AD-02 (CLAUDE.md aturan harga cut-off vs K-15/K-22/P-19 — butuh manusia).
- **T-016 login OTP WA → PR #41** (branch `task/T-016-otp-login-v2`): Backend + Code Reviewer 2 putaran + Security Auditor 2 audit (deadlock & nomor HP di log ditutup), LULUS; 626 tes. Evidence Collector terputus batas → menyusul. Baru W-01–W-07.
- 🔴 **CI gitleaks merah di semua PR**: commit lama di branch `task/T-016-otp-login` memuat token palsu tes; CI memindai semua branch. Force-push/hapus branch ditolak pengaman sesi → **mohon hapus branch `task/T-016-otp-login` di GitHub**, lalu jalankan ulang CI.
- Butuh manusia: hapus branch di atas; merge #36 → #39, lalu #37, #38, #40, #41; kunci sandbox Xendit (X-01); N-03.
- Siap berikutnya: T-030 (setelah #39), T-022, T-017.

**Update 27 Nov malam WIB (lanjutan, mode kebut):**
- **T-010 notifikasi WA & job → PR #38**: Automation Governance Architect + Code Reviewer 3 putaran, LULUS (temuan berat: OTP lewat outbox → kini sinkron, kode hanya di memori). Baru N-01–N-13; **N-03 wajib dikonfirmasi sebelum production**.
- **T-029 Xendit QRIS/VA → PR #39** (merge **setelah #36**; migrasi 0008 di atas 0007): Payments Engineer + Code Reviewer + Security Auditor (HIGH CWE-345 respons Xendit tanpa validasi → ditutup) + Evidence Collector (9/9 LULUS; QR di-decode). 627 tes. **Belum diuji ke Xendit nyata** (X-01). Baru X-01–X-06.
- PR #36 (T-021) konflik dengan main → sudah di-merge main, bersih.
- Butuh manusia: merge berurutan **#36 → #39**; review #37, #38; Joseph: kunci sandbox Xendit untuk verifikasi X-01.
- Siap berikutnya: T-016, T-030 (setelah #39), T-049.

**Update 27 Nov sore WIB (lanjutan, mode kebut):**
- Di-merge manusia: #32 (T-015b), #34 (T-006), #35 (T-036).
- **T-021 ledger saldo → PR #36**: Payments Engineer + Code Reviewer 2 putaran + Security Auditor 2 audit (probe paralel PG16), LULUS. Migrasi 0007. Breaking: sumber kredit wajib invoiceId; debitCheckout mengisi invoice. BAYAR_TERLAMBAT menunggu T-030. Baru L-01–L-05 (L-05 wajib diisi sebelum rute koreksi admin).
- **T-026 UI katalog → PR #37**: Frontend + Code Reviewer 2 putaran, LULUS; cek visual Playwright. Utang: batch detail keranjang → T-022. Baru C-01–C-04.
- Butuh manusia: review & merge #36, #37. Keputusan di issue tidak mendesak.
- Siap berikutnya: T-010, T-029, T-049.

**Update 27 Nov siang WIB (lanjutan sesi Build, mode kebut):**
- Di-merge manusia: #28 (keputusan.md §15), #29 (T-005), #30 (T-008), #31 (gitlink), #33 (T-019). #32 (T-015b) terbuka, CI hijau.
- **T-006 ongkir & slot → PR #34**: Operations Manager + Code Reviewer 3 putaran, LULUS. Baru O-01–O-13.
- **T-036 panel admin dasar → PR #35**: Code Reviewer + Security Auditor (2 audit, lockout paralel S1 ditutup & dibuktikan) + Evidence Collector (putaran 1 GAGAL: login macet & keluar tidak berfungsi → diperbaiki; putaran 2 LULUS semua skenario). 476 tes. Putaran ke-3 dipakai (batas CLAUDE.md 3; batas prompt terjadwal 2). Baru A-01–A-05.
- Butuh manusia: review & merge #32, #34, #35 (#35 sebaiknya setelah #32); jawab keputusan di issue #5/#6/#7 — tidak ada yang mendesak (semua punya default).
- Siap berikutnya: T-021 ledger saldo, T-029 Xendit sandbox, T-026 UI katalog, T-049; T-010 setelah #34.

**Update 27 Nov WIB (sesi Build 26–27 Nov; mode kebut atas arahan pemilik, terputus batas API semalam):**
- Langkah 0: dicatat dari issue — Randy: 5, F-10, F-13–F-19, F-21–F-25, F-27, F-28, P-17, P-18, P-24, K-45 (F-15 = "terbuka", jawaban terakhir 25 Nov); Joseph: K-43; Efan: K-46. K-44 dialihkan ke Randy (Efan "ikut jawaban Randy", Randy belum menjawab). PR gabungan keputusan.md §15 → **#28**.
- **T-005 flow pembayaran → PR #29**: Workflow Architect + Code Reviewer (sudut keamanan) 2 putaran, LULUS. Baru K-47–K-60.
- **T-008 komponen UI → PR #30**: UI Designer + Code Reviewer 2 putaran, LULUS. Baru U-01–U-09.
- **T-015b sinkron zona → PR #32**: Backend Architect + Code Reviewer, LULUS; 316 tes (PG16). Baru Z-01–Z-03.
- **T-019 GudangApiInventory → PR #33**: Backend Architect + Code Reviewer/keamanan 3 putaran, LULUS; 374 tes (PG16). Baru IG-01–IG-08.
- Insiden: commit `3fc4a16` di main tak sengaja memuat 2 gitlink worktree agen → perbaikan lewat **PR #31** (mohon merge segera).
- Batas 3 PR/sesi dilampaui atas arahan pemilik ("kebut sampai limit"); tetap satu task = satu PR, tanpa merge.
- Butuh manusia: review & merge #28–#33 (urutan disarankan: #31, #28, #29, #30, #32, #33); jawab keputusan baru di issue #5/#6/#7 (semua punya default, tidak mendesak).
- Siap berikutnya: T-006, T-010 (non-kode), T-036, T-049; T-021/T-029 setelah #29; T-026 setelah #30.

**Update 24 Nov 08.00 WIB:** PR #25 (T-013b skema lanjutan) di-merge → T-013 selesai. Tidak ada PR terbuka. Siap berikutnya: T-015b, T-016, T-036, T-049; T-021/T-029 setelah T-005 (non-kode). Butuh manusia: jawab K-43–K-46 (K-46 PPN mendesak).

**Update 24 Nov 08.00 WIB:** PR #26 (T-025 API katalog) di-merge → done. Konflik `packages/db/src/index.ts` di PR #25 (T-013b) diselesaikan dengan merge main (281 tes lulus dengan PostgreSQL 16); #25 menunggu CI & review.

**Update 24 Nov 07.50 WIB:** PR #27 (T-048 selaraskan ADR) di-merge → done. #25 (T-013b) dan #26 (T-025) masih menunggu review; keduanya bersih terhadap main, tetapi saling konflik di `packages/db/src/index.ts` setelah salah satu di-merge (perlu merge main ke PR kedua).

**Update 22 Nov WIB (sesi Build 19 Nov, mode hemat — terputus batas API 19–22 Nov, dilanjutkan 22 Nov):**
- Langkah 0: 5 jawaban dicatat (H12, K-39, K-40 → K-30, K-41, K-42) → keputusan-terbuka.md (`56661be`), tabel issue #5/#6/#7 diperbarui, "Dicatat" dibalas. Pemindahan ke keputusan.md menunggu PR gabungan berikutnya (batas 3 PR sesi ini terpakai).
- **T-013b → PR #25**: 34 tabel + trigger invarian (ledger, four-eyes, K-22, F-07, status akhir). Code Reviewer 2 putaran + Security Auditor + Evidence Collector LULUS; 242 tes lulus dengan PostgreSQL 16.
- **T-025 → PR #26**: API katalog. Code Reviewer, Security Auditor, Evidence Collector (server nyata + curl) LULUS; 235 tes.
- **T-048 → PR #27**: ADR-0001 diselaraskan. Code Reviewer 3 putaran, temuan ditangani.
- Keputusan baru: **K-43** (Joseph), **K-44**, **K-46** 🔴 (Efan: PPN kosong → produk kena PPN belum tayang), **K-45** (Randy). Task baru: T-049.
- Blocked: T-045 (K-19); kini juga wajib memuat peran DB & SECURITY DEFINER dari T-013b sebelum production.
- Butuh manusia: review & merge #25, #26, #27 (Joseph); jawab K-43–K-46. Siap berikutnya: T-015b, T-016, T-036, T-049; T-021 setelah T-005.

**Update 19 Nov 13.30 WIB:** PR #23 (T-018 InventorySource) di-merge → done. Fase 1: 14/49 (±29%). Tidak ada PR terbuka. Siap berikutnya: T-013b, T-015b, T-019, T-021, T-025.

**Update 19 Nov 13.25 WIB:** PR #24 (T-020 engine harga) di-merge → done. Fase 1: 13/49 (±27%). PR #23 (T-018): konflik `packages/domain/src/index.ts` diselesaikan dengan merge main (165 tes lulus), menunggu CI & merge.

**Update 19 Nov 13.25 WIB:** PR #24 (T-020 engine harga) di-merge → done. Fase 1: 13/49 (±27%). PR #23 (T-018) CI hijau, tanpa konflik, menunggu merge.

**Update 19 Nov WIB (sesi Build, mode hemat):**
- Langkah 0: **33 jawaban 16–19 Nov** dicatat dari issue #5/#6/#7 → keputusan-terbuka.md (`054b868`), tabel issue diperbarui, "Dicatat" dibalas. PR gabungan **#22** (keputusan.md §14) sudah di-merge. Catatan: K-25 menggantikan K-10 (ongkir satu tagihan); H12 dialihkan ke Joseph.
- Keputusan baru: **K-39** (host tidak menekan "Terbitkan tagihan"), **K-40** (konflik K-30 vs F-07 soal batal setelah bayar) → issue #5; **K-41** (margin min 5% untuk harga dasar?), **K-42** (pagar dilanggar: tahan kedua harga?) → issue #6. Efan kini hanya punya K-41, K-42.
- **T-018 InventorySource → PR #23**: Code Reviewer 2 putaran LULUS; 88 tes + 31 skip (integrasi DB lulus lokal di PostgreSQL 16).
- **T-020 engine harga → PR #24**: Code Reviewer 2 putaran + Security Auditor (rescan) + Evidence Collector (13/13 skenario) LULUS; 124 tes. Default sementara K-41 (tidak), K-42 (tahan keduanya).
- PR #21 (T-015) sudah di-merge → done. Fase 1: 12/49 done (±24%) + 2 review.
- Blocked: T-045 (K-19: belum ada server, sementara preview di Claude).
- Butuh manusia: review & merge **#23**, **#24** (Joseph); jawab K-39, K-40 (Randy), K-41, K-42 (Efan), H12 (Joseph). Siap berikutnya: T-013b, T-015b, T-019, T-025, T-021.

**Update 18 Nov 18.30 WIB (sesi manual):** PR #19 (T-013a) di-merge 18 Nov 17.41. **T-015 zona + halaman Pilih Zona → PR #21** (74/74 tes, E2E manual 5 skenario lulus). Fase 1: 11/49 done (±22%) + 1 review. Butuh manusia: merge #21; Joseph mengisi `config/lokasi.json` (koordinat asli gudang & drop point). Siap berikutnya: T-018 InventorySource, T-020 engine harga, T-013b, T-015b.

**Update 17 Nov 13.30 WIB (sesi manual):** PR #18 (T-014) & Dependabot #12–#14 di-merge → T-014 done. T-013a dikerjakan dua sesi bersamaan: **#19** (sesi lain, 12.47) dan #20 (sesi manual). #19 lebih lengkap → dipakai; lockfile #19 diperbaiki, CI hijau, 56/56 tes lulus (27 integrasi PostgreSQL); #20 ditutup sebagai duplikat. Fase 1: 10/49 done (±20%). Butuh manusia: review & merge **#19**. Siap setelahnya: T-013b, T-015, T-018, T-020; non-kode T-005, T-006, T-008, T-048. Laporan: `laporan/2026-11-17-manual.md`.

**Update 17 Nov 12.30 WIB (sesi manual):** PR #15–#17 sudah di-merge 16 Nov → T-004, T-007, T-047 done (backlog diperbarui). **T-014 fondasi PWA → PR #18**: kerangka aplikasi, rute, navigasi bawah, design token, manifest + service worker; lint/typecheck/29 tes/build lulus, dicek visual terang & gelap. Siap berikutnya: T-013 (database), T-005, T-006, T-008, T-048. Butuh manusia: review & merge #18.

**Update 15 Nov WIB (sesi Build, mode hemat):**
- Langkah 0: tidak ada jawaban baru di issue #5–#7 (semua komentar manusia sudah "Dicatat"). PR #2, #3, #4, #9, #10 sudah di-merge 14 Nov malam → T-002, T-003, T-009 done.
- **T-047 → PR #15** (Workflow Architect): flow grup v0.6, engine harga v0.6, T-009 v0.3, ADR H9. Code Reviewer 3 putaran + Security Auditor LULUS. Default sementara bertanda: K-30 (batal sebelum cut-off), K-31 (tanpa COD di grup), P-19.
- **T-004 → PR #16** (Backend Architect): model data & ERD. Code Reviewer 3 putaran + Security Auditor LULUS (OTP, pencairan, four-eyes koreksi saldo).
- **T-007 → PR #17** (UX Architect): UX halaman + token CSS. Code Reviewer LULUS.
- Evidence Collector tidak dipakai: tiga task hanya dokumen, tanpa UI.
- Keputusan baru: **K-22–K-38** → keputusan-terbuka.md (`39eca45`) + tabel issue #5/#6/#7. Mendesak: K-22, K-30 (Randy); K-23, K-26, K-28 (Efan). Task baru: T-048 (sisa ADR: H6, H14, H5).
- Blocked: T-045 (K-19). Butuh manusia: review & merge #15, #16, #17; jawab K-11, K-20–K-38; K-19. Dependabot #12–#14 menunggu Joseph.

**Update 14 Nov 23.45 WIB:** PR #11 (T-045a hardening CI) **di-merge** manusia → T-045a done. Sisa T-045 tetap blocked (K-19).

**Update 14 Nov 22.30 WIB (sesi Build, mode hemat):**
- Langkah 0: **11 keputusan DIPUTUSKAN** dari issue #5/#6 (K-17, K-18, P-09, P-11, P-12, P-13, P-15, P-16, P-23, P-26, P-27) → keputusan-terbuka.md (`677d4f7`), tabel issue diperbarui, "Dicatat" dibalas; PR gabungan **#9** diberi §13 (`4676bea`).
- P-19, P-20, P-21 tidak dipahami Efan → ditulis ulang dengan contoh di issue #6. Baru: **K-20** (produk stok habis tampil/sembunyi — berdampak T-025), **K-21** (arti "diskon keseluruhan" — T-032).
- Tidak ada task dikerjakan / PR baru: semua todo tergantung merge PR #2/#3/#4/#9 atau T-047 (kini tinggal K-11 + merge #9). T-045 tetap blocked (K-19).
- Butuh manusia: merge **#11**; merge **#9** → jawab K-11 → T-047 → merge #3, #2, #4; squash merge #10; jawab K-19, K-20, K-21, P-19–P-21.

**Update 14 Nov 14.20 WIB (sesi Tindak Lanjut, mode hemat):**
- Tidak ada aktivitas manusia baru: 0 komentar baru di issue #5–#7 (terakhir 13 Nov), 0 review APPROVED/komentar perubahan di PR #2, #3, #4, #9, #10, #11. Tidak ada merge, tidak ada task baru dikerjakan.
- Blocked: T-045 (K-19). Antrean manusia tetap: merge **#11**; merge #9 → jawab K-11, K-17, K-18 → T-047 → merge #3, #2, #4; squash merge #10; jawab K-19.

**Update 14 Nov 12.35 WIB (sesi QA ringan + laporan harian, mode hemat):**
- Langkah 0: tidak ada jawaban baru di issue #5–#7 sejak 13 Nov 14.20.
- QA ringan: 6 PR terbuka (#2, #3, #4, #9, #10, #11) semuanya sudah punya komentar review, tidak ada commit baru sejak QA 09.15 → tidak ada review baru.
- Laporan: `laporan/2026-11-14.md`. Fase 1: 2/48 (4%). Blocked: T-045 (K-19).
- Butuh manusia: merge **#11** (Joseph); merge #9 → jawab K-11, K-17, K-18 → T-047 → merge #3, #2, #4; squash merge #10; jawab K-19.

**Update 14 Nov 09.20 WIB (sesi QA & perbaikan otomatis, jadwal 09.13, tepat waktu):**
- Cakupan: 6 PR terbuka (#2, #3, #4, #9, #10, #11). Commit baru sejak QA 13 Nov hanya di **#11** (baru) dan **#9** (`2dcddcb`). Tidak ada review/approve manusia baru.
- **PR #11 (T-045a): LULUS setelah 1 putaran** (`4e3508d`: komentar 3 job paralel, label `pnpm/action-setup` `# v5.0.0` agar Dependabot tidak buka PR bump palsu, catatan `--audit-level`). Tes lokal lint/format/typecheck/test 12/12/audit lulus; CI hijau di `4e3508d`; SHA action diverifikasi ke tag upstream. Code Reviewer + AI-Generated Code Security Auditor LULUS. API Tester / Test Automation Engineer tidak dijalankan (hanya config CI). Sisa → T-045: pin image gitleaks per digest, hash `packageManager`, audit terjadwal, `cancel-in-progress` di main, `groups` Dependabot.
- **PR #9: BUTUH KEPUTUSAN MANUSIA** — delta §12 setia pada keputusan-terbuka.md; catatan K-14 (drop point tak lagi beri selisih harga), K-12 vs F-29, K-15 vs F-08.
- **PR #2, #3:** tidak berubah, tetap PERLU PERBAIKAN lewat T-047 (+K-12, K-14, K-15, G-07). **PR #4:** LULUS, cek K-15 (snapshot). **PR #10:** LULUS, wajib squash merge.
- Pindai rahasia 6 branch: bersih. Blocked baru: tidak ada.
- Butuh manusia: review & merge **#11** (Joseph); merge **#9** → jawab K-11, K-17, K-18, K-19 → T-047 → merge #3, #2, #4; squash merge **#10**.

**Update 14 Nov 02.15 WIB (sesi Build terjadwal, mode hemat):**
- Langkah 0: tidak ada jawaban baru di issue #5–#7 sejak 13 Nov 14.20. Tidak ada PR yang di-merge sejak itu.
- **T-045a → review (PR #11):** pin GitHub Actions per SHA, job `pnpm audit --prod --audit-level=high`, Dependabot (github-actions). DevOps Automator + Code Reviewer LULUS (1 minor diperbaiki `a85b5a3`); lint/format/test 12/12, actionlint bersih. CI di PR menunggu jalan.
- **T-045 sisa: blocked** — server staging & secret belum ada (baru: **K-19**, issue #7); image container tidak bisa ditarik di lingkungan agen (registry diblokir proxy), jadi Dockerfile/deploy belum bisa diuji di sini.
- Task lain tidak siap: tergantung merge PR #2/#3/#4/#9 atau T-047.
- Butuh manusia: merge **#9** → jawab K-11, K-17, K-18 → T-047 di #2/#3 → merge #3, #2, #4; squash merge #10; review **#11**; jawab **K-19** (Joseph).

**Update 13 Nov 14.20 WIB (sesi Tindak Lanjut, mode hemat):**
- Langkah 0: **6 keputusan DIPUTUSKAN** dari issue #5 (G-07, K-12, K-13, K-14) & #6 (K-14, K-15, K-16) → keputusan-terbuka.md (`2c1bb36`), tabel issue diperbarui, "Dicatat" dibalas. PR gabungan **#9** diperbarui (§12 tambahan, `2dcddcb`).
- Baru: **K-17** (syarat 3 akun bila host bayar, sisa G-07b), **K-18** (harga grup < Rp100.000, sisa K-14).
- Merge: tidak ada — 0 review APPROVED di PR #2, #3, #4, #9, #10. Tidak ada komentar perubahan baru dari manusia di PR.
- Catatan: K-14 menjadikan harga grup individu = Mitra Grosir (pagar ≥ tetap terpenuhi, tanpa selisih untuk drop point); K-15 menggantikan F-08.
- Blocked: tidak ada. Butuh manusia: approve & merge **#9** → jawab K-11, K-17, K-18 → T-047 di #2/#3 → merge #3, #2, #4; squash merge **#10**.

**Update 13 Nov 12.35 WIB (sesi QA ringan + laporan harian, mode hemat):**
- Langkah 0: tidak ada jawaban baru di issue #5–#7 sejak sesi Build 12.20.
- QA ringan: 5 PR terbuka (#2, #3, #4, #9, #10) semuanya sudah punya komentar review → tidak ada review baru. Cek cepat §12 PR #9 (`78d16eb`): setia pada jawaban issue; K-14 tetap risiko pagar harga.
- Laporan: `laporan/2026-11-13.md`. Fase 1: 2/47 (4%). Blocked: tidak ada.
- Butuh manusia: merge #9 → jawab G-07, K-11–K-16 → T-047 → merge #3, #2, #4; squash merge #10.

**Update 13 Nov 12.20 WIB (sesi Build terjadwal, mode hemat):**
- Langkah 0: **16 keputusan DIPUTUSKAN** dari issue #5 (G-06, K-07), #6 (F-30, G-04, G-06, K-01–K-03, K-05–K-10, P-06–P-08), #7 (K-01, K-03) → keputusan-terbuka.md (`53e6abd`), tabel issue diperbarui, "Dicatat" dibalas. Masuk PR gabungan **#9** sebagai §12 (`78d16eb`).
- Keputusan baru: **K-14** (arti "harga termurah" K-09 vs pagar Mitra Grosir), **K-15** (F-08 vs P-08: kapan snapshot), **K-16** (basis "5% margin" P-07) → issue #5/#6. G-07, K-12, K-13 kini juga di tabel issue #5. Issue #7 (Joseph) kosong.
- Catatan: G-06(d) "poin bisa dicairkan" → H5 (tinjauan hukum uang elektronik BI) tetap disarankan sebelum fitur pencairan.
- Tidak ada task dikerjakan, tidak ada PR baru: semua task todo tergantung PR #2/#3/#4 (belum di-merge) atau T-047 (menunggu merge #9 + K-11–K-16, G-07). Tidak ada yang blocked teknis.
- Butuh manusia: merge **#9** → jawab K-11–K-16, G-07 → T-047 di #2/#3 → merge #3, #2, #4; squash merge **#10**.

**Update 13 Nov 09.20 WIB (sesi QA & perbaikan otomatis, jadwal 09.13, tepat waktu):**
- Cakupan: 5 PR terbuka (#2, #3, #4, #9, #10). Sejak QA 12 Nov hanya #9 yang punya commit baru (`18212af`, `a6b5062`); #10 perlu diselaraskan dengan G-01/G-03 yang baru diputuskan. Tidak ada review/approve manusia baru.
- Reviewer: Code Reviewer (#9 delta, #10 dua putaran) + AI-Generated Code Security Auditor (semua branch). API Tester / Test Automation Engineer tidak dijalankan: semua PR hanya dokumen. Tes di `main`: 12/12 lulus. Pindai rahasia semua branch: bersih.
- **PR #10: LULUS setelah 2 putaran** (`34354a7`, `eedd4f6`): G-01 DIPUTUSKAN, G-03 loyalty point, peringatan F-29, catatan harga dikunci saat cut-off, pesan bagikan tanpa harga/“makin banyak orang makin murah”, rujukan K-09/G-07. Wajib squash merge (blob lama di `930d8f8`).
- **PR #9: BUTUH KEPUTUSAN MANUSIA** (tidak diubah agen): G-03 “loyalty point” vs §9/CLAUDE.md “saldo” (K-13), inti G-03 cara bayar belum dipilih (G-07), F-29 rawan griefing (K-12), TOTP H9 tafsiran agen, G-01 vs pembuka CLAUDE.md.
- **PR #2, #3:** tidak berubah, tetap PERLU PERBAIKAN lewat T-047 (cakupan + G-01/G-03/F-29). **PR #4:** tetap LULUS, G-01 tidak mengubah kontrak.
- Keputusan baru di keputusan-terbuka.md: **G-07, K-12, K-13**.
- Blocked: tidak ada.
- Butuh manusia: merge **#9** (atau edit butirnya) → jawab G-06, G-07, K-12, K-13, K-01, K-07–K-11, F-30 → T-047 di #2/#3 → merge #3, #2, #4; squash merge **#10** (Randy).

**Update 13 Nov 02.20 WIB (sesi Build terjadwal, mode hemat):**
- Langkah 0: **G-01** (grup per keranjang, campur produk) & **G-03** (selisih/refund → loyalty point senilai Rupiah, bisa dikombinasikan di checkout) DIPUTUSKAN dari issue #5 → keputusan-terbuka.md, PR #9 (`a6b5062`), tabel issue diperbarui, "Dicatat" dibalas.
- Keputusan baru: **G-06** (rincian loyalty point: sama dengan saldo ledger? akun penerima saat host bayar? masa berlaku? pencairan?). K-01–K-11 yang terbuka kini juga ada di tabel issue #5/#6/#7 dengan rekomendasi.
- Tidak ada task dikerjakan, tidak ada PR baru: semua task todo tergantung PR #2/#3/#4 (belum di-merge) atau T-047 (menunggu #9 + K-01, K-07–K-11, G-06). Tidak ada yang blocked teknis.
- Butuh manusia: merge **#9** → jawab K-01, K-07–K-11, G-06, F-30 → T-047 di #2/#3 → merge #3, #2, #4. Tanpa itu sesi Build berikutnya juga kosong.

**Update 12 Nov malam (sesi chat, lanjutan QA):** pemilik menjawab 3 butir — (1) tim memakai satu akun GitHub bersama, jawaban di issue sah; (2) **K-07/F-29**: belum lunas → **seluruh grup** dibatalkan; (3) **K-04/H9**: admin tidak hanya OTP WA → **TOTP wajib**. Dicatat di PR #9 (`18212af`, termasuk baris "H-terbuka" yang usang) dan keputusan-terbuka.md. Dampak: T-047 ikut menyelaraskan ADR §4.1/§9 (H9 TOTP) dan flow T-002 (pembatalan seluruh grup). Masih terbuka: K-01–K-03, K-05, K-06, K-07 (titik mulai 60 menit), K-08–K-11.

**Update 12 Nov 18.15 WIB (sesi QA & perbaikan otomatis — jadwal 09.13, berjalan terlambat mulai 17.49 WIB):**
- Catatan jadwal: sesi ini seharusnya selesai sebelum 12.30 WIB tetapi baru terpicu 17.49 (bersamaan dengan sesi Tindak Lanjut & QA ringan). Tidak jatuh di jam cek manusia 13–14; dikerjakan penuh, tanpa merge.
- Reviewer: Code Reviewer, AI-Generated Code Security Auditor (semua PR), API Tester (PR #8, server dijalankan sungguhan).
- **PR #8 (T-012): LULUS** setelah 1 putaran perbaikan (`180dcbe`): redaksi log kini teruji (sebelumnya hanya kebetulan bersih), listen gagal → log fatal + exit 1, `PORT=` kosong → default, eslint batas modul mencakup `.tsx`, sourcemap `hidden`; tes 12/12, CI hijau termasuk gitleaks. **Di-merge manusia 17.59 WIB → T-012 done.** Sisa minor: pin action per SHA (T-045), helmet/trustProxy sebelum rute publik, branch protection (H7).
- **PR #4 (T-009): LULUS** setelah 2 putaran (`a53ae72`, `0b74ce5`, spec v0.2): sinkron H14/P-10/F-08/F-20/P-03/P-25, keamanan koneksi Gudang (https, token di header, tanpa redirect, batas ukuran), modal tidak valid → tidak tayang, modal pecahan tidak dibulatkan (K-01). Merge setelah PR #9. Klaim QA ringan "branch menimpa project-specs" dikoreksi: diff PR hanya 1 file.
- **PR #10 (referensi UI): LULUS review agen, butuh keputusan G-01/G-03** (`8132724`): nama akun, nama kontak & link undangan Grab ditutup di 3 screenshot (pakai squash merge — blob lama masih di commit `930d8f8`); butir yang belum diputuskan ditandai menunggu G-03/P-17/P-28 atau "tafsiran agen". PR tanpa ID task.
- **PR #9 (keputusan.md): BUTUH KEPUTUSAN MANUSIA** — tidak diubah agen. 12 catatan di komentar PR (baris 58 usang, #4 ongkir vs rumus, G-05 "per pesanan", F-29, P-05, P-03/P-01, H6, F-20, F-02, H9, verifikasi pemilik). Dicatat sebagai **K-01–K-11** di keputusan-terbuka.md.
- **PR #2, #3:** isi tidak berubah sejak lulus QA 11 Nov; perlu sinkron keputusan 12 Nov lewat **T-047** setelah #9 di-merge (komentar ditulis).
- Blocked: tidak ada. Pindai rahasia: bersih (regex di semua PR; gitleaks CI di PR #8).
- Butuh manusia: review/approve **#9** (tiap pemilik konfirmasi butirnya) → #4 → T-047 di #3/#2; jawab K-01, K-07–K-11, G-01, G-03, F-30; tinjau K-04 (H9); #10 squash merge setelah G-01/G-03.

**Update 12 Nov (malam, sesi chat):** PR #8 (T-012 scaffold + CI) **di-merge** atas persetujuan Joseph, commit `f30d5f5`. Fase 1: 2/47 task selesai. T-013 & T-014 kini hanya menunggu T-004 / T-007.

**Update 12 Nov 17.50 WIB (sesi QA ringan + laporan):**
- Langkah 0: F-29 & G-05 (sudah di file) kini dibalas "Dicatat" di issue #5; tabel #5/#6 diperbarui (F-29 dihapus; G-01, G-02, G-03 ditambah ke #5; G-03, G-04 ditambah ke #6).
- QA ringan: #8 LULUS (tes 10/10, lint, typecheck), #9 LULUS (minor), #4 PERLU PERBAIKAN (default H14, modal integer vs H6, file project-specs lama di branch), #10 BUTUH KEPUTUSAN (G-01, G-03).
- Laporan: `laporan/2026-11-12.md`.
- Butuh manusia: setujui #8, #9; jawab G-01, G-03, F-30.

**Update 12 Nov 17.50 WIB (sesi Tindak Lanjut, mode hemat):**
- Langkah 0: F-29 & G-05 sudah dicatat sesi paralel (commit `b9db3cb`, PR #9 diperbarui `5c5d274`, balasan "Dicatat" di issue #5). Tidak ada jawaban baru lain.
- Tidak ada PR yang di-approve manusia (#2, #3, #4, #8, #9, #10: 0 review) dan tidak ada komentar perubahan di PR → tidak ada merge/perbaikan.
- T-047: dependensi F-29 terjawab; bagian keranjang/cara bayar tetap menunggu G-01 (konfirmasi) & G-03.
- Catatan: komentar manusia & agen memakai akun GitHub yang sama; GitHub tidak mengizinkan approve PR milik sendiri → perlu akun reviewer lain untuk Joseph/Efan/Randy agar langkah merge bisa jalan.
- Butuh manusia: approve PR #9 → #3 → #2 → #4 → #8; jawab G-01 (konfirmasi), G-03, G-04, F-30.

**Update 12 Nov 17.35 WIB (sesi Build terjadwal, mode hemat):**
- Langkah 0: **32 keputusan DIPUTUSKAN** dari issue #5 (F-02, F-26, P-28), #6 (1, F-01, F-06, P-04, P-05, P-22, 4, H6, F-04, F-08, F-09, F-12, F-20, P-01, P-02, P-03), #7 (3, 6, H2, H9, H14, P-10, H3, H4, H7, H8, H15, F-11, P-25). Dicatat di keputusan-terbuka.md, tabel issue diperbarui, komentar "Dicatat" dibalas. PR gabungan keputusan.md: **#9**.
- Keputusan baru: **F-29** (F-01 lunas di awal vs P-04 ikut tanpa bayar) & **F-30** (minimum Rp100.000 per akun/grup) → issue #5/#6.
- Tidak ada task kode/non-kode baru dikerjakan: semua task todo tergantung PR #2/#3/#4/#8 yang belum di-merge.
- Ditambahkan **T-047**: sinkronkan PR #2/#3 (+ADR H9) dengan keputusan 12 Nov — beberapa jawaban (H6, P-03, P-05, H9, H14) mengubah isi spesifikasi, jadi sebaiknya PR #2/#3 diperbarui sebelum di-merge.
- Butuh manusia: merge PR #9 (keputusan), lalu #3 → #2 → #4 → #8; jawab F-29, F-30.

**Update 12 Nov (sesi Build terjadwal, mode hemat):**
- Langkah 0: belum ada komentar jawaban di issue #5/#6/#7 → tidak ada keputusan baru dicatat.
- **T-012 → review (PR #8):** scaffold monorepo pnpm (api/worker/web + domain/shared/db/adapters), batas modul ESLint teruji, CI (lint, format, typecheck, test, build, gitleaks). Semua lulus lokal; Code Reviewer LULUS (minor ditunda ke T-013/T-014/T-045). CI GitHub Actions di PR #8 HIJAU (lint/typecheck/test/build + gitleaks).
- Hanya T-012 yang siap dikerjakan; task lain menunggu merge PR #2/#3 (T-004–T-007) atau #4 (T-018).
- **Koreksi:** pemasangan paket npm KINI BERHASIL (registry lewat proxy). nodejs.org & API GitHub via `gh` masih ditolak.
- Keputusan baru: **H15** (Joseph) versi Node 22 vs Active LTS — ditambahkan ke issue #7 & keputusan-terbuka.md.
- Butuh manusia: setujui/merge PR #2, #3, #4, #8 (urutan #3 → #2 → #4 → #8 bebas, tidak saling konflik kode).

**Update 12 Nov 16.30 WIB (sesi manual):** sesi terjadwal 12 Nov tidak menghasilkan apa pun karena kuota habis. T-009 dikerjakan manual → PR #4. Keputusan kini bisa dijawab kapan saja lewat issue berlabel `keputusan`: #5 (Randy), #6 (Efan), #7 (Joseph). Jawaban di komentar issue = DIPUTUSKAN. Task kode (T-012 dst.) terhambat: lingkungan agen tidak bisa memasang paket npm (akses jaringan untuk package manager mati).

Terakhir diperbarui: Rabu 11 Nov 2026 14.08 WIB (merge PR #1 atas persetujuan manusia). Sebelumnya: sesi Laporan 12.31 WIB. Sebelumnya: sesi QA & perbaikan otomatis (09.13–09.35 WIB).

## Selesai
- **T-012 done:** PR #8 di-merge 12 Nov (disetujui Joseph).
- **T-001 done:** H1 (stack TypeScript, sesuai rekomendasi) & H10 disetujui; PR #1 di-merge 11 Nov 14.08 WIB (`keputusan.md` #10). Fase 1: 1/46 task selesai.
- Backlog Fase 1 dipecah menjadi 46 task (Senior PM, 10 Nov).
- T-001, T-002, T-003 dikerjakan agen (sesi Build A 11 Nov).
- **Sesi QA 11 Nov 09.13:** ketiga PR direview ulang secara independen oleh Code Reviewer dan AI-Generated Code Security Auditor, diperbaiki langsung di branch PR (maks. 3 putaran), dan **lulus review agen**. Ringkasan sudah ditulis sebagai komentar di tiap PR.
  - Tes otomatis: belum ada (repo belum punya kode). API Tester / Test Automation Engineer tidak dijalankan karena PR hanya berisi dokumen.
  - Pindai rahasia di isi PR & riwayat commit: bersih.

## Sedang jalan (PR terbuka, menunggu persetujuan & merge oleh manusia)
| Task | PR | Versi | Hasil QA 11 Nov | Temuan utama yang diperbaiki |
|---|---|---|---|---|
| ~~T-001 ADR tech stack~~ (di-merge 11 Nov) | #1 `task/T-001-adr-tech-stack` @ `e716192` | v0.5 | LULUS (2 putaran) | Webhook Xendit GET pakai ID invoice dari DB; aturan OTP lengkap; IDOR `akun_id` dari sesi; rotasi sesi; label default sementara H14/F-11/H6; peta kunci batal multi-grup; izin `harga.ubah` |
| T-002 Peta flow group order | #2 `task/T-002-flow-group-order` @ `a5ec5fa` | v0.5 | LULUS (3 putaran) | BLOCKER keamanan IDOR di `POST ikut`; grup bisa macet di CUT_OFF (G9 vs G10); COD diperlakukan seolah sudah bayar; batal saat MENUNGGU_BAYAR = seluruh pesanan (P6/G15); TC-GO-68–76 |
| T-003 Spesifikasi engine harga | #3 `task/T-003-spec-engine-harga` @ `63cc72d` | v0.5 | LULUS (3 putaran), butuh keputusan P-22/P-28 | BLOCKER pagar harga: mode `PER_TIER` melanggar CLAUDE.md → pagar KETAT wajib; default P-28 = harga Mitra hanya di checkout; izin `harga.ubah`; reservasi kuota diskon; netralisasi CSV |

Catatan: ketiga PR saling merujuk → merge bersama (urutan #1, #3, #2 atau sekaligus).
Catatan repo: GitHub melaporkan repo pindah ke `nirmalaniskalanalakamoirai-ai/Nekat-App`; push & komentar tetap berhasil lewat redirect.

## Blocked
- Tidak ada task blocked.
- Tidak lagi: ADR T-001 sudah di-merge, task kode yang hanya tergantung T-001 (mis. T-012) kini bisa jalan.

## Butuh keputusan manusia
Daftar lengkap di `keputusan-terbuka.md`. Paling mendesak:
1. ~~H10 / H1~~ — DIPUTUSKAN 11 Nov, PR #1 di-merge.
2. **F-01 / P-04** — harga apa yang dibayar di muka saat ikut grup.
3. **F-02** — grup gagal (<3 akun): lanjut harga satuan atau refund.
4. **P-22 (Efan)** — pagar KETAT kini wajib; tinggal pilih apakah ditambah pemeriksaan per tier.
5. **P-28 (Randy + Efan, baru)** — info harga Mitra drop point di halaman detail (default sementara: hanya di checkout).
6. **F-06 / F-26** — auditor menandai risiko penimbunan reservasi bila batas reservasi & TTL invoice kosong.
7. **P-05** — syarat harga Mitra di drop point; WAJIB sebelum pilot. **H2** — gateway WhatsApp. **H9** — TOTP admin (rekomendasi: wajib).
8. Butir baru sesi QA: **F-28** (barang tidak diambil di drop point), **P-28**; teks **P-22** diperbarui.

## Berikutnya
- Laporan 11 Nov sudah dibuat: `laporan/2026-11-11.md` (3 PR menunggu persetujuan, 8 keputusan mendesak). Status PR tidak berubah sejak sesi QA; belum ada review manusia.
- 14.17 Tindak lanjut: merge PR yang disetujui (#1 → #3 → #2) dan catat keputusan.
- Kini bisa jalan (tergantung T-001 saja): T-009, T-012. Setelah merge PR #2–#3: T-004, T-005, T-006, T-007.
