// Repositori J-04 terbit otomatis tagihan grup (T-069; T-010 §4.3 J-04, K-39). Spesifikasi:
// docs/spec/T-069-terbit-otomatis.md. Keputusan SEMENTARA (keputusan.md §17): CO-01, GR-02, N-06, N-07, O-08, CK-12.
//
// Tiga transaksi per grup, masing-masing berkunci dengan urutan global (pembayaran.md §3.5):
//   grup FOR UPDATE → slot_kirim FOR SHARE → peserta_grup FOR UPDATE (urut id).
//   1. `peringatan`  (batas − 5 mnt ≤ sekarang < batas): WA-06c ke anggota yang akan dikeluarkan + buka pilihan
//      K-11 (WA-08c) bila syarat akun dari akun siap bayar belum terpenuhi (CO-01).
//   2. `persiapan`   (sekarang ≥ batas): keluarkan anggota/host berbarang belum Siap yang tidak dilindungi CK-12
//      (WA-06d), pindahkan host (pola K-33), hitung ulang syarat akun (GR-02), lalu K-11: lanjut harga satuan untuk
//      anggota LANJUT_SATUAN, selain itu grup BATAL (WA-08b).
//   3. `batalkan`    (N-07): penerbitan tetap gagal → BATAL `TERBIT_OTOMATIS_GAGAL` + WA-08b + alert.
// Penerbitan sendiri = `LayananCheckout.terbitkanOtomatis` (use case yang sama dengan tombol host). Tidak ada HTTP
// di dalam transaksi. Payload outbox hanya id/kode (tanpa PII). Lease per grup: `job_run(terbit-otomatis:{id})`.
import {
  bacaKonfigurasiGrup,
  batasTerbit,
  galatGrup,
  kunciWaCutoff,
  mulaiPeringatan,
  rencanaPeringatan,
  rencanaPersiapan,
  type AlasanBatalTerbitOtomatis,
  type AnggotaTerbitOtomatis,
  type HasilPersiapan,
} from "@nekat/domain";
import { inArray, sql } from "drizzle-orm";
import type { Db } from "../koneksi.js";
import { konfigurasi, logAudit, outbox, STATUS_PESERTA_NONAKTIF } from "../skema/index.js";
import { KUNCI_KONFIG_GRUP } from "./grup.js";
import type { Tx } from "./ledger-saldo.js";

/** Konfigurasi baru T-069. ANGKA PEMILIK (CK-12): tidak di-seed; kosong → perlindungan Siap berlaku penuh. */
export const KUNCI_KONFIG_TERBIT_OTOMATIS = {
  menitPerlindunganSiap: "grup.menit_perlindungan_siap",
} as const;

/** Batas atas teknis nilai N menit perlindungan (validasi; bukan angka bisnis). */
const MENIT_PERLINDUNGAN_MAKS = 1_440;

/** Kunci `job_run` per grup (T-010 §4.2 J-04). */
export const kunciJobTerbitOtomatis = (grupId: string) => `terbit-otomatis:${grupId}`;

const daftarNonaktif = [...STATUS_PESERTA_NONAKTIF];
const waktu = (v: unknown): Date => (v instanceof Date ? v : new Date(String(v)));
const daftar = (ids: readonly string[]) =>
  sql.join(
    ids.map((x) => sql`${x}::uuid`),
    sql`, `,
  );

export interface KonfigTerbitOtomatis {
  /** `invoice.ttl_menit`; null = batas terbit tidak diketahui → J-04 tidak berjalan (gagal tertutup). */
  readonly ttlMenit: number | null;
  /** CK-12 N menit; null = kosong → perlindungan penuh. Nilai rusak → null (paling melindungi). */
  readonly menitPerlindungan: number | null;
  /** Nilai `grup.menit_perlindungan_siap` terisi tetapi tidak sah (dicatat pemanggil). */
  readonly perlindunganRusak: boolean;
}

export interface KandidatTerbitOtomatis {
  readonly grupId: string;
  readonly cutOffPada: Date;
  readonly batas: Date;
}

