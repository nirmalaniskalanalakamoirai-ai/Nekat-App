// Tes integrasi promo (T-032) terhadap PostgreSQL NYATA: migrasi 0013 (kolom, izin, trigger), repo admin
// (kunci optimistik, β wajib untuk aktif, rujukan cakupan, log_admin + log_audit), kuota (race N paralel
// tidak melebihi kuota, idempoten, per akun, satu diskon per tagihan), pelepasan otomatis saat tagihan
// KEDALUWARSA/DIBATALKAN dan TERPAKAI saat LUNAS (termasuk tagihan gabungan K-37).
// Jalan bila DATABASE_URL_TEST diisi. Database sementara per run. SEMUA DATA & ANGKA FIKTIF.
import { randomBytes } from "node:crypto";
import type { DataAturanDiskonAdmin, DataAturanGratisOngkirAdmin } from "@nekat/domain";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  buatDb,
  buatKuotaPromo,
  buatRepoAdminPromo,
  buatRepoPromoKatalog,
  GalatRepoAdmin,
  jalankanMigrasi,
  jalankanSeed,
  KUNCI_KONFIG_PROMO,
  tutupDb,
  type Db,
  type KonteksLog,
} from "./index.js";

const URL_ADMIN = process.env["DATABASE_URL_TEST"];

