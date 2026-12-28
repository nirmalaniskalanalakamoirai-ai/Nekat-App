// H-09 Checkout grup — /checkout/:kode (T-033c, T-007 H-09; kontrak API T-033b).
// SEMUA angka dari pratinjau server (GET /api/grup/:kode/checkout); klien tidak menghitung harga, ongkir,
// diskon, PPN, atau saldo. "Siap" mengirim total yang sedang ditampilkan (`totalDilihatRp`); host
// menerbitkan dengan `totalDisetujuiRp` (bayar semua K-25/K-17 atau pakai saldo). 409 CHECKOUT_BERUBAH →
// total terbaru ditampilkan dan pembeli diminta setuju ulang. Setelah terbit → H-10 (/tagihan/:id, T-029).
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useId, useReducer, useRef, useState, type ReactNode } from "react";
import { Link, Navigate, useNavigate, useParams } from "react-router";
import { apiAlamat } from "../alamat/api";
import { KUNCI_QUERY_ALAMAT, PilihAlamat, type PropsPilihAlamat } from "../alamat/PilihAlamat";
import { GalatGrup } from "../grup/api";
import { normalisasiKode, pathCheckout, pathGrup } from "../grup/kode";
import { hariRelatif, jamWibDariIso, tanggalWib } from "../grup/link";
import { PilihDropPoint } from "../grup/PilihDropPoint";
import { KUNCI_GRUP_SAYA } from "../grup/sesi";
import type { GalatRingkas } from "../grup/tampilan";
import { NILAI_ANTAR_RUMAH, opsiDropPointUntukTujuan, type OpsiDropPoint } from "../grup/tujuan";
import { ID_PITA_OFFLINE, useOnline } from "../jaringan/online";
import { PilihanKartu } from "../komponen/PilihanKartu/PilihanKartu";
import { linkMasuk } from "../masuk/tujuan";
import { rupiah } from "../tagihan/format";
import { ambilDaftarZona } from "../zona/api";
import { useZonaTerpilih } from "../zona/simpanan";
import {
  apiCheckout,
  type BodySiap,
  type NilaiPilihanGagal,
  type PilihanGagal,
  type BodyTerbit,
  type CaraBayar,
  type Pratinjau,
  type SaldoPerkiraan,
  type TagihanRingkas,
  type UangCheckout,
} from "./api";
import {
  DRAF_TUJUAN_AWAL,
  modelTujuan,
  alamatDariNilai,
  nilaiAlamat,
  nilaiTujuanServer,
  radioDariNilai,
  reduksiDrafTujuan,
  risikoGantiTujuan,
  tekanSimpanTujuan,
  tujuanDariNilai,
  type ModelTujuan,
} from "./ganti-tujuan";
import {
  aksiAnggota,
  barisRincian,
  caraKirimGabungan,
  pesanGalatCheckout,
  putuskanTampilanCheckout,
  saldoDihitungServer,
  statusTerbit,
  tagihanTujuan,
  teksJenisHarga,
  teksPpn,
  totalHost,
  type PesanGalatCheckout,
  type TotalBerubah,
} from "./logika";
import {
  dataHostSegar,
  keadaanKartuBerubah,
  konfirmasiBerlaku,
  modelCta,
  NiatTerbit,
  PILIHAN_HOST_AWAL,
  reduksiPilihanHost,
  siapkanTerbit,
  tanganiGalatAksi,
  type KeadaanKartuBerubah,
  type ModelCta,
} from "./terbit";
import { T } from "./teks";
import "./checkout.css";

/** Polling ringan selama pengumpulan: host melihat jumlah anggota Siap, anggota melihat tagihan terbit. */
const INTERVAL_POLLING_MS = 30_000;

function ringkas(e: unknown): (GalatRingkas & { rincian: GalatGrup["rincian"] }) | null {
  if (!e) return null;
  if (e instanceof GalatGrup) {
    return {
      status: e.status,
      kode: e.kode,
      pesan: e.message,
      cobaLagiDetik: e.cobaLagiDetik,
      rincian: e.rincian,
    };
  }
  return {
    status: 500,
    kode: "INTERNAL",
    pesan: "Terjadi gangguan. Coba lagi.",
    cobaLagiDetik: null,
    rincian: null,
  };
}

const acakKripto = (n: number) => crypto.getRandomValues(new Uint8Array(n));

export function HalamanCheckout() {
  const { kode: mentah } = useParams();
  const kode = normalisasiKode(mentah);
  if (kode && mentah !== kode) return <Navigate to={pathCheckout(kode)} replace />;
  return <IsiCheckout kode={kode} />;
}

