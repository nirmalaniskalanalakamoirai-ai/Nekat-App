// Daftar pesanan/tagihan (T-039): cari (nomor, kode grup), filter status/zona/tanggal slot, ekspor CSV
// ringkas tanpa PII (izin pesanan.ekspor, setiap unduhan tercatat di log).
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { apiGrup, nilaiForm } from "./api";
import { jadwalSlot, pesanGalat, rupiah, waktu } from "./GrupUmum";
import { Paginasi } from "./Paginasi";

type Filter = Record<string, string | undefined>;

export function HalamanPesanan({ bolehEkspor }: { bolehEkspor: boolean }) {
  const [f, setF] = useState<Filter>({});
  const [halaman, setHalaman] = useState(1);
  const opsi = useQuery({ queryKey: ["admin", "grup-opsi"], queryFn: apiGrup.opsi });
  const q = useQuery({
    queryKey: ["admin", "pesanan", f, halaman],
    queryFn: () => apiGrup.pesanan({ ...f, halaman }),
  });
  const ekspor = useMutation({
    mutationFn: () => apiGrup.ekspor(f),
    onSuccess: ({ isi }) => {
      const url = URL.createObjectURL(new Blob([isi], { type: "text/csv;charset=utf-8" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = `pesanan-nekat-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    },
  });

  return (
    <section className="l-stack" aria-labelledby="judul-pesanan">
      <div className="adm-judul">
        <h1 id="judul-pesanan">Pesanan & tagihan</h1>
        {bolehEkspor && (
          <button
            type="button"
            className="btn btn--secondary"
            disabled={ekspor.isPending}
            onClick={() => {
              ekspor.mutate();
            }}
          >
            {ekspor.isPending ? "Menyiapkan…" : "Ekspor CSV"}
          </button>
        )}
      </div>
      <p className="adm-catatan">
        Ekspor berisi nomor tagihan, kode grup, status, zona, jadwal, jumlah peserta, dan nominal —
        tanpa nama, nomor HP, atau alamat. Setiap unduhan tercatat.
      </p>
      {ekspor.data?.terpotong && (
        <p className="adm-peringatan" role="status">
          Ekspor dibatasi 5.000 baris. Persempit saringan untuk data selebihnya.
        </p>
      )}
      {ekspor.error && (
        <p className="adm-galat" role="alert">
          {pesanGalat(ekspor.error, "Gagal mengekspor.")}
        </p>
      )}
      <form
        className="l-cluster"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          const d = new FormData(e.currentTarget);
          setF({
            nomor: nilaiForm(d, "nomor") || undefined,
            kodeGrup: nilaiForm(d, "kodeGrup").toUpperCase() || undefined,
            status: nilaiForm(d, "status") || undefined,
            zonaId: nilaiForm(d, "zonaId") || undefined,
            dariTanggal: nilaiForm(d, "dariTanggal") || undefined,
            sampaiTanggal: nilaiForm(d, "sampaiTanggal") || undefined,
          });
          setHalaman(1);
        }}
      >
        <label className="adm-field">
          <span>Nomor tagihan</span>
          <input className="input adm-cari" name="nomor" maxLength={40} />
        </label>
        <label className="adm-field">
          <span>Kode grup</span>
          <input className="input adm-angka" name="kodeGrup" maxLength={6} />
        </label>
        <label className="adm-field">
          <span>Status</span>
          <select className="input" name="status">
            <option value="">Semua</option>
            {["DITERBITKAN", "LUNAS", "KEDALUWARSA", "DIBATALKAN", "DIGANTI"].map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </label>
        <label className="adm-field">
          <span>Zona</span>
          <select className="input" name="zonaId">
            <option value="">Semua zona</option>
            {opsi.data?.zona.map((z) => (
              <option key={z.id} value={z.id}>
                {z.nama}
              </option>
            ))}
          </select>
        </label>
        <label className="adm-field">
          <span>Slot dari</span>
          <input className="input" type="date" name="dariTanggal" />
        </label>
        <label className="adm-field">
          <span>Slot sampai</span>
          <input className="input" type="date" name="sampaiTanggal" />
        </label>
        <button className="btn btn--secondary">Cari</button>
      </form>
      {q.isPending && <div className="skeleton adm-skeleton" aria-label="Memuat" />}
      {q.error && (
        <p className="adm-galat" role="alert">
          {pesanGalat(q.error, "Gagal memuat pesanan.")}
        </p>
      )}
      {q.data?.pesanan.length === 0 && <p>Tidak ada tagihan untuk saringan ini.</p>}
      {q.data && q.data.pesanan.length > 0 && (
        <table className="adm-tabel">
          <thead>
            <tr>
              <th scope="col">Nomor</th>
              <th scope="col">Grup</th>
              <th scope="col">Status</th>
              <th scope="col">Slot</th>
              <th scope="col">Total</th>
              <th scope="col">Lunas</th>
            </tr>
          </thead>
          <tbody>
            {q.data.pesanan.map((p) => (
              <tr key={p.id}>
                <td data-label="Nomor">{p.nomor}</td>
                <td data-label="Grup">
                  <Link className="adm-tautan" to={`/admin/grup/${p.grup.id}`}>
                    {p.grup.kode}
                  </Link>{" "}
                  <span className="adm-catatan">({p.jumlahPeserta} peserta)</span>
                </td>
                <td data-label="Status">
                  {p.status}
                  {p.pembayaranTerakhir
                    ? ` · ${p.pembayaranTerakhir.metode} ${p.pembayaranTerakhir.status}`
                    : ""}
                </td>
                <td data-label="Slot">
                  {p.zona} · {jadwalSlot(p.slot)}
                </td>
                <td data-label="Total">{rupiah(p.totalRp)}</td>
                <td data-label="Lunas">{waktu(p.lunasPada)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {q.data && <Paginasi halaman={halaman} total={q.data.total} onGanti={setHalaman} />}
    </section>
  );
}
