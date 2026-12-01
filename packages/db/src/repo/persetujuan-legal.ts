// Repositori dokumen & persetujuan legal (T-017): `dokumen_legal`, `persetujuan_legal`, `log_audit`.
//
// Aturan "sudah setuju" (keputusan §3, F-23) ada di @nekat/domain `statusPersetujuanLegal` — SATU
// sumber untuk layar persetujuan dan gerbang buat/gabung grup. `sudahSetujuSk` di sini punya tanda
// tangan & semantik yang sama dengan versi di PR #43 (packages/db/src/repo/grup.ts); setelah #43
// di-merge, salinan di grup.ts dihapus dan diganti impor dari berkas ini (docs/spec/T-017 §6).
//
// Data minimum: persetujuan hanya mencatat akun, dokumen, waktu, kanal. `ip_hmac` dan
// `user_agent_ringkas` sengaja tidak diisi (menunggu keputusan SK-03).
import {
  cekVersiDisetujui,
  statusPersetujuanLegal,
  sudahSetujuSemuaLegal,
  type DokumenLegalRingkas,
  type StatusPersetujuanJenis,
} from "@nekat/domain";
import type { JenisLegal, KanalPersetujuan } from "@nekat/shared";
import { eq, sql } from "drizzle-orm";
import type { Db } from "../koneksi.js";
import type { DokumenLegalBerkas } from "../legal/manifes.js";
import { akun, dokumenLegal, logAudit, persetujuanLegal } from "../skema/index.js";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Pembaca = Db | Tx;

export interface DokumenLegalTersimpan extends DokumenLegalRingkas {
  readonly hashIsi: Buffer;
}

export async function daftarDokumenLegal(tx: Pembaca): Promise<DokumenLegalTersimpan[]> {
  const baris = await tx
    .select({
      id: dokumenLegal.id,
      jenis: dokumenLegal.jenis,
      versi: dokumenLegal.versi,
      berlakuMulai: dokumenLegal.berlakuMulai,
      wajibSetujuUlang: dokumenLegal.wajibSetujuUlang,
      hashIsi: dokumenLegal.hashIsi,
    })
    .from(dokumenLegal);
  // CHECK `dokumen_legal_jenis` menjamin jenis ∈ JENIS_LEGAL.
  return baris.map((b) => ({ ...b, jenis: b.jenis as JenisLegal }));
}

async function idDisetujuiAkun(tx: Pembaca, akunId: string): Promise<Set<string>> {
  const baris = await tx
    .select({ id: persetujuanLegal.dokumenLegalId })
    .from(persetujuanLegal)
    .where(eq(persetujuanLegal.akunId, akunId));
  return new Set(baris.map((b) => b.id));
}

export async function statusPersetujuanAkun(
  tx: Pembaca,
  akunId: string,
  sekarang: Date,
): Promise<StatusPersetujuanJenis[]> {
  const [dokumen, disetujui] = await Promise.all([
    daftarDokumenLegal(tx),
    idDisetujuiAkun(tx, akunId),
  ]);
  return statusPersetujuanLegal(dokumen, disetujui, sekarang);
}

/**
 * Keputusan §3 + F-23: akun sudah menyetujui S&K DAN Kebijakan Privasi yang berlaku (lihat
 * `statusPersetujuanLegal`). Dokumen belum ada → false (gagal tertutup). Tanda tangan sama dengan
 * `sudahSetujuSk` di PR #43 agar bisa langsung menggantikannya.
 */
export async function sudahSetujuSk(tx: Pembaca, akunId: string, sekarang: Date): Promise<boolean> {
  return sudahSetujuSemuaLegal(await statusPersetujuanAkun(tx, akunId, sekarang));
}

export interface PermintaanSetuju {
  readonly akunId: string;
  /**
   * Versi + hash isi yang DITAMPILKAN ke pengguna. Hash wajib sama dengan `dokumen_legal.hash_isi`
   * versi berlaku (bukti teks yang disetujui = teks yang tercatat).
   */
  readonly dokumen: readonly {
    readonly jenis: JenisLegal;
    readonly versi: string;
    readonly hashIsi: Buffer;
  }[];
  readonly kanal: KanalPersetujuan;
  readonly sekarang: Date;
}

export type HasilSetuju =
  | {
      readonly ok: true;
      /** Jumlah persetujuan BARU (0 = semua sudah pernah dicatat: idempoten). */
      readonly baru: number;
      readonly status: StatusPersetujuanJenis[];
    }
  | {
      readonly ok: false;
      readonly alasan:
        "DOKUMEN_BELUM_ADA" | "VERSI_BUKAN_YANG_BERLAKU" | "HASH_TIDAK_COCOK" | "AKUN_TIDAK_AKTIF";
      readonly status: StatusPersetujuanJenis[];
    };