export type HasilPeringatanDb =
  | { readonly jenis: "DILEWATI"; readonly alasan: string }
  | {
      readonly jenis: "DIPERINGATKAN";
      readonly peringatan: number;
      readonly pilihanGagalDibuka: boolean;
      readonly penerimaPilihan: number;
    };

export type HasilPersiapanDb =
  | { readonly jenis: "TUTUP"; readonly alasan: string }
  | { readonly jenis: "BELUM_BATAS" }
  | {
      readonly jenis: "SIAP";
      readonly hasil: HasilPersiapan;
      readonly dikeluarkan: number;
      readonly batalK11: number;
      readonly hostDipindah: boolean;
      readonly cutOffPada: Date;
      readonly akunSiapBayar: number;
    };

export type HasilLease =
  | { readonly boleh: true; readonly mulai: Date; readonly ambilAlih: boolean }
  | { readonly boleh: false; readonly status: string };

export interface RepoTerbitOtomatis {
  konfig(): Promise<KonfigTerbitOtomatis>;
  /**
   * Grup DIBUKA/AKTIF tanpa tagihan, slot DIBUKA, `batas − 5 mnt ≤ sekarang < cut_off`, belum punya `job_run`
   * final, urut batas lalu id.
   * Hanya baca (tanpa kunci); setiap langkah memeriksa ulang di dalam kunci.
   */
  kandidat(
    sekarang: Date,
    ttlMenit: number,
    batasJumlah: number,
  ): Promise<KandidatTerbitOtomatis[]>;
  peringatan(
    grupId: string,
    sekarang: Date,
    menitPerlindungan: number | null,
  ): Promise<HasilPeringatanDb>;
  /** Lease `job_run(terbit-otomatis:{grup})`. SELESAI/GAGAL tidak diambil lagi (N-07: tanpa retry lintas run). */
  ambilLease(
    grupId: string,
    pemegang: string,
    sekarang: Date,
    leaseMs: number,
  ): Promise<HasilLease>;
  selesaiLease(
    grupId: string,
    pemegang: string,
    status: "SELESAI" | "GAGAL",
    sekarang: Date,
    catatan: string,
  ): Promise<void>;
  /**
   * Lepas lease tanpa hasil (persiapan menemukan grup/slot sudah tidak berlaku sebelum ada efek): baris dihapus
   * agar grup yang kembali berlaku (mis. dipindah ke slot lain, F-21) tetap bisa diproses run berikutnya.
   */
  lepasLease(grupId: string, pemegang: string): Promise<void>;
  persiapan(
    grupId: string,
    sekarang: Date,
    menitPerlindungan: number | null,
  ): Promise<HasilPersiapanDb>;
  /** N-07 / K-11 default: grup masih mengumpulkan tanpa tagihan → BATAL + WA-08b. false = sudah tidak berlaku. */
  batalkan(
    grupId: string,
    alasan: AlasanBatalTerbitOtomatis,
    sekarang: Date,
    data: Record<string, unknown>,
  ): Promise<boolean>;
}

interface GrupTerkunci {
  readonly id: string;
  readonly status: string;
  readonly hostAkunId: string;
  readonly minAkun: number;
  readonly terbit: boolean;
  readonly pilihanGagalDibuka: boolean;
  readonly slotStatus: string;
  readonly cutOffPada: Date;
}

/** grup FOR UPDATE → slot_kirim FOR SHARE (dua pernyataan, urutan global). */
async function kunciGrup(tx: Tx, grupId: string): Promise<GrupTerkunci | null> {
  const r = await tx.execute<{
    id: string;
    status: string;
    host_akun_id: string;
    min_akun: number;
    tagihan_diterbitkan_pada: Date | string | null;
    pilihan_gagal_dibuka_pada: Date | string | null;
    slot_kirim_id: string;
  }>(sql`
    SELECT id, status, host_akun_id, min_akun, tagihan_diterbitkan_pada, pilihan_gagal_dibuka_pada,
           slot_kirim_id
      FROM grup WHERE id = ${grupId} FOR UPDATE`);
  const g = r.rows[0];
  if (!g) return null;
  const s = await tx.execute<{ status: string; cut_off_pada: Date | string }>(sql`
    SELECT status, cut_off_pada FROM slot_kirim WHERE id = ${g.slot_kirim_id} FOR SHARE`);
  const slot = s.rows[0];
  if (!slot) return null;
  return {
    id: g.id,
    status: g.status,
    hostAkunId: g.host_akun_id,
    minAkun: g.min_akun,
    terbit: g.tagihan_diterbitkan_pada !== null,
    pilihanGagalDibuka: g.pilihan_gagal_dibuka_pada !== null,
    slotStatus: slot.status,
    cutOffPada: waktu(slot.cut_off_pada),
  };
}

