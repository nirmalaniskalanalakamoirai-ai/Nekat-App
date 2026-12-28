// Panel "Laporan harian" (T-041; T-010 J-16, N-11): riwayat per tanggal, KPI hitungan tanpa uang, pratinjau isi
// WA ke owner, nominal uang hanya setelah kode authenticator (izin laporan.keuangan), unduh CSV aman.
// Server tetap menegakkan izin & TOTP; tampilan ini hanya menyembunyikan kontrol yang tidak boleh dipakai.
import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { apiLaporan, LABEL_JENIS_TINJAUAN } from "./api";
import { pesanGalat, waktu } from "./GrupUmum";
import {
  angka,
  biayaKirimTersedia,
  jumlahRupiah,
  label,
  LABEL_BIAYA_KIRIM_ESTIMASI,
  LABEL_ALASAN_BATAL,
  LABEL_PENANGGUNGAN,
  LABEL_KREDIT,
  LABEL_REKON,
  persenBp,
  rentangBawaan,
  rupiahTeks,
  tanggalPanjang,
  tanggalPendek,
  type HitunganLaporanWeb,
  type NominalLaporanWeb,
  type RingkasLaporanWeb,
} from "./laporan";
import { Paginasi } from "./Paginasi";
import "./laporan.css";

function unduhCsv(isi: string, nama: string) {
  const url = URL.createObjectURL(new Blob([isi], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = nama;
  a.click();
  URL.revokeObjectURL(url);
}

const kodeBersih = (v: string) => v.replace(/\D/g, "").slice(0, 6);

export function HalamanLaporan() {
  const [halaman, setHalaman] = useState(1);
  const [pilih, setPilih] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ["admin", "laporan", halaman],
    queryFn: () => apiLaporan.daftar(halaman),
  });
  const daftar = q.data?.laporan ?? [];
  const terpilih = daftar.find((l) => l.tanggal === pilih) ?? daftar[0] ?? null;

  return (
    <section className="l-stack" aria-labelledby="judul-laporan">
      <div className="adm-judul">
        <h1 id="judul-laporan">Laporan harian</h1>
      </div>
      <p className="adm-catatan">
        Disusun otomatis setiap hari pukul 06.07 WIB untuk tanggal kemarin. WhatsApp ke owner hanya
        berisi hitungan; angka uang hanya tampil di sini setelah kode authenticator.
      </p>
      {q.isPending && <div className="skeleton adm-skeleton" aria-label="Memuat" />}
      {q.error && (
        <p className="adm-galat" role="alert">
          {pesanGalat(q.error, "Gagal memuat laporan.")}
        </p>
      )}
      {q.data && daftar.length === 0 && (
        <p>Belum ada laporan. Laporan pertama muncul setelah job pukul 06.07 WIB berjalan.</p>
      )}
      {q.data && daftar.length > 0 && (
        <div className="lap-tata">
          <Riwayat
            daftar={daftar}
            terpilih={terpilih?.tanggal ?? null}
            onPilih={setPilih}
            total={q.data.total}
            halaman={halaman}
            onHalaman={setHalaman}
          />
          {terpilih && (
            <Detail key={terpilih.tanggal} l={terpilih} bolehNominal={q.data.bolehNominal} />
          )}
        </div>
      )}
      {q.data && daftar.length > 0 && (
        <Unduh terbaru={daftar[0]?.tanggal ?? null} bolehNominal={q.data.bolehNominal} />
      )}
    </section>
  );
}

