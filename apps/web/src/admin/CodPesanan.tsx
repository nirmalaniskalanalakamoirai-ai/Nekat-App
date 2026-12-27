// Panel penyelesaian pesanan COD (T-052b; API T-051, docs/flow/pembayaran.md §10.3, §12.4):
// daftar pesanan COD terbuka, detail + garis waktu, dan tiga tindakan berisiko (alasan wajib + kode
// authenticator baru + kunci versi): tunai diterima, putuskan konfirmasi tunai (admin LAIN, K-60), gagal antar /
// ditolak. Tanpa PII: hanya data yang dikirim server (tanpa nama/alamat/HP pembeli). Tidak ada tindakan
// "tagih ongkir" (K-55). Tombol hanya tampil bila server mengizinkan (boleh*); server tetap memeriksa semuanya.
// T-063 (keputusan.md §17 sementara): jadwal ulang setelah gagal antar (IND-04; CD-09 tanpa otomatis), barang
// kembali ke gudang setelah batal (IND-05), selisih tunai piutang/kerugian dengan persetujuan owner lain (AC-02).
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
  type JenisSelisihTunai,
  LABEL_JENIS_SELISIH,
  LABEL_STATUS_PAKET_COD,
  labelSlotPasca,
  type SaringanCod,
  type SelisihTunaiWeb,
  type SlotPascaKirimWeb,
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
      <PerluRetur />
    </section>
  );
}

