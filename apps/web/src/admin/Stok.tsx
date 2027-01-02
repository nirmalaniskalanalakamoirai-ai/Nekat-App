// Stok per gudang (T-036, T-079 B-2). INVENTORY_SOURCE=local → bisa diubah (alasan wajib, tercatat di log);
// gudang → hanya baca (sumber kebenaran stok = API Gudang).
// T-079: pemilih gudang wajib bila gudang > 1 (satu gudang terpilih otomatis); daftar gudang = cakupan admin
// (operasional_gudang hanya gudangnya). Kolom tersedia / terikat / bebas. Gudang nonaktif berlabel "Nonaktif".
// Koreksi di bawah terikat → dialog konfirmasi (MG-10); impor CSV stok per gudang (S-16, mode lokal).
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { apiAdmin, GalatAdmin, nilaiForm, type BarisStok } from "./api";
import { unduhTeks, MAKS_BYTE_IMPOR } from "./impor";
import { InputKodeTotp } from "./KodeTotp";
import { Paginasi } from "./Paginasi";
import {
  apiImporStok,
  bolehTerapkanStok,
  diBawahTerikat,
  gudangTerpilih,
  labelGudang,
  teksAngka,
  terikatDariGalat,
  type PratinjauImporStok,
} from "./stok";
import { kodeTotpDariForm } from "./totp";

const fmtWaktu = new Intl.DateTimeFormat("id-ID", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Asia/Jakarta",
});

const pesanGalat = (e: unknown, cadangan: string) =>
  e instanceof GalatAdmin ? e.message : cadangan;

