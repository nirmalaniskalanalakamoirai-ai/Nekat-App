// Panel penyelesaian pesanan COD (T-052b; API T-051, docs/flow/pembayaran.md §10.3, §12.4):
// daftar pesanan COD terbuka, detail + garis waktu, dan tiga tindakan berisiko (alasan wajib + kode
// authenticator baru + kunci versi): tunai diterima, putuskan konfirmasi tunai (admin LAIN, K-60), gagal antar /
// ditolak. Tanpa PII: hanya data yang dikirim server (tanpa nama/alamat/HP pembeli). Tidak ada tindakan
// "tagih ongkir" (K-55). Tombol hanya tampil bila server mengizinkan (boleh*); server tetap memeriksa semuanya.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useParams } from "react-router";
import { nilaiForm } from "./api";
import {
  apiCodPesanan,
  garisWaktuCod,
  gagalAntarMembatalkan,
  keadaanBaris,
  LABEL_JENIS_KEJADIAN,
  LABEL_SARINGAN_COD,
  LABEL_STATUS_INVOICE_COD,
  LABEL_STATUS_KONFIRMASI,
  labelDari,
  nomorBuktiDariIsian,
  perluAdminKedua,
  perluMuatUlang,
  pesanHasilCod,
  PER_HALAMAN_COD,
  pesanKeadaanCod,
  rupiahDariIsian,
  saringPesananCod,
  SARINGAN_COD,
  type DetailPesananCodWeb,
  type HasilTindakanCodWeb,
  type IzinCod,
  type JenisKejadianAntar,
  type KonfirmasiTunaiWeb,
  type SaringanCod,
} from "./cod-pesanan";
import { FormTindakanUang, jadwalSlot, pesanGalat, rupiah, waktu } from "./GrupUmum";
import { Paginasi } from "./Paginasi";

const KUNCI = ["admin", "cod-pesanan"] as const;

