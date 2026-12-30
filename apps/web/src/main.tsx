import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { lazy, StrictMode, Suspense, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, RouterProvider, type RouteObject } from "react-router";
import { HalamanGrup } from "./grup/HalamanGrup";
import { DetailProduk } from "./halaman/DetailProduk";
import { Katalog } from "./halaman/Katalog";
import { Keranjang } from "./halaman/Keranjang";
import { PilihZona } from "./halaman/PilihZona";
import { Segera, TidakDitemukan } from "./halaman/Segera";
import { AppShell } from "./layout/AppShell";
import { HalamanMasuk } from "./masuk/HalamanMasuk";
import { mulaiTangkapPasang } from "./pwa/pasang";
import { RUTE_PEMBELI, atributTema, type PilihanTema } from "./rute";
import { HalamanTagihan } from "./tagihan/HalamanTagihan";
import "./styles/tokens.css";

function terapkanTema() {
  let pilihan: PilihanTema = "ikuti-hp";
  try {
    const simpan = localStorage.getItem("nekat:tema");
    if (simpan === "terang" || simpan === "gelap") pilihan = simpan;
  } catch {
    // Penyimpanan tidak tersedia: ikuti HP.
  }
  const attr = atributTema(pilihan);
  if (attr) document.documentElement.setAttribute("data-theme", attr);
}

terapkanTema();
// H-06: `beforeinstallprompt` bisa datang sebelum halaman grup dirender; tangkap sejak awal.
mulaiTangkapPasang();

// T-017: dokumen legal & H-08 dimuat lazy (jarang dibuka; menjaga ukuran bundel awal).
const HalamanLegal = lazy(() =>
  import("./legal/HalamanLegal").then((m) => ({ default: m.HalamanLegal })),
);
const HalamanPersetujuan = lazy(() =>
  import("./legal/HalamanPersetujuan").then((m) => ({ default: m.HalamanPersetujuan })),
);
// T-033c: checkout & Buat Grup dibuka setelah ikut grup (bukan halaman pertama) → lazy.
const HalamanCheckout = lazy(() =>
  import("./checkout/HalamanCheckout").then((m) => ({ default: m.HalamanCheckout })),
);
const HalamanBuatGrup = lazy(() =>
  import("./grup/HalamanBuatGrup").then((m) => ({ default: m.HalamanBuatGrup })),
);
// T-051: "Beli sendiri" (pesanan individu), dibuka dari keranjang → lazy.
const HalamanBeliSendiri = lazy(() =>
  import("./beli-sendiri/HalamanBeliSendiri").then((m) => ({ default: m.HalamanBeliSendiri })),
);
// T-035: H-11 status pesanan (dibuka dari tab "Pesanan" / tombol WA), lazy.
const HalamanPesanan = lazy(() =>
  import("./pesanan/HalamanPesanan").then((m) => ({ default: m.HalamanPesanan })),
);
const HalamanDetailPesanan = lazy(() =>
  import("./pesanan/HalamanDetailPesanan").then((m) => ({ default: m.HalamanDetailPesanan })),
);
// T-053a: detail pesanan "Beli sendiri", lazy.
const HalamanDetailBeliSendiri = lazy(() =>
  import("./beli-sendiri/HalamanDetailBeliSendiri").then((m) => ({
    default: m.HalamanDetailBeliSendiri,
  })),
);
// T-071: H-13 Akun & H-12 Saldo (baca saja), lazy.
const HalamanAkun = lazy(() =>
  import("./akun/HalamanAkun").then((m) => ({ default: m.HalamanAkun })),
);
const HalamanSaldo = lazy(() =>
  import("./akun/HalamanSaldo").then((m) => ({ default: m.HalamanSaldo })),
);
// T-076: Lingkaran Belanja (daftar, detail, kotak Undangan), lazy.
const HalamanLingkaran = lazy(() =>
  import("./lingkaran/HalamanLingkaran").then((m) => ({ default: m.HalamanLingkaran })),
);
const HalamanDetailLingkaran = lazy(() =>
  import("./lingkaran/HalamanDetailLingkaran").then((m) => ({
    default: m.HalamanDetailLingkaran,
  })),
);
const HalamanUndangan = lazy(() =>
  import("./lingkaran/HalamanUndangan").then((m) => ({ default: m.HalamanUndangan })),
);
const memuat = (
  <p className="l-container" role="status">
    Memuat…
  </p>
);

const akar = document.getElementById("root");
if (!akar) {
  throw new Error("Elemen #root tidak ditemukan");
}

