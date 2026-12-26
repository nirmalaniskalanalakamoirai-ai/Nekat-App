// Repositori J-04 batas terbit tagihan (K-39, T-069). Spesifikasi: docs/spec/T-010-notifikasi-job.md §4.3 J-04;
// keputusan K-39, N-06, N-07, CK-12, GR-04, O-08 (keputusan.md §17, sementara).
//
// Isi berkas ini: sapuan grup jatuh tempo, peringatan WA-06c (batas − 5 mnt), keputusan batas di dalam kunci
// (pengeluaran anggota belum Siap + host pengganti), dan BATAL grup J-04. PENERBITAN tagihan otomatis memakai
// transaksi penerbitan yang SAMA dengan tombol host (`repo/checkout.ts` `terbitkanDalam`, mode otomatis) —
// tidak ada implementasi harga/tagihan kedua.
//
// URUTAN KUNCI (pembayaran.md §3.5): grup FOR UPDATE → slot_kirim FOR SHARE → peserta_grup FOR UPDATE (urut id)
// → keranjang. Semua penulis peserta grup tahap pengumpulan memegang kunci grup lebih dulu, sehingga peserta
// yang dibaca tanpa kunci di bawah kunci grup stabil sampai commit.
import {
  bacaMenitPerlindunganSiap,
  batasTerbit,
  KUNCI_KONFIG_PERLINDUNGAN_SIAP,
  kunciWaCutoff,
  kunciWaDikeluarkanBelumSiap,
  kunciWaPeringatanKeluar,
  MENIT_PERINGATAN_KELUAR,
  rencanaBatasTerbit,
  sidikRencanaBatas,
  STATUS_PENGUMPULAN,
  terlindungCk12,
  type PesertaBatasTerbit,
  type RencanaBatasTerbit,
} from "@nekat/domain";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "../koneksi.js";
import {
  grup,
  keranjang,
  konfigurasi,
  logAudit,
  outbox,
  pesertaGrup,
  STATUS_PESERTA_NONAKTIF,
} from "../skema/index.js";
import { KUNCI_KONFIG_GRUP } from "./grup.js";
import type { Tx } from "./ledger-saldo.js";

type Pembaca = Db | Tx;

const MENIT_MS = 60_000;
const JAM_MS = 3_600_000;
/** Basi WA-08b J-04 (sama dengan cut-off: + 72 jam, T-010 §2.1 "Grup BATAL"). */
const BASI_WA_BATAL_JAM = 72;
/** Batas teknis grup per sapuan (sisa diproses menit berikutnya). */
export const MAKS_GRUP_PER_SAPUAN_J04 = 200;

const waktu = (v: unknown): Date => (v instanceof Date ? v : new Date(String(v)));
const daftarNonaktif = sql.join(
  STATUS_PESERTA_NONAKTIF.map((s) => sql`${s}`),
  sql`, `,
);
const daftar = (xs: readonly string[]) =>
  sql.join(
    xs.map((x) => sql`${x}::uuid`),
    sql`, `,
  );

/** Alasan BATAL J-04 (`grup.alasan_status`; teks WA lewat `TEKS_ALASAN_BATAL_WA`). */
export type AlasanBatalJ04 =
  "TAGIHAN_TIDAK_TERBIT" | "TIDAK_ADA_HOST_AKTIF" | "TERBIT_OTOMATIS_GAGAL";

export interface GrupJatuhTempoJ04 {
  readonly grupId: string;
  readonly kode: string;
  readonly slotId: string;
  readonly cutOffPada: Date;
  readonly batas: Date;
}

/** Konteks waktu J-04: TTL (batas) & N menit CK-12, dibaca dari `konfigurasi` (tanpa seed). */
export interface KonteksBatasTerbit {
  /** null = `invoice.ttl_menit` kosong/rusak → batas tidak diketahui → J-04 tidak menyentuh grup. */
  readonly ttlMenit: number | null;
  /** null = CK-12 kosong → perlindungan penuh. */
  readonly nMenitPerlindungan: number | null;
}