const mengumpulkan = (g: GrupTerkunci) =>
  (g.status === "DIBUKA" || g.status === "AKTIF") && !g.terbit;

export interface AnggotaDb extends AnggotaTerbitOtomatis {
  readonly keranjangId: string;
}

/**
 * CWE-367: tolak perubahan isi grup bila persiapan J-04 sudah ditulis (`grup.persiapan_j04_pada`). WAJIB dipanggil
 * pemanggil yang sudah memegang `grup FOR UPDATE` (penanda ditulis di bawah kunci yang sama), sehingga permintaan
 * yang `sekarang`-nya diambil sebelum batas lalu menunggu kunci tetap ditolak.
 */
export async function cekBelumPersiapanJ04(tx: Tx, grupId: string): Promise<void> {
  const r = await tx.execute<{ beku: boolean }>(
    sql`SELECT persiapan_j04_pada IS NOT NULL AS beku FROM grup WHERE id = ${grupId}`,
  );
  if (r.rows[0]?.beku === true) throw galatGrup("MELEWATI_BATAS_CHECKOUT");
}

/** Peserta hidup FOR UPDATE (urut id) + keranjang & akun (tanpa kunci tambahan). */
export async function kunciAnggota(tx: Tx, grupId: string): Promise<AnggotaDb[]> {
  const r = await tx.execute<{
    id: string;
    akun_id: string;
    peran: string;
    bergabung_pada: Date | string;
    pilihan_saat_gagal: string;
    diperingatkan: boolean;
    keranjang_id: string;
    akun_aktif: boolean;
    siap: boolean;
    siap_dicabut_pada: Date | string | null;
    siap_dicabut_penyebab: string | null;
    siap_dicabut_oleh_akun_id: string | null;
    berbarang: boolean;
  }>(sql`
    SELECT p.id, p.akun_id, p.peran, p.bergabung_pada, p.pilihan_saat_gagal,
           p.diperingatkan_pada IS NOT NULL AS diperingatkan, p.keranjang_id,
           (a.status = 'AKTIF') AS akun_aktif, k.siap_pada IS NOT NULL AS siap,
           k.siap_dicabut_pada, k.siap_dicabut_penyebab, k.siap_dicabut_oleh_akun_id,
           EXISTS (SELECT 1 FROM item_keranjang i WHERE i.keranjang_id = p.keranjang_id AND i.qty > 0)
             AS berbarang
      FROM peserta_grup p
      JOIN akun a ON a.id = p.akun_id
      JOIN keranjang k ON k.id = p.keranjang_id
     WHERE p.grup_id = ${grupId}
       AND p.status NOT IN (${sql.join(
         daftarNonaktif.map((x) => sql`${x}`),
         sql`, `,
       )})
     ORDER BY p.id
       FOR UPDATE OF p`);
  return r.rows.map((p) => ({
    pesertaId: p.id,
    akunId: p.akun_id,
    peran: p.peran === "HOST" ? "HOST" : "ANGGOTA",
    bergabungPada: waktu(p.bergabung_pada),
    akunAktif: p.akun_aktif,
    berbarang: p.berbarang,
    siap: p.siap,
    siapDicabut:
      p.siap_dicabut_pada === null || p.siap_dicabut_penyebab === null
        ? null
        : {
            pada: waktu(p.siap_dicabut_pada),
            penyebab: p.siap_dicabut_penyebab,
            olehAkunId: p.siap_dicabut_oleh_akun_id,
          },
    pilihanSaatGagal: p.pilihan_saat_gagal,
    diperingatkan: p.diperingatkan,
    keranjangId: p.keranjang_id,
  }));
}

