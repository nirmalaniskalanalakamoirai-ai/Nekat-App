// H-03 Detail produk — `/p/:slug` (T-007 H-03, T-008 §2, T-028). T-064 (DP-01): slug produk; link lama
// `/p/{id}` tetap berlaku dan diganti (replace) ke URL slug kanonis.
//
// Harga HANYA dari server (GET /api/katalog/produk/:slugAtauId) lewat `tampilanSatuan`, fungsi yang SAMA
// dengan kartu (PG-6, CLAUDE.md); konteks harga per sesi (KP-01) dari server. Pilihan bawaan = satuan
// kartu (`satuanUtamaId`, DP-03), sehingga harga yang pertama terlihat di detail = harga di kartu. Promo
// = chip terpisah di luar `Harga`.
//
// Grup = keranjang campur (G-01). "Belanja Bareng" memeriksa masuk → persetujuan S&K (T-017) → (DP-04 /
// U-03) tanpa grup: lembar tempel link / buat grup (barang ikut ke grup baru); 1 grup: langsung masuk +
// snackbar "Masuk ke Grupmu"; > 1 grup: lembar "Masukkan ke mana?". "Tambah ke keranjang" = keranjang
// biasa (beli sendiri).
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type RefObject,
  type SyntheticEvent,
} from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router";
import { apiGrup } from "../grup/api";
import { AjakTetangga } from "../grup/AjakTetangga";
import { PATH_BUAT_GRUP, pathGrup } from "../grup/kode";
import { linkGrup } from "../grup/link";
import { chipKartu, grupBerjalan, type GrupSaya } from "../grup/progres";
import { grupDiZona } from "../grup/tambah";
import { KUNCI_GRUP_SAYA } from "../grup/sesi";
import { formatRupiah, satuanPendek } from "../harga/format";
import { ID_PITA_OFFLINE, useOnline } from "../jaringan/online";
import { ambilDetail, kunciDetail, tampilanSatuan, type DetailProdukApi } from "../katalog/api";
import {
  alasanBeliNonaktif,
  alasanStok,
  bolehUlang,
  kodeDariTempelan,
  kunciProdukDariSlug,
  labelStokProduk,
  langkahBelanjaBareng,
  opsiSatuan,
  pathDetail,
  pathKanonis,
  putuskanKeadaan,
  satuanTerpilih,
  teksAlasanStok,
  type KeadaanHalaman,
  type StatusMasuk,
} from "../katalog/detail";
import { baseUrlLinkGrup } from "../konfig";
import {
  hapus,
  keranjangPenuh,
  QTY_MAKS,
  qtyDi,
  tambah,
  ubahQty,
  urungkan,
} from "../keranjang/keranjang";
import { useKeranjang } from "../keranjang/simpanan";
import { Harga } from "../komponen/Harga/Harga";
import { teksPromo } from "../komponen/KartuProduk/tampilan";
import { PemilihSatuan } from "../komponen/PemilihSatuan/PemilihSatuan";
import { useTambahBarang } from "../komponen/LembarTujuan/useTambahBarang";
import { ChipProgres, PitaGrup } from "../komponen/ProgresGrup/ProgresGrup";
import { Snackbar, useSnackbar } from "../komponen/Snackbar/Snackbar";
import { Stepper } from "../komponen/Stepper/Stepper";
import { Ikon } from "../layout/Ikon";
import { ambilStatusPersetujuan, KUNCI_STATUS_PERSETUJUAN } from "../legal/api";
import { TEKS } from "../teks/id";
import { useZonaTerpilih } from "../zona/simpanan";
import "../grup/grup.css";
import "./detail-produk.css";