/** T-063 IND-05: pesanan batal yang barangnya sudah dikemas/diantar dan belum dicatat kembali ke gudang. */
function PerluRetur() {
  const q = useQuery({ queryKey: [...KUNCI, "retur"], queryFn: () => apiCodPesanan.perluRetur() });
  if (!q.data || q.data.pesanan.length === 0) return null;
  return (
    <div className="card l-stack adm-kartu" aria-labelledby="judul-cod-retur">
      <h2 id="judul-cod-retur">Barang perlu dicatat kembali ke gudang</h2>
      <p className="adm-catatan">
        Pesanan ini sudah dibatalkan tetapi paketnya sudah dikemas atau diantar. Buka pesanan lalu
        catat barang kembali setelah diterima petugas gudang.
      </p>
      <ul className="adm-daftar">
        {q.data.pesanan.map((x) => (
          <li key={x.invoiceId}>
            <Link className="adm-tautan" to={`/admin/cod/pesanan/${x.invoiceId}`}>
              {x.nomor}
            </Link>{" "}
            · {labelDari(LABEL_STATUS_PAKET_COD, x.statusPaket)} · {labelSlotPasca(x.slot)}
          </li>
        ))}
      </ul>
    </div>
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
      {r.bolehBatalkan === true && (
        <FormBatalManual key={`batal:${p.versi}`} p={p} onSelesai={selesai} onGagal={gagal} />
      )}
      {r.bolehJadwalUlang === true && (
        <FormJadwalUlang
          key={`jadwal:${p.versi}`}
          p={p}
          calon={r.calonSlotJadwalUlang ?? []}
          onSelesai={selesai}
          onGagal={gagal}
        />
      )}
      {r.bolehCatatSelisih === true && (
        <FormSelisih key={`selisih:${p.versi}`} p={p} onSelesai={selesai} onGagal={gagal} />
      )}
      {r.bolehPutuskanSelisih === true && p.pascaKirim?.selisihMenunggu && (
        <FormPutuskanSelisih
          key={`selisih-putus:${p.versi}:${p.pascaKirim.selisihMenunggu.id}`}
          invoiceId={p.invoiceId}
          versi={p.versi}
          selisih={p.pascaKirim.selisihMenunggu}
          onSelesai={selesai}
          onGagal={gagal}
        />
      )}
      {r.bolehRetur === true && (
        <FormRetur key={`retur:${p.versi}`} p={p} onSelesai={selesai} onGagal={gagal} />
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
        {p.pascaKirim?.paket && (
          <>
            <dt>Paket</dt>
            <dd>
              {labelDari(LABEL_STATUS_PAKET_COD, p.pascaKirim.paket.status)}
              {p.pascaKirim.jumlahJadwalUlang > 0
                ? ` · dijadwalkan ulang ${String(p.pascaKirim.jumlahJadwalUlang)}×`
                : ""}
            </dd>
          </>
        )}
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
      penjelasan={`Catat tunai yang diterima kurir: harus sama dengan sisa bayar ${rupiah(p.sisaBayarRp)}. Tunai kurang dicatat lewat "Catat selisih tunai". ${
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
            `Jumlah ${rupiah(jumlahRp)} berbeda dengan sisa bayar ${rupiah(p.sisaBayarRp)}. Bila tunai kurang, pakai "Catat selisih tunai".`,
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

// T-072 K-54: pesanan COD yang sudah dibuat tetap COD; admin boleh membatalkan manual dengan alasan.
function FormBatalManual({ p, onSelesai, onGagal }: PropsTindakan & { p: DetailPesananCodWeb }) {
  const m = useMutation({
    mutationFn: (d: { alasan: string; kodeTotp: string }) =>
      apiCodPesanan.batalkan(p.invoiceId, { ...d, versiSebelum: p.versi }),
    onSuccess: onSelesai,
    onError: onGagal,
  });
  const saldo =
    p.saldoDipakaiRp > 0 ? ` Saldo ${rupiah(p.saldoDipakaiRp)} yang dipakai dikembalikan.` : "";
  return (
    <FormTindakanUang
      id="cod-batal-manual"
      judul="Batalkan pesanan COD"
      bahaya
      penjelasan={`Pesanan DIBATALKAN oleh NEKAT, stok dilepas.${saldo} Ongkir tidak ditagih dan tidak dihitung ke KPI COD pembeli. Hanya sebelum barang berangkat; sesudah dikirim, catat gagal antar / penolakan. Alasan tercatat di log.`}
      labelTombol="Batalkan pesanan"
      sibuk={m.isPending}
      galat={m.error ? pesanGalat(m.error, "Gagal membatalkan pesanan.") : null}
      onKirim={(d) => {
        m.mutate(d);
      }}
    />
  );
}

// ---------- T-063 ----------

function FormJadwalUlang({
  p,
  calon,
  onSelesai,
  onGagal,
}: PropsTindakan & { p: DetailPesananCodWeb; calon: readonly SlotPascaKirimWeb[] }) {
  const m = useMutation({
    mutationFn: (d: { alasan: string; kodeTotp: string; slotTujuanId: string }) =>
      apiCodPesanan.jadwalUlang(p.invoiceId, { ...d, versiSebelum: p.versi }),
    onSuccess: onSelesai,
    onError: onGagal,
  });
  if (calon.length === 0) {
    return (
      <p className="adm-peringatan" role="status">
        Belum ada slot lain di zona ini untuk menjadwalkan ulang. Buka slot baru lebih dulu.
      </p>
    );
  }
  return (
    <FormTindakanUang
      id="cod-jadwal-ulang"
      judul="Jadwalkan ulang pengantaran"
      penjelasan="Paket kembali ke tahap dikemas dan masuk daftar antar slot baru. Pesanan tetap menunggu pembayaran tunai; pembeli mendapat WA jadwal baru. Tidak ada jadwal ulang otomatis (batas jadwal ulang belum diisi pemilik)."
      labelTombol="Jadwalkan ulang"
      sibuk={m.isPending}
      galat={m.error ? pesanGalat(m.error, "Gagal menjadwalkan ulang.") : null}
      onKirim={(d, f) => {
        m.mutate({ ...d, slotTujuanId: nilaiForm(f, "slotTujuanId") });
      }}
    >
      <label className="adm-field">
        <span>Slot baru (zona sama, sesudah slot sekarang)</span>
        <select className="input" name="slotTujuanId" required>
          {calon.map((s) => (
            <option key={s.id} value={s.id}>
              {labelSlotPasca(s)}
              {s.status === "DITUTUP" ? " · sudah cut-off" : ""}
            </option>
          ))}
        </select>
      </label>
    </FormTindakanUang>
  );
}

function FormRetur({ p, onSelesai, onGagal }: PropsTindakan & { p: DetailPesananCodWeb }) {
  const m = useMutation({
    mutationFn: (d: { alasan: string; kodeTotp: string }) =>
      apiCodPesanan.retur(p.invoiceId, { ...d, versiSebelum: p.versi }),
    onSuccess: onSelesai,
    onError: onGagal,
  });
  const lokal = p.pascaKirim?.sumberStokRetur !== "GUDANG";
  return (
    <FormTindakanUang
      id="cod-retur"
      judul="Barang kembali ke gudang"
      penjelasan={
        lokal
          ? "Catat setelah barang benar-benar diterima kembali di gudang. Status paket menjadi KEMBALI. Stok tidak ditambah otomatis: pesanan masuk antrean tinjauan, lalu hitung ulang stok di menu Stok."
          : "Catat setelah barang benar-benar diterima kembali di gudang. Status paket menjadi KEMBALI; stok di sistem Gudang dikoreksi manual (masuk antrean tinjauan)."
      }
      labelTombol="Catat barang kembali"
      sibuk={m.isPending}
      galat={m.error ? pesanGalat(m.error, "Gagal mencatat barang kembali.") : null}
      onKirim={(d) => {
        m.mutate(d);
      }}
    />
  );
}

const PILIHAN_SELISIH: readonly JenisSelisihTunai[] = ["PIUTANG", "KERUGIAN"];

function FormSelisih({ p, onSelesai, onGagal }: PropsTindakan & { p: DetailPesananCodWeb }) {
  const [galatIsian, setGalatIsian] = useState<string | null>(null);
  const [jenis, setJenis] = useState<JenisSelisihTunai>("PIUTANG");
  const m = useMutation({
    mutationFn: (d: {
      alasan: string;
      kodeTotp: string;
      jumlahDiterimaRp: number;
      nomorBukti: string;
    }) => apiCodPesanan.catatSelisih(p.invoiceId, { ...d, jenis, versiSebelum: p.versi }),
    onSuccess: onSelesai,
    onError: onGagal,
  });
  return (
    <FormTindakanUang
      id="cod-selisih"
      judul="Catat selisih tunai"
      penjelasan={`Untuk tunai yang diterima KURANG dari sisa bayar ${rupiah(p.sisaBayarRp)}. Selisihnya dicatat sebagai piutang atau kerugian (bukan beban pembeli) dan pesanan baru lunas setelah disetujui owner lain.`}
      labelTombol="Catat selisih"
      sibuk={m.isPending}
      galat={galatIsian ?? (m.error ? pesanGalat(m.error, "Gagal mencatat selisih tunai.") : null)}
      onKirim={(d, f) => {
        const teks = nilaiForm(f, "jumlahDiterimaRp").trim();
        const jumlah = teks === "0" ? 0 : rupiahDariIsian(teks);
        const nomorBukti = nomorBuktiDariIsian(nilaiForm(f, "nomorBukti"));
        if (jumlah === null || jumlah >= p.sisaBayarRp) {
          setGalatIsian(
            `Isi tunai yang diterima dalam rupiah, kurang dari sisa bayar ${rupiah(p.sisaBayarRp)}.`,
          );
          return;
        }
        if (nomorBukti === null) {
          setGalatIsian("Nomor bukti 3–64 karakter: huruf, angka, / . _ -");
          return;
        }
        setGalatIsian(null);
        m.mutate({ ...d, jumlahDiterimaRp: jumlah, nomorBukti });
      }}
    >
      <label className="adm-field">
        <span>Tunai yang benar-benar diterima (Rp)</span>
        <input className="input adm-angka" name="jumlahDiterimaRp" inputMode="numeric" required />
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
      <fieldset className="l-stack">
        <legend>Dicatat sebagai</legend>
        {PILIHAN_SELISIH.map((j) => (
          <label key={j} className="adm-centang">
            <input
              type="radio"
              name="jenisSelisih"
              value={j}
              checked={jenis === j}
              onChange={() => {
                setJenis(j);
              }}
            />
            <span>{LABEL_JENIS_SELISIH[j]}</span>
          </label>
        ))}
      </fieldset>
    </FormTindakanUang>
  );
}

function FormPutuskanSelisih({
  invoiceId,
  versi,
  selisih,
  onSelesai,
  onGagal,
}: PropsTindakan & { invoiceId: string; versi: string; selisih: SelisihTunaiWeb }) {
  const [setuju, setSetuju] = useState<boolean | null>(null);
  const m = useMutation({
    mutationFn: (d: { alasan: string; kodeTotp: string; setuju: boolean }) =>
      apiCodPesanan.putuskanSelisih(invoiceId, {
        ...d,
        versiSebelum: versi,
        selisihId: selisih.id,
      }),
    onSuccess: onSelesai,
    onError: onGagal,
  });
  const ringkas = `Dicatat ${selisih.dicatatOlehNama ?? "admin lain"} pada ${waktu(selisih.dicatatPada)}: diterima ${rupiah(selisih.jumlahDiterimaRp)} dari ${rupiah(selisih.sisaBayarRp)}, selisih ${rupiah(selisih.selisihRp)} (${labelDari(LABEL_JENIS_SELISIH, selisih.jenis)}), bukti ${selisih.nomorBukti}.`;
  return (
    <div className="card l-stack adm-kartu" aria-labelledby="judul-cod-selisih-putus">
      <h2 id="judul-cod-selisih-putus">Persetujuan owner: selisih tunai</h2>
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
          id="cod-selisih-putus"
          judul={setuju ? "Setujui selisih tunai" : "Tolak selisih tunai"}
          bahaya={!setuju}
          penjelasan={
            setuju
              ? "Pesanan menjadi lunas dan selisih tercatat sebagai piutang/kerugian. Pembeli tidak ditagih lagi."
              : "Catatan ditolak; pesanan kembali menunggu pembayaran tunai dan perlu dicatat ulang."
          }
          labelTombol={setuju ? "Setujui & tandai lunas" : "Tolak catatan"}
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
