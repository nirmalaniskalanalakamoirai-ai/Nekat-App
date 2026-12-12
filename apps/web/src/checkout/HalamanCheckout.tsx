// H-09 Checkout grup — /checkout/:kode (T-033c, T-007 H-09; kontrak API T-033b).
// SEMUA angka dari pratinjau server (GET /api/grup/:kode/checkout); klien tidak menghitung harga, ongkir,
// diskon, PPN, atau saldo. "Siap" mengirim total yang sedang ditampilkan (`totalDilihatRp`); host
// menerbitkan dengan `totalDisetujuiRp` (bayar semua K-25/K-17 atau pakai saldo). 409 CHECKOUT_BERUBAH →
// total terbaru ditampilkan dan pembeli diminta setuju ulang. Setelah terbit → H-10 (/tagihan/:id, T-029).
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Link, Navigate, useNavigate, useParams } from "react-router";
import { GalatGrup } from "../grup/api";
import { normalisasiKode, pathCheckout, pathGrup } from "../grup/kode";
import { hariRelatif, jamWibDariIso, tanggalWib } from "../grup/link";
import { PilihDropPoint } from "../grup/PilihDropPoint";
import { KUNCI_GRUP_SAYA } from "../grup/sesi";
import type { GalatRingkas } from "../grup/tampilan";
import { opsiDropPointUntukTujuan, tujuanDropPoint, type OpsiDropPoint } from "../grup/tujuan";
import { ID_PITA_OFFLINE, useOnline } from "../jaringan/online";
import { PilihanKartu } from "../komponen/PilihanKartu/PilihanKartu";
import { linkMasuk } from "../masuk/tujuan";
import { rupiah } from "../tagihan/format";
import { ambilDaftarZona } from "../zona/api";
import { useZonaTerpilih } from "../zona/simpanan";
import {
  apiCheckout,
  type BodySiap,
  type BodyTerbit,
  type CaraBayar,
  type Pratinjau,
  type SaldoPerkiraan,
  type TagihanRingkas,
  type UangCheckout,
} from "./api";
import {
  aksiAnggota,
  barisRincian,
  bodyTerbit,
  kunciIdempotensiBaru,
  pesanGalatCheckout,
  putuskanTampilanCheckout,
  statusTerbit,
  tagihanTujuan,
  teksJenisHarga,
  teksPpn,
  totalBerubahDari,
  totalHost,
  type PesanGalatCheckout,
  type TotalBerubah,
} from "./logika";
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

  const q = useQuery({
    queryKey: kunci,
    queryFn: () => apiCheckout.pratinjau(k),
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

  const [caraBayar, setCaraBayar] = useState<CaraBayar>("SENDIRI");
  // null = ikuti pilihan tersimpan di server (CK-03).
  const [pakaiSaldoLokal, setPakaiSaldoLokal] = useState<boolean | null>(null);
  const pakaiSaldo = pakaiSaldoLokal ?? p?.siap.pakaiSaldo ?? false;

  // R-1 (K-32): rincian "bayar semua" hanya diminta eksplisit oleh host.
  const qHost = useQuery({
    queryKey: [...kunci, "HOST"],
    queryFn: () => apiCheckout.pratinjau(k, true),
    enabled: host && pengumpulan && caraBayar === "HOST",
    retry: false,
    refetchOnWindowFocus: false,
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
  const opsiDp = opsiDropPointUntukTujuan(zonaQ.data?.zona, kodeDpServer, zonaTersimpan);

  const [pesan, setPesan] = useState<PesanGalatCheckout | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [berubah, setBerubah] = useState<TotalBerubah | null>(null);
  const [konfirmasi, setKonfirmasi] = useState(false);
  // Satu kunci idempotensi per niat terbit: dipakai ulang saat dicoba lagi (jaringan putus / 409).
  const kunciTerbit = useRef<string | null>(null);

  const segarkan = () => qc.invalidateQueries({ queryKey: kunci });
  const galatAksi = (e: unknown) => {
    const g = ringkas(e);
    if (!g) return;
    setPesan(pesanGalatCheckout(g));
    if (g.kode === "TAGIHAN_SUDAH_TERBIT" || g.kode === "GRUP_TUTUP") void segarkan();
  };
  const mulaiAksi = () => {
    setPesan(null);
    setInfo(null);
  };

  const tujuanM = useMutation({
    mutationFn: (kodeDp: string) => {
      const t = tujuanDropPoint(kodeDp);
      if (!t) throw new GalatGrup(422, "TUJUAN_TIDAK_VALID", T.pilihTujuanDulu);
      return apiCheckout.ubahTujuan(k, t);
    },
    onMutate: mulaiAksi,
    onSuccess: () => {
      setInfo(T.tujuanTersimpan);
      setBerubah(null);
      void segarkan();
    },
    onError: galatAksi,
  });

  const siapM = useMutation({
    mutationFn: (b: BodySiap) => apiCheckout.siap(k, b),
    onMutate: mulaiAksi,
    onSuccess: () => {
      setBerubah(null);
      setPakaiSaldoLokal(null);
      void segarkan();
    },
    onError: (e, b) => {
      const g = ringkas(e);
      const ub =
        g && b.totalDilihatRp !== undefined ? totalBerubahDari(g, "SIAP", b.totalDilihatRp) : null;
      if (ub) {
        setBerubah(ub);
        void segarkan();
        return;
      }
      galatAksi(e);
    },
  });

  const terbitM = useMutation({
    mutationFn: (v: { body: BodyTerbit; dilihatRp: number | null }) =>
      apiCheckout.terbitkan(k, v.body),
    onMutate: mulaiAksi,
    onSuccess: (h) => {
      kunciTerbit.current = null;
      setKonfirmasi(false);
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
      setKonfirmasi(false);
      const g = ringkas(e);
      const ub = g && v.dilihatRp !== null ? totalBerubahDari(g, "TERBIT", v.dilihatRp) : null;
      if (ub) {
        setBerubah(ub);
        void segarkan();
        return;
      }
      galatAksi(e);
    },
  });

  const sibuk = tujuanM.isPending || siapM.isPending || terbitM.isPending;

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
  const pHost = qHost.data;
  const aksi = aksiAnggota(d);
  const st = statusTerbit(d, pHost, caraBayar, pakaiSaldo);
  const totalHostRp = totalHost(d, pHost, caraBayar);
  const saldoSumber: SaldoPerkiraan | null =
    host && caraBayar === "HOST"
      ? (pHost?.bayarSemua?.saldo ?? null)
      : (d.tagihanSaya?.saldo ?? null);
  // Perkiraan saldo dari server hanya ditampilkan bila server menghitungnya DENGAN saldo dipakai.
  const saldoDihitungServer =
    host && caraBayar === "HOST" ? pakaiSaldo : d.siap.pakaiSaldo && pakaiSaldo;

  const kirimSiap = (totalRp: number) => {
    siapM.mutate({ siap: true, pakaiSaldo, totalDilihatRp: totalRp });
  };
  const kirimTerbit = (totalRp: number | null) => {
    kunciTerbit.current ??= kunciIdempotensiBaru(acakKripto);
    const body = bodyTerbit(caraBayar, pakaiSaldo, kunciTerbit.current, totalRp);
    if (!body) {
      setPesan({ pesan: T.totalBelumTersedia, aksi: "MUAT_ULANG", detik: null });
      return;
    }
    terbitM.mutate({ body, dilihatRp: totalRp });
  };

  const terpilihDp = (tujuanM.isPending ? tujuanM.variables : undefined) ?? kodeDpServer;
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
      {berubah && (
        <KartuBerubah
          b={berubah}
          totalSekarang={berubah.aksi === "SIAP" ? (d.tagihanSaya?.totalRp ?? null) : totalHostRp}
          memuat={q.isFetching || qHost.isFetching}
          sibuk={sibuk}
          onSetuju={(rp) => {
            if (berubah.aksi === "SIAP") kirimSiap(rp);
            else kirimTerbit(rp);
          }}
          onBatal={() => {
            setBerubah(null);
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
          terpilih={terpilihDp}
          nonaktif={sibuk || !online}
          onPilih={(kodeDp) => {
            if (kodeDp !== kodeDpServer) tujuanM.mutate(kodeDp);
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
          memuatHost={qHost.isFetching && !pHost}
          caraBayar={caraBayar}
          onCaraBayar={(c) => {
            setCaraBayar(c);
            setBerubah(null);
          }}
          nonaktif={sibuk}
        />
      )}

      {saldoSumber && saldoSumber.tersediaRp > 0 && (
        <BagianSaldo
          s={saldoSumber}
          pakai={pakaiSaldo}
          dihitungServer={saldoDihitungServer}
          nonaktif={sibuk || (!host && d.siap.saya)}
          onUbah={(v) => {
            setPakaiSaldoLokal(v);
            setBerubah(null);
          }}
        />
      )}

      {host ? (
        <>
          <p className="checkout__catatan">{T.peringatanTerbit}</p>
          {konfirmasi && st.boleh && (
            <div
              className="card l-stack l-stack--sm"
              role="group"
              aria-label={T.konfirmasiTerbitJudul}
            >
              <p className="checkout__tebal">{T.konfirmasiTerbitJudul}</p>
              {st.totalRp !== null && <p className="num">{T.konfirmasiTerbitTotal(st.totalRp)}</p>}
              <div className="l-cluster">
                <button
                  type="button"
                  className="btn btn--primary"
                  disabled={sibuk || !online}
                  onClick={() => {
                    kirimTerbit(st.totalRp);
                  }}
                >
                  {terbitM.isPending ? T.memproses : T.yaTerbitkan}
                </button>
                <button
                  type="button"
                  className="btn btn--ghost"
                  onClick={() => {
                    setKonfirmasi(false);
                  }}
                >
                  {T.batal}
                </button>
              </div>
            </div>
          )}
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
          host={host}
          online={online}
          sibuk={sibuk}
          st={st}
          aksi={aksi}
          konfirmasi={konfirmasi}
          onTerbit={() => {
            setKonfirmasi(true);
          }}
          onSiap={kirimSiap}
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
  terpilih,
  nonaktif,
  onPilih,
  kembali,
}: {
  o: OpsiDropPoint;
  terpilih: string | null;
  nonaktif: boolean;
  onPilih: (kode: string) => void;
  kembali: string;
}) {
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
    <PilihDropPoint
      o={o}
      terpilih={terpilih}
      onPilih={onPilih}
      nonaktif={nonaktif}
      denganAntarRumah
      legend={T.caraKirim}
      catatan={T.gantiTujuanCatatan}
    />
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
  onCaraBayar,
  nonaktif,
}: {
  p: Pratinjau;
  pHost: Pratinjau | undefined;
  memuatHost: boolean;
  caraBayar: CaraBayar;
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
            <RincianUang u={bs} caraKirim={null} labelTotal={T.totalGrup} />
            <p className="checkout__catatan">{T.selisihKeSaldo}</p>
          </div>
        ) : (
          pHost?.masalah && <p className="checkout__catatan">{pHost.masalah.pesan}</p>
        ))}
    </div>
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
  host,
  online,
  sibuk,
  st,
  aksi,
  konfirmasi,
  onTerbit,
  onSiap,
}: {
  host: boolean;
  online: boolean;
  sibuk: boolean;
  st: ReturnType<typeof statusTerbit>;
  aksi: ReturnType<typeof aksiAnggota>;
  konfirmasi: boolean;
  onTerbit: () => void;
  onSiap: (totalRp: number) => void;
}) {
  const idAlasan = useId();
  let label: string;
  let alasan: string | null = null;
  let aktif: boolean;
  let klik: () => void;
  if (host) {
    label = st.boleh && st.totalRp !== null ? T.terbitkanTotal(st.totalRp) : T.terbitkan;
    if (!st.boleh) alasan = st.alasan;
    aktif = st.boleh && !konfirmasi;
    klik = onTerbit;
  } else if (aksi.jenis === "BISA_SIAP") {
    label = T.tombolSiap(aksi.totalRp);
    aktif = true;
    klik = () => {
      onSiap(aksi.totalRp);
    };
  } else {
    return null;
  }
  if (!online) alasan = T.offlineAksi;
  const mati = !aktif || sibuk || !online;
  return (
    <div className="l-cta-bar">
      <div className="l-stack l-stack--sm checkout__cta">
        {alasan && (
          <p id={idAlasan} className="checkout__alasan" aria-live="polite">
            {alasan}
          </p>
        )}
        <button
          type="button"
          className="btn btn--primary btn--block"
          aria-disabled={mati || undefined}
          aria-describedby={
            alasan ? (online ? idAlasan : `${idAlasan} ${ID_PITA_OFFLINE}`) : undefined
          }
          aria-busy={sibuk || undefined}
          onClick={() => {
            if (!mati) klik();
          }}
        >
          {sibuk ? T.memproses : label}
        </button>
      </div>
    </div>
  );
}

function KartuBerubah({
  b,
  totalSekarang,
  memuat,
  sibuk,
  onSetuju,
  onBatal,
}: {
  b: TotalBerubah;
  totalSekarang: number | null;
  memuat: boolean;
  sibuk: boolean;
  onSetuju: (rp: number) => void;
  onBatal: () => void;
}) {
  // Setelah dimuat ulang, total pratinjau terbaru dipakai (paling baru); selama memuat, angka dari 409.
  const baru = memuat ? b.terbaruRp : (totalSekarang ?? b.terbaruRp);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.focus();
  }, []);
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
      {memuat || totalSekarang === null ? (
        <p className="checkout__catatan">{T.memuatTotal}</p>
      ) : (
        <div className="l-stack l-stack--sm">
          <button
            type="button"
            className="btn btn--primary btn--block"
            disabled={sibuk}
            onClick={() => {
              onSetuju(totalSekarang);
            }}
          >
            {b.aksi === "SIAP" ? T.setujuSiap(totalSekarang) : T.setujuTerbit(totalSekarang)}
          </button>
          <button type="button" className="btn btn--ghost btn--block" onClick={onBatal}>
            {T.batal}
          </button>
        </div>
      )}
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