export async function bacaKonteksBatas(db: Pembaca): Promise<KonteksBatasTerbit> {
  const r = await db
    .select({ kunci: konfigurasi.kunci, teks: sql<string | null>`${konfigurasi.nilai}::text` })
    .from(konfigurasi)
    .where(
      inArray(konfigurasi.kunci, [KUNCI_KONFIG_GRUP.ttlMenit, KUNCI_KONFIG_PERLINDUNGAN_SIAP]),
    );
  const nilai = (k: string): unknown => {
    const t = r.find((x) => x.kunci === k)?.teks;
    if (t === null || t === undefined) return null;
    try {
      return JSON.parse(t) as unknown;
    } catch {
      return null;
    }
  };
  const ttl = nilai(KUNCI_KONFIG_GRUP.ttlMenit);
  return {
    // Sama dengan `bacaKonfigurasiGrup`: bilangan bulat positif, selain itu kosong (gagal tertutup).
    ttlMenit: typeof ttl === "number" && Number.isSafeInteger(ttl) && ttl > 0 ? ttl : null,
    nMenitPerlindungan: bacaMenitPerlindunganSiap(nilai(KUNCI_KONFIG_PERLINDUNGAN_SIAP)),
  };
}

/**
 * Grup tahap pengumpulan tanpa tagihan, slot DIBUKA, `batas − 5 mnt ≤ sekarang < cut_off` (urut cut-off, id).
 * Grup yang sudah lewat cut-off tidak disentuh (J-05 G9).
 */
export async function daftarGrupJatuhTempoJ04(
  db: Db,
  sekarang: Date,
  ttlMenit: number,
): Promise<GrupJatuhTempoJ04[]> {
  const mulaiPeringatan = new Date(
    sekarang.getTime() + (ttlMenit + MENIT_PERINGATAN_KELUAR) * MENIT_MS,
  );
  const r = await db.execute<{
    id: string;
    kode_link: string;
    slot_id: string;
    cut_off_pada: Date | string;
  }>(sql`
    SELECT g.id, g.kode_link, g.slot_kirim_id AS slot_id, s.cut_off_pada
      FROM grup g JOIN slot_kirim s ON s.id = g.slot_kirim_id
     WHERE g.status IN ('DIBUKA', 'AKTIF') AND g.tagihan_diterbitkan_pada IS NULL
       AND s.status = 'DIBUKA' AND s.cut_off_pada > ${sekarang}
       AND s.cut_off_pada <= ${mulaiPeringatan}
     ORDER BY s.cut_off_pada, g.id
     LIMIT ${MAKS_GRUP_PER_SAPUAN_J04}`);
  return r.rows.map((b) => {
    const cutOffPada = waktu(b.cut_off_pada);
    return {
      grupId: b.id,
      kode: b.kode_link,
      slotId: b.slot_id,
      cutOffPada,
      batas: batasTerbit(cutOffPada, ttlMenit),
    };
  });
}

/** Peserta HIDUP grup + status Siap & jejak pencabutan (CK-12). Urut id. */
export async function bacaPesertaBatas(tx: Pembaca, grupId: string): Promise<PesertaBatasTerbit[]> {
  const r = await tx.execute<{
    id: string;
    akun_id: string;
    peran: string;
    bergabung_pada: Date | string;
    akun_aktif: boolean;
    berbarang: boolean;
    siap: boolean;
    siap_dicabut_pada: Date | string | null;
    siap_dicabut_oleh: string | null;
  }>(sql`
    SELECT p.id, p.akun_id, p.peran, p.bergabung_pada, (a.status = 'AKTIF') AS akun_aktif,
           EXISTS (SELECT 1 FROM item_keranjang i WHERE i.keranjang_id = p.keranjang_id AND i.qty > 0)
             AS berbarang,
           k.siap_pada IS NOT NULL AS siap, k.siap_dicabut_pada,
           k.siap_dicabut_oleh_akun_id AS siap_dicabut_oleh
      FROM peserta_grup p
      JOIN akun a ON a.id = p.akun_id
      JOIN keranjang k ON k.id = p.keranjang_id
     WHERE p.grup_id = ${grupId} AND p.status NOT IN (${daftarNonaktif})
     ORDER BY p.id`);
  return r.rows.map((b) => ({
    pesertaId: b.id,
    akunId: b.akun_id,
    peran: b.peran === "HOST" ? "HOST" : "ANGGOTA",
    bergabungPada: waktu(b.bergabung_pada),
    akunAktif: b.akun_aktif,
    berbarang: b.berbarang,
    siap: b.siap,
    siapDicabutPada: b.siap_dicabut_pada === null ? null : waktu(b.siap_dicabut_pada),
    siapDicabutOlehAkunId: b.siap_dicabut_oleh,
  }));
}

