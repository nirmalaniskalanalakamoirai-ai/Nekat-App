// Panel COD (T-034): status bayar di tempat per akun + cabut manual (alasan wajib, kode authenticator baru),
// nilai KPI mingguan (versi baru, tercatat), batas per pesanan (hanya dibaca: keputusan §2).
// Tidak ada tombol "beri COD": COD hanya aktif lewat evaluasi KPI 3 minggu berturut-turut.
// T-072 K-53: tandai / lepas "blokir COD" (akun diblokir tidak bisa lolos lagi sampai blokir dilepas).
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { nilaiForm, normalisasiHp } from "./api";
import {
  apiCod,
  bpDariIsian,
  hitunganDariIsian,
  KATEGORI_COD_WEB,
  LABEL_KATEGORI_COD,
  LABEL_LOG_COD,
  persenTampil,
  type AmbangCodWeb,
  type NilaiKpiCodWeb,
} from "./cod";
import { FormTindakanUang, pesanGalat, rupiah, waktu } from "./GrupUmum";
import { Paginasi } from "./Paginasi";

export function HalamanCod() {
  return (
    <section className="l-stack" aria-labelledby="judul-cod">
      <h1 id="judul-cod">Bayar di tempat (COD)</h1>
      <p className="adm-catatan">
        COD hanya untuk pesanan Beli sendiri yang diantar ke rumah, oleh akun yang lolos evaluasi
        KPI 3 minggu berturut-turut. Gagal satu minggu → COD dicabut otomatis dan hitungan mulai
        lagi.
      </p>
      <PanelKpi />
      <DaftarAkunCod />
    </section>
  );
}

function teksNilai(n: NilaiKpiCodWeb): string[] {
  return [
    `Minimal ${String(n.minPesananSelesai)} pesanan selesai per minggu`,
    `Tingkat sukses minimal ${persenTampil(n.minSuksesBp)}`,
    `Maksimal ${String(n.maksPenolakan)} penolakan barang saat diantar`,
    `Maksimal ${String(n.maksBatalSetelahKirim)} pembatalan setelah barang dikirim`,
  ];
}