async function tulisWa(
  tx: Tx,
  m: {
    grupId: string;
    akunId: string;
    template: string;
    kunci: string;
    peristiwa: string;
    parameter: Record<string, unknown>;
    sekarang: Date;
    basi: Date;
  },
): Promise<void> {
  await tx
    .insert(outbox)
    .values({
      grupId: m.grupId,
      jenis: "WA",
      kunciIdempotensi: m.kunci,
      payload: {
        template: m.template,
        versi: 1,
        peristiwa: m.peristiwa,
        kritis: true,
        akunId: m.akunId,
        ref: { jenis: "grup", id: m.grupId },
        parameter: { grupId: m.grupId, ...m.parameter },
      },
      kirimSetelah: m.sekarang,
      kedaluwarsaPesan: m.basi,
    })
    .onConflictDoNothing({ target: outbox.kunciIdempotensi });
}

async function audit(tx: Tx, jenis: string, grupId: string, data: Record<string, unknown>) {
  // Tanpa PII: hanya id, hitungan, kode.
  await tx
    .insert(logAudit)
    .values({ jenis, aktor: "SISTEM", refJenis: "grup", refId: grupId, data });
}

/** Peserta → status akhir + keranjang ditinggalkan (pola `keluar`, Siap dikosongkan). */
async function akhiriPeserta(
  tx: Tx,
  ps: readonly AnggotaDb[],
  status: "DIKELUARKAN" | "BATAL",
  alasan: "BELUM_SIAP" | "K11_TIDAK_LANJUT" | null,
  sekarang: Date,
): Promise<void> {
  if (ps.length === 0) return;
  const u = await tx.execute(sql`
    UPDATE peserta_grup
       SET status = ${status}, alasan_keluar = ${alasan}, diubah_pada = ${sekarang},
           dikeluarkan_pada = ${status === "DIKELUARKAN" ? sekarang : null}
     WHERE id IN (${daftar(ps.map((p) => p.pesertaId))}) AND status = 'AKTIF'`);
  if (u.rowCount !== ps.length)
    throw new Error("transisi peserta J-04 tidak berlaku di dalam kunci");
  await tx.execute(sql`
    UPDATE keranjang
       SET status = 'DITINGGALKAN', siap_pada = NULL, pakai_saldo = false, siap_total_rp = NULL,
           siap_dicabut_pada = NULL, siap_dicabut_penyebab = NULL, siap_dicabut_oleh_akun_id = NULL,
           diubah_pada = ${sekarang}
     WHERE id IN (${daftar(ps.map((p) => p.keranjangId))})`);
}

/** Grup BATAL tanpa dana (belum ada tagihan): peserta hidup → BATAL, WA-08b ke akun berbarang AKTIF. */
async function batalkanDalam(
  tx: Tx,
  g: GrupTerkunci,
  ps: readonly AnggotaDb[],
  alasan: AlasanBatalTerbitOtomatis,
  sekarang: Date,
): Promise<number> {
  if (ps.length > 0) {
    await tx.execute(sql`
      UPDATE peserta_grup SET status = 'BATAL', diubah_pada = ${sekarang}
       WHERE id IN (${daftar(ps.map((p) => p.pesertaId))}) AND status = 'AKTIF'`);
  }
  const u = await tx.execute(sql`
    UPDATE grup SET status = 'BATAL', alasan_status = ${alasan}, dibatalkan_pada = ${sekarang},
                    harga_grup_berlaku = false, diubah_pada = ${sekarang}
     WHERE id = ${g.id} AND status IN ('DIBUKA', 'AKTIF') AND tagihan_diterbitkan_pada IS NULL`);
  if (u.rowCount !== 1) throw new Error("transisi grup J-04 tidak berlaku di dalam kunci");
  const penerima = ps.filter((p) => p.berbarang && p.akunAktif);
  for (const p of penerima) {
    await tulisWa(tx, {
      grupId: g.id,
      akunId: p.akunId,
      template: "grup_batal",
      kunci: kunciWaCutoff("grup_batal", g.id, p.akunId),
      peristiwa: "GRUP_BATAL",
      parameter: { nominalRp: 0, alasan },
      sekarang,
      basi: new Date(sekarang.getTime() + 72 * 3_600_000),
    });
  }
  return ps.length;
}