interface GrupTerkunci {
  readonly id: string;
  readonly status: string;
  readonly tagihanDiterbitkanPada: Date | null;
  readonly hostAkunId: string;
  readonly slotId: string;
  readonly slotStatus: string;
  readonly cutOffPada: Date;
}

/** grup FOR UPDATE → slot FOR SHARE (dua pernyataan, urutan global). */
async function kunciGrupSlot(tx: Tx, grupId: string): Promise<GrupTerkunci | null> {
  const g = await tx.execute<{
    id: string;
    status: string;
    tagihan_diterbitkan_pada: Date | string | null;
    host_akun_id: string;
    slot_kirim_id: string;
  }>(sql`
    SELECT id, status, tagihan_diterbitkan_pada, host_akun_id, slot_kirim_id
      FROM grup WHERE id = ${grupId} FOR UPDATE`);
  const b = g.rows[0];
  if (!b) return null;
  const s = await tx.execute<{ status: string; cut_off_pada: Date | string }>(sql`
    SELECT status, cut_off_pada FROM slot_kirim WHERE id = ${b.slot_kirim_id} FOR SHARE`);
  const sl = s.rows[0];
  if (!sl) return null;
  return {
    id: b.id,
    status: b.status,
    tagihanDiterbitkanPada:
      b.tagihan_diterbitkan_pada === null ? null : waktu(b.tagihan_diterbitkan_pada),
    hostAkunId: b.host_akun_id,
    slotId: b.slot_kirim_id,
    slotStatus: sl.status,
    cutOffPada: waktu(sl.cut_off_pada),
  };
}

const dalamPengumpulan = (g: Pick<GrupTerkunci, "status" | "tagihanDiterbitkanPada">) =>
  (STATUS_PENGUMPULAN as readonly string[]).includes(g.status) && g.tagihanDiterbitkanPada === null;

async function tulisWa(
  tx: Tx,
  o: {
    grupId: string;
    kunci: string;
    template: string;
    peristiwa: string;
    akunId: string;
    parameter: Record<string, unknown>;
    sekarang: Date;
    basi: Date;
  },
): Promise<void> {
  // Payload hanya id & waktu (T-010 §1.1, §3.3): nomor HP/nama diambil pengirim tepat sebelum kirim.
  await tx
    .insert(outbox)
    .values({
      grupId: o.grupId,
      jenis: "WA",
      kunciIdempotensi: o.kunci,
      payload: {
        template: o.template,
        versi: 1,
        peristiwa: o.peristiwa,
        kritis: true,
        akunId: o.akunId,
        ref: { jenis: "grup", id: o.grupId },
        parameter: { grupId: o.grupId, ...o.parameter },
      },
      kirimSetelah: o.sekarang,
      kedaluwarsaPesan: o.basi,
    })
    .onConflictDoNothing({ target: outbox.kunciIdempotensi });
}

/**
 * Langkah 1 J-04 (`batas − 5 mnt ≤ sekarang < batas`): WA-06c sekali per grup per akun ke akun berbarang
 * (akun AKTIF) yang belum Siap dan tidak dilindungi CK-12 (pesan "akan dikeluarkan" hanya untuk yang memang
 * akan dikeluarkan). `peserta_grup.diperingatkan_pada` diisi sekali. Basi = batas. Hasil = jumlah akun.
 */
