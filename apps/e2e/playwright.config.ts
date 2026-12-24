// Konfigurasi Playwright E2E lajur A (T-043; rancangan: docs/test/rencana-tes.md Lampiran A, RT-05).
// Jalankan lewat `pnpm e2e` (root): skrip itu menyalakan PG16 + API + worker + web lalu mengisi env
// E2E_BASE_URL / E2E_DATABASE_URL / E2E_DEV_OTP_TOKEN, atau memakai tumpukan yang sudah jalan.
import { defineConfig, devices } from "@playwright/test";

const BASE_URL = process.env["E2E_BASE_URL"];
if (!BASE_URL) {
  throw new Error("E2E_BASE_URL wajib diisi. Jalankan lewat `pnpm e2e` dari root repo.");
}
const CI = !!process.env["CI"];

export default defineConfig({
  testDir: "./tests",
  globalSetup: "./fixtures/global-setup.ts",
  forbidOnly: CI,
  // Lajur pemblokir: retries 0 (RT-05). Flake dikarantina dengan tag @karantina, bukan diulang.
  retries: 0,
  // Aman paralel: tiap tes membuat slot kirim, produk, dan akun sendiri.
  fullyParallel: true,
  workers: CI ? 2 : 4,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  outputDir: "test-results/artefak",
  reporter: CI
    ? [["list"], ["html", { open: "never", outputFolder: "playwright-report" }], ["github"]]
    : [["list"], ["html", { open: "never", outputFolder: "playwright-report" }]],
  // Lajur A bawaan tanpa tes @karantina (lajur non-blokir: E2E_KARANTINA=1 --grep @karantina) dan tanpa
  // suite Xendit sandbox @sandbox (hanya bila E2E_XENDIT_SANDBOX=1, tumpukan memakai gateway xendit).
  grepInvert: new RegExp(
    [
      ...(process.env["E2E_KARANTINA"] ? [] : ["@karantina"]),
      ...(process.env["E2E_XENDIT_SANDBOX"] ? [] : ["@sandbox"]),
    ].join("|") || "$^",
  ),
  use: {
    baseURL: BASE_URL,
    locale: "id-ID",
    timezoneId: "Asia/Jakarta",
    // Service worker PWA hanya meng-cache aset statis; diblokir agar setiap tes memuat build yang sama
    // dari server, tanpa sisa cache antar-konteks.
    serviceWorkers: "block",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
  },
  projects: [
    {
      name: "mobile-chromium",
      use: { ...devices["Pixel 7"], viewport: { width: 390, height: 844 } },
    },
  ],
});
