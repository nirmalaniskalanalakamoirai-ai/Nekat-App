// Tes integrasi API status pesanan (T-035) terhadap PostgreSQL NYATA: kepemilikan (anti-IDOR), tanpa PII
// anggota lain (K-32), mode host (nominal hanya untuk pembayar), status & garis waktu.
// Jalan bila DATABASE_URL_TEST diisi. SEMUA DATA FIKTIF.
import { buatRepoStatusPesanan } from "@nekat/db";
import { detailPesananSchema, daftarPesananSchema } from "@nekat/shared";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  buatFixturPesanan,
  type AkunUji,
  type FixturPesanan,
} from "../../../../packages/db/src/repo/fixture-pesanan.test-util.js";
import { buatApp } from "../app.js";

const URL_ADMIN = process.env["DATABASE_URL_TEST"];
const MENIT = 60_000;
const T0 = new Date("2031-04-01T03:00:00Z");

describe.skipIf(!URL_ADMIN)("T-035 API status pesanan (PostgreSQL nyata)", () => {
  let f: FixturPesanan;
  let app: ReturnType<typeof buatApp>;
  let host: AkunUji;
  let anggota: AkunUji;
  let orangLain: AkunUji;
  let g: Awaited<ReturnType<FixturPesanan["grup"]>>;
  let invoiceHost: string;

  const minta = (akun: string | null, url: string) =>
    app.inject({
      method: "GET",
      url,
      headers: akun ? { "x-uji-akun": akun } : {},
    });

  beforeAll(async () => {
    f = await buatFixturPesanan(URL_ADMIN ?? "", "pesanan");
    app = buatApp({
      logger: false,
      pesanan: {
        repo: buatRepoStatusPesanan(f.db),
        jam: () => T0,
        // Pengganti sesi T-016 HANYA untuk tes.
        autentikasi: (req) => {
          const h = req.headers["x-uji-akun"];
          return Promise.resolve(typeof h === "string" ? { akunId: h } : null);
        },
      },
    });
    host = await f.akun();
    anggota = await f.akun();
    orangLain = await f.akun();
    // Grup mode HOST: satu tagihan gabungan dibayar host untuk host + anggota (K-37).
    g = await f.grup({
      cutOff: new Date(T0.getTime() + 120 * MENIT),
      peserta: [{ akun: host, peran: "HOST" }, { akun: anggota }],
      status: "TAGIHAN_TERBIT",
      caraBayar: "HOST",
    });
    invoiceHost = await f.invoice({
      grupId: g.grupId,
      pembayar: host.id,
      peserta: g.peserta.map((p) => p.pesertaId),
      terbit: new Date(T0.getTime() - 10 * MENIT),
      kedaluwarsa: new Date(T0.getTime() + 50 * MENIT),
      totalRp: 40_000,
    });
    // Pesanan lain milik orang lain (grup terpisah, sudah dikeluarkan).
    await f.grup({
      cutOff: new Date(T0.getTime() + 240 * MENIT),
      peserta: [{ akun: orangLain, status: "DIKELUARKAN" }],
    });
  });

  afterAll(async () => {
    await app.close();
    await f.tutup();
  });

  it("tanpa sesi → 401; daftar hanya pesanan milik akun sesi", async () => {
    expect((await minta(null, "/api/pesanan")).statusCode).toBe(401);
    const r = await minta(anggota.id, "/api/pesanan");
    expect(r.statusCode).toBe(200);
    expect(r.headers["cache-control"]).toBe("no-store");
    const d = daftarPesananSchema.parse(r.json());
    expect(d.pesanan.map((p) => p.id)).toEqual([g.peserta[1]?.pesertaId]);
    const lain = daftarPesananSchema.parse((await minta(orangLain.id, "/api/pesanan")).json());
    expect(lain.pesanan).toHaveLength(1);
    expect(lain.pesanan[0]?.status).toBe("DIKELUARKAN");
    expect(lain.pesanan[0]?.kelompok).toBe("BATAL");
  });

  it("IDOR: detail pesanan akun lain / id acak / id rusak → 404 yang sama", async () => {
    const milikHost = g.peserta[0]?.pesertaId ?? "";
    const a = await minta(orangLain.id, `/api/pesanan/${milikHost}`);
    const b = await minta(orangLain.id, `/api/pesanan/${randomUUID()}`);
    const c = await minta(orangLain.id, `/api/pesanan/bukan-uuid`);
    for (const x of [a, b, c]) {
      expect(x.statusCode).toBe(404);
      expect(x.json()).toEqual({
        kode: "PESANAN_TIDAK_DITEMUKAN",
        pesan: "Pesanan tidak ditemukan.",
      });
    }
    // Anggota grup yang SAMA pun tidak bisa membuka pesanan host.
    expect((await minta(anggota.id, `/api/pesanan/${milikHost}`)).statusCode).toBe(404);
  });

  it("mode host: anggota melihat status MENUNGGU_HOST tanpa id/nominal tagihan gabungan & tanpa PII host", async () => {
    const r = await minta(anggota.id, `/api/pesanan/${g.peserta[1]?.pesertaId ?? ""}`);
    expect(r.statusCode).toBe(200);
    const d = detailPesananSchema.parse(r.json());
    expect(d.ringkasan.status).toBe("MENUNGGU_HOST");
    expect(d.ringkasan.totalRp).toBeNull();
    expect(d.tagihan?.id).toBeNull();
    expect(d.tagihan?.totalRp).toBeNull();
    expect(d.tagihan?.sayaPembayar).toBe(false);
    expect(d.tagihan?.bisaDibayar).toBe(false);
    // Barang hanya milik anggota sendiri (fixture: satu baris per peserta).
    expect(d.barang).toHaveLength(1);
    const teks = r.body;
    for (const larang of [
      host.id,
      host.nomor,
      host.nomor.slice(3),
      invoiceHost,
      "Ibu Rahasia",
      "40000",
    ]) {
      expect(teks.includes(larang)).toBe(false);
    }
  });

  it("host (pembayar): MENUNGGU_BAYAR, bisa bayar, tautan tagihan, garis waktu langkah aktif = Dibayar", async () => {
    const r = await minta(host.id, `/api/pesanan/${g.peserta[0]?.pesertaId ?? ""}`);
    const d = detailPesananSchema.parse(r.json());
    expect(d.ringkasan.status).toBe("MENUNGGU_BAYAR");
    expect(d.ringkasan.kedaluwarsaPada).toBe(new Date(T0.getTime() + 50 * MENIT).toISOString());
    expect(d.tagihan).toMatchObject({ id: invoiceHost, totalRp: 40_000, bisaDibayar: true });
    expect(d.caraKirim).toBe("DROP_POINT");
    expect(d.namaDropPoint).toBe("Warung Bu Sari");
    expect(d.kodeGrup).toBeNull();
    const aktif = d.langkah.find((l) => l.keadaan === "aktif");
    expect(aktif?.kode).toBe("DIBAYAR");
    expect(d.langkah.map((l) => l.kode)).toContain("SIAP_DIAMBIL");
    // Host melihat barang dirinya sendiri saja di detail pesanannya (bukan rincian anggota).
    expect(d.barang).toHaveLength(1);
    expect(r.body.includes(anggota.nomor)).toBe(false);
  });

  it("grup masih mengumpulkan: barang dari keranjang sendiri + kode grup untuk 'Lihat grup'", async () => {
    const a = await f.akun();
    const b = await f.akun();
    const gg = await f.grup({
      cutOff: new Date(T0.getTime() + 600 * MENIT),
      peserta: [{ akun: a }, { akun: b }],
    });
    const d = detailPesananSchema.parse(
      (await minta(b.id, `/api/pesanan/${gg.peserta[1]?.pesertaId ?? ""}`)).json(),
    );
    expect(d.ringkasan.status).toBe("MENGUMPULKAN");
    expect(d.kodeGrup).toBe(gg.kode);
    expect(d.tagihan).toBeNull();
    expect(d.barang).toEqual([
      { nama: "Gula Pasir", qty: 2, qtyTeralokasi: null, dibatalkan: false },
    ]);
  });
});