function IsiCheckout({ kode }: { kode: string | null }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const online = useOnline();
  const zonaTersimpan = useZonaTerpilih();
  const k = kode ?? "";
  const kunci = ["checkout", k] as const;

  // Cara bayar / saldo / konfirmasi terbit: setiap pilihan berubah → konfirmasi dibatalkan.
  const [pilihan, ubahPilihan] = useReducer(reduksiPilihanHost, PILIHAN_HOST_AWAL);
  // CU-05: pilihan "Pakai Saldo NEKAT" yang belum disimpan → pratinjau diminta dengan `?pakaiSaldo=1`.
  const mintaSaldo = pilihan.pakaiSaldo === true;
  const q = useQuery({
    queryKey: mintaSaldo ? [...kunci, "saldo"] : kunci,
    queryFn: () => apiCheckout.pratinjau(k, false, mintaSaldo),
    placeholderData: (lama) => lama,
    enabled: kode !== null,
    retry: false,
    refetchOnWindowFocus: false,
    refetchInterval: (query) =>
      query.state.data && !query.state.data.grup.tagihanTerbit ? INTERVAL_POLLING_MS : false,
    refetchIntervalInBackground: false,
  });
  const p = q.data;
  const host = p?.grup.peranSaya === "HOST";
  const pengumpulan = p !== undefined && !p.grup.tagihanTerbit;

  const caraBayar = pilihan.caraBayar;
  const konfirmasi = pilihan.konfirmasi;
  const pakaiSaldo = pilihan.pakaiSaldo ?? p?.siap.pakaiSaldo ?? false;

  // R-1 (K-32): rincian "bayar semua" hanya diminta eksplisit oleh host.
  const qHost = useQuery({
    queryKey: [...kunci, "HOST"],
    queryFn: () => apiCheckout.pratinjau(k, true),
    enabled: host && pengumpulan && caraBayar === "HOST",
    retry: false,
    refetchOnWindowFocus: false,
    // Sama dengan pratinjau utama: total gabungan ikut segar selama pengumpulan.
    refetchInterval: (query) =>
      query.state.data && !query.state.data.grup.tagihanTerbit ? INTERVAL_POLLING_MS : false,
    refetchIntervalInBackground: false,
  });

  const zonaQ = useQuery({
    queryKey: ["zona"],
    queryFn: ambilDaftarZona,
    enabled: pengumpulan,
    staleTime: 5 * 60_000,
    retry: 1,
  });
  const kodeDpServer =
    p?.tujuanSaya.caraKirim === "DROP_POINT" ? (p.tujuanSaya.dropPoint?.kode ?? null) : null;
  // CU-03: nilai tujuan server (drop point / `alamat:{id}` / antar tanpa alamat).
  const nilaiServer = p ? nilaiTujuanServer(p) : null;
  // Zona grup dari server (alamat antar & drop point wajib di zona ini); cadangan perilaku lama.
  const zonaGrup = zonaQ.data?.zona.find((z) => z.kode === p?.grup.zonaKode) ?? null;
  const opsiDp =
    zonaGrup && zonaGrup.dropPoint.length > 0
      ? { opsi: zonaGrup.dropPoint, bawaan: zonaGrup.dropPoint[0]?.kode ?? null }
      : opsiDropPointUntukTujuan(zonaQ.data?.zona, kodeDpServer, zonaTersimpan);

  // Putaran 2 (WCAG 3.2.2): pilihan tempat ambil disimpan lokal dulu; dikirim lewat "Simpan tempat ambil".
  const [draf, ubahDraf] = useReducer(reduksiDrafTujuan, DRAF_TUJUAN_AWAL);
  useEffect(() => {
    // Server sudah sama dengan draf (tersimpan / dari perangkat lain): kembali mengikuti server.
    if (draf.kode !== null && draf.kode === nilaiServer) ubahDraf({ jenis: "SELESAI" });
  }, [draf.kode, nilaiServer]);

  // CU-03: daftar alamat hanya dimuat saat opsi antar ke rumah terlihat terpilih.
  const nilaiTampil = draf.kode ?? nilaiServer;
  const antarTerpilih = radioDariNilai(nilaiTampil) === NILAI_ANTAR_RUMAH;
  const qAlamat = useQuery({
    queryKey: KUNCI_QUERY_ALAMAT,
    queryFn: apiAlamat.daftar,
    enabled: pengumpulan && antarTerpilih && p.grup.zonaKode !== null,
    retry: false,
    refetchOnWindowFocus: false,
  });

  // Setelah ganti mode, data `?mode=HOST` lama tidak dipakai/diklik sampai data baru datang.
  const pHost = dataHostSegar(qHost.data, qHost.dataUpdatedAt, pilihan.modeDigantiPada);
  const st = p ? statusTerbit(p, pHost, caraBayar, pakaiSaldo) : null;
  // Putaran 2: konfirmasi terbit terikat pada total saat "Terbitkan" ditekan; total berubah (polling) atau
  // status jadi tidak boleh → konfirmasi dibatalkan.
  const konfirmasiSah = st !== null && konfirmasiBerlaku(konfirmasi, st);
  useEffect(() => {
    if (konfirmasi && !konfirmasiSah) ubahPilihan({ jenis: "BATAL_KONFIRMASI" });
  }, [konfirmasi, konfirmasiSah]);

  const [pesan, setPesan] = useState<PesanGalatCheckout | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [berubah, setBerubah] = useState<TotalBerubah | null>(null);
  // Satu kunci idempotensi per niat terbit: dipakai ulang saat dicoba lagi (jaringan putus / 409).
  const [niat] = useState(() => new NiatTerbit(acakKripto));

  const segarkan = () => qc.invalidateQueries({ queryKey: kunci });
  const tutupBerubah = useCallback(() => {
    setBerubah(null);
  }, []);
  /** Galat aksi → kartu "Total berubah" (409) atau pesan; kunci niat terbit tetap dipakai ulang. */
  const galatAksi = (
    e: unknown,
    aksi: TotalBerubah["aksi"] = "SIAP",
    dilihatRp: number | null = null,
  ) => {
    const g = ringkas(e);
    if (!g) return;
    const h = tanganiGalatAksi(g, aksi, dilihatRp, Date.now());
    if (h.jenis === "BERUBAH") setBerubah(h.berubah);
    else setPesan(h.pesan);
    if (h.segarkan) void segarkan();
  };
  const mulaiAksi = () => {
    setPesan(null);
    setInfo(null);
  };

  const tujuanM = useMutation({
    mutationFn: (nilai: string) => {
      const t = tujuanDariNilai(nilai);
      if (!t) throw new GalatGrup(422, "TUJUAN_TIDAK_VALID", T.pilihTujuanDulu);
      return apiCheckout.ubahTujuan(k, t);
    },
    onMutate: mulaiAksi,
    onSuccess: async () => {
      setBerubah(null);
      // Tunggu pratinjau baru agar radio tidak sempat kembali ke tujuan lama (isPending tetap true).
      await segarkan();
      ubahDraf({ jenis: "SELESAI" });
      setInfo(T.tujuanTersimpan);
    },
    onError: (e) => {
      galatAksi(e);
    },
  });

  const siapM = useMutation({
    mutationFn: (b: BodySiap) => apiCheckout.siap(k, b),
    onMutate: mulaiAksi,
    onSuccess: () => {
      setBerubah(null);
      ubahPilihan({ jenis: "SELESAI" });
      void segarkan();
    },
    onError: (e, b) => {
      galatAksi(e, "SIAP", b.totalDilihatRp ?? null);
    },
  });

  const terbitM = useMutation({
    mutationFn: (v: { body: BodyTerbit; dilihatRp: number | null }) =>
      apiCheckout.terbitkan(k, v.body),
    onMutate: mulaiAksi,
    onSuccess: (h) => {
      niat.selesai();
      ubahPilihan({ jenis: "SELESAI" });
      setBerubah(null);
      void qc.invalidateQueries({ queryKey: KUNCI_GRUP_SAYA, exact: true });
      void qc.invalidateQueries({ queryKey: ["grup", k] });
      const t = tagihanTujuan(h.tagihanSaya);
      if (t) {
        void navigate(`/tagihan/${encodeURIComponent(t.id)}`);
        return;
      }
      void segarkan();
    },
    onError: (e, v) => {
      ubahPilihan({ jenis: "BATAL_KONFIRMASI" });
      galatAksi(e, "TERBIT", v.dilihatRp);
    },
  });

  // T-069 K-11 / CO-01: pilihan lanjut harga satuan / batal (server menyimpan; tampilan ikut pratinjau baru).
  const pilihanM = useMutation({
    mutationFn: (pilihan: NilaiPilihanGagal) => apiCheckout.pilihanGagal(k, pilihan),
    onMutate: mulaiAksi,
    onSuccess: () => {
      void segarkan();
    },
    onError: (e) => {
      galatAksi(e);
    },
  });

  const sibuk = tujuanM.isPending || siapM.isPending || terbitM.isPending || pilihanM.isPending;

  const tampilan = putuskanTampilanCheckout({
    kodeValid: kode !== null,
    data: p,
    galat: p ? null : ringkas(q.error),
    online,
  });

  const asal = kode ? pathCheckout(kode) : "/";

  switch (tampilan.jenis) {
    case "MEMUAT":
      return (
        <section className="checkout l-stack" aria-busy="true" aria-labelledby="judul-halaman">
          <h1 id="judul-halaman">{T.judul}</h1>
          <p className="sr-only" role="status">
            {T.memuat}
          </p>
          <div className="skeleton checkout__skeleton" />
          <div className="skeleton checkout__skeleton checkout__skeleton--pendek" />
        </section>
      );
    case "TIDAK_DITEMUKAN":
      return (
        <KartuGalat judul={T.tidakDitemukanJudul}>
          <p>{T.tidakDitemukanIsi}</p>
          <Link to="/" className="btn btn--primary btn--block">
            {T.keKatalog}
          </Link>
        </KartuGalat>
      );
    case "BELUM_MASUK":
      return (
        <KartuGalat judul={T.belumMasukJudul}>
          <p>{T.belumMasukIsi}</p>
          <Link to={linkMasuk(asal)} className="btn btn--primary btn--block">
            {T.masuk}
          </Link>
        </KartuGalat>
      );
    case "AKUN_TIDAK_AKTIF":
      return (
        <KartuGalat judul={T.akunTidakAktifJudul}>
          <p>{tampilan.pesan}</p>
          <Link to="/" className="btn btn--secondary btn--block">
            {T.keKatalog}
          </Link>
        </KartuGalat>
      );
    case "TERLALU_SERING":
    case "BELUM_TERSEDIA":
      return (
        <KartuGalat
          judul={tampilan.jenis === "TERLALU_SERING" ? T.terlaluSeringJudul : T.belumTersediaJudul}
        >
          {tampilan.jenis === "BELUM_TERSEDIA" && <p>{tampilan.pesan}</p>}
          <TombolCobaLagi
            key={q.errorUpdatedAt}
            detik={tampilan.detik}
            sibuk={q.isFetching}
            onKlik={() => void q.refetch()}
          />
        </KartuGalat>
      );
    case "OFFLINE":
    case "GALAT":
      return (
        <KartuGalat judul={T.galatJudul}>
          <p>{tampilan.jenis === "OFFLINE" ? T.offline : tampilan.pesan}</p>
          <button
            type="button"
            className="btn btn--primary btn--block"
            onClick={() => void q.refetch()}
            disabled={q.isFetching}
          >
            {T.cobaLagi}
          </button>
        </KartuGalat>
      );
    case "TERBIT":
      return <BagianTerbit p={tampilan.data} />;
    case "PENGUMPULAN":
      break;
  }

  const d = tampilan.data;
  const memuatHost = host && caraBayar === "HOST" && pHost === undefined && !qHost.isError;
  // `?mode=HOST` gagal dan belum ada data segar: pesan galat + "Coba lagi" (putaran 2).
  const galatHost =
    host && caraBayar === "HOST" && pHost === undefined && qHost.isError
      ? ringkas(qHost.error)
      : null;
  const aksi = aksiAnggota(d);
  const stTerbit = st ?? statusTerbit(d, pHost, caraBayar, pakaiSaldo);
  const totalHostRp = totalHost(d, pHost, caraBayar);
  const saldoSumber: SaldoPerkiraan | null =
    host && caraBayar === "HOST"
      ? (pHost?.bayarSemua?.saldo ?? null)
      : (d.tagihanSaya?.saldo ?? null);
  // Perkiraan saldo dari server hanya ditampilkan bila server menghitungnya DENGAN saldo dipakai.
  const saldoServer = saldoDihitungServer({
    host,
    caraBayar,
    pakaiSaldo,
    tersimpanPakaiSaldo: d.siap.pakaiSaldo,
    dimintaDenganSaldo: mintaSaldo && !q.isPlaceholderData,
  });

  const kirimSiap = (totalRp: number) => {
    siapM.mutate({ siap: true, pakaiSaldo, totalDilihatRp: totalRp });
  };
  const kirimTerbit = (totalRp: number | null) => {
    const h = siapkanTerbit(niat, caraBayar, pakaiSaldo, totalRp);
    if (h.jenis === "GALAT") {
      setPesan(h.pesan);
      return;
    }
    terbitM.mutate({ body: h.body, dilihatRp: h.dilihatRp });
  };
  const kartuBerubah = berubah
    ? keadaanKartuBerubah(berubah, {
        memuat: q.isFetching || (berubah.aksi === "TERBIT" && qHost.isFetching),
        totalSekarang: berubah.aksi === "SIAP" ? (d.tagihanSaya?.totalRp ?? null) : totalHostRp,
        dataPada:
          berubah.aksi === "TERBIT" && caraBayar === "HOST" ? qHost.dataUpdatedAt : q.dataUpdatedAt,
      })
    : null;

  const risikoTujuan = risikoGantiTujuan(d);
  const mTujuan = modelTujuan({
    draf,
    kodeServer: nilaiServer,
    kodeDikirim: tujuanM.isPending ? tujuanM.variables : null,
    sibuk,
    online,
    risiko: risikoTujuan,
  });
  const kirimTujuan = () => {
    if (draf.kode !== null) tujuanM.mutate(draf.kode);
  };
  // Data ada pada tahap ini, jadi waktu respons selalu terisi (jam HP hanya untuk "hari ini/besok").
  const sekarang = q.dataUpdatedAt;

  return (
    <section className="checkout l-stack" aria-labelledby="judul-halaman">
      <KepalaCheckout p={d} sekarang={sekarang} />

      {info && (
        <p className="checkout__info" role="status">
          {info}
        </p>
      )}
      {pesan && (
        <PesanAksi
          p={pesan}
          asal={asal}
          kode={d.grup.kode}
          onCobaLagi={() => {
            setPesan(null);
            void segarkan();
          }}
        />
      )}
      {berubah && kartuBerubah && (
        <KartuBerubah
          // 409 berikutnya = kartu baru (fokus & scroll ulang).
          key={berubah.padaMs}
          b={berubah}
          keadaan={kartuBerubah}
          sibuk={sibuk}
          onSetuju={(rp) => {
            if (berubah.aksi === "SIAP") kirimSiap(rp);
            else kirimTerbit(rp);
          }}
          onBatal={tutupBerubah}
        />
      )}
      {!d.masalah && d.peringatan && (
        <p className="checkout__masalah" role="status">
          {d.peringatan.pesan}
        </p>
      )}
      {d.pilihanGagal && !d.grup.tagihanTerbit && (
        <BagianPilihanGagal
          p={d.pilihanGagal}
          sibuk={sibuk}
          online={online}
          onPilih={(x) => {
            pilihanM.mutate(x);
          }}
        />
      )}
      {d.masalah && (
        <div className="checkout__masalah l-stack l-stack--sm" role="status">
          <p>{d.masalah.pesan}</p>
          <Link to={pathGrup(d.grup.kode)} className="btn btn--secondary btn--block">
            {T.keGrup}
          </Link>
        </div>
      )}

      <div className="card l-stack l-stack--sm">
        <BagianTujuan
          o={opsiDp}
          m={mTujuan}
          sibuk={sibuk}
          menyimpan={tujuanM.isPending}
          antarTidakTersedia={d.grup.zonaKode !== null && !d.grup.antarRumahTersedia}
          alamat={
            d.grup.zonaKode === null || !d.grup.antarRumahTersedia
              ? null
              : {
                  zona: {
                    zonaKode: d.grup.zonaKode,
                    namaKelurahan: zonaGrup?.namaKelurahan ?? T.zonaGrup,
                  },
                  daftar: qAlamat.data?.alamat,
                  memuat: qAlamat.isLoading,
                  galat: qAlamat.isError ? T.alamatGagalDimuat : null,
                }
          }
          onPilih={(nilai) => {
            // Antar ke rumah dipilih lagi saat server sudah antar → ikuti alamat tersimpan.
            if (nilai === NILAI_ANTAR_RUMAH && radioDariNilai(nilaiServer) === NILAI_ANTAR_RUMAH) {
              ubahDraf({ jenis: "SELESAI" });
            } else {
              ubahDraf({ jenis: "PILIH", kode: nilai });
            }
          }}
          onAlamat={(id) => {
            ubahDraf({ jenis: "PILIH", kode: nilaiAlamat(id) });
          }}
          onSimpan={() => {
            const h = tekanSimpanTujuan(draf, nilaiServer, risikoTujuan);
            if (h === "KONFIRMASI") ubahDraf({ jenis: "MINTA_KONFIRMASI" });
            else if (h === "KIRIM") kirimTujuan();
          }}
          onYa={() => {
            ubahDraf({ jenis: "TUTUP_KONFIRMASI" });
            kirimTujuan();
          }}
          onTutupKonfirmasi={() => {
            ubahDraf({ jenis: "TUTUP_KONFIRMASI" });
          }}
          onBatalkan={() => {
            ubahDraf({ jenis: "SELESAI" });
          }}
          kembali={asal}
        />
      </div>

      {d.tagihanSaya && (
        <>
          <BagianBarang p={d} />
          <div className="card l-stack l-stack--sm">
            <h2>{T.rincian}</h2>
            <RincianUang
              u={d.tagihanSaya}
              caraKirim={d.tagihanSaya.caraKirim}
              labelTotal={T.totalKamu}
            />
            <p className="checkout__catatan">{teksPpn(d.tagihanSaya.ppn.status)}</p>
            {d.tagihanSaya.gratisOngkir.status === "TIDAK_MEMENUHI_SYARAT" &&
              d.tagihanSaya.gratisOngkir.alasan.map((a) => (
                <p key={a.kode} className="checkout__catatan">
                  {a.pesan}
                </p>
              ))}
            <p className="checkout__catatan">{T.totalPerkiraan}</p>
          </div>
        </>
      )}

      {host && (
        <BagianHost
          p={d}
          pHost={pHost}
          memuatHost={memuatHost}
          caraBayar={caraBayar}
          galatHost={galatHost}
          galatPadaHost={qHost.errorUpdatedAt}
          memuatUlangHost={qHost.isFetching}
          onCobaLagiHost={() => void qHost.refetch()}
          onCaraBayar={(c) => {
            ubahPilihan({ jenis: "CARA_BAYAR", nilai: c, padaMs: Date.now() });
            setBerubah(null);
          }}
          nonaktif={sibuk}
        />
      )}

      {saldoSumber && saldoSumber.tersediaRp > 0 && (
        <BagianSaldo
          s={saldoSumber}
          pakai={pakaiSaldo}
          dihitungServer={saldoServer}
          nonaktif={sibuk || (!host && d.siap.saya)}
          onUbah={(v) => {
            ubahPilihan({ jenis: "SALDO", nilai: v });
            setBerubah(null);
          }}
        />
      )}

      {host ? (
        <>
          <p className="checkout__catatan">{T.peringatanTerbit}</p>
          <BagianHostSiap
            aksi={aksi}
            sibuk={sibuk}
            online={online}
            onSiap={kirimSiap}
            onBatalSiap={() => {
              siapM.mutate({ siap: false, pakaiSaldo: false });
            }}
          />
        </>
      ) : (
        <BagianAnggota
          aksi={aksi}
          kode={d.grup.kode}
          sibuk={sibuk}
          online={online}
          onBatalSiap={() => {
            siapM.mutate({ siap: false, pakaiSaldo: false });
          }}
        />
      )}

      {/* Selama kartu "Total berubah" terbuka, persetujuan ulang hanya lewat kartu itu. */}
      {!berubah && (
        <BilahCta
          model={modelCta({
            host,
            st: stTerbit,
            aksi,
            konfirmasi: konfirmasiSah ? konfirmasi : null,
            online,
            tujuanBelumDisimpan: mTujuan.belumDisimpan,
          })}
          sibuk={sibuk}
          onSiap={kirimSiap}
          onMintaKonfirmasi={(totalRp) => {
            ubahPilihan({ jenis: "MINTA_KONFIRMASI", totalRp });
          }}
          onTerbit={kirimTerbit}
          onBatalKonfirmasi={() => {
            ubahPilihan({ jenis: "BATAL_KONFIRMASI" });
          }}
        />
      )}
    </section>
  );
}

