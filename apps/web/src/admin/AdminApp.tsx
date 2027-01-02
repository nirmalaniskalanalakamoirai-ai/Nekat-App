// H-14 Panel admin (T-036, T-007 §6): login + TOTP wajib (H9), produk/SKU/satuan, stok,
// ongkir & armada (T-031), diskon & gratis ongkir (T-032), grup/tinjauan/slot/pesanan (T-039),
// picking & antar (T-040), impor CSV produk (T-038), laporan harian (T-041), COD (T-034, T-052b), log.
// Dimuat lazy dari main.tsx agar tidak menambah bundle pembeli.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { NavLink, Navigate, Route, Routes, useNavigate } from "react-router";
import { apiAdmin, aturCsrf, aturSaatSesiHabis, type GalatAdmin, type Saya } from "./api";
import { HalamanCod } from "./Cod";
import { DetailCodPesanan, HalamanCodPesanan } from "./CodPesanan";
import { DaftarGrup, DetailGrup } from "./Grup";
import { HalamanLog } from "./Log";
import { akhiriSesi, KUNCI_SAYA, mulaiSesi } from "./sesi";
import { FormHargaProduk, HalamanHarga } from "./Harga";
import { HalamanImpor } from "./Impor";
import { HalamanLaporan } from "./Laporan";
import { Masuk } from "./Masuk";
import { HalamanOngkir } from "./Ongkir";
import { DetailPengiriman, HalamanPengiriman } from "./Pengiriman";
import { HalamanPesanan } from "./Pesanan";
import { DaftarProduk, FormProduk } from "./Produk";
import { HalamanPromo } from "./Promo";
import { HalamanSlot } from "./Slot";
import { HalamanStok } from "./Stok";
import { menuTerlihat } from "./stok";
import { HalamanTinjauan } from "./Tinjauan";
import "./admin.css";

const MENU = [
  { ke: "/admin/produk", label: "Produk", izin: "produk.ubah" },
  { ke: "/admin/impor", label: "Impor CSV", izin: "produk.impor" },
  { ke: "/admin/harga", label: "Harga & Margin", izin: "harga.ubah" },
  { ke: "/admin/stok", label: "Stok & Gudang", izin: "stok.ubah" },
  { ke: "/admin/ongkir", label: "Ongkir & Armada", izin: "ongkir.ubah" },
  { ke: "/admin/promo", label: "Diskon & Gratis Ongkir", izin: "promo.ubah" },
  { ke: "/admin/grup", label: "Grup", izin: "grup.lihat" },
  { ke: "/admin/tinjauan", label: "Antrean tinjauan", izin: "grup.lihat" },
  { ke: "/admin/slot", label: "Slot kirim", izin: "grup.lihat" },
  { ke: "/admin/pesanan", label: "Pesanan & tagihan", izin: "pesanan.lihat" },
  { ke: "/admin/pengiriman", label: "Picking & antar", izin: "pengiriman.lihat" },
  { ke: "/admin/laporan", label: "Laporan harian", izin: "laporan.lihat" },
  { ke: "/admin/cod", label: "Bayar di tempat (COD)", izin: "cod.lihat" },
  { ke: "/admin/cod/pesanan", label: "Penyelesaian COD", izin: "cod.lihat" },
  { ke: "/admin/log", label: "Log perubahan", izin: null },
] as const;