export function HalamanStok() {
  const gudang = useQuery({ queryKey: ["admin", "gudang"], queryFn: apiAdmin.gudang });
  const [gudangId, setGudangId] = useState<string | null>(null);
  const [cari, setCari] = useState("");
  const [halaman, setHalaman] = useState(1);
  const daftar = gudang.data?.gudang ?? [];
  const { id: pilihan, tampilkanPemilih } = gudangTerpilih(daftar, gudangId);
  const stok = useQuery({
    queryKey: ["admin", "stok", pilihan, cari, halaman],
    queryFn: () => apiAdmin.stok(pilihan ?? "", cari, halaman),
    enabled: pilihan !== null,
  });

  return (
    <section className="l-stack" aria-labelledby="judul-stok">
      <h1 id="judul-stok">Stok & Gudang</h1>
      {gudang.data?.gudang.length === 0 && (
        <p className="adm-peringatan" role="status">
          Belum ada gudang yang bisa kamu kelola. Gudang diambil dari{" "}
          <code>config/lokasi.json</code>
          (perintah sinkron lokasi, <code>db:sinkron-lokasi</code>); admin gudang hanya melihat
          gudang yang ditugaskan.
        </p>
      )}
      {daftar.length > 0 && (
        <div className="l-cluster">
          {tampilkanPemilih ? (
            <label className="adm-field">
              <span>Gudang (wajib dipilih)</span>
              <select
                className="input"
                value={pilihan ?? ""}
                onChange={(e) => {
                  setGudangId(e.target.value === "" ? null : e.target.value);
                  setHalaman(1);
                }}
              >
                <option value="">— Pilih gudang —</option>
                {daftar.map((g) => (
                  <option key={g.id} value={g.id}>
                    {labelGudang(g)}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            daftar[0] && <p className="adm-catatan">Gudang: {labelGudang(daftar[0])}</p>
          )}
          <form
            className="l-cluster"
            role="search"
            onSubmit={(e) => {
              e.preventDefault();
              setCari(nilaiForm(new FormData(e.currentTarget), "cari"));
              setHalaman(1);
            }}
          >
            <label className="adm-field">
              <span>Cari produk / SKU</span>
              <input className="input adm-cari" name="cari" defaultValue={cari} />
            </label>
            <button className="btn btn--secondary">Cari</button>
          </form>
        </div>
      )}
      {tampilkanPemilih && pilihan === null && (
        <p role="status">Pilih gudang untuk melihat stoknya.</p>
      )}
      {stok.data && !stok.data.gudang.aktif && (
        <p className="adm-peringatan" role="status">
          Gudang {stok.data.gudang.nama} <strong>Nonaktif</strong>: tidak menerima pesanan baru.
          Stok tetap bisa dikoreksi untuk pesanan yang masih berjalan (tercatat di log).
        </p>
      )}
      {stok.data && !stok.data.dapatDiubah && (
        <p className="adm-peringatan" role="status">
          Sumber stok = API Gudang. Stok hanya bisa dilihat di sini; ubah di sistem Gudang.
        </p>
      )}
      {stok.isPending && pilihan && <div className="skeleton adm-skeleton" aria-label="Memuat" />}
      {stok.error && (
        <p className="adm-galat" role="alert">
          {pesanGalat(stok.error, "Gagal memuat stok.")}
        </p>
      )}
      {stok.data?.stok.length === 0 && <p>Belum ada SKU.</p>}
      {stok.data && stok.data.stok.length > 0 && (
        <table className="adm-tabel">
          <thead>
            <tr>
              <th scope="col">Produk</th>
              <th scope="col">Kode SKU</th>
              <th scope="col">Tersedia</th>
              <th scope="col">Terikat</th>
              <th scope="col">Bebas</th>
              <th scope="col">Data per</th>
              {stok.data.dapatDiubah && <th scope="col">Ubah stok</th>}
            </tr>
          </thead>
          <tbody>
            {stok.data.stok.map((b) => (
              <BarisStokAdmin key={b.skuId} b={b} dapatDiubah={stok.data.dapatDiubah} />
            ))}
          </tbody>
        </table>
      )}
      {stok.data && <Paginasi halaman={halaman} total={stok.data.total} onGanti={setHalaman} />}
      {/* Carry-over T-079: impor stok hanya untuk pemegang izin stok.impor (server tetap menegakkan). */}
      {stok.data?.dapatImpor === true && <ImporStok />}
    </section>
  );
}

function BarisStokAdmin({ b, dapatDiubah }: { b: BarisStok; dapatDiubah: boolean }) {
  const qc = useQueryClient();
  // Dialog MG-10: nilai yang menunggu konfirmasi + angka terikat (klien atau 409 server).
  const [tunda, setTunda] = useState<{ tersedia: number; alasan: string; terikat: number } | null>(
    null,
  );
  const simpan = useMutation({
    mutationFn: apiAdmin.aturStok,
    onSuccess: () => {
      setTunda(null);
      return qc.invalidateQueries({ queryKey: ["admin", "stok"] });
    },
    onError: (e, v) => {
      const terikat = terikatDariGalat(e);
      if (terikat !== null) setTunda({ tersedia: v.tersedia, alasan: v.alasan, terikat });
    },
  });
  const kirim = (tersedia: number, alasan: string, konfirmasi: boolean) => {
    simpan.mutate({
      skuId: b.skuId,
      gudangId: b.gudangId,
      tersedia,
      // Kunci optimistik: nilai yang sedang dilihat (409 bila sudah diubah orang lain).
      tersediaSebelum: b.tersedia,
      alasan,
      ...(konfirmasi ? { konfirmasiDiBawahTerikat: true } : {}),
    });
  };
  return (
    <tr>
      <td data-label="Produk">
        {b.namaProduk}
        {b.namaVarian ? ` · ${b.namaVarian}` : ""}
      </td>
      <td data-label="Kode SKU">{b.kodeSku}</td>
      <td data-label="Tersedia">{teksAngka(b.tersedia, b.satuanDasar)}</td>
      <td data-label="Terikat">{teksAngka(b.terikat, b.satuanDasar)}</td>
      <td data-label="Bebas">{teksAngka(b.bebas, b.satuanDasar)}</td>
      <td data-label="Data per">{b.dataPada ? fmtWaktu.format(new Date(b.dataPada)) : "—"}</td>
      {dapatDiubah && (
        <td data-label="Ubah stok">
          <form
            className="l-cluster"
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              const tersedia = Number(f.get("tersedia"));
              const alasan = nilaiForm(f, "alasan");
              // Peringatan lebih awal di klien; keputusan tetap di server (di bawah kunci stok).
              if (diBawahTerikat(tersedia, b.terikat) && tersedia !== b.tersedia) {
                setTunda({ tersedia, alasan, terikat: b.terikat });
                return;
              }
              kirim(tersedia, alasan, false);
            }}
          >
            <input
              className="input adm-angka"
              name="tersedia"
              type="number"
              min={0}
              required
              defaultValue={b.tersedia ?? 0}
              aria-label={`Stok baru ${b.kodeSku}`}
            />
            <input
              className="input"
              name="alasan"
              required
              minLength={3}
              maxLength={500}
              placeholder="Alasan (mis. opname)"
              aria-label={`Alasan ubah stok ${b.kodeSku}`}
            />
            <button className="btn btn--secondary" disabled={simpan.isPending}>
              Simpan
            </button>
            <span role="status" aria-live="polite" className="adm-catatan">
              {simpan.isSuccess ? "Tersimpan." : ""}
            </span>
            {simpan.error && terikatDariGalat(simpan.error) === null && (
              <span className="adm-galat" role="alert">
                {pesanGalat(simpan.error, "Gagal menyimpan.")}
              </span>
            )}
          </form>
          {tunda && (
            <div className="adm-peringatan l-stack" role="alertdialog" aria-label="Konfirmasi stok">
              <p>
                Stok baru {teksAngka(tunda.tersedia, b.satuanDasar)} di bawah jumlah yang sudah
                terikat pesanan ({teksAngka(tunda.terikat, b.satuanDasar)}). Pesanan yang kekurangan
                stok akan dialokasikan sebagian saat cut-off. Perubahan ini dicatat.
              </p>
              <div className="l-cluster">
                <button
                  type="button"
                  className="btn btn--primary"
                  disabled={simpan.isPending}
                  onClick={() => {
                    kirim(tunda.tersedia, tunda.alasan, true);
                  }}
                >
                  Tetap simpan
                </button>
                <button
                  type="button"
                  className="btn btn--ghost"
                  onClick={() => {
                    setTunda(null);
                  }}
                >
                  Batal
                </button>
              </div>
            </div>
          )}
        </td>
      )}
    </tr>
  );
}

const LABEL_AKSI_STOK = { BARU: "Baru", UBAH: "Ubah", TETAP: "Tetap", GALAT: "Galat" } as const;

/** Impor CSV stok per gudang (S-16): unggah → pratinjau → konfirmasi (alasan + kode authenticator). */
function ImporStok() {
  const qc = useQueryClient();
  const [berkas, setBerkas] = useState<{ nama: string; bytes: Uint8Array } | null>(null);
  const [konfirmasi, setKonfirmasi] = useState(false);
  const template = useMutation({
    mutationFn: () => apiImporStok.template("koma"),
    onSuccess: (isi) => {
      unduhTeks(isi, "template-impor-stok.csv");
    },
  });
  const pratinjau = useMutation<
    PratinjauImporStok,
    GalatAdmin,
    { nama: string; bytes: Uint8Array }
  >({
    mutationFn: (b) => apiImporStok.pratinjau(b.bytes, b.nama),
    onMutate: () => {
      setKonfirmasi(false);
    },
  });
  const p = pratinjau.data ?? null;
  const terapkan = useMutation({
    mutationFn: (x: { alasan: string; kodeTotp: string }) => {
      if (!berkas || !p) return Promise.reject(new Error("Belum ada pratinjau."));
      return apiImporStok.terapkan({
        bytes: berkas.bytes,
        namaBerkas: berkas.nama,
        hashBerkas: p.hashBerkas,
        tandaPratinjau: p.tandaPratinjau,
        kunci: p.kunci,
        alasan: x.alasan,
        kodeTotp: x.kodeTotp,
        konfirmasiDiBawahTerikat: konfirmasi,
      });
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["admin", "stok"] }),
  });

  return (
    <section className="l-stack" aria-labelledby="judul-impor-stok">
      <h2 id="judul-impor-stok">Impor stok dari CSV</h2>
      <p className="adm-catatan">
        Kolom: <code>sku_sumber</code>, <code>kode_gudang</code>, <code>tersedia</code> (angka
        bulat, satuan dasar), opsional <code>tersedia_sebelum</code>. Seluruh berkas diterapkan
        sekaligus: satu baris galat → tidak ada yang diterapkan. Pindah stok antar gudang = dua
        baris.
      </p>
      <div className="l-cluster">
        <button
          type="button"
          className="btn btn--ghost"
          onClick={() => {
            template.mutate();
          }}
        >
          Unduh template
        </button>
        <label className="adm-field">
          <span>Berkas CSV</span>
          <input
            className="input"
            type="file"
            accept=".csv,text/csv"
            onChange={(e) => {
              const f = e.currentTarget.files?.[0];
              if (!f || f.size > MAKS_BYTE_IMPOR) {
                setBerkas(null);
                return;
              }
              void f.arrayBuffer().then((buf) => {
                const b = { nama: f.name, bytes: new Uint8Array(buf) };
                setBerkas(b);
                pratinjau.mutate(b);
              });
            }}
          />
        </label>
      </div>
      {pratinjau.error && (
        <p className="adm-galat" role="alert">
          {pesanGalat(pratinjau.error, "Gagal membaca berkas.")}
        </p>
      )}
      {p && (
        <>
          <p role="status">
            {p.ringkas.total} baris: {p.ringkas.baru} baru, {p.ringkas.ubah} ubah, {p.ringkas.tetap}{" "}
            tetap, {p.ringkas.galat} galat.
          </p>
          <table className="adm-tabel">
            <thead>
              <tr>
                <th scope="col">Baris</th>
                <th scope="col">SKU</th>
                <th scope="col">Gudang</th>
                <th scope="col">Aksi</th>
                <th scope="col">Sebelum → sesudah</th>
                <th scope="col">Terikat</th>
                <th scope="col">Catatan</th>
              </tr>
            </thead>
            <tbody>
              {p.baris.map((b) => (
                <tr key={b.nomor}>
                  <td data-label="Baris">{b.nomor}</td>
                  <td data-label="SKU">{b.skuSumber ?? "—"}</td>
                  <td data-label="Gudang">{b.kodeGudang ?? "—"}</td>
                  <td data-label="Aksi">{LABEL_AKSI_STOK[b.aksi]}</td>
                  <td data-label="Sebelum → sesudah">
                    {b.tersediaLama ?? "—"} → {b.tersediaBaru ?? "—"}
                  </td>
                  <td data-label="Terikat">{b.terikat ?? "—"}</td>
                  <td data-label="Catatan">
                    {[
                      ...b.galat.map((g) => g.pesan),
                      ...(b.peringatan.includes("DI_BAWAH_TERIKAT")
                        ? ["Di bawah jumlah terikat pesanan."]
                        : []),
                    ].join(" ")}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {p.bisaDiterapkan ? (
            <form
              className="l-stack"
              onSubmit={(e) => {
                e.preventDefault();
                const f = new FormData(e.currentTarget);
                terapkan.mutate({ alasan: nilaiForm(f, "alasan"), kodeTotp: kodeTotpDariForm(f) });
              }}
            >
              {p.perluKonfirmasi && (
                <label className="l-cluster">
                  <input
                    type="checkbox"
                    checked={konfirmasi}
                    onChange={(e) => {
                      setKonfirmasi(e.currentTarget.checked);
                    }}
                  />
                  <span>
                    Saya paham {p.ringkas.diBawahTerikat} baris membuat stok di bawah jumlah terikat
                    pesanan; kekurangan dialokasikan sebagian saat cut-off.
                  </span>
                </label>
              )}
              <label className="adm-field">
                <span>Alasan</span>
                <input className="input" name="alasan" required minLength={3} maxLength={500} />
              </label>
              <InputKodeTotp />
              <button
                className="btn btn--primary"
                disabled={!bolehTerapkanStok(p, konfirmasi) || terapkan.isPending}
              >
                Terapkan impor stok
              </button>
              {terapkan.isSuccess && <p role="status">Impor stok diterapkan.</p>}
              {terapkan.error && (
                <p className="adm-galat" role="alert">
                  {pesanGalat(terapkan.error, "Gagal menerapkan impor.")}
                </p>
              )}
            </form>
          ) : (
            <p className="adm-peringatan" role="status">
              Berkas belum bisa diterapkan: perbaiki baris bergalat (atau tidak ada perubahan).
            </p>
          )}
        </>
      )}
    </section>
  );
}
