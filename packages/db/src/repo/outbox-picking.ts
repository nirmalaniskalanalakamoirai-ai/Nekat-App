// Outbox permintaan picking (T-019, T-009 §1/§5): `picking:{grup_id}:v{versi}` dikirim worker lewat
// InventorySource, retry berjenjang sampai 6 jam, lalu GAGAL + antrean tinjauan admin.
// Payload = PermintaanPicking (tanpa nama/HP/alamat; divalidasi skema ketat sebelum disimpan).
import type { EntriOutboxPicking, KlaimOutbox, RepoOutboxPicking } from "@nekat/domain";
import { permintaanPickingSchema, type NamaSumberInventory } from "@nekat/shared";
import { and, eq, sql } from "drizzle-orm";
import type { Db } from "../koneksi.js";
import { antreanTinjauan, logAudit, outbox } from "../skema/index.js";
import {
  kunciGrupPicking,
  kunciInvoicePicking,
  terapkanPickingDiterima,
  terapkanPickingIndividuDiterima,
} from "./pengiriman.js";

/** Kode galat disimpan tanpa pesan bebas (tanpa PII/rahasia). */
const POLA_KODE = /^[A-Z_]{1,40}$/;
const kodeAman = (k: string) => (POLA_KODE.test(k) ? k : "GALAT_LAIN");

/**
 * Hanya pemegang klaim yang boleh mengubah entri: masih MENUNGGU dan `percobaan` sama dengan saat
 * diklaim (worker lain yang mengklaim ulang setelah lease habis menaikkan `percobaan`).
 */
function milikKlaim(k: KlaimOutbox) {
  return and(eq(outbox.id, k.id), eq(outbox.status, "MENUNGGU"), eq(outbox.percobaan, k.percobaan));
}

export interface OpsiRepoOutboxPicking {
  /**
   * INVENTORY_SOURCE aktif (T-066). `local` → picking diterima mengurangi `stok_lokasi.tersedia` di transaksi
   * yang sama; `gudang` → stok tetap snapshot Gudang (tidak disentuh).
   */
  readonly sumberStok: NamaSumberInventory;
}

