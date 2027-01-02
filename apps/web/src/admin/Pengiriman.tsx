// Picking & antar (T-040): per slot kirim — status permintaan picking ke gudang, daftar picking per barang
// (tanpa PII), daftar antar per armada (versi terakhir, urutan sederhana), dan status kirim paket.
// Unduh/cetak daftar antar BERISI kontak & alamat hanya untuk izin `pii.lihat`; setiap unduhan tercatat.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import {
  apiPengiriman,
  LABEL_CARA_KIRIM,
  LABEL_STATUS_GRUP,
  LABEL_STATUS_PAKET,
  nilaiForm,
  type BarisAntarCetak,
  type BarisPickingWeb,
  type DetailPengirimanWeb,
  type PaketWeb,
} from "./api";
import { jadwalSlot, pesanGalat, waktu } from "./GrupUmum";
import { KontakPenuh } from "./KontakPenuh";
import { Paginasi } from "./Paginasi";
import {
  bisaSerahKode,
  bolehUnduhPerGudang,
  formatBerat,
  kodeAmbilSah,
  keteranganKodeAmbil,
  labelPemilikPicking,
  namaBerkas,
  peringatanSlot,
  ringkasHitungan,
  normalisasiKodeAmbil,
  pesanSerahKode,
  selBayarTunai,
  statusButuhTotp,
} from "./pengiriman";

const LABEL_PICKING: Record<string, string> = {
  MENUNGGU: "Menunggu",
  TERKIRIM: "Terkirim",
  GAGAL: "Gagal",
};