export function DetailProduk() {
  const { slug } = useParams();
  const id = kunciProdukDariSlug(slug);
  const zona = useZonaTerpilih();
  const zonaKode = zona?.zonaKode;
  const navigate = useNavigate();
  const { search, hash } = useLocation();
  const qc = useQueryClient();

  const q = useQuery({
    queryKey: kunciDetail(id ?? "", zonaKode),
    queryFn: ({ signal }) => ambilDetail(id ?? "", zonaKode, signal),
    enabled: id !== null,
    staleTime: 10_000,
    retry: bolehUlang,
  });

  // TanStack mengosongkan `error` (status kembali pending) saat "Coba lagi" pada query yang belum
  // pernah berhasil. Galat terakhir dipertahankan selama memuat ulang agar layar galat & tombol
  // "Coba lagi" (dan fokusnya) tidak diganti skeleton.
  const [galatLama, setGalatLama] = useState<unknown>(null);
  if (q.error !== null && q.error !== galatLama) setGalatLama(q.error);
  if (q.data !== undefined && galatLama !== null) setGalatLama(null);
  const error = q.error ?? (q.fetchStatus === "fetching" ? galatLama : null);

  const keadaan = putuskanKeadaan({
    idValid: id !== null,
    adaData: q.data !== undefined,
    isPending: q.isPending,
    fetchStatus: q.fetchStatus,
    error,
  });

  // DP-01: URL kanonis = slug. Data diisi ke kunci slug dulu agar penggantian URL tidak memuat ulang.
  const kanonis = q.data ? pathKanonis(slug, q.data) : null;
  const data = q.data;
  useEffect(() => {
    const slugData = data?.slug ?? null;
    if (kanonis === null || slugData === null) return;
    qc.setQueryData(kunciDetail(slugData, zonaKode), data);
    void navigate(`${kanonis}${search}${hash}`, { replace: true });
  }, [kanonis, data, qc, zonaKode, navigate, search, hash]);

  if (keadaan.jenis === "DATA" && q.data) {
    return <IsiDetail key={q.data.id} d={q.data} />;
  }
  return (
    <KeadaanDetail
      keadaan={keadaan}
      // Tanpa `key`: tombol "Coba lagi" tetap elemen yang sama setelah percobaan gagal (fokus tidak
      // hilang); hitung mundur dimulai ulang lewat `galatPada`.
      galatPada={q.errorUpdatedAt}
      sibuk={q.fetchStatus === "fetching"}
      cobaLagi={() => {
        void q.refetch();
      }}
    />
  );
}

function KeadaanDetail({
  keadaan,
  galatPada,
  sibuk,
  cobaLagi,
}: {
  keadaan: KeadaanHalaman;
  galatPada: number;
  sibuk: boolean;
  cobaLagi: () => void;
}) {
  if (keadaan.jenis === "MEMUAT" || keadaan.jenis === "DATA") {
    return (
      <section className="detail l-stack" aria-busy="true" aria-labelledby="judul-halaman">
        <h1 id="judul-halaman" className="sr-only">
          {TEKS.detailMemuat}
        </h1>
        <p role="status" className="sr-only">
          {TEKS.detailMemuat}
        </p>
        <div className="detail__foto skeleton" aria-hidden="true" />
        <div className="skeleton detail__garis" aria-hidden="true" />
        <div className="skeleton detail__garis detail__garis--pendek" aria-hidden="true" />
      </section>
    );
  }
  if (keadaan.jenis === "TIDAK_DITEMUKAN") {
    return (
      <section className="detail l-stack" aria-labelledby="judul-halaman">
        <h1 id="judul-halaman">{TEKS.detailTidakAda}</h1>
        <p>{TEKS.detailTidakAdaInfo}</p>
        <Link to="/" className="btn btn--primary btn--block">
          {TEKS.keKatalog}
        </Link>
      </section>
    );
  }
  if (keadaan.jenis === "ZONA") {
    return (
      <section className="detail l-stack" aria-labelledby="judul-halaman">
        <h1 id="judul-halaman">{TEKS.detailTidakAda}</h1>
        <p role="alert">{TEKS.zonaTidakDikenal}</p>
        <Link to="/zona" className="btn btn--primary btn--block">
          {TEKS.pilihZona}
        </Link>
      </section>
    );
  }
  const pesan =
    keadaan.jenis === "OFFLINE"
      ? TEKS.detailOffline
      : keadaan.jenis === "TERLALU_SERING"
        ? TEKS.terlaluSering
        : keadaan.pesan;
  const detik =
    keadaan.jenis === "TERLALU_SERING" || keadaan.jenis === "SIBUK" ? keadaan.tungguDetik : null;
  return (
    <section className="detail l-stack" aria-labelledby="judul-halaman">
      <h1 id="judul-halaman">{TEKS.detailJudul}</h1>
      <div className="card l-stack">
        <div role={keadaan.jenis === "OFFLINE" ? "status" : "alert"}>
          <p>{pesan}</p>
          {/* Diumumkan SEKALI bersama pesan galat; angka yang berjalan tidak di live region. */}
          {detik !== null && <p className="sr-only">{TEKS.cobaLagiDalam(detik)}</p>}
        </div>
        {keadaan.jenis !== "OFFLINE" && (
          <TombolCobaLagi detik={detik} galatPada={galatPada} sibuk={sibuk} onKlik={cobaLagi} />
        )}
      </div>
      <Link to="/" className="btn btn--ghost btn--block">
        {TEKS.keKatalog}
      </Link>
    </section>
  );
}

