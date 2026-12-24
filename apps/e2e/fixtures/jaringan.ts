// Tampilan checkout basi yang terkendali (T-058, E2E-23b/E2E-24). Halaman checkout mem-polling pratinjau tiap
// 30 dtk; tes cabang "data berubah setelah pembeli membuka halaman" butuh pembeli MASIH melihat data lama saat
// menekan tombol. Selama dibekukan, GET pratinjau dijawab dengan respons PERTAMA (per URL) yang dilihat pembeli; begitu
// permintaan mutasi pemicu dikirim (PUT /siap atau POST /tagihan), semua permintaan kembali ke server — termasuk
// muat ulang setelah 409/422. Tidak ada jeda waktu: urutan ditentukan peristiwa jaringan.
import type { Page } from "@playwright/test";

export async function bekukanPratinjauSampai(
  page: Page,
  kode: string,
  pemicu: { readonly metode: "PUT" | "POST"; readonly akhiran: string },
): Promise<void> {
  // Per URL lengkap: host memuat dua pratinjau (biasa & `?mode=HOST`).
  const basi = new Map<string, { body: string; status: number }>();
  let beku = true;
  page.on("request", (r) => {
    if (r.method() === pemicu.metode && r.url().endsWith(`/api/grup/${kode}/${pemicu.akhiran}`)) {
      beku = false;
    }
  });
  await page.route(
    (url) => url.pathname === `/api/grup/${kode}/checkout`,
    async (route) => {
      if (route.request().method() !== "GET" || !beku) return route.fallback();
      const url = route.request().url();
      const lama = basi.get(url);
      if (lama) return route.fulfill({ ...lama, contentType: "application/json" });
      const r = await route.fetch();
      basi.set(url, { body: await r.text(), status: r.status() });
      return route.fulfill({ response: r });
    },
  );
}
