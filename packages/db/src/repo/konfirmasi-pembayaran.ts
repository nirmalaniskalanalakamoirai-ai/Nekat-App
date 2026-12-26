// Repositori konfirmasi pembayaran (T-030, port RepoKonfirmasi — docs/flow/pembayaran.md §6, §6.2, §6.3).
//
// `terapkan` = SATU transaksi (W6 / J-13) dengan urutan kunci §3.5 (ADR §3.2):
//   grup (FOR UPDATE) → peserta invoice (FOR UPDATE, urut id) → invoice (FOR UPDATE) → pembayaran
//   (FOR UPDATE) → [ledger: akun FOR SHARE → akun_saldo FOR UPDATE, di dalam `kredit`]
// Baru SETELAH semua kunci dipegang: insert `webhook_event` (dedup UK) → keputusan §6.2 dari kondisi
// terkunci → efek → `webhook_payload` + `webhook_proses` + outbox WA + log_audit. Galat apa pun = rollback
// (rute menjawab 5xx; tidak ada event "tercatat tapi tidak diproses").
// Insert event sesudah kunci (bukan sebelum) agar dua transaksi tidak saling menunggu di indeks unik
// sambil memegang kunci grup (deadlock).
// T-051 (K-57): invoice INDIVIDU (grup_id NULL) melewati kunci grup & peserta (pembayaran.md §3.5 "Pesanan
// individu: invoice → pembayaran → akun → akun_saldo"); selalu "menerima pembayaran" selama DITERBITKAN.
// T-053a: LUNAS individu → outbox WA `individu_pembayaran_diterima` (kunci per pembayaran, payload tanpa grupId).
// T-061 (K-47): pembayaran individu TERLAMBAT → WA `individu_pembayaran_terlambat` (WA-15 tanpa nama grup).
import {
  BASI_WA_INDIVIDU_JAM,
  BASI_WA_INDIVIDU_TERLAMBAT_JAM,
  hasilDariAksi,
  kunciWaIndividuPembayaran,
  kunciWaIndividuTerlambat,
  payloadWaIndividu,
  putuskanKonfirmasi,
  type AksiKonfirmasi,
  type HasilTerapkan,
  type PembayaranUntukKonfirmasi,
  type RepoKonfirmasi,
  type StatusPembayaran,
  type StatusTagihan,
} from "@nekat/domain";
import { createHash } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "../koneksi.js";
import {
  antreanTinjauan,
  grup,
  invoice,
  invoicePeserta,
  logAudit,
  outbox,
  pembayaran,
  pesertaGrup,
  webhookEvent,
  webhookPayload,
  webhookProses,
} from "../skema/index.js";
import { kredit, type Tx } from "./ledger-saldo.js";

/** Status peserta yang sudah membayar (cache `grup.akun_lunas`, K-12). */
export const STATUS_PESERTA_SUDAH_BAYAR = [
  "LUNAS",
  "TERKUNCI",
  "DIPROSES",
  "DIKIRIM",
  "SIAP_DIAMBIL",
  "DITERIMA",
  "DITOLAK",
  "DANA_DITAHAN",
  "TIDAK_DIAMBIL",
] as const;

const JAM_MS = 3_600_000;

/** Kunci outbox WA (T-010 §2.1): `wa:{template}:{ref_jenis}:{ref_id}:{akun_id}`. */
export const kunciWaPembayaran = (
  template: "pembayaran_diterima" | "pembayaran_terlambat",
  pembayaranId: string,
  akunId: string,
) => `wa:${template}:pembayaran:${pembayaranId}:${akunId}`;

export const kunciCek = (pembayaranId: string) => `cek:${pembayaranId}`;
export const kunciBatalXendit = (pembayaranId: string, xenditRef: string) =>
  `batal-xendit:${pembayaranId}:${xenditRef}`;

