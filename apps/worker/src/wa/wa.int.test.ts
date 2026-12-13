// Tes integrasi pengirim outbox WA + job pengingat (T-035) terhadap PostgreSQL NYATA (ADR-0001: tanpa mock DB).
// Gateway = gateway uji di memori (menghitung panggilan per kunci, galat bisa dipicu) atau LogGateway asli.
// Jalan bila DATABASE_URL_TEST diisi. SEMUA DATA FIKTIF (nomor HP fiktif; rupiah = data uji, bukan harga).
import { LogGateway, type CatatanLogWa } from "@nekat/adapters";
import { buatRepoOutboxWa, buatRepoPengingatWa, type RepoPengingatWa } from "@nekat/db";
import {
  kirimBatchWa,
  KONFIG_PENGINGAT_WA_BAWAAN,
  WaGalat,
  type HasilKirimWa,
  type PeristiwaPengirimWa,
  type PesanTemplate,
  type RepoPengirimWa,
  type WhatsAppGateway,
} from "@nekat/domain";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  buatFixturPesanan,
  type AkunUji,
  type FixturPesanan,
} from "../../../../packages/db/src/repo/fixture-pesanan.test-util.js";
import { jalankanPengingatBayar, jalankanPengingatGrup } from "./pengingat.js";

const URL_ADMIN = process.env["DATABASE_URL_TEST"];
const MENIT = 60_000;
/** 10.00 WIB (di luar jam tenang) — jam tetap agar hasil tidak bergantung jam CI. */
const T0 = new Date("2031-03-03T03:00:00Z");

class GatewayUji implements WhatsAppGateway {
  readonly mode = "log" as const;
  readonly panggilan = new Map<string, number>();
  readonly terkirim: PesanTemplate[] = [];
  readonly galat = new Map<string, WaGalat[]>();
  jedaMs = 0;
  kirimOtp(): Promise<HasilKirimWa> {
    return Promise.reject(new Error("tidak dipakai"));
  }
  async kirimTemplate(p: PesanTemplate): Promise<HasilKirimWa> {
    this.panggilan.set(p.kunciIdempotensi, (this.panggilan.get(p.kunciIdempotensi) ?? 0) + 1);
    if (this.jedaMs > 0) await new Promise((r) => setTimeout(r, this.jedaMs));
    const g = this.galat.get(p.kunciIdempotensi)?.shift();
    if (g) throw g;
    this.terkirim.push(p);
    return { idPesanPenyedia: `uji.${randomUUID()}` };
  }
}

