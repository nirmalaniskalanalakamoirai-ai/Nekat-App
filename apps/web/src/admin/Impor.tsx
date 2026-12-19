// H-14 Produk → "Impor CSV" (T-038, engine-harga §8.2). Dua langkah: unggah → pratinjau per baris (baru / ubah /
// tetap / galat + alasan) → konfirmasi (centang, alasan, kode authenticator). Server menyusun ulang rencana saat
// konfirmasi; bila berbeda dari pratinjau, tidak ada yang diterapkan. Halaman tidak pernah mengisi angka: sel
// kosong di CSV = nilai tersimpan tidak berubah; produk baru tanpa harga = tidak tayang.
import { useMutation } from "@tanstack/react-query";
import { useId, useMemo, useRef, useState } from "react";
import { GalatAdmin } from "./api";
import {
  apiImpor,
  jumlahDiterapkan,
  KELAS_AKSI,
  labelAlasan,
  laporanDitolakCsv,
  perluPratinjauUlang,
  keBase64,
  LABEL_AKSI,
  laporanCsv,
  MAKS_BYTE_IMPOR,
  saringBaris,
  unduhTeks,
  type FilterImpor,
  type GalatBerkasWeb,
  type HasilTerapkan,
  type PratinjauImpor,
} from "./impor";
import "./impor.css";

const pesanGalat = (e: unknown, cadangan: string) =>
  e instanceof GalatAdmin ? e.message : cadangan;

const FILTER: { nilai: FilterImpor; label: string }[] = [
  { nilai: "semua", label: "Semua" },
  { nilai: "GALAT", label: "Galat" },
  { nilai: "BARU", label: "Baru" },
  { nilai: "UBAH", label: "Ubah" },
  { nilai: "TETAP", label: "Tetap" },
];

interface Berkas {
  nama: string;
  base64: string;
  ukuran: number;
}

