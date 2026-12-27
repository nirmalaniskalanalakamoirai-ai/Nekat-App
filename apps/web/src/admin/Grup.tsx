// Panel admin grup (T-039): daftar grup (filter zona/status/kode/slot) dan detail grup — peserta tersamar
// (label; inisial + HP tersamar hanya dengan izin pii.lihat), tagihan, pembayaran, ledger, tinjauan.
// Grup DITAHAN: "Lepas tahanan" (G7, evaluasi ulang oleh worker) atau "Batalkan grup" (G8, refund ke saldo).
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { apiGrup, LABEL_JENIS_TINJAUAN, LABEL_STATUS_GRUP, nilaiForm } from "./api";
import { FormTindakanUang, jadwalSlot, pesanGalat, rupiah, waktu } from "./GrupUmum";
import { KontakPenuh } from "./KontakPenuh";
import { Paginasi } from "./Paginasi";

export function ChipStatusGrup({ status }: { status: string }) {
  const kelas =
    status === "DITAHAN" ? "chip chip--warning" : status === "BATAL" ? "chip" : "chip chip--group";
  return <span className={kelas}>{LABEL_STATUS_GRUP[status] ?? status}</span>;
}

export function DaftarGrup() {
  const [sp, setSp] = useSearchParams();
  const halaman = Number(sp.get("halaman") ?? "1") || 1;
  const f = {
    zonaId: sp.get("zonaId") ?? undefined,
    status: sp.get("status") ?? undefined,
    kode: sp.get("kode") ?? undefined,
    slotId: sp.get("slotId") ?? undefined,
  };
  const opsi = useQuery({ queryKey: ["admin", "grup-opsi"], queryFn: apiGrup.opsi });
  const q = useQuery({
    queryKey: ["admin", "grup", f, halaman],
    queryFn: () => apiGrup.daftar({ ...f, halaman }),
  });
  const atur = (baru: Record<string, string>) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries({ ...f, ...baru })) if (v) p.set(k, v);
    setSp(p);
  };

  return (
    <section className="l-stack" aria-labelledby="judul-grup">
      <h1 id="judul-grup">Grup</h1>
      <form
        className="l-cluster"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          const d = new FormData(e.currentTarget);
          atur({
            zonaId: nilaiForm(d, "zonaId"),
            status: nilaiForm(d, "status"),
            kode: nilaiForm(d, "kode").toUpperCase(),
            halaman: "",
          });
        }}
      >
        <label className="adm-field">
          <span>Zona</span>
          <select className="input" name="zonaId" defaultValue={f.zonaId ?? ""}>
            <option value="">Semua zona</option>
            {opsi.data?.zona.map((z) => (
              <option key={z.id} value={z.id}>
                {z.nama}
              </option>
            ))}
          </select>
        </label>
        <label className="adm-field">
          <span>Status</span>
          <select className="input" name="status" defaultValue={f.status ?? ""}>
            <option value="">Semua status</option>
            {opsi.data?.statusGrup.map((s) => (
              <option key={s} value={s}>
                {LABEL_STATUS_GRUP[s] ?? s}
              </option>
            ))}
          </select>
        </label>
        <label className="adm-field">
          <span>Kode grup</span>
          <input
            className="input adm-angka"
            name="kode"
            defaultValue={f.kode ?? ""}
            maxLength={6}
          />
        </label>
        <button className="btn btn--secondary">Terapkan</button>
      </form>
      {f.slotId && (
        <p className="adm-catatan">
          Disaring per slot.{" "}
          <button
            type="button"
            className="btn btn--ghost"
            onClick={() => {
              atur({ slotId: "" });
            }}
          >
            Hapus saringan slot
          </button>
        </p>
      )}
      {q.isPending && <div className="skeleton adm-skeleton" aria-label="Memuat" />}
      {q.error && (
        <p className="adm-galat" role="alert">
          {pesanGalat(q.error, "Gagal memuat grup.")}
        </p>
      )}
      {q.data?.grup.length === 0 && <p>Tidak ada grup untuk saringan ini.</p>}
      {q.data && q.data.grup.length > 0 && (
        <table className="adm-tabel">
          <thead>
            <tr>
              <th scope="col">Kode</th>
              <th scope="col">Status</th>
              <th scope="col">Zona</th>
              <th scope="col">Slot kirim</th>
              <th scope="col">Akun lunas</th>
              <th scope="col">Tinjauan</th>
            </tr>
          </thead>
          <tbody>
            {q.data.grup.map((g) => (
              <tr key={g.id}>
                <td data-label="Kode">
                  <Link className="adm-tautan" to={`/admin/grup/${g.id}`}>
                    {g.kode}
                  </Link>
                </td>
                <td data-label="Status">
                  <ChipStatusGrup status={g.status} />
                  {g.alasanStatus && <span className="adm-catatan"> {g.alasanStatus}</span>}
                </td>
                <td data-label="Zona">{g.zona.nama}</td>
                <td data-label="Slot kirim">{jadwalSlot(g.slot)}</td>
                <td data-label="Akun lunas">
                  {g.akunLunas} / min {g.minAkun}
                </td>
                <td data-label="Tinjauan">
                  {g.tinjauanTerbuka > 0 ? `${String(g.tinjauanTerbuka)} terbuka` : "—"}
                  {g.permintaanMenunggu ? " · evaluasi ulang menunggu" : ""}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {q.data && (
        <Paginasi
          halaman={halaman}
          total={q.data.total}
          onGanti={(h) => {
            atur({ halaman: String(h) });
          }}
        />
      )}
    </section>
  );
}

export function DetailGrup() {
  const { id = "" } = useParams();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["admin", "grup", id], queryFn: () => apiGrup.detail(id) });
  const [info, setInfo] = useState<string | null>(null);
  const segarkan = () => qc.invalidateQueries({ queryKey: ["admin", "grup"] });
  const lepas = useMutation({
    mutationFn: (d: Parameters<typeof apiGrup.lepasTahan>[1]) => apiGrup.lepasTahan(id, d),
    onSuccess: () => {
      setInfo("Permintaan evaluasi ulang dikirim. Worker memprosesnya dalam ±1 menit.");
      void segarkan();
    },
  });
  const batal = useMutation({
    mutationFn: (d: Parameters<typeof apiGrup.batalkan>[1]) => apiGrup.batalkan(id, d),
    onSuccess: (h) => {
      setInfo(
        `Grup dibatalkan. ${rupiah(h.refundRp)} kembali ke saldo pembayar` +
          (h.danaDitahan > 0 ? `; ${String(h.danaDitahan)} dana ditahan (akun beku).` : "."),
      );
      void segarkan();
    },
  });

  if (q.isPending) return <div className="skeleton adm-skeleton" aria-label="Memuat" />;
  if (q.error) {
    return (
      <p className="adm-galat" role="alert">
        {pesanGalat(q.error, "Gagal memuat grup.")}
      </p>
    );
  }
  const { grup: g, bolehLepasTahan, bolehBatalkan, bolehKontakPenuh } = q.data;
  const menunggu = g.permintaanLepasTahan.some((p) => p.status === "MENUNGGU");

  return (
    <section className="l-stack" aria-labelledby="judul-detail-grup">
      <p>
        <Link className="adm-tautan" to="/admin/grup">
          ← Daftar grup
        </Link>
      </p>
      <div className="adm-judul">
        <h1 id="judul-detail-grup">Grup {g.kode}</h1>
        <ChipStatusGrup status={g.status} />
      </div>
      {info && (
        <p className="adm-peringatan" role="status">
          {info}
        </p>
      )}
      <dl className="card adm-ringkas">
        <dt>Alasan status</dt>
        <dd>{g.alasanStatus ?? "—"}</dd>
        <dt>Zona · gudang</dt>
        <dd>
          {g.zona.nama} · {g.gudang}
        </dd>
        <dt>Slot kirim</dt>
        <dd>
          {jadwalSlot(g.slot)} (cut-off {waktu(g.slot.cutOffPada)}, slot {g.slot.status})
        </dd>
        <dt>Akun berbarang / lunas</dt>
        <dd>
          {g.akunBerbarang} / {g.akunLunas} (min {g.minAkun})
        </dd>
        <dt>Cara bayar</dt>
        <dd>{g.caraBayar === "HOST" ? "Host bayar semua" : "Bayar sendiri-sendiri"}</dd>
        {g.batasTahan && (
          <>
            <dt>Batas tahan (F-13)</dt>
            <dd>
              {waktu(g.batasTahan)} — setelah ini grup dibatalkan otomatis dan dana kembali ke
              saldo.
              {g.menitSiapPicking === null &&
                " (Waktu siap picking slot belum diisi: batas = awal slot.)"}
            </dd>
          </>
        )}
      </dl>

      {g.status === "DITAHAN" && (bolehLepasTahan || bolehBatalkan) && (
        <div className="adm-grid">
          {bolehLepasTahan && (
            <FormTindakanUang
              id="lepas"
              judul="Lepas tahanan (lanjutkan)"
              penjelasan="Pagar harga & stok dijalankan ulang dengan data terkini (mis. modal sudah dikoreksi). Lolos → harga dikunci seperti cut-off; gagal → grup tetap ditahan. Tidak ada harga di bawah modal."
              labelTombol={menunggu ? "Evaluasi ulang sedang menunggu" : "Minta evaluasi ulang"}
              sibuk={lepas.isPending || menunggu}
              galat={lepas.error ? pesanGalat(lepas.error, "Gagal mengirim permintaan.") : null}
              onKirim={(d) => {
                lepas.mutate({ ...d, versiSebelum: g.versi });
              }}
            />
          )}
          {bolehBatalkan && (
            <FormTindakanUang
              id="batal"
              judul="Batalkan grup"
              bahaya
              penjelasan="Semua peserta lunas mendapat kembali seluruh bagian tagihannya (barang, biaya admin, ongkir) ke saldo pembayar. Tidak bisa dibatalkan."
              labelTombol="Batalkan grup & kembalikan dana"
              sibuk={batal.isPending}
              galat={batal.error ? pesanGalat(batal.error, "Gagal membatalkan grup.") : null}
              onKirim={(d) => {
                batal.mutate({ ...d, versiSebelum: g.versi });
              }}
            />
          )}
        </div>
      )}

      <h2>Peserta</h2>
      <table className="adm-tabel">
        <thead>
          <tr>
            <th scope="col">Peserta</th>
            <th scope="col">Status</th>
            <th scope="col">Kirim</th>
            <th scope="col">Akun</th>
          </tr>
        </thead>
        <tbody>
          {g.peserta.map((p) => (
            <tr key={p.id}>
              <td data-label="Peserta">
                {p.label}
                {p.namaSamaran && (
                  <span className="adm-catatan">
                    {" "}
                    · {p.namaSamaran} {p.hpSamaran ?? ""}
                  </span>
                )}
                {bolehKontakPenuh === true && (
                  <KontakPenuh
                    id={`kontak-${p.id}`}
                    muat={(d) => apiGrup.kontakPeserta(g.id, p.id, d)}
                  />
                )}
              </td>
              <td data-label="Status">
                {p.status}
                {p.danaDitahan ? " · dana ditahan" : ""}
              </td>
              <td data-label="Kirim">
                {p.caraKirim === "DROP_POINT"
                  ? `Drop point ${p.dropPoint ?? ""}`
                  : (p.caraKirim ?? "—")}
              </td>
              <td data-label="Akun">{p.akunStatus}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <h2>Tagihan</h2>
      {g.tagihan.length === 0 ? (
        <p>Belum ada tagihan.</p>
      ) : (
        <table className="adm-tabel">
          <thead>
            <tr>
              <th scope="col">Nomor</th>
              <th scope="col">Status</th>
              <th scope="col">Pembayar</th>
              <th scope="col">Total</th>
              <th scope="col">Saldo dipakai</th>
              <th scope="col">Lunas</th>
            </tr>
          </thead>
          <tbody>
            {g.tagihan.map((t) => (
              <tr key={t.id}>
                <td data-label="Nomor">{t.nomor}</td>
                <td data-label="Status">{t.status}</td>
                <td data-label="Pembayar">{t.pembayar}</td>
                <td data-label="Total">{rupiah(t.totalRp)}</td>
                <td data-label="Saldo dipakai">{rupiah(t.saldoDipakaiRp)}</td>
                <td data-label="Lunas">{waktu(t.lunasPada)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <h2>Pembayaran</h2>
      {g.pembayaran.length === 0 ? (
        <p>Belum ada pembayaran lewat gateway.</p>
      ) : (
        <table className="adm-tabel">
          <thead>
            <tr>
              <th scope="col">Metode</th>
              <th scope="col">Status</th>
              <th scope="col">Nominal</th>
              <th scope="col">Dibayar (gateway)</th>
            </tr>
          </thead>
          <tbody>
            {g.pembayaran.map((p) => (
              <tr key={p.id}>
                <td data-label="Metode">
                  {p.metode}
                  {p.kanal ? ` ${p.kanal}` : ""}
                </td>
                <td data-label="Status">{p.status}</td>
                <td data-label="Nominal">{rupiah(p.jumlahRp)}</td>
                <td data-label="Dibayar (gateway)">{waktu(p.paidAtGateway)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <h2>Ledger saldo terkait</h2>
      {g.ledger.length === 0 ? (
        <p>Belum ada mutasi saldo untuk tagihan grup ini.</p>
      ) : (
        <table className="adm-tabel">
          <thead>
            <tr>
              <th scope="col">Jenis</th>
              <th scope="col">Nominal</th>
              <th scope="col">Akun</th>
              <th scope="col">Kunci</th>
              <th scope="col">Waktu</th>
            </tr>
          </thead>
          <tbody>
            {g.ledger.map((l) => (
              <tr key={l.id}>
                <td data-label="Jenis">{l.jenis}</td>
                <td data-label="Nominal">{rupiah(l.jumlahRp)}</td>
                <td data-label="Akun">{l.akun}</td>
                <td data-label="Kunci">
                  <code>{l.kunci.split(":").slice(0, 3).join(":")}…</code>
                </td>
                <td data-label="Waktu">{waktu(l.dibuatPada)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {(g.batalAnggota ?? []).length > 0 && (
        <>
          <h2>Anggota minta batal (jadwal dipindah)</h2>
          <table className="adm-tabel">
            <thead>
              <tr>
                <th scope="col">Peserta</th>
                <th scope="col">Dana kembali ke</th>
                <th scope="col">Nominal</th>
                <th scope="col">Waktu</th>
              </tr>
            </thead>
            <tbody>
              {(g.batalAnggota ?? []).map((b) => (
                <tr key={`${b.peserta}-${b.dibuatPada}`}>
                  <td data-label="Peserta">{b.peserta}</td>
                  <td data-label="Dana kembali ke">Saldo {b.penerimaDana}</td>
                  <td data-label="Nominal">{rupiah(b.jumlahRp)}</td>
                  <td data-label="Waktu">{waktu(b.dibuatPada)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="adm-catatan">
            Peserta ini tidak dibuatkan paket. Permintaan picking yang belum pernah dikirim sudah
            disesuaikan; bila sudah pernah dicoba kirim ke gudang sebelum pembatalan (lihat log),
            barangnya perlu dikeluarkan dari picking secara manual.
          </p>
        </>
      )}

      <h2>Tinjauan & evaluasi ulang</h2>
      <ul className="l-stack adm-daftar">
        {g.tinjauan.map((t) => (
          <li key={t.id} className="card">
            {LABEL_JENIS_TINJAUAN[t.jenis] ?? t.jenis} · {t.status}
            {t.alasan ? ` · ${t.alasan}` : ""} · {waktu(t.dibuatPada)}
            {t.catatan && <p className="adm-catatan">Catatan: {t.catatan}</p>}
          </li>
        ))}
        {g.permintaanLepasTahan.map((p) => (
          <li key={p.id} className="card">
            Evaluasi ulang · {p.status}
            {p.hasil ? ` · ${p.hasil}` : ""} · {waktu(p.dibuatPada)}
          </li>
        ))}
        {g.tinjauan.length === 0 && g.permintaanLepasTahan.length === 0 && <li>Tidak ada.</li>}
      </ul>
    </section>
  );
}