export function buatRepoTerbitOtomatis(db: Db): RepoTerbitOtomatis {
  return {
    async konfig() {
      return bacaKonfigTerbit(db);
    },

    async kandidat(sekarang, ttlMenit, batasJumlah) {
      // batas − 5 ≤ sekarang ⇔ cut_off ≤ sekarang + ttl + 5; sekarang < cut_off.
      const cutOffMaks = new Date(sekarang.getTime() + (ttlMenit + 5) * 60_000);
      const r = await db.execute<{ id: string; cut_off_pada: Date | string }>(sql`
        SELECT g.id, s.cut_off_pada FROM grup g JOIN slot_kirim s ON s.id = g.slot_kirim_id
         WHERE g.status IN ('DIBUKA', 'AKTIF') AND g.tagihan_diterbitkan_pada IS NULL
           AND s.status = 'DIBUKA' AND s.cut_off_pada > ${sekarang} AND s.cut_off_pada <= ${cutOffMaks}
           -- N-07: grup yang run J-04-nya sudah final (SELESAI/GAGAL) tidak diproses lagi.
           AND NOT EXISTS (SELECT 1 FROM job_run j WHERE j.kunci = 'terbit-otomatis:' || g.id::text
                                                     AND j.status IN ('SELESAI', 'GAGAL'))
         ORDER BY s.cut_off_pada, g.id
         LIMIT ${batasJumlah}`);
      return r.rows.map((x) => {
        const cutOffPada = waktu(x.cut_off_pada);
        return { grupId: x.id, cutOffPada, batas: batasTerbit(cutOffPada, ttlMenit) };
      });
    },

    peringatan: (grupId, sekarang, menitPerlindungan) =>
      db.transaction(async (tx): Promise<HasilPeringatanDb> => {
        const g = await kunciGrup(tx, grupId);
        if (!g || !mengumpulkan(g) || g.slotStatus !== "DIBUKA") {
          return { jenis: "DILEWATI", alasan: "GRUP_TUTUP" };
        }
        const k = (await bacaKonfigTerbit(tx)).ttlMenit;
        if (k === null) return { jenis: "DILEWATI", alasan: "TTL_KOSONG" };
        const batas = batasTerbit(g.cutOffPada, k);
        if (sekarang < mulaiPeringatan(batas) || sekarang >= batas) {
          return { jenis: "DILEWATI", alasan: "DI_LUAR_JENDELA" };
        }
        const anggota = await kunciAnggota(tx, g.id);
        const r = rencanaPeringatan({
          anggota,
          batas,
          minAkun: g.minAkun,
          menitPerlindungan,
          pilihanGagalSudahDibuka: g.pilihanGagalDibuka,
        });
        const perId = new Map(anggota.map((a) => [a.pesertaId, a]));
        if (r.peringatkan.length > 0) {
          await tx.execute(sql`
            UPDATE peserta_grup SET diperingatkan_pada = ${sekarang}, diubah_pada = ${sekarang}
             WHERE id IN (${daftar(r.peringatkan)}) AND diperingatkan_pada IS NULL`);
          for (const id of r.peringatkan) {
            const a = perId.get(id);
            if (!a) continue;
            await tulisWa(tx, {
              grupId: g.id,
              akunId: a.akunId,
              template: "grup_peringatan_keluar",
              kunci: `wa:grup_peringatan_keluar:grup:${g.id}:${a.akunId}`,
              peristiwa: "GRUP_PERINGATAN_KELUAR",
              parameter: { batasPada: batas.toISOString() },
              sekarang,
              basi: batas,
            });
          }
        }
        if (r.bukaPilihanGagal) {
          const u = await tx.execute(sql`
            UPDATE grup SET pilihan_gagal_dibuka_pada = ${sekarang}, diubah_pada = ${sekarang}
             WHERE id = ${g.id} AND pilihan_gagal_dibuka_pada IS NULL`);
          if (u.rowCount === 1) {
            for (const id of r.penerimaPilihanGagal) {
              const a = perId.get(id);
              if (!a) continue;
              await tulisWa(tx, {
                grupId: g.id,
                akunId: a.akunId,
                template: "grup_gagal_pilih",
                kunci: `wa:grup_gagal_pilih:grup:${g.id}:${a.akunId}`,
                peristiwa: "GRUP_GAGAL_PILIH",
                parameter: { batasPada: batas.toISOString() },
                sekarang,
                basi: batas,
              });
            }
            await audit(tx, "J04_PILIHAN_GAGAL_DIBUKA", g.id, {
              penerima: r.penerimaPilihanGagal.length,
              batas: batas.toISOString(),
            });
          }
        }
        return {
          jenis: "DIPERINGATKAN",
          peringatan: r.peringatkan.length,
          pilihanGagalDibuka: r.bukaPilihanGagal,
          penerimaPilihan: r.penerimaPilihanGagal.length,
        };
      }),

    async ambilLease(grupId, pemegang, sekarang, leaseMs) {
      const kunci = kunciJobTerbitOtomatis(grupId);
      const sampai = new Date(sekarang.getTime() + leaseMs);
      // Baru → BERJALAN. Ada: hanya diambil alih bila BERJALAN dan lease habis (worker mati); mulai_pada
      // dipertahankan agar jendela retry N-07 dihitung dari percobaan pertama.
      const r = await db.execute<{ mulai_pada: Date | string; baru: boolean }>(sql`
        INSERT INTO job_run (kunci, status, pemegang, lease_sampai, mulai_pada)
        VALUES (${kunci}, 'BERJALAN', ${pemegang}, ${sampai}, ${sekarang})
        ON CONFLICT (kunci) DO UPDATE SET pemegang = EXCLUDED.pemegang, lease_sampai = EXCLUDED.lease_sampai,
                                          diubah_pada = ${sekarang}
        WHERE job_run.status = 'BERJALAN' AND job_run.lease_sampai < ${sekarang}
        RETURNING mulai_pada, (xmax = 0) AS baru`);
      const b = r.rows[0];
      if (b) return { boleh: true, mulai: waktu(b.mulai_pada), ambilAlih: !b.baru };
      const s = await db.execute<{ status: string }>(
        sql`SELECT status FROM job_run WHERE kunci = ${kunci}`,
      );
      return { boleh: false, status: s.rows[0]?.status ?? "TIDAK_ADA" };
    },

    async selesaiLease(grupId, pemegang, status, sekarang, catatan) {
      await db.execute(sql`
        UPDATE job_run SET status = ${status}, selesai_pada = ${sekarang}, lease_sampai = NULL,
                           cursor = ${catatan.slice(0, 200)}, diubah_pada = ${sekarang}
         WHERE kunci = ${kunciJobTerbitOtomatis(grupId)} AND pemegang = ${pemegang}
           AND status = 'BERJALAN'`);
    },

    async lepasLease(grupId, pemegang) {
      await db.execute(sql`
        DELETE FROM job_run WHERE kunci = ${kunciJobTerbitOtomatis(grupId)} AND pemegang = ${pemegang}
           AND status = 'BERJALAN'`);
    },

    persiapan: (grupId, sekarang, menitPerlindungan) =>
      db.transaction(async (tx): Promise<HasilPersiapanDb> => {
        const g = await kunciGrup(tx, grupId);
        if (!g || !mengumpulkan(g)) return { jenis: "TUTUP", alasan: "GRUP_TUTUP" };
        if (g.slotStatus !== "DIBUKA") return { jenis: "TUTUP", alasan: "SLOT_DITUTUP" };
        if (sekarang >= g.cutOffPada) return { jenis: "TUTUP", alasan: "LEWAT_CUTOFF" };
        const ttl = (await bacaKonfigTerbit(tx)).ttlMenit;
        if (ttl === null) return { jenis: "TUTUP", alasan: "TTL_KOSONG" };
        const batas = batasTerbit(g.cutOffPada, ttl);
        if (sekarang < batas) return { jenis: "BELUM_BATAS" };
        // CWE-367: penanda tahan lama di bawah kunci grup SEBELUM membaca anggota. Semua jalur perubahan isi grup
        // memeriksanya di bawah kunci yang sama → tidak ada perubahan sesudah titik ini (penerbitan memakai isi ini).
        await tx.execute(sql`
          UPDATE grup SET persiapan_j04_pada = ${sekarang}, diubah_pada = ${sekarang}
           WHERE id = ${g.id} AND persiapan_j04_pada IS NULL`);
        const anggota = await kunciAnggota(tx, g.id);
        const r = rencanaPersiapan({
          anggota,
          hostAkunId: g.hostAkunId,
          minAkun: g.minAkun,
          batas,
          menitPerlindungan,
          pilihanGagalDibuka: g.pilihanGagalDibuka,
        });
        const perId = new Map(anggota.map((a) => [a.pesertaId, a]));
        const ambil = (ids: readonly string[]) =>
          ids.map((id) => perId.get(id)).filter((a): a is AnggotaDb => a !== undefined);

        // 1. K-39 / N-06: keluarkan anggota (termasuk host) berbarang yang belum Siap + WA-06d.
        const keluar = ambil(r.dikeluarkan);
        await akhiriPeserta(tx, keluar, "DIKELUARKAN", "BELUM_SIAP", sekarang);
        for (const a of keluar) {
          await tulisWa(tx, {
            grupId: g.id,
            akunId: a.akunId,
            template: "grup_dikeluarkan_belum_siap",
            kunci: `wa:grup_dikeluarkan_belum_siap:grup:${g.id}:${a.akunId}`,
            peristiwa: "GRUP_DIKELUARKAN_BELUM_SIAP",
            parameter: { batasPada: batas.toISOString() },
            sekarang,
            basi: g.cutOffPada,
          });
        }

        if (r.hasil.jenis === "BATAL") {
          const sisa = anggota.filter((a) => !r.dikeluarkan.includes(a.pesertaId));
          await batalkanDalam(tx, g, sisa, r.hasil.alasan, sekarang);
          await audit(tx, "J04_GRUP_BATAL", g.id, {
            alasan: r.hasil.alasan,
            dikeluarkan: keluar.length,
            akunSiapBayar: r.akunSiapBayar,
            pilihanGagalDibuka: g.pilihanGagalDibuka,
          });
          return {
            jenis: "SIAP",
            hasil: r.hasil,
            dikeluarkan: keluar.length,
            batalK11: 0,
            hostDipindah: false,
            cutOffPada: g.cutOffPada,
            akunSiapBayar: r.akunSiapBayar,
          };
        }

        // 2. K-11 lanjut harga satuan: anggota berbarang yang tidak memilih lanjut → BATAL + WA-08b.
        const batalK11 = ambil(r.batalK11);
        await akhiriPeserta(tx, batalK11, "BATAL", "K11_TIDAK_LANJUT", sekarang);
        for (const a of batalK11) {
          await tulisWa(tx, {
            grupId: g.id,
            akunId: a.akunId,
            template: "grup_batal",
            kunci: kunciWaCutoff("grup_batal", g.id, a.akunId),
            peristiwa: "GRUP_BATAL",
            parameter: { nominalRp: 0, alasan: "SYARAT_GRUP_TIDAK_TERPENUHI" },
            sekarang,
            basi: new Date(sekarang.getTime() + 72 * 3_600_000),
          });
        }

        // 3. N-06 / K-33: host baru (peserta hidup paling awal bergabung, akun AKTIF).
        if (r.hostBaru !== null) {
          await tx.execute(sql`
            UPDATE peserta_grup SET peran = 'ANGGOTA', diubah_pada = ${sekarang}
             WHERE grup_id = ${g.id} AND peran = 'HOST'
               AND status NOT IN (${sql.join(
                 daftarNonaktif.map((x) => sql`${x}`),
                 sql`, `,
               )})`);
          await tx.execute(sql`
            UPDATE peserta_grup SET peran = 'HOST', diubah_pada = ${sekarang}
             WHERE id = ${r.hostBaru.pesertaId} AND status = 'AKTIF'`);
          await tx.execute(sql`
            UPDATE grup SET host_akun_id = ${r.hostBaru.akunId}, diubah_pada = ${sekarang}
             WHERE id = ${g.id}`);
        }
        await audit(tx, "J04_PERSIAPAN", g.id, {
          hasil: r.hasil.jenis,
          dikeluarkan: keluar.length,
          batalK11: batalK11.length,
          hostDipindah: r.hostBaru !== null,
          akunSiapBayar: r.akunSiapBayar,
        });
        return {
          jenis: "SIAP",
          hasil: r.hasil,
          dikeluarkan: keluar.length,
          batalK11: batalK11.length,
          hostDipindah: r.hostBaru !== null,
          cutOffPada: g.cutOffPada,
          akunSiapBayar: r.akunSiapBayar,
        };
      }),

    batalkan: (grupId, alasan, sekarang, data) =>
      db.transaction(async (tx) => {
        const g = await kunciGrup(tx, grupId);
        if (!g || !mengumpulkan(g)) return false;
        const anggota = await kunciAnggota(tx, g.id);
        const n = await batalkanDalam(tx, g, anggota, alasan, sekarang);
        await audit(tx, "J04_GRUP_BATAL", g.id, { alasan, peserta: n, ...data });
        if (alasan === "TERBIT_OTOMATIS_GAGAL") {
          // Alert NG-12 (T-010 §6): satu baris per grup (grup batal hanya sekali).
          await audit(tx, "ALERT_TERBIT_OTOMATIS_GAGAL", g.id, {
            kode: "TERBIT_OTOMATIS_GAGAL",
            jendela: sekarang.toISOString().slice(0, 13),
            ...data,
          });
        }
        return true;
      }),
  };
}