export async function kirimPeringatanJ04(
  db: Db,
  m: { readonly grupId: string; readonly sekarang: Date },
): Promise<number> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL lock_timeout = 5000`);
    const g = await kunciGrupSlot(tx, m.grupId);
    if (!g || !dalamPengumpulan(g) || g.slotStatus !== "DIBUKA") return 0;
    const k = await bacaKonteksBatas(tx);
    if (k.ttlMenit === null) return 0;
    const batas = batasTerbit(g.cutOffPada, k.ttlMenit);
    const t = m.sekarang.getTime();
    if (t < batas.getTime() - MENIT_PERINGATAN_KELUAR * MENIT_MS || t >= batas.getTime()) return 0;
    const sasaran = (await bacaPesertaBatas(tx, g.id)).filter(
      (p) =>
        p.akunAktif && p.berbarang && !p.siap && !terlindungCk12(p, batas, k.nMenitPerlindungan),
    );
    if (sasaran.length === 0) return 0;
    await tx
      .select({ id: pesertaGrup.id })
      .from(pesertaGrup)
      .where(
        inArray(
          pesertaGrup.id,
          sasaran.map((p) => p.pesertaId),
        ),
      )
      .orderBy(pesertaGrup.id)
      .for("update");
    for (const p of sasaran) {
      await tulisWa(tx, {
        grupId: g.id,
        kunci: kunciWaPeringatanKeluar(g.id, p.akunId),
        template: "grup_peringatan_keluar",
        peristiwa: "GRUP_PERINGATAN_KELUAR",
        akunId: p.akunId,
        parameter: { batasPada: batas.toISOString() },
        sekarang: m.sekarang,
        basi: batas,
      });
    }
    await tx.execute(sql`
      UPDATE peserta_grup SET diperingatkan_pada = ${m.sekarang}, diubah_pada = ${m.sekarang}
       WHERE id IN (${daftar(sasaran.map((p) => p.pesertaId))}) AND diperingatkan_pada IS NULL`);
    return sasaran.length;
  });
}

/** Keputusan batas dibaca DI DALAM kunci grup (transaksi pemanggil sudah memegang grup FOR UPDATE). */
export async function rencanaBatasDalamKunci(
  tx: Tx,
  grupId: string,
  cutOffPada: Date,
): Promise<{
  readonly rencana: RencanaBatasTerbit;
  readonly sidik: string;
  readonly batas: Date;
  readonly ttlMenit: number;
} | null> {
  const k = await bacaKonteksBatas(tx);
  if (k.ttlMenit === null) return null;
  const batas = batasTerbit(cutOffPada, k.ttlMenit);
  const rencana = rencanaBatasTerbit(
    await bacaPesertaBatas(tx, grupId),
    batas,
    k.nMenitPerlindungan,
  );
  return { rencana, sidik: sidikRencanaBatas(rencana), batas, ttlMenit: k.ttlMenit };
}

/**
 * Terapkan pengeluaran K-39 (+ host pengganti N-06) di dalam transaksi pemanggil yang SUDAH memegang grup FOR
 * UPDATE dan peserta FOR UPDATE. Peserta → DIKELUARKAN (+ keranjang DITINGGALKAN, pola keluar sukarela), WA-06d
 * (basi = cut-off), host pindah. Audit tanpa PII.
 */
export async function terapkanPengeluaranJ04(
  tx: Tx,
  m: {
    readonly grupId: string;
    readonly rencana: RencanaBatasTerbit;
    readonly batas: Date;
    readonly cutOffPada: Date;
    readonly sekarang: Date;
  },
): Promise<void> {
  const r = m.rencana;
  if (r.dikeluarkan.length > 0) {
    const ids = r.dikeluarkan.map((p) => p.pesertaId);
    const kel = await tx
      .update(pesertaGrup)
      .set({ status: "DIKELUARKAN", dikeluarkanPada: m.sekarang, diubahPada: m.sekarang })
      .where(and(inArray(pesertaGrup.id, ids), eq(pesertaGrup.status, "AKTIF")))
      .returning({ keranjangId: pesertaGrup.keranjangId });
    // Di bawah kunci grup + peserta status sudah dibaca; jumlah beda = invarian rusak → rollback.
    if (kel.length !== ids.length) throw new Error("pengeluaran J-04 tidak berlaku di dalam kunci");
    await tx
      .update(keranjang)
      .set({
        status: "DITINGGALKAN",
        siapPada: null,
        pakaiSaldo: false,
        siapTotalRp: null,
        diubahPada: m.sekarang,
      })
      .where(
        inArray(
          keranjang.id,
          kel.map((x) => x.keranjangId),
        ),
      );
    for (const p of r.dikeluarkan) {
      await tulisWa(tx, {
        grupId: m.grupId,
        kunci: kunciWaDikeluarkanBelumSiap(m.grupId, p.akunId),
        template: "grup_dikeluarkan_belum_siap",
        peristiwa: "GRUP_DIKELUARKAN_BELUM_SIAP",
        akunId: p.akunId,
        parameter: { batasPada: m.batas.toISOString() },
        sekarang: m.sekarang,
        basi: m.cutOffPada,
      });
    }
  }
  const hostBaru = r.jenis === "LANJUT" ? r.hostBaru : null;
  if (hostBaru) {
    // K-33/N-06: host lama sudah DIKELUARKAN (tidak hidup) → UK satu host hidup tetap terjaga.
    await tx
      .update(pesertaGrup)
      .set({ peran: "HOST", diubahPada: m.sekarang })
      .where(and(eq(pesertaGrup.id, hostBaru.pesertaId), eq(pesertaGrup.status, "AKTIF")));
    await tx
      .update(grup)
      .set({ hostAkunId: hostBaru.akunId, diubahPada: m.sekarang })
      .where(eq(grup.id, m.grupId));
  }
  if (r.dikeluarkan.length > 0 || hostBaru) {
    await tx.insert(logAudit).values({
      jenis: "GRUP_DIKELUARKAN_BELUM_SIAP",
      aktor: "SISTEM",
      refJenis: "grup",
      refId: m.grupId,
      data: {
        pesertaIds: r.dikeluarkan.map((p) => p.pesertaId),
        hostDikeluarkan: r.dikeluarkan.some((p) => p.peran === "HOST"),
        hostBaruPesertaId: hostBaru?.pesertaId ?? null,
        terlindungCk12: r.jenis === "LANJUT" ? r.terlindung.length : 0,
        batas: m.batas.toISOString(),
      },
    });
  }
}

export type HasilBatalJ04 =
  | { readonly jenis: "BATAL"; readonly alasan: AlasanBatalJ04; readonly dikeluarkan: number }
  /** Keadaan berubah (sudah terbit / cut-off / dipindah slot / belum batas / keputusan berbeda): tanpa efek. */
  | { readonly jenis: "DILEWATI"; readonly sebab: string };

/**
 * BATAL grup J-04 dalam SATU transaksi: (1) pengeluaran K-39 sesuai keputusan batas di dalam kunci, (2) peserta
 * hidup sisa → BATAL (tanpa dana: belum ada tagihan), (3) grup → BATAL `alasan`, (4) WA-08b ke sisa berbarang
 * ber-akun AKTIF (kunci bersama `wa:grup_batal:…` dengan cut-off: mustahil dua pesan), (5) audit.
 *
 * `sidikBatas` (opsional) = keputusan batas yang dilihat pemanggil; beda → DILEWATI (pemanggil membaca ulang).
 * `slotId` wajib sama (grup yang dipindah host O-09 tidak dibatalkan atas batas slot lama).
 */
export async function batalkanGrupJ04(
  db: Db,
  m: {
    readonly grupId: string;
    readonly slotId: string;
    readonly alasan: AlasanBatalJ04;
    readonly sidikBatas: string | null;
    /** Kode galat terakhir (TERBIT_OTOMATIS_GAGAL) untuk audit; tanpa PII. */
    readonly kodeGalat: string | null;
    readonly sekarang: Date;
  },
): Promise<HasilBatalJ04> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL lock_timeout = 5000`);
    const g = await kunciGrupSlot(tx, m.grupId);
    if (!g) return { jenis: "DILEWATI", sebab: "GRUP_TIDAK_ADA" };
    if (!dalamPengumpulan(g)) return { jenis: "DILEWATI", sebab: "BUKAN_PENGUMPULAN" };
    if (g.slotId !== m.slotId) return { jenis: "DILEWATI", sebab: "SLOT_BERUBAH" };
    if (g.slotStatus !== "DIBUKA" || m.sekarang.getTime() >= g.cutOffPada.getTime()) {
      return { jenis: "DILEWATI", sebab: "LEWAT_CUTOFF" };
    }
    const b = await rencanaBatasDalamKunci(tx, g.id, g.cutOffPada);
    if (!b) return { jenis: "DILEWATI", sebab: "TTL_KOSONG" };
    if (m.sekarang.getTime() < b.batas.getTime())
      return { jenis: "DILEWATI", sebab: "BELUM_BATAS" };
    if (m.sidikBatas !== null && b.sidik !== m.sidikBatas) {
      return { jenis: "DILEWATI", sebab: "KEPUTUSAN_BERUBAH" };
    }
    // Peserta hidup FOR UPDATE (urut id) sebelum penulisan peserta.
    const hidup = await tx.execute<{ id: string }>(sql`
      SELECT id FROM peserta_grup WHERE grup_id = ${g.id} AND status NOT IN (${daftarNonaktif})
       ORDER BY id FOR UPDATE`);
    await terapkanPengeluaranJ04(tx, {
      grupId: g.id,
      rencana: b.rencana,
      batas: b.batas,
      cutOffPada: g.cutOffPada,
      sekarang: m.sekarang,
    });
    const keluar = new Set(b.rencana.dikeluarkan.map((p) => p.pesertaId));
    const sisaIds = hidup.rows.map((x) => x.id).filter((id) => !keluar.has(id));
    // WA-08b hanya ke sisa berbarang ber-akun AKTIF (akun beku tidak menerima WA, T-010 §2.1).
    const penerima =
      sisaIds.length === 0
        ? []
        : (
            await tx.execute<{ akun_id: string }>(sql`
              SELECT DISTINCT p.akun_id FROM peserta_grup p JOIN akun a ON a.id = p.akun_id
               WHERE p.id IN (${daftar(sisaIds)}) AND a.status = 'AKTIF'
                 AND EXISTS (SELECT 1 FROM item_keranjang i
                              WHERE i.keranjang_id = p.keranjang_id AND i.qty > 0)
               ORDER BY p.akun_id`)
          ).rows.map((x) => x.akun_id);
    if (sisaIds.length > 0) {
      const batal = await tx
        .update(pesertaGrup)
        .set({ status: "BATAL", diubahPada: m.sekarang })
        .where(and(inArray(pesertaGrup.id, sisaIds), eq(pesertaGrup.status, "AKTIF")))
        .returning({ keranjangId: pesertaGrup.keranjangId });
      if (batal.length !== sisaIds.length) throw new Error("pembatalan peserta J-04 tidak berlaku");
      await tx
        .update(keranjang)
        .set({
          status: "DITINGGALKAN",
          siapPada: null,
          pakaiSaldo: false,
          siapTotalRp: null,
          diubahPada: m.sekarang,
        })
        .where(
          inArray(
            keranjang.id,
            batal.map((x) => x.keranjangId),
          ),
        );
    }
    const u = await tx
      .update(grup)
      .set({
        status: "BATAL",
        alasanStatus: m.alasan,
        dibatalkanPada: m.sekarang,
        akunMenambahBarang: 0,
        totalBelanjaRp: 0,
        hargaGrupBerlaku: false,
        diubahPada: m.sekarang,
      })
      .where(and(eq(grup.id, g.id), inArray(grup.status, [...STATUS_PENGUMPULAN])))
      .returning({ id: grup.id });
    if (u.length !== 1) throw new Error("pembatalan grup J-04 tidak berlaku di dalam kunci");
    for (const akunId of penerima) {
      await tulisWa(tx, {
        grupId: g.id,
        kunci: kunciWaCutoff("grup_batal", g.id, akunId),
        template: "grup_batal",
        peristiwa: "GRUP_BATAL",
        akunId,
        parameter: { nominalRp: 0, alasan: m.alasan },
        sekarang: m.sekarang,
        basi: new Date(m.sekarang.getTime() + BASI_WA_BATAL_JAM * JAM_MS),
      });
    }
    await tx.insert(logAudit).values({
      jenis: "J04_GRUP_BATAL",
      aktor: "SISTEM",
      refJenis: "grup",
      refId: g.id,
      data: {
        alasan: m.alasan,
        kodeGalat: m.kodeGalat,
        dikeluarkan: b.rencana.dikeluarkan.length,
        pesertaDibatalkan: sisaIds.length,
      },
    });
    return { jenis: "BATAL", alasan: m.alasan, dikeluarkan: b.rencana.dikeluarkan.length };
  });
}