export interface RepoPersetujuanLegal {
  daftarDokumen(): Promise<DokumenLegalTersimpan[]>;
  status(akunId: string, sekarang: Date): Promise<StatusPersetujuanJenis[]>;
  setujui(p: PermintaanSetuju): Promise<HasilSetuju>;
}

export function buatRepoPersetujuanLegal(db: Db): RepoPersetujuanLegal {
  return {
    daftarDokumen: () => daftarDokumenLegal(db),
    status: (akunId, sekarang) => statusPersetujuanAkun(db, akunId, sekarang),
    setujui: (p) =>
      db.transaction(async (tx) => {
        // FOR SHARE: akun tidak bisa dihapus/dianonimkan di tengah pencatatan persetujuan.
        const [a] = await tx
          .select({ status: akun.status })
          .from(akun)
          .where(eq(akun.id, p.akunId))
          .for("share");
        const [dokumen, disetujui] = await Promise.all([
          daftarDokumenLegal(tx),
          idDisetujuiAkun(tx, p.akunId),
        ]);
        const status = statusPersetujuanLegal(dokumen, disetujui, p.sekarang);
        // Hanya akun AKTIF (T-016c: akun DIBEKUKAN/DIHAPUS juga ditolak hook sesi; ini lapis kedua).
        if (a?.status !== "AKTIF") return { ok: false, alasan: "AKUN_TIDAK_AKTIF", status };
        // Semua versi diperiksa dulu; satu salah → tidak ada yang dicatat.
        const target: DokumenLegalRingkas[] = [];
        for (const d of p.dokumen) {
          const c = cekVersiDisetujui(status, d.jenis, d.versi);
          if (!c.ok) return { ok: false, alasan: c.alasan, status };
          const tersimpan = dokumen.find((x) => x.id === c.dokumen.id);
          if (!tersimpan?.hashIsi.equals(d.hashIsi)) {
            return { ok: false, alasan: "HASH_TIDAK_COCOK", status };
          }
          target.push(c.dokumen);
        }
        let baru = 0;
        for (const d of target) {
          const ins = await tx
            .insert(persetujuanLegal)
            .values({
              akunId: p.akunId,
              dokumenLegalId: d.id,
              disetujuiPada: p.sekarang,
              kanal: p.kanal,
            })
            .onConflictDoNothing({
              target: [persetujuanLegal.akunId, persetujuanLegal.dokumenLegalId],
            })
            .returning({ id: persetujuanLegal.id });
          const id = ins[0]?.id;
          if (!id) continue; // sudah pernah disetujui: idempoten, tanpa audit ganda
          baru++;
          await tx.insert(logAudit).values({
            jenis: "PERSETUJUAN_LEGAL",
            aktor: "PENGGUNA",
            refJenis: "akun",
            refId: p.akunId,
            // Tanpa PII: hanya rujukan dokumen + kanal.
            data: {
              persetujuanId: id,
              dokumenLegalId: d.id,
              jenis: d.jenis,
              versi: d.versi,
              kanal: p.kanal,
            },
            waktu: p.sekarang,
          });
        }
        return {
          ok: true,
          baru,
          status: baru > 0 ? await statusPersetujuanAkun(tx, p.akunId, p.sekarang) : status,
        };
      }),
  };
}

// ---------------------------------------------------------------------------------------------
// Pemuat manifes → dokumen_legal (CLI `muat-legal`). Idempoten, semua-atau-tidak-sama-sekali.

/** Jarak minimal versi pengganti dari waktu muat (pengguna sempat diberi tahu; SK-06). */
export const JEDA_MINIMAL_PENGGANTI_MS = 5 * 60_000;

export interface OpsiMuatLegal {
  /** Pratinjau: tidak menulis apa pun. */
  readonly kering?: boolean;
  /** Izinkan entri bertanda `draf: true` (dev/staging; production menunggu SK-02). */
  readonly izinkanDraf?: boolean;
  /** Bawaan `JEDA_MINIMAL_PENGGANTI_MS`. Waktu acuan SELALU jam DB (bukan jam mesin operator). */
  readonly jedaMinimalMs?: number;
}

export interface HasilMuatLegal {
  readonly kering: boolean;
  readonly ditambah: readonly string[];
  readonly sudahAda: readonly string[];
  /** Tidak kosong → tidak ada yang ditulis. */
  readonly konflik: readonly string[];
}

