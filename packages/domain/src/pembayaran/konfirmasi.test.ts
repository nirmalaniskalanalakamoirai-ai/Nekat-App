// Unit tes konfirmasi pembayaran T-030: tabel keputusan §6.2, W5, W5b, kategori rekonsiliasi, use case
// dengan repo & gateway palsu di memori. Angka rupiah = data uji.
import { describe, expect, it } from "vitest";
import {
  hasilDariAksi,
  kategoriRekon,
  LayananKonfirmasi,
  nilaiHasilCek,
  putuskanKonfirmasi,
  statusSama,
  type EventWebhook,
  type KondisiTerkunci,
  type KonfirmasiGateway,
  type MasukanTerapkan,
  type PembayaranUntukKonfirmasi,
  type RepoKonfirmasi,
} from "./konfirmasi.js";
import {
  GalatGateway,
  type HasilCekStatus,
  type PaymentGateway,
  type StatusGateway,
} from "./port.js";

const ID = "0193a1b2-c3d4-7e5f-8a9b-000000000001";
const TTL = new Date("2026-12-01T10:00:00Z");

const k = (o: Partial<KondisiTerkunci> = {}): KondisiTerkunci => ({
  pembayaranStatus: "MENUNGGU",
  invoiceStatus: "DITERBITKAN",
  invoiceKedaluwarsaPada: TTL,
  grupMenerimaBayar: true,
  pesertaMenungguBayar: true,
  ...o,
});
const paid = (o: Partial<KonfirmasiGateway> = {}): KonfirmasiGateway => ({
  status: "PAID",
  cocok: true,
  paidAt: new Date(TTL.getTime() - 1000),
  jumlahGatewayRp: 100,
  mataUang: "IDR",
  ...o,
});

describe("putuskanKonfirmasi (§6.2)", () => {
  it("PAID dalam TTL, semua syarat → LUNAS; tepat di batas TTL masih LUNAS", () => {
    expect(putuskanKonfirmasi(paid(), k())).toEqual({ jenis: "LUNAS" });
    expect(putuskanKonfirmasi(paid({ paidAt: TTL }), k())).toEqual({ jenis: "LUNAS" });
  });

  it("PAID lewat TTL 1 ms / invoice bukan DITERBITKAN / grup tidak menerima / peserta dikeluarkan → TERLAMBAT", () => {
    expect(putuskanKonfirmasi(paid({ paidAt: new Date(TTL.getTime() + 1) }), k())).toEqual({
      jenis: "TERLAMBAT",
      dalamTtl: false,
    });
    for (const s of ["KEDALUWARSA", "DIBATALKAN", "DIGANTI"] as const) {
      expect(putuskanKonfirmasi(paid(), k({ invoiceStatus: s })).jenis).toBe("TERLAMBAT");
    }
    expect(putuskanKonfirmasi(paid(), k({ grupMenerimaBayar: false })).jenis).toBe("TERLAMBAT");
    // K-47 (DIPUTUSKAN 2026-12-24): tidak menghidupkan peserta; tanda dalam TTL untuk admin.
    expect(putuskanKonfirmasi(paid(), k({ pesertaMenungguBayar: false }))).toEqual({
      jenis: "TERLAMBAT",
      dalamTtl: true,
    });
  });

  it("KEDALUWARSA/GAGAL + PAID → TERLAMBAT (tidak pernah LUNAS), termasuk invoice sudah LUNAS", () => {
    for (const p of ["KEDALUWARSA", "GAGAL"] as const) {
      expect(putuskanKonfirmasi(paid(), k({ pembayaranStatus: p })).jenis).toBe("TERLAMBAT");
      expect(
        putuskanKonfirmasi(paid(), k({ pembayaranStatus: p, invoiceStatus: "LUNAS" })).jenis,
      ).toBe("TERLAMBAT");
    }
  });

  it("PAID ulang untuk LUNAS / LUNAS_TERLAMBAT / NOMINAL_TIDAK_COCOK → ABAIKAN (DUPLIKAT)", () => {
    for (const p of ["LUNAS", "LUNAS_TERLAMBAT", "NOMINAL_TIDAK_COCOK"] as const) {
      const a = putuskanKonfirmasi(paid(), k({ pembayaranStatus: p }));
      expect(a).toEqual({ jenis: "ABAIKAN" });
      expect(hasilDariAksi(a)).toBe("DUPLIKAT");
    }
  });

  it("W5 tidak cocok → NOMINAL_TIDAK_COCOK; status hanya diubah dari MENUNGGU", () => {
    expect(putuskanKonfirmasi(paid({ cocok: false }), k())).toEqual({
      jenis: "NOMINAL_TIDAK_COCOK",
      ubahStatus: true,
    });
    expect(
      putuskanKonfirmasi(paid({ cocok: false }), k({ pembayaranStatus: "KEDALUWARSA" })),
    ).toEqual({ jenis: "NOMINAL_TIDAK_COCOK", ubahStatus: false });
    expect(hasilDariAksi({ jenis: "NOMINAL_TIDAK_COCOK", ubahStatus: true })).toBe(
      "NOMINAL_TIDAK_COCOK",
    );
  });

  it("PAID tanpa paid_at → galat (tidak ada dasar keterlambatan, F-11)", () => {
    expect(() => putuskanKonfirmasi(paid({ paidAt: null }), k())).toThrow(GalatGateway);
  });

  it("EXPIRED/FAILED hanya dari MENUNGGU; lainnya ABAIKAN; LAINNYA/MENUNGGU → CATAT", () => {
    const g = (status: KonfirmasiGateway["status"]) => paid({ status });
    expect(putuskanKonfirmasi(g("EXPIRED"), k())).toEqual({ jenis: "KEDALUWARSA" });
    expect(putuskanKonfirmasi(g("FAILED"), k())).toEqual({ jenis: "GAGAL" });
    for (const p of ["LUNAS", "LUNAS_TERLAMBAT", "KEDALUWARSA", "GAGAL"] as const) {
      expect(putuskanKonfirmasi(g("EXPIRED"), k({ pembayaranStatus: p })).jenis).toBe("ABAIKAN");
      expect(putuskanKonfirmasi(g("FAILED"), k({ pembayaranStatus: p })).jenis).toBe("ABAIKAN");
    }
    expect(hasilDariAksi(putuskanKonfirmasi(g("LAINNYA"), k()))).toBe("DIPROSES");
    expect(putuskanKonfirmasi(g("MENUNGGU"), k())).toEqual({ jenis: "CATAT" });
  });
});

