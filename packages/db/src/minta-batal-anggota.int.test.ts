// Tes integrasi T-067 (AG-09, F-21 langkah 4) terhadap PostgreSQL NYATA:
// - grup HARGA_TERKUNCI dipindah slot lewat batal slot F-21 (repo admin sungguhan) → anggota minta batal:
//   REFUND dana peserta tersisa ke saldo pembayar dengan kunci `refund:{peserta}:SLOT_BATAL:{slot_batal}`,
//   peserta DIREFUND, reservasi DILEPAS, tidak dipicking / dibuatkan paket, stok lokal tidak ikut dikurangi.
// - dana tersisa memperhitungkan kredit sebelumnya (SELISIH_HARGA); pagar ledger per peserta (satu SLOT_BATAL
//   per peserta, Σ ≤ dana) dan guard DB 0028.
// - halangan: tidak dipindah, lewat batas, sudah diproses, akun lain.
// - konkurensi: ketuk ganda paralel ×6 → satu efek; semua anggota paralel → grup BATAL + picking berhenti;
//   balapan dengan tutup slot (cut-off), picking diterima, dan batal slot F-21 berikutnya → tanpa deadlock,
//   hasil konsisten.
// Jalan bila DATABASE_URL_TEST diisi. SEMUA DATA FIKTIF (rupiah = data uji, bukan harga/keputusan).
import { randomBytes } from "node:crypto";
import { kunciJobCutoff } from "@nekat/domain";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buatDb, jalankanMigrasi, tutupDb, type Db } from "./koneksi.js";
import { buatRepoAdminGrup } from "./repo/admin-grup.js";
import { buatRepoCutoff } from "./repo/cutoff-grup.js";
import {
  siapkanFixtureGrupAdmin,
  type FixtureGrupAdmin,
  type SpekAnggotaUji,
} from "./repo/fixture-grup-admin.test-util.js";
import { grupTerkunciUji, terimaSemuaPicking } from "./repo/fixture-pengiriman.test-util.js";
import { kredit } from "./repo/ledger-saldo.js";
import { bacaInfoSlotDipindah, mintaBatalAnggota } from "./repo/minta-batal-anggota.js";
import { buatRepoAdminPengiriman } from "./repo/pengiriman.js";
import { jalankanSeed } from "./seed.js";

const URL_ADMIN = process.env["DATABASE_URL_TEST"];
const hex = (n = 4) => randomBytes(n).toString("hex");

async function sqlAdmin(s: string) {
  const a = buatDb(URL_ADMIN ?? "");
  a.$client.on("error", () => undefined);
  try {
    await a.$client.query(s);
  } finally {
    await tutupDb(a);
  }
}

function kodePg(e: unknown): string | null {
  let x: unknown = e;
  for (let i = 0; i < 6 && x instanceof Error; i++) {
    const k = (x as Error & { code?: unknown }).code;
    if (typeof k === "string") return k;
    x = x.cause;
  }
  return null;
}

async function pesanGalat(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    const bagian: string[] = [];
    let x: unknown = e;
    while (x instanceof Error) {
      bagian.push(`${(x as Error & { kode?: string }).kode ?? ""} ${x.message}`);
      x = x.cause;
    }
    return bagian.join(" | ");
  }
  return "TIDAK GAGAL";
}

