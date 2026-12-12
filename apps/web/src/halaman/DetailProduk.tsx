// H-03 Detail produk — `/p/:slug` (T-007 H-03, T-008 §2, T-028). Slug = id produk (DP-01).
//
// Harga HANYA dari server (GET /api/katalog/produk/:id) lewat `tampilanSatuan`, fungsi yang SAMA dengan
// kartu (PG-6, CLAUDE.md). Pilihan bawaan = satuan kartu (`satuanUtamaId`, DP-03), sehingga harga yang
// pertama terlihat di detail = harga di kartu. Promo = chip terpisah di luar `Harga`.
//
// Grup = keranjang campur (G-01): tidak ada pilihan "grup 6+/12+" per produk. "Belanja Bareng" (backlog:
// "Ikut grup") memeriksa masuk → persetujuan S&K (T-017) → membuka lembar grupmu / tempel link grup.
// Menambah barang langsung ke keranjang grup menunggu U-03/KP-01 & LG-01 (DP-04).
import { useQuery } from "@tanstack/react-query";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type RefObject,
  type SyntheticEvent,
} from "react";
import { Link, useNavigate, useParams } from "react-router";
import { apiGrup } from "../grup/api";
import { AjakTetangga } from "../grup/AjakTetangga";
import { pathGrup } from "../grup/kode";
import { linkGrup } from "../grup/link";
import { chipKartu, grupBerjalan, teksJadwal, teksPita, type GrupSaya } from "../grup/progres";
import { KUNCI_GRUP_SAYA } from "../grup/sesi";
import { satuanPendek } from "../harga/format";
import { ID_PITA_OFFLINE, useOnline } from "../jaringan/online";
import { ambilDetail, kunciDetail, tampilanSatuan, type DetailProdukApi } from "../katalog/api";
import {
  alasanBeliNonaktif,
  bolehUlang,
  idProdukDariSlug,
  kodeDariTempelan,
  labelStokProduk,
  langkahBelanjaBareng,
  opsiSatuan,
  pathDetail,
  putuskanKeadaan,
  satuanTerpilih,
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
import { ChipProgres, PitaGrup } from "../komponen/ProgresGrup/ProgresGrup";
import { Snackbar, useSnackbar } from "../komponen/Snackbar/Snackbar";
import { Stepper } from "../komponen/Stepper/Stepper";
import { Ikon } from "../layout/Ikon";
import { apiLegal } from "../legal/api";
import { TEKS } from "../teks/id";
import { useZonaTerpilih } from "../zona/simpanan";
import "../grup/grup.css";
import "./detail-produk.css";

/** Kunci cache status persetujuan; SAMA dengan layar H-08 (legal/HalamanPersetujuan.tsx). */
const KUNCI_PERSETUJUAN = ["persetujuan"] as const;

export function DetailProduk() {
  const { slug } = useParams();
  const id = idProdukDariSlug(slug);
  const zona = useZonaTerpilih();
  const zonaKode = zona?.zonaKode;

  const q = useQuery({
    queryKey: kunciDetail(id ?? "", zonaKode),
    queryFn: ({ signal }) => ambilDetail(id ?? "", zonaKode, signal),
    enabled: id !== null,
    staleTime: 10_000,
    retry: bolehUlang,
  });

  const keadaan = putuskanKeadaan({
    idValid: id !== null,
    adaData: q.data !== undefined,
    isPending: q.isPending,
    fetchStatus: q.fetchStatus,
    error: q.error,
  });

  if (keadaan.jenis === "DATA" && q.data) {
    return <IsiDetail key={q.data.id} d={q.data} />;
  }
  return (
    <KeadaanDetail
      keadaan={keadaan}
      // key: hitung mundur Retry-After dimulai ulang setiap galat baru.
      key={q.errorUpdatedAt}
      sibuk={q.fetchStatus === "fetching"}
      cobaLagi={() => {
        void q.refetch();
      }}
    />
  );
}

function KeadaanDetail({
  keadaan,
  sibuk,
  cobaLagi,
}: {
  keadaan: KeadaanHalaman;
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
      <div className="card l-stack" role={keadaan.jenis === "OFFLINE" ? "status" : "alert"}>
        <p>{pesan}</p>
        {keadaan.jenis !== "OFFLINE" && (
          <TombolCobaLagi detik={detik} sibuk={sibuk} onKlik={cobaLagi} />
        )}
      </div>
      <Link to="/" className="btn btn--ghost btn--block">
        {TEKS.keKatalog}
      </Link>
    </section>
  );
}

/** "Coba lagi" nonaktif selama Retry-After (429/503). Reset lewat `key` induk (pola H-05). */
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
      {sisa > 0 && <p aria-live="polite">{TEKS.cobaLagiDalam(sisa)}</p>}
      <button
        type="button"
        className="btn btn--secondary btn--block"
        onClick={onKlik}
        disabled={sibuk || sisa > 0}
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
  const asal = pathDetail(d.id);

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
    queryKey: KUNCI_PERSETUJUAN,
    queryFn: apiLegal.status,
    enabled: masuk === "MASUK" && grupQ.data !== undefined,
    staleTime: 30_000,
    retry: false,
  });
  const [dibukaMs] = useState(() => Date.now());
  const sekarangMs = grupQ.dataUpdatedAt || dibukaMs;

  // ---- Aksi beli (keranjang sementara per zona, sama dengan kartu) ----
  const qty = s ? qtyDi(keranjang, s.id) : 0;
  const alasan = alasanBeliNonaktif({ satuan: s, online, adaZona: zonaKode !== undefined });
  const idAlasanBeli =
    alasan === "OFFLINE"
      ? ID_PITA_OFFLINE
      : alasan === "ZONA"
        ? idCatatanZona
        : alasan === null
          ? undefined
          : idAlasan;
  const labelStok = labelStokProduk(d);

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
  const onBelanjaBareng = () => {
    if (langkah.jenis === "MASUK" || langkah.jenis === "SETUJU_SK") {
      void navigate(langkah.ke);
      return;
    }
    if (langkah.jenis === "LEMBAR") lembar.current?.showModal();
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
          bisaDibeli: s.tersedia,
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
      {(alasan === "HABIS" || alasan === "DICEK") && (
        <p id={idAlasan} className="detail__alasan">
          {alasan === "HABIS" ? TEKS.stokHabis : TEKS.stokDicek}
        </p>
      )}

      <section className="card l-stack l-stack--sm detail__grup" aria-labelledby={idJudulGrup}>
        <h2 id={idJudulGrup} className="detail__subjudul">
          {TEKS.belanjaBarengJudul}
        </h2>
        <p>{TEKS.belanjaBarengInfo}</p>
        {s && (
          <p className="detail__catatan">
            {s.harga.hargaBelanjaBareng !== null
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
              aria-describedby={idAlasanBeli}
              onClick={onTambah}
            >
              {TEKS.tambahKeranjang}
            </button>
          )}
          <button
            type="button"
            className="btn btn--primary detail__tombol"
            disabled={langkah.jenis === "NONAKTIF"}
            aria-describedby={
              langkah.jenis === "NONAKTIF"
                ? langkah.alasan === "OFFLINE"
                  ? ID_PITA_OFFLINE
                  : langkah.alasan === "HABIS"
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

      <LembarBelanjaBareng refDialog={lembar} grup={grupSaya} sekarangMs={sekarangMs} />
      <Snackbar isi={snack.isi} umum={snack.umum} tutup={snack.tutup} setJeda={snack.setJeda} />
    </section>
  );
}

/** Lembar "Belanja Bareng": grupmu (bila ada) atau tempel link grup dari tetangga. */
function LembarBelanjaBareng({
  refDialog,
  grup,
  sekarangMs,
}: {
  refDialog: RefObject<HTMLDialogElement | null>;
  grup: readonly GrupSaya[];
  sekarangMs: number;
}) {
  const navigate = useNavigate();
  const idJudul = useId();
  const idTempel = useId();
  const idGalat = useId();
  const [teks, setTeks] = useState("");
  const [galat, setGalat] = useState(false);
  const banyak = grup.length > 1;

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
      onClick={(e) => {
        const dl = refDialog.current;
        if (!dl || e.target !== dl) return;
        const r = dl.getBoundingClientRect();
        if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
          dl.close();
      }}
    >
      <div className="l-stack">
        <h2 id={idJudul}>{TEKS.belanjaBarengJudul}</h2>
        {grup.length > 0 ? (
          <>
            <ul className="detail__daftar-grup">
              {grup.map((g) => (
                <li key={g.kode} className="card l-stack l-stack--sm">
                  <p className="detail__grup-nama">
                    {banyak ? `${TEKS.grupmu} · ${teksJadwal(g.slot, sekarangMs)}` : TEKS.grupmu}
                  </p>
                  <p className="grup__catatan">{teksPita(g, banyak, sekarangMs)}</p>
                  <Link to={pathGrup(g.kode)} className="btn btn--primary btn--block">
                    {TEKS.lihatGrup}
                  </Link>
                </li>
              ))}
            </ul>
            <p className="grup__catatan">{TEKS.tambahKeGrupSegera}</p>
          </>
        ) : (
          <>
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
            {/* LG-01 / H-04 mode grup belum ada: tombol tampil nonaktif dengan keterangan. */}
            <button
              type="button"
              className="btn btn--secondary btn--block"
              disabled
              aria-describedby={`${idJudul}-buat`}
            >
              {TEKS.buatGrupBaru}
            </button>
            <p id={`${idJudul}-buat`} className="grup__catatan">
              {TEKS.buatGrupSegera}
            </p>
          </>
        )}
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