/**
 * "Coba lagi" yang menunggu Retry-After (429/503). Memakai `aria-disabled` (bukan `disabled`) agar
 * fokus tetap di tombol selama menunggu / memuat ulang / setelah gagal lagi. Pembaca layar: awal
 * hitungan diumumkan bersama pesan galat (induk), dan SEKALI lagi saat tombol aktif kembali.
 */
function TombolCobaLagi({
  detik,
  galatPada,
  sibuk,
  onKlik,
}: {
  detik: number | null;
  galatPada: number;
  sibuk: boolean;
  onKlik: () => void;
}) {
  const [sisa, setSisa] = useState(detik ?? 0);
  const [acuan, setAcuan] = useState(galatPada);
  if (acuan !== galatPada) {
    // Galat baru → hitung mundur baru (penyesuaian state saat prop berubah, tanpa effect).
    setAcuan(galatPada);
    setSisa(detik ?? 0);
  }
  useEffect(() => {
    if (sisa <= 0) return;
    const t = window.setTimeout(() => {
      setSisa((n) => n - 1);
    }, 1000);
    return () => {
      window.clearTimeout(t);
    };
  }, [sisa]);
  const nonaktif = sibuk || sisa > 0;
  return (
    <>
      {sisa > 0 && (
        <p className="detail__catatan" aria-hidden="true">
          {TEKS.cobaLagiDalam(sisa)}
        </p>
      )}
      <p className="sr-only" aria-live="polite">
        {detik !== null && sisa === 0 && !sibuk ? TEKS.bisaCobaLagi : ""}
      </p>
      <button
        type="button"
        className="btn btn--secondary btn--block"
        aria-disabled={nonaktif ? true : undefined}
        onClick={() => {
          if (!nonaktif) onKlik();
        }}
      >
        {sibuk ? TEKS.memuatLagi : TEKS.cobaLagi}
      </button>
    </>
  );
}