describe.skipIf(!URL_ADMIN)(
  "T-067 anggota minta batal setelah slot dipindah (PostgreSQL nyata)",
  () => {
    let db: Db;
    let fx: FixtureGrupAdmin;
    const namaDb = `nekat_uji_t067_${hex()}`;
    const CUTOFF = new Date("2030-01-01T00:00:00Z");
    /** Waktu batal slot (sebelum slot tujuan dimulai) dan waktu minta batal (sebelum cut-off slot tujuan). */
    const T_BATAL_SLOT = new Date("2030-01-02T00:00:00Z");
    const T_MINTA = new Date("2030-01-03T00:00:00Z");
    let hariSlot = 20;
    let adminId = "";
    const q = (s: string, p: unknown[] = []) => fx.q(s, p);
    const angka = (s: string, p: unknown[] = []) => fx.angka(s, p);
    const admin = () => buatRepoAdminGrup(db);
    const versiSlot = async (s: string) =>
      String(
        (
          await q(
            `SELECT (extract(epoch from diubah_pada) * 1000000)::bigint::text AS v FROM slot_kirim WHERE id = $1`,
            [s],
          )
        )[0]?.["v"],
      );
    /** Slot tujuan: mulai hari ke-N 09:00 WIB, cut-off hari ke-N 00:00 UTC (07:00 WIB). */
    const slotTujuan = () => {
      const hari = hariSlot++;
      const cutOff = new Date(Date.UTC(2030, 0, 1 + hari, 0, 0, 0));
      return fx.buatSlot({ hari, cutOff });
    };
    const batalSlot = async (asal: string, tujuan: string, sekarang = T_BATAL_SLOT) =>
      admin().batalkanSlot({
        slotId: asal,
        slotTujuanId: tujuan,
        versiSebelum: await versiSlot(asal),
        abaikanKapasitas: false,
        log: { adminId, izinKode: "slot.batalkan", ipHmac: null, alasan: "armada uji rusak" },
        sekarang,
      });
    const SPEK: SpekAnggotaUji[] = [
      { admin: 300, ongkir: 400 },
      { admin: 300, ongkir: 400 },
      { admin: 300, ongkir: 400 },
    ];
    /** Grup HARGA_TERKUNCI di slot asal (outbox picking MENUNGGU), lalu slot asal dibatalkan → pindah. */
    async function grupDipindah(spek = SPEK) {
      const asal = await fx.buatSlot({ hari: hariSlot++ });
      const tujuan = await slotTujuan();
      const g = await grupTerkunciUji(fx, asal, spek);
      const h = await batalSlot(asal, tujuan);
      expect(h.dipindah).toEqual([g.grupId]);
      return { ...g, asal, tujuan };
    }
    const minta = (akunId: string, pesertaId: string, sekarang = T_MINTA) =>
      mintaBatalAnggota(db, { akunId, pesertaId, sekarang });
    const statusPeserta = async (p: string) =>
      String((await q(`SELECT status FROM peserta_grup WHERE id = $1`, [p]))[0]?.["status"]);
    const ledgerPeserta = (p: string) =>
      q(
        `SELECT kunci_idempotensi, jumlah_rp::bigint AS jumlah, akun_id FROM ledger_saldo
        WHERE referensi_id = $1 AND jenis = 'REFUND' ORDER BY id`,
        [p],
      );

    beforeAll(async () => {
      await sqlAdmin(`CREATE DATABASE ${namaDb}`);
      const u = new URL(URL_ADMIN ?? "");
      u.pathname = `/${namaDb}`;
      db = buatDb(u.toString());
      await jalankanMigrasi(db);
      await jalankanSeed(db);
      fx = await siapkanFixtureGrupAdmin(db, { cutOff: CUTOFF, awalan: hex(3) });
      adminId = String(
        (
          await q(`INSERT INTO admin (nama, nomor_hp_e164) VALUES ('Admin Uji', $1) RETURNING id`, [
            "+6281299990067",
          ])
        )[0]?.["id"],
      );
    });

    afterAll(async () => {
      await tutupDb(db);
      await sqlAdmin(`DROP DATABASE IF EXISTS ${namaDb} WITH (FORCE)`);
    });

    it("batal slot F-21 mencatat pindah_slot_grup (dasar minta batal); append-only", async () => {
      const g = await grupDipindah();
      const r = await q(
        `SELECT slot_asal_id, slot_tujuan_id FROM pindah_slot_grup WHERE grup_id = $1`,
        [g.grupId],
      );
      expect(r).toEqual([{ slot_asal_id: g.asal, slot_tujuan_id: g.tujuan }]);
      expect(
        await pesanGalat(q(`DELETE FROM pindah_slot_grup WHERE grup_id = $1`, [g.grupId])),
      ).toMatch(/append/i);
      // Guard DB: catatan pindah palsu (slot asal tidak DIBATALKAN) ditolak.
      const lain = await fx.buatSlot({ hari: hariSlot++ });
      expect(
        await pesanGalat(
          q(
            `INSERT INTO pindah_slot_grup (grup_id, slot_asal_id, slot_tujuan_id) VALUES ($1, $2, $3)`,
            [g.grupId, lain, g.tujuan],
          ),
        ),
      ).toMatch(/pindah_slot_grup/);
    });

    it("anggota minta batal → REFUND dana penuh ke saldo pembayar, DIREFUND, reservasi dilepas; ulang = sama", async () => {
      const g = await grupDipindah();
      const b = g.anggota[1];
      if (!b) throw new Error("fixture");
      const saldoAwal = await fx.saldo(b.akunId);

      // Info halaman pesanan sebelum batal: bisa, dana = total tagihan peserta.
      const info = await bacaInfoSlotDipindah(db, {
        akunId: b.akunId,
        pesertaId: b.pesertaId,
        statusPeserta: "TERKUNCI",
        grupId: g.grupId,
        sekarang: T_MINTA,
      });
      expect(info).toMatchObject({
        halangan: null,
        danaRp: b.totalRp,
        sayaPembayar: true,
        dibatalkan: null,
      });

      const h = await minta(b.akunId, b.pesertaId);
      expect(h).toMatchObject({
        ok: true,
        duplikat: false,
        jumlahRp: b.totalRp,
        keSaldoPembayarLain: false,
        grupBatal: false,
      });
      expect(await fx.saldo(b.akunId)).toBe(saldoAwal + b.totalRp);
      expect(await ledgerPeserta(b.pesertaId)).toEqual([
        {
          kunci_idempotensi: `refund:${b.pesertaId}:SLOT_BATAL:${g.asal}`,
          jumlah: String(b.totalRp),
          akun_id: b.akunId,
        },
      ]);
      expect(await statusPeserta(b.pesertaId)).toBe("DIREFUND");
      expect(
        await angka(
          `SELECT count(*)::int AS v FROM reservasi_stok r JOIN baris_invoice x ON x.id = r.baris_invoice_id
          WHERE x.peserta_id = $1 AND r.status <> 'DILEPAS'`,
          [b.pesertaId],
        ),
      ).toBe(0);
      // Sisa grup tetap jalan walau < 3 (ongkir-slot §5.4 langkah 4).
      expect((await fx.statusGrup(g.grupId)).status).toBe("HARGA_TERKUNCI");
      const audit = await q(
        `SELECT aktor, data FROM log_audit WHERE jenis = 'ANGGOTA_MINTA_BATAL' AND ref_id = $1`,
        [g.grupId],
      );
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({ aktor: "PENGGUNA", data: { jumlahRp: b.totalRp } });

      // Ketuk ulang: hasil sama, tanpa efek.
      const ulang = await minta(b.akunId, b.pesertaId);
      expect(ulang).toMatchObject({ ok: true, duplikat: true, jumlahRp: b.totalRp });
      expect(await fx.saldo(b.akunId)).toBe(saldoAwal + b.totalRp);
      expect(await ledgerPeserta(b.pesertaId)).toHaveLength(1);

      // Info sesudah batal + panel admin.
      expect(
        await bacaInfoSlotDipindah(db, {
          akunId: b.akunId,
          pesertaId: b.pesertaId,
          statusPeserta: "DIREFUND",
          grupId: g.grupId,
          sekarang: T_MINTA,
        }),
      ).toMatchObject({ dibatalkan: { jumlahRp: b.totalRp } });
      const detail = await admin().detailGrup(g.grupId, { pii: false });
      expect(detail?.batalAnggota).toEqual([
        expect.objectContaining({
          peserta: "Anggota 2",
          penerimaDana: "Anggota 2",
          jumlahRp: b.totalRp,
        }),
      ]);

      // Daftar picking admin tidak memuat baris anggota yang batal; picking diterima → paket hanya 2 anggota,
      // stok lokal hanya dikurangi unit 2 anggota (reservasi peserta batal DILEPAS).
      const pengiriman = buatRepoAdminPengiriman(db);
      const ds = await pengiriman.detailSlot(g.tujuan);
      const rincian = (ds?.daftarPicking ?? []).flatMap((x) => x.rincian);
      expect(rincian.reduce((s, x) => s + x.qty, 0)).toBe(2);
      const stokAwal = await angka(`SELECT tersedia AS v FROM stok_lokasi WHERE sku_id = $1`, [
        g.sku,
      ]);
      await terimaSemuaPicking(db);
      expect((await fx.statusGrup(g.grupId)).status).toBe("DIPROSES");
      const paket = await q(`SELECT peserta_id FROM paket WHERE grup_id = $1 ORDER BY peserta_id`, [
        g.grupId,
      ]);
      expect(paket.map((p) => p["peserta_id"])).not.toContain(b.pesertaId);
      expect(paket).toHaveLength(2);
      expect(await angka(`SELECT tersedia AS v FROM stok_lokasi WHERE sku_id = $1`, [g.sku])).toBe(
        stokAwal - 2,
      );
      // Setelah diproses: anggota lain tidak bisa batal lagi.
      const c = g.anggota[2];
      if (!c) throw new Error("fixture");
      expect(await minta(c.akunId, c.pesertaId)).toEqual({ ok: false, kode: "SUDAH_DIPROSES" });
    });

    it("dana tersisa = Σ baris − kredit sebelumnya; pagar ledger per peserta & guard DB", async () => {
      const g = await grupDipindah();
      const b = g.anggota[0];
      const c = g.anggota[1];
      if (!b?.invoiceId || !c?.invoiceId) throw new Error("fixture");
      // Kredit sebelumnya untuk peserta B (mis. selisih harga cut-off).
      await db.transaction((tx) =>
        kredit(tx, {
          akunId: b.akunId,
          jumlahRp: 250,
          sumber: {
            jenis: "SELISIH_HARGA",
            invoiceId: b.invoiceId ?? "",
            grupId: g.grupId,
            pesertaId: b.pesertaId,
          },
        }),
      );
      // Pagar ledger langsung (di luar repo): melebihi dana peserta → ditolak.
      expect(
        await pesanGalat(
          db.transaction((tx) =>
            kredit(tx, {
              akunId: b.akunId,
              jumlahRp: b.totalRp - 250 + 1,
              sumber: {
                jenis: "REFUND",
                alasan: "SLOT_BATAL",
                invoiceId: b.invoiceId ?? "",
                pesertaId: b.pesertaId,
                slotId: g.asal,
              },
            }),
          ),
        ),
      ).toMatch(/MELEBIHI_DIBAYAR/);

      const h = await minta(b.akunId, b.pesertaId);
      expect(h).toMatchObject({ ok: true, jumlahRp: b.totalRp - 250 });
      // SLOT_BATAL kedua untuk peserta yang sama (slot lain) → ditolak pagar.
      expect(
        await pesanGalat(
          db.transaction((tx) =>
            kredit(tx, {
              akunId: b.akunId,
              jumlahRp: 1,
              sumber: {
                jenis: "REFUND",
                alasan: "SLOT_BATAL",
                invoiceId: b.invoiceId ?? "",
                pesertaId: b.pesertaId,
                slotId: g.tujuan,
              },
            }),
          ),
        ),
      ).toMatch(/MELEBIHI_DIBAYAR/);
      // Guard DB: catatan batal tanpa jalur repo (ledger tidak cocok / peserta bukan TERKUNCI) ditolak.
      expect(
        await pesanGalat(
          q(
            `INSERT INTO batal_peserta_slot (peserta_id, grup_id, akun_id, slot_batal_id, slot_tujuan_id, invoice_id,
                                           pembayar_akun_id, jumlah_rp, ledger_id)
           VALUES ($1, $2, $3, $4, $5, $6, $3, 0, NULL)`,
            [c.pesertaId, g.grupId, b.akunId, g.asal, g.tujuan, c.invoiceId],
          ),
        ),
      ).toMatch(/batal_peserta_slot/);
      expect(
        await pesanGalat(
          q(`UPDATE peserta_grup SET status = 'DIREFUND' WHERE id = $1`, [c.pesertaId]),
        ),
      ).toMatch(/peserta_batal_slot/);
      expect(
        await pesanGalat(
          q(`UPDATE batal_peserta_slot SET jumlah_rp = 0 WHERE peserta_id = $1`, [b.pesertaId]),
        ),
      ).toMatch(/append/i);
    });

    it("halangan: tidak dipindah, lewat batas cut-off slot baru, akun lain, tagihan tidak lunas", async () => {
      // Grup tidak pernah dipindah.
      const slot = await fx.buatSlot({ hari: hariSlot++ });
      const tetap = await grupTerkunciUji(fx, slot, SPEK);
      const a0 = tetap.anggota[0];
      if (!a0) throw new Error("fixture");
      expect(await minta(a0.akunId, a0.pesertaId)).toEqual({
        ok: false,
        kode: "TIDAK_DIPINDAH_SLOT",
      });

      const g = await grupDipindah();
      const b = g.anggota[0];
      const c = g.anggota[1];
      if (!b || !c) throw new Error("fixture");
      const cutOff = new Date(
        String(
          (await q(`SELECT cut_off_pada FROM slot_kirim WHERE id = $1`, [g.tujuan]))[0]?.[
            "cut_off_pada"
          ],
        ),
      );
      expect(await minta(b.akunId, b.pesertaId, cutOff)).toEqual({
        ok: false,
        kode: "LEWAT_BATAS",
      });
      // Akun lain (bukan pemilik peserta) dan id tak dikenal → TIDAK_DITEMUKAN yang sama.
      expect(await minta(c.akunId, b.pesertaId)).toEqual({ ok: false, kode: "TIDAK_DITEMUKAN" });
      expect(await minta(b.akunId, "00000000-0000-7000-8000-000000000000")).toEqual({
        ok: false,
        kode: "TIDAK_DITEMUKAN",
      });
      // Tidak ada efek.
      expect(await ledgerPeserta(b.pesertaId)).toHaveLength(0);
      expect(await statusPeserta(b.pesertaId)).toBe("TERKUNCI");

      // Peserta yang dikeluarkan (tagihan kedaluwarsa) di grup yang dipindah → tidak bisa.
      const g2 = await grupDipindah([...SPEK, { status: "DIKELUARKAN" }]);
      const d = g2.anggota[3];
      if (!d) throw new Error("fixture");
      expect(await minta(d.akunId, d.pesertaId)).toEqual({
        ok: false,
        kode: "PESERTA_TIDAK_TERKUNCI",
      });
    });

    it("ketuk ganda paralel ×6 → tepat satu REFUND, semua permintaan mendapat hasil yang sama", async () => {
      const g = await grupDipindah();
      const b = g.anggota[2];
      if (!b) throw new Error("fixture");
      const saldoAwal = await fx.saldo(b.akunId);
      const hasil = await Promise.all(
        Array.from({ length: 6 }, () => minta(b.akunId, b.pesertaId)),
      );
      for (const h of hasil) expect(h).toMatchObject({ ok: true, jumlahRp: b.totalRp });
      expect(hasil.filter((h) => h.ok && !h.duplikat)).toHaveLength(1);
      expect(await ledgerPeserta(b.pesertaId)).toHaveLength(1);
      expect(await fx.saldo(b.akunId)).toBe(saldoAwal + b.totalRp);
      expect(
        await angka(`SELECT count(*)::int AS v FROM batal_peserta_slot WHERE peserta_id = $1`, [
          b.pesertaId,
        ]),
      ).toBe(1);
    });

    it("semua anggota minta batal paralel → grup BATAL, picking belum terkirim KEDALUWARSA, tanpa paket", async () => {
      const g = await grupDipindah();
      const hasil = await Promise.all(g.anggota.map((a) => minta(a.akunId, a.pesertaId)));
      for (const h of hasil) expect(h.ok).toBe(true);
      expect(hasil.filter((h) => h.ok && h.grupBatal)).toHaveLength(1);
      expect(await fx.statusGrup(g.grupId)).toMatchObject({
        status: "BATAL",
        alasan: "SEMUA_ANGGOTA_MINTA_BATAL",
      });
      expect(
        String(
          (
            await q(`SELECT status FROM outbox WHERE kunci_idempotensi = $1`, [g.kunciPicking])
          )[0]?.["status"],
        ),
      ).toBe("KEDALUWARSA");
      const total = g.anggota.reduce((s, a) => s + a.totalRp, 0);
      expect(
        await angka(
          `SELECT COALESCE(SUM(jumlah_rp), 0)::bigint AS v FROM ledger_saldo l JOIN invoice i ON i.id = l.invoice_id
          WHERE i.grup_id = $1 AND l.kunci_idempotensi LIKE 'refund:%:SLOT_BATAL:%'`,
          [g.grupId],
        ),
      ).toBe(total);
      await terimaSemuaPicking(db);
      expect(
        await angka(`SELECT count(*)::int AS v FROM paket WHERE grup_id = $1`, [g.grupId]),
      ).toBe(0);
    });

    it("balapan dengan tutup slot (cut-off) slot baru → tanpa deadlock; batal hanya bila lebih dulu", async () => {
      const repoCutoff = buatRepoCutoff(db);
      for (let i = 0; i < 4; i++) {
        const g = await grupDipindah();
        const b = g.anggota[0];
        if (!b) throw new Error("fixture");
        const kunci = kunciJobCutoff(g.tujuan);
        const pemegang = `uji-${hex()}`;
        const cutOff = new Date(
          String(
            (await q(`SELECT cut_off_pada FROM slot_kirim WHERE id = $1`, [g.tujuan]))[0]?.[
              "cut_off_pada"
            ],
          ),
        );
        await repoCutoff.ambilLease(kunci, pemegang, cutOff, 60_000);
        const [h, tutup] = await Promise.all([
          minta(b.akunId, b.pesertaId),
          repoCutoff.tutupSlot(g.tujuan, kunci, pemegang, cutOff),
        ]);
        expect(tutup).toBe(true);
        const status = await statusPeserta(b.pesertaId);
        if (h.ok) {
          expect(status).toBe("DIREFUND");
          expect(await ledgerPeserta(b.pesertaId)).toHaveLength(1);
        } else {
          expect(h.kode).toBe("LEWAT_BATAS");
          expect(status).toBe("TERKUNCI");
          expect(await ledgerPeserta(b.pesertaId)).toHaveLength(0);
        }
      }
    });

    it("balapan dengan picking diterima & batal slot F-21 berikutnya → tanpa 40P01, uang & paket konsisten", async () => {
      for (let i = 0; i < 4; i++) {
        const g = await grupDipindah();
        const b = g.anggota[1];
        const c = g.anggota[2];
        if (!b || !c) throw new Error("fixture");
        const tujuan2 = await slotTujuan();
        const hasil = await Promise.allSettled([
          minta(b.akunId, b.pesertaId),
          terimaSemuaPicking(db),
          batalSlot(g.tujuan, tujuan2),
          minta(c.akunId, c.pesertaId),
        ]);
        for (const r of hasil) {
          if (r.status === "rejected") {
            // Batal slot boleh ditolak (grup sudah DIPROSES = AG-08 halangan); deadlock tidak boleh.
            expect(kodePg(r.reason)).not.toBe("40P01");
            expect(String((r.reason as { kode?: string }).kode)).toMatch(/DITOLAK|KONFLIK/);
          }
        }
        const status = (await fx.statusGrup(g.grupId)).status;
        for (const a of [b, c]) {
          const st = await statusPeserta(a.pesertaId);
          const led = await ledgerPeserta(a.pesertaId);
          const pk = await angka(`SELECT count(*)::int AS v FROM paket WHERE peserta_id = $1`, [
            a.pesertaId,
          ]);
          if (st === "DIREFUND") {
            // Batal lebih dulu: tepat satu refund penuh, tanpa paket.
            expect(led).toHaveLength(1);
            expect(Number(led[0]?.["jumlah"])).toBe(a.totalRp);
            expect(pk).toBe(0);
          } else {
            expect(led).toHaveLength(0);
            if (status === "DIPROSES") expect(pk).toBe(1);
          }
        }
      }
    });
  },
);