describe.skipIf(!URL_ADMIN)("T-035 pengirim outbox WA & pengingat (PostgreSQL nyata)", () => {
  let f: FixturPesanan;
  let repo: RepoPengirimWa;
  let repoPengingat: RepoPengingatWa;
  const peristiwa: PeristiwaPengirimWa[] = [];

  const kirim = (gateway: WhatsAppGateway, jam: Date = T0, pemegang = "uji-1", batch = 50) =>
    kirimBatchWa({
      repo,
      gateway,
      pemegang,
      jam: () => jam,
      konfig: { ukuranBatch: batch },
      tidur: () => Promise.resolve(),
      acak: () => 0.5,
      catat: (p) => peristiwa.push(p),
    });

  /** Tulis baris outbox dengan BENTUK PAYLOAD penulis T-023/T-030/T-033a/T-033b (tanpa kolom akun_id/kritis). */
  async function tulisOutbox(o: {
    template: string;
    akunId: string;
    kunci?: string;
    ref: { jenis: string; id: string };
    parameter: Record<string, unknown>;
    grupId?: string;
    kritis?: boolean;
    basi?: Date;
  }): Promise<string> {
    const kunci = o.kunci ?? `wa:${o.template}:${o.ref.jenis}:${o.ref.id}:${o.akunId}`;
    await f.q(
      `INSERT INTO outbox (grup_id, jenis, kunci_idempotensi, payload, kirim_setelah, kedaluwarsa_pesan)
       VALUES ($1, 'WA', $2, $3::jsonb, $4, $5)`,
      [
        o.grupId ?? null,
        kunci,
        JSON.stringify({
          template: o.template,
          versi: 1,
          peristiwa: "UJI",
          kritis: o.kritis ?? false,
          akunId: o.akunId,
          ref: o.ref,
          parameter: o.parameter,
        }),
        new Date(T0.getTime() - MENIT),
        o.basi ?? new Date(T0.getTime() + 24 * 60 * MENIT),
      ],
    );
    return kunci;
  }

  const outboxDari = async (kunci: string) =>
    (await f.q(`SELECT * FROM outbox WHERE kunci_idempotensi = $1`, [kunci]))[0] ?? {};

  /** Grup TAGIHAN_TERBIT dengan satu peserta & tagihan DITERBITKAN milik akun. */
  async function grupTagihan(a: AkunUji) {
    const cutOff = new Date(T0.getTime() + 120 * MENIT);
    const g = await f.grup({ cutOff, peserta: [{ akun: a }], status: "TAGIHAN_TERBIT" });
    const p = g.peserta[0];
    if (!p) throw new Error("peserta");
    const inv = await f.invoice({
      grupId: g.grupId,
      pembayar: a.id,
      peserta: [p.pesertaId],
      terbit: new Date(T0.getTime() - 10 * MENIT),
      kedaluwarsa: new Date(T0.getTime() + 50 * MENIT),
      totalRp: 20_000,
    });
    return { ...g, pesertaId: p.pesertaId, invoiceId: inv, cutOff };
  }

  beforeAll(async () => {
    f = await buatFixturPesanan(URL_ADMIN ?? "", "wa");
    repo = buatRepoOutboxWa(f.db);
    repoPengingat = buatRepoPengingatWa(f.db);
    // Nilai uji (bukan keputusan): TTL 60 menit, minimum belanja uji.
    await f.setKonfig("invoice.ttl_menit", 60);
    await f.setKonfig("grup.minimum_belanja_rp", 100_000);
  });

  afterAll(async () => {
    await f.tutup();
  });

  it("trigger migrasi 0015 mengisi akun_id & kritis dari payload penulis lama", async () => {
    const a = await f.akun({ optin: true });
    const kunci = await tulisOutbox({
      template: "pembayaran_diterima",
      akunId: a.id,
      kritis: true,
      ref: { jenis: "pembayaran", id: randomUUID() },
      parameter: { nominalRp: 1 },
    });
    const o = await outboxDari(kunci);
    expect(o["akun_id"]).toBe(a.id);
    expect(o["kritis"]).toBe(true);
    await f.q(`UPDATE outbox SET status = 'GAGAL' WHERE kunci_idempotensi = $1`, [kunci]);
  });

  it("jalur normal: bentuk payload T-023/T-030/T-033a/T-033b terkirim dengan template & parameter T-010", async () => {
    const a = await f.akun({ optin: true });
    const g = await grupTagihan(a);
    const pembayaranId = randomUUID();
    const kunci = [
      await tulisOutbox({
        template: "tagihan_terbit",
        akunId: a.id,
        kritis: true,
        grupId: g.grupId,
        ref: { jenis: "invoice", id: g.invoiceId },
        parameter: { grupId: g.grupId, invoiceId: g.invoiceId },
      }),
      await tulisOutbox({
        template: "pembayaran_diterima",
        akunId: a.id,
        kritis: true,
        grupId: g.grupId,
        ref: { jenis: "pembayaran", id: pembayaranId },
        parameter: { nominalRp: 125_000, grupId: g.grupId, invoiceId: g.invoiceId },
      }),
      await tulisOutbox({
        template: "grup_dikunci_poin",
        akunId: a.id,
        grupId: g.grupId,
        kunci: `wa:grup_dikunci:grup:${g.grupId}:${a.id}`,
        ref: { jenis: "grup", id: g.grupId },
        parameter: { grupId: g.grupId, nominalRp: 3_500 },
      }),
      await tulisOutbox({
        template: "grup_batal",
        akunId: a.id,
        grupId: g.grupId,
        kritis: true,
        kunci: `wa:grup_batal:grup:${g.grupId}:${a.id}`,
        ref: { jenis: "grup", id: g.grupId },
        parameter: { grupId: g.grupId, nominalRp: 0, alasan: "KURANG_AKUN_LUNAS" },
      }),
    ];
    const gw = new GatewayUji();
    const h = await kirim(gw);
    expect(h.terkirim).toBeGreaterThanOrEqual(4);
    for (const k of kunci) {
      expect((await outboxDari(k))["status"]).toBe("TERKIRIM");
      const pw = await f.q(`SELECT status, wamid FROM pesan_wa WHERE kunci = $1`, [k]);
      expect(pw).toHaveLength(1);
      expect(pw[0]?.["status"]).toBe("LOG");
    }
    const per = new Map(gw.terkirim.map((p) => [p.namaTemplate, p]));
    const terbit = per.get("tagihan_terbit_v1");
    expect(terbit?.nomorE164).toBe(a.nomor);
    // 50 menit setelah 10.00 WIB = 10.50 WIB; tombol → /pesanan/{peserta_id} (SP-02).
    expect(terbit?.parameterBody).toEqual(["Belanja Bareng", "10.50"]);
    expect(terbit?.parameterTombolUrl).toBe(g.pesertaId);
    expect(per.get("pembayaran_diterima_v1")?.parameterBody).toEqual([
      "125.000",
      "Belanja Bareng",
      "12.00",
    ]);
    expect(per.get("grup_dikunci_poin_v1")?.parameterBody).toEqual(["Belanja Bareng", "3.500"]);
    expect(per.get("grup_batal_v1")?.parameterBody).toEqual([
      "Belanja Bareng",
      "kurang dari 3 akun lunas",
    ]);
  });

  it("opt-in dihormati: tanpa opt-in / dicabut → TANPA_OPTIN; pengingat ajak mati → OPT_OUT; gateway tidak dipanggil", async () => {
    const tanpa = await f.akun();
    const dicabut = await f.akun({ optin: true });
    await f.q(
      `UPDATE akun_notifikasi SET wa_optin_dicabut_pada = wa_optin_pada + interval '1 minute' WHERE akun_id = $1`,
      [dicabut.id],
    );
    const ajakMati = await f.akun({ optin: true });
    await f.q(`UPDATE akun_notifikasi SET pengingat_ajak = false WHERE akun_id = $1`, [
      ajakMati.id,
    ]);
    const g = await f.grup({
      cutOff: new Date(T0.getTime() + 300 * MENIT),
      peserta: [{ akun: tanpa }, { akun: dicabut }, { akun: ajakMati }],
    });
    const k1 = await tulisOutbox({
      template: "grup_dikunci",
      akunId: tanpa.id,
      ref: { jenis: "grup", id: g.grupId },
      parameter: { grupId: g.grupId },
    });
    const k2 = await tulisOutbox({
      template: "grup_dikunci",
      akunId: dicabut.id,
      ref: { jenis: "grup", id: g.grupId },
      parameter: { grupId: g.grupId },
    });
    const k3 = await tulisOutbox({
      template: "grup_kurang_akun",
      akunId: ajakMati.id,
      ref: { jenis: "grup", id: g.grupId },
      parameter: { grupId: g.grupId, kurangAkun: 1, batasPada: T0.toISOString() },
    });
    const gw = new GatewayUji();
    await kirim(gw);
    expect((await outboxDari(k1))["alasan"]).toBe("TANPA_OPTIN");
    expect((await outboxDari(k1))["status"]).toBe("KEDALUWARSA");
    expect((await outboxDari(k2))["alasan"]).toBe("TANPA_OPTIN");
    expect((await outboxDari(k3))["alasan"]).toBe("OPT_OUT");
    for (const k of [k1, k2, k3]) expect(gw.panggilan.get(k)).toBeUndefined();
  });

  it("pengirim paralel → tepat satu panggilan gateway per kunci (pesan_wa UK + lease SKIP LOCKED)", async () => {
    const akun: AkunUji[] = [];
    for (let i = 0; i < 8; i++) akun.push(await f.akun({ optin: true }));
    const g = await f.grup({
      cutOff: new Date(T0.getTime() + 400 * MENIT),
      peserta: akun.map((a) => ({ akun: a })),
    });
    const kunci: string[] = [];
    for (let i = 0; i < 40; i++) {
      const a = akun[i % akun.length];
      if (!a) continue;
      kunci.push(
        await tulisOutbox({
          template: "pembayaran_diterima",
          akunId: a.id,
          kritis: true,
          grupId: g.grupId,
          ref: { jenis: "pembayaran", id: randomUUID() },
          parameter: { nominalRp: 10_000 + i, grupId: g.grupId },
        }),
      );
    }
    const gw = new GatewayUji();
    gw.jedaMs = 3;
    const pekerja = async (n: number) => {
      for (let i = 0; i < 20; i++) {
        const h = await kirim(gw, T0, `paralel-${String(n)}`, 7);
        if (h.diklaim === 0) return;
      }
    };
    await Promise.all([0, 1, 2, 3, 4].map(pekerja));
    for (const k of kunci) {
      expect(gw.panggilan.get(k)).toBe(1);
      expect((await outboxDari(k))["status"]).toBe("TERKIRIM");
    }
    const n = await f.q(
      `SELECT count(*)::int AS n FROM pesan_wa WHERE kunci = ANY($1::text[]) AND status = 'LOG'`,
      [kunci],
    );
    expect(n[0]?.["n"]).toBe(40);
  });

  it("pengirim mati di tengah panggilan: baris pesan_wa ANTRE → tidak dikirim ulang (HASIL_TIDAK_DIKETAHUI)", async () => {
    const a = await f.akun({ optin: true });
    const g = await grupTagihan(a);
    const kunci = await tulisOutbox({
      template: "tagihan_terbit",
      akunId: a.id,
      kritis: true,
      ref: { jenis: "invoice", id: g.invoiceId },
      parameter: { grupId: g.grupId, invoiceId: g.invoiceId },
    });
    const o = await outboxDari(kunci);
    // Simulasi: pengirim lain sudah menulis pesan_wa lalu mati; lease-nya habis.
    await f.q(
      `INSERT INTO pesan_wa (kunci, outbox_id, akun_id, template, kategori, status)
       VALUES ($1, $2, $3, 'tagihan_terbit_v1', 'UTILITY', 'ANTRE')`,
      [kunci, o["id"], a.id],
    );
    await f.q(
      `UPDATE outbox SET pemegang = 'mati', lease_sampai = $2 WHERE kunci_idempotensi = $1`,
      [kunci, new Date(T0.getTime() - MENIT)],
    );
    const gw = new GatewayUji();
    await kirim(gw);
    expect(gw.panggilan.get(kunci)).toBeUndefined();
    const sesudah = await outboxDari(kunci);
    expect(sesudah["status"]).toBe("GAGAL");
    expect(sesudah["galat_terakhir"]).toBe("HASIL_TIDAK_DIKETAHUI");
  });

  it("5xx → dijadwalkan ulang (pesan_wa dihapus), lalu sukses dengan satu wamid; timeout → tidak diulang", async () => {
    const a = await f.akun({ optin: true });
    const g = await grupTagihan(a);
    const k5xx = await tulisOutbox({
      template: "tagihan_terbit",
      akunId: a.id,
      kritis: true,
      ref: { jenis: "invoice", id: g.invoiceId },
      parameter: { grupId: g.grupId, invoiceId: g.invoiceId },
    });
    const kTimeout = await tulisOutbox({
      template: "pembayaran_diterima",
      akunId: a.id,
      kritis: true,
      ref: { jenis: "pembayaran", id: randomUUID() },
      parameter: { nominalRp: 5_000, grupId: g.grupId },
    });
    const gw = new GatewayUji();
    gw.galat.set(k5xx, [new WaGalat("SEMENTARA", { statusHttp: 503 })]);
    gw.galat.set(kTimeout, [new WaGalat("SEMENTARA", { kodePenyedia: "TIMEOUT" })]);
    await kirim(gw);
    const o1 = await outboxDari(k5xx);
    expect(o1["status"]).toBe("MENUNGGU");
    expect(o1["percobaan"]).toBe(1);
    expect(o1["galat_terakhir"]).toBe("SEMENTARA");
    expect(await f.q(`SELECT 1 FROM pesan_wa WHERE kunci = $1`, [k5xx])).toHaveLength(0);
    expect((await outboxDari(kTimeout))["status"]).toBe("GAGAL");
    expect((await outboxDari(kTimeout))["galat_terakhir"]).toBe("HASIL_TIDAK_DIKETAHUI");

    await kirim(gw, new Date(T0.getTime() + 2 * MENIT));
    expect((await outboxDari(k5xx))["status"]).toBe("TERKIRIM");
    expect(gw.panggilan.get(k5xx)).toBe(2);
    expect(gw.panggilan.get(kTimeout)).toBe(1);
    const pw = await f.q(`SELECT wamid FROM pesan_wa WHERE kunci = $1`, [k5xx]);
    expect(pw).toHaveLength(1);
    expect(String(pw[0]?.["wamid"])).toMatch(/^uji\./);
  });

  it("galat PENERIMA → wa_tidak_tersedia; pesan berikutnya NOMOR_TIDAK_WA tanpa panggilan", async () => {
    const a = await f.akun({ optin: true });
    const g = await grupTagihan(a);
    const k1 = await tulisOutbox({
      template: "tagihan_terbit",
      akunId: a.id,
      kritis: true,
      ref: { jenis: "invoice", id: g.invoiceId },
      parameter: { grupId: g.grupId, invoiceId: g.invoiceId },
    });
    const gw = new GatewayUji();
    gw.galat.set(k1, [new WaGalat("PENERIMA", { kodePenyedia: "131026", statusHttp: 400 })]);
    await kirim(gw);
    expect((await outboxDari(k1))["status"]).toBe("GAGAL");
    const n = await f.q(`SELECT wa_tidak_tersedia FROM akun_notifikasi WHERE akun_id = $1`, [a.id]);
    expect(n[0]?.["wa_tidak_tersedia"]).toBe(true);
    const k2 = await tulisOutbox({
      template: "pembayaran_diterima",
      akunId: a.id,
      kritis: true,
      ref: { jenis: "pembayaran", id: randomUUID() },
      parameter: { nominalRp: 1_000, grupId: g.grupId },
    });
    await kirim(gw);
    expect((await outboxDari(k2))["alasan"]).toBe("NOMOR_TIDAK_WA");
    expect(gw.panggilan.get(k2)).toBeUndefined();
  });

  it("log, outbox, dan pesan_wa tidak memuat nomor HP (LogGateway asli + pencatat pengirim)", async () => {
    const a = await f.akun({ optin: true });
    const g = await grupTagihan(a);
    const kunci = await tulisOutbox({
      template: "tagihan_terbit",
      akunId: a.id,
      kritis: true,
      ref: { jenis: "invoice", id: g.invoiceId },
      parameter: { grupId: g.grupId, invoiceId: g.invoiceId },
    });
    const logGateway: CatatanLogWa[] = [];
    peristiwa.length = 0;
    const gw = new LogGateway({ ttlKodeMs: 60_000, catat: (c) => logGateway.push(c) });
    await kirim(gw);
    expect((await outboxDari(kunci))["status"]).toBe("TERKIRIM");
    expect(gw.jumlahTerkirim).toBeGreaterThanOrEqual(1);
    const digit = a.nomor.slice(1); // 62…
    const lokal = `0${a.nomor.slice(3)}`; // 08…
    const teks = [
      JSON.stringify(peristiwa),
      JSON.stringify(logGateway),
      JSON.stringify(await f.q(`SELECT row_to_json(o)::text AS j FROM outbox o`)),
      JSON.stringify(await f.q(`SELECT row_to_json(p)::text AS j FROM pesan_wa p`)),
    ].join("\n");
    expect(peristiwa.some((p) => p.kode === "WA_TERKIRIM")).toBe(true);
    for (const pola of [a.nomor, digit, lokal, a.nomor.slice(3)]) {
      expect(teks.includes(pola)).toBe(false);
    }
  });

  it("J-03: WA-05 sekali per hari WIB walau sapu & harian berulang (TC-NJ-13/39); WA-06/06b di batas − 30", async () => {
    const host = await f.akun({ optin: true });
    const anggota = await f.akun({ optin: true });
    const tanpaBarang = await f.akun({ optin: true });
    // batas = cut_off − 60 (TTL uji). T0 + 100 mnt → batas − 100 mnt: jendela "kurang" (180), belum jendela Siap.
    const cutOff = new Date(T0.getTime() + 160 * MENIT);
    const g = await f.grup({
      cutOff,
      peserta: [
        { akun: host, siap: true },
        { akun: anggota },
        { akun: tanpaBarang, berbarang: false },
      ],
    });
    const h1 = await jalankanPengingatGrup(repoPengingat, T0, "sapu");
    await jalankanPengingatGrup(repoPengingat, new Date(T0.getTime() + 5 * MENIT), "sapu");
    await jalankanPengingatGrup(repoPengingat, T0, "harian");
    await jalankanPengingatGrup(repoPengingat, new Date(T0.getTime() + 9 * 60 * MENIT), "harian");
    expect(h1.pesanBaru).toBe(2);
    const kurang = await f.q(
      `SELECT akun_id, payload FROM outbox WHERE grup_id = $1 AND kunci_idempotensi LIKE 'wa:grup_kurang:%'`,
      [g.grupId],
    );
    expect(kurang.map((r) => r["akun_id"]).sort()).toEqual([host.id, anggota.id].sort());
    const payload = kurang[0]?.["payload"] as {
      template: string;
      parameter: { kurangAkun: number };
    };
    expect(payload.template).toBe("grup_kurang_akun");
    expect(payload.parameter.kurangAkun).toBe(1); // min 3 − 2 akun berbarang

    // batas − 20 mnt: WA-06 ke anggota berbarang yang belum Siap (bukan ke akun tanpa barang, bukan host Siap).
    const t2 = new Date(cutOff.getTime() - 80 * MENIT);
    await jalankanPengingatGrup(repoPengingat, t2, "sapu");
    const siap = await f.q(
      `SELECT akun_id, kritis, kedaluwarsa_pesan FROM outbox
        WHERE grup_id = $1 AND kunci_idempotensi LIKE 'wa:grup_pengingat_siap:%'`,
      [g.grupId],
    );
    expect(siap.map((r) => r["akun_id"])).toEqual([anggota.id]);
    expect(siap[0]?.["kritis"]).toBe(true);
    // Semua berbarang Siap → WA-06b ke host, sekali.
    await f.q(`UPDATE keranjang SET siap_pada = now() WHERE grup_id = $1`, [g.grupId]);
    await jalankanPengingatGrup(repoPengingat, new Date(t2.getTime() + MENIT), "sapu");
    await jalankanPengingatGrup(repoPengingat, new Date(t2.getTime() + 2 * MENIT), "sapu");
    const terbit = await f.q(
      `SELECT akun_id FROM outbox WHERE grup_id = $1 AND kunci_idempotensi LIKE 'wa:grup_pengingat_terbit:%'`,
      [g.grupId],
    );
    expect(terbit.map((r) => r["akun_id"])).toEqual([host.id]);
    // Lewat batas: tidak ada pesan baru.
    const lewat = await jalankanPengingatGrup(
      repoPengingat,
      new Date(cutOff.getTime() - 59 * MENIT),
      "sapu",
    );
    expect(lewat.pesanBaru).toBe(0);

    // Pengirim: WA-05 terkirim dengan jumlah akun & jam batas (11.40 WIB = cut-off 12.40 − 60).
    const gw = new GatewayUji();
    await kirim(gw, T0);
    const wa05 = gw.terkirim.find((p) => p.namaTemplate === "grup_kurang_akun_v1");
    expect(wa05?.parameterBody).toEqual(["Belanja Bareng", "1", "11.40"]);
    expect(wa05?.parameterTombolUrl).toBe(g.kode);
  });

  it("J-02: WA-03a sekali per tagihan di jendela kedaluwarsa − 15; tagihan lunas / TTL pendek tidak", async () => {
    const a = await f.akun({ optin: true });
    const b = await f.akun({ optin: true });
    const c = await f.akun({ optin: true });
    const cutOff = new Date(T0.getTime() + 90 * MENIT);
    const ga = await f.grup({ cutOff, peserta: [{ akun: a }], status: "TAGIHAN_TERBIT" });
    const gb = await f.grup({ cutOff, peserta: [{ akun: b }], status: "TAGIHAN_TERBIT" });
    const gc = await f.grup({ cutOff, peserta: [{ akun: c }], status: "TAGIHAN_TERBIT" });
    const terbit = new Date(T0.getTime() - 50 * MENIT);
    const kedaluwarsa = new Date(T0.getTime() + 10 * MENIT);
    const invA = await f.invoice({
      grupId: ga.grupId,
      pembayar: a.id,
      peserta: [ga.peserta[0]?.pesertaId ?? ""],
      terbit,
      kedaluwarsa,
      totalRp: 20_000,
    });
    await f.invoice({
      grupId: gb.grupId,
      pembayar: b.id,
      peserta: [gb.peserta[0]?.pesertaId ?? ""],
      terbit,
      kedaluwarsa,
      totalRp: 20_000,
      status: "LUNAS",
    });
    // TTL saat terbit 15 menit (< 20): tidak diberi pengingat.
    await f.invoice({
      grupId: gc.grupId,
      pembayar: c.id,
      peserta: [gc.peserta[0]?.pesertaId ?? ""],
      terbit: new Date(T0.getTime() - 5 * MENIT),
      kedaluwarsa,
      totalRp: 20_000,
    });
    const n1 = await jalankanPengingatBayar(repoPengingat, T0, KONFIG_PENGINGAT_WA_BAWAAN);
    const n2 = await jalankanPengingatBayar(repoPengingat, new Date(T0.getTime() + MENIT));
    expect(n1).toBe(1);
    expect(n2).toBe(0);
    const r = await f.q(
      `SELECT akun_id, kritis, kedaluwarsa_pesan FROM outbox WHERE kunci_idempotensi = $1`,
      [`wa:tagihan_pengingat_bayar:invoice:${invA}:${a.id}`],
    );
    expect(r[0]?.["akun_id"]).toBe(a.id);
    expect(new Date(r[0]?.["kedaluwarsa_pesan"] as string).getTime()).toBe(kedaluwarsa.getTime());
  });
});
