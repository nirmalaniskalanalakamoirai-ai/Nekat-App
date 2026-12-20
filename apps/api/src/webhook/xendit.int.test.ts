// Tes integrasi T-030: POST /api/webhook/xendit → LayananKonfirmasi → repo PostgreSQL NYATA → XenditGateway →
// MOCK Xendit lokal (util T-029). Bukan uji ke Xendit nyata. Jalan bila DATABASE_URL_TEST diisi.
// SEMUA DATA FIKTIF; angka rupiah = data uji. Token = nilai jelas palsu ber-entropi rendah.
import { buatPemeriksaTokenCallback, XenditGateway } from "@nekat/adapters";
import { buatRepoKonfirmasi } from "@nekat/db";
import { LayananKonfirmasi, type PeristiwaKonfirmasi } from "@nekat/domain";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  mulaiMockXendit,
  type MockXendit,
} from "../../../../packages/adapters/src/pembayaran/mock-xendit.test-util.js";
import {
  siapkanFixturPembayaran,
  type FixturPembayaran,
  type TagihanUji,
} from "../../../../packages/db/src/repo/fixture-pembayaran.test-util.js";
import { buatApp } from "../app.js";

const URL_ADMIN = process.env["DATABASE_URL_TEST"];
const TOKEN = "token-palsu-uji" + "x".repeat(16);
const NAMA_MERCHANT = "PT Uji Merchant";