export function HalamanImpor() {
  const idBerkas = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const [berkas, setBerkas] = useState<Berkas | null>(null);
  const [galatPilih, setGalatPilih] = useState<string | null>(null);
  const [filter, setFilter] = useState<FilterImpor>("semua");
  const [periksa, setPeriksa] = useState(false);
  const [hasil, setHasil] = useState<HasilTerapkan | null>(null);

  const template = useMutation({
    mutationFn: (pemisah: "koma" | "titik-koma") => apiImpor.template(pemisah),
    onSuccess: (isi, pemisah) => {
      unduhTeks(
        isi,
        pemisah === "koma" ? "template-impor-produk.csv" : "template-impor-produk-titik-koma.csv",
      );
    },
  });

  const pratinjau = useMutation<PratinjauImpor, GalatAdmin, Berkas>({
    mutationFn: (b) => apiImpor.pratinjau(b.base64, b.nama),
    onMutate: () => {
      setHasil(null);
      setPeriksa(false);
      setFilter("semua");
    },
  });
  const p = pratinjau.data ?? null;
  const galatBerkas =
    pratinjau.error?.kode === "BERKAS_DITOLAK"
      ? ((pratinjau.error.rincian as { galatBerkas?: GalatBerkasWeb[] } | null)?.galatBerkas ?? [])
      : [];

  const terapkan = useMutation<HasilTerapkan, GalatAdmin, { alasan: string; kodeTotp: string }>({
    mutationFn: (x) => {
      if (!berkas || !p) return Promise.reject(new Error("Belum ada pratinjau."));
      return apiImpor.terapkan({
        berkasBase64: berkas.base64,
        namaBerkas: berkas.nama,
        hashBerkas: p.hashBerkas,
        tandaPratinjau: p.tandaPratinjau,
        kunci: p.kunci,
        alasan: x.alasan,
        kodeTotp: x.kodeTotp,
      });
    },
    onSuccess: (h) => {
      setHasil(h);
      formRef.current?.reset();
    },
  });

  const tampil = useMemo(() => (p ? saringBaris(p.baris, filter) : []), [p, filter]);

  async function pilih(f: File | undefined) {
    setGalatPilih(null);
    setBerkas(null);
    pratinjau.reset();
    terapkan.reset();
    setHasil(null);
    if (!f) return;
    if (f.size > MAKS_BYTE_IMPOR) {
      setGalatPilih("Berkas lebih dari 2 MB. Pecah menjadi beberapa berkas.");
      return;
    }
    const bytes = new Uint8Array(await f.arrayBuffer());
    const b = { nama: f.name.slice(0, 200), base64: keBase64(bytes), ukuran: f.size };
    setBerkas(b);
    pratinjau.mutate(b);
  }

  const sudahDiterapkan = hasil !== null;

  return (
    <section className="l-stack" aria-labelledby="judul-impor">
      <h1 id="judul-impor">Impor produk dari CSV</h1>
      <p className="adm-catatan">
        Satu baris = satu satuan jual. Sel kosong = nilai tersimpan <strong>tidak berubah</strong>;
        tulis <code>HAPUS</code> untuk mengosongkan. Produk baru tanpa modal/harga tetap tersimpan
        tetapi <strong>tidak tayang</strong>. Harga: <code>12,5%</code> (margin) atau{" "}
        <code>Rp1.500</code>; tidak ada pembulatan, tidak ada harga di bawah modal, urutan Harga
        Satuan ≥ Mitra Grosir ≥ Franchise. Kategori rokok/alkohol ditolak. Sel yang diawali{" "}
        <code>= + - @</code> ditolak demi keamanan.
      </p>

      <div className="adm-kartu l-stack">
        <h2>1. Pilih berkas</h2>
        <div className="l-cluster">
          <button
            type="button"
            className="btn btn--secondary"
            disabled={template.isPending}
            onClick={() => {
              template.mutate("koma");
            }}
          >
            {template.isPending ? "Menyiapkan…" : "Unduh template CSV"}
          </button>
          <button
            type="button"
            className="btn btn--ghost"
            disabled={template.isPending}
            onClick={() => {
              template.mutate("titik-koma");
            }}
          >
            Template untuk Excel (pemisah ;)
          </button>
          {/* Input DI DEPAN label agar `input:focus-visible + label` menampilkan cincin fokus (WCAG 2.4.7). */}
          <input
            id={idBerkas}
            className="sr-only imp-berkas"
            type="file"
            accept=".csv,text/csv"
            onChange={(e) => {
              void pilih(e.currentTarget.files?.[0]);
              e.currentTarget.value = "";
            }}
          />
          <label className="btn btn--primary imp-pilih" htmlFor={idBerkas}>
            Pilih berkas CSV
          </label>
        </div>
        {template.error && (
          <p className="adm-galat" role="alert">
            {pesanGalat(template.error, "Gagal mengunduh template.")}
          </p>
        )}
        {berkas && (
          <p className="adm-catatan">
            Berkas: <strong>{berkas.nama}</strong> ({(berkas.ukuran / 1024).toFixed(1)} KB)
          </p>
        )}
        {galatPilih && (
          <p className="adm-galat" role="alert">
            {galatPilih}
          </p>
        )}
        {pratinjau.isPending && <p role="status">Membaca & memeriksa berkas…</p>}
        {pratinjau.error && (
          <div className="adm-galat l-stack" role="alert">
            <p>{pratinjau.error.message}</p>
            {galatBerkas.length > 0 && (
              <ul className="imp-daftar">
                {galatBerkas.map((g, i) => (
                  <li key={i}>
                    {g.baris !== null && <>Baris {g.baris}: </>}
                    {g.pesan} <span className="imp-kode">{g.kode}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>

      {p && (
        <div className="adm-kartu l-stack">
          <h2>2. Pratinjau</h2>
          <div className="l-cluster" aria-label="Ringkasan">
            <span className="chip">{p.ringkas.total} baris</span>
            <span className="chip chip--success">{p.ringkas.baru} baru</span>
            <span className="chip chip--group">{p.ringkas.ubah} ubah</span>
            <span className="chip">{p.ringkas.tetap} tetap</span>
            <span className={p.ringkas.galat > 0 ? "chip chip--danger" : "chip"}>
              {p.ringkas.galat} galat
            </span>
          </div>
          <p className="adm-catatan">
            Pemisah “{p.pemisah}”{p.adaBom ? ", UTF-8 dengan BOM" : ", UTF-8"}. Sumber stok:{" "}
            {p.sumberInventori === "local" ? "lokal" : "Gudang (modal = timpaan + alasan)"}.
            {!p.bolehUbahHarga &&
              " Peranmu tanpa izin harga: kolom modal/harga/MOQ/bebas PPN akan ditolak."}
            {!p.bolehUbahProduk &&
              " Peranmu tanpa izin produk: kolom nama/kategori/isi/berat/aktif akan ditolak."}
          </p>
          {p.pernahDiterapkan && (
            <p className="adm-peringatan" role="note">
              Berkas yang sama persis pernah diterapkan pada{" "}
              {new Date(p.pernahDiterapkan.pada).toLocaleString("id-ID")}. Baris yang tidak mengubah
              apa pun tampil “Tetap”.
            </p>
          )}
          <div className="l-cluster" role="group" aria-label="Saring hasil per baris">
            {FILTER.map((f) => (
              <button
                key={f.nilai}
                type="button"
                className={
                  filter === f.nilai
                    ? "chip chip--interactive imp-filter--aktif"
                    : "chip chip--interactive"
                }
                aria-pressed={filter === f.nilai}
                onClick={() => {
                  setFilter(f.nilai);
                }}
              >
                {f.label}
              </button>
            ))}
            <button
              type="button"
              className="btn btn--ghost"
              onClick={() => {
                unduhTeks(laporanCsv(p.baris), "laporan-impor.csv");
              }}
            >
              Unduh laporan
            </button>
          </div>
          <TabelBaris baris={tampil} />
        </div>
      )}

      {p && !sudahDiterapkan && (
        <form
          ref={formRef}
          className="adm-kartu l-stack"
          aria-label="Terapkan impor"
          onSubmit={(e) => {
            e.preventDefault();
            const fd = new FormData(e.currentTarget);
            const ambil = (n: string) => {
              const v = fd.get(n);
              return typeof v === "string" ? v.trim() : "";
            };
            terapkan.mutate({ alasan: ambil("alasan"), kodeTotp: ambil("kodeTotp") });
          }}
        >
          <h2>3. Terapkan</h2>
          {p.bisaDiterapkan ? (
            <>
              <p className="adm-catatan">
                {jumlahDiterapkan(p.ringkas)} baris akan diterapkan dalam satu transaksi. Baris
                galat dan semua baris produk yang sama dengan baris galat dilewati.
              </p>
              <label className="adm-centang">
                <input
                  type="checkbox"
                  checked={periksa}
                  onChange={(e) => {
                    setPeriksa(e.currentTarget.checked);
                  }}
                />
                Saya sudah memeriksa pratinjau, galat, dan peringatan di atas.
              </label>
              <div className="adm-grid">
                <label className="adm-field">
                  Alasan impor
                  <input className="input" name="alasan" required minLength={3} maxLength={500} />
                </label>
                <label className="adm-field">
                  Kode authenticator (6 digit)
                  <input
                    className="input adm-angka"
                    name="kodeTotp"
                    required
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    pattern="\d{6}"
                    maxLength={6}
                  />
                </label>
              </div>
              <button
                type="submit"
                className="btn btn--primary"
                disabled={terapkan.isPending || !periksa}
              >
                {terapkan.isPending
                  ? "Menerapkan…"
                  : `Terapkan ${String(jumlahDiterapkan(p.ringkas))} baris`}
              </button>
            </>
          ) : (
            <p className="adm-galat">
              Tidak ada baris valid yang mengubah data. Perbaiki berkas lalu unggah lagi.
            </p>
          )}
          {terapkan.error && (
            <p className="adm-galat" role="alert">
              {terapkan.error.message}
              {perluPratinjauUlang(terapkan.error.kode) && berkas && (
                <>
                  {" "}
                  <button
                    type="button"
                    className="btn btn--secondary"
                    onClick={() => {
                      terapkan.reset();
                      pratinjau.mutate(berkas);
                    }}
                  >
                    Ulangi pratinjau
                  </button>
                </>
              )}
            </p>
          )}
        </form>
      )}

      {hasil && <HasilImpor hasil={hasil} />}
    </section>
  );
}

function HasilImpor({ hasil }: { hasil: HasilTerapkan }) {
  const r = hasil.ringkasan.ringkas;
  const ditolak = (hasil.ringkasan.baris ?? []).filter((b) => b.aksi === "DITOLAK_DB");
  const nol = r?.produkDiterapkan === 0;
  return (
    <div className="adm-kartu l-stack imp-hasil" role="status">
      <h2>{nol ? "Tidak ada produk yang diterapkan" : "Impor diterapkan"}</h2>
      {hasil.diulang && (
        <p className="adm-catatan">
          Konfirmasi ini sudah diproses sebelumnya; tidak diterapkan dua kali.
        </p>
      )}
      {r && (
        <div className="l-cluster">
          <span className="chip chip--success">{r.baru} baru</span>
          <span className="chip chip--group">{r.ubah} ubah</span>
          <span className="chip">{r.produkDiterapkan} produk</span>
          {r.ditolakDb > 0 && (
            <span className="chip chip--danger">{r.ditolakDb} ditolak database</span>
          )}
        </div>
      )}
      {ditolak.length > 0 && (
        <div className="adm-galat l-stack">
          <p>
            Baris berikut ditolak pagar database (harga &gt; modal, Satuan ≥ Mitra Grosir ≥
            Franchise) atau bentrok dengan perubahan lain; produknya tidak diterapkan:
          </p>
          <ul className="imp-daftar">
            {ditolak.slice(0, 50).map((b) => (
              <li key={b.nomor}>
                Baris {b.nomor}: <span className="imp-kode">{b.kodeGalat.join(", ")}</span>
              </li>
            ))}
          </ul>
          <button
            type="button"
            className="btn btn--secondary"
            onClick={() => {
              unduhTeks(laporanDitolakCsv(ditolak), "impor-ditolak-database.csv");
            }}
          >
            Unduh daftar baris ditolak
          </button>
        </div>
      )}
      <p className="adm-catatan">
        Tercatat di log perubahan. Produk tanpa harga lengkap tetap tidak tayang; lengkapi di menu
        Harga & Margin.
      </p>
    </div>
  );
}

function TabelBaris({ baris }: { baris: PratinjauImpor["baris"] }) {
  if (baris.length === 0) return <p className="adm-catatan">Tidak ada baris untuk saringan ini.</p>;
  const BATAS = 500;
  return (
    <>
      <table className="adm-tabel imp-tabel">
        <thead>
          <tr>
            <th scope="col">Baris</th>
            <th scope="col">SKU · satuan</th>
            <th scope="col">Nama</th>
            <th scope="col">Hasil</th>
            <th scope="col">Rincian</th>
          </tr>
        </thead>
        <tbody>
          {baris.slice(0, BATAS).map((b) => (
            <tr key={b.nomor} className={b.aksi === "GALAT" ? "imp-baris--galat" : undefined}>
              <td data-label="Baris">{b.nomor}</td>
              <td data-label="SKU · satuan">
                <span className="imp-kode">
                  {b.skuSumber ?? "—"} · {b.kodeSatuan ?? "—"}
                </span>
              </td>
              <td data-label="Nama">{b.nama ?? "—"}</td>
              <td data-label="Hasil">
                <span className={KELAS_AKSI[b.aksi]}>{LABEL_AKSI[b.aksi]}</span>{" "}
                {b.tayang !== null && (
                  <span className={b.tayang ? "chip chip--success" : "chip chip--warning"}>
                    {b.tayang ? "Tayang" : "Tidak tayang"}
                  </span>
                )}
              </td>
              <td data-label="Rincian">
                {b.galat.length > 0 && (
                  <ul className="imp-daftar imp-daftar--galat">
                    {b.galat.map((g, i) => (
                      <li key={i}>
                        {g.kolom && <span className="imp-kode">{g.kolom}</span>} {g.pesan}
                      </li>
                    ))}
                  </ul>
                )}
                {b.perubahan.length > 0 ? (
                  <ul className="imp-daftar imp-berubah" aria-label="Perubahan">
                    {b.perubahan.map((x) => (
                      <li key={x.kolom}>
                        <span className="imp-kode">{x.kolom}</span>: {x.sebelum ?? "kosong"} →{" "}
                        <strong>{x.sesudah ?? "kosong"}</strong>
                      </li>
                    ))}
                  </ul>
                ) : (
                  b.kolomBerubah.length > 0 && (
                    <p className="imp-berubah">Berubah: {b.kolomBerubah.join(", ")}</p>
                  )
                )}
                {b.peringatan.length > 0 && (
                  <ul className="imp-daftar imp-daftar--peringatan">
                    {b.peringatan.map((x, i) => (
                      <li key={i}>{x.pesan}</li>
                    ))}
                  </ul>
                )}
                {b.galat.length === 0 && b.tayang === false && b.alasanTidakTayang.length > 0 && (
                  <p className="imp-berubah">
                    Belum tayang: {b.alasanTidakTayang.map(labelAlasan).join(", ")}
                  </p>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {baris.length > BATAS && (
        <p className="adm-catatan">
          Menampilkan {BATAS} dari {baris.length} baris. Unduh laporan untuk daftar lengkap.
        </p>
      )}
    </>
  );
}
