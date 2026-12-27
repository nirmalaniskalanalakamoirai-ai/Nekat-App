// Layar "Beli sendiri" (F-27, T-051, T-052a): pesanan individu dari keranjang lokal, ambil di drop point zona
// terpilih ATAU antar ke rumah (alamat tersimpan di zona yang sama / tambah baru). Semua nominal dari server
// (pratinjau). Opsi "Bayar di tempat" hanya tampil bila server menyatakan COD tersedia untuk pesanan ini (COD
// hanya antar rumah, K-59); server mengulang semua cek saat pesanan dibuat.
import { useMutation, useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { Link, Navigate, useLocation, useNavigate } from "react-router";
import { GalatGrup } from "../grup/api";
import { ID_PITA_OFFLINE, useOnline } from "../jaringan/online";
import { useKeranjang } from "../keranjang/simpanan";
import { tujuanBilaBelumMasuk } from "../masuk/tujuan";
import { tanggalSlot, jamSlot } from "../pesanan/teks";
import { rupiah } from "../tagihan/format";
import { useZonaTerpilih } from "../zona/simpanan";
import { apiAlamat } from "../alamat/api";
import {
  alamatSah,
  bagiAlamat,
  ringkasAlamat,
  tujuanDari,
  T_ALAMAT,
  type CaraTerima,
} from "../alamat/logika";
import { apiBeliSendiri, type MetodeBayar, type PesananIndividu } from "./api";
import {
  barisDariKeranjang,
  catatanCod,
  kunciBaru,
  kunciPerluDiganti,
  metodeSah,
  namaBarangBermasalah,
  sisaKeranjang,
  opsiMetode,
  T_BELI_SENDIRI as T,
  tujuanSetelahTerbit,
} from "./logika";
import { KUNCI_QUERY_ALAMAT, PilihCaraTerima } from "./PilihCaraTerima";
import "../checkout/checkout.css";
import "../alamat/alamat.css";

export function HalamanBeliSendiri() {
  const zona = useZonaTerpilih();
  const online = useOnline();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [keranjang, ubahKeranjang] = useKeranjang(zona?.zonaKode ?? null);
  const baris = barisDariKeranjang(keranjang.item);
  const [cara, setCara] = useState<CaraTerima>("DROP_POINT");
  const [alamatPilih, setAlamatPilih] = useState<string | null>(null);
  // Alamat hanya dimuat bila pembeli memilih antar rumah (401 → halaman masuk, sama seperti pratinjau).
  const qAlamat = useQuery({
    queryKey: KUNCI_QUERY_ALAMAT,
    queryFn: apiAlamat.daftar,
    enabled: zona !== null && cara === "ANTAR_RUMAH",
    retry: false,
    refetchOnWindowFocus: false,
  });
  const alamatBisa =
    zona && qAlamat.data ? bagiAlamat(qAlamat.data.alamat, zona.zonaKode).bisa : [];
  const alamatId = alamatSah(alamatPilih, alamatBisa);
  const alamatTerpilih = alamatBisa.find((a) => a.id === alamatId) ?? null;
  const tujuan = zona ? tujuanDari(cara, zona.dropPointKode, alamatId) : null;
  const idJadwal = useId();
  const idMetode = useId();
  const idRingkasTujuan = useId();

  const q = useQuery({
    queryKey: ["beli-sendiri", tujuan, JSON.stringify(baris)],
    queryFn: () =>
      apiBeliSendiri.pratinjau(baris, tujuan ?? { jenis: "DROP_POINT", dropPointKode: "" }),
    enabled: tujuan !== null && baris.length > 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  // Antar rumah tanpa alamat sah → tidak ada pratinjau (data lama dari tujuan lain tidak dipakai).
  const p = tujuan ? q.data : undefined;
  // AL-02: ketersediaan antar rumah di zona ini (dari pratinjau terakhir zona yang sama; null = belum tahu).
  const [infoAntar, setInfoAntar] = useState<{ zona: string; tersedia: boolean } | null>(null);
  const tersediaBaru = p?.tujuan.antarRumahTersedia;
  // Pola "keadaan turunan saat render" (tanpa efek): simpan nilai terakhir yang diketahui per zona.
  if (
    zona &&
    tersediaBaru !== undefined &&
    (infoAntar?.zona !== zona.zonaKode || infoAntar.tersedia !== tersediaBaru)
  ) {
    setInfoAntar({ zona: zona.zonaKode, tersedia: tersediaBaru });
  }
  const antarTersedia = zona && infoAntar?.zona === zona.zonaKode ? infoAntar.tersedia : null;
  const opsi = p ? opsiMetode(p, rupiah) : [];
  const [metodePilih, setMetode] = useState<MetodeBayar | null>(null);
  const metode = metodeSah(metodePilih, opsi);
  const [slotPilih, setSlot] = useState<string | null>(null);
  const slotId = p?.slot.some((s) => s.id === slotPilih) ? slotPilih : (p?.slot[0]?.id ?? null);
  const [pakaiSaldo, setPakaiSaldo] = useState(false);
  // Satu kunci per percobaan; dibuat ulang hanya setelah server menolak (isi berubah).
  const [kunci, setKunci] = useState(() => kunciBaru());
  const [selesai, setSelesai] = useState<PesananIndividu | null>(null);
  const [pesanGalat, setPesanGalat] = useState<string | null>(null);

  const buat = useMutation({
    mutationFn: async (dipesan: typeof baris) => {
      if (!p?.rincian || !tujuan || !slotId || !metode) throw new Error("belum siap");
      return apiBeliSendiri.terbit({
        baris: dipesan,
        tujuan,
        slotId,
        metode,
        pakaiSaldo: pakaiSaldo && p.saldo.tersediaRp > 0,
        totalDilihatRp: p.rincian.totalRp,
        kunciIdempotensi: kunci,
      });
    },
    onSuccess: (h, dipesan) => {
      // Barang yang sudah dipesan keluar dari keranjang lokal (mencegah pesanan ganda tanpa sengaja).
      ubahKeranjang((k) => sisaKeranjang(k, dipesan));
      const ke = tujuanSetelahTerbit(h.pesanan);
      if (ke) {
        void navigate(ke);
        return;
      }
      setSelesai(h.pesanan);
    },
    onError: (e) => {
      const status = e instanceof GalatGrup ? e.status : 0;
      // Kunci tetap pada jaringan putus / 5xx / 429: ulang mengembalikan pesanan yang mungkin sudah dibuat.
      if (kunciPerluDiganti(status)) {
        setKunci(kunciBaru());
        // Slot tutup / harga berubah / stok → pratinjau dimuat ulang (slot yang tutup hilang dari daftar).
        void q.refetch();
      }
      if (e instanceof GalatGrup && e.kode === "CHECKOUT_BERUBAH") {
        setPesanGalat(T.berubah);
        return;
      }
      const nama =
        e instanceof GalatGrup
          ? namaBarangBermasalah(
              e.rincian?.["satuanJualIds"] as string[] | undefined,
              keranjang.item,
            )
          : null;
      const dasar = e instanceof GalatGrup ? e.message : "Terjadi gangguan. Coba lagi.";
      setPesanGalat(nama ? `${dasar} ${T.barangBermasalah(nama)}` : dasar);
    },
  });

  if (selesai) {
    return (
      <section className="checkout l-stack" aria-labelledby="judul-halaman">
        <h1 id="judul-halaman">{T.judul}</h1>
        <p role="status" className="card">
          {selesai.status === "LUNAS"
            ? T.lunasDibuat(selesai.nomor)
            : T.codDibuat(selesai.nomor, rupiah(selesai.sisaBayarRp))}
        </p>
        <Link to="/pesanan" className="btn btn--primary btn--block">
          {T.lihatPesanan}
        </Link>
        <Link to="/keranjang" className="btn btn--secondary btn--block">
          {T.kembaliKeranjang}
        </Link>
      </section>
    );
  }
  const statusGalat =
    (q.error instanceof GalatGrup ? q.error.status : null) ??
    (qAlamat.error instanceof GalatGrup ? qAlamat.error.status : null) ??
    (buat.error instanceof GalatGrup ? buat.error.status : null);
  const keMasuk = tujuanBilaBelumMasuk(statusGalat, pathname);
  if (keMasuk) return <Navigate to={keMasuk} replace />;

  if (!zona) {
    return (
      <section className="checkout l-stack" aria-labelledby="judul-halaman">
        <h1 id="judul-halaman">{T.judul}</h1>
        <p>{T.zonaBelum}</p>
        <Link to="/zona" className="btn btn--primary btn--block">
          Pilih zona
        </Link>
      </section>
    );
  }
  if (baris.length === 0) {
    return (
      <section className="checkout l-stack" aria-labelledby="judul-halaman">
        <h1 id="judul-halaman">{T.judul}</h1>
        <p>{T.kosong}</p>
        <Link to="/" className="btn btn--primary btn--block">
          Mulai belanja
        </Link>
      </section>
    );
  }
  const bolehBuat =
    online && p?.rincian != null && slotId !== null && metode !== null && !buat.isPending;
  const codCatatan = p ? catatanCod(p) : null;

  return (
    <section className="checkout l-stack" aria-labelledby="judul-halaman" aria-busy={q.isFetching}>
      <h1 id="judul-halaman">{T.judul}</h1>
      <p>{T.pengantar}</p>
      <PilihCaraTerima
        zona={zona}
        cara={cara}
        onCara={(c) => {
          setCara(c);
          setPesanGalat(null);
        }}
        daftar={qAlamat.data?.alamat}
        memuat={qAlamat.isLoading}
        galat={
          qAlamat.isError
            ? qAlamat.error instanceof GalatGrup
              ? qAlamat.error.message
              : "Terjadi gangguan."
            : null
        }
        alamatId={alamatId}
        onAlamat={(id) => {
          setAlamatPilih(id);
          setPesanGalat(null);
        }}
        antarTersedia={antarTersedia}
      />
      {cara === "ANTAR_RUMAH" && qAlamat.data && alamatId === null && (
        <p className="checkout__catatan">{T_ALAMAT.pilihDulu}</p>
      )}
      {tujuan && q.isError && (
        <p role="alert">{q.error instanceof GalatGrup ? q.error.message : "Terjadi gangguan."}</p>
      )}
      {p?.masalah && (
        <div role="alert" className="l-stack l-stack--sm">
          <p>
            {p.masalah.pesan}{" "}
            {(() => {
              const nama = namaBarangBermasalah(p.masalah.rincian?.satuanJualIds, keranjang.item);
              return nama ? T.barangBermasalah(nama) : null;
            })()}
          </p>
          <Link to="/keranjang">{T.keKeranjang}</Link>
        </div>
      )}

      {p?.rincian && (
        <section className="card l-stack" aria-labelledby="judul-barang">
          <h2 id="judul-barang">{T.barang}</h2>
          <ul className="l-stack l-stack--sm">
            {p.rincian.baris.map((b) => (
              <li key={b.satuanJualId}>
                {b.nama} — {b.qty} × {rupiah(b.hargaRp)} = {rupiah(b.subtotalRp)}
              </li>
            ))}
          </ul>
          <dl>
            <dt>{T.subtotal}</dt>
            <dd>{rupiah(p.rincian.subtotalBarangRp)}</dd>
            {p.rincian.potonganRp > 0 && (
              <>
                <dt>{T.diskon}</dt>
                <dd>−{rupiah(p.rincian.potonganRp)}</dd>
              </>
            )}
            <dt>{T.ongkir}</dt>
            <dd>{rupiah(p.rincian.ongkirRp)}</dd>
            {p.rincian.subsidiOngkirRp > 0 && (
              <>
                <dt>{T.gratisOngkir}</dt>
                <dd>−{rupiah(p.rincian.subsidiOngkirRp)}</dd>
              </>
            )}
            <dt>{T.total}</dt>
            <dd>
              <strong>{rupiah(p.rincian.totalRp)}</strong>
            </dd>
          </dl>
        </section>
      )}

      {p && (
        <fieldset
          className="card l-stack"
          aria-describedby={p.slot.length === 0 ? idJadwal : undefined}
        >
          <legend>{T.jadwal}</legend>
          {p.slot.length === 0 ? (
            <p id={idJadwal}>{T.tanpaJadwal}</p>
          ) : (
            p.slot.map((s) => (
              <label key={s.id}>
                <input
                  type="radio"
                  name="slot"
                  checked={slotId === s.id}
                  onChange={() => {
                    setSlot(s.id);
                  }}
                />{" "}
                {tanggalSlot(s.tanggal)} · {jamSlot(s.mulai, s.selesai)} WIB
              </label>
            ))
          )}
        </fieldset>
      )}

      {p && (
        <fieldset className="card l-stack" aria-describedby={idMetode}>
          <legend>{T.metode}</legend>
          {opsi.length === 0 && <p>{T.xenditTidakTersedia}</p>}
          {opsi.map((o) => (
            <label key={o.metode}>
              <input
                type="radio"
                name="metode"
                checked={metode === o.metode}
                onChange={() => {
                  setMetode(o.metode);
                }}
              />{" "}
              <strong>{o.label}</strong>
              <br />
              <span>{o.keterangan}</span>
            </label>
          ))}
          <p id={idMetode}>{codCatatan ?? ""}</p>
          {p.saldo.tersediaRp > 0 && (
            <label>
              <input
                type="checkbox"
                checked={pakaiSaldo}
                onChange={(e) => {
                  setPakaiSaldo(e.target.checked);
                }}
              />{" "}
              {T.pakaiSaldo} ({rupiah(p.saldo.tersediaRp)})
            </label>
          )}
        </fieldset>
      )}

      {tujuan && (
        <section className="card l-stack l-stack--sm" aria-labelledby={idRingkasTujuan}>
          <h2 id={idRingkasTujuan}>
            {cara === "ANTAR_RUMAH" ? T_ALAMAT.ringkasDiantar : T_ALAMAT.ringkasAmbil}
          </h2>
          {cara === "ANTAR_RUMAH" && alamatTerpilih ? (
            <p className="alamat__terpilih">
              <strong>{ringkasAlamat(alamatTerpilih).judul}</strong>
              {ringkasAlamat(alamatTerpilih).detail && (
                <>
                  <br />
                  {ringkasAlamat(alamatTerpilih).detail}
                </>
              )}
            </p>
          ) : (
            <p className="alamat__terpilih">
              <strong>{zona.dropPointNama}</strong>
            </p>
          )}
        </section>
      )}
      {pesanGalat && <p role="alert">{pesanGalat}</p>}
      <button
        type="button"
        className="btn btn--primary btn--block"
        disabled={!bolehBuat}
        aria-describedby={online ? undefined : ID_PITA_OFFLINE}
        onClick={() => {
          setPesanGalat(null);
          buat.mutate(baris);
        }}
      >
        {buat.isPending ? T.membuat : T.buat}
      </button>
    </section>
  );
}