describe.skipIf(!URL_ADMIN)("promo T-032 (PostgreSQL nyata)", () => {
  let db: Db;
  const namaDb = `nekat_uji_promo_${randomBytes(4).toString("hex")}`;
  const id: Record<string, string> = {};
  const v = (k: string) => id[k] ?? "";
  const q = async (s: string) => (await db.$client.query<Record<string, unknown>>(s)).rows;
  const satu = async (s: string) => String((await q(s))[0]?.["id"]);
  let log: KonteksLog;
  let nomorHp = 81600000000 + Math.floor(Math.random() * 1_000_000);
  let nomorKode = Math.floor(Math.random() * 100_000);

  const galat = async (p: Promise<unknown>) => {
    try {
      await p;
    } catch (e) {
      if (e instanceof GalatRepoAdmin) return e.kode;
      throw e;
    }
    return "TIDAK_GAGAL";
  };
  const kodePg = async (p: Promise<unknown>) => {
    try {
      await p;
    } catch (e) {
      return (e as { code?: string }).code ?? "?";
    }
    return "TIDAK_GAGAL";
  };

  const kodeLink = () => {
    const abjad = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let n = nomorKode++;
    let s = "";
    for (let i = 0; i < 6; i++) {
      s += abjad[n % abjad.length] ?? "A";
      n = Math.floor(n / abjad.length);
    }
    return s;
  };
  const buatAkun = () =>
    satu(`INSERT INTO akun (nomor_hp_e164, hp_hmac, hp_hmac_kunci_versi, hp_terverifikasi_pada)
          VALUES ('+62${String(nomorHp++)}', '\\x${randomBytes(16).toString("hex")}', 1, now()) RETURNING id`);

  /** Grup TAGIHAN_TERBIT + peserta + tagihan DITERBITKAN (nilai fiktif). */
  /** `anggota`: akun lain yang ikut sebagai peserta aktif di tagihan yang sama (bukan pembayar). */
  async function buatTagihan(akunId?: string, anggota?: string) {
    const akun = akunId ?? (await buatAkun());
    const g =
      await satu(`INSERT INTO grup (kode_link, host_akun_id, zona_id, slot_kirim_id, gudang_id)
      VALUES ('${kodeLink()}', '${akun}', '${v("zona")}', '${v("slot")}', '${v("gudang")}') RETURNING id`);
    const k = await satu(
      `INSERT INTO keranjang (akun_id, grup_id, status) VALUES ('${akun}', '${g}', 'DIPAKAI_GRUP') RETURNING id`,
    );
    const p = await satu(`INSERT INTO peserta_grup (grup_id, akun_id, keranjang_id, peran, status)
      VALUES ('${g}', '${akun}', '${k}', 'HOST', 'MENUNGGU_BAYAR') RETURNING id`);
    let pa: string | null = null;
    if (anggota) {
      const ka = await satu(
        `INSERT INTO keranjang (akun_id, grup_id, status) VALUES ('${anggota}', '${g}', 'DIPAKAI_GRUP') RETURNING id`,
      );
      pa = await satu(`INSERT INTO peserta_grup (grup_id, akun_id, keranjang_id, peran, status)
        VALUES ('${g}', '${anggota}', '${ka}', 'ANGGOTA', 'MENUNGGU_BAYAR') RETURNING id`);
    }
    await q(
      `UPDATE grup SET tagihan_diterbitkan_pada = now(), status = 'TAGIHAN_TERBIT' WHERE id = '${g}'`,
    );
    const inv =
      await satu(`INSERT INTO invoice (nomor, grup_id, pembayar_akun_id, diterbitkan_pada, ttl_menit,
        kedaluwarsa_pada, subtotal_barang_rp, total_rp, saldo_dipakai_rp, sisa_bayar_rp)
      VALUES ('INV-${randomBytes(4).toString("hex")}', '${g}', '${akun}', date_trunc('second', now()), 60,
        date_trunc('second', now()) + interval '60 minutes', 1000, 1000, 0, 1000) RETURNING id`);
    await q(
      `INSERT INTO invoice_peserta (invoice_id, peserta_id, grup_id) VALUES ('${inv}', '${p}', '${g}')`,
    );
    if (pa) {
      await q(
        `INSERT INTO invoice_peserta (invoice_id, peserta_id, grup_id) VALUES ('${inv}', '${pa}', '${g}')`,
      );
    }
    return { akun, grup: g, invoice: inv, peserta: p };
  }

  const AWAL = new Date(Date.now() - 86_400_000);
  const AKHIR = new Date(Date.now() + 86_400_000);
  const diskon = (ubah: Partial<DataAturanDiskonAdmin> = {}): DataAturanDiskonAdmin => ({
    nama: "Diskon uji",
    labelTampil: null,
    jenis: "PERSEN",
    nilaiBp: null,
    nilaiRp: null,
    cakupanJenis: "SEMUA",
    cakupanIds: [],
    level: null,
    minimalBelanjaRp: null,
    berlakuMulai: AWAL,
    berlakuSampai: AKHIR,
    kuota: null,
    maksPerAkun: null,
    aktif: false,
    ...ubah,
  });
  const gratis = (
    ubah: Partial<DataAturanGratisOngkirAdmin> = {},
  ): DataAturanGratisOngkirAdmin => ({
    nama: "Gratis ongkir uji",
    minimalBelanjaRp: null,
    zonaId: null,
    level: null,
    berlakuMulai: AWAL,
    berlakuSampai: AKHIR,
    subsidiJenis: "PENUH",
    subsidiMaksRp: null,
    kuota: null,
    maksPerAkun: null,
    aktif: false,
    ...ubah,
  });

  beforeAll(async () => {
    const a = buatDb(URL_ADMIN ?? "");
    await a.$client.query(`CREATE DATABASE ${namaDb}`);
    await tutupDb(a);
    const u = new URL(URL_ADMIN ?? "");
    u.pathname = `/${namaDb}`;
    db = buatDb(u.toString());
    await jalankanMigrasi(db);
    await jalankanSeed(db);
    id["admin"] = await satu(`INSERT INTO admin (nama, nomor_hp_e164)
      VALUES ('Admin Uji', '+6281300000032') RETURNING id`);
    log = { adminId: v("admin"), izinKode: "promo.ubah", ipHmac: null, alasan: "uji" };
    id["gudang"] = await satu(
      "INSERT INTO gudang (kode_konfig, nama, jenis) VALUES ('g-promo', 'Pusat', 'PUSAT') RETURNING id",
    );
    id["zona"] = await satu(`INSERT INTO zona (kode_konfig, nama_kelurahan, gudang_id)
      VALUES ('z-promo', 'Kelurahan Uji', '${v("gudang")}') RETURNING id`);
    id["dp"] = await satu(`INSERT INTO drop_point (kode_konfig, zona_id, gudang_id, nama, jam_ambil)
      VALUES ('dp-promo', '${v("zona")}', '${v("gudang")}', 'DP Uji', '08.00–20.00') RETURNING id`);
    await q(
      `UPDATE zona SET drop_point_pusat_id = '${v("dp")}', aktif = true WHERE id = '${v("zona")}'`,
    );
    id["slot"] = await satu(`INSERT INTO slot_kirim (zona_id, tanggal, mulai, selesai, cut_off_pada)
      VALUES ('${v("zona")}', '2026-12-30', '09:00', '12:00', '2026-12-29T00:00:00Z') RETURNING id`);
  }, 60_000);

  afterAll(async () => {
    await tutupDb(db);
    const a = buatDb(URL_ADMIN ?? "");
    await a.$client.query(`DROP DATABASE IF EXISTS ${namaDb} WITH (FORCE)`);
    await tutupDb(a);
  });

  it("0013: kolom baru kosong bawaan, izin promo.ubah untuk owner & admin, tanpa aturan/angka di seed", async () => {
    const izin = await q(
      "SELECT peran_kode FROM peran_izin WHERE izin_kode = 'promo.ubah' ORDER BY peran_kode",
    );
    // T-072 AG-01: operasional_senior = izin admin.
    expect(izin.map((x) => x["peran_kode"])).toEqual(["admin", "operasional_senior", "owner"]);
    expect(await q("SELECT 1 FROM aturan_diskon")).toHaveLength(0);
    expect(await q("SELECT 1 FROM aturan_gratis_ongkir")).toHaveLength(0);
    expect(
      await q(`SELECT 1 FROM konfigurasi WHERE kunci = '${KUNCI_KONFIG_PROMO.batasBawahBp}'`),
    ).toHaveLength(0);
    expect(
      await kodePg(
        q(`INSERT INTO aturan_diskon (nama, jenis, berlaku_mulai, berlaku_sampai, minimal_belanja_rp)
        VALUES ('x', 'PERSEN', now(), now() + interval '1 day', 0)`),
      ),
    ).toBe("23514");
  });

  it("admin: aktif tanpa β ditolak; nonaktif kosong boleh; β diatur dengan kunci optimistik + log", async () => {
    const repo = buatRepoAdminPromo(db);
    expect(await galat(repo.buatDiskon(diskon({ aktif: true, nilaiBp: 1_000 }), log))).toBe(
      "DITOLAK",
    );
    id["d1"] = await repo.buatDiskon(diskon(), log);
    const k0 = await repo.konfigurasi();
    expect(k0).toEqual({ batasBawahBp: null, rusak: false, versi: null });
    expect(await galat(repo.aturKonfigurasi(500, "123", log))).toBe("KONFLIK");
    await repo.aturKonfigurasi(500, null, { ...log, izinKode: "konfigurasi.ubah" });
    const k1 = await repo.konfigurasi();
    expect(k1.batasBawahBp).toBe(500);
    expect(await galat(repo.aturKonfigurasi(600, null, log))).toBe("KONFLIK");
    expect(await galat(repo.aturKonfigurasi(500, k1.versi, log))).toBe("DITOLAK");
    expect(await galat(repo.aturKonfigurasi(-1, k1.versi, log))).toBe("DITOLAK");
    const aud = await q(
      "SELECT jenis, data FROM log_audit WHERE ref_jenis = 'konfigurasi' ORDER BY id",
    );
    expect(aud.map((x) => x["jenis"])).toEqual(["KONFIGURASI_PROMO_DIUBAH"]);

    // nilai rusak → dianggap belum diatur (gagal tertutup)
    await q(
      `UPDATE konfigurasi SET nilai = '"5%"'::jsonb WHERE kunci = '${KUNCI_KONFIG_PROMO.batasBawahBp}'`,
    );
    expect(await repo.konfigurasi()).toMatchObject({ batasBawahBp: null, rusak: true });
    await q(
      `UPDATE konfigurasi SET nilai = '500'::jsonb WHERE kunci = '${KUNCI_KONFIG_PROMO.batasBawahBp}'`,
    );
  });

  it("admin: ubah dengan versi, KONFLIK ABA, rujukan cakupan, kuota ≥ terpakai, log_admin + log_audit", async () => {
    const repo = buatRepoAdminPromo(db);
    const d1 = await repo.ambilDiskon(v("d1"));
    expect(d1).not.toBeNull();
    const versi = d1?.versi ?? "";
    await repo.ubahDiskon(
      v("d1"),
      diskon({ aktif: true, nilaiBp: 1_250, labelTampil: "Hemat" }),
      versi,
      log,
    );
    expect(await galat(repo.ubahDiskon(v("d1"), diskon({ nilaiBp: 1 }), versi, log))).toBe(
      "KONFLIK",
    );
    const d2 = await repo.ambilDiskon(v("d1"));
    expect(d2).toMatchObject({ nilaiBp: 1_250, aktif: true, labelTampil: "Hemat", terpakai: 0 });
    const r = await q(`SELECT nilai_persen::text AS p FROM aturan_diskon WHERE id = '${v("d1")}'`);
    expect(r[0]?.["p"]).toBe("12.5000");
    expect(
      await galat(
        repo.ubahDiskon(
          v("d1"),
          diskon({ aktif: true, nilaiBp: 1_250, labelTampil: "Hemat" }),
          d2?.versi ?? "",
          log,
        ),
      ),
    ).toBe("DITOLAK");
    expect(
      await galat(
        repo.buatDiskon(
          diskon({ cakupanJenis: "PRODUK", cakupanIds: ["00000000-0000-7000-8000-000000000000"] }),
          log,
        ),
      ),
    ).toBe("DITOLAK");
    expect(
      await galat(repo.ubahDiskon("00000000-0000-7000-8000-000000000000", diskon(), "1", log)),
    ).toBe("TIDAK_ADA");

    const la = await q(
      `SELECT izin_kode, sebelum, sesudah, alasan FROM log_admin WHERE entitas_jenis = 'aturan_diskon' AND entitas_id = '${v("d1")}' ORDER BY id`,
    );
    expect(la).toHaveLength(2);
    expect(la[0]).toMatchObject({ izin_kode: "promo.ubah", sebelum: null, alasan: "uji" });
    expect(la[1]?.["sesudah"]).toMatchObject({ nilaiBp: 1_250, aktif: true });
    const au = await q(
      `SELECT jenis, aktor FROM log_audit WHERE ref_jenis = 'aturan_diskon' AND ref_id = '${v("d1")}' ORDER BY id`,
    );
    expect(au.map((x) => x["jenis"])).toEqual(["PROMO_DISKON_DIBUAT", "PROMO_DISKON_DIUBAH"]);

    // gratis ongkir: buat/ubah + zona tidak ada → TIDAK_ADA
    id["g1"] = await repo.buatGratisOngkir(gratis({ aktif: true, zonaId: v("zona") }), log);
    expect(
      await galat(
        repo.buatGratisOngkir(gratis({ zonaId: "00000000-0000-7000-8000-000000000000" }), log),
      ),
    ).toBe("TIDAK_ADA");
    const g1 = await repo.ambilGratisOngkir(v("g1"));
    await repo.ubahGratisOngkir(
      v("g1"),
      gratis({ aktif: true, zonaId: v("zona"), subsidiJenis: "MAKS", subsidiMaksRp: 7_000 }),
      g1?.versi ?? "",
      log,
    );
    expect(await repo.ambilGratisOngkir(v("g1"))).toMatchObject({
      subsidiJenis: "MAKS",
      subsidiMaksRp: 7_000,
    });

    // aturan tidak bisa dihapus (nonaktifkan saja)
    expect(await kodePg(q(`DELETE FROM aturan_diskon WHERE id = '${v("d1")}'`))).toBe("42501");
  });

  it("katalog: hanya aturan aktif yang belum berakhir; id zona dari kode", async () => {
    const repo = buatRepoPromoKatalog(db);
    const aktif = await repo.aturanDiskonAktif();
    expect(aktif.map((x) => x.id)).toEqual([v("d1")]);
    expect(await repo.idZona("z-promo")).toBe(v("zona"));
    expect(await repo.idZona("z-tidak-ada")).toBeNull();
    expect((await repo.konfigurasi()).batasBawahBp).toBe(500);
  });

  it("kuota: N reservasi PARALEL tidak melebihi kuota; idempoten; terpakai = Σ reservasi hidup", async () => {
    const repo = buatRepoAdminPromo(db);
    const kuota = buatKuotaPromo();
    id["dk"] = await repo.buatDiskon(diskon({ aktif: true, nilaiBp: 500, kuota: 5 }), log);
    const N = 24;
    const tagihan = await Promise.all(Array.from({ length: N }, () => buatTagihan()));
    // Koneksi pool terpisah per permintaan → benar-benar bersaing di DB.
    const hasil = await Promise.all(
      tagihan.map((t) =>
        kuota.reservasi(db, {
          jenis: "DISKON",
          aturanId: v("dk"),
          invoiceId: t.invoice,
          akunId: t.akun,
        }),
      ),
    );
    const ok = hasil.filter((h) => h.ok);
    expect(ok).toHaveLength(5);
    expect(hasil.filter((h) => !h.ok).every((h) => h.alasan === "KUOTA_HABIS")).toBe(true);
    const [a] = await q(`SELECT terpakai FROM aturan_diskon WHERE id = '${v("dk")}'`);
    expect(a?.["terpakai"]).toBe(5);
    const [n] = await q(
      `SELECT count(*)::int AS n FROM pemakaian_promo WHERE aturan_diskon_id = '${v("dk")}' AND status = 'DIRESERVASI'`,
    );
    expect(n?.["n"]).toBe(5);

    // Idempoten: ulang untuk tagihan yang sudah berhasil → sama, terpakai tetap.
    const iMenang = hasil.findIndex((h) => h.ok);
    const tMenang = tagihan[iMenang];
    if (!tMenang) throw new Error("tidak ada pemenang");
    const ulang = await Promise.all(
      [1, 2, 3].map(() =>
        kuota.reservasi(db, {
          jenis: "DISKON",
          aturanId: v("dk"),
          invoiceId: tMenang.invoice,
          akunId: tMenang.akun,
        }),
      ),
    );
    expect(ulang.every((h) => h.ok && !h.baru)).toBe(true);
    expect(
      (await q(`SELECT terpakai FROM aturan_diskon WHERE id = '${v("dk")}'`))[0]?.["terpakai"],
    ).toBe(5);

    // Kedaluwarsa → dilepas otomatis (trigger), kuota bisa dipakai tagihan lain.
    await q(`UPDATE invoice SET status = 'KEDALUWARSA' WHERE id = '${tMenang.invoice}'`);
    expect(
      (await q(`SELECT terpakai FROM aturan_diskon WHERE id = '${v("dk")}'`))[0]?.["terpakai"],
    ).toBe(4);
    expect(
      (await q(`SELECT status FROM pemakaian_promo WHERE invoice_id = '${tMenang.invoice}'`))[0]?.[
        "status"
      ],
    ).toBe("DILEPAS");
    // Reservasi ulang untuk tagihan yang sudah kedaluwarsa ditolak.
    const r2 = await kuota.reservasi(db, {
      jenis: "DISKON",
      aturanId: v("dk"),
      invoiceId: tMenang.invoice,
      akunId: tMenang.akun,
    });
    expect(r2).toEqual({ ok: false, alasan: "TAGIHAN_TIDAK_AKTIF" });
    const kalah = tagihan.find((_, i) => !hasil[i]?.ok);
    if (!kalah) throw new Error("tidak ada yang kalah");
    const r3 = await kuota.reservasi(db, {
      jenis: "DISKON",
      aturanId: v("dk"),
      invoiceId: kalah.invoice,
      akunId: kalah.akun,
    });
    expect(r3).toMatchObject({ ok: true, baru: true });

    // LUNAS → TERPAKAI (terpakai tidak berubah); DIBATALKAN pada yang lain → dilepas.
    await q(
      `UPDATE invoice SET status = 'LUNAS', lunas_pada = now() WHERE id = '${kalah.invoice}'`,
    );
    expect(
      (await q(`SELECT status FROM pemakaian_promo WHERE invoice_id = '${kalah.invoice}'`))[0]?.[
        "status"
      ],
    ).toBe("TERPAKAI");
    expect(
      (await q(`SELECT terpakai FROM aturan_diskon WHERE id = '${v("dk")}'`))[0]?.["terpakai"],
    ).toBe(5);
    const lain = tagihan.find((t, i) => hasil[i]?.ok && t !== tMenang);
    if (!lain) throw new Error("tidak ada");
    await q(`UPDATE invoice SET status = 'DIBATALKAN' WHERE id = '${lain.invoice}'`);
    expect(
      (await q(`SELECT terpakai FROM aturan_diskon WHERE id = '${v("dk")}'`))[0]?.["terpakai"],
    ).toBe(4);

    // Kuota tidak bisa diturunkan di bawah terpakai (domain/repo + CHECK DB).
    const dk = await repo.ambilDiskon(v("dk"));
    expect(
      await galat(
        repo.ubahDiskon(
          v("dk"),
          diskon({ aktif: true, nilaiBp: 500, kuota: 3 }),
          dk?.versi ?? "",
          log,
        ),
      ),
    ).toBe("DITOLAK");
    expect(
      await kodePg(q(`UPDATE aturan_diskon SET terpakai = kuota + 1 WHERE id = '${v("dk")}'`)),
    ).toBe("23514");
  }, 60_000);

  it("kuota: maks per akun (paralel), satu diskon per tagihan (P-15), aturan nonaktif/di luar periode", async () => {
    const repo = buatRepoAdminPromo(db);
    const kuota = buatKuotaPromo();
    id["dm"] = await repo.buatDiskon(diskon({ aktif: true, nilaiBp: 100, maksPerAkun: 2 }), log);
    const akun = await buatAkun();
    const tagihan = await Promise.all(Array.from({ length: 6 }, () => buatTagihan(akun)));
    const hasil = await Promise.all(
      tagihan.map((t) =>
        kuota.reservasi(db, {
          jenis: "DISKON",
          aturanId: v("dm"),
          invoiceId: t.invoice,
          akunId: akun,
        }),
      ),
    );
    expect(hasil.filter((h) => h.ok)).toHaveLength(2);
    expect(hasil.filter((h) => !h.ok && h.alasan === "BATAS_PER_AKUN_TERCAPAI")).toHaveLength(4);
    expect((await kuota.pemakaianAkun(db, akun, "DISKON")).get(v("dm"))).toBe(2);

    // Tagihan yang sudah punya diskon dm tidak bisa memakai diskon lain.
    const tOk = tagihan[hasil.findIndex((h) => h.ok)];
    if (!tOk) throw new Error("x");
    id["dlain"] = await repo.buatDiskon(diskon({ aktif: true, nilaiBp: 100 }), log);
    expect(
      await kuota.reservasi(db, {
        jenis: "DISKON",
        aturanId: v("dlain"),
        invoiceId: tOk.invoice,
        akunId: akun,
      }),
    ).toEqual({ ok: false, alasan: "SUDAH_ADA_PROMO_LAIN" });
    // … tetapi gratis ongkir boleh berdampingan (jenis promo berbeda, DS-01).
    expect(
      await kuota.reservasi(db, {
        jenis: "GRATIS_ONGKIR",
        aturanId: v("g1"),
        invoiceId: tOk.invoice,
        akunId: akun,
      }),
    ).toMatchObject({ ok: true, baru: true });
    expect(
      (await q(`SELECT terpakai FROM aturan_gratis_ongkir WHERE id = '${v("g1")}'`))[0]?.[
        "terpakai"
      ],
    ).toBe(1);
    // Tagihan kedaluwarsa → trigger melepas keduanya (diskon & gratis ongkir).
    await q(`UPDATE invoice SET status = 'KEDALUWARSA' WHERE id = '${tOk.invoice}'`);
    expect(
      (await q(`SELECT terpakai FROM aturan_gratis_ongkir WHERE id = '${v("g1")}'`))[0]?.[
        "terpakai"
      ],
    ).toBe(0);

    id["dnon"] = await repo.buatDiskon(diskon({ nilaiBp: 100 }), log);
    const t = await buatTagihan();
    expect(
      await kuota.reservasi(db, {
        jenis: "DISKON",
        aturanId: v("dnon"),
        invoiceId: t.invoice,
        akunId: t.akun,
      }),
    ).toEqual({
      ok: false,
      alasan: "ATURAN_TIDAK_BERLAKU",
    });
    id["dlewat"] = await repo.buatDiskon(
      diskon({
        aktif: true,
        nilaiBp: 100,
        berlakuMulai: new Date(Date.now() - 3 * 86_400_000),
        berlakuSampai: new Date(Date.now() - 86_400_000),
      }),
      log,
    );
    expect(
      await kuota.reservasi(db, {
        jenis: "DISKON",
        aturanId: v("dlewat"),
        invoiceId: t.invoice,
        akunId: t.akun,
      }),
    ).toEqual({
      ok: false,
      alasan: "ATURAN_TIDAK_BERLAKU",
    });
    expect(
      await kuota.reservasi(db, {
        jenis: "DISKON",
        aturanId: "00000000-0000-7000-8000-000000000000",
        invoiceId: t.invoice,
        akunId: t.akun,
      }),
    ).toEqual({ ok: false, alasan: "ATURAN_TIDAK_ADA" });
  }, 60_000);

  it("dua diskon BERBEDA untuk tagihan yang sama secara paralel → tepat satu (P-15)", async () => {
    const repo = buatRepoAdminPromo(db);
    const kuota = buatKuotaPromo();
    const lain = await Promise.all(
      [1, 2, 3, 4].map(() => repo.buatDiskon(diskon({ aktif: true, nilaiBp: 100 }), log)),
    );
    for (let ulang = 0; ulang < 5; ulang++) {
      const t = await buatTagihan();
      const h = await Promise.all(
        lain.map((aturanId) =>
          kuota.reservasi(db, { jenis: "DISKON", aturanId, invoiceId: t.invoice, akunId: t.akun }),
        ),
      );
      expect(h.filter((x) => x.ok)).toHaveLength(1);
      expect(h.filter((x) => !x.ok).every((x) => x.alasan === "SUDAH_ADA_PROMO_LAIN")).toBe(true);
      const [n] = await q(
        `SELECT count(*)::int AS n FROM pemakaian_promo WHERE invoice_id = '${t.invoice}'`,
      );
      expect(n?.["n"]).toBe(1);
    }
    const r = await q(
      `SELECT sum(terpakai)::int AS s FROM aturan_diskon WHERE id IN (${lain.map((x) => `'${x}'`).join(",")})`,
    );
    expect(r[0]?.["s"]).toBe(5);
  }, 60_000);

  it("reservasi di dalam transaksi pemanggil: rollback pemanggil membatalkan reservasi", async () => {
    const kuota = buatKuotaPromo();
    const t = await buatTagihan();
    const sebelum = (await q(`SELECT terpakai FROM aturan_diskon WHERE id = '${v("dlain")}'`))[0]?.[
      "terpakai"
    ];
    await db
      .transaction(async (tx) => {
        const h = await kuota.reservasi(tx, {
          jenis: "DISKON",
          aturanId: v("dlain"),
          invoiceId: t.invoice,
          akunId: t.akun,
        });
        expect(h.ok).toBe(true);
        throw new Error("batal");
      })
      .catch(() => undefined);
    expect(
      (await q(`SELECT terpakai FROM aturan_diskon WHERE id = '${v("dlain")}'`))[0]?.["terpakai"],
    ).toBe(sebelum);
    expect(await q(`SELECT 1 FROM pemakaian_promo WHERE invoice_id = '${t.invoice}'`)).toHaveLength(
      0,
    );
  });

  /**
   * Tagihan gabungan (K-37) yang menggantikan `ids`, dalam SATU transaksi (urutan wajib: tagihan lama
   * DIGANTI dulu, lalu gabungan; constraint trigger memeriksa saat COMMIT).
   */
  async function gabungkan(grup: string, akun: string, ids: string[]): Promise<string> {
    const c = await db.$client.connect();
    try {
      await c.query("BEGIN");
      for (const x of ids) {
        await c.query(`UPDATE invoice_peserta SET aktif = false WHERE invoice_id = '${x}'`);
        await c.query(`UPDATE invoice SET status = 'DIGANTI' WHERE id = '${x}'`);
      }
      const r = await c.query<{
        id: string;
      }>(`INSERT INTO invoice (nomor, grup_id, pembayar_akun_id, gabungan,
          diterbitkan_pada, ttl_menit, kedaluwarsa_pada, menggantikan_invoice_ids, subtotal_barang_rp, total_rp,
          saldo_dipakai_rp, sisa_bayar_rp)
        VALUES ('INV-${randomBytes(4).toString("hex")}', '${grup}', '${akun}', true, now(), 60,
          now() + interval '30 minutes', ARRAY[${ids.map((x) => `'${x}'`).join(",")}]::uuid[], 1000, 1000, 0, 1000)
        RETURNING id`);
      await c.query("COMMIT");
      return String(r.rows[0]?.id);
    } catch (e) {
      await c.query("ROLLBACK");
      throw e;
    } finally {
      c.release();
    }
  }

  it("tagihan gabungan (K-37): reservasi tagihan lama ikut status tagihan pengganti", async () => {
    const kuota = buatKuotaPromo();
    const t = await buatTagihan();
    await kuota.reservasi(db, {
      jenis: "DISKON",
      aturanId: v("dlain"),
      invoiceId: t.invoice,
      akunId: t.akun,
    });
    const terpakai = async () =>
      (await q(`SELECT terpakai FROM aturan_diskon WHERE id = '${v("dlain")}'`))[0]?.["terpakai"];
    const awal = await terpakai();
    const gab = await gabungkan(t.grup, t.akun, [t.invoice]);
    expect(await terpakai()).toBe(awal); // DIGANTI tidak melepas
    await q(`UPDATE invoice SET status = 'KEDALUWARSA' WHERE id = '${gab}'`);
    expect(await terpakai()).toBe(Number(awal) - 1);
    expect(
      (await q(`SELECT status FROM pemakaian_promo WHERE invoice_id = '${t.invoice}'`))[0]?.[
        "status"
      ],
    ).toBe("DILEPAS");
  });

  it("K-37: tagihan gabungan tidak memakan kuota dua kali; bertingkat; lepas manual = trigger", async () => {
    const repo = buatRepoAdminPromo(db);
    const kuota = buatKuotaPromo();
    const d1 = await repo.buatDiskon(diskon({ aktif: true, nilaiBp: 100, kuota: 10 }), log);
    const d2 = await repo.buatDiskon(diskon({ aktif: true, nilaiBp: 200, kuota: 10 }), log);
    const total = async () =>
      (
        await q(`SELECT sum(terpakai)::int AS s FROM aturan_diskon WHERE id IN ('${d1}', '${d2}')`)
      )[0]?.["s"];

    const a = await buatTagihan();
    const r1 = await kuota.reservasi(db, {
      jenis: "DISKON",
      aturanId: d1,
      invoiceId: a.invoice,
      akunId: a.akun,
    });
    expect(r1.ok).toBe(true);
    const g = await gabungkan(a.grup, a.akun, [a.invoice]);
    // G mencoba D2 → ditolak (akun sudah punya D1 di rantai); D1 → memakai reservasi lama.
    expect(
      await kuota.reservasi(db, { jenis: "DISKON", aturanId: d2, invoiceId: g, akunId: a.akun }),
    ).toEqual({ ok: false, alasan: "SUDAH_ADA_PROMO_LAIN" });
    const r2 = await kuota.reservasi(db, {
      jenis: "DISKON",
      aturanId: d1,
      invoiceId: g,
      akunId: a.akun,
    });
    expect(r2).toEqual({ ok: true, baru: false, pemakaianId: r1.ok ? r1.pemakaianId : "" });
    expect(await total()).toBe(1);

    // Bertingkat: G diganti G2; G2 lewat tetap tidak menambah kuota; G2 kedaluwarsa melepas A.
    const g2 = await gabungkan(a.grup, a.akun, [g]);
    expect(
      (await kuota.reservasi(db, { jenis: "DISKON", aturanId: d1, invoiceId: g2, akunId: a.akun }))
        .ok,
    ).toBe(true);
    expect(await total()).toBe(1);
    await q(`UPDATE invoice SET status = 'KEDALUWARSA' WHERE id = '${g2}'`);
    expect(await total()).toBe(0);
    expect(
      (await q(`SELECT status FROM pemakaian_promo WHERE invoice_id = '${a.invoice}'`))[0]?.[
        "status"
      ],
    ).toBe("DILEPAS");

    // Bertingkat LUNAS → TERPAKAI sampai ke tagihan paling awal.
    const b = await buatTagihan();
    await kuota.reservasi(db, {
      jenis: "DISKON",
      aturanId: d2,
      invoiceId: b.invoice,
      akunId: b.akun,
    });
    const bg = await gabungkan(b.grup, b.akun, [b.invoice]);
    const bg2 = await gabungkan(b.grup, b.akun, [bg]);
    await q(`UPDATE invoice SET status = 'LUNAS', lunas_pada = now() WHERE id = '${bg2}'`);
    expect(
      (await q(`SELECT status FROM pemakaian_promo WHERE invoice_id = '${b.invoice}'`))[0]?.[
        "status"
      ],
    ).toBe("TERPAKAI");
    expect(await total()).toBe(1);

    // Reservasi rantai yang TIDAK dipakai G: dilepas sempit lewat `lepasPemakaian` (kontrak T-033).
    const c = await buatTagihan();
    const rc = await kuota.reservasi(db, {
      jenis: "DISKON",
      aturanId: d1,
      invoiceId: c.invoice,
      akunId: c.akun,
    });
    if (!rc.ok) throw new Error("reservasi c gagal");
    const cg = await gabungkan(c.grup, c.akun, [c.invoice]);
    expect(await total()).toBe(2);
    // Pemakaian di luar rantai cg tidak bisa dilepas lewat cg.
    const lain = await buatTagihan();
    const rl = await kuota.reservasi(db, {
      jenis: "DISKON",
      aturanId: d2,
      invoiceId: lain.invoice,
      akunId: lain.akun,
    });
    if (!rl.ok) throw new Error("reservasi lain gagal");
    expect(await kuota.lepasPemakaian(db, cg, rl.pemakaianId)).toBe(false);
    expect(await total()).toBe(3);
    expect(await kuota.lepasPemakaian(db, cg, rc.pemakaianId)).toBe(true);
    expect(await kuota.lepasPemakaian(db, cg, rc.pemakaianId)).toBe(false);
    expect(await total()).toBe(2);
    // Setelah dilepas, G boleh memakai diskon lain untuk akun itu.
    expect(
      (await kuota.reservasi(db, { jenis: "DISKON", aturanId: d2, invoiceId: cg, akunId: c.akun }))
        .ok,
    ).toBe(true);
    expect(await total()).toBe(3);
    // Tagihan yang sudah tidak aktif → ditolak (trigger yang melepas).
    await q(`UPDATE invoice SET status = 'KEDALUWARSA' WHERE id = '${lain.invoice}'`);
    expect(await kuota.lepasPemakaian(db, lain.invoice, rl.pemakaianId)).toBe(false);
  });

  it("aturan berakhir → reservasi rantai lama tidak dipakai ulang (cek periode sebelum idempoten)", async () => {
    const repo = buatRepoAdminPromo(db);
    const kuota = buatKuotaPromo();
    const d = await repo.buatDiskon(diskon({ aktif: true, nilaiBp: 100 }), log);
    const a = await buatTagihan();
    const r0 = await kuota.reservasi(db, {
      jenis: "DISKON",
      aturanId: d,
      invoiceId: a.invoice,
      akunId: a.akun,
    });
    if (!r0.ok) throw new Error("reservasi awal gagal");
    const g = await gabungkan(a.grup, a.akun, [a.invoice]);
    const x = await repo.ambilDiskon(d);
    await repo.ubahDiskon(d, diskon({ aktif: false, nilaiBp: 100 }), x?.versi ?? "", log);
    // Gagal, tetapi id reservasi rantai dikembalikan agar pemanggil bisa melepasnya.
    expect(
      await kuota.reservasi(db, { jenis: "DISKON", aturanId: d, invoiceId: g, akunId: a.akun }),
    ).toEqual({ ok: false, alasan: "ATURAN_TIDAK_BERLAKU", pemakaianIdRantai: r0.pemakaianId });
    expect(await kuota.lepasPemakaian(db, g, r0.pemakaianId)).toBe(true);
    expect((await q(`SELECT terpakai FROM aturan_diskon WHERE id = '${d}'`))[0]?.["terpakai"]).toBe(
      0,
    );
    // Tanpa reservasi rantai → tanpa id.
    const b = await buatTagihan();
    expect(
      await kuota.reservasi(db, {
        jenis: "DISKON",
        aturanId: d,
        invoiceId: b.invoice,
        akunId: b.akun,
      }),
    ).toEqual({ ok: false, alasan: "ATURAN_TIDAK_BERLAKU" });
  });

  it("jaring DB putaran 3: invoice_penggantian hanya dari trigger; status lahir tagihan pengganti", async () => {
    const t = await buatTagihan();
    const lain = await buatTagihan();
    const g = await gabungkan(t.grup, t.akun, [t.invoice]);
    // INSERT langsung (termasuk ke grup lain) ditolak.
    expect(
      await kodePg(
        q(`INSERT INTO invoice_penggantian (lama_id, baru_id, grup_id)
          VALUES ('${lain.invoice}', '${g}', '${lain.grup}')`),
      ),
    ).toBe("42501");
    expect(
      await kodePg(
        q(`INSERT INTO invoice_penggantian (lama_id, baru_id, grup_id)
          VALUES ('${lain.invoice}', '${g}', '${t.grup}')`),
      ),
    ).toBe("42501");
    // Tagihan pengganti wajib lahir DITERBITKAN; tagihan baru tidak boleh lahir DIGANTI.
    const t2 = await buatTagihan();
    const c = await db.$client.connect();
    const cobaSisip = async (status: string, ids: string[], gabungan: boolean) => {
      try {
        await c.query("BEGIN");
        for (const x of ids) {
          await c.query(`UPDATE invoice_peserta SET aktif = false WHERE invoice_id = '${x}'`);
          await c.query(`UPDATE invoice SET status = 'DIGANTI' WHERE id = '${x}'`);
        }
        await c.query(`INSERT INTO invoice (nomor, grup_id, pembayar_akun_id, gabungan, status, diterbitkan_pada,
            ttl_menit, kedaluwarsa_pada, menggantikan_invoice_ids, subtotal_barang_rp, total_rp, saldo_dipakai_rp,
            sisa_bayar_rp, lunas_pada)
          VALUES ('INV-${randomBytes(4).toString("hex")}', '${t2.grup}', '${t2.akun}', ${String(gabungan)}, '${status}',
            now(), 60, now() + interval '60 minutes', ARRAY[${ids.map((x) => `'${x}'`).join(",")}]::uuid[],
            1000, 1000, 0, 1000, now())`);
        await c.query("COMMIT");
        return "TIDAK_GAGAL";
      } catch (e) {
        await c.query("ROLLBACK");
        return (e as { code?: string }).code ?? "?";
      }
    };
    try {
      expect(await cobaSisip("DIBATALKAN", [t2.invoice], true)).toBe("23514");
      expect(await cobaSisip("LUNAS", [t2.invoice], true)).toBe("23514");
      expect(await cobaSisip("DIGANTI", [], false)).toBe("23514");
    } finally {
      c.release();
    }
    expect((await q(`SELECT status FROM invoice WHERE id = '${t2.invoice}'`))[0]?.["status"]).toBe(
      "DITERBITKAN",
    );
  });

  it("jaring DB putaran 3: INSERT pemakaian dijaga; status hanya lewat trigger/lepasPemakaian", async () => {
    const repo = buatRepoAdminPromo(db);
    const d = await repo.buatDiskon(diskon({ aktif: true, nilaiBp: 100, maksPerAkun: 1 }), log);
    const t = await buatTagihan();
    const sisipPemakaian = (inv: string, akun: string, status = "DIRESERVASI") =>
      kodePg(
        q(`INSERT INTO pemakaian_promo (aturan_diskon_id, invoice_id, akun_id, status)
          VALUES ('${d}', '${inv}', '${akun}', '${status}')`),
      );
    // akun bukan peserta, status awal TERPAKAI, tagihan tidak aktif → ditolak.
    expect(await sisipPemakaian(t.invoice, await buatAkun())).toBe("23514");
    expect(await sisipPemakaian(t.invoice, t.akun, "TERPAKAI")).toBe("23514");
    const mati = await buatTagihan(t.akun);
    await q(`UPDATE invoice SET status = 'KEDALUWARSA' WHERE id = '${mati.invoice}'`);
    expect(await sisipPemakaian(mati.invoice, t.akun)).toBe("23514");
    // Sah lewat SQL langsung (jaring = syarat bisnis, bukan jalur repo) lalu maks per akun.
    expect(await sisipPemakaian(t.invoice, t.akun)).toBe("TIDAK_GAGAL");
    expect((await q(`SELECT terpakai FROM aturan_diskon WHERE id = '${d}'`))[0]?.["terpakai"]).toBe(
      1,
    );
    const t3 = await buatTagihan(t.akun);
    expect(await sisipPemakaian(t3.invoice, t.akun)).toBe("23514");
    // Status tidak bisa diubah langsung (DILEPAS/TERPAKAI) tanpa trigger / lepasPemakaian.
    const [pm] = await q(`SELECT id FROM pemakaian_promo WHERE invoice_id = '${t.invoice}'`);
    const pid = String(pm?.["id"]);
    expect(
      await kodePg(q(`UPDATE pemakaian_promo SET status = 'DILEPAS' WHERE id = '${pid}'`)),
    ).toBe("23514");
    expect(
      await kodePg(q(`UPDATE pemakaian_promo SET status = 'TERPAKAI' WHERE id = '${pid}'`)),
    ).toBe("23514");
    const kuota = buatKuotaPromo();
    expect(await kuota.lepasPemakaian(db, t.invoice, pid)).toBe(true);
    expect((await q(`SELECT terpakai FROM aturan_diskon WHERE id = '${d}'`))[0]?.["terpakai"]).toBe(
      0,
    );
  });

  it("validasi K-37 di DB: P5 belum DIGANTI, P6 digantikan dua kali, P7 lintas grup, tidak bisa diubah", async () => {
    const kuota = buatKuotaPromo();
    const repo = buatRepoAdminPromo(db);
    const d = await repo.buatDiskon(diskon({ aktif: true, nilaiBp: 100, kuota: 50 }), log);
    const terpakai = async () =>
      (await q(`SELECT terpakai FROM aturan_diskon WHERE id = '${d}'`))[0]?.["terpakai"];
    const sisip = (grup: string, akun: string, ids: string[]) =>
      kodePg(
        q(`INSERT INTO invoice (nomor, grup_id, pembayar_akun_id, gabungan, diterbitkan_pada, ttl_menit,
          kedaluwarsa_pada, menggantikan_invoice_ids, subtotal_barang_rp, total_rp, saldo_dipakai_rp, sisa_bayar_rp)
        VALUES ('INV-${randomBytes(4).toString("hex")}', '${grup}', '${akun}', true, now(), 60,
          now() + interval '30 minutes', ARRAY[${ids.map((x) => `'${x}'`).join(",")}]::uuid[], 1000, 1000, 0, 1000)`),
      );

    // P5: G menggantikan D1 yang masih DITERBITKAN → ditolak; D1 kedaluwarsa membebaskan kuota sekali.
    const t1 = await buatTagihan();
    await kuota.reservasi(db, {
      jenis: "DISKON",
      aturanId: d,
      invoiceId: t1.invoice,
      akunId: t1.akun,
    });
    expect(await terpakai()).toBe(1);
    expect(await sisip(t1.grup, t1.akun, [t1.invoice])).toBe("23514");
    await q(`UPDATE invoice SET status = 'KEDALUWARSA' WHERE id = '${t1.invoice}'`);
    expect(await terpakai()).toBe(0);

    // P6: satu tagihan digantikan G1 lalu G2 → G2 ditolak; kuota tetap terpakai sekali.
    const t2 = await buatTagihan();
    await kuota.reservasi(db, {
      jenis: "DISKON",
      aturanId: d,
      invoiceId: t2.invoice,
      akunId: t2.akun,
    });
    const g1 = await gabungkan(t2.grup, t2.akun, [t2.invoice]);
    expect(await sisip(t2.grup, t2.akun, [t2.invoice])).toBe("23505");
    expect(
      (await kuota.reservasi(db, { jenis: "DISKON", aturanId: d, invoiceId: g1, akunId: t2.akun }))
        .ok,
    ).toBe(true);
    expect(await terpakai()).toBe(1);

    // P7: gabungan lintas grup tidak bisa merampas (lalu melepas) reservasi tagihan grup lain.
    const korban = await buatTagihan();
    await kuota.reservasi(db, {
      jenis: "DISKON",
      aturanId: d,
      invoiceId: korban.invoice,
      akunId: korban.akun,
    });
    const penyerang = await buatTagihan();
    await expect(gabungkan(penyerang.grup, penyerang.akun, [korban.invoice])).rejects.toMatchObject(
      {
        code: "23514",
      },
    );
    expect(
      (await q(`SELECT status FROM invoice WHERE id = '${korban.invoice}'`))[0]?.["status"],
    ).toBe("DITERBITKAN");
    expect(await terpakai()).toBe(2);

    // DIGANTI tanpa pengganti → ditolak saat COMMIT; menggantikan_invoice_ids tidak bisa diubah.
    expect(
      await kodePg(q(`UPDATE invoice SET status = 'DIGANTI' WHERE id = '${korban.invoice}'`)),
    ).toBe("23514");
    expect(
      await kodePg(q(`UPDATE invoice SET menggantikan_invoice_ids = '{}' WHERE id = '${g1}'`)),
    ).toBe("23514");
    expect(await kodePg(q(`DELETE FROM invoice_penggantian WHERE baru_id = '${g1}'`))).toBe(
      "42501",
    );
  });

  it("terpakai hanya ditulis trigger kuota: UPDATE/INSERT langsung ditolak; versi naik per ubahan admin", async () => {
    const repo = buatRepoAdminPromo(db);
    const d = await repo.buatDiskon(diskon({ nilaiBp: 100 }), log);
    expect(await kodePg(q(`UPDATE aturan_diskon SET terpakai = 1 WHERE id = '${d}'`))).toBe(
      "23514",
    );
    expect(
      await kodePg(
        q(`INSERT INTO aturan_diskon (nama, jenis, berlaku_mulai, berlaku_sampai, terpakai)
          VALUES ('x', 'PERSEN', now(), now() + interval '1 day', 3)`),
      ),
    ).toBe("23514");
    const v1 = (await repo.ambilDiskon(d))?.versi ?? "";
    expect(v1).toBe("1");
    await repo.ubahDiskon(d, diskon({ nilaiBp: 101 }), v1, log);
    const v2 = (await repo.ambilDiskon(d))?.versi ?? "";
    expect(v2).toBe("2");
    // Dua ubahan dalam detik/transaksi berdekatan tetap menaikkan versi (bukan cap waktu).
    await repo.ubahDiskon(d, diskon({ nilaiBp: 100 }), v2, log);
    expect((await repo.ambilDiskon(d))?.versi).toBe("3");
    expect(await galat(repo.ubahDiskon(d, diskon({ nilaiBp: 101 }), v1, log))).toBe("KONFLIK");
  });

  it("akun reservasi wajib pembayar atau peserta aktif tagihan", async () => {
    const kuota = buatKuotaPromo();
    const t = await buatTagihan();
    const orangLain = await buatAkun();
    expect(
      await kuota.reservasi(db, {
        jenis: "DISKON",
        aturanId: v("dlain"),
        invoiceId: t.invoice,
        akunId: orangLain,
      }),
    ).toEqual({ ok: false, alasan: "AKUN_BUKAN_PESERTA" });
    // Peserta aktif (bukan pembayar) diterima.
    const anggota = await buatAkun();
    const t2 = await buatTagihan(undefined, anggota);
    expect(
      (
        await kuota.reservasi(db, {
          jenis: "DISKON",
          aturanId: v("dlain"),
          invoiceId: t2.invoice,
          akunId: anggota,
        })
      ).ok,
    ).toBe(true);
  });

  it("versi aturan tidak berubah karena reservasi/pelepasan: admin dengan versi lama tetap berhasil", async () => {
    const repo = buatRepoAdminPromo(db);
    const kuota = buatKuotaPromo();
    const id = await repo.buatDiskon(diskon({ aktif: true, nilaiBp: 300 }), log);
    const versiLama = (await repo.ambilDiskon(id))?.versi ?? "";
    const t = await buatTagihan();
    await kuota.reservasi(db, {
      jenis: "DISKON",
      aturanId: id,
      invoiceId: t.invoice,
      akunId: t.akun,
    });
    await q(`UPDATE invoice SET status = 'KEDALUWARSA' WHERE id = '${t.invoice}'`);
    expect((await repo.ambilDiskon(id))?.versi).toBe(versiLama);
    await repo.ubahDiskon(id, diskon({ aktif: true, nilaiBp: 301 }), versiLama, log);
    expect((await repo.ambilDiskon(id))?.nilaiBp).toBe(301);
  });

  it("jaring DB: status pemakaian hanya maju; kunci tetap; tidak bisa dihapus", async () => {
    const [p] = await q("SELECT id FROM pemakaian_promo WHERE status = 'DILEPAS' LIMIT 1");
    const pid = String(p?.["id"]);
    expect(
      await kodePg(q(`UPDATE pemakaian_promo SET status = 'DIRESERVASI' WHERE id = '${pid}'`)),
    ).toBe("23514");
    expect(
      await kodePg(
        q(`UPDATE pemakaian_promo SET akun_id = '${await buatAkun()}' WHERE id = '${pid}'`),
      ),
    ).toBe("23514");
    expect(await kodePg(q(`DELETE FROM pemakaian_promo WHERE id = '${pid}'`))).toBe("23514");
  });
});
