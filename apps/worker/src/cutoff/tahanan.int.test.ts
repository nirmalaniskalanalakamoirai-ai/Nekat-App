// Tes integrasi T-039 terhadap PostgreSQL NYATA: jalan keluar grup DITAHAN (G7 lepas tahanan lewat worker,
// G8 batal admin, J-10 batas tahan F-13), batal slot F-21, tindakan paralel → efek sekali, refund tidak
// melebihi dana, dan deadlock batal slot vs cut-off / gabung. Data luar (InventorySource, engine harga)
// diganti port palsu. Jalan bila DATABASE_URL_TEST diisi. SEMUA ANGKA FIKTIF.
import { randomBytes } from "node:crypto";
import {
  ajukanLepasTahan,
  batalkanGrupDitahanAdmin,
  buatDb,
  buatRepoAdminGrup,
  buatRepoBatasTahan,
  buatRepoCutoff,
  buatRepoGrup,
  buatRepoLepasTahan,
  buatRepoOutboxWa,
  GalatRepoAdmin,
  jalankanMigrasi,
  jalankanSeed,
  kredit,
  tutupDb,
  type Db,
  type KonteksLog,
  type RepoAdminGrup,
} from "@nekat/db";
import {
  kirimBatchWa,
  type HargaCutoffSatuan,
  type HasilKirimWa,
  type PesanTemplate,
  type PortHargaCutoff,
  type RepoCutoff,
  type WhatsAppGateway,
} from "@nekat/domain";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  siapkanFixtureGrupAdmin,
  type FixtureGrupAdmin,
} from "../../../../packages/db/src/repo/fixture-grup-admin.test-util.js";
import { selaraskanModalUji } from "./fixture-skenario.test-util.js";
import { buatPortStokCutoff, jalankanCutoff, type OpsiCutoff } from "./job.js";
import { jalankanBatasTahan, jalankanLepasTahan, type OpsiLepasTahan } from "./tahanan.js";

const URL_ADMIN = process.env["DATABASE_URL_TEST"];
const hex = (n = 4) => randomBytes(n).toString("hex");
const tidur = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function sqlAdmin(s: string, params: unknown[] = []) {
  const admin = buatDb(URL_ADMIN ?? "");
  admin.$client.on("error", () => undefined);
  try {
    return (await admin.$client.query<Record<string, unknown>>(s, params)).rows;
  } finally {
    await admin.$client.end();
  }
}

/** Kode galat PG di rantai cause (drizzle membungkus galat pg). */
function kodePg(e: unknown): string | null {
  let x: unknown = e;
  for (let i = 0; i < 5 && x instanceof Error; i++) {
    const k = (x as Error & { code?: unknown }).code;
    if (typeof k === "string") return k;
    x = x.cause;
  }
  return null;
}

