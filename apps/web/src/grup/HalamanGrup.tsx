// H-05 Halaman grup — /g/:kode (T-024, T-007 §H-05). Pintu masuk dari link WhatsApp.
// Data & status SELALU dari server (GET /api/grup/:kode). Bukan anggota hanya melihat slot, status,
// dan jumlah akun (K-32: tanpa nama/isi barang anggota). Anggota melihat keranjang sendiri + nama samaran.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { Link, Navigate, useParams } from "react-router";
import { baseUrlLinkGrup } from "../konfig";
import { linkPersetujuan } from "../legal/tujuan";
import { linkMasuk } from "../masuk/tujuan";
import { AjakanPasang } from "../pwa/AjakanPasang";
import { rupiah } from "../tagihan/format";
import { ambilDaftarZona } from "../zona/api";
import { useZonaTerpilih } from "../zona/simpanan";
import { AjakTetangga } from "./AjakTetangga";
import {
  apiGrup,
  GalatGrup,
  type BacaGrup,
  type GrupAnggota,
  type SlotGrup,
  type TujuanKirim,
} from "./api";
import { normalisasiKode, pathGrup } from "./kode";
import { hariRelatif, jamSlot, jamWibDariIso, linkGrup, tanggalWib } from "./link";
import {
  langkahIkut,
  masihMengumpulkan,
  persenAkun,
  pesanGalatAksi,
  putuskanTampilan,
  ringkasanSyarat,
  teksProgresAkun,
  teksSetelahKeluar,
  teksStatusGrup,
  type GalatRingkas,
  type PesanGalatAksi,
} from "./tampilan";
import {
  keteranganTombolIkut,
  kodeTerpilih,
  namaTerpilih,
  siapkanPilihan,
  teksSetelahIkut,
  tujuanDariPilihan,
  type PilihanTempat,
} from "./tujuan";
import "./grup.css";

/** Polling ringan untuk anggota selama grup mengumpulkan (pengumuman maks 1×/30 detik, T-007 H-05). */
const INTERVAL_POLLING_MS = 30_000;

function langgananOnline(cb: () => void) {
  window.addEventListener("online", cb);
  window.addEventListener("offline", cb);
  return () => {
    window.removeEventListener("online", cb);
    window.removeEventListener("offline", cb);
  };
}

function ringkas(e: unknown): GalatRingkas | null {
  if (!e) return null;
  if (e instanceof GalatGrup) {
    return { status: e.status, kode: e.kode, pesan: e.message, cobaLagiDetik: e.cobaLagiDetik };
  }
  return {
    status: 500,
    kode: "INTERNAL",
    pesan: "Terjadi gangguan. Coba lagi.",
    cobaLagiDetik: null,
  };
}

/** Jam HP, diperbarui tiap menit (untuk "hari ini/besok"; status tetap dari server). */
function useMenit(): number {
  const [sekarang, setSekarang] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => {
      setSekarang(Date.now());
    }, 60_000);
    return () => {
      window.clearInterval(t);
    };
  }, []);
  return sekarang;
}

export function HalamanGrup() {
  const { kode: mentah } = useParams();
  const kode = normalisasiKode(mentah);
  // Kode huruf kecil / berspasi → URL kanonik (link yang dibagikan & ?kembali= selalu sama).
  if (kode && mentah !== kode) return <Navigate to={pathGrup(kode)} replace />;
  return <IsiHalamanGrup kode={kode} />;
}

