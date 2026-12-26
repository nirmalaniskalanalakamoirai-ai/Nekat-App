// Panel operasi pembayaran (T-065): tutup tagihan untuk tinjauan nominal tidak cocok (TT-04/AG-02) dan lepas dana
// ditahan (AG-03), keduanya four-eyes — admin A mengajukan, admin LAIN memutus. Setiap tindakan: alasan wajib,
// kode authenticator baru, centang konfirmasi. Tombol hanya tampil bila server mengizinkan (boleh*); server tetap
// memeriksa izin, versi, pemutus ≠ pengaju, dan menghitung nominal sendiri. Tanpa PII pembeli.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { nilaiForm } from "./api";
import { rupiahDariIsian } from "./cod-pesanan";
import { FormTindakanUang, pesanGalat, rupiah, waktu } from "./GrupUmum";
import {
  apiOperasi,
  galatNominalKonfirmasi,
  LABEL_STATUS_PENGAJUAN,
  LABEL_SUMBER_DANA,
  LABEL_TINDAKAN,
  penjelasanTindakan,
  type DetailOperasiWeb,
  type PengajuanWeb,
  type TindakanPengajuan,
} from "./operasi-pembayaran";

export function PanelOperasiPembayaran({ tinjauanId }: { tinjauanId: string }) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["admin", "operasi", tinjauanId],
    queryFn: () => apiOperasi.detail(tinjauanId),
  });
  const [pesan, setPesan] = useState<string | null>(null);
  const selesai = (teks: string) => {
    setPesan(teks);
    void qc.invalidateQueries({ queryKey: ["admin", "operasi", tinjauanId] });
    void qc.invalidateQueries({ queryKey: ["admin", "tinjauan"] });
  };
  if (q.isPending) return <div className="skeleton adm-skeleton" aria-label="Memuat" />;
  if (q.error) {
    return (
      <p className="adm-galat" role="alert">
        {pesanGalat(q.error, "Gagal memuat detail operasi.")}
      </p>
    );
  }
  const d = q.data;
  return (
    <div className="l-stack">
      <Ringkasan d={d} />
      {pesan && (
        <p className="adm-peringatan" role="status">
          {pesan}
        </p>
      )}
      {d.menunggu && <KartuPengajuan p={d.menunggu} />}
      {d.bolehAjukan && <FormAjukan d={d} onSelesai={selesai} />}
      {d.bolehPutuskan && d.menunggu && <FormPutuskan d={d} p={d.menunggu} onSelesai={selesai} />}
      {d.menunggu?.diajukanOlehSaya && (
        <p className="adm-catatan">
          Kamu yang mengajukan. Pengajuan ini harus diputus admin lain (four-eyes).
        </p>
      )}
      {d.pengajuan.filter((p) => p.status !== "MENUNGGU_PERSETUJUAN").length > 0 && (
        <details>
          <summary>Riwayat pengajuan</summary>
          <ul className="l-stack">
            {d.pengajuan
              .filter((p) => p.status !== "MENUNGGU_PERSETUJUAN")
              .map((p) => (
                <li key={p.id}>
                  <KartuPengajuan p={p} />
                </li>
              ))}
          </ul>
        </details>
      )}
    </div>
  );
}