describe.skipIf(!URL_ADMIN)("T-039 jalan keluar DITAHAN & batal slot (PostgreSQL nyata)", () => {
  let db: Db;
  let repoCutoff: RepoCutoff;
  let admin: RepoAdminGrup;
  let fx: FixtureGrupAdmin;
  const namaDb = `nekat_uji_t039_${hex()}`;
  const CUTOFF = new Date("2030-01-01T00:00:00Z");
  let jam = 0;
  /** Jam uji (bergeser per panggilan, < batas tahan slot hari ke-2 09:00 WIB). */
  const waktuUji = () => {
    jam++;
    return new Date(CUTOFF.getTime() + jam * 60_000);
  };
  let adminId = "";
  /** Grup DITAHAN yang dananya sudah sebagian kembali (dipakai lagi di tes J-10). */
  let grupTidakKonsisten = "";
  let adminLain = "";
  const log = (alasan = "uji tindakan admin"): KonteksLog & { alasan: string } => ({
    adminId,
    izinKode: "grup.batalkan",
    ipHmac: null,
    alasan,
  });

  let hargaUji: HargaCutoffSatuan = { modalRp: 500, hargaPerLevel: { MITRA_GROSIR: 1_000 } };
  // T-054: modal yang dilaporkan port juga ada di DB (repo membacanya ulang di dalam kunci).
  const portHarga: PortHargaCutoff = async ({ satuanJualIds }) => {
    const h = hargaUji;
    await selaraskanModalUji(db, satuanJualIds, h.modalRp);
    return { harga: new Map(satuanJualIds.map((s) => [s, h])), ppnFaktor: null };
  };
  const portStok = (sekarang: Date) =>
    buatPortStokCutoff({
      inventory: {
        konfirmasiStok: (r) =>
          Promise.resolve({
            grupId: r.grupId,
            skuId: r.skuId,
            qtyTersedia: 1_000_000,
            dataPada: sekarang.toISOString(),
          }),
      },
      repo: repoCutoff,
      maksUmurDataMenit: 15,
      // Konfirmasi tiruan (bukan LocalInventory) → jalur CO-06 biasa.
      sumberStok: "gudang",
      tidur: () => Promise.resolve(),
    });
  const opsiCutoff = (sekarang: Date): OpsiCutoff => ({
    repo: repoCutoff,
    stok: portStok(sekarang),
    harga: portHarga,
    pemegang: `uji-${hex()}`,
    sekarang: () => sekarang,
  });
  const opsiLepas = (sekarang: Date): OpsiLepasTahan => ({
    repo: buatRepoLepasTahan(db),
    stok: portStok(sekarang),
    harga: portHarga,
    sekarang: () => sekarang,
  });

  const jumlah = (s: string, p: unknown[] = []) => fx.angka(s, p);
  const ledgerGrup = (g: string) =>
    jumlah(
      `SELECT COALESCE(SUM(l.jumlah_rp), 0)::bigint AS v FROM ledger_saldo l
         JOIN invoice i ON i.id = l.invoice_id WHERE i.grup_id = $1`,
      [g],
    );
  const versiGrup = async (g: string) =>
    String(
      (
        await fx.q(
          `SELECT (extract(epoch from diubah_pada) * 1000000)::bigint::text AS v FROM grup WHERE id = $1`,
          [g],
        )
      )[0]?.["v"],
    );
  const versiSlot = async (s: string) =>
    String(
      (
        await fx.q(
          `SELECT (extract(epoch from diubah_pada) * 1000000)::bigint::text AS v FROM slot_kirim WHERE id = $1`,
          [s],
        )
      )[0]?.["v"],
    );

  /** Grup DITAHAN DI_BAWAH_MODAL lewat cut-off NYATA (modal cut-off > harga dibayar). */
  async function grupDitahan(spek = [{ admin: 300, ongkir: 400 }, {}, {}]) {
    const slot = await fx.buatSlot();
    const g = await fx.buatGrup(slot, spek);
    hargaUji = { modalRp: 5_000, hargaPerLevel: { MITRA_GROSIR: 1_000 } };
    await jalankanCutoff(opsiCutoff(waktuUji()));
    hargaUji = { modalRp: 500, hargaPerLevel: { MITRA_GROSIR: 1_000 } };
    expect(await fx.statusGrup(g.grupId)).toMatchObject({
      status: "DITAHAN",
      alasan: "DI_BAWAH_MODAL",
    });
    return { slot, ...g };
  }

  beforeAll(async () => {
    await sqlAdmin(`CREATE DATABASE ${namaDb}`);
    const u = new URL(URL_ADMIN ?? "");
    u.pathname = `/${namaDb}`;
    db = buatDb(u.toString());
    await jalankanMigrasi(db);
    await jalankanSeed(db);
    repoCutoff = buatRepoCutoff(db);
    admin = buatRepoAdminGrup(db);
    fx = await siapkanFixtureGrupAdmin(db, { cutOff: CUTOFF, awalan: hex(3) });
    const buatAdmin = async (hp: string) =>
      String(
        (
          await fx.q(
            `INSERT INTO admin (nama, nomor_hp_e164) VALUES ('Admin Uji', $1) RETURNING id`,
            [hp],
          )
        )[0]?.["id"],
      );
    adminId = await buatAdmin("+6281299990001");
    adminLain = await buatAdmin("+6281299990002");
  });

  afterAll(async () => {
    await tutupDb(db);
    for (let i = 0; i < 100; i++) {
      const r = await sqlAdmin(
        `SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = $1`,
        [namaDb],
      );
      if (Number(r[0]?.["n"] ?? 0) === 0) break;
      await tidur(20);
    }
    await sqlAdmin(`DROP DATABASE IF EXISTS ${namaDb} WITH (FORCE)`);
  });

  // ---------------------------------------------------------------------------------------------
  // G8
  // ---------------------------------------------------------------------------------------------

  it("TC-GO-28: G8 batal admin: refund penuh (barang + biaya admin + ongkir) ke pembayar, tinjauan & log tercatat", async () => {
    const { grupId, anggota } = await grupDitahan();
    const [a, b, c] = anggota;
    if (!a || !b || !c) throw new Error("fixture");
    const h = await batalkanGrupDitahanAdmin(db, grupId, await versiGrup(grupId), log());
    expect(h).toEqual({ refundRp: 1_000 + 300 + 400 + 1_000 + 1_000, danaDitahan: 0 });
    expect(await fx.statusGrup(grupId)).toMatchObject({
      status: "BATAL",
      alasan: "DIBATALKAN_ADMIN",
    });
    expect(await fx.saldo(a.akunId)).toBe(1_700);
    expect(await fx.saldo(b.akunId)).toBe(1_000);
    expect(
      await jumlah(
        `SELECT count(*)::int AS v FROM peserta_grup WHERE grup_id = $1 AND status = 'DIREFUND'`,
        [grupId],
      ),
    ).toBe(3);
    expect(
      await jumlah(`SELECT count(*)::int AS v FROM ledger_saldo WHERE kunci_idempotensi = $1`, [
        `refund:${a.pesertaId}:GRUP_BATAL:${grupId}`,
      ]),
    ).toBe(1);
    expect(
      await jumlah(
        `SELECT count(*)::int AS v FROM reservasi_stok r JOIN baris_invoice b ON b.id = r.baris_invoice_id
          JOIN invoice i ON i.id = b.invoice_id WHERE i.grup_id = $1 AND r.status = 'DILEPAS'`,
        [grupId],
      ),
    ).toBe(3);
    const [t] = await fx.q(
      `SELECT status, ditangani_oleh, catatan FROM antrean_tinjauan WHERE entitas_id = $1`,
      [grupId],
    );
    expect(t).toMatchObject({ status: "SELESAI", ditangani_oleh: adminId });
    expect(String(t?.["catatan"])).toContain("uji tindakan admin");
    expect(
      await jumlah(
        `SELECT count(*)::int AS v FROM log_admin WHERE entitas_jenis = 'grup' AND entitas_id = $1
           AND alasan = 'uji tindakan admin'`,
        [grupId],
      ),
    ).toBe(1);
    expect(
      await jumlah(
        `SELECT count(*)::int AS v FROM log_audit WHERE jenis = 'GRUP_DITAHAN_BATAL' AND ref_id = $1
           AND aktor = 'ADMIN'`,
        [grupId],
      ),
    ).toBe(1);
    // WA-08 ke pembayar (kunci grup_batal, tepat satu per akun).
    expect(
      await jumlah(
        `SELECT count(*)::int AS v FROM outbox WHERE grup_id = $1 AND kunci_idempotensi LIKE 'wa:grup_batal:%'`,
        [grupId],
      ),
    ).toBe(3);
    // Ulang: grup sudah BATAL → KONFLIK, tidak ada uang kedua.
    await expect(
      batalkanGrupDitahanAdmin(db, grupId, await versiGrup(grupId), log()),
    ).rejects.toMatchObject({ kode: "KONFLIK" });
    expect(await ledgerGrup(grupId)).toBe(3_700);
  });

  it("G8 paralel ×8 (dua admin) → tepat satu berhasil, refund sekali; versi lama → KONFLIK", async () => {
    const { grupId, anggota } = await grupDitahan();
    const versi = await versiGrup(grupId);
    await expect(batalkanGrupDitahanAdmin(db, grupId, "1", log())).rejects.toMatchObject({
      kode: "KONFLIK",
    });
    const hasil = await Promise.allSettled(
      Array.from({ length: 8 }, (_, i) =>
        batalkanGrupDitahanAdmin(db, grupId, versi, {
          ...log(),
          adminId: i % 2 === 0 ? adminId : adminLain,
        }),
      ),
    );
    expect(hasil.filter((h) => h.status === "fulfilled")).toHaveLength(1);
    for (const h of hasil) {
      if (h.status === "rejected") {
        expect(h.reason).toBeInstanceOf(GalatRepoAdmin);
        expect((h.reason as GalatRepoAdmin).kode).toBe("KONFLIK");
      }
    }
    expect(await ledgerGrup(grupId)).toBe(3_700);
    expect(await fx.saldo(anggota[0]?.akunId ?? "")).toBe(1_700);
    expect(
      await jumlah(`SELECT count(*)::int AS v FROM log_admin WHERE entitas_id = $1`, [grupId]),
    ).toBe(1);
  });

  it("refund admin tidak melebihi dana: dana sebagian sudah kembali → DITOLAK tanpa uang bergerak; ledger menolak kelebihan", async () => {
    const { grupId, anggota } = await grupDitahan();
    grupTidakKonsisten = grupId;
    const a = anggota[0];
    if (!a) throw new Error("fixture");
    // Sebagian dana sudah kembali lewat ledger (mis. refund baris) → Σ baris aktif ≠ dana tersisa.
    await db.transaction((tx) =>
      kredit(tx, {
        akunId: a.akunId,
        jumlahRp: 300,
        sumber: {
          jenis: "REFUND",
          alasan: "ALOKASI",
          barisInvoiceId: a.barisId ?? "",
          jobCutoffId: `cutoff:${a.invoiceId ?? ""}`,
        },
      }),
    );
    const sebelum = await ledgerGrup(grupId);
    await expect(
      batalkanGrupDitahanAdmin(db, grupId, await versiGrup(grupId), log()),
    ).rejects.toMatchObject({ kode: "DITOLAK" });
    expect(await ledgerGrup(grupId)).toBe(sebelum);
    expect((await fx.statusGrup(grupId)).status).toBe("DITAHAN");
    // Pagar ledger T-021 (lapis kedua): kunci GRUP_BATAL dengan nominal > dana invoice ditolak.
    await expect(
      db.transaction((tx) =>
        kredit(tx, {
          akunId: a.akunId,
          jumlahRp: a.totalRp + 1,
          sumber: {
            jenis: "REFUND",
            alasan: "GRUP_BATAL",
            invoiceId: a.invoiceId ?? "",
            pesertaId: a.pesertaId,
            grupId,
          },
        }),
      ),
    ).rejects.toThrow(/melebihi/i);
    expect(await ledgerGrup(grupId)).toBe(sebelum);
  });

  // ---------------------------------------------------------------------------------------------
  // G7
  // ---------------------------------------------------------------------------------------------

  it("TC-GO-27: G7 lepas tahanan: pagar masih gagal → TIDAK_LOLOS (tetap DITAHAN); modal dikoreksi → HARGA_TERKUNCI", async () => {
    const { grupId } = await grupDitahan();
    // Modal belum dikoreksi: evaluasi ulang tetap DI_BAWAH_MODAL, tanpa uang.
    const p1 = await ajukanLepasTahan(db, grupId, await versiGrup(grupId), log("modal dicek"));
    // Satu permintaan menunggu per grup.
    await expect(
      ajukanLepasTahan(db, grupId, await versiGrup(grupId), log()),
    ).rejects.toMatchObject({ kode: "KONFLIK" });
    hargaUji = { modalRp: 5_000, hargaPerLevel: { MITRA_GROSIR: 1_000 } };
    const s1 = waktuUji();
    expect(await jalankanLepasTahan(opsiLepas(s1))).toMatchObject({ TIDAK_LOLOS: 1 });
    const [r1] = await fx.q(`SELECT status, hasil FROM permintaan_lepas_tahan WHERE id = $1`, [
      p1.permintaanId,
    ]);
    expect(r1).toMatchObject({ status: "TIDAK_LOLOS", hasil: "DI_BAWAH_MODAL" });
    expect((await fx.statusGrup(grupId)).status).toBe("DITAHAN");
    expect(await ledgerGrup(grupId)).toBe(0);

    // Modal dikoreksi (turun di bawah harga): kunci harga via jalur cut-off yang sama.
    hargaUji = { modalRp: 500, hargaPerLevel: { MITRA_GROSIR: 900 } };
    const p2 = await ajukanLepasTahan(db, grupId, await versiGrup(grupId), log("modal dikoreksi"));
    const s2 = waktuUji();
    // Dua worker serentak → efek sekali.
    const [h1, h2] = await Promise.all([
      jalankanLepasTahan(opsiLepas(s2)),
      jalankanLepasTahan(opsiLepas(s2)),
    ]);
    expect((h1["HARGA_TERKUNCI"] ?? 0) + (h2["HARGA_TERKUNCI"] ?? 0)).toBe(1);
    hargaUji = { modalRp: 500, hargaPerLevel: { MITRA_GROSIR: 1_000 } };
    expect((await fx.statusGrup(grupId)).status).toBe("HARGA_TERKUNCI");
    const [r2] = await fx.q(`SELECT status, hasil FROM permintaan_lepas_tahan WHERE id = $1`, [
      p2.permintaanId,
    ]);
    expect(r2).toMatchObject({ status: "SELESAI", hasil: "HARGA_TERKUNCI" });
    // Selisih harga 100/unit × 3 peserta → saldo (SELISIH_HARGA, satu entri per peserta).
    expect(await ledgerGrup(grupId)).toBe(300);
    expect(
      await jumlah(
        `SELECT count(*)::int AS v FROM outbox WHERE grup_id = $1 AND jenis = 'PICKING'`,
        [grupId],
      ),
    ).toBe(1);
    const [t] = await fx.q(
      `SELECT status, ditangani_oleh FROM antrean_tinjauan WHERE entitas_id = $1`,
      [grupId],
    );
    expect(t).toMatchObject({ status: "SELESAI", ditangani_oleh: adminId });
    // Grup sudah tidak DITAHAN: G7/G8 berikutnya ditolak.
    await expect(
      ajukanLepasTahan(db, grupId, await versiGrup(grupId), log()),
    ).rejects.toMatchObject({ kode: "KONFLIK" });
    await expect(
      batalkanGrupDitahanAdmin(db, grupId, await versiGrup(grupId), log()),
    ).rejects.toMatchObject({ kode: "KONFLIK" });
  });

  it("G7 paralel ×6 → satu permintaan; lepas tahanan setelah batas tahan F-13 → DITOLAK", async () => {
    const { grupId } = await grupDitahan();
    const versi = await versiGrup(grupId);
    const hasil = await Promise.allSettled(
      Array.from({ length: 6 }, () => ajukanLepasTahan(db, grupId, versi, log())),
    );
    expect(hasil.filter((h) => h.status === "fulfilled")).toHaveLength(1);
    expect(
      await jumlah(`SELECT count(*)::int AS v FROM permintaan_lepas_tahan WHERE grup_id = $1`, [
        grupId,
      ]),
    ).toBe(1);
    // Permintaan final tidak bisa diubah / dihapus (trigger).
    await expect(
      fx.q(`DELETE FROM permintaan_lepas_tahan WHERE grup_id = $1`, [grupId]),
    ).rejects.toThrow(/append-only/);

    const lewat = await grupDitahan();
    await expect(
      ajukanLepasTahan(
        db,
        lewat.grupId,
        await versiGrup(lewat.grupId),
        log(),
        new Date("2031-01-01T00:00:00Z"),
      ),
    ).rejects.toMatchObject({ kode: "DITOLAK" });
  });

  // ---------------------------------------------------------------------------------------------
  // Lintas penulis: cut-off/J-10 → outbox → pengirim WA T-035 (teks tetap T-010)
  // ---------------------------------------------------------------------------------------------

  it("WA-09 waktuKabar = mulai − menit_siap_picking; J-10 → WA-08 alasan 'pesanan tidak dapat diproses' terkirim (AG-14)", async () => {
    const terkirim: PesanTemplate[] = [];
    const gateway: WhatsAppGateway = {
      mode: "log",
      kirimOtp: () => Promise.reject(new Error("tidak dipakai")),
      kirimTemplate: (p): Promise<HasilKirimWa> => {
        terkirim.push(p);
        return Promise.resolve({ idPesanPenyedia: `uji.${hex()}` });
      },
    };
    const kirim = (jam: Date) =>
      kirimBatchWa({
        repo: buatRepoOutboxWa(db),
        gateway,
        pemegang: `uji-${hex()}`,
        jam: () => jam,
        konfig: { ukuranBatch: 200 },
        tidur: () => Promise.resolve(),
        acak: () => 0.5,
      });
    // Slot 2030-02-20 09.00 WIB, siap picking 120 menit → batas tahan 07.00 WIB (00:00Z).
    const slot = await fx.buatSlot({ hari: 50, menitSiapPicking: 120 });
    const g = await fx.buatGrup(slot, [{ admin: 300 }, {}, {}]);
    for (const a of g.anggota) {
      await fx.q(
        `INSERT INTO akun_notifikasi (akun_id, wa_optin_pada, wa_optin_sumber) VALUES ($1, now(), 'LOGIN_OTP')
         ON CONFLICT DO NOTHING`,
        [a.akunId],
      );
    }
    hargaUji = { modalRp: 5_000, hargaPerLevel: { MITRA_GROSIR: 1_000 } };
    await jalankanCutoff(opsiCutoff(waktuUji()));
    hargaUji = { modalRp: 500, hargaPerLevel: { MITRA_GROSIR: 1_000 } };
    expect((await fx.statusGrup(g.grupId)).status).toBe("DITAHAN");
    await kirim(new Date("2030-01-01T03:00:00Z")); // 10.00 WIB
    const kunciDitahan = `wa:grup_ditahan:grup:${g.grupId}:${g.anggota[0]?.akunId ?? ""}`;
    const wa09 = terkirim.find((p) => p.kunciIdempotensi === kunciDitahan);
    expect(wa09?.namaTemplate).toBe("grup_ditahan_v1");
    expect(wa09?.parameterBody).toEqual(["Belanja Bareng", "20 Feb pukul 07.00"]);

    const sesudah = new Date("2030-02-20T00:00:00Z");
    await jalankanBatasTahan({ repo: buatRepoBatasTahan(db), sekarang: () => sesudah });
    expect(await fx.statusGrup(g.grupId)).toMatchObject({
      status: "BATAL",
      alasan: "DITAHAN_KEDALUWARSA",
    });
    await kirim(new Date("2030-02-20T03:00:00Z"));
    const kunciBatal = `wa:grup_batal:grup:${g.grupId}:${g.anggota[0]?.akunId ?? ""}`;
    const wa08 = terkirim.find((p) => p.kunciIdempotensi === kunciBatal);
    expect(wa08?.namaTemplate).toBe("grup_batal_dana_v1");
    expect(wa08?.parameterBody).toEqual([
      "Belanja Bareng",
      "pesanan tidak dapat diproses",
      "1.300",
    ]);
    const [o] = await fx.q(`SELECT status FROM outbox WHERE kunci_idempotensi = $1`, [kunciBatal]);
    expect(o?.["status"]).toBe("TERKIRIM");
  });

  // ---------------------------------------------------------------------------------------------
  // J-10
  // ---------------------------------------------------------------------------------------------

  it("J-10 batas tahan F-13: sebelum batas tidak disentuh; setelah batas → BATAL + refund, sekali", async () => {
    const slot = await fx.buatSlot({ hari: 40, menitSiapPicking: 120 });
    const g = await fx.buatGrup(slot, [{}, {}, {}]);
    await fx.jadikanDitahan(g.grupId);
    const repo = buatRepoBatasTahan(db);
    // Awal slot = 2030-02-10 09:00 WIB = 02:00Z; batas = −120 menit = 00:00Z.
    const sebelum = new Date("2030-02-09T23:59:00Z");
    expect(await repo.grupLewatBatas(sebelum, 100)).not.toContain(g.grupId);
    expect((await repo.batalkan(g.grupId, sebelum)).jenis).toBe("BELUM_BATAS");
    const sesudah = new Date("2030-02-10T00:00:00Z");
    expect(await repo.grupLewatBatas(sesudah, 100)).toContain(g.grupId);
    // Dua worker serentak (grup DITAHAN tes lain ikut lewat batas; yang diperiksa grup ini).
    await Promise.all([
      jalankanBatasTahan({ repo, sekarang: () => sesudah }),
      jalankanBatasTahan({ repo, sekarang: () => sesudah }),
    ]);
    expect(
      await jumlah(
        `SELECT count(*)::int AS v FROM log_audit WHERE jenis = 'GRUP_DITAHAN_BATAL' AND ref_id = $1
           AND aktor = 'SISTEM'`,
        [g.grupId],
      ),
    ).toBe(1);
    expect(await fx.statusGrup(g.grupId)).toMatchObject({
      status: "BATAL",
      alasan: "DITAHAN_KEDALUWARSA",
    });
    expect(await ledgerGrup(g.grupId)).toBe(3_000);
    // Grup tidak konsisten (tes refund): dicatat SEKALI, tetap DITAHAN, lalu tidak diambil lagi.
    if (grupTidakKonsisten) {
      expect((await fx.statusGrup(grupTidakKonsisten)).status).toBe("DITAHAN");
      expect(
        await jumlah(
          `SELECT count(*)::int AS v FROM log_audit WHERE jenis = 'GRUP_DITAHAN_BATAS_TIDAK_KONSISTEN'
             AND ref_id = $1`,
          [grupTidakKonsisten],
        ),
      ).toBe(1);
      expect(await repo.grupLewatBatas(sesudah, 1000)).not.toContain(grupTidakKonsisten);
    }
    // Tinjauan tetap terbuka (ditutup admin = catatan, tanpa uang).
    const [t] = await fx.q(`SELECT id, status FROM antrean_tinjauan WHERE entitas_id = $1`, [
      g.grupId,
    ]);
    expect(t?.["status"]).toBe("TERBUKA");
    await admin.tutupTinjauanGrup(String(t?.["id"]), {
      ...log("sudah batal otomatis"),
      izinKode: "tinjauan.tangani",
    });
    await expect(
      admin.tutupTinjauanGrup(String(t?.["id"]), { ...log(), izinKode: "tinjauan.tangani" }),
    ).rejects.toMatchObject({ kode: "KONFLIK" });
  });

  // ---------------------------------------------------------------------------------------------
  // F-21 batal slot
  // ---------------------------------------------------------------------------------------------

  async function slotTerkunci(n = 2) {
    const slot = await fx.buatSlot();
    const grup: string[] = [];
    for (let i = 0; i < n; i++) grup.push((await fx.buatGrup(slot, [{}, {}, {}])).grupId);
    await jalankanCutoff(opsiCutoff(waktuUji()));
    for (const g of grup) expect((await fx.statusGrup(g)).status).toBe("HARGA_TERKUNCI");
    return { slot, grup };
  }

  it("F-21: slot dibatalkan → grup HARGA_TERKUNCI pindah (harga & tagihan tetap), WA-16; halangan & kapasitas", async () => {
    const { slot, grup } = await slotTerkunci();
    const tujuan = await fx.buatSlot({ cutOff: new Date("2030-03-01T00:00:00Z"), hari: 70 });
    const zonaLain = await fx.buatSlot({ zonaId: fx.id["zona2"] ?? "", hari: 71 });
    const ledgerSebelum = await ledgerGrup(grup[0] ?? "");
    const tagihanSebelum = await fx.q(
      `SELECT id, total_rp, status FROM invoice WHERE grup_id = $1 ORDER BY id`,
      [grup[0]],
    );
    const sekarang = waktuUji();
    await expect(
      admin.batalkanSlot({
        slotId: slot,
        slotTujuanId: zonaLain,
        versiSebelum: await versiSlot(slot),
        abaikanKapasitas: false,
        log: log(),
        sekarang,
      }),
    ).rejects.toMatchObject({ kode: "DITOLAK" });
    const h = await admin.batalkanSlot({
      slotId: slot,
      slotTujuanId: tujuan,
      versiSebelum: await versiSlot(slot),
      abaikanKapasitas: false,
      log: log("armada rusak"),
      sekarang,
    });
    expect(h).toMatchObject({ slotDibatalkan: true, perluSlotLain: [] });
    expect([...h.dipindah].sort()).toEqual([...grup].sort());
    for (const g of grup) {
      expect(await fx.statusGrup(g)).toMatchObject({ status: "HARGA_TERKUNCI", slot: tujuan });
    }
    expect((await fx.q(`SELECT status FROM slot_kirim WHERE id = $1`, [slot]))[0]?.["status"]).toBe(
      "DIBATALKAN",
    );
    // Harga & tagihan tetap, tidak ada uang bergerak.
    expect(await ledgerGrup(grup[0] ?? "")).toBe(ledgerSebelum);
    expect(
      await fx.q(`SELECT id, total_rp, status FROM invoice WHERE grup_id = $1 ORDER BY id`, [
        grup[0],
      ]),
    ).toEqual(tagihanSebelum);
    expect(
      await jumlah(
        `SELECT count(*)::int AS v FROM outbox WHERE grup_id = ANY($1::uuid[])
           AND kunci_idempotensi LIKE 'wa:slot_dipindah:grup:%'`,
        [grup],
      ),
    ).toBe(6);
    // Slot DIBATALKAN tidak bisa hidup lagi; ulang tanpa grup tersisa → KONFLIK.
    await expect(
      fx.q(`UPDATE slot_kirim SET status = 'DIBUKA' WHERE id = $1`, [slot]),
    ).rejects.toThrow(/slot_status_akhir/);
    await expect(
      admin.batalkanSlot({
        slotId: slot,
        slotTujuanId: tujuan,
        versiSebelum: await versiSlot(slot),
        abaikanKapasitas: false,
        log: log(),
        sekarang,
      }),
    ).rejects.toMatchObject({ kode: "KONFLIK" });

    // Halangan: slot dengan grup DITAHAN → DITOLAK; slot berkapasitas → perlu slot lain / abaikan.
    const ditahan = await grupDitahan();
    await expect(
      admin.batalkanSlot({
        slotId: ditahan.slot,
        slotTujuanId: tujuan,
        versiSebelum: await versiSlot(ditahan.slot),
        abaikanKapasitas: false,
        log: log(),
        sekarang,
      }),
    ).rejects.toMatchObject({ kode: "DITOLAK" });
    const kedua = await slotTerkunci(1);
    // BT-02: slot pengganti yang cut-off-nya sudah lewat (cut-off bawaan fixture) ditolak.
    const lewatCutoff = await fx.buatSlot({ hari: 73 });
    await expect(
      admin.batalkanSlot({
        slotId: kedua.slot,
        slotTujuanId: lewatCutoff,
        versiSebelum: await versiSlot(kedua.slot),
        abaikanKapasitas: false,
        log: log(),
        sekarang,
      }),
    ).rejects.toThrow(/cut-off/);
    expect((await fx.statusGrup(kedua.grup[0] ?? "")).slot).toBe(kedua.slot);
    const berkapasitas = await fx.buatSlot({
      hari: 72,
      kapasitasGram: 1_000_000,
      cutOff: new Date("2030-03-01T00:00:00Z"),
    });
    const h2 = await admin.batalkanSlot({
      slotId: kedua.slot,
      slotTujuanId: berkapasitas,
      versiSebelum: await versiSlot(kedua.slot),
      abaikanKapasitas: false,
      log: log(),
      sekarang,
    });
    expect(h2).toMatchObject({ slotDibatalkan: true, dipindah: [], perluSlotLain: kedua.grup });
    const h3 = await admin.batalkanSlot({
      slotId: kedua.slot,
      slotTujuanId: berkapasitas,
      versiSebelum: await versiSlot(kedua.slot),
      abaikanKapasitas: true,
      log: log("kapasitas dicek manual"),
      sekarang,
    });
    expect(h3).toMatchObject({ slotDibatalkan: false, dipindah: kedua.grup });
  });

  it("F-21 paralel ×4 → efek sekali (satu berhasil, sisanya KONFLIK), WA tidak ganda", async () => {
    const { slot, grup } = await slotTerkunci();
    const tujuan = await fx.buatSlot({ hari: 80, cutOff: new Date("2030-03-01T00:00:00Z") });
    const versi = await versiSlot(slot);
    const sekarang = waktuUji();
    const hasil = await Promise.allSettled(
      Array.from({ length: 4 }, () =>
        admin.batalkanSlot({
          slotId: slot,
          slotTujuanId: tujuan,
          versiSebelum: versi,
          abaikanKapasitas: false,
          log: log(),
          sekarang,
        }),
      ),
    );
    expect(hasil.filter((h) => h.status === "fulfilled")).toHaveLength(1);
    for (const h of hasil) {
      if (h.status === "rejected") expect((h.reason as GalatRepoAdmin).kode).toBe("KONFLIK");
    }
    expect(
      await jumlah(
        `SELECT count(*)::int AS v FROM outbox WHERE grup_id = ANY($1::uuid[]) AND jenis = 'WA'
           AND kunci_idempotensi LIKE 'wa:slot_dipindah:%'`,
        [grup],
      ),
    ).toBe(6);
    expect(
      await jumlah(
        `SELECT count(*)::int AS v FROM log_admin WHERE entitas_jenis = 'slot_kirim' AND entitas_id = $1`,
        [slot],
      ),
    ).toBe(1);
  });

  it("deadlock: batal slot vs cut-off J-05 (slot asal) dan gabung grup (slot tujuan) serentak → tanpa 40P01", async () => {
    const repoGrup = buatRepoGrup(db);
    // Dokumen legal uji (hash fiktif) agar gabung lolos S&K (F-23).
    const dok: string[] = [];
    for (const jenis of ["SYARAT_KETENTUAN", "KEBIJAKAN_PRIVASI"]) {
      const r = await fx.q(
        `INSERT INTO dokumen_legal (jenis, versi, hash_isi, berlaku_mulai)
         VALUES ($1, $2, $3, now() - interval '1 day') ON CONFLICT DO NOTHING RETURNING id`,
        [jenis, `uji-${hex()}`, randomBytes(8)],
      );
      dok.push(String(r[0]?.["id"]));
    }
    const setuju = async (akun: string) => {
      for (const d of dok) {
        await fx.q(
          `INSERT INTO persetujuan_legal (akun_id, dokumen_legal_id, disetujui_pada, kanal)
           VALUES ($1, $2, now(), 'PWA')`,
          [akun, d],
        );
      }
    };
    const konfig = { minAkun: 3, minTotalRp: null, ttlMenit: null, minMenitGrupBaru: null };
    const galat: string[] = [];
    for (let putaran = 0; putaran < 6; putaran++) {
      // Slot asal A: grup sudah HARGA_TERKUNCI (dipindah saat gabung berjalan di slot tujuan).
      const asalA = (await slotTerkunci(2)).slot;
      // Slot asal B: grup TAGIHAN_TERBIT lunas (cut-off sudah lewat, J-05 belum jalan).
      const asal = await fx.buatSlot();
      for (let i = 0; i < 3; i++) await fx.buatGrup(asal, [{}, {}, {}]);
      // Slot tujuan: DIBUKA, cut-off masa depan, ada grup pengumpulan yang sedang menerima anggota.
      const tujuan = await fx.buatSlot({
        cutOff: new Date("2030-06-01T00:00:00Z"),
        hari: 200 + putaran,
      });
      const host = await fx.buatAkun();
      await setuju(host);
      const sekarang = waktuUji();
      const kode = (
        await repoGrup.buatGrup({
          akunId: host,
          slotKirimId: tujuan,
          tujuan: { jenis: "DROP_POINT", dropPointId: fx.id["dp"] ?? "" },
          sekarang,
          konfig,
        })
      ).grup.kode;
      const tamu: string[] = [];
      for (let i = 0; i < 4; i++) {
        const a = await fx.buatAkun();
        await setuju(a);
        tamu.push(a);
      }
      const versi = await versiSlot(asal);
      const versiA = await versiSlot(asalA);
      const tugas: Promise<unknown>[] = [
        admin.batalkanSlot({
          slotId: asalA,
          slotTujuanId: tujuan,
          versiSebelum: versiA,
          abaikanKapasitas: false,
          log: log(),
          sekarang,
        }),
        jalankanCutoff(opsiCutoff(sekarang)),
        ...tamu.map((a) =>
          repoGrup.gabung({
            akunId: a,
            kode,
            tujuan: { jenis: "DROP_POINT", dropPointId: fx.id["dp"] ?? "" },
            sekarang,
            konfig,
            satuan: new Map(),
          }),
        ),
        // Batal slot dua kali: sebelum & sesudah cut-off menyelesaikan grup (halangan → DITOLAK bila
        // cut-off belum selesai; selain itu grup dipindah).
        admin
          .batalkanSlot({
            slotId: asal,
            slotTujuanId: tujuan,
            versiSebelum: versi,
            abaikanKapasitas: false,
            log: log(),
            sekarang,
          })
          .catch((e: unknown) => e),
        jalankanCutoff(opsiCutoff(sekarang)),
      ];
      const hasil = await Promise.allSettled(tugas);
      for (const h of hasil) {
        if (h.status === "rejected") galat.push(kodePg(h.reason) ?? (h.reason as Error).name);
        else if (h.value instanceof Error && !(h.value instanceof GalatRepoAdmin)) {
          galat.push(kodePg(h.value) ?? h.value.name);
        }
      }
      // Grup slot A pasti sudah pindah ke slot tujuan (batal slot A tidak boleh gagal).
      expect(
        await jumlah(`SELECT count(*)::int AS v FROM grup WHERE slot_kirim_id = $1`, [asalA]),
      ).toBe(0);
      // Setelah semua: grup slot asal final (terkunci; di slot asal atau tujuan), slot tujuan konsisten.
      const st = await fx.q(
        `SELECT g.status, s.status AS slot_status FROM grup g JOIN slot_kirim s ON s.id = g.slot_kirim_id
          WHERE g.slot_kirim_id IN ($1, $2) AND g.status <> 'DIBUKA' AND g.status <> 'AKTIF'`,
        [asal, tujuan],
      );
      expect(st.length).toBeGreaterThanOrEqual(5);
      expect(st.every((r) => r["status"] === "HARGA_TERKUNCI")).toBe(true);
    }
    expect(galat.filter((g) => g === "40P01")).toEqual([]);
    expect(galat).toEqual([]);
  }, 30_000);
});