const POLA_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** UUID deterministik dari teks (bentuk v8/varian RFC): id entitas tinjauan agregat. */
export function uuidDeterministik(teks: string): string {
  const h = createHash("sha256").update(teks).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** Jam WIB `YYYY-MM-DDTHH+07` (server UTC; WIB hanya di tepi). */
export const jamWib = (t: Date) =>
  `${new Date(t.getTime() + 7 * JAM_MS).toISOString().slice(0, 13)}+07`;

/**
 * Tinjauan PEMBAYARAN_YATIM per TAGIHAN XENDIT (dedup per ref: entitas `tagihan_xendit`, id = UUID di dalam
 * `pr-{uuid}`), sehingga dua tagihan yatim untuk pembayaran yang sama tidak saling menelan. Ref = data.
 */
export async function tinjauanTagihanXenditDb(
  db: Db | Tx,
  xenditRef: string,
  data: Record<string, unknown>,
): Promise<void> {
  const inti = xenditRef.slice(3);
  const entitasId =
    xenditRef.startsWith("pr-") && POLA_UUID.test(inti) ? inti : uuidDeterministik(xenditRef);
  await db
    .insert(antreanTinjauan)
    .values({
      jenis: "PEMBAYARAN_YATIM",
      entitasJenis: "tagihan_xendit",
      entitasId,
      data: { xenditRef: xenditRef.slice(0, 64), ...data },
    })
    .onConflictDoNothing();
}

/** Teks external_id yatim untuk tinjauan: dipotong & hanya karakter aman (bukan PII, tetap dibatasi). */
const externalIdAman = (s: string) => s.slice(0, 100).replace(/[^A-Za-z0-9_.:-]/g, "?");

export async function sisipkanOutboxWa(
  tx: Tx,
  o: {
    readonly template: "pembayaran_diterima" | "pembayaran_terlambat";
    readonly peristiwa: "TAGIHAN_LUNAS" | "PEMBAYARAN_TERLAMBAT";
    readonly pembayaranId: string;
    readonly invoiceId: string;
    readonly grupId: string;
    readonly akunId: string;
    readonly nominalRp: number;
    readonly sekarang: Date;
    readonly basiJam: number;
  },
): Promise<void> {
  // Payload hanya id + nominal milik penerima (T-010 §1.0). Tanpa nomor HP; pengirim (T-035) yang
  // mengambil nomor & nama grup tepat sebelum kirim. Kolom akun_id/kritis menyusul migrasi T-010 (W-02).
  await tx
    .insert(outbox)
    .values({
      grupId: o.grupId,
      jenis: "WA",
      kunciIdempotensi: kunciWaPembayaran(o.template, o.pembayaranId, o.akunId),
      payload: {
        template: o.template,
        versi: 1,
        peristiwa: o.peristiwa,
        kritis: true,
        akunId: o.akunId,
        ref: { jenis: "pembayaran", id: o.pembayaranId },
        parameter: { nominalRp: o.nominalRp, grupId: o.grupId, invoiceId: o.invoiceId },
      },
      kirimSetelah: o.sekarang,
      kedaluwarsaPesan: new Date(o.sekarang.getTime() + o.basiJam * JAM_MS),
    })
    .onConflictDoNothing({ target: outbox.kunciIdempotensi });
}

async function tinjauan(
  tx: Tx,
  jenis: "NOMINAL_TIDAK_COCOK" | "DANA_DITAHAN" | "PEMBAYARAN_YATIM",
  entitasJenis: string,
  entitasId: string,
  data: Record<string, unknown>,
): Promise<void> {
  await tx
    .insert(antreanTinjauan)
    .values({ jenis, entitasJenis, entitasId, data })
    .onConflictDoNothing();
}

/** Satu transisi pembayaran bersyarat; 0 baris = pelanggaran invarian di dalam kunci → rollback. */
export async function ubahPembayaran(
  tx: Tx,
  id: string,
  dari: readonly StatusPembayaran[],
  set: Partial<typeof pembayaran.$inferInsert>,
): Promise<void> {
  const r = await tx
    .update(pembayaran)
    .set(set)
    .where(and(eq(pembayaran.id, id), inArray(pembayaran.status, [...dari])))
    .returning({ id: pembayaran.id });
  if (r.length !== 1) throw new Error("transisi pembayaran tidak berlaku di dalam kunci");
}

/** T-065: ada pengajuan tutup tagihan DISETUJUI untuk tinjauan nominal pembayaran ini. */
async function sudahDiputusAdmin(tx: Tx, pembayaranId: string): Promise<boolean> {
  const r = await tx.execute<{ ada: boolean }>(sql`
    SELECT EXISTS (
      SELECT 1 FROM pengajuan_tinjauan pt JOIN antrean_tinjauan t ON t.id = pt.tinjauan_id
       WHERE t.jenis = 'NOMINAL_TIDAK_COCOK' AND t.entitas_jenis = 'pembayaran'
         AND t.entitas_id = ${pembayaranId} AND pt.status = 'DISETUJUI') AS ada`);
  return r.rows[0]?.ada === true;
}

export function buatRepoKonfirmasi(db: Db): RepoKonfirmasi {
  return {
    async cariPembayaran(id) {
      const [b] = await db
        .select({
          id: pembayaran.id,
          invoiceId: pembayaran.invoiceId,
          metode: pembayaran.metode,
          kanal: pembayaran.kanal,
          jumlahRp: pembayaran.jumlahRp,
          status: pembayaran.status,
          xenditRef: pembayaran.xenditRef,
        })
        .from(pembayaran)
        .where(eq(pembayaran.id, id));
      if (!b) return null;
      return {
        ...b,
        metode: b.metode as PembayaranUntukKonfirmasi["metode"],
        status: b.status as StatusPembayaran,
      };
    },

    async catatYatim(e, diterimaPada) {
      return db.transaction(async (tx) => {
        const [ev] = await tx
          .insert(webhookEvent)
          .values({
            gateway: e.gateway,
            eventIdGateway: e.eventIdGateway,
            externalId: e.externalId.slice(0, 200),
            status: e.status,
            pembayaranId: null,
            diterimaPada,
          })
          .onConflictDoNothing()
          .returning({ id: webhookEvent.id });
        if (!ev) return { baru: false, jumlahJamIni: 0 };
        await tx
          .insert(webhookPayload)
          .values({ webhookEventId: ev.id, payloadRedaksi: e.payloadRedaksi });
        await tx.insert(webhookProses).values({ webhookEventId: ev.id, hasil: "YATIM" });
        // K-58: tidak pernah otomatis LUNAS; admin meninjau dengan bukti Xendit. L2: SATU baris tinjauan
        // agregat per jam WIB (hitungan + ≤ 20 contoh); semua event tetap ada di webhook_event
        // (pembayaran_id NULL) untuk ditelusuri.
        const jam = jamWib(diterimaPada);
        const contoh = JSON.stringify([
          {
            webhookEventId: ev.id,
            externalId: externalIdAman(e.externalId),
            status: e.status,
            jenisProduk: e.jenisProduk,
          },
        ]);
        const r = await tx.execute<{ jumlah: number }>(sql`
          INSERT INTO ${antreanTinjauan} (jenis, entitas_jenis, entitas_id, data)
          VALUES ('PEMBAYARAN_YATIM', 'yatim_per_jam', ${uuidDeterministik(`yatim:${jam}`)},
                  jsonb_build_object('jam', ${jam}::text, 'jumlah', 1, 'contoh', ${contoh}::jsonb))
          ON CONFLICT (jenis, entitas_jenis, entitas_id) WHERE status = 'TERBUKA' DO UPDATE SET
            data = jsonb_set(
              jsonb_set(antrean_tinjauan.data, '{jumlah}',
                        to_jsonb(COALESCE((antrean_tinjauan.data->>'jumlah')::int, 0) + 1)),
              '{contoh}',
              CASE WHEN jsonb_array_length(COALESCE(antrean_tinjauan.data->'contoh', '[]'::jsonb)) < 20
                   THEN COALESCE(antrean_tinjauan.data->'contoh', '[]'::jsonb) || (EXCLUDED.data->'contoh')
                   ELSE antrean_tinjauan.data->'contoh' END)
          RETURNING (data->>'jumlah')::int AS jumlah`);
        return { baru: true, jumlahJamIni: r.rows[0]?.jumlah ?? 1 };
      });
    },

    async eventTercatat(gateway, eventIdGateway) {
      const [b] = await db
        .select({ id: webhookEvent.id })
        .from(webhookEvent)
        .where(
          and(eq(webhookEvent.gateway, gateway), eq(webhookEvent.eventIdGateway, eventIdGateway)),
        )
        .limit(1);
      return b !== undefined;
    },

    async tinjauanRefBeda(pembayaranId, refPayload, refDb, sekarang) {
      // Ref payload belum terverifikasi (tidak boleh di-GET, W4) → agregat per pembayaran per jam WIB:
      // payload palsu berulang hanya menaikkan hitungan; daftar ref unik dibatasi 20.
      const jam = jamWib(sekarang);
      const ref = JSON.stringify([refPayload.slice(0, 64)]);
      const r = await db.execute<{ jumlah: number }>(sql`
        INSERT INTO ${antreanTinjauan} (jenis, entitas_jenis, entitas_id, data)
        VALUES ('PEMBAYARAN_YATIM', 'ref_beda_per_jam',
                ${uuidDeterministik(`refbeda:${pembayaranId}:${jam}`)},
                jsonb_build_object('alasan', 'REF_PAYLOAD_BEDA', 'pembayaranId', ${pembayaranId}::text,
                                   'refDb', ${refDb}::text, 'jam', ${jam}::text, 'jumlah', 1,
                                   'refs', ${ref}::jsonb))
        ON CONFLICT (jenis, entitas_jenis, entitas_id) WHERE status = 'TERBUKA' DO UPDATE SET
          data = jsonb_set(
            jsonb_set(antrean_tinjauan.data, '{jumlah}',
                      to_jsonb(COALESCE((antrean_tinjauan.data->>'jumlah')::int, 0) + 1)),
            '{refs}',
            CASE WHEN jsonb_array_length(COALESCE(antrean_tinjauan.data->'refs', '[]'::jsonb)) < 20
                      AND NOT COALESCE(antrean_tinjauan.data->'refs', '[]'::jsonb) @> (EXCLUDED.data->'refs')
                 THEN COALESCE(antrean_tinjauan.data->'refs', '[]'::jsonb) || (EXCLUDED.data->'refs')
                 ELSE COALESCE(antrean_tinjauan.data->'refs', '[]'::jsonb) END)
        RETURNING (data->>'jumlah')::int AS jumlah`);
      return { baru: (r.rows[0]?.jumlah ?? 1) === 1 };
    },

    async jadwalkanCek(pembayaranId, sekarang) {
      await jadwalkanCekDb(db, pembayaranId, sekarang);
    },

    terapkan: (m) =>
      db.transaction(async (tx): Promise<HasilTerapkan> => {
        const pid = m.pembayaranId;
        // grup_id & invoice_id tidak pernah berubah: aman dibaca sebelum mengunci.
        const [ref] = await tx
          .select({ invoiceId: pembayaran.invoiceId, grupId: invoice.grupId })
          .from(pembayaran)
          .innerJoin(invoice, eq(invoice.id, pembayaran.invoiceId))
          .where(eq(pembayaran.id, pid));
        if (!ref) throw new Error("pembayaran tidak ditemukan");

        const grupId = ref.grupId;
        // 1. grup (pesanan individu: tidak ada grup)
        let statusGrup: string | null = null;
        if (grupId !== null) {
          const [g] = await tx
            .select({ status: grup.status })
            .from(grup)
            .where(eq(grup.id, grupId))
            .for("update");
          if (!g) throw new Error("grup tidak ditemukan");
          statusGrup = g.status;
        }
        // 2. peserta invoice (aktif), urut id (individu: tidak ada baris invoice_peserta → kosong)
        const peserta = await tx
          .select({ id: pesertaGrup.id, status: pesertaGrup.status })
          .from(pesertaGrup)
          .innerJoin(
            invoicePeserta,
            and(
              eq(invoicePeserta.pesertaId, pesertaGrup.id),
              eq(invoicePeserta.invoiceId, ref.invoiceId),
              eq(invoicePeserta.aktif, true),
            ),
          )
          .orderBy(pesertaGrup.id)
          .for("update", { of: pesertaGrup });
        // 3. invoice
        const [inv] = await tx
          .select({
            status: invoice.status,
            kedaluwarsaPada: invoice.kedaluwarsaPada,
            pembayarAkunId: invoice.pembayarAkunId,
          })
          .from(invoice)
          .where(eq(invoice.id, ref.invoiceId))
          .for("update");
        // 4. pembayaran
        const [p] = await tx
          .select({ status: pembayaran.status, jumlahRp: pembayaran.jumlahRp })
          .from(pembayaran)
          .where(eq(pembayaran.id, pid))
          .for("update");
        if (!inv || !p) throw new Error("invoice/pembayaran hilang di dalam kunci");
        // Pembayaran gateway selalu untuk invoice XENDIT (trigger `pembayaran_bukan_cod`): kedaluwarsa terisi.
        if (inv.kedaluwarsaPada === null) throw new Error("invoice tanpa kedaluwarsa (COD)");
        const kedaluwarsaInvoice = inv.kedaluwarsaPada;

        // W6 dedup: UK (gateway, event_id_gateway) & UK (gateway, external_id, status).
        let eventId: string | null = null;
        if (m.event) {
          const [ev] = await tx
            .insert(webhookEvent)
            .values({
              gateway: m.event.gateway,
              eventIdGateway: m.event.eventIdGateway,
              externalId: pid,
              status: m.event.status,
              pembayaranId: pid,
              diterimaPada: m.diterimaPada ?? m.sekarang,
            })
            .onConflictDoNothing()
            .returning({ id: webhookEvent.id });
          if (!ev) {
            return { hasil: "DUPLIKAT", aksi: "ABAIKAN", eventDuplikat: true, danaDitahan: false };
          }
          eventId = ev.id;
        }

        const aksi: AksiKonfirmasi = putuskanKonfirmasi(m.konfirmasi, {
          pembayaranStatus: p.status as StatusPembayaran,
          invoiceStatus: inv.status as StatusTagihan,
          invoiceKedaluwarsaPada: kedaluwarsaInvoice,
          grupMenerimaBayar: grupId === null || statusGrup === "TAGIHAN_TERBIT",
          pesertaMenungguBayar:
            grupId === null ||
            (peserta.length > 0 && peserta.every((x) => x.status === "MENUNGGU_BAYAR")),
        });
        const paidAt = m.konfirmasi.paidAt;
        const waktuWebhook = m.diterimaPada; // W7; NULL untuk job cek (tidak ada webhook)
        let danaDitahan = false;

        switch (aksi.jenis) {
          case "LUNAS": {
            // I3 (§4.1): pembayaran & invoice LUNAS (lunas_pada = paid_at, F-11), peserta → LUNAS (A4).
            await ubahPembayaran(tx, pid, ["MENUNGGU"], {
              status: "LUNAS",
              paidAtGateway: paidAt,
              webhookDiterimaPada: waktuWebhook,
            });
            const ri = await tx
              .update(invoice)
              .set({ status: "LUNAS", lunasPada: paidAt })
              .where(and(eq(invoice.id, ref.invoiceId), eq(invoice.status, "DITERBITKAN")))
              .returning({ id: invoice.id });
            if (ri.length !== 1) throw new Error("invoice tidak DITERBITKAN di dalam kunci");
            if (grupId === null) {
              await tx.insert(logAudit).values({
                jenis: "PESANAN_INDIVIDU_LUNAS",
                aktor: "SISTEM",
                refJenis: "invoice",
                refId: ref.invoiceId,
                data: { pembayaranId: pid, sumber: m.event ? "WEBHOOK" : "CEK" },
              });
              // T-053a (IND-06): WA ke pembayar, nominal = pembayaran ini (milik penerima). Tanpa grupId.
              await tx
                .insert(outbox)
                .values({
                  jenis: "WA",
                  kunciIdempotensi: kunciWaIndividuPembayaran(pid, inv.pembayarAkunId),
                  payload: payloadWaIndividu({
                    template: "individu_pembayaran_diterima",
                    peristiwa: "PESANAN_INDIVIDU_LUNAS",
                    akunId: inv.pembayarAkunId,
                    ref: { jenis: "pembayaran", id: pid },
                    invoiceId: ref.invoiceId,
                    nominalRp: p.jumlahRp,
                  }),
                  kirimSetelah: m.sekarang,
                  kedaluwarsaPesan: new Date(m.sekarang.getTime() + BASI_WA_INDIVIDU_JAM * JAM_MS),
                })
                .onConflictDoNothing({ target: outbox.kunciIdempotensi });
              break;
            }
            await tx
              .update(pesertaGrup)
              .set({ status: "LUNAS" })
              .where(
                and(
                  inArray(
                    pesertaGrup.id,
                    peserta.map((x) => x.id),
                  ),
                  eq(pesertaGrup.status, "MENUNGGU_BAYAR"),
                ),
              );
            // Cache akun lunas (K-12) dihitung ulang dari data di dalam kunci grup. Evaluasi syarat grup
            // (G3/G4) dijalankan cut-off (J-05), bukan di sini.
            await tx.execute(sql`
              UPDATE ${grup} SET akun_lunas = (
                SELECT count(DISTINCT ${pesertaGrup.akunId}) FROM ${pesertaGrup}
                 WHERE ${pesertaGrup.grupId} = ${grupId}
                   AND ${pesertaGrup.status} IN (${sql.join(
                     STATUS_PESERTA_SUDAH_BAYAR.map((s) => sql`${s}`),
                     sql`, `,
                   )})
              ) WHERE ${grup.id} = ${grupId}`);
            await sisipkanOutboxWa(tx, {
              template: "pembayaran_diterima",
              peristiwa: "TAGIHAN_LUNAS",
              pembayaranId: pid,
              invoiceId: ref.invoiceId,
              grupId,
              akunId: inv.pembayarAkunId,
              nominalRp: p.jumlahRp,
              sekarang: m.sekarang,
              basiJam: 24,
            });
            break;
          }
          case "TERLAMBAT": {
            // §6.3: status invoice/peserta/grup TIDAK berubah. Seluruh nominal pembayaran ini → saldo
            // pembayar. Tidak dihitung dua kali: saldo yang dipakai invoice punya jalur sendiri
            // (SALDO_BALIK / tetap melekat pada invoice LUNAS), di sini hanya jumlah_rp pembayaran ini.
            await ubahPembayaran(tx, pid, ["MENUNGGU", "KEDALUWARSA", "GAGAL"], {
              status: "LUNAS_TERLAMBAT",
              paidAtGateway: paidAt,
              webhookDiterimaPada: waktuWebhook,
            });
            const k = await kredit(tx, {
              akunId: inv.pembayarAkunId,
              jumlahRp: p.jumlahRp,
              sumber: { jenis: "BAYAR_TERLAMBAT", pembayaranId: pid },
              // Masa tahan pencairan K-34: nilai konfigurasi belum ada (pencairan dikunci sampai H5).
              dapatDicairkanSejak: null,
            });
            if (!k.ok) {
              // F-10 / FP-13: akun dibekukan/tidak aktif → tanpa kredit, dana ditahan + tinjauan. Saat admin
              // melepas, kredit ditulis dengan kunci yang sama `bayar_terlambat:{pembayaran_id}`.
              danaDitahan = true;
              await tinjauan(tx, "DANA_DITAHAN", "pembayaran", pid, {
                kode: k.kode,
                jenis: "BAYAR_TERLAMBAT",
                jumlahRp: p.jumlahRp,
                invoiceId: ref.invoiceId,
              });
            } else if (!k.duplikat && grupId === null) {
              // K-47 (T-061): pesanan individu — nominal penuh ke saldo + WA-15i (tanpa nama grup).
              await tx
                .insert(outbox)
                .values({
                  jenis: "WA",
                  kunciIdempotensi: kunciWaIndividuTerlambat(pid, inv.pembayarAkunId),
                  payload: payloadWaIndividu({
                    template: "individu_pembayaran_terlambat",
                    peristiwa: "PESANAN_INDIVIDU_TERLAMBAT",
                    akunId: inv.pembayarAkunId,
                    ref: { jenis: "pembayaran", id: pid },
                    invoiceId: ref.invoiceId,
                    nominalRp: p.jumlahRp,
                  }),
                  kirimSetelah: m.sekarang,
                  kedaluwarsaPesan: new Date(
                    m.sekarang.getTime() + BASI_WA_INDIVIDU_TERLAMBAT_JAM * JAM_MS,
                  ),
                })
                .onConflictDoNothing({ target: outbox.kunciIdempotensi });
            } else if (!k.duplikat && grupId !== null) {
              await sisipkanOutboxWa(tx, {
                template: "pembayaran_terlambat",
                peristiwa: "PEMBAYARAN_TERLAMBAT",
                pembayaranId: pid,
                invoiceId: ref.invoiceId,
                grupId,
                akunId: inv.pembayarAkunId,
                nominalRp: p.jumlahRp,
                sekarang: m.sekarang,
                basiJam: 72,
              });
            }
            break;
          }
          case "NOMINAL_TIDAK_COCOK": {
            // W5 / K-58: tidak pernah auto-LUNAS. Invoice tetap DITERBITKAN sampai admin memutuskan.
            if (aksi.ubahStatus) {
              await ubahPembayaran(tx, pid, ["MENUNGGU"], {
                status: "NOMINAL_TIDAK_COCOK",
                paidAtGateway: paidAt,
                webhookDiterimaPada: waktuWebhook,
              });
            }
            // T-065: pembayaran yang nominalnya sudah diputus admin (tutup tagihan DISETUJUI → LUNAS /
            // LUNAS_TERLAMBAT) tidak dibuka lagi sebagai tinjauan baru saat GET/webhook berikutnya tetap beda.
            if (!aksi.ubahStatus && (await sudahDiputusAdmin(tx, pid))) break;
            await tinjauan(tx, "NOMINAL_TIDAK_COCOK", "pembayaran", pid, {
              jumlahDbRp: p.jumlahRp,
              jumlahGatewayRp: m.konfirmasi.jumlahGatewayRp,
              mataUang: m.konfirmasi.mataUang.slice(0, 8),
              statusPembayaran: p.status,
              invoiceId: ref.invoiceId,
            });
            break;
          }
          case "KEDALUWARSA":
            // Invoice tidak ikut kedaluwarsa (job TTL §7); UK satu-hidup lepas → pembeli bisa bayar ulang.
            await ubahPembayaran(tx, pid, ["MENUNGGU"], { status: "KEDALUWARSA" });
            break;
          case "GAGAL":
            await ubahPembayaran(tx, pid, ["MENUNGGU"], {
              status: "GAGAL",
              alasanGagal: "GAGAL_GATEWAY",
            });
            break;
          case "CATAT":
          case "ABAIKAN":
            break;
        }

        const hasil = hasilDariAksi(aksi);
        if (eventId !== null && m.event) {
          await tx
            .insert(webhookPayload)
            .values({ webhookEventId: eventId, payloadRedaksi: m.event.payloadRedaksi });
          await tx.insert(webhookProses).values({ webhookEventId: eventId, hasil });
        }
        if (aksi.jenis !== "CATAT" && aksi.jenis !== "ABAIKAN") {
          await tx.insert(logAudit).values({
            jenis: "PEMBAYARAN_KONFIRMASI",
            aktor: "SISTEM",
            refJenis: "pembayaran",
            refId: pid,
            data: {
              aksi: aksi.jenis,
              hasil,
              sumber: m.event ? "WEBHOOK" : "CEK",
              statusAsal: p.status,
              ...(aksi.jenis === "TERLAMBAT" ? { dalamTtl: aksi.dalamTtl } : {}),
              ...(danaDitahan ? { danaDitahan } : {}),
            },
          });
        }
        return { hasil, aksi: aksi.jenis, eventDuplikat: false, danaDitahan };
      }),
  };
}

/**
 * Permintaan durable job `cek:{pembayaran_id}` (outbox CEK_PEMBAYARAN, migrasi 0009). Dipanggil API sebelum
 * respons dikirim (W5b) dan dari T-029 (SEDANG_DIPERIKSA). Baris lama (sudah dikirim/klaim) dibuka lagi:
 * job cek idempoten, jadi eksekusi tambahan aman.
 */
export async function jadwalkanCekDb(db: Db, pembayaranId: string, sekarang: Date): Promise<void> {
  await db
    .insert(outbox)
    .values({
      jenis: "CEK_PEMBAYARAN",
      kunciIdempotensi: kunciCek(pembayaranId),
      payload: { pembayaranId },
      kirimSetelah: sekarang,
    })
    .onConflictDoUpdate({
      target: outbox.kunciIdempotensi,
      set: { status: "MENUNGGU", kirimSetelah: sekarang, percobaan: 0, galatTerakhir: null },
      setWhere: eq(outbox.jenis, "CEK_PEMBAYARAN"),
    });
}

/**
 * X-05: tagihan gateway yang gagal dibatalkan (T-029 best-effort) dicatat sebagai outbox
 * BATAL_PEMBAYARAN_XENDIT; rekonsiliasi harian mencoba menutupnya lagi.
 */
export async function catatPembatalanGagalDb(
  db: Db,
  pembayaranId: string,
  xenditRef: string,
  sekarang: Date,
): Promise<void> {
  await db
    .insert(outbox)
    .values({
      jenis: "BATAL_PEMBAYARAN_XENDIT",
      kunciIdempotensi: kunciBatalXendit(pembayaranId, xenditRef),
      payload: { pembayaranId, xenditRef, alasan: "BATAL_GAGAL" },
      kirimSetelah: sekarang,
    })
    .onConflictDoNothing({ target: outbox.kunciIdempotensi });
}
