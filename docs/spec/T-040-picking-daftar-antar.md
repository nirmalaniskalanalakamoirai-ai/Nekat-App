# T-040 — Job pasca cut-off: daftar picking & daftar antar

| Atribut | Nilai |
|---|---|
| Task | T-040, branch `task/T-040-picking-daftar-antar` (#58 T-039 sudah di-merge; branch sudah memuat `origin/main`) |
| Penyusun | Automation Governance Architect (squad Build & QA, pemilik: Joseph) |
| Status | Draf, menunggu review |
| Sumber wajib | `keputusan.md` §8, H13, F-13, F-21, F-28, P-19; `keputusan-terbuka.md` O-*, CO-06/07, AG-05/AG-11, ONG-*, SP-*; `docs/flow/group-order.md` §3 (G12, G13), §4 (A12); `docs/flow/ongkir-slot.md` §4.3, §8, §9 (CG-12–CG-14), §10.3; `docs/spec/T-009-kontrak-inventory-source.md` §2, §4, §5, §12; T-010 §2.1, §4 (J-06, J-08, J-10), §4.3; T-023; T-031; T-035; T-039 |
| Keputusan baru | PK-01–PK-14 di `project-specs/keputusan-terbuka.md` |
| Migrasi | `0017_pengiriman_t040.sql` (expand-only; `when` 1796700000000; T-037 memakai 0018) |

Tidak ada angka bisnis (kapasitas armada, jam siap picking, tarif) di kode atau seed. Tidak ada aturan uang baru: pengiriman tidak menyentuh ledger.

## 1. Penilaian otomasi (Automation Governance)

| Dimensi | Penilaian |
|---|---|
| Hemat waktu | Tinggi & berulang: setiap slot butuh daftar picking, penugasan armada, dan status per paket |
| Kritis data | Tinggi: status pesanan pembeli, data pribadi penerima (alamat/HP), permintaan ke Gudang |
| Ketergantungan luar | 1 (Gudang via `InventorySource`, kontrak T-009 dengan idempotensi & retry); WA lewat outbox T-035 |
| Skala 1×→100× | Idempoten per grup (outbox unik + klaim lease) dan per slot (advisory lock + versi); batas per putaran |

**Verdict: PARTIAL AUTOMATION ONLY.** Otomatis: permintaan picking, transisi G12, penyusunan daftar antar usulan, alert. **Checkpoint manusia wajib**: status kirim (admin, alasan wajib), pembagian daftar berkontak ke kurir (O-12/H13), penanganan picking GAGAL (antrean tinjauan). Semua job di `apps/worker` (bukan n8n; H4: n8n tanpa PII).

## 2. Alur

```
J-05 cut-off (T-023) ── grup HARGA_TERKUNCI + outbox picking:{grup}:v1 (tanpa PII)
        │
J-06 inventori-kirim-picking (T-019, tiap menit) ── InventorySource.kirimPermintaanPicking
        │   LocalInventory: daftar picking internal (idempotensi_inventori)
        │   GudangApiInventory: POST v1/picking + Idempotency-Key
        ├─ DITERIMA/DUPLIKAT → SATU transaksi: kunci grup → outbox TERKIRIM → G12:
        │     peserta TERKUNCI→DIPROSES, paket DIKEMAS per peserta, grup→DIPROSES (T-040)
        ├─ 5xx/429/timeout → retry 30 dtk×2^(n−1) (maks 30 mnt) s.d. 6 jam → GAGAL + tinjauan PICKING_GAGAL
        └─ DITOLAK / DATA_TIDAK_VALID / KONFLIK → GAGAL tanpa retry + tinjauan
pengiriman-alert-picking (tiap menit) ── PICKING_BELUM_TERKIRIM (GAGAL; atau MENUNGGU melewati waktu siap picking)
pengiriman-daftar-antar (tiap menit, J-08) ── slot DITUTUP + paket baru → daftar_antar versi n+1 (tanpa PII) + alert DAFTAR_ANTAR_SIAP
Panel admin ── lihat/unduh/cetak picking & antar; ubah status paket → WA-12/13/13c/14, G13 grup SELESAI
```

Kegagalan Gudang **tidak** membuat grup DITAHAN: kontrak T-009 §5 menetapkan DITAHAN hanya untuk `konfirmasiStok` saat cut-off; picking yang gagal → `GAGAL` + antrean `PICKING_GAGAL` + alert, grup tetap HARGA_TERKUNCI sampai admin menindaklanjuti.

## 3. G12: picking diterima → DIPROSES (PK-01)

`buatRepoOutboxPicking.tandaiTerkirim` (repo T-019) kini, dalam satu transaksi:
1. baca `outbox.grup_id`, kunci `grup` **FOR UPDATE** (urutan kunci grup → anak, sama dengan cut-off/F-21);
2. tandai outbox TERKIRIM hanya bila klaim masih dipegang (`status = MENUNGGU` ∧ `percobaan` sama);
3. `terapkanPickingDiterima`: bila grup HARGA_TERKUNCI → paket per peserta TERKUNCI (urut bergabung, `ON CONFLICT (peserta_id) DO NOTHING`), peserta → DIPROSES, grup → DIPROSES (update bersyarat), `log_audit GRUP_DIPROSES`. Status lain → hanya `PICKING_DITERIMA_TANPA_PERUBAHAN`.

Akibatnya konsumen paralel / lease yang habis tidak bisa menggandakan transisi atau paket (dites ×8 paralel dan skenario dua pemegang: Gudang menerima DITERIMA + DUPLIKAT, hanya satu penanda menang).

Berat paket = Σ `qty_teralokasi × satuan_jual.berat_gram` baris BARANG aktif; `berat_tidak_lengkap` bila ada berat 0 (CG-08).

## 4. Status kirim (PK-02, A12)

| Cara kirim | Transisi | WA (katalog T-035) | Peserta |
|---|---|---|---|
| ANTAR_RUMAH | DIKEMAS → DIKIRIM | WA-12 `pesanan_diantar` (kedaluwarsa akhir slot) | DIPROSES → DIKIRIM |
| | DIKIRIM → DITERIMA | WA-14 `pesanan_diterima` | → DITERIMA |
| | DIKIRIM → SIAP_DIAMBIL (antar gagal, O-11 DEFAULT, PK-09) | WA-13c `pesanan_antar_gagal` | → SIAP_DIAMBIL |
| | SIAP_DIAMBIL → DITERIMA | WA-14 | → DITERIMA |
| DROP_POINT | DIKEMAS → SIAP_DIAMBIL | WA-13 `pesanan_siap_diambil` | → SIAP_DIAMBIL |
| | SIAP_DIAMBIL → DITERIMA | WA-14 | → DITERIMA |
| Keduanya | SIAP_DIAMBIL → TIDAK_DIAMBIL (F-28, PK-13) | **tanpa WA** (tidak ada template) | → DITERIMA ("dianggap berhasil diterima") |

**Tidak diambil (F-28).** Status paket akhir `TIDAK_DIAMBIL` + kolom `tidak_diambil_pada`; hanya dari SIAP_DIAMBIL (drop point, atau antar gagal yang sudah di drop point). F-28 menetapkan barang di drop point "dianggap berhasil diterima" sehingga peserta → DITERIMA dan G13 menghitung paket ini selesai. **Tidak ada perpindahan uang** (tanpa refund, tanpa ledger; dites) dan tanpa WA. Wajib alasan + TOTP ulang (rute) dan repo menolak bila `totpLolos` tidak true (lapis kedua). Batas hari, nasib barang, biaya simpan, dan WA pemberitahuan belum ditetapkan → PK-13.

- Hanya maju: domain `transisiPaket` + trigger `paket_status_maju` (lapis kedua; isi/identitas paket & riwayat tahap tidak bisa ditimpa, tanpa DELETE).
- Transaksi: paket milik slot di URL (IDOR → 404) → kunci grup → paket FOR UPDATE → versi optimistik (`diubah_pada`, 409) → grup DIPROSES (422) → paket & peserta (update bersyarat) → outbox WA `wa:{template}:paket:{paket_id}:{akun_id}` (payload hanya id) → G13 bila semua paket DITERIMA → `log_admin` (izin, alasan) + `log_audit PAKET_STATUS`.
- G13: semua paket berstatus akhir (DITERIMA / TIDAK_DIAMBIL) dan tidak ada peserta di TERKUNCI/DIPROSES/DIKIRIM/SIAP_DIAMBIL → grup SELESAI.

## 5. Migrasi 0017 (expand-only)

- `paket` (tanpa PII): grup, peserta (FK komposit peserta+grup, UK peserta), slot, nomor (UK grup+nomor), cara kirim, drop point, status, `antar_gagal`, berat, unit, waktu tahap. CHECK tujuan konsisten & waktu lengkap (termasuk `tidak_diambil_pada`); trigger status maju (SIAP_DIAMBIL → TIDAK_DIAMBIL sah untuk kedua cara kirim); tanpa hapus.
- `daftar_antar` (slot, versi UK, sumber SISTEM/ADMIN, ringkasan jsonb tanpa PII) + `daftar_antar_stop` (paket → unit, armada, urutan, alasan tanpa armada); keduanya append-only.
- Izin `pengiriman.lihat`, `pengiriman.ubah_status` → owner & admin (PK-07); seed ikut.
- Jurnal lolos `periksaJurnalMigrasi` (tes `migrasi-jurnal.test.ts`).

## 6. Daftar antar (J-08, H13, PK-05, PK-10)

- Calon: slot DITUTUP dengan paket yang belum ada di versi terakhir. Tunggu bila masih ada picking MENUNGGU di slot, kecuali waktu siap picking (`mulai − menit_siap_picking`, kosong → awal slot) tercapai.
- Penyusunan (domain `susunDaftarAntar`): first-fit-decreasing per paket ke unit armada terbesar yang aktif berkapasitas, lalu tiap unit diperkecil ke armada terkecil yang cukup. Paket > armada terbesar / tidak ada armada → "belum mendapat armada". Urutan dalam unit: serah drop point (dikelompokkan) lalu antar rumah — **bukan rute** (rute ditunda).
- Advisory lock `daftar-antar:{slot}` (tidak mengunci grup/slot). Himpunan paket sama → tidak ada versi baru.
- Alert `DAFTAR_ANTAR_SIAP` (ref slot, jendela `v{versi}`) lewat pencatat alert T-033a (`log_audit`).

## 7. Panel admin (menu "Picking & antar")

| Rute | Izin | Isi |
|---|---|---|
| `GET /api/admin/pengiriman/slot` | `pengiriman.lihat` | slot dengan grup HARGA_TERKUNCI/DIPROSES/SELESAI: hitungan grup, picking, paket, versi |
| `GET /api/admin/pengiriman/slot/:id` | `pengiriman.lihat` | status permintaan picking per grup, daftar picking per SKU (+ per paket), paket, daftar antar versi terakhir. **Tanpa PII** |
| `POST …/:id/picking/unduh` `{format: csv\|cetak}` | `pengiriman.lihat` | CSV / data cetak, tanpa PII; `log_admin daftar_picking` |
| `POST …/:id/antar/unduh` `{format, kontak, kodeTotp?}` | `pengiriman.lihat`; `kontak: true` → + `pii.lihat` (403 tanpa itu) + **TOTP ulang** (`TOTP_WAJIB` / `TOTP_TIDAK_VALID` 403) | kontak hanya antar rumah (nama, HP, alamat, patokan, catatan); drop point = nama samaran (PK-08). `log_admin daftar_antar` + `log_audit DAFTAR_ANTAR_DIUNDUH` (tanpa isi kontak) |
| `POST …/:slotId/paket/:paketId/status` `{ke, versiSebelum, alasan, kodeTotp?}` | `pengiriman.ubah_status`; `ke = TIDAK_DIAMBIL` → + TOTP ulang | §4 |

Semua mewarisi lapis T-036 (sesi ber-TOTP, CSRF, origin, `no-store`, batas laju). TOTP ulang memakai `verifikasiTotpTindakan` T-039 (jatah percobaan & penguncian sama dengan login, langkah sekali pakai). CSV memakai `barisCsv` = `selCsv` T-039 per sel (kutip RFC 4180, netralisasi `= + - @`, tab/CR, tanda lebar penuh); unduhan tanpa kontak tidak memuat nama/HP/alamat sama sekali (kolom kontak tidak dibaca dari DB). Cetak: data diambil lewat POST tercatat, dirender di lembar cetak (`@media print`), dibuang dari layar setelah `afterprint`; berkas tidak disimpan di server (O-12 DEFAULT).

## 8. Tes

| Tes | Berkas | Isi |
|---|---|---|
| Unit domain (20) | `packages/domain/src/pengiriman/pengiriman.test.ts` | semua pasangan transisi (hanya maju), WA & kritis = katalog, kunci WA, kedaluwarsa, G13, FFD (unit, pecah, tanpa armada, urutan, deterministik), alert picking, kesiapan daftar antar |
| Unit worker | `apps/worker/src/pengiriman/jobs.test.ts` | tunggu picking, galat per slot, alert per versi/jam |
| Unit API | `apps/api/src/admin/pengiriman.test.ts` | izin terpisah, kontak butuh pii.lihat + TOTP (tanpa/salah/dipakai ulang → 403), TIDAK_DIAMBIL butuh TOTP, CSRF sebelum TOTP, body ketat, 404/409/422/503, CSV |
| Unit web | `apps/web/src/admin/pengiriman.test.ts` | format, peringatan slot, nama berkas berkontak |
| Integrasi PG16 worker (9) | `apps/worker/src/pengiriman/pengiriman.int.test.ts` | cut-off nyata → LocalInventory → DIPROSES + paket + payload tanpa PII; paralel ×8 → satu DITERIMA/transisi per grup; lease habis (DITERIMA + DUPLIKAT, satu penanda); Gudang tidak terjangkau → retry → 6 jam GAGAL + tinjauan + alert (sekali per jam); DITOLAK → GAGAL; alert MENUNGGU setelah waktu siap; mock Gudang 503 → retry → terkirim sekali; daftar antar tunggu/versi 1/idempoten/versi 2, tanpa kolom PII, unduh tercatat; status maju (domain + trigger + tanpa hapus), paralel dua admin, antar gagal → drop point, WA, G13; IDOR repo; tidak diambil (F-28): TOTP lapis repo, paralel ×4 → efek sekali, peserta DITERIMA, tanpa WA & tanpa baris uang, G13 |
| Integrasi PG16 API (5) | `apps/api/src/admin/pengiriman.int.test.ts` | izin dari migrasi; detail tanpa PII; kontak admin 403 / owner 200 + log; IDOR HTTP 404 tanpa efek; status 200/409/422 + WA + log; kontak owner tanpa TOTP 403; TIDAK_DIAMBIL lewat HTTP dengan TOTP nyata |

Fixture: `packages/db/src/repo/fixture-pengiriman.test-util.ts` (grup HARGA_TERKUNCI tanpa engine harga, konsumen picking sederhana).

## 9. Ditunda / keputusan terbuka

PK-01–PK-14 (`keputusan-terbuka.md`). Ditunda: kode ambil drop point (PK-11), penugasan ulang daftar antar oleh admin (PK-06), picking v2 setelah pindah slot (AG-05 masih DEFAULT "tidak diubah" → PK-12), alur DITOLAK (PK-04), aturan lanjutan tidak diambil (batas hari, barang, WA — PK-13), `kuotasi_ongkir`/`penanggungan_ongkir` (CK-09, menunggu K-44 → PK-14), rute nyata & optimasi muatan per satuan jual, laporan biaya kirim T-041 (`penanggungan_ongkir`), pengisian `menit_siap_picking` lewat panel (AG-11), tampilan waktu langkah pengiriman di halaman pesanan pembeli (SP-09; kolom waktu tahap sudah ada di `paket`).