export function HalamanCodPesanan() {
  const [saringan, setSaringan] = useState<SaringanCod>("SEMUA");
  const [cari, setCari] = useState("");
  const [halaman, setHalaman] = useState(1);
  const q = useQuery({
    queryKey: [...KUNCI, "daftar", halaman],
    queryFn: () => apiCodPesanan.daftar(halaman),
  });
  const baris = q.data ? saringPesananCod(q.data.pesanan, saringan, cari) : [];
  return (
    <section className="l-stack" aria-labelledby="judul-cod-pesanan">
      <h1 id="judul-cod-pesanan">Penyelesaian pesanan COD</h1>
      <p className="adm-catatan">
        Pesanan bayar di tempat yang belum lunas. Catat tunai yang diterima kurir (nomor bukti
        wajib), atau catat gagal antar / penolakan. Ongkir pesanan yang gagal atau ditolak tidak
        ditagih.
      </p>
      <div className="l-cluster">
        <label className="adm-field">
          <span>Tampilkan</span>
          <select
            className="input"
            value={saringan}
            onChange={(e) => {
              setSaringan(e.target.value as SaringanCod);
            }}
          >
            {SARINGAN_COD.map((s) => (
              <option key={s} value={s}>
                {LABEL_SARINGAN_COD[s]}
              </option>
            ))}
          </select>
        </label>
        <label className="adm-field">
          <span>Cari nomor pesanan</span>
          <input
            className="input"
            type="search"
            value={cari}
            maxLength={64}
            onChange={(e) => {
              setCari(e.target.value);
            }}
          />
        </label>
      </div>
      {q.isPending && <div className="skeleton adm-skeleton" aria-label="Memuat" />}
      {q.error && (
        <p className="adm-galat" role="alert">
          {pesanGalat(q.error, "Gagal memuat pesanan COD.")}
        </p>
      )}
      {q.data && (
        <p className="adm-catatan" role="status">
          {baris.length} dari {q.data.pesanan.length} pesanan di halaman ini
          {q.data.total > q.data.pesanan.length ? ` (total ${String(q.data.total)} terbuka)` : ""}.
        </p>
      )}
      {baris.length > 0 && (
        <table className="adm-tabel">
          <thead>
            <tr>
              <th scope="col">Pesanan</th>
              <th scope="col">Slot kirim</th>
              <th scope="col">Sisa bayar tunai</th>
              <th scope="col">Keadaan</th>
            </tr>
          </thead>
          <tbody>
            {baris.map((p) => (
              <tr key={p.invoiceId}>
                <td data-label="Pesanan">
                  <Link className="adm-tautan" to={`/admin/cod/pesanan/${p.invoiceId}`}>
                    {p.nomor}
                  </Link>
                </td>
                <td data-label="Slot kirim">{jadwalSlot(p.slot)}</td>
                <td data-label="Sisa bayar tunai">{rupiah(p.sisaBayarRp)}</td>
                <td data-label="Keadaan">
                  {p.konfirmasiMenunggu ? (
                    <span className="chip chip--warning">{keadaanBaris(p)}</span>
                  ) : (
                    keadaanBaris(p)
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {q.data && baris.length === 0 && <p>Tidak ada pesanan COD yang cocok.</p>}
      {q.data && (
        <Paginasi
          halaman={halaman}
          total={q.data.total}
          perHalaman={PER_HALAMAN_COD}
          onGanti={setHalaman}
        />
      )}
    </section>
  );
}

export function DetailCodPesanan({ izin }: { izin: IzinCod }) {
  const { id = "" } = useParams();
  const qc = useQueryClient();
  const [hasil, setHasil] = useState<string | null>(null);
  const [muatUlang, setMuatUlang] = useState<string | null>(null);
  const q = useQuery({
    queryKey: [...KUNCI, "detail", id],
    queryFn: () => apiCodPesanan.detail(id),
  });

  async function selesai(h: HasilTindakanCodWeb) {
    setMuatUlang(null);
    setHasil(pesanHasilCod(h));
    await qc.invalidateQueries({ queryKey: KUNCI });
  }
  /** 409/404: versi yang dilihat sudah usang → muat ulang dan minta admin memeriksa lagi. */
  async function gagal(e: unknown) {
    if (!perluMuatUlang(e)) return;
    setHasil(null);
    setMuatUlang(pesanGalat(e, "Pesanan ini sudah berubah. Data dimuat ulang; periksa lagi."));
    await qc.invalidateQueries({ queryKey: KUNCI });
  }

  if (q.isPending) return <div className="skeleton adm-skeleton" aria-label="Memuat" />;
  if (q.error) {
    return (
      <section className="l-stack">
        <p>
          <Link className="adm-tautan" to="/admin/cod/pesanan">
            ← Semua pesanan COD
          </Link>
        </p>
        <p className="adm-galat" role="alert">
          {pesanGalat(q.error, "Gagal memuat pesanan COD.")}
        </p>
      </section>
    );
  }
  const r = q.data;
  const p = r.pesanan;
  const tunggu = p.konfirmasiMenunggu;
  return (
    <section className="l-stack" aria-labelledby="judul-cod-detail">
      <p>
        <Link className="adm-tautan" to="/admin/cod/pesanan">
          ← Semua pesanan COD
        </Link>
      </p>
      <div className="adm-judul">
        <h1 id="judul-cod-detail">Pesanan {p.nomor}</h1>
        <span className="chip">{labelDari(LABEL_STATUS_INVOICE_COD, p.status)}</span>
        {tunggu && <span className="chip chip--warning">Menunggu persetujuan admin kedua</span>}
      </div>
      {muatUlang && (
        <p className="adm-peringatan" role="alert">
          {muatUlang}
        </p>
      )}
      {hasil && (
        <p className="adm-peringatan" role="status">
          {hasil}
        </p>
      )}
      <Ringkasan p={p} />
      {pesanKeadaanCod(r, izin).map((t) => (
        <p key={t} className="adm-peringatan" role="status">
          {t}
        </p>
      ))}
      <GarisWaktu p={p} />

      {tunggu && r.bolehPutuskanTunai && (
        <FormPutuskan
          key={`putus:${p.versi}:${tunggu.id}`}
          invoiceId={p.invoiceId}
          versi={p.versi}
          konfirmasi={tunggu}
          onSelesai={selesai}
          onGagal={gagal}
        />
      )}
      {r.bolehCatatTunai && (
        <FormTunai key={`tunai:${p.versi}`} p={p} onSelesai={selesai} onGagal={gagal} />
      )}
      {r.bolehCatatAntar && (
        <FormAntar key={`antar:${p.versi}`} p={p} onSelesai={selesai} onGagal={gagal} />
      )}
    </section>
  );
}

function Ringkasan({ p }: { p: DetailPesananCodWeb }) {
  return (
    <div className="card adm-kartu">
      <dl className="adm-ringkas">
        <dt>Slot kirim</dt>
        <dd>{jadwalSlot(p.slot)}</dd>
        <dt>Diterbitkan</dt>
        <dd>{waktu(p.diterbitkanPada)}</dd>
        <dt>Total pesanan</dt>
        <dd>{rupiah(p.totalRp)}</dd>
        <dt>Poin/saldo dipakai</dt>
        <dd>{rupiah(p.saldoDipakaiRp)}</dd>
        <dt>Sisa bayar tunai</dt>
        <dd>
          <strong>{rupiah(p.sisaBayarRp)}</strong>
        </dd>
        <dt>Gagal antar</dt>
        <dd>
          {p.jumlahGagalAntar}×
          {p.maksJadwalUlang === null
            ? " (batas jadwal ulang belum diisi: tidak dibatalkan otomatis)"
            : ` dari maksimal ${String(p.maksJadwalUlang)} jadwal ulang`}
        </dd>
        <dt>Persetujuan admin kedua</dt>
        <dd>
          {p.ambangFourEyesRp === null
            ? "Wajib untuk setiap konfirmasi tunai (ambang belum diisi)"
            : `Wajib di atas ${rupiah(p.ambangFourEyesRp)}`}
        </dd>
      </dl>
    </div>
  );
}

function GarisWaktu({ p }: { p: DetailPesananCodWeb }) {
  const butir = garisWaktuCod(p);
  return (
    <div className="card l-stack adm-kartu" aria-labelledby="judul-cod-waktu">
      <h2 id="judul-cod-waktu">Riwayat</h2>
      {butir.length === 0 ? (
        <p className="adm-catatan">Belum ada kejadian antar atau konfirmasi tunai.</p>
      ) : (
        <ol className="adm-daftar adm-garis-waktu">
          {butir.map((b) => (
            <li
              key={b.kunci}
              className={`adm-garis-waktu__butir adm-garis-waktu__butir--${b.nada}`}
            >
              <p className="adm-log__kepala">
                <strong>{b.judul}</strong> · {waktu(b.waktu)} · {b.oleh}
              </p>
              <p className="adm-catatan">{b.rincian}</p>
            </li>
          ))}
        </ol>
      )}
      {p.konfirmasi.length > 0 && (
        <details>
          <summary>Konfirmasi tunai ({p.konfirmasi.length})</summary>
          <table className="adm-tabel">
            <thead>
              <tr>
                <th scope="col">Dicatat</th>
                <th scope="col">Bukti · jumlah</th>
                <th scope="col">Status</th>
                <th scope="col">Diputus</th>
              </tr>
            </thead>
            <tbody>
              {p.konfirmasi.map((k) => (
                <tr key={k.id}>
                  <td data-label="Dicatat">
                    {waktu(k.dicatatPada)} · {k.dicatatOlehNama ?? "admin"}
                    {k.dicatatOlehSaya ? " (kamu)" : ""}
                  </td>
                  <td data-label="Bukti · jumlah">
                    <span className="adm-kode">{k.nomorBukti}</span> · {rupiah(k.jumlahRp)}
                  </td>
                  <td data-label="Status">{labelDari(LABEL_STATUS_KONFIRMASI, k.status)}</td>
                  <td data-label="Diputus">
                    {k.diputusPada
                      ? `${waktu(k.diputusPada)} · ${k.diputusOlehNama ?? "admin"}`
                      : k.perluPersetujuan
                        ? "—"
                        : "Tanpa admin kedua (di bawah ambang)"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
    </div>
  );
}

interface PropsTindakan {
  onSelesai: (h: HasilTindakanCodWeb) => Promise<void>;
  onGagal: (e: unknown) => Promise<void>;
}

function FormTunai({ p, onSelesai, onGagal }: PropsTindakan & { p: DetailPesananCodWeb }) {
  const [galatIsian, setGalatIsian] = useState<string | null>(null);
  const m = useMutation({
    mutationFn: (d: { alasan: string; kodeTotp: string; jumlahRp: number; nomorBukti: string }) =>
      apiCodPesanan.catatTunai(p.invoiceId, { ...d, versiSebelum: p.versi }),
    onSuccess: onSelesai,
    onError: onGagal,
  });
  const kedua = perluAdminKedua(p.sisaBayarRp, p.ambangFourEyesRp);
  return (
    <FormTindakanUang
      id="cod-tunai"
      judul="Tunai diterima"
      penjelasan={`Catat tunai yang diterima kurir: harus sama dengan sisa bayar ${rupiah(p.sisaBayarRp)} (selisih tunai belum bisa dicatat di panel). ${
        kedua
          ? "Setelah dicatat, pesanan menunggu persetujuan admin LAIN sebelum lunas; kamu tidak bisa menyetujui catatanmu sendiri."
          : "Di bawah ambang: pesanan langsung lunas setelah dicatat."
      }`}
      labelTombol="Catat tunai diterima"
      sibuk={m.isPending}
      galat={galatIsian ?? (m.error ? pesanGalat(m.error, "Gagal mencatat tunai.") : null)}
      onKirim={(d, f) => {
        const jumlahRp = rupiahDariIsian(nilaiForm(f, "jumlahRp"));
        const nomorBukti = nomorBuktiDariIsian(nilaiForm(f, "nomorBukti"));
        if (jumlahRp === null) {
          setGalatIsian("Isi jumlah tunai dalam rupiah, mis. 150.000.");
          return;
        }
        if (jumlahRp !== p.sisaBayarRp) {
          setGalatIsian(
            `Jumlah ${rupiah(jumlahRp)} berbeda dengan sisa bayar ${rupiah(p.sisaBayarRp)}. Selisih tunai belum bisa dicatat di sini; laporkan ke pemilik squad.`,
          );
          return;
        }
        if (nomorBukti === null) {
          setGalatIsian("Nomor bukti 3–64 karakter: huruf, angka, / . _ -");
          return;
        }
        setGalatIsian(null);
        m.mutate({ ...d, jumlahRp, nomorBukti });
      }}
    >
      <label className="adm-field">
        <span>Jumlah tunai diterima (Rp)</span>
        <input className="input adm-angka" name="jumlahRp" inputMode="numeric" required />
      </label>
      <label className="adm-field">
        <span>Nomor nota / bukti serah terima</span>
        <input
          className="input"
          name="nomorBukti"
          required
          minLength={3}
          maxLength={64}
          pattern="[A-Za-z0-9/._\-]{3,64}"
          autoComplete="off"
        />
      </label>
    </FormTindakanUang>
  );
}

function FormPutuskan({
  invoiceId,
  versi,
  konfirmasi,
  onSelesai,
  onGagal,
}: PropsTindakan & { invoiceId: string; versi: string; konfirmasi: KonfirmasiTunaiWeb }) {
  const [setuju, setSetuju] = useState<boolean | null>(null);
  const m = useMutation({
    mutationFn: (d: { alasan: string; kodeTotp: string; setuju: boolean }) =>
      apiCodPesanan.putuskanTunai(invoiceId, {
        ...d,
        versiSebelum: versi,
        konfirmasiId: konfirmasi.id,
      }),
    onSuccess: onSelesai,
    onError: onGagal,
  });
  const ringkas = `Dicatat ${konfirmasi.dicatatOlehNama ?? "admin lain"} pada ${waktu(konfirmasi.dicatatPada)}: ${rupiah(konfirmasi.jumlahRp)}, bukti ${konfirmasi.nomorBukti}.`;
  return (
    <div className="card l-stack adm-kartu" aria-labelledby="judul-cod-putus">
      <h2 id="judul-cod-putus">Persetujuan admin kedua</h2>
      <p>{ringkas}</p>
      <div className="l-cluster">
        <button
          type="button"
          className={setuju === true ? "btn btn--primary" : "btn btn--secondary"}
          aria-pressed={setuju === true}
          onClick={() => {
            setSetuju(true);
            m.reset();
          }}
        >
          Setujui
        </button>
        <button
          type="button"
          className={setuju === false ? "btn btn--danger" : "btn btn--secondary"}
          aria-pressed={setuju === false}
          onClick={() => {
            setSetuju(false);
            m.reset();
          }}
        >
          Tolak
        </button>
      </div>
      {setuju !== null && (
        <FormTindakanUang
          key={String(setuju)}
          id="cod-putus"
          judul={setuju ? "Setujui konfirmasi tunai" : "Tolak konfirmasi tunai"}
          bahaya={!setuju}
          penjelasan={
            setuju
              ? "Pesanan menjadi lunas. Pastikan nomor bukti dan jumlah cocok dengan nota fisik."
              : "Konfirmasi ditolak dan pesanan kembali menunggu pembayaran tunai; tunai harus dicatat ulang."
          }
          labelTombol={setuju ? "Setujui & tandai lunas" : "Tolak konfirmasi"}
          sibuk={m.isPending}
          galat={m.error ? pesanGalat(m.error, "Gagal menyimpan keputusan.") : null}
          onKirim={(d) => {
            m.mutate({ ...d, setuju });
          }}
        />
      )}
    </div>
  );
}

const PILIHAN_ANTAR: readonly JenisKejadianAntar[] = ["GAGAL_ANTAR", "DITOLAK"];

function FormAntar({ p, onSelesai, onGagal }: PropsTindakan & { p: DetailPesananCodWeb }) {
  const [jenis, setJenis] = useState<JenisKejadianAntar>("GAGAL_ANTAR");
  const m = useMutation({
    mutationFn: (d: { alasan: string; kodeTotp: string }) =>
      apiCodPesanan.catatAntar(p.invoiceId, { ...d, jenis, versiSebelum: p.versi }),
    onSuccess: onSelesai,
    onError: onGagal,
  });
  const batal = jenis === "DITOLAK" || gagalAntarMembatalkan(p.jumlahGagalAntar, p.maksJadwalUlang);
  const saldo =
    p.saldoDipakaiRp > 0 ? ` Saldo ${rupiah(p.saldoDipakaiRp)} yang dipakai dikembalikan.` : "";
  const penjelasan =
    jenis === "DITOLAK"
      ? `Pembeli menolak barang saat diantar: pesanan DIBATALKAN, stok dilepas.${saldo} Ongkir tidak ditagih.`
      : batal
        ? `Ini gagal antar ke-${String(p.jumlahGagalAntar + 1)}, melebihi batas jadwal ulang: pesanan DIBATALKAN.${saldo} Ongkir tidak ditagih.`
        : `Gagal antar ke-${String(p.jumlahGagalAntar + 1)}: pesanan dijadwalkan ulang dan tetap menunggu pembayaran tunai.`;
  return (
    <FormTindakanUang
      id="cod-antar"
      judul="Catat gagal antar / penolakan"
      bahaya={batal}
      penjelasan={penjelasan}
      labelTombol={batal ? "Catat & batalkan pesanan" : "Catat gagal antar"}
      sibuk={m.isPending}
      galat={m.error ? pesanGalat(m.error, "Gagal mencatat kejadian antar.") : null}
      onKirim={(d) => {
        m.mutate(d);
      }}
    >
      <fieldset className="l-stack">
        <legend>Kejadian</legend>
        {PILIHAN_ANTAR.map((j) => (
          <label key={j} className="adm-centang">
            <input
              type="radio"
              name="jenis"
              value={j}
              checked={jenis === j}
              onChange={() => {
                setJenis(j);
                m.reset();
              }}
            />
            <span>{LABEL_JENIS_KEJADIAN[j]}</span>
          </label>
        ))}
      </fieldset>
    </FormTindakanUang>
  );
}