function unduhCsv(isi: string, nama: string) {
  const url = URL.createObjectURL(new Blob([isi], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = nama;
  a.click();
  URL.revokeObjectURL(url);
}

export function HalamanPengiriman() {
  const [dariTanggal, setDariTanggal] = useState("");
  const [halaman, setHalaman] = useState(1);
  const q = useQuery({
    queryKey: ["admin", "pengiriman", dariTanggal, halaman],
    queryFn: () => apiPengiriman.slot({ dariTanggal, halaman }),
  });
  return (
    <section className="l-stack" aria-labelledby="judul-kirim">
      <h1 id="judul-kirim">Picking & antar</h1>
      <p className="adm-catatan">
        Slot yang sudah lewat cut-off. Permintaan picking dikirim otomatis ke gudang; paket dibuat
        saat gudang menerima permintaan. Daftar antar disusun otomatis per armada (urutan sederhana,
        rute diatur kurir).
      </p>
      <label className="adm-field">
        <span>Jadwal mulai tanggal</span>
        <input
          className="input"
          type="date"
          value={dariTanggal}
          onChange={(e) => {
            setDariTanggal(e.target.value);
            setHalaman(1);
          }}
        />
      </label>
      {q.isPending && <div className="skeleton adm-skeleton" aria-label="Memuat" />}
      {q.error && (
        <p className="adm-galat" role="alert">
          {pesanGalat(q.error, "Gagal memuat slot.")}
        </p>
      )}
      {q.data && q.data.slot.length > 0 && (
        <table className="adm-tabel">
          <thead>
            <tr>
              <th scope="col">Jadwal</th>
              <th scope="col">Zona</th>
              <th scope="col">Grup</th>
              <th scope="col">Picking</th>
              <th scope="col">Paket</th>
              <th scope="col">Daftar antar</th>
            </tr>
          </thead>
          <tbody>
            {q.data.slot.map((s) => (
              <tr key={s.id}>
                <td data-label="Jadwal">
                  <Link className="adm-tautan" to={`/admin/pengiriman/${s.id}`}>
                    {jadwalSlot(s)}
                  </Link>
                </td>
                <td data-label="Zona">{s.zona.nama}</td>
                <td data-label="Grup">{ringkasHitungan(s.grupPerStatus, LABEL_STATUS_GRUP)}</td>
                <td data-label="Picking">{ringkasHitungan(s.pickingPerStatus, LABEL_PICKING)}</td>
                <td data-label="Paket">{ringkasHitungan(s.paketPerStatus)}</td>
                <td data-label="Daftar antar">
                  {s.versiDaftarAntar === null
                    ? "Belum dibuat"
                    : `Versi ${String(s.versiDaftarAntar)}`}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {q.data?.slot.length === 0 && <p>Belum ada slot dengan grup berharga terkunci.</p>}
      {q.data && <Paginasi halaman={halaman} total={q.data.total} onGanti={setHalaman} />}
    </section>
  );
}

type Cetak =
  | { jenis: "picking"; baris: BarisPickingWeb[] }
  | { jenis: "antar"; kontak: boolean; versi: number; baris: BarisAntarCetak[] };

export function DetailPengiriman() {
  const { id = "" } = useParams();
  // T-080a: bagian per gudang pemenuhan (null = semua gudang yang terlihat).
  const [gudangId, setGudangId] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ["admin", "pengiriman", "detail", id, gudangId],
    queryFn: () => apiPengiriman.detail(id, gudangId),
  });
  const [cetak, setCetak] = useState<Cetak | null>(null);

  // Cetak: render bagian cetak, panggil dialog cetak browser, lalu buang data (kontak tidak tinggal di layar).
  useEffect(() => {
    if (!cetak) return;
    const selesai = () => {
      setCetak(null);
    };
    window.addEventListener("afterprint", selesai);
    const t = window.setTimeout(() => {
      window.print();
    }, 50);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener("afterprint", selesai);
    };
  }, [cetak]);

  if (q.isPending) return <div className="skeleton adm-skeleton" aria-label="Memuat" />;
  if (q.error) {
    return (
      <p className="adm-galat" role="alert">
        {pesanGalat(q.error, "Gagal memuat slot.")}
      </p>
    );
  }
  const d = q.data;
  return (
    <>
      <section className="l-stack adm-layar" aria-labelledby="judul-kirim-slot">
        <p>
          <Link className="adm-tautan" to="/admin/pengiriman">
            ← Semua slot
          </Link>
        </p>
        <div className="adm-judul">
          <h1 id="judul-kirim-slot">Slot {jadwalSlot(d.slot)}</h1>
          <span className="chip">{d.slot.zona.nama}</span>
        </div>
        {(d.gudang?.length ?? 0) > 1 && (
          <label className="adm-field">
            Gudang
            <select
              value={gudangId ?? ""}
              onChange={(e) => {
                setGudangId(e.target.value === "" ? null : e.target.value);
              }}
            >
              <option value="">Semua gudang (lihat saja)</option>
              {d.gudang?.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.nama} ({g.kode})
                </option>
              ))}
            </select>
          </label>
        )}
        {!bolehUnduhPerGudang(d) && (
          <p className="adm-peringatan" role="status">
            Slot ini dilayani lebih dari satu gudang. Pilih gudang untuk melihat daftar antar dan
            mengunduh daftar picking / daftar antar per gudang.
          </p>
        )}
        {peringatanSlot(d).map((p) => (
          <p key={p} className="adm-peringatan" role="status">
            {p}
          </p>
        ))}
        <BagianPicking d={d} onCetak={setCetak} />
        <BagianAntar d={d} onCetak={setCetak} />
        <BagianPaket d={d} />
      </section>
      {cetak && <LembarCetak d={d} cetak={cetak} />}
    </>
  );
}

function BagianPicking({ d, onCetak }: { d: DetailPengirimanWeb; onCetak: (c: Cetak) => void }) {
  const unduh = useMutation({
    mutationFn: () => apiPengiriman.unduhPicking(d.slot.id, d.gudangDipilih?.id),
    onSuccess: ({ isi }) => {
      unduhCsv(isi, namaBerkas("picking", d.slot.tanggal, false, d.gudangDipilih?.kode));
    },
  });
  const cetak = useMutation({
    mutationFn: () => apiPengiriman.cetakPicking(d.slot.id, d.gudangDipilih?.id),
    onSuccess: (r) => {
      onCetak({ jenis: "picking", baris: r.daftarPicking });
    },
  });
  const galat = unduh.error ?? cetak.error;
  return (
    <section className="card l-stack adm-kartu" aria-labelledby="judul-picking">
      <div className="adm-judul">
        <h2 id="judul-picking">Daftar picking gudang</h2>
        <div className="l-cluster">
          <button
            type="button"
            className="btn btn--secondary"
            disabled={unduh.isPending || d.daftarPicking.length === 0 || !bolehUnduhPerGudang(d)}
            onClick={() => {
              unduh.mutate();
            }}
          >
            Unduh CSV
          </button>
          <button
            type="button"
            className="btn btn--secondary"
            disabled={cetak.isPending || d.daftarPicking.length === 0 || !bolehUnduhPerGudang(d)}
            onClick={() => {
              cetak.mutate();
            }}
          >
            Cetak
          </button>
        </div>
      </div>
      <p className="adm-catatan">
        Tanpa nama, nomor HP, atau alamat pembeli. Jumlah dalam satuan dasar barang.
      </p>
      {galat && (
        <p className="adm-galat" role="alert">
          {pesanGalat(galat, "Gagal mengunduh daftar picking.")}
        </p>
      )}
      {d.picking.length > 0 && (
        <table className="adm-tabel">
          <thead>
            <tr>
              <th scope="col">Pesanan</th>
              <th scope="col">Permintaan ke gudang</th>
              <th scope="col">Percobaan</th>
              <th scope="col">Keterangan</th>
            </tr>
          </thead>
          <tbody>
            {d.picking.map((p) => {
              const pemilik = labelPemilikPicking(p);
              return (
                <tr key={p.kunci}>
                  <td data-label="Pesanan">
                    {pemilik.jenis} <span className="adm-kode">{pemilik.kode}</span> ·{" "}
                    {pemilik.status}
                  </td>
                  <td data-label="Permintaan ke gudang">
                    <span className={p.status === "GAGAL" ? "chip chip--danger" : "chip"}>
                      {LABEL_PICKING[p.status] ?? p.status}
                    </span>
                  </td>
                  <td data-label="Percobaan">{p.percobaan}</td>
                  <td data-label="Keterangan">
                    {p.status === "TERKIRIM"
                      ? `Diterima gudang ${waktu(p.terkirimPada)}`
                      : p.galatTerakhir
                        ? `Galat: ${p.galatTerakhir}${p.status === "MENUNGGU" ? ` · coba lagi ${waktu(p.kirimSetelah)}` : ""}`
                        : "Menunggu dikirim"}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {d.daftarPicking.length > 0 ? (
        <table className="adm-tabel">
          <thead>
            <tr>
              <th scope="col">Barang</th>
              <th scope="col">Total</th>
              <th scope="col">Per paket</th>
            </tr>
          </thead>
          <tbody>
            {d.daftarPicking.map((b) => (
              <tr key={`${b.gudangId ?? ""}:${b.skuId}`}>
                <td data-label="Barang">
                  {b.nama} <span className="adm-kode">{b.kodeSku}</span>
                  {(d.gudang?.length ?? 0) > 1 && b.kodeGudang && (
                    <span className="chip">{b.kodeGudang}</span>
                  )}
                </td>
                <td data-label="Total">
                  {b.qty} {b.satuanDasar}
                </td>
                <td data-label="Per paket">
                  {b.rincian.map((r) => `${r.kode} × ${String(r.qty)}`).join(", ")}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p>Belum ada permintaan picking di slot ini.</p>
      )}
    </section>
  );
}

function BagianAntar({ d, onCetak }: { d: DetailPengirimanWeb; onCetak: (c: Cetak) => void }) {
  const [kontak, setKontak] = useState(false);
  // Kode authenticator BARU untuk setiap unduhan berkontak (satu langkah TOTP sekali pakai).
  const [kodeTotp, setKodeTotp] = useState("");
  const kodeSah = /^\d{6}$/.test(kodeTotp);
  const unduh = useMutation({
    mutationFn: (k: boolean) =>
      apiPengiriman.unduhAntar(d.slot.id, k, kodeTotp, d.gudangDipilih?.id),
    onSuccess: ({ isi }, k) => {
      setKodeTotp("");
      unduhCsv(isi, namaBerkas("daftar-antar", d.slot.tanggal, k, d.gudangDipilih?.kode));
    },
  });
  const cetak = useMutation({
    mutationFn: (k: boolean) =>
      apiPengiriman.cetakAntar(d.slot.id, k, kodeTotp, d.gudangDipilih?.id),
    onSuccess: (r) => {
      setKodeTotp("");
      onCetak({ jenis: "antar", kontak: r.kontak, versi: r.versi, baris: r.baris });
    },
  });
  const terkunci = kontak && !kodeSah;
  const da = d.daftarAntar;
  const galat = unduh.error ?? cetak.error;
  return (
    <section className="card l-stack adm-kartu" aria-labelledby="judul-antar">
      <div className="adm-judul">
        <h2 id="judul-antar">Daftar antar{da ? ` · versi ${String(da.versi)}` : ""}</h2>
        {da && (
          <div className="l-cluster">
            <button
              type="button"
              className="btn btn--secondary"
              disabled={unduh.isPending || terkunci}
              onClick={() => {
                unduh.mutate(kontak);
              }}
            >
              Unduh CSV
            </button>
            <button
              type="button"
              className="btn btn--secondary"
              disabled={cetak.isPending || terkunci}
              onClick={() => {
                cetak.mutate(kontak);
              }}
            >
              Cetak
            </button>
          </div>
        )}
      </div>
      {da && d.bolehKontak && (
        <label className="adm-centang">
          <input
            type="checkbox"
            checked={kontak}
            onChange={(e) => {
              setKontak(e.target.checked);
            }}
          />
          <span>
            Sertakan nama, nomor HP & alamat penerima antar rumah (untuk kurir). Unduhan tercatat
            atas namamu; jangan diteruskan lewat grup WA.
          </span>
        </label>
      )}
      {da && d.bolehKontak && kontak && (
        <label className="adm-field">
          <span>Kode authenticator (6 digit, kode baru untuk setiap unduhan berkontak)</span>
          <input
            className="input adm-angka"
            name="kodeTotpKontak"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="\d{6}"
            maxLength={6}
            value={kodeTotp}
            onChange={(e) => {
              setKodeTotp(e.target.value.replace(/\D/g, "").slice(0, 6));
            }}
          />
        </label>
      )}
      {da && !d.bolehKontak && (
        <p className="adm-catatan">
          Kontak & alamat penerima hanya bisa diunduh admin berizin data pribadi.
        </p>
      )}
      {galat && (
        <p className="adm-galat" role="alert">
          {pesanGalat(galat, "Gagal mengunduh daftar antar.")}
        </p>
      )}
      {!da && <p>Daftar antar dibuat otomatis setelah gudang menerima permintaan picking.</p>}
      {da?.unit.map((u) => (
        <div key={u.unitKe} className="l-stack">
          <h3>
            Unit {u.unitKe} · {u.armadaKode} · {formatBerat(u.muatanGram)}
          </h3>
          <TabelStop stop={u.stop} />
        </div>
      ))}
      {da && da.tanpaArmada.length > 0 && (
        <div className="l-stack">
          <h3>Belum mendapat armada</h3>
          <TabelStop stop={da.tanpaArmada} />
        </div>
      )}
    </section>
  );
}

function TabelStop({ stop }: { stop: readonly StopLike[] }) {
  return (
    <table className="adm-tabel">
      <thead>
        <tr>
          <th scope="col">Urutan</th>
          <th scope="col">Paket</th>
          <th scope="col">Tujuan</th>
          <th scope="col">Berat</th>
          <th scope="col">Status</th>
          <th scope="col">Tagihan tunai</th>
        </tr>
      </thead>
      <tbody>
        {stop.map((s) => (
          <tr key={s.paketId}>
            <td data-label="Urutan">{s.urutan}</td>
            <td data-label="Paket">
              <span className="adm-kode">{s.kode}</span>
            </td>
            <td data-label="Tujuan">
              {s.caraKirim === "DROP_POINT" || s.dropPoint
                ? `Drop point ${s.dropPoint ?? ""}`
                : "Antar ke rumah"}
            </td>
            <td data-label="Berat">{formatBerat(s.beratGram)}</td>
            <td data-label="Status">{LABEL_STATUS_PAKET[s.status] ?? s.status}</td>
            <td data-label="Tagihan tunai">
              {selBayarTunai(s.bayarTunaiRp) ? (
                <strong>{selBayarTunai(s.bayarTunaiRp)}</strong>
              ) : (
                "—"
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

interface StopLike {
  paketId: string;
  kode: string;
  urutan: number;
  caraKirim: string;
  dropPoint: string | null;
  beratGram: number;
  status: string;
  bayarTunaiRp: number | null;
}

function BagianPaket({ d }: { d: DetailPengirimanWeb }) {
  const [dipilih, setDipilih] = useState<string | null>(null);
  const [serah, setSerah] = useState<string | null>(null);
  const paket = d.paket.find((p) => p.id === dipilih) ?? null;
  const paketSerah = d.paket.find((p) => p.id === serah) ?? null;
  const adaTindakan = d.bolehUbahStatus || d.bolehSerahKode;
  return (
    <section className="card l-stack adm-kartu" aria-labelledby="judul-paket">
      <h2 id="judul-paket">Status kirim paket</h2>
      {d.paket.length === 0 ? (
        <p>Belum ada paket.</p>
      ) : (
        <table className="adm-tabel">
          <thead>
            <tr>
              <th scope="col">Paket</th>
              <th scope="col">Cara kirim</th>
              <th scope="col">Berat</th>
              <th scope="col">Status</th>
              <th scope="col">Tagihan tunai</th>
              {adaTindakan && <th scope="col">Tindakan</th>}
            </tr>
          </thead>
          <tbody>
            {d.paket.map((p) => (
              <tr key={p.id}>
                <td data-label="Paket">
                  <span className="adm-kode">{p.kode}</span>
                  {p.jenis === "INDIVIDU" ? " · Pesanan individu" : ""}
                  {(d.bolehKontakPerPaket ?? d.bolehKontak) && (
                    <KontakPenuh
                      id={`kontak-paket-${p.id}`}
                      muat={(x) => apiPengiriman.kontakPaket(d.slot.id, p.id, x)}
                    />
                  )}
                </td>
                <td data-label="Cara kirim">
                  {LABEL_CARA_KIRIM[p.caraKirim] ?? p.caraKirim}
                  {p.dropPoint ? ` · ${p.dropPoint}` : ""}
                  {p.antarGagal ? " (antar gagal)" : ""}
                  {p.caraKirim === "ANTAR_RUMAH" && (
                    <CentangVerifikasiTitik
                      slotId={d.slot.id}
                      paket={p}
                      boleh={
                        d.bolehUbahStatus && (p.status === "DIKEMAS" || p.status === "DIKIRIM")
                      }
                    />
                  )}
                </td>
                <td data-label="Berat">
                  {formatBerat(p.beratGram)}
                  {p.beratTidakLengkap ? " (belum lengkap)" : ""}
                </td>
                <td data-label="Status">
                  <span className="chip">{LABEL_STATUS_PAKET[p.status] ?? p.status}</span>
                </td>
                <td data-label="Tagihan tunai">
                  {selBayarTunai(p.bayarTunaiRp) ? (
                    <strong>{selBayarTunai(p.bayarTunaiRp)}</strong>
                  ) : (
                    "—"
                  )}
                </td>
                {adaTindakan && (
                  <td data-label="Tindakan">
                    {bisaSerahKode(p) && (
                      <p className="adm-catatan">
                        {d.bolehSerahKode
                          ? keteranganKodeAmbil(p)
                          : "Kode ambil nonaktif — serah dengan TOTP."}
                      </p>
                    )}
                    <div className="l-cluster">
                      {d.bolehSerahKode && bisaSerahKode(p) && !p.kodeAmbil?.diblokir && (
                        <button
                          type="button"
                          className="btn btn--primary"
                          onClick={() => {
                            setDipilih(null);
                            setSerah(p.id);
                          }}
                        >
                          Serah dengan kode
                        </button>
                      )}
                      {d.bolehUbahStatus && p.statusBerikut.length > 0 && (
                        <button
                          type="button"
                          className="btn btn--secondary"
                          onClick={() => {
                            setSerah(null);
                            setDipilih(p.id);
                          }}
                        >
                          Ubah status
                        </button>
                      )}
                    </div>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {paketSerah && d.bolehSerahKode && (
        <FormSerahKode
          key={`${paketSerah.id}:${paketSerah.versi}`}
          slotId={d.slot.id}
          paket={paketSerah}
          onTutup={() => {
            setSerah(null);
          }}
        />
      )}
      {paket && d.bolehUbahStatus && (
        <FormStatus
          key={`${paket.id}:${paket.versi}`}
          slotId={d.slot.id}
          paket={paket}
          onTutup={() => {
            setDipilih(null);
          }}
        />
      )}
    </section>
  );
}

/**
 * AL-02 (keputusan.md §17): kurir memverifikasi titik antar di lokasi. Kotak centang tercatat di server
 * (log_admin + log_audit); tanpa izin ubah status hanya tampil sebagai teks.
 */
function CentangVerifikasiTitik({
  slotId,
  paket,
  boleh,
}: {
  slotId: string;
  paket: PaketWeb;
  boleh: boolean;
}) {
  const qc = useQueryClient();
  const sudah = paket.titikDiverifikasiPada !== null;
  const m = useMutation({
    mutationFn: (terverifikasi: boolean) =>
      apiPengiriman.verifikasiTitik(slotId, paket.id, {
        terverifikasi,
        versiSebelum: paket.versi,
      }),
    onSettled: async () => {
      await qc.invalidateQueries({ queryKey: ["admin", "pengiriman"] });
    },
  });
  if (!boleh) {
    return (
      <p className="adm-catatan">
        {sudah ? "Titik sudah diverifikasi kurir" : "Titik belum diverifikasi"}
      </p>
    );
  }
  return (
    <div className="l-stack l-stack--sm">
      <label className="adm-centang">
        <input
          type="checkbox"
          checked={sudah}
          disabled={m.isPending}
          aria-busy={m.isPending || undefined}
          onChange={(e) => {
            m.mutate(e.target.checked);
          }}
        />{" "}
        Titik sudah diverifikasi kurir
      </label>
      {m.isError && (
        <p className="adm-galat" role="alert">
          {pesanGalat(m.error, "Tanda verifikasi belum tersimpan. Muat ulang lalu coba lagi.")}
        </p>
      )}
    </div>
  );
}

const PENJELASAN_KE: Record<string, string> = {
  DIKIRIM: 'Paket dibawa kurir. Penerima mendapat WA "sedang diantar".',
  SIAP_DIAMBIL: 'Paket ada di drop point. Penerima mendapat WA "siap diambil".',
  DITERIMA: "Paket sudah diterima penerima. Tidak bisa dibatalkan.",
  DITERIMA_TANPA_KODE:
    'Serah di drop point TANPA kode ambil (HP pembeli mati, kode terkunci): cocokkan identitas penerima, tulis alasannya, dan isi kode authenticator. Bila pembeli menunjukkan kode, pakai "Serah dengan kode".',
  TIDAK_DIAMBIL:
    "Paket tidak diambil di drop point. Sesuai F-28 pesanan dianggap diterima: tanpa refund, tanpa WA ke pembeli. Status akhir, tidak bisa dibatalkan — butuh kode authenticator.",
};

function FormStatus({
  slotId,
  paket,
  onTutup,
}: {
  slotId: string;
  paket: PaketWeb;
  onTutup: () => void;
}) {
  const qc = useQueryClient();
  const [ke, setKe] = useState(paket.statusBerikut[0] ?? "");
  const totp = statusButuhTotp(paket, ke);
  const m = useMutation({
    mutationFn: (f: { alasan: string; kodeTotp: string }) =>
      apiPengiriman.ubahStatus(slotId, paket.id, {
        ke,
        versiSebelum: paket.versi,
        alasan: f.alasan,
        ...(totp ? { kodeTotp: f.kodeTotp } : {}),
      }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["admin", "pengiriman"] });
      onTutup();
    },
  });
  const antarGagal =
    paket.caraKirim === "ANTAR_RUMAH" && paket.status === "DIKIRIM" && ke === "SIAP_DIAMBIL";
  return (
    <form
      className="card l-stack adm-kartu"
      aria-labelledby="judul-ubah-status"
      onSubmit={(e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        m.mutate({ alasan: nilaiForm(f, "alasan"), kodeTotp: nilaiForm(f, "kodeTotp") });
      }}
    >
      <h3 id="judul-ubah-status">Ubah status paket {paket.kode}</h3>
      <label className="adm-field">
        <span>Status baru (hanya maju)</span>
        <select
          className="input"
          value={ke}
          onChange={(e) => {
            setKe(e.target.value);
          }}
        >
          {paket.statusBerikut.map((s) => (
            <option key={s} value={s}>
              {s === "SIAP_DIAMBIL" && paket.status === "DIKIRIM"
                ? "Antar gagal → siap diambil di drop point"
                : (LABEL_STATUS_PAKET[s] ?? s)}
            </option>
          ))}
        </select>
      </label>
      <p className="adm-catatan">
        {antarGagal
          ? "Penerima tidak bisa dihubungi: paket dibawa ke drop point zona, penerima mendapat WA tempat ambil. Tanpa ongkir tambahan."
          : paket.status === "SIAP_DIAMBIL" && ke === "DITERIMA"
            ? PENJELASAN_KE["DITERIMA_TANPA_KODE"]
            : PENJELASAN_KE[ke]}
        {paket.jenis === "INDIVIDU"
          ? " Pesanan individu: WA status kirim belum dikirim; tunai COD tetap dikonfirmasi di menu COD."
          : ""}
      </p>
      <label className="adm-field">
        <span>Alasan / catatan (wajib, tercatat di log)</span>
        <textarea
          className="input adm-textarea"
          name="alasan"
          required
          minLength={3}
          maxLength={500}
        />
      </label>
      {totp && (
        <label className="adm-field">
          <span>Kode authenticator (6 digit, kode baru)</span>
          <input
            className="input adm-angka"
            name="kodeTotp"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="\d{6}"
            maxLength={6}
            required
          />
        </label>
      )}
      {m.error && (
        <p className="adm-galat" role="alert">
          {pesanGalat(m.error, "Gagal mengubah status.")}
        </p>
      )}
      <div className="l-cluster">
        <button className="btn btn--primary" disabled={m.isPending || ke === ""}>
          {m.isPending ? "Menyimpan…" : "Simpan status"}
        </button>
        <button type="button" className="btn btn--ghost" onClick={onTutup}>
          Batal
        </button>
      </div>
    </form>
  );
}

/**
 * T-062 (PK-11): serah di drop point dengan kode ambil dari layar pembeli. Kode tidak disimpan di state setelah
 * dikirim dan tidak pernah ditampilkan panel. Salah berulang → server mengunci sementara + antrean tinjauan.
 */
function FormSerahKode({
  slotId,
  paket,
  onTutup,
}: {
  slotId: string;
  paket: PaketWeb;
  onTutup: () => void;
}) {
  const qc = useQueryClient();
  const [kode, setKode] = useState("");
  const m = useMutation({
    mutationFn: (k: string) =>
      apiPengiriman.serahKode(slotId, paket.id, { kode: k, versiSebelum: paket.versi }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["admin", "pengiriman"] });
      onTutup();
    },
    // 422 salah / 423 terkunci / 409 basi: keadaan kode & versi paket berubah → muat ulang daftar.
    onError: async () => {
      await qc.invalidateQueries({ queryKey: ["admin", "pengiriman"] });
    },
    onSettled: () => {
      setKode("");
    },
  });
  const sah = kodeAmbilSah(kode);
  return (
    <form
      className="card l-stack adm-kartu"
      aria-labelledby="judul-serah-kode"
      onSubmit={(e) => {
        e.preventDefault();
        if (sah) m.mutate(normalisasiKodeAmbil(kode));
      }}
    >
      <h3 id="judul-serah-kode">Serah paket {paket.kode} dengan kode ambil</h3>
      <p className="adm-catatan">
        Minta penerima membuka halaman pesanan di aplikasi NEKAT, lalu ketik kode ambil 6
        huruf/angka yang tampil di layarnya. Kode cocok → paket berstatus Diterima.{" "}
        {keteranganKodeAmbil(paket)}
      </p>
      <label className="adm-field">
        <span>Kode ambil (6 huruf/angka)</span>
        <input
          className="input adm-angka"
          name="kodeAmbil"
          value={kode}
          onChange={(e) => {
            setKode(e.target.value.toUpperCase());
          }}
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          maxLength={9}
          required
        />
      </label>
      {m.error && (
        <p className="adm-galat" role="alert">
          {pesanSerahKode(m.error)}
        </p>
      )}
      <div className="l-cluster">
        <button className="btn btn--primary" disabled={m.isPending || !sah}>
          {m.isPending ? "Mencocokkan…" : "Cocokkan & serahkan"}
        </button>
        <button type="button" className="btn btn--ghost" onClick={onTutup}>
          Batal
        </button>
      </div>
    </form>
  );
}

/** Lembar cetak (hanya tampil saat mencetak; disembunyikan di layar oleh CSS). */
function LembarCetak({ d, cetak }: { d: DetailPengirimanWeb; cetak: Cetak }) {
  return (
    <section className="adm-cetak" aria-hidden="true">
      <h1>
        {cetak.jenis === "picking" ? "Daftar picking" : `Daftar antar versi ${String(cetak.versi)}`}{" "}
        · {jadwalSlot(d.slot)} · {d.slot.zona.nama}
      </h1>
      {cetak.jenis === "picking" ? (
        <table>
          <thead>
            <tr>
              <th>Barang</th>
              <th>Kode SKU</th>
              <th>Total</th>
              <th>Per paket</th>
            </tr>
          </thead>
          <tbody>
            {cetak.baris.map((b) => (
              <tr key={b.skuId}>
                <td>{b.nama}</td>
                <td>{b.kodeSku}</td>
                <td>
                  {b.qty} {b.satuanDasar}
                </td>
                <td>{b.rincian.map((r) => `${r.kode} × ${String(r.qty)}`).join(", ")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Unit</th>
              <th>No.</th>
              <th>Paket</th>
              <th>Tujuan</th>
              <th>Berat</th>
              <th>Tagihan tunai</th>
              <th>Verifikasi titik</th>
              {cetak.kontak && (
                <>
                  <th>Penerima</th>
                  <th>HP</th>
                  <th>Alamat</th>
                </>
              )}
            </tr>
          </thead>
          <tbody>
            {cetak.baris.map((b) => (
              <tr key={b.kodePaket}>
                <td>{b.unitKe === null ? "—" : `${String(b.unitKe)} ${b.armadaKode ?? ""}`}</td>
                <td>{b.urutan}</td>
                <td>{b.kodePaket}</td>
                <td>{b.dropPoint ? `Drop point ${b.dropPoint}` : "Antar ke rumah"}</td>
                <td>{formatBerat(b.beratGram)}</td>
                <td>
                  <strong>{selBayarTunai(b.bayarTunaiRp)}</strong>
                </td>
                <td>
                  {b.verifikasiTitik === "PERLU"
                    ? "☐ Cek titik di lokasi"
                    : b.verifikasiTitik === "SUDAH"
                      ? "Sudah diverifikasi"
                      : "—"}
                </td>
                {cetak.kontak && (
                  <>
                    <td>{b.penerima ?? ""}</td>
                    <td>{b.hp ?? ""}</td>
                    <td>
                      {[b.alamat, b.patokan, b.catatanKurir].filter((x) => x !== null).join(" · ")}
                    </td>
                  </>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