function Ringkasan({ d }: { d: DetailOperasiWeb }) {
  return (
    <dl className="adm-ringkas">
      {d.invoice && (
        <>
          <dt>Tagihan</dt>
          <dd>
            {d.invoice.nomor} · {d.invoice.status} · total {rupiah(d.invoice.totalRp)}
            {d.invoice.grup && (
              <>
                {" · "}
                <Link className="adm-tautan" to={`/admin/grup/${d.invoice.grup.id}`}>
                  Grup {d.invoice.grup.kode}
                </Link>
              </>
            )}
            {d.invoice.jenisPesanan === "INDIVIDU" && " · Beli sendiri"}
          </dd>
        </>
      )}
      {d.pembayaran && (
        <>
          <dt>Pembayaran</dt>
          <dd>
            {d.pembayaran.metode} · {d.pembayaran.status} · tagihan {rupiah(d.pembayaran.jumlahRp)}
            {d.pembayaran.paidAt && ` · dibayar ${waktu(d.pembayaran.paidAt)}`}
          </dd>
        </>
      )}
      {d.nominal && (
        <>
          <dt>Diterima Xendit</dt>
          <dd>
            {d.nominal.mataUang === "IDR"
              ? rupiah(d.nominal.jumlahGatewayRp)
              : `${String(d.nominal.jumlahGatewayRp)} ${d.nominal.mataUang}`}{" "}
            (tagihan {rupiah(d.nominal.jumlahDbRp)})
          </dd>
        </>
      )}
      {d.dana && (
        <>
          <dt>Dana ditahan</dt>
          <dd>
            {LABEL_SUMBER_DANA[d.dana.sumber] ?? d.dana.sumber} · {rupiah(d.dana.jumlahRp)}
          </dd>
        </>
      )}
      {d.statusAkunPembayar && (
        <>
          <dt>Status akun pembayar</dt>
          <dd>{d.statusAkunPembayar}</dd>
        </>
      )}
    </dl>
  );
}

function KartuPengajuan({ p }: { p: PengajuanWeb }) {
  return (
    <div className="card l-stack adm-kartu">
      <div className="adm-judul">
        <h3>{LABEL_TINDAKAN[p.tindakan]}</h3>
        <span className="chip">{LABEL_STATUS_PENGAJUAN[p.status] ?? p.status}</span>
      </div>
      <p>
        Ke Poin NEKAT: {rupiah(p.jumlahRp)} · diajukan {p.diajukanOlehNama ?? "admin"} pada{" "}
        {waktu(p.diajukanPada)}
      </p>
      <p className="adm-catatan">Alasan: {p.alasanAjukan}</p>
      {p.diputusPada && (
        <p className="adm-catatan">
          Diputus {p.diputusOlehNama ?? "admin"} pada {waktu(p.diputusPada)}
          {p.alasanPutus ? `: ${p.alasanPutus}` : ""}
        </p>
      )}
    </div>
  );
}