function IsiHalamanGrup({ kode }: { kode: string | null }) {
  const qc = useQueryClient();
  const online = useSyncExternalStore(
    langgananOnline,
    () => navigator.onLine,
    () => true,
  );
  const zona = useZonaTerpilih();
  const adaZona = zona !== null;
  /** Kode drop point yang dipilih pengguna (LG-01); null = belum memilih. */
  const [dipilih, setDipilih] = useState<string | null>(null);
  const [pesanAksi, setPesanAksi] = useState<PesanGalatAksi | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [konfirmasiKeluar, setKonfirmasiKeluar] = useState(false);
  const sekarang = useMenit();

  const kunci = ["grup", kode ?? ""] as const;
  const q = useQuery({
    queryKey: kunci,
    queryFn: () => apiGrup.baca(kode ?? ""),
    enabled: kode !== null,
    // 404/429 tidak diulang otomatis: menghemat jatah anti enumerasi (T-022a §4).
    retry: false,
    refetchOnWindowFocus: false,
    refetchInterval: (query) => {
      const d = query.state.data;
      if (d?.jenis !== "ANGGOTA") return false;
      return masihMengumpulkan(d.grup.status, d.grup.tagihanTerbit) ? INTERVAL_POLLING_MS : false;
    },
    refetchIntervalInBackground: false,
  });

  const gabung = useMutation({
    mutationFn: (v: { tujuan: TujuanKirim; namaTempat: string | null }) =>
      apiGrup.gabung(kode ?? "", v.tujuan),
    onSuccess: (k, v) => {
      qc.setQueryData<BacaGrup>(kunci, { ...k, jenis: "ANGGOTA" });
      setPesanAksi(null);
      setInfo(teksSetelahIkut(v.namaTempat));
    },
    onError: (e) => {
      const g = ringkas(e);
      if (g) setPesanAksi(pesanGalatAksi(g));
      if (g && (g.kode === "SUDAH_ANGGOTA" || g.kode === "GRUP_TUTUP")) void q.refetch();
    },
  });

  const keluar = useMutation({
    mutationFn: () => apiGrup.keluar(kode ?? ""),
    onSuccess: (h) => {
      setKonfirmasiKeluar(false);
      setPesanAksi(null);
      setInfo(teksSetelahKeluar(h));
      void qc.invalidateQueries({ queryKey: kunci });
    },
    onError: (e) => {
      setKonfirmasiKeluar(false);
      const g = ringkas(e);
      if (g) setPesanAksi(pesanGalatAksi(g));
    },
  });

  const tampilan = putuskanTampilan({
    kodeValid: kode !== null,
    data: q.data,
    galat: q.data ? null : ringkas(q.error),
    online,
  });

  // Daftar drop point zona (GET /api/zona, publik) hanya saat tombol "Ikut grup" relevan.
  const perluTempat = tampilan.jenis === "BUKAN_ANGGOTA" && tampilan.bisaIkut && adaZona;
  const daftarZona = useQuery({
    queryKey: ["zona"],
    queryFn: ambilDaftarZona,
    enabled: perluTempat,
    staleTime: 5 * 60_000,
    retry: 1,
  });
  const pilihan: PilihanTempat | null = !adaZona
    ? { jenis: "BELUM_ADA_ZONA" }
    : daftarZona.data
      ? siapkanPilihan(zona.zonaKode, daftarZona.data.zona)
      : null;
  const tujuan = pilihan ? tujuanDariPilihan(pilihan, dipilih) : null;
  // Tombol "Ikut grup" nonaktif sampai ada tempat ambil yang sah; alasannya tampil di bawah tombol.
  const keteranganIkut = keteranganTombolIkut({
    pilihan,
    memuat: daftarZona.isPending && perluTempat,
    gagal: daftarZona.isError && !daftarZona.data,
    tujuan,
  });

  const asal = kode ? pathGrup(kode) : "/";
  const linkUndangan = kode ? linkGrup(baseUrlLinkGrup(), kode, q.data?.grup.pathLink) : null;

  const ikut = () => {
    setInfo(null);
    const langkah = langkahIkut(adaZona, tujuan);
    if (langkah === "GABUNG" && tujuan && pilihan) {
      gabung.mutate({ tujuan, namaTempat: namaTerpilih(pilihan, dipilih) });
      return;
    }
    if (langkah === "PILIH_ZONA" || pilihan?.jenis === "ZONA_TIDAK_DIKENAL") {
      setPesanAksi({
        pesan: "Pilih zonamu dulu supaya kami tahu grup ini bisa dikirim ke tempatmu.",
        aksi: "PILIH_ZONA",
      });
      return;
    }
    setPesanAksi({ pesan: "Pilih tempat ambil barang dulu.", aksi: null });
  };

  switch (tampilan.jenis) {
    case "MEMUAT":
      return (
        <section className="grup l-stack" aria-busy="true" aria-labelledby="judul-halaman">
          <h1 id="judul-halaman">Belanja Bareng</h1>
          <p className="sr-only" role="status">
            Memuat grup…
          </p>
          <div className="skeleton grup__skeleton" />
          <div className="skeleton grup__skeleton grup__skeleton--pendek" />
        </section>
      );
    case "TIDAK_DITEMUKAN":
      return (
        <KartuGalat judul="Link grup tidak ditemukan">
          <p>Periksa lagi link dari tetanggamu, atau mulai belanja sendiri.</p>
          <Link to="/" className="btn btn--primary btn--block">
            Ke katalog
          </Link>
        </KartuGalat>
      );
    case "BELUM_MASUK":
      return (
        <section className="grup l-stack" aria-labelledby="judul-halaman">
          <h1 id="judul-halaman">Kamu diajak Belanja Bareng</h1>
          <div className="card l-stack l-stack--sm">
            <p>
              Makin banyak tetangga yang ikut, makin murah harganya. Gabung dulu tanpa bayar —
              tagihan terbit nanti.
            </p>
            <p className="grup__catatan">
              Masuk dengan nomor WhatsApp untuk melihat dan ikut grup ini.
            </p>
            <Link to={linkMasuk(asal)} className="btn btn--primary btn--block">
              Masuk untuk ikut grup
            </Link>
          </div>
        </section>
      );
    case "TERLALU_SERING":
    case "SIBUK":
      return (
        <KartuGalat
          judul={tampilan.jenis === "SIBUK" ? "Grup sedang ramai" : "Terlalu banyak percobaan"}
        >
          <TombolCobaLagi
            key={q.errorUpdatedAt}
            detik={tampilan.detik}
            sibuk={q.isFetching}
            onKlik={() => void q.refetch()}
          />
        </KartuGalat>
      );
    case "AKUN_TIDAK_AKTIF":
      return (
        <KartuGalat judul="Belum bisa ikut grup">
          <p>{tampilan.pesan}</p>
          <Link to="/" className="btn btn--secondary btn--block">
            Ke katalog
          </Link>
        </KartuGalat>
      );
    case "OFFLINE":
    case "GALAT":
      return (
        <KartuGalat judul="Grup belum bisa dibuka">
          <p>
            {tampilan.jenis === "OFFLINE"
              ? "Gagal terhubung. Periksa sinyal lalu coba lagi."
              : tampilan.pesan}
          </p>
          <button
            type="button"
            className="btn btn--primary btn--block"
            onClick={() => void q.refetch()}
            disabled={q.isFetching}
          >
            Coba lagi
          </button>
        </KartuGalat>
      );
    case "BUKAN_ANGGOTA":
    case "ANGGOTA":
      break;
  }

  const d = q.data;
  if (!d) return null;
  const anggota = d.jenis === "ANGGOTA" ? d : null;
  const { akunBerbarang, minAkun, kurangAkun, syaratAjakan } = ringkasanSyarat(d);
  const bisaAjak = tampilan.bisaAjak && linkUndangan !== null;

  return (
    <section className="grup l-stack" aria-labelledby="judul-halaman">
      <KepalaGrup
        slot={d.grup.slot}
        host={anggota?.anggota.find((a) => a.peran === "HOST")?.samaran}
        sekarang={sekarang}
      />

      <div className="card l-stack l-stack--sm" aria-live="polite">
        <p className="grup__status">
          {teksStatusGrup(d.grup.status, d.grup.tagihanTerbit, kurangAkun)}
        </p>
        <div
          className="progress"
          role="progressbar"
          aria-label="Jumlah akun yang menambah barang"
          aria-valuemin={0}
          aria-valuemax={minAkun}
          aria-valuenow={Math.min(akunBerbarang, minAkun)}
          aria-valuetext={teksProgresAkun(akunBerbarang, minAkun)}
        >
          <span style={{ width: `${String(persenAkun(akunBerbarang, minAkun))}%` }} />
        </div>
        <p className="grup__progres num">{teksProgresAkun(akunBerbarang, minAkun)}</p>
        {anggota?.grup.syarat.terpenuhi && (
          <p className="chip chip--success">Harga Belanja Bareng berlaku</p>
        )}
      </div>

      {info && (
        <p className="grup__info" role="status">
          {info}
        </p>
      )}
      {/* Bukan anggota: galat gabung tampil tepat di bawah tombol "Ikut grup" (lihat bawah). */}
      {pesanAksi && tampilan.jenis !== "BUKAN_ANGGOTA" && (
        <PesanGalat p={pesanAksi} asal={asal} onCobaLagi={() => void q.refetch()} />
      )}

      {tampilan.jenis === "BUKAN_ANGGOTA" && (
        <div className="l-stack l-stack--sm">
          {tampilan.bisaIkut ? (
            <>
              <PilihTempat
                pilihan={pilihan}
                memuat={daftarZona.isPending && perluTempat}
                gagal={daftarZona.isError && !daftarZona.data}
                terpilih={pilihan ? kodeTerpilih(pilihan, dipilih) : null}
                asal={asal}
                onPilih={(k) => {
                  setDipilih(k);
                  setPesanAksi(null);
                }}
                onCobaLagi={() => void daftarZona.refetch()}
              />
              <p className="grup__catatan">Belum bayar sekarang — tagihan terbit nanti.</p>
              <button
                type="button"
                className="btn btn--primary btn--block"
                onClick={ikut}
                disabled={gabung.isPending || !online || keteranganIkut !== null}
                aria-describedby={keteranganIkut ? "keterangan-ikut" : undefined}
              >
                {gabung.isPending ? "Memproses…" : "Ikut grup"}
              </button>
              {keteranganIkut && (
                <p id="keterangan-ikut" className="grup__catatan grup__keterangan-ikut">
                  {keteranganIkut}
                </p>
              )}
              {pesanAksi && (
                <PesanGalat p={pesanAksi} asal={asal} onCobaLagi={() => void q.refetch()} />
              )}
            </>
          ) : (
            <>
              <p>Grup ini sudah tidak menerima anggota baru.</p>
              <Link to="/" className="btn btn--secondary btn--block">
                Belanja sendiri
              </Link>
            </>
          )}
          {bisaAjak && (
            <AjakTetangga
              link={linkUndangan}
              syarat={syaratAjakan}
              slot={d.grup.slot}
              online={online}
              varian="sekunder"
            />
          )}
        </div>
      )}

      {anggota && (
        <>
          <KeranjangSaya k={anggota} />
          <DaftarAnggota a={anggota.anggota} />
          {bisaAjak && (
            <AjakTetangga
              link={linkUndangan}
              syarat={syaratAjakan}
              slot={d.grup.slot}
              online={online}
              varian="utama"
            />
          )}
          <AjakanPasang menempel={false} />
          {tampilan.jenis === "ANGGOTA" && tampilan.bisaKeluar && (
            <div className="l-stack l-stack--sm grup__keluar">
              {konfirmasiKeluar ? (
                <div
                  className="card l-stack l-stack--sm"
                  role="group"
                  aria-label="Konfirmasi keluar"
                >
                  <p>
                    Yakin keluar dari grup? Barang di keranjang grupmu dihapus.
                    {anggota.grup.peranSaya === "HOST" &&
                      " Peran host pindah ke anggota yang paling awal ikut."}
                  </p>
                  <div className="l-cluster">
                    <button
                      type="button"
                      className="btn btn--danger"
                      onClick={() => {
                        keluar.mutate();
                      }}
                      disabled={keluar.isPending}
                    >
                      {keluar.isPending ? "Memproses…" : "Ya, keluar"}
                    </button>
                    <button
                      type="button"
                      className="btn btn--ghost"
                      onClick={() => {
                        setKonfirmasiKeluar(false);
                      }}
                    >
                      Batal
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  className="btn btn--ghost btn--block"
                  onClick={() => {
                    setKonfirmasiKeluar(true);
                  }}
                  disabled={!online}
                >
                  Keluar dari grup
                </button>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}

/**
 * Pilih tempat ambil barang (T-024b, LG-01). Daftar drop point zona di HP dari GET /api/zona; pengguna
 * memilih sendiri (tanpa bawaan; zona dengan satu drop point langsung terpilih tetapi tetap tampil).
 * Antar ke rumah belum didukung (API alamat belum ada). Tanpa harga/ongkir di sini (K-38, P-28).
 */
function PilihTempat({
  pilihan,
  memuat,
  gagal,
  terpilih,
  asal,
  onPilih,
  onCobaLagi,
}: {
  pilihan: PilihanTempat | null;
  memuat: boolean;
  gagal: boolean;
  terpilih: string | null;
  asal: string;
  onPilih: (kode: string) => void;
  onCobaLagi: () => void;
}) {
  const linkZona = `/zona?kembali=${encodeURIComponent(asal)}`;
  if (pilihan?.jenis === "BELUM_ADA_ZONA" || pilihan?.jenis === "ZONA_TIDAK_DIKENAL") {
    return (
      <div className="grup__netral l-stack l-stack--sm" role="status">
        <p>
          {pilihan.jenis === "BELUM_ADA_ZONA"
            ? "Pilih zonamu dulu untuk melihat tempat ambil barang."
            : "Zonamu perlu dipilih ulang untuk melihat tempat ambil barang."}
        </p>
        <Link to={linkZona} className="btn btn--secondary btn--block">
          Pilih zona
        </Link>
      </div>
    );
  }
  if (!pilihan) {
    if (gagal) {
      return (
        <div className="grup__netral l-stack l-stack--sm" role="status">
          <p>Daftar tempat ambil belum bisa dimuat.</p>
          <button type="button" className="btn btn--secondary btn--block" onClick={onCobaLagi}>
            Coba lagi
          </button>
        </div>
      );
    }
    return memuat ? (
      <div className="skeleton grup__skeleton grup__skeleton--pendek" aria-hidden="true" />
    ) : null;
  }
  return (
    <fieldset className="grup__tempat l-stack l-stack--sm">
      <legend>Ambil barang di mana?</legend>
      <p className="grup__catatan">
        Zona {pilihan.namaKelurahan} ·{" "}
        <Link to={linkZona} className="grup__tautan">
          Ganti zona
        </Link>
      </p>
      {pilihan.dropPoint.map((d) => (
        <label key={d.kode} className="grup__opsi">
          <input
            type="radio"
            name="tempat-ambil"
            value={d.kode}
            checked={terpilih === d.kode}
            onChange={() => {
              onPilih(d.kode);
            }}
          />
          <span className="grup__opsi-isi">
            <span className="grup__opsi-nama">{d.nama}</span>
            {d.alamatPublik && <span className="grup__catatan">{d.alamatPublik}</span>}
            {d.jamAmbil && <span className="grup__catatan">Jam ambil {d.jamAmbil}</span>}
          </span>
        </label>
      ))}
      <label className="grup__opsi grup__opsi--nonaktif">
        <input type="radio" name="tempat-ambil" value="ANTAR" disabled />
        <span className="grup__opsi-isi">
          <span className="grup__opsi-nama">Antar ke rumah</span>
          <span className="grup__catatan">Antar ke rumah segera tersedia</span>
        </span>
      </label>
    </fieldset>
  );
}

function KartuGalat({ judul, children }: { judul: string; children: ReactNode }) {
  return (
    <section className="grup l-stack" aria-labelledby="judul-halaman">
      <h1 id="judul-halaman">{judul}</h1>
      <div className="card l-stack l-stack--sm" role="alert">
        {children}
      </div>
    </section>
  );
}

function KepalaGrup({
  slot,
  host,
  sekarang,
}: {
  slot: SlotGrup;
  host: string | undefined;
  sekarang: number;
}) {
  const cutOff = Date.parse(slot.cutOffPada);
  return (
    <header className="l-stack l-stack--sm">
      <h1 id="judul-halaman">Belanja Bareng</h1>
      <dl className="grup__kepala">
        {host && (
          <div>
            <dt>Host</dt>
            <dd>{host}</dd>
          </div>
        )}
        <div>
          <dt>Dikirim</dt>
          <dd>
            {hariRelatif(slot.tanggal, sekarang)} {jamSlot(slot.mulai)}–{jamSlot(slot.selesai)} WIB
          </dd>
        </div>
        {!Number.isNaN(cutOff) && (
          <div>
            <dt>Grup tutup</dt>
            <dd>
              {hariRelatif(tanggalWib(cutOff), sekarang)} {jamWibDariIso(slot.cutOffPada)} WIB
            </dd>
          </div>
        )}
      </dl>
    </header>
  );
}

function PesanGalat({
  p,
  asal,
  onCobaLagi,
}: {
  p: PesanGalatAksi;
  asal: string;
  onCobaLagi: () => void;
}) {
  return (
    <div className="grup__galat l-stack l-stack--sm" role="alert">
      <p>{p.pesan}</p>
      {p.aksi === "MASUK" && (
        <Link to={linkMasuk(asal)} className="btn btn--primary btn--block">
          Masuk
        </Link>
      )}
      {p.aksi === "SETUJU_SK" && (
        <Link to={linkPersetujuan(asal)} className="btn btn--primary btn--block">
          Baca &amp; setujui
        </Link>
      )}
      {p.aksi === "PILIH_ZONA" && (
        <Link
          to={`/zona?kembali=${encodeURIComponent(asal)}`}
          className="btn btn--secondary btn--block"
        >
          Pilih zona
        </Link>
      )}
      {(p.aksi === "COBA_LAGI" || p.aksi === "MUAT_ULANG") && (
        <button type="button" className="btn btn--secondary btn--block" onClick={onCobaLagi}>
          {p.aksi === "COBA_LAGI" ? "Coba lagi" : "Muat ulang"}
        </button>
      )}
    </div>
  );
}

function KeranjangSaya({ k }: { k: GrupAnggota }) {
  const baris = k.keranjang.baris;
  return (
    <div className="card l-stack l-stack--sm">
      <h2>Barang kamu</h2>
      {baris.length === 0 ? (
        <>
          <p>Kamu belum menambah barang. Mulai belanja untuk ikut dihitung.</p>
          <Link to="/" className="btn btn--secondary btn--block">
            Mulai belanja
          </Link>
        </>
      ) : (
        <>
          <ul className="grup__barang" aria-label="Barang di keranjang grupmu">
            {baris.map((b) => (
              <li key={b.satuanJualId}>
                <span>
                  {b.namaProduk ?? "Barang tidak tersedia"}
                  {b.namaVarian ? ` · ${b.namaVarian}` : ""}
                  <span className="grup__catatan">
                    {" "}
                    {String(b.qty)} {b.labelSatuan ?? ""}
                    {!b.tayang && " · tidak dijual lagi"}
                  </span>
                </span>
                <span className="num">{b.harga ? rupiah(b.harga.subtotal) : "—"}</span>
              </li>
            ))}
          </ul>
          <p className="grup__total">
            <span>Total kamu</span>
            <span className="num">{rupiah(k.keranjang.total)}</span>
          </p>
          {k.keranjang.perbandingan.hemat > 0 && (
            <p className="grup__catatan">
              Hemat {rupiah(k.keranjang.perbandingan.hemat)} dibanding beli sendiri.
            </p>
          )}
        </>
      )}
    </div>
  );
}

function DaftarAnggota({ a }: { a: GrupAnggota["anggota"] }) {
  return (
    <div className="card l-stack l-stack--sm">
      <h2>Anggota ({a.length} orang)</h2>
      <p className="grup__catatan">Nama disamarkan. Isi belanja anggota lain tidak ditampilkan.</p>
      <ul className="grup__anggota" aria-label="Anggota grup">
        {a.map((x, i) => (
          <li key={`${x.samaran}-${String(i)}`}>
            <span className="grup__avatar" aria-hidden="true">
              {Array.from(x.samaran)[0] ?? "?"}
            </span>
            <span>
              {x.samaran}
              {x.saya && " (kamu)"}
            </span>
            {x.peran === "HOST" && <span className="chip chip--group">Host</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** "Coba lagi" yang nonaktif selama Retry-After (429 / 503 GRUP_SIBUK). Reset lewat `key`. */
function TombolCobaLagi({
  detik,
  sibuk,
  onKlik,
}: {
  detik: number | null;
  sibuk: boolean;
  onKlik: () => void;
}) {
  const [sisa, setSisa] = useState(detik ?? 0);
  useEffect(() => {
    if (sisa <= 0) return;
    const t = window.setTimeout(() => {
      setSisa((n) => n - 1);
    }, 1000);
    return () => {
      window.clearTimeout(t);
    };
  }, [sisa]);
  return (
    <>
      <p aria-live="polite">
        {sisa > 0 ? `Coba lagi dalam ${String(sisa)} detik.` : "Silakan coba lagi."}
      </p>
      <button
        type="button"
        className="btn btn--primary btn--block"
        onClick={onKlik}
        disabled={sibuk || sisa > 0}
      >
        Coba lagi
      </button>
    </>
  );
}