function Riwayat(p: {
  daftar: RingkasLaporanWeb[];
  terpilih: string | null;
  onPilih: (t: string) => void;
  total: number;
  halaman: number;
  onHalaman: (h: number) => void;
}) {
  return (
    <section className="card adm-kartu l-stack lap-riwayat" aria-labelledby="judul-riwayat">
      <h2 id="judul-riwayat">Riwayat</h2>
      <table className="adm-tabel lap-tabel">
        <thead>
          <tr>
            <th scope="col">Tanggal</th>
            <th scope="col">Grup tutup</th>
            <th scope="col">Tercapai</th>
            <th scope="col">Pesanan lunas</th>
            <th scope="col">Tindakan</th>
          </tr>
        </thead>
        <tbody>
          {p.daftar.map((l) => {
            const aktif = l.tanggal === p.terpilih;
            return (
              <tr key={l.tanggal} className={aktif ? "lap-baris lap-baris--aktif" : "lap-baris"}>
                <td data-label="Tanggal">
                  <button
                    type="button"
                    className="btn btn--ghost lap-pilih tap"
                    aria-pressed={aktif}
                    onClick={() => {
                      p.onPilih(l.tanggal);
                    }}
                  >
                    {tanggalPendek(l.tanggal)}
                  </button>
                </td>
                <td data-label="Grup tutup">{angka(l.hitungan.grup.ditutup)}</td>
                <td data-label="Tercapai">{persenBp(l.hitungan.grup.tingkatTercapaiBp)}</td>
                <td data-label="Pesanan lunas">{angka(l.hitungan.pesanan.pesananLunas)}</td>
                <td data-label="Perlu tindakan">
                  {l.hitungan.wa.butirPerluTindakan > 0 ? (
                    <span className="chip lap-chip--tindak">
                      {angka(l.hitungan.wa.butirPerluTindakan)}
                    </span>
                  ) : (
                    "0"
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <Paginasi halaman={p.halaman} total={p.total} onGanti={p.onHalaman} />
    </section>
  );
}

function Angka({
  label: l,
  nilai,
  catatan,
}: {
  label: string;
  nilai: string;
  catatan?: string | undefined;
}) {
  return (
    <div className="lap-angka">
      <dt>{l}</dt>
      <dd>
        <span className="lap-angka__nilai">{nilai}</span>
        {catatan && <span className="adm-catatan lap-angka__catatan">{catatan}</span>}
      </dd>
    </div>
  );
}

function Detail({ l, bolehNominal }: { l: RingkasLaporanWeb; bolehNominal: boolean }) {
  const h = l.hitungan;
  return (
    <section className="l-stack lap-detail" aria-labelledby="judul-detail">
      <div className="adm-judul">
        <h2 id="judul-detail" className="lap-judul-tanggal">
          {tanggalPanjang(l.tanggal)}
        </h2>
        <span className="adm-catatan">Disusun {waktu(l.dibuatPada)} WIB</span>
      </div>
      {h.operasional.rekonsiliasi.status !== "SELESAI" && (
        <p className="adm-peringatan" role="status">
          Rekonsiliasi pembayaran tanggal ini{" "}
          {label(LABEL_REKON, h.operasional.rekonsiliasi.status).toLowerCase()}. Angka pesanan lunas
          bisa berubah setelah rekonsiliasi.
        </p>
      )}
      <div className="lap-kartu-grid">
        <KartuGrup h={h} />
        <KartuPesanan h={h} />
        <KartuOperasional h={h} />
        <KartuWa h={h} />
      </div>
      <KartuNominal
        tanggal={l.tanggal}
        boleh={bolehNominal}
        biayaTersedia={biayaKirimTersedia(l.hitungan)}
      />
    </section>
  );
}

function KartuGrup({ h }: { h: HitunganLaporanWeb }) {
  const g = h.grup;
  const alasan = Object.entries(g.batalPerAlasan);
  return (
    <section className="card adm-kartu l-stack" aria-labelledby="k-grup">
      <h3 id="k-grup">Grup</h3>
      <p className="lap-utama">
        <span className="lap-utama__nilai">{persenBp(g.tingkatTercapaiBp)}</span>
        <span className="adm-catatan">
          grup tercapai ({angka(g.tercapai)} dari {angka(g.ditutup)} grup tutup)
        </span>
      </p>
      <dl className="lap-angka-daftar">
        <Angka label="Grup dibuka" nilai={angka(g.dibuka)} />
        <Angka label="Peserta grup tercapai" nilai={angka(g.pesertaGrupTercapai)} />
        <Angka label="Lanjut harga satuan" nilai={angka(g.lanjutSatuan)} />
        <Angka label="Ditahan" nilai={angka(g.ditahan)} />
        <Angka label="Batal / gagal" nilai={angka(g.batal)} />
        {g.belumDievaluasi > 0 && (
          <Angka
            label="Belum dievaluasi"
            nilai={angka(g.belumDievaluasi)}
            catatan="cut-off belum diproses"
          />
        )}
      </dl>
      {alasan.length > 0 && (
        <ul className="adm-daftar lap-alasan" aria-label="Alasan batal">
          {alasan.map(([k, n]) => (
            <li key={k}>
              {label(LABEL_ALASAN_BATAL, k)}: <strong>{angka(n)}</strong>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function KartuPesanan({ h }: { h: HitunganLaporanWeb }) {
  const p = h.pesanan;
  const r = h.repeat;
  return (
    <section className="card adm-kartu l-stack" aria-labelledby="k-pesanan">
      <h3 id="k-pesanan">Pesanan & repeat</h3>
      <dl className="lap-angka-daftar">
        <Angka label="Pesanan lunas" nilai={angka(p.pesananLunas)} />
        <Angka label="Tagihan lunas" nilai={angka(p.tagihanLunas)} />
        <Angka label="Pembeli unik" nilai={angka(p.pembeliUnik)} />
        <Angka label="Pesanan selesai" nilai={angka(p.pesananSelesai)} />
        <Angka
          label={`Repeat rate ${String(r.jendelaHari)} hari`}
          nilai={persenBp(r.repeatRateBp)}
          catatan={`${angka(r.pembeliBerulang)} dari ${angka(r.pembeli)} pembeli selesai > 1 kali`}
        />
      </dl>
    </section>
  );
}

function KartuOperasional({ h }: { h: HitunganLaporanWeb }) {
  const o = h.operasional;
  const tinjauan = Object.entries(o.tinjauanTerbuka);
  const kredit = Object.entries(h.kreditSaldo);
  return (
    <section className="card adm-kartu l-stack" aria-labelledby="k-ops">
      <h3 id="k-ops">Perlu perhatian</h3>
      <dl className="lap-angka-daftar">
        <Angka
          label="Tinjauan terbuka"
          nilai={angka(o.tinjauanTerbukaTotal)}
          catatan="saat laporan disusun"
        />
        <Angka label="Grup ditahan" nilai={angka(o.grupDitahanTerbuka)} />
        <Angka label="Kiriman gagal (WA/picking)" nilai={angka(o.outboxGagalTotal)} />
        <Angka
          label="Rekonsiliasi pembayaran"
          nilai={label(LABEL_REKON, o.rekonsiliasi.status)}
          catatan={
            o.rekonsiliasi.status === "TIDAK_ADA"
              ? undefined
              : `${angka(o.rekonsiliasi.beda)} beda dari ${angka(o.rekonsiliasi.dicek)} dicek`
          }
        />
        <Angka label="Cek saldo ledger" nilai="Belum tersedia" />
      </dl>
      {tinjauan.length > 0 && (
        <ul className="adm-daftar lap-alasan" aria-label="Tinjauan terbuka per jenis">
          {tinjauan.map(([k, n]) => (
            <li key={k}>
              {LABEL_JENIS_TINJAUAN[k] ?? k}: <strong>{angka(n)}</strong>
            </li>
          ))}
        </ul>
      )}
      {kredit.length > 0 && (
        <ul className="adm-daftar lap-alasan" aria-label="Refund dan selisih">
          {kredit.map(([k, n]) => (
            <li key={k}>
              {label(LABEL_KREDIT, k)}: <strong>{angka(n)} entri</strong>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function KartuWa({ h }: { h: HitunganLaporanWeb }) {
  const [th, bl, hr] = h.tanggal.split("-").map(Number);
  const bulan = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "Mei",
    "Jun",
    "Jul",
    "Agu",
    "Sep",
    "Okt",
    "Nov",
    "Des",
  ];
  const tgl = `${String(hr)} ${bulan[(bl ?? 1) - 1] ?? ""} ${String(th)}`;
  return (
    <section className="card adm-kartu l-stack" aria-labelledby="k-wa">
      <h3 id="k-wa">WhatsApp ke owner</h3>
      <blockquote className="lap-wa">
        Laporan NEKAT tanggal {tgl} siap: {angka(h.wa.grupTutup)} grup tutup, {angka(h.wa.pesanan)}{" "}
        pesanan, {angka(h.wa.butirPerluTindakan)} butir perlu tindakan. Rincian di panel admin.
      </blockquote>
      <p className="adm-catatan">
        {h.wa.penerima > 0
          ? `Dikirim ke ${angka(h.wa.penerima)} admin penerima (di luar jam tenang). Tanpa nominal uang.`
          : "Tidak ada admin penerima: laporan hanya tersedia di panel. Periksa konfigurasi penerima laporan."}
      </p>
    </section>
  );
}

function KartuNominal({
  tanggal,
  boleh,
  biayaTersedia,
}: {
  tanggal: string;
  boleh: boolean;
  biayaTersedia: boolean;
}) {
  const [kode, setKode] = useState("");
  const [data, setData] = useState<NominalLaporanWeb | null>(null);
  const m = useMutation({
    mutationFn: () => apiLaporan.nominal(tanggal, kode),
    onSuccess: (r) => {
      setKode("");
      setData(r.nominal);
    },
  });
  // Sembunyikan lagi saat tab tidak terlihat (layar dibiarkan terbuka). `reset()` juga membuang hasil
  // mutasi (nominal) dari cache React Query, bukan hanya dari state tampilan.
  const reset = m.reset;
  useEffect(() => {
    const tutup = () => {
      if (document.visibilityState === "hidden") {
        setData(null);
        reset();
      }
    };
    document.addEventListener("visibilitychange", tutup);
    return () => {
      document.removeEventListener("visibilitychange", tutup);
    };
  }, [reset]);
  return (
    <section className="card adm-kartu l-stack lap-nominal" aria-labelledby="k-nominal">
      <div className="adm-judul">
        <h3 id="k-nominal">Angka uang</h3>
        {data && (
          <button
            type="button"
            className="btn btn--secondary"
            onClick={() => {
              setData(null);
              m.reset();
            }}
          >
            Sembunyikan
          </button>
        )}
      </div>
      {!boleh && (
        <p className="adm-catatan">
          Nilai tagihan, ongkir, dan refund hanya untuk peran berizin laporan keuangan (owner).
        </p>
      )}
      {boleh && !data && (
        <form
          className="l-cluster lap-form-kode"
          onSubmit={(e) => {
            e.preventDefault();
            m.mutate();
          }}
        >
          <label className="adm-field">
            <span>Kode authenticator (6 angka)</span>
            <input
              className="input adm-angka"
              name="kodeTotpNominal"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="\d{6}"
              maxLength={6}
              value={kode}
              onChange={(e) => {
                setKode(kodeBersih(e.target.value));
              }}
            />
          </label>
          <button className="btn btn--primary" disabled={!/^\d{6}$/.test(kode) || m.isPending}>
            {m.isPending ? "Memeriksa…" : "Tampilkan angka uang"}
          </button>
        </form>
      )}
      {m.error && !data && (
        <p className="adm-galat" role="alert">
          {pesanGalat(m.error, "Gagal menampilkan angka uang.")}
        </p>
      )}
      {data && (
        <dl className="lap-angka-daftar lap-angka-daftar--uang">
          <Angka label="Nilai tagihan lunas" nilai={rupiahTeks(data.tagihanLunas.totalRp)} />
          <Angka label="Saldo dipakai" nilai={rupiahTeks(data.tagihanLunas.saldoDipakaiRp)} />
          <Angka label="Ongkir ditagih" nilai={rupiahTeks(data.tagihanLunas.ongkirDitagihRp)} />
          <Angka label="Subsidi ongkir" nilai={rupiahTeks(data.tagihanLunas.subsidiOngkirRp)} />
          <Angka label="Biaya admin" nilai={rupiahTeks(data.tagihanLunas.biayaAdminRp)} />
          <Angka
            label="Refund & selisih ke saldo"
            nilai={rupiahTeks(jumlahRupiah(Object.values(data.kreditSaldoRp)))}
          />
          {data.biayaKirimPerOrder.status === "TERSEDIA" && (
            <>
              <Angka
                label={LABEL_BIAYA_KIRIM_ESTIMASI}
                nilai={
                  data.biayaKirimPerOrder.perOrderRp
                    ? rupiahTeks(data.biayaKirimPerOrder.perOrderRp)
                    : "—"
                }
                catatan={`estimasi biaya armada (kuotasi tarif, bukan biaya aktual) ${rupiahTeks(data.biayaKirimPerOrder.biayaKirimRp ?? "")} ÷ pesanan lunas grup tercapai`}
              />
              <Angka
                label="Ongkir ditanggung NEKAT"
                nilai={rupiahTeks(data.biayaKirimPerOrder.penanggunganTotalRp ?? "")}
              />
            </>
          )}
        </dl>
      )}
      {data?.biayaKirimPerOrder.status === "TERSEDIA" &&
        Object.keys(data.biayaKirimPerOrder.penanggunganOngkirRp ?? {}).length > 0 && (
          <ul className="adm-daftar lap-alasan" aria-label="Ongkir ditanggung NEKAT per alasan">
            {Object.entries(data.biayaKirimPerOrder.penanggunganOngkirRp ?? {}).map(([k, n]) => (
              <li key={k}>
                {label(LABEL_PENANGGUNGAN, k)}: <strong>{rupiahTeks(n)}</strong>
              </li>
            ))}
          </ul>
        )}
      {!biayaTersedia && (
        <p className="adm-catatan lap-belum">
          <strong>Biaya kirim per order: belum tersedia untuk tanggal ini.</strong> Laporan disusun
          sebelum biaya armada dan ongkir yang ditanggung NEKAT dicatat sistem.
        </p>
      )}
    </section>
  );
}

function Unduh({ terbaru, bolehNominal }: { terbaru: string | null; bolehNominal: boolean }) {
  const awal = rentangBawaan(terbaru);
  const [dari, setDari] = useState(awal?.dari ?? "");
  const [sampai, setSampai] = useState(awal?.sampai ?? "");
  const [nominal, setNominal] = useState(false);
  const [kode, setKode] = useState("");
  const m = useMutation({
    mutationFn: () => apiLaporan.unduh({ dari, sampai, nominal, kodeTotp: kode }),
    onSuccess: ({ isi }) => {
      setKode("");
      unduhCsv(isi, `laporan-harian-${dari}-${sampai}${nominal ? "-nominal" : ""}.csv`);
    },
  });
  const siap = dari !== "" && sampai !== "" && (!nominal || /^\d{6}$/.test(kode));
  return (
    <section className="card adm-kartu l-stack" aria-labelledby="judul-unduh">
      <h2 id="judul-unduh">Unduh CSV</h2>
      <form
        className="l-cluster lap-form-unduh"
        onSubmit={(e) => {
          e.preventDefault();
          m.mutate();
        }}
      >
        <label className="adm-field">
          <span>Dari tanggal</span>
          <input
            className="input"
            type="date"
            value={dari}
            onChange={(e) => {
              setDari(e.target.value);
            }}
          />
        </label>
        <label className="adm-field">
          <span>Sampai tanggal</span>
          <input
            className="input"
            type="date"
            value={sampai}
            onChange={(e) => {
              setSampai(e.target.value);
            }}
          />
        </label>
        {bolehNominal && (
          <label className="adm-centang">
            <input
              type="checkbox"
              checked={nominal}
              onChange={(e) => {
                setNominal(e.target.checked);
              }}
            />
            <span>Sertakan angka uang (butuh kode authenticator)</span>
          </label>
        )}
        {bolehNominal && nominal && (
          <label className="adm-field">
            <span>Kode authenticator</span>
            <input
              className="input adm-angka"
              name="kodeTotpUnduh"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="\d{6}"
              maxLength={6}
              value={kode}
              onChange={(e) => {
                setKode(kodeBersih(e.target.value));
              }}
            />
          </label>
        )}
        <button className="btn btn--secondary" disabled={!siap || m.isPending}>
          {m.isPending ? "Menyiapkan…" : "Unduh CSV"}
        </button>
      </form>
      <p className="adm-catatan">
        Maksimal 366 hari per unduhan. Setiap unduhan tercatat atas namamu.
      </p>
      {m.error && (
        <p className="adm-galat" role="alert">
          {pesanGalat(m.error, "Gagal mengunduh laporan.")}
        </p>
      )}
    </section>
  );
}