describe("W5 / W5b / rekonsiliasi", () => {
  const p: PembayaranUntukKonfirmasi = {
    id: ID,
    invoiceId: ID,
    metode: "VA",
    kanal: "BNI",
    jumlahRp: 100,
    status: "MENUNGGU",
    xenditRef: null,
  };
  const s = (o: Partial<StatusGateway> = {}): HasilCekStatus => ({
    ditemukan: true,
    statusNormal: "PAID",
    jumlahRp: 100,
    mataUang: "IDR",
    externalId: ID,
    metode: "VA",
    kanal: "BNI",
    paidAt: TTL,
    xenditRef: "pr-x",
    instruksi: null,
    ...o,
  });

  it("nilaiHasilCek: cocok hanya bila nominal, IDR, external_id, metode, kanal sama", () => {
    expect(nilaiHasilCek(p, s())?.cocok).toBe(true);
    for (const o of [
      { jumlahRp: 101 },
      { mataUang: "USD" },
      { externalId: "lain" },
      { metode: "QRIS" as const },
      { kanal: "BRI" },
    ]) {
      expect(nilaiHasilCek(p, s(o))?.cocok).toBe(false);
    }
    expect(nilaiHasilCek(p, { ditemukan: false, pasti: true })).toBeNull();
  });

  it("statusSama: payload LAINNYA setara GET menunggu", () => {
    expect(statusSama("PAID", "PAID")).toBe(true);
    expect(statusSama("PAID", "MENUNGGU")).toBe(false);
    expect(statusSama("EXPIRED", "PAID")).toBe(false);
    expect(statusSama("LAINNYA", "MENUNGGU")).toBe(true);
    expect(statusSama("LAINNYA", "PAID")).toBe(false);
  });

  it("kategoriRekon", () => {
    const g = (o: Partial<KonfirmasiGateway>) => paid(o);
    expect(kategoriRekon({ status: "MENUNGGU" }, g({}), true)).toBe("PERLU_CEK");
    expect(kategoriRekon({ status: "KEDALUWARSA" }, g({}), true)).toBe("PERLU_CEK");
    expect(kategoriRekon({ status: "LUNAS" }, g({}), false)).toBe("SAMA");
    expect(kategoriRekon({ status: "LUNAS" }, g({ cocok: false }), false)).toBe("PERLU_CEK");
    expect(kategoriRekon({ status: "LUNAS" }, g({ status: "EXPIRED" }), false)).toBe(
      "LUNAS_TIDAK_DIKONFIRMASI",
    );
    expect(kategoriRekon({ status: "LUNAS_TERLAMBAT" }, null, false)).toBe(
      "LUNAS_TIDAK_DIKONFIRMASI",
    );
    expect(kategoriRekon({ status: "MENUNGGU" }, g({ status: "EXPIRED" }), true)).toBe("PERLU_CEK");
    expect(kategoriRekon({ status: "MENUNGGU" }, g({ status: "MENUNGGU" }), true)).toBe(
      "MASIH_TERBUKA_LEWAT_TTL",
    );
    expect(kategoriRekon({ status: "MENUNGGU" }, null, true)).toBe("SAMA");
    expect(kategoriRekon({ status: "GAGAL" }, g({ status: "FAILED" }), true)).toBe("SAMA");
  });
});