const label = (e: { jenis: string; versi: string }) => `${e.jenis} v${e.versi}`;

export async function muatDokumenLegal(
  db: Db,
  entri: readonly DokumenLegalBerkas[],
  opsi: OpsiMuatLegal = {},
): Promise<HasilMuatLegal> {
  const kering = opsi.kering ?? false;
  const jeda = opsi.jedaMinimalMs ?? JEDA_MINIMAL_PENGGANTI_MS;
  return db.transaction(async (tx) => {
    // Satu pemuat pada satu waktu (dua operator menjalankan CLI bersamaan).
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended('muat-legal', 7017))`);
    // Jam DB SETELAH kunci didapat (clock_timestamp, bukan now() = awal transaksi yang bisa jauh
    // sebelumnya bila menunggu kunci). Jam mesin operator tidak dipakai.
    const jam = await tx.execute<{ kini: Date | string }>(sql`SELECT clock_timestamp() AS kini`);
    const kini = new Date(jam.rows[0]?.kini ?? Number.NaN).getTime();
    if (Number.isNaN(kini)) throw new Error("muat-legal: jam DB tidak terbaca");
    const ada = await daftarDokumenLegal(tx);
    const ditambah: string[] = [];
    const sudahAda: string[] = [];
    const konflik: string[] = [];
    const baru: DokumenLegalBerkas[] = [];
    for (const e of entri) {
      const lama = ada.find((d) => d.jenis === e.jenis && d.versi === e.versi);
      if (lama) {
        if (!lama.hashIsi.equals(e.hashIsi)) {
          konflik.push(`${label(e)}: isi berkas berbeda dari yang sudah dimuat (buat versi baru)`);
        } else if (
          lama.berlakuMulai.getTime() !== e.berlakuMulai.getTime() ||
          lama.wajibSetujuUlang !== e.wajibSetujuUlang
        ) {
          konflik.push(`${label(e)}: berlakuMulai/wajibSetujuUlang berbeda dari yang sudah dimuat`);
        } else {
          sudahAda.push(label(e));
        }
        continue;
      }
      if (e.draf && !opsi.izinkanDraf) {
        konflik.push(`${label(e)}: masih DRAF (pakai --izinkan-draf hanya untuk dev/staging)`);
        continue;
      }
      const sejenis = ada.filter((d) => d.jenis === e.jenis);
      const maks = Math.max(...sejenis.map((d) => d.berlakuMulai.getTime()));
      if (sejenis.length > 0 && e.berlakuMulai.getTime() <= maks) {
        konflik.push(`${label(e)}: berlakuMulai harus lebih baru dari semua versi yang sudah ada`);
        continue;
      }
      // Versi pengganti tidak boleh berlaku surut (persetujuan yang sudah dicatat jadi kabur) dan
      // harus memberi jeda minimal dari saat dimuat.
      if (sejenis.length > 0 && e.berlakuMulai.getTime() < kini) {
        konflik.push(`${label(e)}: berlakuMulai tidak boleh di masa lalu untuk versi pengganti`);
        continue;
      }
      if (sejenis.length > 0 && e.berlakuMulai.getTime() < kini + jeda) {
        konflik.push(
          `${label(e)}: versi pengganti harus berlaku minimal ${String(Math.ceil(jeda / 60_000))} menit setelah dimuat`,
        );
        continue;
      }
      baru.push(e);
    }
    if (konflik.length > 0 || kering) {
      return { kering, ditambah: baru.map(label), sudahAda, konflik };
    }
    for (const e of baru) {
      const [r] = await tx
        .insert(dokumenLegal)
        .values({
          jenis: e.jenis,
          versi: e.versi,
          hashIsi: e.hashIsi,
          berlakuMulai: e.berlakuMulai,
          wajibSetujuUlang: e.wajibSetujuUlang,
        })
        .returning({ id: dokumenLegal.id });
      await tx.insert(logAudit).values({
        jenis: "DOKUMEN_LEGAL_DIMUAT",
        aktor: "SISTEM",
        refJenis: "dokumen_legal",
        refId: r?.id ?? null,
        data: {
          jenis: e.jenis,
          versi: e.versi,
          hashIsi: e.hashIsi.toString("hex"),
          berlakuMulai: e.berlakuMulai.toISOString(),
          wajibSetujuUlang: e.wajibSetujuUlang,
          draf: e.draf,
        },
      });
      ditambah.push(label(e));
    }
    return { kering, ditambah, sudahAda, konflik };
  });
}