function FormAjukan({ d, onSelesai }: { d: DetailOperasiWeb; onSelesai: (teks: string) => void }) {
  const pilihan: TindakanPengajuan[] =
    d.kelompok === "LEPAS_DANA" ? ["LEPAS_DANA"] : ["TERIMA_NOMINAL", "KEMBALIKAN_KE_SALDO"];
  const [tindakan, setTindakan] = useState<TindakanPengajuan | null>(
    pilihan.length === 1 ? (pilihan[0] ?? null) : null,
  );
  const [galatIsian, setGalatIsian] = useState<string | null>(null);
  const m = useMutation({
    mutationFn: (x: { alasan: string; kodeTotp: string; jumlahDiterimaRp: number | null }) => {
      const dasar = { versiSebelum: d.tinjauan.versi, alasan: x.alasan, kodeTotp: x.kodeTotp };
      if (tindakan === "LEPAS_DANA" || tindakan === null) {
        return apiOperasi.ajukanLepas(d.tinjauan.id, dasar);
      }
      return apiOperasi.ajukanTutup(d.tinjauan.id, {
        ...dasar,
        tindakan,
        jumlahDiterimaRp: x.jumlahDiterimaRp ?? 0,
      });
    },
    onSuccess: () => {
      onSelesai("Pengajuan terkirim. Menunggu persetujuan admin lain.");
    },
  });
  const rencana = tindakan ? d.rencana[tindakan] : undefined;
  return (
    <div className="l-stack">
      {pilihan.length > 1 && (
        <div className="l-cluster" role="group" aria-label="Pilih tindakan">
          {pilihan.map((t) => (
            <button
              key={t}
              type="button"
              className={tindakan === t ? "btn btn--primary" : "btn btn--secondary"}
              aria-pressed={tindakan === t}
              disabled={d.rencana[t]?.boleh === false}
              onClick={() => {
                setTindakan(t);
                m.reset();
                setGalatIsian(null);
              }}
            >
              {LABEL_TINDAKAN[t]}
            </button>
          ))}
        </div>
      )}
      {pilihan
        .filter((t) => d.rencana[t]?.boleh === false)
        .map((t) => (
          <p key={t} className="adm-catatan">
            {LABEL_TINDAKAN[t]}: {d.rencana[t]?.alasanTidakBoleh}
          </p>
        ))}
      {tindakan && rencana?.boleh !== false && (
        <FormTindakanUang
          key={tindakan}
          id={`operasi-ajukan-${tindakan}`}
          judul={`Ajukan: ${LABEL_TINDAKAN[tindakan]}`}
          penjelasan={`${penjelasanTindakan(tindakan, rencana?.jumlahSaldoRp ?? null)} Setelah diajukan, admin LAIN harus menyetujui.`}
          labelTombol="Ajukan"
          sibuk={m.isPending}
          galat={galatIsian ?? (m.error ? pesanGalat(m.error, "Gagal mengajukan.") : null)}
          onKirim={(x, f) => {
            if (tindakan === "LEPAS_DANA") {
              m.mutate({ ...x, jumlahDiterimaRp: null });
              return;
            }
            const teks = nilaiForm(f, "jumlahDiterimaRp");
            const g = galatNominalKonfirmasi(teks, d.nominal?.jumlahGatewayRp ?? null);
            if (g !== null) {
              setGalatIsian(g);
              return;
            }
            setGalatIsian(null);
            m.mutate({ ...x, jumlahDiterimaRp: rupiahDariIsian(teks) });
          }}
        >
          {tindakan !== "LEPAS_DANA" && (
            <label className="adm-field">
              <span>Nominal diterima menurut dasbor Xendit (Rp)</span>
              <input
                className="input adm-angka"
                name="jumlahDiterimaRp"
                inputMode="numeric"
                required
              />
            </label>
          )}
        </FormTindakanUang>
      )}
    </div>
  );
}

function FormPutuskan({
  d,
  p,
  onSelesai,
}: {
  d: DetailOperasiWeb;
  p: PengajuanWeb;
  onSelesai: (teks: string) => void;
}) {
  const [setuju, setSetuju] = useState<boolean | null>(null);
  const m = useMutation({
    mutationFn: (x: { alasan: string; kodeTotp: string; setuju: boolean }) =>
      apiOperasi.putuskan(d.tinjauan.id, d.kelompok, {
        ...x,
        versiSebelum: d.tinjauan.versi,
        pengajuanId: p.id,
      }),
    onSuccess: (h) => {
      onSelesai(
        h.status === "DISETUJUI"
          ? `Disetujui. ${rupiah(h.jumlahSaldoRp)} masuk Poin NEKAT pembayar${h.statusInvoice === "LUNAS" ? "; tagihan lunas" : ""}.`
          : "Pengajuan ditolak. Tinjauan tetap terbuka.",
      );
    },
  });
  return (
    <div className="card l-stack adm-kartu" aria-labelledby={`putus-${p.id}`}>
      <h3 id={`putus-${p.id}`}>Persetujuan admin kedua</h3>
      <p>{penjelasanTindakan(p.tindakan, p.jumlahRp)}</p>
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
          id={`operasi-putus-${p.id}`}
          judul={setuju ? "Setujui pengajuan" : "Tolak pengajuan"}
          bahaya={!setuju}
          penjelasan={
            setuju
              ? "Uang dipindahkan sekarang dan tinjauan ditutup. Pastikan bukti di dasbor Xendit cocok."
              : "Tidak ada uang yang dipindahkan. Tinjauan tetap terbuka untuk pengajuan baru."
          }
          labelTombol={setuju ? "Setujui" : "Tolak"}
          sibuk={m.isPending}
          galat={m.error ? pesanGalat(m.error, "Gagal memutus pengajuan.") : null}
          onKirim={(x) => {
            m.mutate({ ...x, setuju });
          }}
        />
      )}
    </div>
  );
}