describe("LayananKonfirmasi", () => {
  class RepoPalsu implements RepoKonfirmasi {
    p: PembayaranUntukKonfirmasi | null = {
      id: ID,
      invoiceId: ID,
      metode: "QRIS",
      kanal: null,
      jumlahRp: 100,
      status: "MENUNGGU",
      xenditRef: "pr-ref-db",
    };
    readonly terapkanMasuk: MasukanTerapkan[] = [];
    readonly cek: string[] = [];
    yatim = 0;
    cariPembayaran() {
      return Promise.resolve(this.p);
    }
    readonly tercatat = new Set<string>();
    readonly refBeda: string[] = [];
    catatYatim() {
      this.yatim++;
      return Promise.resolve({ baru: this.yatim === 1, jumlahJamIni: this.yatim === 1 ? 1 : 0 });
    }
    eventTercatat(_g: string, id: string) {
      return Promise.resolve(this.tercatat.has(id));
    }
    tinjauanRefBeda(_p: string, ref: string) {
      this.refBeda.push(ref);
      return Promise.resolve({ baru: this.refBeda.length === 1 });
    }
    terapkan(m: MasukanTerapkan) {
      this.terapkanMasuk.push(m);
      return Promise.resolve({
        hasil: "DIPROSES" as const,
        aksi: "LUNAS" as const,
        eventDuplikat: false,
        danaDitahan: false,
      });
    }
    jadwalkanCek(id: string) {
      this.cek.push(id);
      return Promise.resolve();
    }
  }
  const gw = (h: () => Promise<HasilCekStatus>) => {
    const rujukan: unknown[] = [];
    const g: PaymentGateway = {
      nama: "palsu",
      mode: "test",
      kanalVa: [],
      buatPembayaran: () => Promise.reject(new Error("tidak dipakai")),
      cekStatus: (r) => {
        rujukan.push(r);
        return h();
      },
      batalkan: () => Promise.resolve(),
      kedaluwarsakan: () => Promise.resolve(),
    };
    return { g, rujukan };
  };
  const st = (o: Partial<StatusGateway> = {}): HasilCekStatus => ({
    ditemukan: true,
    statusNormal: "PAID",
    jumlahRp: 100,
    mataUang: "IDR",
    externalId: ID,
    metode: "QRIS",
    kanal: null,
    paidAt: TTL,
    xenditRef: "pr-ref-db",
    instruksi: null,
    ...o,
  });
  const ev = (o: Partial<EventWebhook> = {}): EventWebhook => ({
    gateway: "xendit",
    eventIdGateway: "wh:1",
    externalId: ID.toUpperCase(),
    status: "PAID",
    jenisProduk: "QR",
    refGateway: null,
    payloadRedaksi: {},
    ...o,
  });

  it("GET memakai xendit_ref dari DB; status sama → terapkan dengan event & waktu terima", async () => {
    const repo = new RepoPalsu();
    const { g, rujukan } = gw(() => Promise.resolve(st()));
    const l = new LayananKonfirmasi({ repo, gateway: g });
    const diterima = new Date("2026-12-01T09:00:00Z");
    expect(await l.prosesWebhook(ev(), diterima)).toEqual({ http: 200, hasil: "DIPROSES" });
    expect(rujukan).toEqual([{ pembayaranId: ID, xenditRef: "pr-ref-db" }]);
    expect(repo.terapkanMasuk[0]).toMatchObject({ diterimaPada: diterima, pembayaranId: ID });
    expect(repo.terapkanMasuk[0]?.event?.eventIdGateway).toBe("wh:1");
  });

  it("W5b: payload PAID, GET menunggu → 503 + cek; payload EXPIRED, GET PAID → 200 + cek; GET menunggu & payload EXPIRED → 200 tanpa cek", async () => {
    const repo = new RepoPalsu();
    let s = st({ statusNormal: "MENUNGGU", paidAt: null });
    const { g } = gw(() => Promise.resolve(s));
    const l = new LayananKonfirmasi({ repo, gateway: g });
    expect(await l.prosesWebhook(ev(), new Date())).toEqual({ http: 503, hasil: "STATUS_BEDA" });
    expect(repo.cek).toEqual([ID]);
    s = st();
    expect(await l.prosesWebhook(ev({ status: "EXPIRED" }), new Date())).toEqual({
      http: 200,
      hasil: "STATUS_BEDA",
    });
    expect(repo.cek).toEqual([ID, ID]);
    s = st({ statusNormal: "MENUNGGU", paidAt: null });
    expect(await l.prosesWebhook(ev({ status: "EXPIRED" }), new Date())).toEqual({
      http: 200,
      hasil: "STATUS_BEDA",
    });
    expect(repo.cek).toHaveLength(2);
    expect(repo.terapkanMasuk).toHaveLength(0);
  });

  it("GET gagal → 503 tanpa terapkan; tidak ditemukan + payload PAID → 503 + cek; PAID tanpa paid_at → 503", async () => {
    const repo = new RepoPalsu();
    let h: () => Promise<HasilCekStatus> = () => Promise.reject(new GalatGateway("TIMEOUT", "uji"));
    const { g } = gw(() => h());
    const l = new LayananKonfirmasi({ repo, gateway: g });
    expect(await l.prosesWebhook(ev(), new Date())).toEqual({ http: 503, hasil: "GATEWAY_GAGAL" });
    // M1: GET gagal → job cek durable untuk SEMUA status payload.
    expect(await l.prosesWebhook(ev({ status: "EXPIRED" }), new Date())).toEqual({
      http: 503,
      hasil: "GATEWAY_GAGAL",
    });
    expect(repo.cek).toEqual([ID, ID]);
    h = () => Promise.resolve({ ditemukan: false, pasti: true });
    expect((await l.prosesWebhook(ev(), new Date())).http).toBe(503);
    h = () => Promise.resolve(st({ paidAt: null }));
    expect(await l.prosesWebhook(ev(), new Date())).toEqual({ http: 503, hasil: "GATEWAY_GAGAL" });
    expect(repo.terapkanMasuk).toHaveLength(0);
    // Galat non-gateway tetap dilempar (rute → 5xx).
    h = () => Promise.reject(new Error("bug"));
    await expect(l.prosesWebhook(ev(), new Date())).rejects.toThrow("bug");
  });

  it("L1: event tercatat / status DB final sama dengan payload → DUPLIKAT tanpa GET", async () => {
    const repo = new RepoPalsu();
    const { g, rujukan } = gw(() => Promise.resolve(st()));
    const l = new LayananKonfirmasi({ repo, gateway: g });
    repo.tercatat.add("wh:1");
    expect(await l.prosesWebhook(ev(), new Date())).toEqual({ http: 200, hasil: "DUPLIKAT" });
    repo.tercatat.clear();
    for (const [status, db] of [
      ["PAID", "LUNAS"],
      ["PAID", "LUNAS_TERLAMBAT"],
      ["PAID", "NOMINAL_TIDAK_COCOK"],
      ["EXPIRED", "KEDALUWARSA"],
      ["FAILED", "GAGAL"],
    ] as const) {
      repo.p = { ...(repo.p ?? ({} as PembayaranUntukKonfirmasi)), status: db };
      expect(await l.prosesWebhook(ev({ status }), new Date())).toEqual({
        http: 200,
        hasil: "DUPLIKAT",
      });
    }
    expect(rujukan).toHaveLength(0);
    // PAID untuk pembayaran KEDALUWARSA tetap GET (bisa jadi bayar terlambat).
    repo.p = { ...(repo.p ?? ({} as PembayaranUntukKonfirmasi)), status: "KEDALUWARSA" };
    await l.prosesWebhook(ev(), new Date());
    expect(rujukan).toHaveLength(1);
  });

  it("payload PAID dengan payment_request_id ≠ xendit_ref DB → tinjauan + alert; GET tetap ref DB", async () => {
    const repo = new RepoPalsu();
    const { g, rujukan } = gw(() => Promise.resolve(st()));
    const dicatat: { jenis: string; alert?: boolean }[] = [];
    const l = new LayananKonfirmasi({ repo, gateway: g, catat: (p) => dicatat.push(p) });
    await l.prosesWebhook(ev({ refGateway: "pr-lain" }), new Date());
    expect(repo.refBeda).toEqual(["pr-lain"]);
    expect(dicatat).toContainEqual(expect.objectContaining({ jenis: "REF_BEDA", alert: true }));
    expect(rujukan).toEqual([{ pembayaranId: ID, xenditRef: "pr-ref-db" }]);
    await l.prosesWebhook(ev({ refGateway: "pr-ref-db" }), new Date());
    expect(repo.refBeda).toHaveLength(1);
    // N1: pembayaran sudah LUNAS (jalan pintas L1) → tinjauan TETAP ditulis sebelum DUPLIKAT, tanpa GET.
    repo.p = { ...(repo.p ?? ({} as PembayaranUntukKonfirmasi)), status: "LUNAS" };
    const getSebelum = rujukan.length;
    expect(await l.prosesWebhook(ev({ refGateway: "pr-lain-2" }), new Date())).toEqual({
      http: 200,
      hasil: "DUPLIKAT",
    });
    expect(repo.refBeda).toEqual(["pr-lain", "pr-lain-2"]);
    expect(rujukan).toHaveLength(getSebelum);
    // Alert hanya untuk bucket baru (agregat per pembayaran per jam).
    expect(dicatat.filter((p) => p.jenis === "REF_BEDA").map((p) => p.alert)).toEqual([
      true,
      false,
    ]);
  });

  it("yatim: tanpa GET; kedua kali DUPLIKAT", async () => {
    const repo = new RepoPalsu();
    repo.p = null;
    const { g, rujukan } = gw(() => Promise.resolve(st()));
    const l = new LayananKonfirmasi({ repo, gateway: g });
    expect(await l.prosesWebhook(ev(), new Date())).toEqual({ http: 200, hasil: "YATIM" });
    expect(await l.prosesWebhook(ev({ externalId: "bukan-uuid" }), new Date())).toEqual({
      http: 200,
      hasil: "DUPLIKAT",
    });
    expect(rujukan).toHaveLength(0);
  });

  it("cek: tanpa event; galat gateway dilempar (retry pg-boss); menunggu → tanpa terapkan", async () => {
    const repo = new RepoPalsu();
    let h: () => Promise<HasilCekStatus> = () => Promise.resolve(st());
    const { g } = gw(() => h());
    const l = new LayananKonfirmasi({ repo, gateway: g });
    expect(await l.cek(ID)).toEqual({ hasil: "DIPROSES", aksi: "LUNAS" });
    expect(repo.terapkanMasuk[0]).toMatchObject({ event: null, diterimaPada: null });
    h = () => Promise.resolve(st({ statusNormal: "MENUNGGU", paidAt: null }));
    expect(await l.cek(ID)).toEqual({ hasil: "MASIH_MENUNGGU" });
    h = () => Promise.reject(new GalatGateway("GATEWAY_5XX", "uji"));
    await expect(l.cek(ID)).rejects.toBeInstanceOf(GalatGateway);
    expect(await l.cek("bukan-uuid")).toEqual({ hasil: "TIDAK_ADA" });
    expect(repo.terapkanMasuk).toHaveLength(1);
  });
});
