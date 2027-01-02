// Tes integrasi T-040 terhadap PostgreSQL NYATA: cut-off → outbox picking → InventorySource (LocalInventory
// nyata / GudangApiInventory + mock Gudang / palsu) → G12 grup DIPROSES + paket; konsumen paralel → satu
// permintaan & satu transisi per grup; Gudang gagal → retry → GAGAL + tinjauan + alert; J-08 daftar antar
// (versi, tanpa PII, idempoten); status kirim hanya maju (domain + trigger), WA-12/13/13c/14, G13 SELESAI;
// IDOR paket lintas slot. Jalan bila DATABASE_URL_TEST diisi. SEMUA DATA FIKTIF.
import { randomBytes } from "node:crypto";
import { GudangApiInventory, LocalInventory } from "@nekat/adapters";
import {
  buatDb,
  buatPemetaanSumberPg,
  buatPencatatAlert,
  buatPenyimpanIdempotensiPg,
  buatRepoAdminPengiriman,
  buatRepoCutoff,
  buatRepoInventoriLokal,
  buatRepoOutboxPicking,
  buatRepoPengirimanWorker,
  GalatRepoAdmin,
  jalankanMigrasi,
  jalankanSeed,
  tutupDb,
  type Db,
  type KonteksLog,
  type RepoAdminPengiriman,
} from "@nekat/db";
import type {
  HargaCutoffSatuan,
  InventorySource,
  PortHargaCutoff,
  RepoCutoff,
} from "@nekat/domain";
import { InventoryError, type HasilPicking, type PermintaanPicking } from "@nekat/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  mulaiMockGudang,
  type MockGudang,
} from "../../../../packages/adapters/src/inventori/mock-gudang.test-util.js";
import {
  siapkanFixtureGrupAdmin,
  type FixtureGrupAdmin,
} from "../../../../packages/db/src/repo/fixture-grup-admin.test-util.js";
import {
  ALAMAT_UJI,
  grupTerkunciUji,
} from "../../../../packages/db/src/repo/fixture-pengiriman.test-util.js";
import { selaraskanModalUji } from "../cutoff/fixture-skenario.test-util.js";
import { buatPortStokCutoff, jalankanCutoff } from "../cutoff/job.js";
import { kirimOutboxPicking } from "../inventori/picking.js";
import { jalankanAlertPicking, jalankanDaftarAntar } from "./jobs.js";

const URL_ADMIN = process.env["DATABASE_URL_TEST"];
const hex = (n = 4) => randomBytes(n).toString("hex");
const JAM = 3_600_000;
/** Jam uji sedikit di depan: `now()` PG bermikrodetik, Date bermilidetik (entri baru harus sudah jatuh tempo). */
const nanti = (ms = 1_000) => new Date(Date.now() + ms);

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
  for (let i = 0; i < 5 && x instanceof Error; i++) {
    const k = (x as Error & { code?: unknown }).code;
    if (typeof k === "string") return k;
    x = x.cause;
  }
  return null;
}