function IsiDetail({ d }: { d: DetailProdukApi }) {
  const navigate = useNavigate();
  const online = useOnline();
  const zona = useZonaTerpilih();
  const zonaKode = zona?.zonaKode;
  const [keranjang, ubahKeranjang] = useKeranjang(zonaKode ?? null);
  const snack = useSnackbar();
  const idCatatanZona = useId();
  const idAlasan = useId();
  const idBbAlasan = useId();
  const idJudulGrup = useId();
  const asal = pathDetail(d);

  // ---- Satuan terpilih ----
  const opsi = useMemo(() => opsiSatuan(d), [d]);
  const [pilihan, setPilihan] = useState<string | null>(null);
  const terpilih = satuanTerpilih(opsi, pilihan, d.satuanUtamaId);
  const opsiAktif = opsi.find((o) => o.satuan.id === terpilih.id);
  const s = opsiAktif?.satuan ?? null;
  const { umumkan } = snack;
  const pesanDiganti = terpilih.diganti
    ? TEKS.satuanDiganti(terpilih.diganti.dari, terpilih.diganti.ke)
    : null;
  useEffect(() => {
    // T-008 §2.4: satuan pilihan pengguna habis setelah data diperbarui → diumumkan sekali.
    if (pesanDiganti === null) return;
    umumkan(pesanDiganti);
  }, [pesanDiganti, umumkan]);

  // ---- Grup berjalan & persetujuan (gerbang "Belanja Bareng") ----
  const grupQ = useQuery({
    queryKey: KUNCI_GRUP_SAYA,
    queryFn: apiGrup.saya,
    staleTime: 30_000,
    retry: 1,
  });
  const grupSaya = grupBerjalan(grupQ.data);
  // null = 401/403 (belum masuk / akun tidak boleh ikut grup). Galat lain: anggap masuk; server tetap
  // menolak di H-05 bila ternyata belum.
  const masuk: StatusMasuk =
    grupQ.data === null
      ? "BELUM_MASUK"
      : grupQ.data !== undefined || grupQ.isError
        ? "MASUK"
        : "BELUM_TAHU";
  const persetujuanQ = useQuery({
    // Kunci & queryFn BERSAMA layar H-08 (bentuk cache sama, termasuk "BELUM_MASUK").
    queryKey: KUNCI_STATUS_PERSETUJUAN,
    queryFn: ambilStatusPersetujuan,
    enabled: masuk === "MASUK" && grupQ.data !== undefined,
    staleTime: 30_000,
    retry: false,
  });
  const [dibukaMs] = useState(() => Date.now());
  const sekarangMs = grupQ.dataUpdatedAt || dibukaMs;

  // ---- Aksi beli (keranjang sementara per zona, sama dengan kartu) ----
  const qty = s ? qtyDi(keranjang, s.id) : 0;
  const labelStok = labelStokProduk(d);
  // Paragraf alasan stok dirender dari status stok satuan (bukan dari alasan tombol beli), jadi
  // `idAlasan` selalu ada bila dirujuk (tombol beli & Belanja Bareng nonaktif karena stok).
  const stok = alasanStok(s);
  const semuaHabis = opsi.length > 0 && opsi.every((o) => o.nonaktif);
  // U-07: label K-20 hanya bila semua satuan habis; satuan terpilih habis saja → "Stok habis".
  const teksStok = teksAlasanStok(stok, semuaHabis);
  const alasan = alasanBeliNonaktif({ satuan: s, online, adaZona: zonaKode !== undefined });
  const idAlasanBeli =
    alasan === "OFFLINE"
      ? ID_PITA_OFFLINE
      : alasan === "ZONA"
        ? idCatatanZona
        : alasan === null || stok === null
          ? undefined
          : idAlasan;

  // KP-01: harga tampil = harga grup, tetapi "Tambah ke keranjang" = keranjang biasa (beli sendiri, harga
  // satuan) → dijelaskan di dekat tombol agar tidak mengejutkan. Angka dari server apa adanya.
  const idCatatanSendiri = useId();
  const hargaSendiri =
    s?.harga.sesi?.keteranganHarga === "GRUP_BERLAKU" ? formatRupiah(s.harga.hargaSatuan) : null;
  const catatanSendiri =
    hargaSendiri !== null && s ? TEKS.catatanBeliSendiri(hargaSendiri, satuanPendek(s.kode)) : null;

  const onTambah = () => {
    if (!s) return;
    const baru = ubahKeranjang((k) =>
      tambah(k, {
        idSatuanJual: s.id,
        idProduk: d.id,
        nama: d.nama,
        kodeSatuan: s.kode,
        isi: s.isi,
        tersedia: s.tersedia && online,
      }),
    );
    const n = qtyDi(baru, s.id);
    if (n === 0) {
      if (keranjangPenuh(baru)) {
        snack.umumkan(TEKS.keranjangPenuh);
        snack.tampilkan({ pesan: TEKS.keranjangPenuh });
      }
      return;
    }
    snack.umumkan(TEKS.ditambahkanLive(d.nama, n));
    snack.tampilkan({
      pesan: opsi.length > 1 ? TEKS.ditambahkan(satuanPendek(s.kode)) : TEKS.ditambahkanKeranjang,
      aksi: { label: TEKS.keranjangJudul, ke: "/keranjang" },
    });
  };

  const onUbahQty = (baruQty: number) => {
    if (!s) return;
    if (baruQty <= 0) {
      const { terhapus: t } = hapus(keranjang, s.id);
      if (t === null) return;
      ubahKeranjang((k) => hapus(k, s.id).keranjang);
      snack.umumkan(TEKS.dihapusLive(d.nama));
      snack.tampilkan({
        pesan: TEKS.dihapus(d.nama),
        aksi: {
          label: TEKS.urungkan,
          onKlik: () => {
            ubahKeranjang((k) => urungkan(k, t));
            snack.umumkan(TEKS.jumlahLive(d.nama, t.item.qty));
          },
        },
      });
      return;
    }
    const baru = ubahKeranjang((k) => ubahQty(k, s.id, baruQty, s.tersedia && online));
    snack.umumkan(TEKS.jumlahLive(d.nama, qtyDi(baru, s.id)));
  };

  // ---- Belanja Bareng ----
  const langkah = langkahBelanjaBareng({
    online,
    bisaDibeli: s?.tersedia === true,
    masuk,
    persetujuan: persetujuanQ.data ?? null,
    persetujuanMemuat: persetujuanQ.isPending && persetujuanQ.fetchStatus === "fetching",
    asal,
  });
  const lembar = useRef<HTMLDialogElement>(null);
  // U-03: tujuan hanya grup berjalan di zona katalog aktif (grup zona lain tidak ditawarkan).
  const grupTujuan = grupDiZona(grupSaya, zonaKode);
  const tb = useTambahBarang(grupTujuan, sekarangMs, snack);
  const onBelanjaBareng = () => {
    if (langkah.jenis === "MASUK" || langkah.jenis === "SETUJU_SK") {
      void navigate(langkah.ke);
      return;
    }
    if (langkah.jenis !== "LEMBAR" || !s) return;
    if (grupTujuan.length > 0) {
      // DP-04 / U-03: 1 grup → langsung masuk; > 1 → lembar "Masukkan ke mana?".
      tb.tambah({ satuanJualId: s.id, nama: d.nama }, onTambah);
      return;
    }
    const dl = lembar.current;
    dl?.showModal();
    // Fokus ke judul lembar, bukan ke kolom tempel link (keyboard HP tidak langsung muncul).
    dl?.querySelector<HTMLElement>("h2")?.focus();
  };
  const ketBb =
    langkah.jenis === "MASUK"
      ? TEKS.belanjaBarengMasuk
      : langkah.jenis === "SETUJU_SK"
        ? TEKS.belanjaBarengSetuju
        : null;

  // Ajak tetangga (T-024): hanya bila tepat satu grup berjalan (DP-05, sejalan KP-03).
  const grupAjak: GrupSaya | undefined = grupSaya.length === 1 ? grupSaya[0] : undefined;
  const linkAjak = grupAjak ? linkGrup(baseUrlLinkGrup(), grupAjak.kode, grupAjak.pathLink) : null;

  const promo = online ? teksPromo(d.promo, sekarangMs) : null;
  const chip =
    s === null
      ? null
      : chipKartu({
          grup: grupSaya,
          adaHargaGrup: s.harga.hargaBelanjaBareng !== null,
          // KP-02: tanpa chip untuk stok habis / sedang dicek.
          bisaDibeli: s.statusStok === "TERSEDIA",
          online,
        });

  return (
    <section className="detail l-stack" aria-labelledby="judul-halaman">
      <figure
        className={d.statusStok === "HABIS" ? "detail__foto detail__foto--habis" : "detail__foto"}
      >
        {d.gambarUrl ? (
          <img
            src={d.gambarUrl}
            alt={TEKS.detailFotoAlt(d.nama)}
            width={640}
            height={640}
            decoding="async"
          />
        ) : (
          <span className="detail__foto-kosong">
            <Ikon nama="gambar" ukuran={48} />
          </span>
        )}
      </figure>

      <div className="l-stack l-stack--sm">
        {d.kategori && (
          <Link to={`/k/${encodeURIComponent(d.kategori.kode)}`} className="detail__kategori">
            {d.kategori.nama}
          </Link>
        )}
        <h1 id="judul-halaman" className="detail__nama">
          {d.nama}
        </h1>
        {labelStok !== null && <p className="chip detail__stok">{labelStok}</p>}
      </div>

      {s && (
        <div className="l-stack l-stack--sm detail__harga">
          <Harga tampilan={online ? tampilanSatuan(s) : null} kode={s.kode} varian="detail" />
          {/* Promo SELALU elemen terpisah dari `Harga` (CLAUDE.md, TC-UI-03). */}
          {promo !== null && (
            <p className="chip chip--promo detail__promo">
              <span className="sr-only">Promo: </span>
              {promo}
            </p>
          )}
          {chip !== null && <ChipProgres chip={chip} />}
        </div>
      )}

      <PemilihSatuan
        opsi={opsi}
        terpilih={terpilih.id}
        online={online}
        onPilih={(x) => {
          setPilihan(x);
        }}
      />

      {zonaKode === undefined && (
        <div className="card l-stack l-stack--sm" id={idCatatanZona}>
          <p>{TEKS.zonaBelumDipilih}</p>
          <Link
            to={`/zona?kembali=${encodeURIComponent(asal)}`}
            className="btn btn--secondary btn--block"
          >
            {TEKS.pilihZona}
          </Link>
        </div>
      )}
      {stok !== null && teksStok !== null && (
        <p id={idAlasan} className="detail__alasan">
          {teksStok}
        </p>
      )}
      {/* IG-02: stok sedang dicek tetap bisa dibeli; tagihan diterbitkan setelah stok terkonfirmasi. */}
      {stok === null && s?.statusStok === "TIDAK_DIKETAHUI" && (
        <p className="detail__catatan">{TEKS.stokDicekInfo}</p>
      )}

      <section className="card l-stack l-stack--sm detail__grup" aria-labelledby={idJudulGrup}>
        <h2 id={idJudulGrup} className="detail__subjudul">
          {TEKS.belanjaBarengJudul}
        </h2>
        <p>{TEKS.belanjaBarengInfo}</p>
        {s && (
          <p className="detail__catatan">
            {semuaHabis
              ? TEKS.belanjaBarengHabis
              : s.harga.hargaBelanjaBareng !== null
                ? TEKS.belanjaBarengSatuanIni
                : TEKS.belanjaBarengTidakDapat}
          </p>
        )}
        {online && grupSaya.length > 0 && <PitaGrup grup={grupSaya} sekarangMs={sekarangMs} />}
        {grupAjak && linkAjak !== null && (
          <AjakTetangga
            link={linkAjak}
            syarat={grupAjak.syarat}
            slot={grupAjak.slot}
            online={online}
            varian="sekunder"
          />
        )}
      </section>

      {d.deskripsi !== null && (
        <section className="l-stack l-stack--sm">
          <h2 className="detail__subjudul">{TEKS.deskripsiJudul}</h2>
          <p className="detail__deskripsi">{d.deskripsi}</p>
        </section>
      )}

      {/* KP-01: penjelas tombol keranjang biasa saat harga tampil = harga grup. */}
      {catatanSendiri !== null && qty === 0 && (
        <p id={idCatatanSendiri} className="detail__catatan">
          {catatanSendiri}
        </p>
      )}
      {/* Ruang setinggi bilah CTA, hanya di halaman yang memang punya bilah CTA. */}
      <div className="detail__ruang-cta" aria-hidden="true" />
      <div className="l-cta-bar l-cta-bar--above-nav detail__cta">
        <div className="detail__cta-isi">
          {qty > 0 && s ? (
            <Stepper
              nama={d.nama}
              qty={qty}
              bolehTambah={alasan === null && qty < QTY_MAKS}
              alasanTambahNonaktif={idAlasanBeli}
              onTambah={() => {
                onUbahQty(qty + 1);
              }}
              onKurangi={() => {
                onUbahQty(qty - 1);
              }}
            />
          ) : (
            <button
              type="button"
              className="btn btn--secondary detail__tombol"
              disabled={alasan !== null}
              aria-describedby={
                idAlasanBeli ?? (catatanSendiri !== null ? idCatatanSendiri : undefined)
              }
              onClick={onTambah}
            >
              {TEKS.tambahKeranjang}
            </button>
          )}
          <button
            type="button"
            className="btn btn--primary detail__tombol"
            disabled={langkah.jenis === "NONAKTIF" || tb.sibuk !== null}
            aria-busy={tb.sibuk !== null ? true : undefined}
            aria-describedby={
              langkah.jenis === "NONAKTIF"
                ? langkah.alasan === "OFFLINE"
                  ? ID_PITA_OFFLINE
                  : langkah.alasan === "HABIS" && stok !== null
                    ? idAlasan
                    : undefined
                : ketBb !== null
                  ? idBbAlasan
                  : undefined
            }
            onClick={onBelanjaBareng}
          >
            {TEKS.belanjaBareng}
          </button>
          {ketBb !== null && (
            <span id={idBbAlasan} className="sr-only">
              {ketBb}
            </span>
          )}
        </div>
      </div>

      <LembarBelanjaBareng
        refDialog={lembar}
        pathProduk={asal}
        satuanJualId={s?.tersedia === true ? s.id : null}
      />
      {tb.lembar}
      <Snackbar isi={snack.isi} umum={snack.umum} tutup={snack.tutup} setJeda={snack.setJeda} />
    </section>
  );
}