function PanelKpi() {
  const q = useQuery({ queryKey: ["admin", "cod", "ambang"], queryFn: apiCod.ambang });
  const [ubah, setUbah] = useState(false);
  if (q.isPending) return <div className="skeleton adm-skeleton" aria-label="Memuat" />;
  if (q.error) {
    return (
      <p className="adm-galat" role="alert">
        {pesanGalat(q.error, "Gagal memuat nilai KPI COD.")}
      </p>
    );
  }
  const d = q.data;
  return (
    <div className="card l-stack adm-kartu" aria-labelledby="judul-kpi-cod">
      <h2 id="judul-kpi-cod">Nilai KPI mingguan</h2>
      {d.berlaku ? (
        <>
          <ul>
            {teksNilai(d.berlaku).map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
          <p className="adm-catatan">
            Berlaku sejak {waktu(d.berlaku.berlakuMulai)} ·{" "}
            {d.berlaku.sumber === "BAWAAN_KEPUTUSAN"
              ? "nilai keputusan pemilik (usulan §2)"
              : `diubah ${d.berlaku.dibuatOlehNama ?? "admin"}`}
            {d.berlaku.alasan ? ` · ${d.berlaku.alasan}` : ""}
          </p>
        </>
      ) : (
        <p className="adm-peringatan" role="status">
          Belum ada nilai KPI. Evaluasi mingguan tidak bisa berjalan sampai nilai diisi.
        </p>
      )}
      <p>
        Batas per pesanan:{" "}
        <strong>
          {d.batasRp === null ? "belum diisi (COD tidak tersedia)" : rupiah(d.batasRp)}
        </strong>{" "}
        <span className="adm-catatan">
          (keputusan pemilik; dibandingkan dengan total sebelum Poin NEKAT. Tidak diubah dari
          panel.)
        </span>
      </p>
      {d.bolehUbah && !ubah && (
        <button
          type="button"
          className="btn btn--secondary"
          onClick={() => {
            setUbah(true);
          }}
        >
          Ubah nilai KPI
        </button>
      )}
      {d.bolehUbah && ubah && (
        <FormUbahKpi
          berlaku={d.berlaku}
          usulan={d.usulan}
          onTutup={() => {
            setUbah(false);
          }}
        />
      )}
      {d.riwayat.length > 1 && (
        <details>
          <summary>Riwayat nilai KPI ({d.riwayat.length})</summary>
          <table className="adm-tabel">
            <thead>
              <tr>
                <th scope="col">Berlaku sejak</th>
                <th scope="col">Nilai</th>
                <th scope="col">Oleh · alasan</th>
              </tr>
            </thead>
            <tbody>
              {d.riwayat.map((a) => (
                <tr key={a.id}>
                  <td data-label="Berlaku sejak">{waktu(a.berlakuMulai)}</td>
                  <td data-label="Nilai">{teksNilai(a).join(" · ")}</td>
                  <td data-label="Oleh · alasan">
                    {a.sumber === "BAWAAN_KEPUTUSAN"
                      ? "Keputusan pemilik"
                      : (a.dibuatOlehNama ?? "—")}
                    {a.alasan ? ` · ${a.alasan}` : ""}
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

function FormUbahKpi({
  berlaku,
  usulan,
  onTutup,
}: {
  berlaku: AmbangCodWeb | null;
  usulan: NilaiKpiCodWeb;
  onTutup: () => void;
}) {
  const qc = useQueryClient();
  const [galatIsian, setGalatIsian] = useState<string | null>(null);
  const m = useMutation({
    mutationFn: apiCod.simpanAmbang,
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["admin", "cod"] });
      onTutup();
    },
  });
  const awal = berlaku ?? usulan;
  return (
    <FormTindakanUang
      id="ubah-kpi-cod"
      judul="Ubah nilai KPI COD"
      penjelasan={`Nilai baru disimpan sebagai versi baru (versi lama tetap tercatat) dan berlaku mulai minggu evaluasi berikutnya (Senin 00.00 WIB); minggu yang sedang berjalan tetap dinilai dengan nilai lama. Hanya owner yang bisa mengubah nilai KPI. Usulan keputusan: ${teksNilai(usulan).join("; ")}.`}
      labelTombol="Simpan nilai KPI"
      sibuk={m.isPending}
      galat={galatIsian ?? (m.error ? pesanGalat(m.error, "Gagal menyimpan nilai KPI.") : null)}
      onKirim={(d, f) => {
        const minPesananSelesai = hitunganDariIsian(nilaiForm(f, "minPesananSelesai"));
        const minSuksesBp = bpDariIsian(nilaiForm(f, "minSukses"));
        const maksPenolakan = hitunganDariIsian(nilaiForm(f, "maksPenolakan"));
        const maksBatalSetelahKirim = hitunganDariIsian(nilaiForm(f, "maksBatal"));
        if (
          minPesananSelesai === null ||
          minSuksesBp === null ||
          maksPenolakan === null ||
          maksBatalSetelahKirim === null
        ) {
          setGalatIsian(
            "Isi semua nilai dengan angka bulat 0–1000; tingkat sukses 0–100 (boleh 2 angka desimal).",
          );
          return;
        }
        setGalatIsian(null);
        m.mutate({
          ...d,
          versiSebelumId: berlaku?.id ?? null,
          minPesananSelesai,
          minSuksesBp,
          maksPenolakan,
          maksBatalSetelahKirim,
        });
      }}
    >
      <label className="adm-field">
        <span>Minimal pesanan selesai per minggu</span>
        <input
          className="input adm-angka"
          name="minPesananSelesai"
          inputMode="numeric"
          defaultValue={String(awal.minPesananSelesai)}
          required
        />
      </label>
      <label className="adm-field">
        <span>Tingkat sukses minimal (%)</span>
        <input
          className="input adm-angka"
          name="minSukses"
          inputMode="decimal"
          defaultValue={persenTampil(awal.minSuksesBp).replace("%", "")}
          required
        />
      </label>
      <label className="adm-field">
        <span>Maksimal penolakan barang saat diantar</span>
        <input
          className="input adm-angka"
          name="maksPenolakan"
          inputMode="numeric"
          defaultValue={String(awal.maksPenolakan)}
          required
        />
      </label>
      <label className="adm-field">
        <span>Maksimal pembatalan setelah barang dikirim</span>
        <input
          className="input adm-angka"
          name="maksBatal"
          inputMode="numeric"
          defaultValue={String(awal.maksBatalSetelahKirim)}
          required
        />
      </label>
    </FormTindakanUang>
  );
}

function DaftarAkunCod() {
  const [kategori, setKategori] = useState("LAYAK");
  const [hp, setHp] = useState("");
  const [halaman, setHalaman] = useState(1);
  const [dipilih, setDipilih] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ["admin", "cod", "daftar", kategori, hp, halaman],
    queryFn: () =>
      hp ? apiCod.cari(hp, halaman) : apiCod.daftar({ ...(kategori ? { kategori } : {}), halaman }),
  });
  return (
    <div className="l-stack">
      <h2>Status COD akun</h2>
      <div className="l-cluster">
        <label className="adm-field">
          <span>Status</span>
          <select
            className="input"
            value={kategori}
            disabled={hp !== ""}
            onChange={(e) => {
              setKategori(e.target.value);
              setHalaman(1);
            }}
          >
            <option value="">Semua yang punya status</option>
            {KATEGORI_COD_WEB.map((k) => (
              <option key={k} value={k}>
                {LABEL_KATEGORI_COD[k]}
              </option>
            ))}
          </select>
        </label>
        {q.data?.bolehCariHp && (
          <form
            className="l-cluster"
            onSubmit={(e) => {
              e.preventDefault();
              setHp(normalisasiHp(nilaiForm(new FormData(e.currentTarget), "hp")));
              setHalaman(1);
            }}
          >
            <label className="adm-field">
              <span>Cari nomor HP (persis)</span>
              <input className="input" name="hp" inputMode="tel" placeholder="0812…" />
            </label>
            <button className="btn btn--secondary">Cari</button>
            {hp && (
              <button
                type="button"
                className="btn btn--ghost"
                onClick={() => {
                  setHp("");
                }}
              >
                Hapus pencarian
              </button>
            )}
          </form>
        )}
      </div>
      {q.isPending && <div className="skeleton adm-skeleton" aria-label="Memuat" />}
      {q.error && (
        <p className="adm-galat" role="alert">
          {pesanGalat(q.error, "Gagal memuat status COD.")}
        </p>
      )}
      {q.data && q.data.akun.length > 0 && (
        <table className="adm-tabel">
          <thead>
            <tr>
              <th scope="col">Akun</th>
              <th scope="col">Status COD</th>
              <th scope="col">Minggu lolos berturut</th>
              <th scope="col">Diubah</th>
              <th scope="col">Tindakan</th>
            </tr>
          </thead>
          <tbody>
            {q.data.akun.map((a) => (
              <tr key={a.akunId}>
                <td data-label="Akun">
                  {a.hpSamar ?? `Akun …${a.akunId.slice(-6)}`}
                  {a.statusAkun !== "AKTIF" ? ` (${a.statusAkun.toLowerCase()})` : ""}
                </td>
                <td data-label="Status COD">{LABEL_KATEGORI_COD[a.kategori]}</td>
                <td data-label="Minggu lolos berturut">{a.mingguLolosBerturut}</td>
                <td data-label="Diubah">{waktu(a.diubahPada)}</td>
                <td data-label="Tindakan">
                  <button
                    type="button"
                    className="btn btn--secondary"
                    onClick={() => {
                      setDipilih(a.akunId);
                    }}
                  >
                    Detail
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {q.data?.akun.length === 0 && <p>Tidak ada akun.</p>}
      {q.data && <Paginasi halaman={halaman} total={q.data.total} onGanti={setHalaman} />}
      {dipilih && (
        <DetailAkunCod
          key={dipilih}
          akunId={dipilih}
          onTutup={() => {
            setDipilih(null);
          }}
        />
      )}
    </div>
  );
}

function DetailAkunCod({ akunId, onTutup }: { akunId: string; onTutup: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["admin", "cod", "akun", akunId],
    queryFn: () => apiCod.detail(akunId),
  });
  const m = useMutation({
    mutationFn: (d: { alasan: string; kodeTotp: string; versiSebelum: string }) =>
      apiCod.cabut(akunId, d),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["admin", "cod"] }),
  });
  const mb = useMutation({
    mutationFn: (d: { alasan: string; kodeTotp: string; versiSebelum: string; blokir: boolean }) =>
      apiCod.blokir(akunId, d),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["admin", "cod"] }),
  });
  if (q.isPending) return <div className="skeleton adm-skeleton" aria-label="Memuat" />;
  if (q.error) {
    return (
      <p className="adm-galat" role="alert">
        {pesanGalat(q.error, "Gagal memuat akun.")}
      </p>
    );
  }
  const { akun: a, bolehCabut, bolehBlokir } = q.data;
  return (
    <div className="card l-stack adm-kartu" aria-labelledby="judul-detail-cod">
      <h3 id="judul-detail-cod">{a.hpSamar ?? `Akun …${a.akunId.slice(-6)}`}</h3>
      <p>
        {LABEL_KATEGORI_COD[a.kategori]} · {a.mingguLolosBerturut} minggu lolos berturut-turut
      </p>
      {a.dicabutManualPada && (
        <p className="adm-catatan">
          Terakhir dicabut manual {waktu(a.dicabutManualPada)} oleh {a.dicabutOlehNama ?? "admin"}
          {a.alasanCabut ? ` · ${a.alasanCabut}` : ""}
        </p>
      )}
      {a.blokirCod ? (
        <p className="adm-peringatan" role="status">
          Akun ini diblokir COD sejak {a.blokirDiubahPada ? waktu(a.blokirDiubahPada) : "—"} oleh{" "}
          {a.blokirOlehNama ?? "admin"}
          {a.alasanBlokir ? ` · ${a.alasanBlokir}` : ""}. Evaluasi mingguan tidak akan mengaktifkan
          COD sampai blokir dilepas.
        </p>
      ) : (
        a.blokirDiubahPada && (
          <p className="adm-catatan">
            Blokir COD dilepas {waktu(a.blokirDiubahPada)} oleh {a.blokirOlehNama ?? "admin"}
            {a.alasanBlokir ? ` · ${a.alasanBlokir}` : ""}
          </p>
        )
      )}
      {a.log.length > 0 && (
        <table className="adm-tabel">
          <thead>
            <tr>
              <th scope="col">Waktu</th>
              <th scope="col">Kejadian</th>
              <th scope="col">Perubahan</th>
              <th scope="col">Oleh · alasan</th>
            </tr>
          </thead>
          <tbody>
            {a.log.map((l) => (
              <tr key={l.id}>
                <td data-label="Waktu">{waktu(l.dibuatPada)}</td>
                <td data-label="Kejadian">
                  {LABEL_LOG_COD[l.jenis] ?? l.jenis}
                  {l.mingguMulai ? ` (minggu ${l.mingguMulai})` : ""}
                </td>
                <td data-label="Perubahan">
                  {l.mingguSebelum}→{l.mingguSesudah} minggu ·{" "}
                  {l.aktifSebelum ? "layak" : "belum layak"}→
                  {l.aktifSesudah ? "layak" : "belum layak"}
                </td>
                <td data-label="Oleh · alasan">
                  {l.adminNama ?? "Sistem"}
                  {l.alasan ? ` · ${l.alasan}` : ""}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {bolehCabut && (
        <FormTindakanUang
          id="cabut-cod"
          judul="Cabut COD akun ini"
          bahaya
          penjelasan="COD dinonaktifkan dan hitungan minggu kembali 0. Akun bisa layak lagi hanya lewat 3 minggu evaluasi berikutnya. Pesanan COD yang sudah dibuat tidak berubah. Alasan tercatat di log (tidak dikirim ke pembeli)."
          labelTombol="Cabut COD"
          sibuk={m.isPending}
          galat={m.error ? pesanGalat(m.error, "Gagal mencabut COD.") : null}
          onKirim={(d) => {
            m.mutate({ ...d, versiSebelum: a.versi });
          }}
        />
      )}
      {m.data && (
        <p className="adm-peringatan" role="status">
          COD akun ini sudah dicabut.
        </p>
      )}
      {bolehBlokir && (
        <FormTindakanUang
          id="blokir-cod"
          judul={a.blokirCod ? "Lepas blokir COD" : "Blokir COD akun ini"}
          bahaya={!a.blokirCod}
          penjelasan={
            a.blokirCod
              ? "Blokir dilepas: akun mulai lagi dari 0 dan baru bisa layak setelah 3 minggu evaluasi berikutnya. Admin tidak bisa memberi COD langsung."
              : "COD dinonaktifkan, hitungan minggu kembali 0, dan akun TIDAK bisa layak lagi lewat evaluasi mingguan sampai blokir dilepas. Pesanan COD yang sudah dibuat tidak berubah (batalkan manual bila perlu). Alasan tercatat di log."
          }
          labelTombol={a.blokirCod ? "Lepas blokir" : "Blokir COD"}
          sibuk={mb.isPending}
          galat={mb.error ? pesanGalat(mb.error, "Gagal mengubah blokir COD.") : null}
          onKirim={(d) => {
            mb.mutate({ ...d, versiSebelum: a.versi, blokir: !a.blokirCod });
          }}
        />
      )}
      {mb.data && (
        <p className="adm-peringatan" role="status">
          {mb.data.blokirCod ? "Akun ini sudah diblokir COD." : "Blokir COD sudah dilepas."}
        </p>
      )}
      <button type="button" className="btn btn--ghost" onClick={onTutup}>
        Tutup
      </button>
    </div>
  );
}
