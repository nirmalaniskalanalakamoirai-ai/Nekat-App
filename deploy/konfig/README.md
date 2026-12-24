# deploy/konfig — config server (tidak masuk git)

Folder ini di-mount hanya-baca ke container `siapkan` dan `api` sebagai `/app/konfig`.

- `lokasi.json` — zona layanan, drop point, gudang (T-015). Mulai dari contoh:
  `cp ../config/lokasi.example.json konfig/lokasi.json` lalu sesuaikan koordinat & data asli.
  Contoh bertanda `"uji": true` (koordinat fiktif) hanya diterima bila `NEKAT_IZINKAN_DATA_UJI=1`
  (staging). Tanpa berkas ini rute zona menjawab 503.

Semua berkas di sini selain README ini diabaikan git (`.gitignore`). Simpan salinannya di tempat aman.