/** Konfigurasi J-04 (pembaca DB atau transaksi pemanggil). Lihat `KonfigTerbitOtomatis`. */
export async function bacaKonfigTerbit(p: Db | Tx): Promise<KonfigTerbitOtomatis> {
  const kunci = [
    ...Object.values(KUNCI_KONFIG_GRUP),
    KUNCI_KONFIG_TERBIT_OTOMATIS.menitPerlindunganSiap,
  ];
  const baris = await p
    .select({ kunci: konfigurasi.kunci, nilai: konfigurasi.nilai })
    .from(konfigurasi)
    .where(inArray(konfigurasi.kunci, kunci));
  const peta = new Map(baris.map((b) => [b.kunci, b.nilai]));
  let ttlMenit: number | null;
  try {
    ttlMenit = bacaKonfigurasiGrup({
      minAkun: peta.get(KUNCI_KONFIG_GRUP.minAkun),
      minTotalRp: peta.get(KUNCI_KONFIG_GRUP.minTotalRp),
      ttlMenit: peta.get(KUNCI_KONFIG_GRUP.ttlMenit),
      minMenitGrupBaru: peta.get(KUNCI_KONFIG_GRUP.minMenitGrupBaru),
    }).ttlMenit;
  } catch {
    // Konfigurasi grup rusak → batas tidak bisa dihitung → J-04 tidak berjalan (gagal tertutup).
    ttlMenit = null;
  }
  const n = peta.get(KUNCI_KONFIG_TERBIT_OTOMATIS.menitPerlindunganSiap);
  const kosong = n === null || n === undefined;
  const sah =
    typeof n === "number" && Number.isSafeInteger(n) && n > 0 && n <= MENIT_PERLINDUNGAN_MAKS;
  return {
    ttlMenit,
    // CK-12: kosong ATAU rusak → perlindungan penuh (gagal tertutup, tidak pernah lebih longgar).
    menitPerlindungan: sah ? n : null,
    perlindunganRusak: !kosong && !sah,
  };
}