export function AdminApp() {
  const qc = useQueryClient();
  const navigasi = useNavigate();
  const [menuBuka, setMenuBuka] = useState(false);
  const saya = useQuery<Saya | null, GalatAdmin>({
    queryKey: KUNCI_SAYA,
    queryFn: apiAdmin.saya,
    retry: false,
    staleTime: 60_000,
  });

  useEffect(() => {
    if (saya.data) aturCsrf(saya.data.csrfToken);
  }, [saya.data]);

  useEffect(() => {
    // 401 di rute data (bukan /saya) → sesi habis: kembali ke form masuk tanpa membuat query macet.
    aturSaatSesiHabis(() => {
      akhiriSesi(qc);
    });
    return () => {
      aturSaatSesiHabis(null);
    };
  }, [qc]);

  useEffect(() => {
    document.title = "Panel admin · NEKAT";
  }, []);

  useEffect(() => {
    if (!menuBuka) return;
    const tutup = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuBuka(false);
    };
    window.addEventListener("keydown", tutup);
    return () => {
      window.removeEventListener("keydown", tutup);
    };
  }, [menuBuka]);

  if (saya.isPending) {
    return (
      <div className="adm-pusat" role="status">
        Memuat panel admin…
      </div>
    );
  }
  if (saya.error) {
    return (
      <div className="adm-pusat l-stack" role="alert">
        <p>{saya.error.message}</p>
        <button type="button" className="btn btn--secondary" onClick={() => void saya.refetch()}>
          Coba lagi
        </button>
      </div>
    );
  }
  if (saya.data === null) {
    return <Masuk onMasuk={(csrf) => void mulaiSesi(qc, csrf)} />;
  }

  const s = saya.data;
  const izin = new Set(s.admin.izin);
  const boleh = (i: string | null) => i === null || izin.has(i);

  async function keluar() {
    try {
      await apiAdmin.keluar();
    } catch {
      // Gagal jaringan / sesi sudah habis: tetap keluar di sisi klien.
    } finally {
      akhiriSesi(qc);
      void navigasi("/admin", { replace: true });
    }
  }

  return (
    <div className="l-admin adm">
      <a className="skip-link btn btn--primary" href="#isi-admin">
        Lewati ke isi
      </a>
      {menuBuka && (
        <div
          className="adm-latar"
          aria-hidden="true"
          onClick={() => {
            setMenuBuka(false);
          }}
        />
      )}
      <aside className={menuBuka ? "adm-sisi adm-sisi--buka" : "adm-sisi"} id="menu-admin">
        <div className="adm-sisi__kepala">
          <p className="adm-merek">NEKAT Admin</p>
          <button
            type="button"
            className="btn btn--ghost adm-sisi__tutup tap"
            aria-label="Tutup menu"
            onClick={() => {
              setMenuBuka(false);
            }}
          >
            ✕
          </button>
        </div>
        <nav aria-label="Menu admin">
          <ul className="adm-menu">
            {/* T-079: admin operasional_gudang hanya melihat menu berkelas GUDANG (stok gudangnya). */}
            {MENU.filter((m) => menuTerlihat(s.admin.cakupan, m, izin)).map((m) => (
              <li key={m.ke}>
                <NavLink
                  to={m.ke}
                  // Menu induk (/admin/cod) tidak ikut aktif di menu anak (/admin/cod/pesanan).
                  end={MENU.some((x) => x.ke.startsWith(`${m.ke}/`))}
                  className="adm-menu__item tap"
                  onClick={() => {
                    setMenuBuka(false);
                  }}
                >
                  {m.label}
                </NavLink>
              </li>
            ))}
          </ul>
        </nav>
      </aside>
      <div className="adm-utama">
        <header className="adm-atas">
          <button
            type="button"
            className="btn btn--ghost adm-atas__menu"
            aria-expanded={menuBuka}
            aria-controls="menu-admin"
            onClick={() => {
              setMenuBuka((b) => !b);
            }}
          >
            Menu
          </button>
          <p className="adm-atas__info">
            <span className="adm-atas__nama">{s.admin.nama}</span>
            <span className="chip">{s.admin.peran.join(", ")}</span>
            <span className="chip chip--group">
              Stok: {s.sumberInventori === "local" ? "Lokal" : "API Gudang"}
            </span>
          </p>
          <button type="button" className="btn btn--secondary" onClick={() => void keluar()}>
            Keluar
          </button>
        </header>
        <main id="isi-admin" className="adm-isi" tabIndex={-1}>
          <Routes>
            {/* Halaman awal = menu pertama yang terlihat (operasional_gudang → Stok & Gudang). */}
            <Route
              index
              element={
                <Navigate
                  to={MENU.find((m) => menuTerlihat(s.admin.cakupan, m, izin))?.ke ?? "/admin/log"}
                  replace
                />
              }
            />
            <Route
              path="produk"
              element={
                <Jaga ok={boleh("produk.ubah")}>
                  <DaftarProduk />
                </Jaga>
              }
            />
            <Route
              path="produk/baru"
              element={
                <Jaga ok={boleh("produk.ubah")}>
                  <FormProduk />
                </Jaga>
              }
            />
            <Route
              path="produk/:id"
              element={
                <Jaga ok={boleh("produk.ubah")}>
                  <FormProduk sumber={s.sumberInventori} />
                </Jaga>
              }
            />
            <Route
              path="impor"
              element={
                <Jaga ok={boleh("produk.impor")}>
                  <HalamanImpor />
                </Jaga>
              }
            />
            <Route
              path="harga"
              element={
                <Jaga ok={boleh("harga.ubah")}>
                  <HalamanHarga />
                </Jaga>
              }
            />
            <Route
              path="harga/:id"
              element={
                <Jaga ok={boleh("harga.ubah")}>
                  <FormHargaProduk />
                </Jaga>
              }
            />
            <Route
              path="stok"
              element={
                <Jaga ok={boleh("stok.ubah")}>
                  <HalamanStok />
                </Jaga>
              }
            />
            <Route
              path="ongkir"
              element={
                <Jaga ok={boleh("ongkir.ubah")}>
                  <HalamanOngkir />
                </Jaga>
              }
            />
            <Route
              path="promo"
              element={
                <Jaga ok={boleh("promo.ubah")}>
                  <HalamanPromo bolehUbahBatas={boleh("konfigurasi.ubah")} />
                </Jaga>
              }
            />
            <Route
              path="grup"
              element={
                <Jaga ok={boleh("grup.lihat")}>
                  <DaftarGrup />
                </Jaga>
              }
            />
            <Route
              path="grup/:id"
              element={
                <Jaga ok={boleh("grup.lihat")}>
                  <DetailGrup />
                </Jaga>
              }
            />
            <Route
              path="tinjauan"
              element={
                <Jaga ok={boleh("grup.lihat")}>
                  <HalamanTinjauan bolehTutup={boleh("tinjauan.tangani")} />
                </Jaga>
              }
            />
            <Route
              path="slot"
              element={
                <Jaga ok={boleh("grup.lihat")}>
                  <HalamanSlot bolehBatalkan={boleh("slot.batalkan")} />
                </Jaga>
              }
            />
            <Route
              path="pesanan"
              element={
                <Jaga ok={boleh("pesanan.lihat")}>
                  <HalamanPesanan bolehEkspor={boleh("pesanan.ekspor")} />
                </Jaga>
              }
            />
            <Route
              path="pengiriman"
              element={
                <Jaga ok={boleh("pengiriman.lihat")}>
                  <HalamanPengiriman />
                </Jaga>
              }
            />
            <Route
              path="pengiriman/:id"
              element={
                <Jaga ok={boleh("pengiriman.lihat")}>
                  <DetailPengiriman />
                </Jaga>
              }
            />
            <Route
              path="laporan"
              element={
                <Jaga ok={boleh("laporan.lihat")}>
                  <HalamanLaporan />
                </Jaga>
              }
            />
            <Route
              path="cod"
              element={
                <Jaga ok={boleh("cod.lihat")}>
                  <HalamanCod />
                </Jaga>
              }
            />
            <Route
              path="cod/pesanan"
              element={
                <Jaga ok={boleh("cod.lihat")}>
                  <HalamanCodPesanan />
                </Jaga>
              }
            />
            <Route
              path="cod/pesanan/:id"
              element={
                <Jaga ok={boleh("cod.lihat")}>
                  <DetailCodPesanan
                    izin={{
                      catatTunai: boleh("cod.tunai_catat"),
                      setujuiTunai: boleh("cod.tunai_setujui"),
                      catatAntar: boleh("cod.antar_catat"),
                    }}
                  />
                </Jaga>
              }
            />
            <Route path="log" element={<HalamanLog />} />
            <Route path="*" element={<p>Halaman admin tidak ditemukan.</p>} />
          </Routes>
        </main>
      </div>
    </div>
  );
}

/** State "tanpa izin" (T-007 §6). Server tetap menolak (403); ini hanya tampilan. */
function Jaga({ ok, children }: { ok: boolean; children: React.ReactNode }) {
  if (!ok) return <p role="alert">Peranmu tidak punya akses ke menu ini.</p>;
  return <>{children}</>;
}