describe.skipIf(!URL_ADMIN)("T-040 picking & daftar antar (PostgreSQL nyata)", () => {
  let db: Db;
  let fx: FixtureGrupAdmin;
  let repoCutoff: RepoCutoff;
  let admin: RepoAdminPengiriman;
  let lokal: LocalInventory;
  let mock: MockGudang;
  let adminId = "";
  const namaDb = `nekat_uji_t040_${hex()}`;
  const CUTOFF = new Date("2030-01-01T00:00:00Z");

  /** Panggilan ke InventorySource per grup (untuk "satu permintaan per grup"). */
  const panggilan: { grupId: string; status: string }[] = [];
  /** Galat yang disuntikkan per grup (Gudang tidak terjangkau / menolak). */
  const gagalUntuk = new Map<string, InventoryError>();
  const inventoriUji = (): InventorySource => ({
    nama: "local",
    listSku: () => Promise.resolve([]),
    getStok: () => Promise.resolve([]),
    getHargaModal: () => Promise.resolve([]),
    konfirmasiStok: () => Promise.reject(new Error("tidak dipakai")),
    async kirimPermintaanPicking(req: PermintaanPicking): Promise<HasilPicking> {
      const g = gagalUntuk.get(req.grupId);
      if (g) throw g;
      const h = await lokal.kirimPermintaanPicking(req);
      panggilan.push({ grupId: req.grupId, status: h.status });
      return h;
    },
  });

  const log = (alasan = "uji status kirim"): KonteksLog & { alasan: string } => ({
    adminId,
    izinKode: "pengiriman.ubah_status",
    ipHmac: null,
    alasan,
  });
  const q = (s: string, p: unknown[] = []) => fx.q(s, p);
  const statusGrup = async (g: string) => (await fx.statusGrup(g)).status;
  const paketGrup = (g: string) =>
    q(
      `SELECT p.id, p.status, p.cara_kirim, p.nomor, p.berat_gram::int AS berat, p.drop_point_id,
              (extract(epoch from p.diubah_pada) * 1000000)::bigint::text AS versi, pg.akun_id,
              pg.status AS status_peserta
         FROM paket p JOIN peserta_grup pg ON pg.id = p.peserta_id
        WHERE p.grup_id = $1 ORDER BY p.nomor`,
      [g],
    );
  const audit = (jenis: string, ref: string) =>
    fx.angka(`SELECT count(*)::int AS v FROM log_audit WHERE jenis = $1 AND ref_id = $2`, [
      jenis,
      ref,
    ]);

  const hargaUji: HargaCutoffSatuan = { modalRp: 500, hargaPerLevel: { MITRA_GROSIR: 1_000 } };
  // T-054: modal yang dilaporkan port juga ada di DB (repo membacanya ulang di dalam kunci).
  const portHarga: PortHargaCutoff = async ({ satuanJualIds }) => {
    const h = hargaUji;
    await selaraskanModalUji(db, satuanJualIds, h.modalRp);
    return { harga: new Map(satuanJualIds.map((s) => [s, h])), ppnFaktor: null };
  };

  beforeAll(async () => {
    await sqlAdmin(`CREATE DATABASE ${namaDb}`);
    const u = new URL(URL_ADMIN ?? "");
    u.pathname = `/${namaDb}`;
    db = buatDb(u.toString());
    await jalankanMigrasi(db);
    await jalankanSeed(db);
    repoCutoff = buatRepoCutoff(db);
    admin = buatRepoAdminPengiriman(db);
    fx = await siapkanFixtureGrupAdmin(db, { cutOff: CUTOFF, awalan: hex(3) });
    lokal = new LocalInventory({
      repo: buatRepoInventoriLokal(db),
      idempotensi: buatPenyimpanIdempotensiPg(db),
    });
    mock = await mulaiMockGudang();
    // Armada fiktif (kapasitas uji, bukan angka bisnis): MOTOR 2,5 kg, PICKUP 100 kg; TOSSA nonaktif.
    await q(`UPDATE armada SET kapasitas_gram = 2500, aktif = true WHERE kode = 'MOTOR'`);
    await q(`UPDATE armada SET kapasitas_gram = 100000, aktif = true WHERE kode = 'PICKUP'`);
    adminId = String(
      (
        await q(
          `INSERT INTO admin (nama, nomor_hp_e164) VALUES ('Admin Uji', '+6281299990040') RETURNING id`,
        )
      )[0]?.["id"],
    );
  }, 60_000);

  afterAll(async () => {
    await mock.tutup();
    await tutupDb(db);
    await sqlAdmin(`DROP DATABASE IF EXISTS ${namaDb} WITH (FORCE)`);
  });

  it("cut-off nyata → picking LocalInventory → grup DIPROSES, paket per peserta, payload tanpa PII", async () => {
    const slot = await fx.buatSlot();
    const g = await fx.buatGrup(slot, [{ qty: 2 }, { qty: 1 }, { qty: 3 }]);
    // Peserta ke-2 antar rumah (alamat fiktif) sebelum cut-off.
    const a = g.anggota[1];
    const [al] = await q(
      `INSERT INTO alamat (akun_id, zona_id, alamat_teks) VALUES ($1, $2, $3) RETURNING id`,
      [a?.akunId, fx.id["zona"], ALAMAT_UJI.alamatTeks],
    );
    await q(
      `UPDATE peserta_grup SET cara_kirim = 'ANTAR_RUMAH', drop_point_id = NULL, alamat_id = $2,
              alamat_snapshot = $3 WHERE id = $1`,
      [a?.pesertaId, al?.["id"], JSON.stringify(ALAMAT_UJI)],
    );
    const sekarangCutoff = new Date(CUTOFF.getTime() + 60_000);
    await jalankanCutoff({
      repo: repoCutoff,
      stok: buatPortStokCutoff({
        inventory: {
          konfirmasiStok: (r) =>
            Promise.resolve({
              grupId: r.grupId,
              skuId: r.skuId,
              qtyTersedia: 1_000_000,
              dataPada: sekarangCutoff.toISOString(),
            }),
        },
        repo: repoCutoff,
        maksUmurDataMenit: 15,
        // Konfirmasi tiruan (bukan LocalInventory) → jalur CO-06 biasa.
        sumberStok: "gudang",
        tidur: () => Promise.resolve(),
      }),
      harga: portHarga,
      pemegang: `uji-${hex()}`,
      sekarang: () => sekarangCutoff,
    });
    expect(await statusGrup(g.grupId)).toBe("HARGA_TERKUNCI");
    const [pk] = await q(`SELECT payload FROM outbox WHERE grup_id = $1 AND jenis = 'PICKING'`, [
      g.grupId,
    ]);
    const teks = JSON.stringify(pk?.["payload"]);
    expect(teks).not.toContain(ALAMAT_UJI.alamatTeks);
    expect(teks).not.toMatch(/\+62\d/);
    expect(teks).not.toMatch(/nama|alamat|hp/i);

    const h = await kirimOutboxPicking({
      inventory: inventoriUji(),
      repo: buatRepoOutboxPicking(db, { sumberStok: "local" }),
      sekarang: () => nanti(),
    });
    expect(h.terkirim).toBeGreaterThanOrEqual(1);
    expect(await statusGrup(g.grupId)).toBe("DIPROSES");
    const paket = await paketGrup(g.grupId);
    expect(paket.map((p) => [p["nomor"], p["status"], p["cara_kirim"], p["berat"]])).toEqual([
      [1, "DIKEMAS", "DROP_POINT", 2000],
      [2, "DIKEMAS", "ANTAR_RUMAH", 1000],
      [3, "DIKEMAS", "DROP_POINT", 3000],
    ]);
    expect(paket.every((p) => p["status_peserta"] === "DIPROSES")).toBe(true);
    // Daftar picking lokal tersimpan (LocalInventory) + panel: per SKU, tanpa PII.
    expect(
      await fx.angka(
        `SELECT count(*)::int AS v FROM idempotensi_inventori WHERE ruang = 'picking' AND kunci = $1`,
        [`picking:${g.grupId}:v1`],
      ),
    ).toBe(1);
    const d = await admin.detailSlot(slot);
    expect(d?.daftarPicking).toHaveLength(1);
    expect(d?.daftarPicking[0]?.qty).toBe(6);
    expect(d?.daftarPicking[0]?.rincian.map((r) => r.kode).sort()).toEqual(
      paket.map((p) => `${String(d?.picking[0]?.kodeGrup)}-${String(p["nomor"])}`).sort(),
    );
    expect(JSON.stringify(d)).not.toContain(ALAMAT_UJI.alamatTeks);
    expect(await audit("GRUP_DIPROSES", g.grupId)).toBe(1);
  });

  it("konsumen paralel ×8 → satu permintaan DITERIMA & satu transisi per grup", async () => {
    const slot = await fx.buatSlot();
    const grup = [];
    for (let i = 0; i < 3; i++) grup.push(await grupTerkunciUji(fx, slot, [{}, {}, {}]));
    panggilan.length = 0;
    await Promise.all(
      Array.from({ length: 8 }, () =>
        kirimOutboxPicking({
          inventory: inventoriUji(),
          repo: buatRepoOutboxPicking(db, { sumberStok: "local" }),
          batas: 2,
          sekarang: () => nanti(),
        }),
      ),
    );
    for (const g of grup) {
      expect(panggilan.filter((p) => p.grupId === g.grupId)).toEqual([
        { grupId: g.grupId, status: "DITERIMA" },
      ]);
      expect(await statusGrup(g.grupId)).toBe("DIPROSES");
      expect(await paketGrup(g.grupId)).toHaveLength(3);
      expect(await audit("GRUP_DIPROSES", g.grupId)).toBe(1);
    }
  });

  it("lease habis: dua pemegang mengirim (DITERIMA + DUPLIKAT), hanya pemegang terakhir menandai → G12 sekali", async () => {
    const slot = await fx.buatSlot();
    const g = await grupTerkunciUji(fx, slot, [{}, {}, {}]);
    const repo = buatRepoOutboxPicking(db, { sumberStok: "local" });
    const t0 = nanti();
    const [e1] = (await repo.klaim(500, t0, 1_000)).filter(
      (e) => e.kunciIdempotensi === g.kunciPicking,
    );
    const [e2] = (await repo.klaim(500, new Date(t0.getTime() + 5_000), 60_000)).filter(
      (e) => e.kunciIdempotensi === g.kunciPicking,
    );
    expect(e1 && e2).toBeTruthy();
    if (!e1 || !e2) return;
    const req = e1.payload as PermintaanPicking;
    const h1 = await lokal.kirimPermintaanPicking(req);
    const h2 = await lokal.kirimPermintaanPicking(req);
    expect([h1.status, h2.status]).toEqual(["DITERIMA", "DUPLIKAT"]);
    const hasil = await Promise.all([
      repo.tandaiTerkirim(e1, h1, new Date()),
      repo.tandaiTerkirim(e2, h2, new Date()),
      repo.tandaiTerkirim(e2, h2, new Date()),
    ]);
    expect(hasil.filter(Boolean)).toHaveLength(1);
    expect(hasil[0]).toBe(false);
    expect(await statusGrup(g.grupId)).toBe("DIPROSES");
    expect(await paketGrup(g.grupId)).toHaveLength(3);
    expect(await audit("GRUP_DIPROSES", g.grupId)).toBe(1);
  });

  it("Gudang tidak terjangkau → dijadwalkan ulang; 6 jam habis → GAGAL + tinjauan + alert PICKING_BELUM_TERKIRIM", async () => {
    const slot = await fx.buatSlot();
    const g = await grupTerkunciUji(fx, slot, [{}, {}, {}]);
    gagalUntuk.set(g.grupId, new InventoryError("SUMBER_TIDAK_TERJANGKAU", "uji"));
    const repo = buatRepoOutboxPicking(db, { sumberStok: "local" });
    const t0 = nanti();
    await kirimOutboxPicking({ inventory: inventoriUji(), repo, sekarang: () => t0 });
    const [o1] = await q(
      `SELECT status, galat_terakhir, percobaan FROM outbox WHERE kunci_idempotensi = $1`,
      [g.kunciPicking],
    );
    expect(o1).toMatchObject({ status: "MENUNGGU", galat_terakhir: "SUMBER_TIDAK_TERJANGKAU" });
    expect(await statusGrup(g.grupId)).toBe("HARGA_TERKUNCI");
    expect(await paketGrup(g.grupId)).toHaveLength(0);

    // Kolom menit siap picking kosong → belum ada alert selama masih MENUNGGU.
    const alert = buatPencatatAlert(db);
    const repoW = buatRepoPengirimanWorker(db);
    await jalankanAlertPicking({ repo: repoW, alert, sekarang: () => t0 });
    expect(await audit("ALERT_PICKING_BELUM_TERKIRIM", g.grupId)).toBe(0);

    // Batas retry 6 jam (T-009 §5) terlewati → GAGAL + antrean PICKING_GAGAL.
    const lewat = new Date(t0.getTime() + 6 * JAM + 60_000);
    await kirimOutboxPicking({ inventory: inventoriUji(), repo, sekarang: () => lewat });
    const [o2] = await q(`SELECT status FROM outbox WHERE kunci_idempotensi = $1`, [
      g.kunciPicking,
    ]);
    expect(o2?.["status"]).toBe("GAGAL");
    expect(
      await fx.angka(
        `SELECT count(*)::int AS v FROM antrean_tinjauan WHERE jenis = 'PICKING_GAGAL' AND entitas_id = $1
           AND status = 'TERBUKA'`,
        [g.grupId],
      ),
    ).toBe(1);
    expect(await statusGrup(g.grupId)).toBe("HARGA_TERKUNCI");
    const a1 = await jalankanAlertPicking({ repo: repoW, alert, sekarang: () => lewat });
    const a2 = await jalankanAlertPicking({ repo: repoW, alert, sekarang: () => lewat });
    expect(a1.alertBaru).toBeGreaterThanOrEqual(1);
    expect(a2.alertBaru).toBe(0);
    expect(await audit("ALERT_PICKING_BELUM_TERKIRIM", g.grupId)).toBe(1);
  });

  it("Gudang menolak (DITOLAK) → GAGAL tanpa retry; MENUNGGU melewati waktu siap picking → alert", async () => {
    const slotTolak = await fx.buatSlot();
    const tolak = await grupTerkunciUji(fx, slotTolak, [{}, {}, {}]);
    gagalUntuk.set(tolak.grupId, new InventoryError("DITOLAK", "uji kredensial"));
    await kirimOutboxPicking({
      inventory: inventoriUji(),
      repo: buatRepoOutboxPicking(db, { sumberStok: "local" }),
      sekarang: () => nanti(),
    });
    const [o] = await q(`SELECT status, galat_terakhir FROM outbox WHERE kunci_idempotensi = $1`, [
      tolak.kunciPicking,
    ]);
    expect(o).toMatchObject({ status: "GAGAL", galat_terakhir: "DITOLAK" });

    // Slot dengan menit siap picking (2 jam sebelum mulai 09:00 WIB) dan picking masih MENUNGGU.
    const hari = 40;
    const slot = await fx.buatSlot({ hari, menitSiapPicking: 120 });
    const g = await grupTerkunciUji(fx, slot, [{}, {}, {}]);
    const mulai = new Date(Date.UTC(2030, 0, 1 + hari, 2, 0)); // 09:00 WIB
    const alert = buatPencatatAlert(db);
    const repoW = buatRepoPengirimanWorker(db);
    await jalankanAlertPicking({
      repo: repoW,
      alert,
      sekarang: () => new Date(mulai.getTime() - 3 * JAM),
    });
    expect(await audit("ALERT_PICKING_BELUM_TERKIRIM", g.grupId)).toBe(0);
    await jalankanAlertPicking({
      repo: repoW,
      alert,
      sekarang: () => new Date(mulai.getTime() - 2 * JAM),
    });
    expect(await audit("ALERT_PICKING_BELUM_TERKIRIM", g.grupId)).toBe(1);
    // Bereskan agar tidak mengganggu tes berikutnya.
    await kirimOutboxPicking({
      inventory: inventoriUji(),
      repo: buatRepoOutboxPicking(db, { sumberStok: "local" }),
      sekarang: () => nanti(),
    });
    expect(await statusGrup(g.grupId)).toBe("DIPROSES");
  });

  it("mode Gudang (mock): 503 sekali → dijadwalkan ulang → terkirim sekali, body tanpa PII → DIPROSES", async () => {
    const slot = await fx.buatSlot();
    const g = await grupTerkunciUji(fx, slot, [{}, {}, {}], { antarRumah: [0] });
    await q(`INSERT INTO pemetaan_sku_sumber (sku_id, sku_sumber_id) VALUES ($1, $2)`, [
      g.sku,
      `G-${hex()}`,
    ]);
    const gudang = new GudangApiInventory({
      klien: { baseUrl: mock.url, ambilToken: () => mock.token, izinkanHttpLokalUntukTes: true },
      pemetaan: buatPemetaanSumberPg(db),
      idempotensi: buatPenyimpanIdempotensiPg(db),
      retry: { tidur: () => Promise.resolve() },
    });
    // Hanya grup ini yang diteruskan ke Gudang; entri lain (bila ada) memakai inventori uji.
    const campur: InventorySource = {
      ...inventoriUji(),
      kirimPermintaanPicking: (r) =>
        r.grupId === g.grupId
          ? gudang.kirimPermintaanPicking(r)
          : inventoriUji().kirimPermintaanPicking(r),
    };
    mock.gangguan.set("/v1/picking", { status: 503, kali: 1 });
    const repo = buatRepoOutboxPicking(db, { sumberStok: "gudang" });
    const t0 = nanti();
    await kirimOutboxPicking({ inventory: campur, repo, sekarang: () => t0 });
    expect(await statusGrup(g.grupId)).toBe("HARGA_TERKUNCI");
    const t1 = new Date(t0.getTime() + 2 * 60_000);
    await kirimOutboxPicking({ inventory: campur, repo, sekarang: () => t1 });
    expect(await statusGrup(g.grupId)).toBe("DIPROSES");
    expect([...mock.picking.keys()].filter((k) => k === g.kunciPicking)).toHaveLength(1);
    const kiriman = JSON.stringify(
      mock.permintaan.filter((p) => p.path === "/v1/picking").map((p) => p.body),
    );
    expect(kiriman).not.toContain(ALAMAT_UJI.alamatTeks);
    expect(kiriman).not.toMatch(/\+62\d/);
    expect(await paketGrup(g.grupId)).toHaveLength(3);
  });

  it("J-08 daftar antar: menunggu picking yang masih diulang, lalu versi 1; idempoten; paket baru → versi 2; tanpa PII", async () => {
    const slot = await fx.buatSlot({ hari: 60 });
    const a = await grupTerkunciUji(fx, slot, [{ qty: 2 }, {}, {}], { antarRumah: [1] });
    const b = await grupTerkunciUji(fx, slot, [{}, {}, {}]);
    await q(`UPDATE slot_kirim SET status = 'DITUTUP' WHERE id = $1`, [slot]);
    gagalUntuk.set(b.grupId, new InventoryError("SUMBER_TIDAK_TERJANGKAU", "uji"));
    await kirimOutboxPicking({
      inventory: inventoriUji(),
      repo: buatRepoOutboxPicking(db, { sumberStok: "local" }),
      sekarang: () => nanti(),
    });
    expect(await statusGrup(a.grupId)).toBe("DIPROSES");
    expect(await statusGrup(b.grupId)).toBe("HARGA_TERKUNCI");

    const repoW = buatRepoPengirimanWorker(db);
    const alert = buatPencatatAlert(db);
    const mulai = new Date(Date.UTC(2030, 0, 61, 2, 0));
    // Sebelum waktu siap picking (kolom kosong → awal slot): grup b masih diulang → tunggu.
    await jalankanDaftarAntar({
      repo: repoW,
      alert,
      sekarang: () => new Date(mulai.getTime() - JAM),
    });
    expect(
      await fx.angka(`SELECT count(*)::int AS v FROM daftar_antar WHERE slot_kirim_id = $1`, [
        slot,
      ]),
    ).toBe(0);
    // Waktu siap tercapai → versi 1 dengan paket yang ada.
    await jalankanDaftarAntar({ repo: repoW, alert, sekarang: () => mulai });
    await jalankanDaftarAntar({ repo: repoW, alert, sekarang: () => mulai });
    const v1 = await q(
      `SELECT d.versi, count(st.*)::int AS n FROM daftar_antar d JOIN daftar_antar_stop st ON st.daftar_antar_id = d.id
        WHERE d.slot_kirim_id = $1 GROUP BY d.versi`,
      [slot],
    );
    expect(v1).toEqual([{ versi: 1, n: 3 }]);
    expect(await audit("ALERT_DAFTAR_ANTAR_SIAP", slot)).toBe(1);

    // Gudang pulih → grup b DIPROSES → versi 2 berisi 6 paket.
    gagalUntuk.delete(b.grupId);
    await kirimOutboxPicking({
      inventory: inventoriUji(),
      repo: buatRepoOutboxPicking(db, { sumberStok: "local" }),
      sekarang: () => nanti(10 * 60_000),
    });
    expect(await statusGrup(b.grupId)).toBe("DIPROSES");
    await jalankanDaftarAntar({ repo: repoW, alert, sekarang: () => mulai });
    const d = await admin.detailSlot(slot);
    expect(d?.daftarAntar?.versi).toBe(2);
    const semua = [
      ...(d?.daftarAntar?.unit ?? []).flatMap((u) => u.stop),
      ...(d?.daftarAntar?.tanpaArmada ?? []),
    ];
    expect(semua).toHaveLength(6);
    // FFD: 7 kg total, unit terbesar 100 kg → satu unit, diperkecil ke armada terkecil yang cukup (PICKUP).
    expect(d?.daftarAntar?.unit.map((u) => [u.unitKe, u.armadaKode, u.muatanGram])).toEqual([
      [1, "PICKUP", 7000],
    ]);
    // Serah drop point dulu, lalu antar rumah.
    expect(d?.daftarAntar?.unit[0]?.stop.at(-1)?.caraKirim).toBe("ANTAR_RUMAH");

    // Tabel paket & daftar antar tidak punya kolom PII.
    const kolom = await q(
      `SELECT table_name, column_name FROM information_schema.columns
        WHERE table_name IN ('paket', 'daftar_antar', 'daftar_antar_stop')
          AND column_name ~ '(nama|hp|alamat|patokan|catatan|lat|lng)'`,
    );
    expect(kolom).toEqual([]);
    const isi = JSON.stringify(
      await q(`SELECT ringkasan FROM daftar_antar WHERE slot_kirim_id = $1`, [slot]),
    );
    expect(isi).not.toContain(ALAMAT_UJI.alamatTeks);

    // Unduh tanpa kontak: tanpa nama/HP/alamat. Dengan kontak: alamat hanya untuk antar rumah. Tercatat.
    const tanpa = await admin.unduhDaftarAntar(
      slot,
      fx.id["gudang"] ?? null,
      { kontak: false, format: "csv" },
      log(""),
    );
    expect(
      tanpa.baris.every((r) => r.penerima === null && r.hp === null && r.alamat === null),
    ).toBe(true);
    const dengan = await admin.unduhDaftarAntar(
      slot,
      fx.id["gudang"] ?? null,
      { kontak: true, format: "csv" },
      { ...log(""), izinKode: "pii.lihat" },
    );
    const antar = dengan.baris.filter((r) => r.caraKirim === "ANTAR_RUMAH");
    expect(antar).toHaveLength(1);
    expect(antar[0]).toMatchObject({ alamat: ALAMAT_UJI.alamatTeks, patokan: ALAMAT_UJI.patokan });
    expect(antar[0]?.hp).toMatch(/^\+62/);
    const dp = dengan.baris.filter((r) => r.caraKirim === "DROP_POINT");
    expect(dp.every((r) => r.hp === null && r.alamat === null && r.penerima === "B***")).toBe(true);
    expect(await audit("DAFTAR_ANTAR_DIUNDUH", slot)).toBe(2);
    expect(
      await fx.angka(
        `SELECT count(*)::int AS v FROM log_admin WHERE entitas_jenis = 'daftar_antar' AND entitas_id = $1`,
        [slot],
      ),
    ).toBe(2);
  });

  it("status kirim hanya maju (domain + trigger), WA per status, antar gagal → drop point, G13 SELESAI", async () => {
    const slot = await fx.buatSlot();
    const g = await grupTerkunciUji(fx, slot, [{}, {}, {}], { antarRumah: [0] });
    await kirimOutboxPicking({
      inventory: inventoriUji(),
      repo: buatRepoOutboxPicking(db, { sumberStok: "local" }),
      sekarang: () => nanti(),
    });
    const ubah = async (paketId: string, ke: string, versi?: string, totpLolos?: boolean) => {
      const [p] = await q(
        `SELECT (extract(epoch from diubah_pada) * 1000000)::bigint::text AS v FROM paket WHERE id = $1`,
        [paketId],
      );
      return admin.ubahStatusPaket({
        slotId: slot,
        paketId,
        ke,
        versiSebelum: versi ?? String(p?.["v"]),
        log: log(),
        ...(totpLolos ? { totpLolos } : {}),
      });
    };
    const tolak = async (f: () => Promise<unknown>, kode: string) => {
      const e = await f().then(
        () => null,
        (x: unknown) => x,
      );
      expect(e).toBeInstanceOf(GalatRepoAdmin);
      expect((e as GalatRepoAdmin).kode).toBe(kode);
    };
    const [antar, dp1, dp2] = await paketGrup(g.grupId);
    const id = (p: Record<string, unknown> | undefined) => String(p?.["id"]);
    expect(antar?.["cara_kirim"]).toBe("ANTAR_RUMAH");

    // Lompat / mundur / tidak sesuai cara kirim → ditolak (domain).
    await tolak(() => ubah(id(dp1), "DITERIMA"), "DITOLAK");
    await tolak(() => ubah(id(dp1), "DIKIRIM"), "DITOLAK");
    await tolak(() => ubah(id(antar), "SIAP_DIAMBIL"), "DITOLAK");
    // Versi lama → konflik.
    await tolak(() => ubah(id(dp1), "SIAP_DIAMBIL", "1"), "KONFLIK");

    await ubah(id(dp1), "SIAP_DIAMBIL");
    await tolak(() => ubah(id(dp1), "DIKEMAS"), "DITOLAK");
    // Trigger DB menolak UPDATE mundur langsung (lapis kedua).
    const e = await q(`UPDATE paket SET status = 'DIKEMAS' WHERE id = $1`, [id(dp1)]).then(
      () => null,
      (x: unknown) => x,
    );
    expect(kodePg(e)).toBe("23514");
    expect(
      await q(`DELETE FROM paket WHERE id = $1`, [id(dp1)]).then(
        () => "terhapus",
        () => "ditolak",
      ),
    ).toBe("ditolak");

    // Paralel dua admin dengan versi sama → satu berhasil, satu konflik.
    const [p2] = await paketGrup(g.grupId).then((r) => r.filter((x) => x["id"] === id(dp2)));
    const versi = String(p2?.["versi"]);
    const hasil = await Promise.allSettled([
      ubah(id(dp2), "SIAP_DIAMBIL", versi),
      ubah(id(dp2), "SIAP_DIAMBIL", versi),
    ]);
    expect(hasil.filter((h) => h.status === "fulfilled")).toHaveLength(1);

    // Antar rumah: DIKIRIM (WA-12) → antar gagal → SIAP_DIAMBIL di drop point zona (WA-13c) → DITERIMA.
    await ubah(id(antar), "DIKIRIM");
    await ubah(id(antar), "SIAP_DIAMBIL");
    const [setelahGagal] = await q(`SELECT antar_gagal, drop_point_id FROM paket WHERE id = $1`, [
      id(antar),
    ]);
    expect(setelahGagal).toMatchObject({ antar_gagal: true, drop_point_id: fx.id["dp"] });
    // T-062 (PK-11): serah di drop point tanpa kode ambil butuh TOTP ulang (lapis repo).
    await tolak(() => ubah(id(antar), "DITERIMA"), "DITOLAK");
    await ubah(id(antar), "DITERIMA", undefined, true);
    await ubah(id(dp1), "DITERIMA", undefined, true);
    expect(await statusGrup(g.grupId)).toBe("DIPROSES");
    const akhir = await ubah(id(dp2), "DITERIMA", undefined, true);
    expect(akhir).toEqual({ status: "DITERIMA", grupSelesai: true });
    expect(await statusGrup(g.grupId)).toBe("SELESAI");
    expect((await paketGrup(g.grupId)).every((p) => p["status_peserta"] === "DITERIMA")).toBe(true);
    await tolak(() => ubah(id(dp2), "SIAP_DIAMBIL"), "DITOLAK");

    const wa = await q(
      `SELECT kunci_idempotensi, payload->>'template' AS t, kritis FROM outbox
        WHERE grup_id = $1 AND jenis = 'WA' AND payload->'ref'->>'jenis' = 'paket' ORDER BY kunci_idempotensi`,
      [g.grupId],
    );
    const templ = wa.map((w) => w["t"]).sort();
    expect(templ).toEqual([
      "pesanan_antar_gagal",
      "pesanan_diantar",
      "pesanan_diterima",
      "pesanan_diterima",
      "pesanan_diterima",
      "pesanan_siap_diambil",
      "pesanan_siap_diambil",
    ]);
    expect(
      wa.every((w) =>
        /^wa:pesanan_[a-z_]+:paket:[0-9a-f-]{36}:[0-9a-f-]{36}$/.test(
          String(w["kunci_idempotensi"]),
        ),
      ),
    ).toBe(true);
    // Payload WA hanya id (tanpa nama/HP/alamat).
    const payload = JSON.stringify(
      await q(`SELECT payload FROM outbox WHERE grup_id = $1 AND jenis = 'WA'`, [g.grupId]),
    );
    expect(payload).not.toContain(ALAMAT_UJI.alamatTeks);
    expect(
      await fx.angka(`SELECT count(*)::int AS v FROM log_admin WHERE entitas_jenis = 'paket'`),
    ).toBeGreaterThanOrEqual(7);
  });

  it("tidak diambil (F-28): wajib TOTP, peserta DITERIMA, tanpa WA & tanpa uang, paralel → efek sekali, G13", async () => {
    const slot = await fx.buatSlot();
    const g = await grupTerkunciUji(fx, slot, [{}, {}]);
    await kirimOutboxPicking({
      inventory: inventoriUji(),
      repo: buatRepoOutboxPicking(db, { sumberStok: "local" }),
      sekarang: () => nanti(),
    });
    const versiDari = async (paketId: string) =>
      String(
        (
          await q(
            `SELECT (extract(epoch from diubah_pada) * 1000000)::bigint::text AS v FROM paket WHERE id = $1`,
            [paketId],
          )
        )[0]?.["v"],
      );
    const ubah = async (paketId: string, ke: string, totpLolos?: boolean, versi?: string) =>
      admin.ubahStatusPaket({
        slotId: slot,
        paketId,
        ke,
        versiSebelum: versi ?? (await versiDari(paketId)),
        log: log("tidak diambil sampai batas"),
        ...(totpLolos === undefined ? {} : { totpLolos }),
      });
    const [a, b] = await paketGrup(g.grupId);
    const idA = String(a?.["id"]);
    const idB = String(b?.["id"]);
    // Belum di drop point → tidak bisa "tidak diambil" (domain + trigger).
    const e0 = await ubah(idA, "TIDAK_DIAMBIL", true).then(
      () => null,
      (x: unknown) => x,
    );
    expect((e0 as GalatRepoAdmin).kode).toBe("DITOLAK");
    const eTrig = await q(
      `UPDATE paket SET status = 'TIDAK_DIAMBIL', tidak_diambil_pada = now() WHERE id = $1`,
      [idA],
    ).then(
      () => null,
      (x: unknown) => x,
    );
    expect(kodePg(eTrig)).toBe("23514");

    await ubah(idA, "SIAP_DIAMBIL");
    await ubah(idB, "SIAP_DIAMBIL");
    // Lapis kedua: repo menolak bila TOTP tidak dinyatakan lolos.
    const eTotp = await ubah(idA, "TIDAK_DIAMBIL").then(
      () => null,
      (x: unknown) => x,
    );
    expect((eTotp as GalatRepoAdmin).kode).toBe("DITOLAK");

    const uang = () =>
      fx.angka(
        `SELECT ((SELECT count(*) FROM ledger_saldo) + (SELECT count(*) FROM pembayaran)
                 + (SELECT count(*) FROM pencairan_saldo))::int AS v`,
      );
    const uangAwal = await uang();
    const waAwal = await fx.angka(
      `SELECT count(*)::int AS v FROM outbox WHERE grup_id = $1 AND jenis = 'WA'`,
      [g.grupId],
    );

    // Paralel ×4 dengan versi sama → tepat satu berhasil; efek (log, audit) sekali.
    const versiA = await versiDari(idA);
    const hasil = await Promise.allSettled(
      Array.from({ length: 4 }, () => ubah(idA, "TIDAK_DIAMBIL", true, versiA)),
    );
    expect(hasil.filter((h) => h.status === "fulfilled")).toHaveLength(1);
    const [pa] = await q(
      `SELECT p.status, p.tidak_diambil_pada IS NOT NULL AS ada_waktu, p.diterima_pada, pg.status AS sp
         FROM paket p JOIN peserta_grup pg ON pg.id = p.peserta_id WHERE p.id = $1`,
      [idA],
    );
    expect(pa).toMatchObject({
      status: "TIDAK_DIAMBIL",
      ada_waktu: true,
      diterima_pada: null,
      sp: "DITERIMA",
    });
    expect(
      await fx.angka(
        `SELECT count(*)::int AS v FROM log_audit WHERE jenis = 'PAKET_STATUS' AND ref_id = $1
            AND data->>'ke' = 'TIDAK_DIAMBIL'`,
        [idA],
      ),
    ).toBe(1);
    // Status akhir: tidak bisa diubah lagi.
    const eLagi = await ubah(idA, "DITERIMA").then(
      () => null,
      (x: unknown) => x,
    );
    expect((eLagi as GalatRepoAdmin).kode).toBe("DITOLAK");

    expect(await statusGrup(g.grupId)).toBe("DIPROSES");
    expect(await ubah(idB, "TIDAK_DIAMBIL", true)).toEqual({
      status: "TIDAK_DIAMBIL",
      grupSelesai: true,
    });
    expect(await statusGrup(g.grupId)).toBe("SELESAI");
    expect(await audit("GRUP_SELESAI", g.grupId)).toBe(1);
    // Tanpa WA (belum ada template, PK-13) dan tanpa perpindahan uang (F-28: dianggap diterima).
    expect(
      await fx.angka(`SELECT count(*)::int AS v FROM outbox WHERE grup_id = $1 AND jenis = 'WA'`, [
        g.grupId,
      ]),
    ).toBe(waAwal);
    expect(await uang()).toBe(uangAwal);
  });

  it("IDOR: paket dari slot lain → TIDAK_ADA tanpa efek", async () => {
    const slotA = await fx.buatSlot();
    const slotB = await fx.buatSlot();
    const g = await grupTerkunciUji(fx, slotA, [{}, {}, {}]);
    await kirimOutboxPicking({
      inventory: inventoriUji(),
      repo: buatRepoOutboxPicking(db, { sumberStok: "local" }),
      sekarang: () => nanti(),
    });
    const [p] = await paketGrup(g.grupId);
    const e = await admin
      .ubahStatusPaket({
        slotId: slotB,
        paketId: String(p?.["id"]),
        ke: "SIAP_DIAMBIL",
        versiSebelum: String(p?.["versi"]),
        log: log(),
      })
      .then(
        () => null,
        (x: unknown) => x,
      );
    expect((e as GalatRepoAdmin).kode).toBe("TIDAK_ADA");
    const [lagi] = await paketGrup(g.grupId);
    expect(lagi?.["status"]).toBe("DIKEMAS");
  });
});