function KartuGalat({ judul, children }: { judul: string; children: ReactNode }) {
  return (
    <section className="checkout l-stack" aria-labelledby="judul-halaman">
      <h1 id="judul-halaman">{judul}</h1>
      <div className="card l-stack l-stack--sm" role="alert">
        {children}
      </div>
    </section>
  );
}

function KepalaCheckout({ p, sekarang }: { p: Pratinjau; sekarang: number }) {
  const cutOff = Date.parse(p.grup.cutOffPada);
  return (
    <header className="l-stack l-stack--sm">
      <Link to={pathGrup(p.grup.kode)} className="checkout__kembali">
        ‹ {T.kembaliKeGrup}
      </Link>
      <h1 id="judul-halaman">{T.judul}</h1>
      {!Number.isNaN(cutOff) && (
        <p className="checkout__catatan">
          {T.grupTutup(
            `${hariRelatif(tanggalWib(cutOff), sekarang)} ${jamWibDariIso(p.grup.cutOffPada)}`,
          )}
        </p>
      )}
      {p.jenisHarga && (
        <p className={p.jenisHarga === "GRUP" ? "chip chip--success" : "chip chip--warning"}>
          {p.jenisHarga === "GRUP" ? T.hargaGrupBerlaku : T.hargaSatuanBerlaku}
        </p>
      )}
    </header>
  );
}

