import react from "@vitejs/plugin-react";
import { defaultClientConditions, defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";

// T-050 (lingkungan uji GitHub Codespaces): halaman dibuka lewat https://<codespace>-5173.<domain>.
// Pagar Host Vite (anti DNS rebinding) menolak host selain localhost, jadi HANYA host port 5173 codespace
// ini yang diizinkan (cadangan: domain penerusan port bila nama codespace tidak ada), dan hanya bila
// variabel bawaan Codespaces ada. Di luar Codespaces: undefined (perilaku bawaan Vite tidak berubah).
const POLA_LABEL_HOST = /^[a-z0-9.-]+$/i;
const domainCodespaces = process.env["GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN"]?.trim();
const namaCodespace = process.env["CODESPACE_NAME"]?.trim();
const hostCodespaces =
  domainCodespaces && POLA_LABEL_HOST.test(domainCodespaces)
    ? namaCodespace && POLA_LABEL_HOST.test(namaCodespace)
      ? [`${namaCodespace}-5173.${domainCodespaces}`]
      : [`.${domainCodespaces}`]
    : undefined;

// PWA (ADR-0001: vite-plugin-pwa/Workbox). Hanya aset statis yang di-cache;
// data harga/stok/API selalu lewat jaringan (tidak ada runtimeCaching untuk /api).
export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: "autoUpdate",
      injectRegister: "auto",
      includeAssets: ["icons/apple-touch-icon.png"],
      manifest: {
        name: "NEKAT — Belanja Bareng",
        short_name: "NEKAT",
        description: "Belanja bareng tetangga, makin banyak yang ikut makin murah.",
        lang: "id",
        dir: "ltr",
        start_url: "/",
        scope: "/",
        display: "standalone",
        orientation: "portrait",
        theme_color: "#0B6B5F",
        background_color: "#F6F7F5",
        icons: [
          { src: "/icons/ikon-192.png", sizes: "192x192", type: "image/png" },
          { src: "/icons/ikon-512.png", sizes: "512x512", type: "image/png" },
          {
            src: "/icons/ikon-maskable-512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "maskable",
          },
        ],
      },
      workbox: {
        globPatterns: ["**/*.{js,css,html,png,svg,ico,webmanifest}"],
        navigateFallback: "/index.html",
        // /.well-known/: berkas asosiasi app native (T-024) tidak boleh dijawab index.html oleh SW.
        navigateFallbackDenylist: [/^\/api\//, /^\/admin\//, /^\/\.well-known\//],
        runtimeCaching: [],
        cleanupOutdatedCaches: true,
      },
    }),
  ],
  resolve: {
    // Paket workspace @nekat/* dibaca langsung dari src/ (lihat "exports" di package.json-nya).
    conditions: ["@nekat/source", ...defaultClientConditions],
  },
  server: {
    // Dev: API Fastify di :3000, diakses same-origin lewat /api (produksi: reverse proxy).
    proxy: { "/api": "http://localhost:3000" },
    ...(hostCodespaces ? { allowedHosts: hostCodespaces } : {}),
  },
  preview: {
    proxy: { "/api": "http://localhost:3000" },
    ...(hostCodespaces ? { allowedHosts: hostCodespaces } : {}),
  },
  build: {
    // "hidden": sourcemap dibuat (untuk error tracker) tapi tidak dirujuk dari bundle publik.
    sourcemap: "hidden",
  },
});