/** Port repo job J-04 (worker). Penerbitan & BATAL lewat `RepoCheckout` (satu implementasi). */
export interface RepoJobTerbitOtomatis {
  konteks(): Promise<KonteksBatasTerbit>;
  daftarJatuhTempo(sekarang: Date, ttlMenit: number): Promise<GrupJatuhTempoJ04[]>;
  kirimPeringatan(grupId: string, sekarang: Date): Promise<number>;
  /** Lease `job_run(kunci)` (pola J-05/J-01). null = dipegang proses lain / sudah SELESAI. */
  ambilLease(kunci: string, pemegang: string, sekarang: Date, leaseMs: number): Promise<boolean>;
  /** SELESAI = tidak diproses lagi; BUKA = lease dilepas (run berikutnya boleh mengambil alih). */
  akhiriLease(
    kunci: string,
    pemegang: string,
    sekarang: Date,
    hasil: "SELESAI" | "BUKA",
  ): Promise<void>;
}

export function buatRepoJobTerbitOtomatis(db: Db): RepoJobTerbitOtomatis {
  return {
    konteks: () => bacaKonteksBatas(db),
    daftarJatuhTempo: (sekarang, ttl) => daftarGrupJatuhTempoJ04(db, sekarang, ttl),
    kirimPeringatan: (grupId, sekarang) => kirimPeringatanJ04(db, { grupId, sekarang }),
    async ambilLease(kunci, pemegang, sekarang, leaseMs) {
      const sampai = new Date(sekarang.getTime() + leaseMs);
      const r = await db.execute(sql`
        INSERT INTO job_run (kunci, status, pemegang, lease_sampai, mulai_pada)
        VALUES (${kunci}, 'BERJALAN', ${pemegang}, ${sampai}, ${sekarang})
        ON CONFLICT (kunci) DO UPDATE
           SET status = 'BERJALAN', pemegang = EXCLUDED.pemegang,
               lease_sampai = EXCLUDED.lease_sampai, selesai_pada = NULL
         WHERE job_run.status <> 'SELESAI'
           AND (job_run.pemegang = EXCLUDED.pemegang OR job_run.lease_sampai IS NULL
                OR job_run.lease_sampai < ${sekarang})
        RETURNING kunci`);
      return r.rows.length === 1;
    },
    async akhiriLease(kunci, pemegang, sekarang, hasil) {
      if (hasil === "SELESAI") {
        await db.execute(sql`
          UPDATE job_run SET status = 'SELESAI', selesai_pada = ${sekarang}, lease_sampai = NULL
           WHERE kunci = ${kunci} AND pemegang = ${pemegang} AND status = 'BERJALAN'`);
      } else {
        await db.execute(sql`
          UPDATE job_run SET lease_sampai = ${new Date(sekarang.getTime() - 1)}
           WHERE kunci = ${kunci} AND pemegang = ${pemegang} AND status = 'BERJALAN'`);
      }
    },
  };
}