function BagianTujuan({
  o,
  m,
  sibuk,
  menyimpan,
  alamat,
  antarTidakTersedia,
  onPilih,
  onAlamat,
  onSimpan,
  onYa,
  onTutupKonfirmasi,
  onBatalkan,
  kembali,
}: {
  o: OpsiDropPoint;
  m: ModelTujuan;
  sibuk: boolean;
  menyimpan: boolean;
  /** CU-03: null = zona grup tidak diketahui → antar ke rumah tidak bisa dipilih. */
  alamat: Omit<PropsPilihAlamat, "alamatId" | "onAlamat"> | null;
  /** AL-02: ongkir minimum zona grup belum diisi → opsi antar nonaktif dengan pesan jelas. */
  antarTidakTersedia: boolean;
  onPilih: (nilai: string) => void;
  onAlamat: (id: string) => void;
  onSimpan: () => void;
  onYa: () => void;
  onTutupKonfirmasi: () => void;
  onBatalkan: () => void;
  kembali: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const refYa = useRef<HTMLButtonElement>(null);
  const refSimpan = useRef<HTMLButtonElement>(null);
  const idKonfirmasi = useId();
  const idAlasan = useId();
  const adaKonfirmasi = m.konfirmasi !== null;
  const adaSimpan = m.simpan !== null;
  const konfirmasiSebelumnya = useRef(false);
  useEffect(() => {
    // Konfirmasi muncul → fokus ke "Ya"; ditutup (Batal / Ya → "Menyimpan…") → kembali ke tombol simpan.
    if (adaKonfirmasi) refYa.current?.focus();
    else if (konfirmasiSebelumnya.current) refSimpan.current?.focus();
    konfirmasiSebelumnya.current = adaKonfirmasi;
  }, [adaKonfirmasi]);
  useEffect(() => {
    // Tombol simpan hilang (tersimpan / dibatalkan) saat sedang fokus → fokus ke radio terpilih.
    if (adaSimpan) return;
    const aktif = document.activeElement;
    if (aktif === null || aktif === document.body) {
      ref.current?.querySelector<HTMLInputElement>("input[type=radio]:checked")?.focus();
    }
  }, [adaSimpan]);

  if (o.opsi.length === 0) {
    return (
      <>
        <h2>{T.caraKirim}</h2>
        <p>{T.belumAdaDropPoint}</p>
        <Link
          to={`/zona?kembali=${encodeURIComponent(kembali)}`}
          className="btn btn--secondary btn--block"
        >
          {T.pilihZona}
        </Link>
      </>
    );
  }
  return (
    <div ref={ref} className="l-stack l-stack--sm">
      <PilihDropPoint
        o={o}
        terpilih={radioDariNilai(m.terpilih)}
        onPilih={onPilih}
        sibuk={sibuk}
        denganAntarRumah
        antarRumahAktif={alamat !== null}
        {...(antarTidakTersedia ? { antarRumahKet: T.antarRumahTidakTersedia } : {})}
        legend={T.caraKirim}
        catatan={T.gantiTujuanCatatan}
      />
      {alamat !== null && radioDariNilai(m.terpilih) === NILAI_ANTAR_RUMAH && (
        <PilihAlamat
          {...alamat}
          nama="alamat-checkout"
          alamatId={alamatDariNilai(m.terpilih)}
          onAlamat={onAlamat}
        />
      )}
      {m.konfirmasi !== null ? (
        <div
          className="checkout__konfirmasi l-stack l-stack--sm"
          role="group"
          aria-labelledby={idKonfirmasi}
        >
          <p id={idKonfirmasi} className="checkout__tebal">
            {m.konfirmasi}
          </p>
          <div className="l-stack l-stack--sm">
            <button
              ref={refYa}
              type="button"
              className="btn btn--primary btn--block"
              onClick={onYa}
            >
              {T.yaGantiTujuan}
            </button>
            <button type="button" className="btn btn--ghost btn--block" onClick={onTutupKonfirmasi}>
              {T.batal}
            </button>
          </div>
        </div>
      ) : (
        m.simpan !== null && (
          <div className="l-stack l-stack--sm">
            <p id={idAlasan} className="checkout__alasan" aria-live="polite">
              {m.simpan.alasan ?? (menyimpan ? T.menyimpanTujuan : T.tujuanBelumDisimpan)}
            </p>
            <div className="l-stack l-stack--sm">
              <button
                ref={refSimpan}
                type="button"
                className="btn btn--primary btn--block"
                aria-disabled={!m.simpan.aktif || undefined}
                aria-describedby={idAlasan}
                aria-busy={menyimpan || undefined}
                onClick={() => {
                  if (m.simpan?.aktif) onSimpan();
                }}
              >
                {menyimpan ? T.menyimpanTujuan : T.simpanTujuan}
              </button>
              <button
                type="button"
                className="btn btn--ghost btn--block"
                aria-disabled={menyimpan || undefined}
                onClick={() => {
                  if (!menyimpan) onBatalkan();
                }}
              >
                {T.batalkanPerubahan}
              </button>
            </div>
          </div>
        )
      )}
    </div>
  );
}

function BagianBarang({ p }: { p: Pratinjau }) {
  const t = p.tagihanSaya;
  if (!t) return null;
  return (
    <details className="card checkout__lipat" open>
      <summary>
        <h2>
          {T.barangKamu} ({t.baris.length})
        </h2>
      </summary>
      <ul className="checkout__daftar" aria-label={T.barangKamu}>
        {t.baris.map((b) => (
          <li key={b.satuanJualId}>
            <span className="checkout__nama">
              {b.nama}
              <span className="checkout__catatan">
                {T.qtyHarga(b.qty, b.hargaRp)} · {teksJenisHarga(b.jenisHarga)}
              </span>
            </span>
            <span className="num">{rupiah(b.subtotalRp)}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}

function RincianUang({
  u,
  caraKirim,
  labelTotal,
}: {
  u: UangCheckout;
  caraKirim: "ANTAR_RUMAH" | "DROP_POINT" | null;
  labelTotal: string;
}) {
  return (
    <dl className="checkout__rincian">
      {barisRincian(u, caraKirim).map((r) => (
        <div key={r.kunci}>
          <dt>
            {r.label}
            {r.catatan && <span className="checkout__catatan"> · {r.catatan}</span>}
          </dt>
          <dd className="num">
            {r.kurang ? "−" : ""}
            {rupiah(r.nilaiRp)}
          </dd>
        </div>
      ))}
      <div className="checkout__total" aria-live="polite">
        <dt>{labelTotal}</dt>
        <dd className="num">{rupiah(u.totalRp)}</dd>
      </div>
    </dl>
  );
}

function BagianSaldo({
  s,
  pakai,
  dihitungServer,
  nonaktif,
  onUbah,
}: {
  s: SaldoPerkiraan;
  pakai: boolean;
  dihitungServer: boolean;
  nonaktif: boolean;
  onUbah: (v: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="card l-stack l-stack--sm">
      <div className="checkout__toggle">
        <input
          id={id}
          type="checkbox"
          role="switch"
          checked={pakai}
          disabled={nonaktif}
          onChange={(e) => {
            onUbah(e.target.checked);
          }}
        />
        <label htmlFor={id}>
          <span className="checkout__tebal">{T.pakaiSaldo}</span>
          <span className="checkout__catatan num"> · {T.saldoTersedia(s.tersediaRp)}</span>
        </label>
      </div>
      {pakai &&
        (dihitungServer ? (
          <dl className="checkout__rincian">
            <div>
              <dt>{T.saldoDipakai}</dt>
              <dd className="num">−{rupiah(s.dipakaiPerkiraanRp)}</dd>
            </div>
            <div className="checkout__total">
              <dt>{T.sisaBayar}</dt>
              <dd className="num">{rupiah(s.sisaBayarPerkiraanRp)}</dd>
            </div>
          </dl>
        ) : (
          <p className="checkout__catatan">{T.saldoCatatan}</p>
        ))}
    </div>
  );
}

function BagianHost({
  p,
  pHost,
  memuatHost,
  caraBayar,
  galatHost,
  galatPadaHost,
  memuatUlangHost,
  onCobaLagiHost,
  onCaraBayar,
  nonaktif,
}: {
  p: Pratinjau;
  pHost: Pratinjau | undefined;
  memuatHost: boolean;
  caraBayar: CaraBayar;
  galatHost: ReturnType<typeof ringkas>;
  galatPadaHost: number;
  memuatUlangHost: boolean;
  onCobaLagiHost: () => void;
  onCaraBayar: (c: CaraBayar) => void;
  nonaktif: boolean;
}) {
  const n = pHost?.bayarSemua?.anggota.length ?? p.syarat?.akunBerbarang ?? 0;
  const bs = pHost?.bayarSemua ?? null;
  return (
    <div className="card l-stack l-stack--sm">
      <p className="checkout__tebal" aria-live="polite">
        {p.siap.belumSiap > 0 ? T.menungguSiap(p.siap.belumSiap) : T.semuaSiap}
      </p>
      <PilihanKartu
        legend={T.siapaBayar}
        opsi={[
          { nilai: "SENDIRI", judul: T.bayarSendiri },
          { nilai: "HOST", judul: T.bayarSemua(n) },
        ]}
        terpilih={caraBayar}
        onPilih={(v) => {
          onCaraBayar(v === "HOST" ? "HOST" : "SENDIRI");
        }}
        nonaktif={nonaktif}
      />
      {caraBayar === "HOST" &&
        (memuatHost ? (
          <div className="skeleton checkout__skeleton checkout__skeleton--pendek" />
        ) : bs ? (
          <div className="l-stack l-stack--sm">
            <h2>{T.rincianAnggota}</h2>
            <ul className="checkout__daftar" aria-label={T.rincianAnggota}>
              {bs.anggota.map((a, i) => (
                <li key={`${a.samaran}-${String(i)}`}>
                  <span>
                    {a.samaran} {a.saya && T.kamu}
                  </span>
                  <span className="num">{rupiah(a.totalRp)}</span>
                </li>
              ))}
            </ul>
            <RincianUang u={bs} caraKirim={caraKirimGabungan(bs)} labelTotal={T.totalGrup} />
            <p className="checkout__catatan">{T.selisihKeSaldo}</p>
          </div>
        ) : galatHost ? (
          <div className="checkout__galat l-stack l-stack--sm" role="alert">
            <p>
              {T.galatHost} {pesanGalatCheckout(galatHost).pesan}
            </p>
            <TombolCobaLagi
              key={galatPadaHost}
              detik={galatHost.cobaLagiDetik}
              sibuk={memuatUlangHost}
              onKlik={onCobaLagiHost}
            />
          </div>
        ) : (
          pHost?.masalah && <p className="checkout__catatan">{pHost.masalah.pesan}</p>
        ))}
    </div>
  );
}

/**
 * T-069 (N-06): host menandai Siap sebagai cadangan bila tagihan tidak sempat ia terbitkan — J-04 menerbitkan
 * otomatis di batas dan host berbarang yang belum Siap dikeluarkan. Total yang disetujui = total yang tampil.
 */
function BagianHostSiap({
  aksi,
  sibuk,
  online,
  onSiap,
  onBatalSiap,
}: {
  aksi: ReturnType<typeof aksiAnggota>;
  sibuk: boolean;
  online: boolean;
  onSiap: (totalRp: number) => void;
  onBatalSiap: () => void;
}) {
  const judulId = useId();
  if (aksi.jenis !== "BISA_SIAP" && aksi.jenis !== "SUDAH_SIAP") return null;
  return (
    <section className="card l-stack l-stack--sm" aria-labelledby={judulId}>
      <h2 id={judulId}>{T.hostSiapJudul}</h2>
      <p className="checkout__catatan">{T.hostSiapIsi}</p>
      {aksi.jenis === "SUDAH_SIAP" ? (
        <>
          <p className="checkout__tebal" role="status">
            ✓ {T.sudahSiap}
          </p>
          {aksi.totalDisetujuiRp !== null && (
            <p className="num">{T.sudahSiapTotal(aksi.totalDisetujuiRp)}</p>
          )}
          <button
            type="button"
            className="btn btn--secondary btn--block"
            onClick={onBatalSiap}
            disabled={sibuk || !online}
          >
            {T.batalSiap}
          </button>
        </>
      ) : (
        <button
          type="button"
          className="btn btn--secondary btn--block"
          onClick={() => {
            onSiap(aksi.totalRp);
          }}
          disabled={sibuk || !online}
        >
          {T.hostSiapTombol(aksi.totalRp)}
        </button>
      )}
    </section>
  );
}

/** T-069 (K-11 / CO-01): dua tombol; pilihan tersimpan ditandai `aria-pressed`. Tanpa pilihan = batal. */
function BagianPilihanGagal({
  p,
  sibuk,
  online,
  onPilih,
}: {
  p: PilihanGagal;
  sibuk: boolean;
  online: boolean;
  onPilih: (x: NilaiPilihanGagal) => void;
}) {
  const judulId = useId();
  return (
    <section className="card l-stack l-stack--sm" aria-labelledby={judulId}>
      <h2 id={judulId}>{T.pilihanGagalJudul}</h2>
      <p>{T.pilihanGagalIsi(jamWibDariIso(p.batasPada))}</p>
      {p.perkiraanSatuanRp !== null && (
        <p className="num">{T.pilihanPerkiraan(rupiah(p.perkiraanSatuanRp))}</p>
      )}
      <button
        type="button"
        className={`btn btn--block ${p.pilihanSaya === "LANJUT_SATUAN" ? "btn--primary" : "btn--secondary"}`}
        aria-pressed={p.pilihanSaya === "LANJUT_SATUAN"}
        disabled={sibuk || !online}
        onClick={() => {
          onPilih("LANJUT_SATUAN");
        }}
      >
        {T.pilihanLanjut}
      </button>
      <button
        type="button"
        className={`btn btn--block ${p.pilihanSaya === "BATAL_KE_SALDO" ? "btn--primary" : "btn--secondary"}`}
        aria-pressed={p.pilihanSaya === "BATAL_KE_SALDO"}
        disabled={sibuk || !online}
        onClick={() => {
          onPilih("BATAL_KE_SALDO");
        }}
      >
        {T.pilihanBatal}
      </button>
      {p.pilihanSaya !== "BELUM_MEMILIH" && (
        <p className="checkout__catatan" role="status">
          {p.pilihanSaya === "LANJUT_SATUAN" ? T.pilihanLanjutTersimpan : T.pilihanBatalTersimpan}
        </p>
      )}
      <p className="checkout__catatan">{T.pilihanCatatan}</p>
    </section>
  );
}

function BagianAnggota({
  aksi,
  kode,
  sibuk,
  online,
  onBatalSiap,
}: {
  aksi: ReturnType<typeof aksiAnggota>;
  kode: string;
  sibuk: boolean;
  online: boolean;
  onBatalSiap: () => void;
}) {
  switch (aksi.jenis) {
    case "BISA_SIAP":
      return <p className="checkout__catatan">{T.siapPenjelasan}</p>;
    case "SUDAH_SIAP":
      return (
        <div className="card l-stack l-stack--sm checkout__siap" role="status">
          <p className="checkout__tebal">✓ {T.sudahSiap}</p>
          {aksi.totalDisetujuiRp !== null && (
            <p className="num">{T.sudahSiapTotal(aksi.totalDisetujuiRp)}</p>
          )}
          <p className="checkout__catatan">{T.menungguHost}</p>
          <button
            type="button"
            className="btn btn--secondary btn--block"
            onClick={onBatalSiap}
            disabled={sibuk || !online}
          >
            {T.batalSiap}
          </button>
        </div>
      );
    case "BELUM_PILIH_TUJUAN":
      return <p className="checkout__catatan">{T.pilihTujuanDulu}</p>;
    case "TANPA_BARANG":
      return (
        <div className="card l-stack l-stack--sm">
          <p>{T.tanpaBarang}</p>
          <Link to={pathGrup(kode)} className="btn btn--secondary btn--block">
            {T.keGrup}
          </Link>
        </div>
      );
    case "MASALAH":
      return null; // pesan masalah sudah tampil di atas
  }
}

function BilahCta({
  model,
  sibuk,
  onSiap,
  onMintaKonfirmasi,
  onTerbit,
  onBatalKonfirmasi,
}: {
  model: ModelCta;
  sibuk: boolean;
  onSiap: (totalRp: number) => void;
  onMintaKonfirmasi: (totalRp: number | null) => void;
  onTerbit: (totalRp: number | null) => void;
  onBatalKonfirmasi: () => void;
}) {
  const idAlasan = useId();
  const refYa = useRef<HTMLButtonElement>(null);
  const konfirmasi = model?.jenis === "KONFIRMASI";
  useEffect(() => {
    // Konfirmasi muncul di bilah yang sama: fokus ke "Ya, terbitkan" (terbaca pembaca layar).
    if (konfirmasi) refYa.current?.focus();
  }, [konfirmasi]);
  if (!model) return null;
  if (model.jenis === "KONFIRMASI") {
    return (
      <div className="l-cta-bar">
        <div className="l-stack l-stack--sm checkout__cta" role="group" aria-labelledby={idAlasan}>
          <p id={idAlasan} className="checkout__tebal" aria-live="polite">
            {model.judul}
          </p>
          <div className="checkout__cta-dua">
            <button
              ref={refYa}
              type="button"
              className="btn btn--primary"
              aria-disabled={sibuk || undefined}
              aria-busy={sibuk || undefined}
              onClick={() => {
                if (!sibuk) onTerbit(model.totalRp);
              }}
            >
              {sibuk ? T.memproses : model.labelYa}
            </button>
            <button
              type="button"
              className="btn btn--ghost"
              disabled={sibuk}
              onClick={onBatalKonfirmasi}
            >
              {T.batal}
            </button>
          </div>
        </div>
      </div>
    );
  }
  const mati = !model.aktif || sibuk;
  return (
    <div className="l-cta-bar">
      <div className="l-stack l-stack--sm checkout__cta">
        {model.alasan && (
          <p id={idAlasan} className="checkout__alasan" aria-live="polite">
            {model.alasan}
          </p>
        )}
        <button
          type="button"
          className="btn btn--primary btn--block"
          aria-disabled={mati || undefined}
          aria-describedby={model.alasan ? `${idAlasan} ${ID_PITA_OFFLINE}` : undefined}
          aria-busy={sibuk || undefined}
          onClick={() => {
            if (mati) return;
            if (model.aksi === "SIAP" && model.totalRp !== null) onSiap(model.totalRp);
            else if (model.aksi === "MINTA_KONFIRMASI") onMintaKonfirmasi(model.totalRp);
          }}
        >
          {sibuk ? T.memproses : model.label}
        </button>
      </div>
    </div>
  );
}

function KartuBerubah({
  b,
  keadaan,
  sibuk,
  onSetuju,
  onBatal,
}: {
  b: TotalBerubah;
  keadaan: KeadaanKartuBerubah;
  sibuk: boolean;
  onSetuju: (rp: number) => void;
  onBatal: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.scrollIntoView({ block: "nearest" });
  }, []);
  const tutup = keadaan.jenis === "TUTUP";
  useEffect(() => {
    // Total tetap tidak tersedia setelah dimuat (pratinjau bermasalah): blok masalah yang tampil.
    if (tutup) onBatal();
  }, [tutup, onBatal]);
  if (tutup) return null;
  const baru = keadaan.jenis === "SIAP" ? keadaan.totalRp : b.terbaruRp;
  return (
    <div
      ref={ref}
      tabIndex={-1}
      className="card l-stack l-stack--sm checkout__berubah"
      role="alert"
      aria-labelledby="judul-berubah"
    >
      <h2 id="judul-berubah">{T.berubahJudul}</h2>
      <p className="num">{T.berubahIsi(b.dilihatRp, baru)}</p>
      <div className="l-stack l-stack--sm">
        {keadaan.jenis === "SIAP" ? (
          <button
            type="button"
            className="btn btn--primary btn--block"
            disabled={sibuk}
            onClick={() => {
              onSetuju(keadaan.totalRp);
            }}
          >
            {b.aksi === "SIAP" ? T.setujuSiap(keadaan.totalRp) : T.setujuTerbit(keadaan.totalRp)}
          </button>
        ) : (
          <p className="checkout__catatan">{T.memuatTotal}</p>
        )}
        <button type="button" className="btn btn--ghost btn--block" onClick={onBatal}>
          {T.batal}
        </button>
      </div>
    </div>
  );
}

function PesanAksi({
  p,
  asal,
  kode,
  onCobaLagi,
}: {
  p: PesanGalatCheckout;
  asal: string;
  kode: string;
  onCobaLagi: () => void;
}) {
  return (
    <div className="checkout__galat l-stack l-stack--sm" role="alert">
      <p>{p.pesan}</p>
      {p.aksi === "MASUK" && (
        <Link to={linkMasuk(asal)} className="btn btn--primary btn--block">
          {T.masuk}
        </Link>
      )}
      {p.aksi === "KE_GRUP" && (
        <Link to={pathGrup(kode)} className="btn btn--secondary btn--block">
          {T.keGrup}
        </Link>
      )}
      {(p.aksi === "COBA_LAGI" || p.aksi === "MUAT_ULANG") && (
        <TombolCobaLagi
          detik={p.detik}
          sibuk={false}
          onKlik={onCobaLagi}
          label={p.aksi === "MUAT_ULANG" ? T.muatUlang : T.cobaLagi}
        />
      )}
    </div>
  );
}

function BagianTerbit({ p }: { p: Pratinjau }) {
  return (
    <section className="checkout l-stack" aria-labelledby="judul-halaman">
      <Link to={pathGrup(p.grup.kode)} className="checkout__kembali">
        ‹ {T.kembaliKeGrup}
      </Link>
      <h1 id="judul-halaman">{T.tagihanTerbit}</h1>
      {p.tagihan.length === 0 ? (
        <div className="card l-stack l-stack--sm">
          <p>{T.tanpaTagihan}</p>
          {p.grup.peranSaya === "ANGGOTA" && <p className="checkout__catatan">{T.dibayarHost}</p>}
        </div>
      ) : (
        <ul className="checkout__tagihan l-stack l-stack--sm" aria-label={T.tagihanTerbit}>
          {p.tagihan.map((t) => (
            <KartuTagihan key={t.id} t={t} />
          ))}
        </ul>
      )}
    </section>
  );
}

function KartuTagihan({ t }: { t: TagihanRingkas }) {
  const harusBayar = t.status === "DITERBITKAN" && t.sisaBayarRp > 0;
  return (
    <li className="card l-stack l-stack--sm">
      <p className="checkout__tebal">{t.gabungan ? T.gabungan : t.nomor}</p>
      <p className="num">{rupiah(t.totalRp)}</p>
      {t.status === "LUNAS" && <p className="chip chip--success">{T.tagihanLunas}</p>}
      <Link
        to={`/tagihan/${encodeURIComponent(t.id)}`}
        className={harusBayar ? "btn btn--primary btn--block" : "btn btn--secondary btn--block"}
      >
        {harusBayar ? T.bayarTagihan(t.sisaBayarRp) : T.lihatTagihan}
      </Link>
    </li>
  );
}

/** "Coba lagi" yang nonaktif selama Retry-After (429 / 503). Reset lewat `key`. */
function TombolCobaLagi({
  detik,
  sibuk,
  onKlik,
  label = T.cobaLagi,
}: {
  detik: number | null;
  sibuk: boolean;
  onKlik: () => void;
  label?: string;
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
      {sisa > 0 && <p aria-live="polite">{T.cobaLagiDalam(sisa)}</p>}
      <button
        type="button"
        className="btn btn--secondary btn--block"
        onClick={onKlik}
        disabled={sibuk || sisa > 0}
      >
        {label}
      </button>
    </>
  );
}
