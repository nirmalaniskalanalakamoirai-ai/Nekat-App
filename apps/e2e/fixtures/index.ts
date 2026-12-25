// Fixture Playwright E2E (T-043). Setiap tes mendapat zona + slot sendiri (paralel aman) dan pembuat akun
// ber-context terpisah (satu browser context = satu HP pembeli).
import { test as dasar, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { masukAkun, pilihZonaDiPerangkat, type AkunUji } from "./akun.js";
import { buatSlot, sewaZona, type SlotUji, type ZonaUji } from "./data.js";

export interface Pembeli extends AkunUji {
  readonly page: Page;
}

export interface FixtureE2E {
  /** Zona + drop point milik tes ini. */
  zona: ZonaUji;
  /** Slot kirim DIBUKA di zona tes (cut-off +1 hari). */
  slot: SlotUji;
  /**
   * HP pembeli baru: context terpisah, zona tes tersimpan di perangkat, sudah masuk (OTP lewat API) dan
   * menyetujui S&K kecuali `setujuLegal: false`.
   */
  pembeliBaru: (o?: {
    nama?: string;
    setujuLegal?: boolean;
    masuk?: boolean;
    /** Opt-in WA saat masuk (N-13); dibutuhkan tes yang memeriksa outbox/pesan_wa (E2E-13). */
    waOptin?: boolean;
  }) => Promise<Pembeli>;
}

async function contextBaru(browser: Browser, dibuka: BrowserContext[]): Promise<BrowserContext> {
  const c = await browser.newContext();
  dibuka.push(c);
  return c;
}

export const test = dasar.extend<FixtureE2E>({
  // Fixture Playwright tanpa dependensi wajib memakai pola objek kosong.
  // eslint-disable-next-line no-empty-pattern
  zona: async ({}, pakai) => {
    const z = await sewaZona();
    await pakai(z);
    await z.lepas();
  },
  // Otomatis: setiap tes punya slot DIBUKA di zonanya (layar Buat grup / Beli sendiri butuh jadwal kirim).
  slot: [
    async ({ zona }, pakai) => {
      await pakai(await buatSlot(zona));
    },
    { auto: true },
  ],
  pembeliBaru: async ({ browser, zona }, pakai, info) => {
    const dibuka: BrowserContext[] = [];
    await pakai(async (o = {}) => {
      const context = await contextBaru(browser, dibuka);
      await pilihZonaDiPerangkat(context, zona);
      const page = await context.newPage();
      if (o.masuk === false) {
        return { id: "", nomorHp: "", context, page, api: null as never };
      }
      const akun = await masukAkun(context, {
        ...(o.nama !== undefined ? { nama: o.nama } : {}),
        ...(o.setujuLegal !== undefined ? { setujuLegal: o.setujuLegal } : {}),
        ...(o.waOptin !== undefined ? { waOptin: o.waOptin } : {}),
      });
      return { ...akun, page };
    });
    // Artefak context tambahan (trace/screenshot) hanya untuk page bawaan; simpan screenshot HP lain saat gagal.
    if (info.status !== info.expectedStatus) {
      for (const [i, c] of dibuka.entries()) {
        for (const p of c.pages()) {
          await info.attach(`hp-${String(i + 1)}`, {
            body: await p.screenshot({ fullPage: true }).catch(() => Buffer.alloc(0)),
            contentType: "image/png",
          });
        }
      }
    }
    await Promise.all(dibuka.map((c) => c.close()));
  },
});

export { expect } from "@playwright/test";