// Halaman yang sudah dibuat; sisanya "sedang disiapkan".
const HALAMAN_JADI: Record<string, ReactElement> = {
  // T-028: H-03 detail produk (slug = id produk).
  "/p/:slug": <DetailProduk />,
  "/zona": <PilihZona />,
  "/keranjang": <Keranjang />,
  "/masuk": <HalamanMasuk />,
  // T-017: H-08 persetujuan S&K/Kebijakan Privasi + halaman dokumen publik.
  "/persetujuan": (
    <Suspense fallback={memuat}>
      <HalamanPersetujuan />
    </Suspense>
  ),
  "/legal/syarat": (
    <Suspense fallback={memuat}>
      <HalamanLegal slug="syarat" />
    </Suspense>
  ),
  "/legal/privasi": (
    <Suspense fallback={memuat}>
      <HalamanLegal slug="privasi" />
    </Suspense>
  ),
  // T-029: instruksi bayar QRIS/VA + status (data dari API; 401 sampai login pembeli T-016).
  "/tagihan/:id": <HalamanTagihan />,
  // T-024: link unik grup (H-05) dari WhatsApp.
  "/g/:kode": <HalamanGrup />,
  // T-033c: layar Buat Grup + checkout grup (H-09).
  "/grup/baru": (
    <Suspense fallback={memuat}>
      <HalamanBuatGrup />
    </Suspense>
  ),
  "/checkout/sendiri": (
    <Suspense fallback={memuat}>
      <HalamanBeliSendiri />
    </Suspense>
  ),
  "/checkout/:kode": (
    <Suspense fallback={memuat}>
      <HalamanCheckout />
    </Suspense>
  ),
  // T-035: H-11 daftar & detail pesanan.
  "/pesanan": (
    <Suspense fallback={memuat}>
      <HalamanPesanan />
    </Suspense>
  ),
  "/pesanan/sendiri/:id": (
    <Suspense fallback={memuat}>
      <HalamanDetailBeliSendiri />
    </Suspense>
  ),
  "/pesanan/:id": (
    <Suspense fallback={memuat}>
      <HalamanDetailPesanan />
    </Suspense>
  ),
  // T-071: H-13 Akun (W-05, N-10, SK-08 c) & H-12 Saldo (baca saja).
  "/akun": (
    <Suspense fallback={memuat}>
      <HalamanAkun />
    </Suspense>
  ),
  "/saldo": (
    <Suspense fallback={memuat}>
      <HalamanSaldo />
    </Suspense>
  ),
  "/lingkaran": (
    <Suspense fallback={memuat}>
      <HalamanLingkaran />
    </Suspense>
  ),
  "/lingkaran/:id": (
    <Suspense fallback={memuat}>
      <HalamanDetailLingkaran />
    </Suspense>
  ),
  "/undangan": (
    <Suspense fallback={memuat}>
      <HalamanUndangan />
    </Suspense>
  ),
};

// H-02: `/`, `/k/:kategori/:sub?`, `/cari` memakai SATU elemen Katalog di route layout tanpa path,
// sehingga berpindah antar-ketiganya tidak me-mount ulang halaman (kolom cari tetap fokus).
const RUTE_KATALOG = new Set(["/", "/k/:kategori/:sub?", "/cari"]);

const anakKatalog: RouteObject[] = RUTE_PEMBELI.filter((r) => RUTE_KATALOG.has(r.path)).map((r) =>
  r.path === "/"
    ? { index: true, element: null, handle: { judul: r.judul } }
    : { path: r.path, element: null, handle: { judul: r.judul } },
);

const anak: RouteObject[] = [
  { element: <Katalog />, children: anakKatalog },
  ...RUTE_PEMBELI.filter((r) => !RUTE_KATALOG.has(r.path)).map((r) => ({
    path: r.path,
    element: HALAMAN_JADI[r.path] ?? <Segera judul={r.judul} kodeHalaman={r.kodeHalaman} />,
    handle: { judul: r.judul },
  })),
];

const router = createBrowserRouter([
  // H-14 Panel admin (T-036): kerangka sendiri (bukan AppShell pembeli), dimuat lazy.
  {
    path: "/admin/*",
    lazy: () => import("./admin/AdminApp").then((m) => ({ Component: m.AdminApp })),
  },
  {
    path: "/",
    element: <AppShell />,
    children: [
      ...anak,
      { path: "*", element: <TidakDitemukan />, handle: { judul: "Tidak ditemukan" } },
    ],
  },
]);

const queryClient = new QueryClient();

createRoot(akar).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