export function buatRepoOutboxPicking(db: Db, opsi: OpsiRepoOutboxPicking): RepoOutboxPicking {
  const stok = { stokLokal: opsi.sumberStok === "local" };
  return {
    async antrekan(p) {
      const r = permintaanPickingSchema.parse(p);
      const masuk = await db
        .insert(outbox)
        .values({
          grupId: r.grupId,
          jenis: "PICKING",
          kunciIdempotensi: r.kunciIdempotensi,
          payload: r,
        })
        .onConflictDoNothing({ target: outbox.kunciIdempotensi })
        .returning({ id: outbox.id });
      return { baru: masuk.length > 0 };
    },

    async klaim(batas, sekarang, leaseMs) {
      // Lease: kirim_setelah dimajukan saat klaim (tanpa menahan kunci baris selama HTTP ke Gudang).
      // Worker yang mati di tengah jalan → entri jatuh tempo lagi setelah lease habis.
      const hasil = await db.execute<{
        id: string;
        kunci_idempotensi: string;
        payload: unknown;
        percobaan: number;
        dibuat_pada: Date | string;
      }>(sql`
        UPDATE ${outbox} SET
          percobaan = LEAST(${outbox.percobaan} + 1, 32767),
          kirim_setelah = ${new Date(sekarang.getTime() + leaseMs)}
        WHERE ${outbox.id} IN (
          SELECT id FROM ${outbox}
           WHERE jenis = 'PICKING' AND status = 'MENUNGGU' AND kirim_setelah <= ${sekarang}
             -- T-052c (CWE-367): picking pesanan individu hanya diklaim bila pesanannya masih siap diproses
             -- (COD DITERBITKAN/LUNAS, Xendit LUNAS). Yang sudah batal dihentikan job individu-siap.
             AND (invoice_id IS NULL OR EXISTS (
                   SELECT 1 FROM invoice i
                    WHERE i.id = outbox.invoice_id
                      AND ((i.metode_bayar = 'COD' AND i.status IN ('DITERBITKAN', 'LUNAS'))
                           OR (i.metode_bayar = 'XENDIT' AND i.status = 'LUNAS'))
                      -- T-063 IND-08: pesanan yang slotnya batal tidak dipicking.
                      AND NOT EXISTS (SELECT 1 FROM pesanan_individu pi WHERE pi.invoice_id = i.id
                                       AND pi.dibatalkan_pada IS NOT NULL)))
           ORDER BY kirim_setelah
           LIMIT ${batas}
           FOR UPDATE SKIP LOCKED
        )
        RETURNING id, kunci_idempotensi, payload, percobaan, dibuat_pada`);
      return hasil.rows.map((b): EntriOutboxPicking => ({
        id: b.id,
        kunciIdempotensi: b.kunci_idempotensi,
        payload: b.payload,
        percobaan: b.percobaan,
        dibuatPada: new Date(b.dibuat_pada),
      }));
    },

    async tandaiTerkirim(klaim, hasil, sekarang) {
      return db.transaction(async (tx) => {
        // T-040 (G12): grup dikunci LEBIH DULU (urutan kunci grup → anak, sama dengan cut-off), lalu entri
        // outbox ditandai TERKIRIM dan grup HARGA_TERKUNCI → DIPROSES + paket di transaksi yang SAMA.
        // T-052c: picking pesanan individu (outbox.invoice_id) → reservasi_stok invoice FOR UPDATE → invoice
        // FOR SHARE (urutan pembayaran.md §3.5, sama dengan pembatalan COD) → outbox → paket individu.
        // Hanya pemegang klaim yang menang (milikKlaim) → transisi & paket tepat sekali walau dua worker.
        // T-066 (mode lokal): stok_lokasi dikunci sesudah grup (di terapkanPickingDiterima, sebelum peserta) /
        // sebelum reservasi invoice (kunciInvoicePicking), lalu dikurangi hanya bila transisi terjadi.
        const asal = await tx.execute<{ grup_id: string | null; invoice_id: string | null }>(
          sql`SELECT grup_id, invoice_id FROM outbox WHERE id = ${klaim.id}`,
        );
        const grupId = asal.rows[0]?.grup_id ?? null;
        const invoiceId = asal.rows[0]?.invoice_id ?? null;
        const statusGrup = grupId ? await kunciGrupPicking(tx, grupId) : null;
        const inv = invoiceId ? await kunciInvoicePicking(tx, invoiceId, stok) : null;
        const r = await tx
          .update(outbox)
          .set({ status: "TERKIRIM", terkirimPada: sekarang, galatTerakhir: null })
          .where(milikKlaim(klaim))
          .returning({ id: outbox.id });
        if (r.length === 0) return false;
        await tx.insert(logAudit).values({
          jenis: "PICKING_TERKIRIM",
          aktor: "SISTEM",
          refJenis: invoiceId ? "invoice" : "grup",
          refId: invoiceId ?? hasil.grupId,
          data: { status: hasil.status, referensiSumber: hasil.referensiSumber },
        });
        if (grupId) await terapkanPickingDiterima(tx, grupId, statusGrup, sekarang, stok);
        if (invoiceId) await terapkanPickingIndividuDiterima(tx, invoiceId, inv, sekarang, stok);
        return true;
      });
    },

    async jadwalkanUlang(klaim, kirimSetelah, kodeGalat) {
      const r = await db
        .update(outbox)
        .set({ kirimSetelah, galatTerakhir: kodeAman(kodeGalat) })
        .where(milikKlaim(klaim))
        .returning({ id: outbox.id });
      return r.length > 0;
    },

    async tandaiGagal(klaim, kodeGalat, jenisTinjauan) {
      return db.transaction(async (tx) => {
        const [b] = await tx
          .update(outbox)
          .set({ status: "GAGAL", galatTerakhir: kodeAman(kodeGalat) })
          .where(milikKlaim(klaim))
          .returning({
            grupId: outbox.grupId,
            invoiceId: outbox.invoiceId,
            kunci: outbox.kunciIdempotensi,
          });
        if (!b) return false;
        await tx
          .insert(antreanTinjauan)
          .values({
            jenis: jenisTinjauan,
            entitasJenis: b.grupId ? "grup" : b.invoiceId ? "invoice" : "outbox",
            entitasId: b.grupId ?? b.invoiceId ?? klaim.id,
            data: { outboxId: klaim.id, kunciIdempotensi: b.kunci, galat: kodeAman(kodeGalat) },
          })
          .onConflictDoNothing();
        return true;
      });
    },
  };
}