/**
 * Lembar "Belanja Bareng" untuk pengguna TANPA grup berjalan: tempel link grup dari tetangga atau buat grup
 * baru (CU-07 / U-03: satuan terpilih ikut masuk ke grup yang baru dibuat). Pengguna dengan grup tidak
 * melihat lembar ini (langsung masuk / lembar "Masukkan ke mana?").
 */
function LembarBelanjaBareng({
  refDialog,
  pathProduk,
  satuanJualId,
}: {
  refDialog: RefObject<HTMLDialogElement | null>;
  /** Dibawa ke layar Buat Grup → H-05 menampilkan petunjuk kembali ke produk. */
  pathProduk: string;
  /** Satuan terpilih yang ikut masuk ke grup baru; null = tidak ada (habis). */
  satuanJualId: string | null;
}) {
  const navigate = useNavigate();
  const idJudul = useId();
  const idTempel = useId();
  const idGalat = useId();
  const [teks, setTeks] = useState("");
  const [galat, setGalat] = useState(false);

  const onTempel = (e: SyntheticEvent) => {
    e.preventDefault();
    const kode = kodeDariTempelan(teks);
    if (kode === null) {
      setGalat(true);
      return;
    }
    refDialog.current?.close();
    void navigate(pathGrup(kode));
  };

  return (
    <dialog
      ref={refDialog}
      className="lembar"
      aria-labelledby={idJudul}
      onClose={() => {
        // Isian tempel dikosongkan setiap lembar ditutup (Esc, latar, "Tutup", "Buka grup").
        setTeks("");
        setGalat(false);
      }}
      onClick={(e) => {
        const dl = refDialog.current;
        if (!dl || e.target !== dl) return;
        const r = dl.getBoundingClientRect();
        if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
          dl.close();
      }}
    >
      <div className="l-stack">
        <h2 id={idJudul} tabIndex={-1}>
          {TEKS.belanjaBarengJudul}
        </h2>
        <p>{TEKS.belanjaBarengInfo}</p>
        <form className="l-stack l-stack--sm" onSubmit={onTempel} noValidate>
          <label htmlFor={idTempel} className="grup__label">
            {TEKS.tempelLinkLabel}
          </label>
          <input
            id={idTempel}
            className="input"
            type="text"
            inputMode="url"
            autoComplete="off"
            maxLength={300}
            placeholder={TEKS.tempelLinkPlaceholder}
            value={teks}
            aria-invalid={galat ? true : undefined}
            aria-describedby={galat ? idGalat : undefined}
            onChange={(e) => {
              setTeks(e.target.value);
              setGalat(false);
            }}
          />
          {galat && (
            <p id={idGalat} className="detail__galat" role="alert">
              {TEKS.linkGrupTidakDikenal}
            </p>
          )}
          <button type="submit" className="btn btn--primary btn--block">
            {TEKS.bukaGrup}
          </button>
        </form>
        {/* T-033c: layar Buat Grup (slot + drop point pusat zona, LG-01/CK-01). T-064 (CU-07/U-03):
            satuan terpilih ikut masuk ke grup baru setelah dibuat. */}
        <Link
          to={PATH_BUAT_GRUP}
          state={{ dariProduk: pathProduk, satuanJualId }}
          className="btn btn--secondary btn--block"
          aria-describedby={`${idJudul}-buat`}
          onClick={() => refDialog.current?.close()}
        >
          {TEKS.buatGrupBaru}
        </Link>
        <p id={`${idJudul}-buat`} className="grup__catatan">
          {TEKS.buatGrupCatatan}
        </p>
        <button
          type="button"
          className="btn btn--ghost btn--block"
          onClick={() => refDialog.current?.close()}
        >
          {TEKS.tutup}
        </button>
      </div>
    </dialog>
  );
}