describe.skipIf(!URL_ADMIN)("webhook Xendit (PostgreSQL nyata + mock Xendit)", () => {
  let fx: FixturPembayaran;
  let mock: MockXendit;
  let gateway: XenditGateway;
  let layanan: LayananKonfirmasi;
  let app: ReturnType<typeof buatApp>;
  const peristiwa: PeristiwaKonfirmasi[] = [];
  let nEvent = 0;

  const q = (s: string) => fx.q(s);
  const nilai = async (s: string) => (await q(s))[0]?.["n"];
  const jumlah = async (s: string) => Number(await nilai(s));

  /** Pembayaran MENUNGGU + tagihan di mock (xendit_ref tersimpan kecuali `tanpaRef`). */
  const bayarMenunggu = async (
    t: TagihanUji,
    o: { tanpaRef?: boolean; n?: number; metode?: "QRIS" | "VA" } = {},
  ) => {
    const pid = await fx.buatPembayaran(t, {
      ...(o.n ? { n: o.n } : {}),
      metode: o.metode ?? "QRIS",
    });
    const [p] = await q(
      `SELECT jumlah_rp, kedaluwarsa_pada, metode, kanal FROM pembayaran WHERE id = '${pid}'`,
    );
    const h = await gateway.buatPembayaran({
      pembayaranId: pid,
      invoiceId: t.invoiceId,
      jumlahRp: Number(p?.["jumlah_rp"]) as never,
      metode: p?.["metode"] === "VA" ? "VA" : "QRIS",
      kanal: (p?.["kanal"] as string | null) ?? null,
      // Mock tidak memvalidasi waktu; kedaluwarsa nyata ada di DB.
      kedaluwarsaPada: new Date(Date.now() + 3_600_000),
      keterangan: "Tagihan NEKAT uji",
      namaVa: NAMA_MERCHANT,
    });
    if (!o.tanpaRef) await fx.isiRef(pid, h.xenditRef);
    return { pid, ref: h.xenditRef };
  };

  const aturStatusMock = (pid: string, st: string) => {
    const pr = mock.cariRef(pid);
    if (!pr) throw new Error("tagihan mock tidak ada");
    pr.status = st;
  };

  /** Payload bergaya Xendit v3 (asumsi X-07) + PII palsu untuk menguji redaksi. */
  const payload = (pid: string, status: string, o: { jumlah?: number; ref?: string } = {}) =>
    JSON.stringify({
      event:
        status === "SUCCEEDED"
          ? "payment.capture"
          : status === "FAILED"
            ? "payment.failure"
            : "payment_request.expiry",
      business_id: "bisnis-uji",
      created: new Date().toISOString(),
      data: {
        payment_id: `py-uji-${String(nEvent)}`,
        ...(o.ref === undefined ? {} : { payment_request_id: o.ref }),
        reference_id: pid,
        status,
        request_amount: o.jumlah ?? 150_000,
        currency: "IDR",
        channel_code: "QRIS",
        customer: { given_names: "Nama Palsu Pembeli", email: "uji@contoh.invalid" },
        actions: [{ descriptor: "QR_STRING", value: "00020101QRPALSUUJI" }],
        billing_details: { mobile_number: "+6281299990000", address: "Jalan Palsu 1" },
      },
    });

  const kirim = (body: string, o: { token?: string | null; id?: string } = {}) => {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (o.token !== null) headers["x-callback-token"] = o.token ?? TOKEN;
    headers["webhook-id"] = o.id ?? `wh-uji-${String(++nEvent)}`;
    return app.inject({ method: "POST", url: "/api/webhook/xendit", headers, payload: body });
  };

  const status = async (pid: string) => {
    const [r] =
      await q(`SELECT p.status AS p, i.status AS i, p.paid_at_gateway, p.webhook_diterima_pada,
        i.lunas_pada FROM pembayaran p JOIN invoice i ON i.id = p.invoice_id WHERE p.id = '${pid}'`);
    return r ?? {};
  };
  const ledger = (pid: string) =>
    q(
      `SELECT jenis, jumlah_rp, akun_id FROM ledger_saldo WHERE kunci_idempotensi = 'bayar_terlambat:${pid}'`,
    );

  beforeAll(async () => {
    fx = await siapkanFixturPembayaran(URL_ADMIN ?? "", "nekat_uji_webhook");
    mock = await mulaiMockXendit();
    gateway = new XenditGateway({
      mode: "test",
      ambilKunci: () => mock.kunci,
      kanalVa: ["BNI", "BRI"],
      baseUrlUntukTes: mock.url,
      timeoutMs: { buat: 400, cek: 400, batal: 400 },
    });
    layanan = new LayananKonfirmasi({
      repo: buatRepoKonfirmasi(fx.db),
      gateway,
      catat: (p) => peristiwa.push(p),
    });
    app = buatApp({
      logger: false,
      webhookXendit: { layanan, periksaToken: buatPemeriksaTokenCallback(TOKEN) },
    });
  });

  afterAll(async () => {
    await app.close();
    await mock.tutup();
    await fx.tutup();
  });

  beforeEach(() => {
    mock.bersihkanGangguan();
    mock.tanpaPencarian(false);
  });

  it("belum dikonfigurasi → 503 (fail closed)", async () => {
    const kosong = buatApp({ logger: false });
    const r = await kosong.inject({ method: "POST", url: "/api/webhook/xendit", payload: "{}" });
    expect(r.statusCode).toBe(503);
    await kosong.close();
  });

  it("token salah / kosong / panjang beda / ganda → 401 tanpa menyentuh DB (TC-PAY-08, TC-PAY-32, TC-GO-59)", async () => {
    const t = await fx.buatTagihan();
    const { pid } = await bayarMenunggu(t);
    mock.bayar(pid);
    const sebelumGet = mock.permintaan.length;
    const sebelum = await jumlah("SELECT count(*) AS n FROM webhook_event");
    for (const token of [null, "", "salah", `${TOKEN}x`, "x".repeat(400), TOKEN.slice(0, -1)]) {
      const r = await kirim(payload(pid, "SUCCEEDED"), { token });
      expect(r.statusCode).toBe(401);
    }
    const ganda = await app.inject({
      method: "POST",
      url: "/api/webhook/xendit",
      headers: { "x-callback-token": [TOKEN, TOKEN] as unknown as string },
      payload: payload(pid, "SUCCEEDED"),
    });
    expect(ganda.statusCode).toBe(401);
    expect(await jumlah("SELECT count(*) AS n FROM webhook_event")).toBe(sebelum);
    expect(mock.permintaan.length).toBe(sebelumGet); // tidak ada GET ke Xendit
    expect((await status(pid))["p"]).toBe("MENUNGGU");
  });

  it("body melebihi batas → 413; bukan JSON / tanpa reference_id → 400", async () => {
    const besar = await kirim(JSON.stringify({ isi: "x".repeat(40 * 1024) }));
    expect(besar.statusCode).toBe(413);
    expect((await kirim("bukan json")).statusCode).toBe(400);
    expect((await kirim(JSON.stringify({ event: "payment.capture", data: {} }))).statusCode).toBe(
      400,
    );
  });

  it("PAID dalam TTL → pembayaran & invoice LUNAS, peserta LUNAS, outbox WA; paid_at dari GET (TC-PAY-01)", async () => {
    const t = await fx.buatTagihan();
    const { pid, ref } = await bayarMenunggu(t);
    mock.bayar(pid);
    const r = await kirim(payload(pid, "SUCCEEDED", { ref }));
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ hasil: "DIPROSES" });
    const s = await status(pid);
    expect(s).toMatchObject({ p: "LUNAS", i: "LUNAS" });
    const updated = mock.cariRef(pid)?.updated ?? "";
    expect(new Date(s["paid_at_gateway"] as string).toISOString()).toBe(
      new Date(updated).toISOString(),
    );
    expect(new Date(s["lunas_pada"] as string).getTime()).toBe(new Date(updated).getTime());
    expect(s["webhook_diterima_pada"]).not.toBeNull();
    const [pg] =
      await q(`SELECT p.status, g.akun_lunas FROM peserta_grup p JOIN grup g ON g.id = p.grup_id
      WHERE p.id = '${t.pesertaId}'`);
    expect(pg).toMatchObject({ status: "LUNAS", akun_lunas: 1 });
    const ob = await q(`SELECT jenis, payload FROM outbox WHERE kunci_idempotensi =
      'wa:pembayaran_diterima:pembayaran:${pid}:${t.akunId}'`);
    expect(ob).toHaveLength(1);
    expect(ob[0]?.["payload"]).toMatchObject({
      peristiwa: "TAGIHAN_LUNAS",
      template: "pembayaran_diterima",
    });
    const [proses] = await q(`SELECT w.status, pr.hasil, pl.payload_redaksi FROM webhook_event w
      JOIN webhook_proses pr ON pr.webhook_event_id = w.id JOIN webhook_payload pl ON pl.webhook_event_id = w.id
      WHERE w.pembayaran_id = '${pid}'`);
    expect(proses).toMatchObject({ status: "PAID", hasil: "DIPROSES" });
    // Redaksi: tidak ada nama, email, HP, QR string, alamat di DB.
    const teks = JSON.stringify(proses?.["payload_redaksi"]);
    for (const pii of ["Nama Palsu", "contoh.invalid", "6281299990000", "QRPALSU", "Jalan Palsu"]) {
      expect(teks).not.toContain(pii);
    }
    expect(teks).toContain(pid);
    // GET memakai xendit_ref dari DB, bukan ID payload.
    expect(mock.permintaan.some((x) => x.rute === "ambil" && x.url.includes(ref))).toBe(true);
  });

  it("replay & event id beda dengan status sama → satu efek, DUPLIKAT (TC-PAY-09)", async () => {
    const t = await fx.buatTagihan();
    const { pid } = await bayarMenunggu(t);
    mock.bayar(pid);
    const body = payload(pid, "SUCCEEDED");
    expect((await kirim(body, { id: "wh-replay-1" })).json()).toEqual({ hasil: "DIPROSES" });
    expect((await kirim(body, { id: "wh-replay-1" })).json()).toEqual({ hasil: "DUPLIKAT" });
    expect((await kirim(body, { id: "wh-replay-2" })).json()).toEqual({ hasil: "DUPLIKAT" });
    expect(
      await jumlah(`SELECT count(*) AS n FROM webhook_event WHERE pembayaran_id = '${pid}'`),
    ).toBe(1);
    expect(
      await jumlah(`SELECT count(*) AS n FROM outbox WHERE kunci_idempotensi LIKE 'wa:%:${pid}:%'`),
    ).toBe(1);
  });

  it("TC-GO-41: 10 webhook PAID paralel → satu transisi (LUNAS) dan satu baris event", async () => {
    const t = await fx.buatTagihan();
    const { pid } = await bayarMenunggu(t);
    mock.bayar(pid);
    const body = payload(pid, "SUCCEEDED");
    const hasil = await Promise.all(
      Array.from({ length: 10 }, (_, i) => kirim(body, { id: `wh-paralel-${pid}-${String(i)}` })),
    );
    expect(hasil.every((r) => r.statusCode === 200)).toBe(true);
    const h = hasil.map((r) => r.json<{ hasil: string }>().hasil);
    expect(h.filter((x) => x === "DIPROSES")).toHaveLength(1);
    expect(h.filter((x) => x === "DUPLIKAT")).toHaveLength(9);
    expect((await status(pid))["p"]).toBe("LUNAS");
    expect(
      await jumlah(
        `SELECT count(*) AS n FROM log_audit WHERE ref_id = '${pid}' AND jenis = 'PEMBAYARAN_KONFIRMASI'`,
      ),
    ).toBe(1);
  });

  it("10 webhook PAID terlambat paralel → satu LUNAS_TERLAMBAT + tepat satu entri ledger", async () => {
    const t = await fx.buatTagihan({ menitLalu: 90 }); // TTL lewat 30 menit lalu
    const { pid } = await bayarMenunggu(t);
    mock.bayar(pid);
    const body = payload(pid, "SUCCEEDED");
    const hasil = await Promise.all(
      Array.from({ length: 10 }, (_, i) => kirim(body, { id: `wh-telat-${pid}-${String(i)}` })),
    );
    const h = hasil.map((r) => r.json<{ hasil: string }>().hasil);
    expect(h.filter((x) => x === "TERLAMBAT")).toHaveLength(1);
    expect(h.filter((x) => x === "DUPLIKAT")).toHaveLength(9);
    expect(await ledger(pid)).toEqual([
      { jenis: "BAYAR_TERLAMBAT", jumlah_rp: "150000", akun_id: t.akunId },
    ]);
    expect(await nilai(`SELECT saldo_rp AS n FROM akun_saldo WHERE akun_id = '${t.akunId}'`)).toBe(
      "150000",
    );
  });

  it("bayar terlambat → LUNAS_TERLAMBAT, invoice & peserta tetap, saldo = jumlah pembayaran saja (§6.3, TC-PAY-15, TC-GO-15)", async () => {
    // Sebagian dibayar saldo: kredit hanya nominal pembayaran ini (dana tidak dihitung dua kali).
    const t = await fx.buatTagihan({ menitLalu: 90, totalRp: 200_000, saldoDipakaiRp: 50_000 });
    const { pid } = await bayarMenunggu(t);
    mock.bayar(pid);
    const r = await kirim(payload(pid, "SUCCEEDED", { jumlah: 150_000 }));
    expect(r.json()).toEqual({ hasil: "TERLAMBAT" });
    expect(await status(pid)).toMatchObject({ p: "LUNAS_TERLAMBAT", i: "DITERBITKAN" });
    expect((await ledger(pid))[0]?.["jumlah_rp"]).toBe("150000");
    const [pg] = await q(`SELECT status FROM peserta_grup WHERE id = '${t.pesertaId}'`);
    expect(pg?.["status"]).toBe("MENUNGGU_BAYAR");
    expect(
      await jumlah(`SELECT count(*) AS n FROM outbox WHERE kunci_idempotensi =
        'wa:pembayaran_terlambat:pembayaran:${pid}:${t.akunId}'`),
    ).toBe(1);
    // Ulang → DUPLIKAT tanpa ledger kedua.
    expect((await kirim(payload(pid, "SUCCEEDED"))).json()).toEqual({ hasil: "DUPLIKAT" });
    expect(await ledger(pid)).toHaveLength(1);
  });

  it("peserta sudah dikeluarkan walau paid_at ≤ TTL → TERLAMBAT (DEFAULT K-47); grup BATAL → TERLAMBAT", async () => {
    const t1 = await fx.buatTagihan({ statusPeserta: "DIKELUARKAN" });
    const b1 = await bayarMenunggu(t1);
    mock.bayar(b1.pid);
    expect((await kirim(payload(b1.pid, "SUCCEEDED"))).json()).toEqual({ hasil: "TERLAMBAT" });
    const [audit] = await q(`SELECT data FROM log_audit WHERE ref_id = '${b1.pid}'`);
    expect(audit?.["data"]).toMatchObject({ aksi: "TERLAMBAT", dalamTtl: true });

    const t2 = await fx.buatTagihan({ statusGrup: "BATAL" });
    const b2 = await bayarMenunggu(t2);
    mock.bayar(b2.pid);
    expect((await kirim(payload(b2.pid, "SUCCEEDED"))).json()).toEqual({ hasil: "TERLAMBAT" });
    expect((await status(b2.pid))["i"]).toBe("DITERBITKAN");
  });

  it("pembayaran lama terbayar setelah invoice LUNAS lewat pembayaran lain → LUNAS_TERLAMBAT + saldo (TC-PAY-04)", async () => {
    const t = await fx.buatTagihan();
    const lama = await bayarMenunggu(t, { n: 1 });
    await q(`UPDATE pembayaran SET status = 'KEDALUWARSA' WHERE id = '${lama.pid}'`); // ganti metode
    const baru = await bayarMenunggu(t, { n: 2, metode: "VA" });
    mock.bayar(baru.pid);
    expect((await kirim(payload(baru.pid, "SUCCEEDED"))).json()).toEqual({ hasil: "DIPROSES" });
    // QR lama ternyata tetap dibayar.
    aturStatusMock(lama.pid, "ACCEPTING_PAYMENTS");
    mock.bayar(lama.pid);
    expect((await kirim(payload(lama.pid, "SUCCEEDED"))).json()).toEqual({ hasil: "TERLAMBAT" });
    expect(await status(lama.pid)).toMatchObject({ p: "LUNAS_TERLAMBAT", i: "LUNAS" });
    expect((await status(baru.pid))["p"]).toBe("LUNAS");
    expect(await ledger(lama.pid)).toHaveLength(1);
  });

  it("EXPIRED tiba sebelum PAID (GET = PAID) → tidak disimpan, cek durable; job cek melunasi (TC-PAY-10)", async () => {
    const t = await fx.buatTagihan();
    const { pid } = await bayarMenunggu(t);
    mock.bayar(pid);
    const r = await kirim(payload(pid, "EXPIRED"));
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ hasil: "STATUS_BEDA" });
    expect(
      await jumlah(`SELECT count(*) AS n FROM webhook_event WHERE pembayaran_id = '${pid}'`),
    ).toBe(0);
    const [ob] = await q(`SELECT jenis, status FROM outbox WHERE kunci_idempotensi = 'cek:${pid}'`);
    expect(ob).toMatchObject({ jenis: "CEK_PEMBAYARAN", status: "MENUNGGU" });
    // Job J-13 (tanpa webhook_event).
    expect(await layanan.cek(pid)).toEqual({ hasil: "DIPROSES", aksi: "LUNAS" });
    expect((await status(pid))["webhook_diterima_pada"]).toBeNull();
    expect(
      await jumlah(`SELECT count(*) AS n FROM webhook_event WHERE pembayaran_id = '${pid}'`),
    ).toBe(0);
    // Ulang job & PAID sesudahnya → tanpa efek.
    expect(await layanan.cek(pid)).toEqual({ hasil: "DUPLIKAT", aksi: "ABAIKAN" });
    expect((await kirim(payload(pid, "SUCCEEDED"))).json()).toEqual({ hasil: "DUPLIKAT" });
  });

  it("EXPIRED lalu PAID (GET mengikuti) → KEDALUWARSA lalu LUNAS_TERLAMBAT, tidak pernah LUNAS", async () => {
    const t = await fx.buatTagihan();
    const { pid } = await bayarMenunggu(t);
    mock.kedaluwarsakan(pid);
    expect((await kirim(payload(pid, "EXPIRED"))).json()).toEqual({ hasil: "DIPROSES" });
    expect(await status(pid)).toMatchObject({ p: "KEDALUWARSA", i: "DITERBITKAN" });
    aturStatusMock(pid, "ACCEPTING_PAYMENTS");
    mock.bayar(pid);
    expect((await kirim(payload(pid, "SUCCEEDED"))).json()).toEqual({ hasil: "TERLAMBAT" });
    expect((await status(pid))["p"]).toBe("LUNAS_TERLAMBAT");
    expect((await kirim(payload(pid, "EXPIRED"))).json()).toEqual({ hasil: "STATUS_BEDA" });
  });

  it("payload PAID palsu, GET masih menunggu → 503 + cek durable, tanpa event; PAID sah kemudian DIPROSES (TC-PAY-11, TC-PAY-25)", async () => {
    const t = await fx.buatTagihan();
    const { pid } = await bayarMenunggu(t);
    const r = await kirim(payload(pid, "SUCCEEDED"), { id: "wh-pending-1" });
    expect(r.statusCode).toBe(503);
    expect((await status(pid))["p"]).toBe("MENUNGGU");
    expect(
      await jumlah(`SELECT count(*) AS n FROM webhook_event WHERE pembayaran_id = '${pid}'`),
    ).toBe(0);
    expect(
      await jumlah(`SELECT count(*) AS n FROM outbox WHERE kunci_idempotensi = 'cek:${pid}'`),
    ).toBe(1);
    expect(await layanan.cek(pid)).toEqual({ hasil: "MASIH_MENUNGGU" });
    mock.bayar(pid);
    // Event yang SAMA diulang Xendit → kini DIPROSES (bukan DUPLIKAT).
    expect((await kirim(payload(pid, "SUCCEEDED"), { id: "wh-pending-1" })).json()).toEqual({
      hasil: "DIPROSES",
    });
  });

  it("FAILED → GAGAL, invoice tetap DITERBITKAN", async () => {
    const t = await fx.buatTagihan();
    const { pid } = await bayarMenunggu(t);
    aturStatusMock(pid, "FAILED");
    expect((await kirim(payload(pid, "FAILED"))).json()).toEqual({ hasil: "DIPROSES" });
    expect(await status(pid)).toMatchObject({ p: "GAGAL", i: "DITERBITKAN" });
  });

  it("nominal di Xendit beda → NOMINAL_TIDAK_COCOK + tinjauan, tidak pernah LUNAS (TC-PAY-12, K-58)", async () => {
    const t = await fx.buatTagihan();
    const { pid } = await bayarMenunggu(t);
    mock.bayar(pid, { jumlah: 149_000 });
    expect((await kirim(payload(pid, "SUCCEEDED"))).json()).toEqual({
      hasil: "NOMINAL_TIDAK_COCOK",
    });
    expect(await status(pid)).toMatchObject({ p: "NOMINAL_TIDAK_COCOK", i: "DITERBITKAN" });
    const [tj] = await q(`SELECT jenis, data FROM antrean_tinjauan WHERE entitas_id = '${pid}'`);
    expect(tj).toMatchObject({ jenis: "NOMINAL_TIDAK_COCOK", data: { jumlahGatewayRp: 149_000 } });
    expect(await ledger(pid)).toHaveLength(0);
    expect(peristiwa.some((p) => p.pembayaranId === pid && p.alert === true)).toBe(true);
  });

  it("external_id tak dikenal → YATIM 200 + tinjauan, tanpa GET (TC-PAY-13)", async () => {
    const getSebelum = mock.permintaan.length;
    const r = await kirim(payload("0193a1b2-c3d4-7e5f-8a9b-0000000000aa", "SUCCEEDED"), {
      id: "wh-yatim",
    });
    expect(r.json()).toEqual({ hasil: "YATIM" });
    expect((await kirim(payload("bukan-uuid", "SUCCEEDED"))).json()).toEqual({ hasil: "YATIM" });
    expect(mock.permintaan.length).toBe(getSebelum);
    // L2: satu baris tinjauan agregat per jam (hitungan + contoh), bukan satu per event.
    const agregat = await q(`SELECT data FROM antrean_tinjauan WHERE jenis = 'PEMBAYARAN_YATIM'
        AND entitas_jenis = 'yatim_per_jam'`);
    expect(agregat).toHaveLength(1);
    expect(agregat[0]?.["data"]).toMatchObject({ jumlah: 2 });
    expect((await kirim(payload("bukan-uuid", "SUCCEEDED"))).json()).toEqual({ hasil: "DUPLIKAT" });
    // Banjir yatim: tetap satu baris, hitungan naik, contoh dibatasi 20, alert lonjakan sekali.
    for (let i = 0; i < 25; i++) {
      await kirim(payload(`yatim-${String(i)}`, "SUCCEEDED"));
    }
    const [b] = await q(`SELECT data FROM antrean_tinjauan WHERE entitas_jenis = 'yatim_per_jam'`);
    const data = b?.["data"] as { jumlah: number; contoh: unknown[] };
    expect(data.jumlah).toBe(27);
    expect(data.contoh).toHaveLength(20);
    expect(peristiwa.filter((p) => p.kode === "YATIM_MELONJAK" && p.alert === true)).toHaveLength(
      1,
    );
  });

  it("payload PAID dengan payment_request_id beda dari xendit_ref DB → tinjauan agregat + alert; GET tetap ref DB", async () => {
    const t = await fx.buatTagihan();
    const { pid, ref } = await bayarMenunggu(t);
    mock.bayar(pid);
    const refLain = "pr-0193a1b2-c3d4-7e5f-8a9b-0000000000dd";
    expect((await kirim(payload(pid, "SUCCEEDED", { ref: refLain }))).json()).toEqual({
      hasil: "DIPROSES",
    });
    const tj = await q(`SELECT data FROM antrean_tinjauan WHERE entitas_jenis = 'ref_beda_per_jam'
      AND data->>'pembayaranId' = '${pid}'`);
    expect(tj).toHaveLength(1);
    expect(tj[0]?.["data"]).toMatchObject({
      pembayaranId: pid,
      refDb: ref,
      jumlah: 1,
      refs: [refLain],
    });
    expect(peristiwa.some((p) => p.jenis === "REF_BEDA" && p.pembayaranId === pid && p.alert)).toBe(
      true,
    );
    expect(mock.permintaan.some((x) => x.url.includes(refLain))).toBe(false);
  });

  it("N1: pembayaran LUNAS + payload PAID dari tagihan lain → tinjauan + alert, tanpa kredit, status tetap; 20 payload palsu = 1 baris", async () => {
    const t = await fx.buatTagihan();
    const { pid } = await bayarMenunggu(t);
    mock.bayar(pid);
    expect((await kirim(payload(pid, "SUCCEEDED"))).json()).toEqual({ hasil: "DIPROSES" });
    const alertSebelum = peristiwa.filter((p) => p.jenis === "REF_BEDA" && p.alert).length;
    const getSebelum = mock.permintaan.length;
    for (let i = 0; i < 20; i++) {
      const r = await kirim(
        payload(pid, "SUCCEEDED", {
          ref: `pr-0193a1b2-c3d4-7e5f-8a9b-0000000001${String(i).padStart(2, "0")}`,
        }),
      );
      expect(r.json()).toEqual({ hasil: "DUPLIKAT" });
    }
    expect(mock.permintaan.length).toBe(getSebelum);
    const tj = await q(`SELECT data FROM antrean_tinjauan WHERE entitas_jenis = 'ref_beda_per_jam'
      AND data->>'pembayaranId' = '${pid}'`);
    expect(tj).toHaveLength(1);
    const data = tj[0]?.["data"] as { jumlah: number; refs: unknown[] };
    expect(data.jumlah).toBe(20);
    expect(data.refs).toHaveLength(20);
    expect(peristiwa.filter((p) => p.jenis === "REF_BEDA" && p.alert).length).toBe(
      alertSebelum + 1,
    );
    expect(await ledger(pid)).toHaveLength(0);
    expect(await status(pid)).toMatchObject({ p: "LUNAS", i: "LUNAS" });
  });

  it("webhook-id dipakai ulang untuk status lain (EXPIRED → PAID) → bukan DUPLIKAT, tetap GET", async () => {
    const t = await fx.buatTagihan();
    const { pid } = await bayarMenunggu(t);
    mock.kedaluwarsakan(pid);
    expect((await kirim(payload(pid, "EXPIRED"), { id: "wh-pakai-ulang" })).json()).toEqual({
      hasil: "DIPROSES",
    });
    aturStatusMock(pid, "ACCEPTING_PAYMENTS");
    mock.bayar(pid);
    const getSebelum = mock.permintaan.length;
    expect((await kirim(payload(pid, "SUCCEEDED"), { id: "wh-pakai-ulang" })).json()).toEqual({
      hasil: "TERLAMBAT",
    });
    expect(mock.permintaan.length).toBeGreaterThan(getSebelum);
    expect(await ledger(pid)).toHaveLength(1);
  });

  it("20 replay webhook yang sudah diproses → 0 GET tambahan (L1)", async () => {
    const t = await fx.buatTagihan();
    const { pid } = await bayarMenunggu(t);
    mock.bayar(pid);
    expect((await kirim(payload(pid, "SUCCEEDED"), { id: "wh-l1" })).json()).toEqual({
      hasil: "DIPROSES",
    });
    const getSebelum = mock.permintaan.length;
    for (let i = 0; i < 20; i++) {
      // Separuh event id sama (tercatat), separuh event id baru (status DB sudah final = payload).
      const id = i % 2 === 0 ? "wh-l1" : `wh-l1-${String(i)}`;
      const r = await kirim(payload(pid, "SUCCEEDED"), { id });
      expect(r.json()).toEqual({ hasil: "DUPLIKAT" });
    }
    expect(mock.permintaan.length).toBe(getSebelum);
  });

  it("banjir token salah dari satu IP tidak membuat webhook bertoken benar kena 429 (M2)", async () => {
    const appBatas = buatApp({
      logger: false,
      webhookXendit: {
        layanan,
        periksaToken: buatPemeriksaTokenCallback(TOKEN),
        batasTokenSalahPerMenitPerIp: 5,
        batasTokenBenarPerMenitPerIp: 1000,
      },
    });
    const kirimKe = (token: string, body: string) =>
      appBatas.inject({
        method: "POST",
        url: "/api/webhook/xendit",
        headers: { "content-type": "application/json", "x-callback-token": token },
        payload: body,
      });
    const t = await fx.buatTagihan();
    const { pid } = await bayarMenunggu(t);
    mock.bayar(pid);
    const kode: number[] = [];
    for (let i = 0; i < 20; i++) kode.push((await kirimKe("salah", "{}")).statusCode);
    expect(kode.slice(0, 5)).toEqual([401, 401, 401, 401, 401]);
    expect(kode.slice(5).every((k) => k === 429)).toBe(true);
    const ok = await kirimKe(TOKEN, payload(pid, "SUCCEEDED"));
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ hasil: "DIPROSES" });
    await appBatas.close();
  });

  it("GET timeout/5xx → 503 tanpa efek; ulang berikutnya diproses (TC-PAY-14)", async () => {
    const t = await fx.buatTagihan();
    const { pid } = await bayarMenunggu(t);
    mock.bayar(pid);
    mock.ganggu("ambil", { status: 500, kali: 1 });
    expect((await kirim(payload(pid, "SUCCEEDED"), { id: "wh-5xx" })).statusCode).toBe(503);
    expect((await status(pid))["p"]).toBe("MENUNGGU");
    expect(
      await jumlah(`SELECT count(*) AS n FROM webhook_event WHERE pembayaran_id = '${pid}'`),
    ).toBe(0);
    // M1: GET gagal → job cek durable sudah di-commit sebelum 503.
    const [ob] = await q(`SELECT jenis, status FROM outbox WHERE kunci_idempotensi = 'cek:${pid}'`);
    expect(ob).toMatchObject({ jenis: "CEK_PEMBAYARAN", status: "MENUNGGU" });
    // Juga untuk payload non-PAID (timeout).
    const t2 = await fx.buatTagihan();
    const b2 = await bayarMenunggu(t2);
    mock.ganggu("ambil", { tundaMs: 600, kali: 1 });
    expect((await kirim(payload(b2.pid, "EXPIRED"))).statusCode).toBe(503);
    expect(
      await jumlah(`SELECT count(*) AS n FROM outbox WHERE kunci_idempotensi = 'cek:${b2.pid}'`),
    ).toBe(1);
    mock.bersihkanGangguan();
    expect((await kirim(payload(pid, "SUCCEEDED"), { id: "wh-5xx" })).json()).toEqual({
      hasil: "DIPROSES",
    });
  });

  it("xendit_ref NULL (buat sempat timeout) → GET memakai external_id dari DB (TC-PAY-26)", async () => {
    const t = await fx.buatTagihan();
    const { pid } = await bayarMenunggu(t, { tanpaRef: true });
    mock.bayar(pid);
    expect((await kirim(payload(pid, "SUCCEEDED"))).json()).toEqual({ hasil: "DIPROSES" });
    expect(
      mock.permintaan.some((x) => x.rute === "cari" && x.url.includes(`reference_id=${pid}`)),
    ).toBe(true);
  });

  it("akun pembayar DIBEKUKAN saat bayar terlambat → tanpa ledger, DANA_DITAHAN + tinjauan (FP-13)", async () => {
    const t = await fx.buatTagihan({ menitLalu: 90 });
    const { pid } = await bayarMenunggu(t);
    await q(
      `UPDATE akun SET status = 'DIBEKUKAN', dibekukan_alasan = 'uji' WHERE id = '${t.akunId}'`,
    );
    mock.bayar(pid);
    expect((await kirim(payload(pid, "SUCCEEDED"))).json()).toEqual({ hasil: "TERLAMBAT" });
    expect((await status(pid))["p"]).toBe("LUNAS_TERLAMBAT");
    expect(await ledger(pid)).toHaveLength(0);
    const [tj] = await q(`SELECT jenis FROM antrean_tinjauan WHERE entitas_id = '${pid}'`);
    expect(tj?.["jenis"]).toBe("DANA_DITAHAN");
  });
});
