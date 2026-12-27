// Tes integrasi API T-067 (AG-09) terhadap PostgreSQL NYATA: halaman pesanan (H-11) menampilkan "jadwal
// dipindah" + tombol batal, POST /api/pesanan/:id/minta-batal (mode HOST: dana ke saldo host, nominal tidak
// ditampilkan ke anggota, K-32), idempoten, anti-IDOR, 401/403, batas cut-off → 409.
// Jalan bila DATABASE_URL_TEST diisi. SEMUA DATA FIKTIF.
import { buatRepoMintaBatalAnggota, buatRepoStatusPesanan } from "@nekat/db";
import { detailPesananSchema, hasilMintaBatalSchema } from "@nekat/shared";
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
const T0 = new Date("2031-05-01T03:00:00Z");

describe.skipIf(!URL_ADMIN)("T-067 API minta batal anggota (PostgreSQL nyata)", () => {
  let f: FixturPesanan;
  let app: ReturnType<typeof buatApp>;
  let jam = T0;
  let host: AkunUji;
  let anggota: AkunUji;
  let anggota2: AkunUji;
  let orangLain: AkunUji;
  let g: Awaited<ReturnType<FixturPesanan["grup"]>>;
  let cutOffBaru: Date;

  const panggil = (
    method: "GET" | "POST",
    akun: string | null,
    url: string,
    o: { tolak?: string } = {},
  ) =>
    app.inject({
      method,
      url,
      headers: {
        ...(akun ? { "x-uji-akun": akun } : {}),
        ...(o.tolak ? { "x-uji-tolak": o.tolak } : {}),
        ...(method === "POST" ? { "content-type": "application/json" } : {}),
      },
      ...(method === "POST" ? { payload: "{}" } : {}),
    });
  const saldo = async (akunId: string) =>
    Number(
      (
        await f.q(`SELECT COALESCE((SELECT saldo_rp FROM akun_saldo WHERE akun_id = $1), 0) AS v`, [
          akunId,
        ])
      )[0]?.["v"] ?? 0,
    );

  beforeAll(async () => {
    f = await buatFixturPesanan(URL_ADMIN ?? "", "mintabatal");
    app = buatApp({
      logger: false,
      pesanan: {
        repo: buatRepoStatusPesanan(f.db),
        mintaBatal: buatRepoMintaBatalAnggota(f.db),
        jam: () => jam,
        // Pengganti sesi T-016 HANYA untuk tes (x-uji-tolak meniru penolakan CSRF hook asli).
        autentikasi: (req) => {
          const t = req.headers["x-uji-tolak"];
          if (t === "CSRF") return Promise.resolve({ tolak: "CSRF" as const });
          const h = req.headers["x-uji-akun"];
          return Promise.resolve(typeof h === "string" ? { akunId: h } : null);
        },
      },
    });
    host = await f.akun();
    anggota = await f.akun();
    anggota2 = await f.akun();
    orangLain = await f.akun();
    // Grup mode HOST sudah harga terkunci: satu tagihan gabungan LUNAS dibayar host (3 × 20.000).
    g = await f.grup({
      cutOff: new Date(T0.getTime() - 24 * 60 * MENIT),
      peserta: [
        { akun: host, peran: "HOST", status: "TERKUNCI" },
        { akun: anggota, status: "TERKUNCI" },
        { akun: anggota2, status: "TERKUNCI" },
      ],
      status: "HARGA_TERKUNCI",
      caraBayar: "HOST",
    });
    await f.invoice({
      grupId: g.grupId,
      pembayar: host.id,
      peserta: g.peserta.map((p) => p.pesertaId),
      terbit: new Date(T0.getTime() - 26 * 60 * MENIT),
      kedaluwarsa: new Date(T0.getTime() - 25 * 60 * MENIT),
      totalRp: 60_000,
      status: "LUNAS",
    });
    // F-21: slot asal dibatalkan, grup pindah ke slot pengganti (seperti batalkanSlot).
    cutOffBaru = new Date(T0.getTime() + 3 * 24 * 60 * MENIT);
    const tujuan = await f.slot(cutOffBaru);
    await f.q(`UPDATE slot_kirim SET status = 'DIBATALKAN' WHERE id = $1`, [g.slotId]);
    await f.q(`UPDATE grup SET slot_kirim_id = $2 WHERE id = $1`, [g.grupId, tujuan]);
    await f.q(
      `INSERT INTO pindah_slot_grup (grup_id, slot_asal_id, slot_tujuan_id) VALUES ($1, $2, $3)`,
      [g.grupId, g.slotId, tujuan],
    );
  });

  afterAll(async () => {
    await app.close();
    await f.tutup();
  });

  it("detail: anggota melihat tombol batal tanpa nominal (dana ke saldo host); host melihat nominalnya", async () => {
    const a = detailPesananSchema.parse(
      (await panggil("GET", anggota.id, `/api/pesanan/${g.peserta[1]?.pesertaId ?? ""}`)).json(),
    );
    expect(a.slotDipindah).toMatchObject({
      bisaBatal: true,
      alasanTidakBisa: null,
      danaKembaliRp: null,
      keSaldoHost: true,
      dibatalkanPada: null,
      batasBatalPada: cutOffBaru.toISOString(),
    });
    const h = detailPesananSchema.parse(
      (await panggil("GET", host.id, `/api/pesanan/${g.peserta[0]?.pesertaId ?? ""}`)).json(),
    );
    expect(h.slotDipindah).toMatchObject({
      bisaBatal: true,
      danaKembaliRp: 20_000,
      keSaldoHost: false,
    });
  });

  it("tanpa sesi 401, CSRF 403, akun lain / id acak / id rusak → 404 yang sama, tanpa efek", async () => {
    const id = g.peserta[1]?.pesertaId ?? "";
    expect((await panggil("POST", null, `/api/pesanan/${id}/minta-batal`)).statusCode).toBe(401);
    expect(
      (await panggil("POST", anggota.id, `/api/pesanan/${id}/minta-batal`, { tolak: "CSRF" }))
        .statusCode,
    ).toBe(403);
    for (const url of [
      `/api/pesanan/${id}/minta-batal`,
      `/api/pesanan/${randomUUID()}/minta-batal`,
      `/api/pesanan/bukan-uuid/minta-batal`,
    ]) {
      const r = await panggil("POST", orangLain.id, url);
      expect(r.statusCode).toBe(404);
      expect(r.json()).toEqual({
        kode: "PESANAN_TIDAK_DITEMUKAN",
        pesan: "Pesanan tidak ditemukan.",
      });
    }
    expect(await saldo(host.id)).toBe(0);
  });

  it("anggota minta batal (mode HOST) → 200, dana ke saldo host, nominal tidak dikirim ke anggota; ulang = sama", async () => {
    const id = g.peserta[1]?.pesertaId ?? "";
    const r = await panggil("POST", anggota.id, `/api/pesanan/${id}/minta-batal`);
    expect(r.statusCode).toBe(200);
    expect(r.headers["cache-control"]).toBe("no-store");
    const h = hasilMintaBatalSchema.parse(r.json());
    expect(h).toMatchObject({
      dibatalkan: true,
      sudahSebelumnya: false,
      danaKembaliRp: null,
      keSaldoHost: true,
    });
    expect(r.body.includes("20000")).toBe(false);
    expect(r.body.includes(host.id)).toBe(false);
    expect(await saldo(host.id)).toBe(20_000);
    expect(await saldo(anggota.id)).toBe(0);

    const ulang = hasilMintaBatalSchema.parse(
      (await panggil("POST", anggota.id, `/api/pesanan/${id}/minta-batal`)).json(),
    );
    expect(ulang).toMatchObject({ sudahSebelumnya: true, dibatalkanPada: h.dibatalkanPada });
    expect(await saldo(host.id)).toBe(20_000);

    const d = detailPesananSchema.parse(
      (await panggil("GET", anggota.id, `/api/pesanan/${id}`)).json(),
    );
    expect(d.slotDipindah).toMatchObject({
      bisaBatal: false,
      dibatalkanPada: h.dibatalkanPada,
      keSaldoHost: true,
    });
    expect(d.ringkasan.status).toBe("BATAL");
  });

  it("pembayar (host) dibekukan → anggota mendapat 409 umum BATAL_PERLU_CS tanpa status akun host; tanpa efek", async () => {
    await f.q(
      `UPDATE akun SET status = 'DIBEKUKAN', dibekukan_alasan = 'uji T-067' WHERE id = $1`,
      [host.id],
    );
    try {
      const id = g.peserta[2]?.pesertaId ?? "";
      const r = await panggil("POST", anggota2.id, `/api/pesanan/${id}/minta-batal`);
      expect(r.statusCode).toBe(409);
      expect(r.json()).toEqual({
        kode: "BATAL_PERLU_CS",
        pesan:
          "Pembatalan belum bisa diproses otomatis. Hubungi CS NEKAT dan sebutkan pesanan ini.",
      });
      expect(r.body).not.toMatch(/beku|pembayar/i);
      expect(await saldo(host.id)).toBe(20_000);
    } finally {
      await f.q(`UPDATE akun SET status = 'AKTIF', dibekukan_alasan = NULL WHERE id = $1`, [
        host.id,
      ]);
    }
  });

  it("setelah cut-off slot pengganti → 409 BATAL_LEWAT_BATAS (teks Indonesia), detail menampilkan alasan", async () => {
    jam = cutOffBaru;
    try {
      const id = g.peserta[2]?.pesertaId ?? "";
      const r = await panggil("POST", anggota2.id, `/api/pesanan/${id}/minta-batal`);
      expect(r.statusCode).toBe(409);
      expect(r.json()).toEqual({
        kode: "BATAL_LEWAT_BATAS",
        pesan: "Batas waktu membatalkan sudah lewat. Pesanan tetap dikirim di jadwal baru.",
      });
      const d = detailPesananSchema.parse(
        (await panggil("GET", anggota2.id, `/api/pesanan/${id}`)).json(),
      );
      expect(d.slotDipindah).toMatchObject({
        bisaBatal: false,
        alasanTidakBisa:
          "Batas waktu membatalkan sudah lewat. Pesanan tetap dikirim di jadwal baru.",
      });
      expect(await saldo(host.id)).toBe(20_000);
    } finally {
      jam = T0;
    }
  });
});
