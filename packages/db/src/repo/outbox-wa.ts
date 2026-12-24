// Repo pengirim outbox WhatsApp `wa-kirim` (T-035, T-010 §3.3). Implementasi `RepoPengirimWa` (domain).
//
// - Klaim: lease (`lease_sampai`, `pemegang`) + `FOR UPDATE SKIP LOCKED` → pengirim paralel tidak mengambil
//   baris yang sama; baris yang pemegangnya mati jatuh tempo lagi setelah lease habis.
// - `mulaiKirim`: baris `pesan_wa` (UK kunci) ditulis SEBELUM gateway dipanggil. Satu kunci = paling banyak
//   satu panggilan yang mungkin sampai (SP-03).
// - Nomor HP hanya dibaca `nomor()` dan dikembalikan ke pemanggil; tidak pernah ditulis/dicatat di sini.
import {
  KATALOG_TEMPLATE_WA,
  type AlasanTidakDikirim,
  type HasilMulaiKirim,
  type KonteksWa,
  type PenerimaWa,
  type PesanOutboxWa,
  type RepoPengirimWa,
} from "@nekat/domain";
import { sql } from "drizzle-orm";
import type { Db } from "../koneksi.js";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

const POLA_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const POLA_KODE = /^[A-Z0-9_]{1,40}$/;
const kodeAman = (k: string) => (POLA_KODE.test(k) ? k : "GALAT_LAIN");
const uuidAtauNull = (v: unknown): string | null =>
  typeof v === "string" && POLA_UUID.test(v) ? v.toLowerCase() : null;

/** Kode template (payload) yang TIDAK kritis — dasar batas harian (T-010 §2.2). */
const TEMPLATE_TIDAK_KRITIS: readonly string[] = Object.entries(KATALOG_TEMPLATE_WA)
  .filter(([, d]) => !d.kritis)
  .map(([kode]) => kode);

const DAFTAR_TIDAK_KRITIS = sql.join(
  TEMPLATE_TIDAK_KRITIS.map((t) => sql`${t}`),
  sql`, `,
);

const STATUS_SUDAH_TERKIRIM = ["LOG", "DIKIRIM_KE_PENYEDIA", "SENT", "DELIVERED", "READ"];

const tanggal = (v: unknown): Date | null =>
  v === null || v === undefined ? null : new Date(v as string | Date);

function milik(id: string, pemegang: string) {
  return sql`id = ${id} AND pemegang = ${pemegang} AND status = 'MENUNGGU'`;
}

export interface OpsiRepoOutboxWa {
  /** Lease klaim saat `mulaiKirim` diperpanjang (detik). Bawaan 120. */
  readonly leaseDetik?: number;
}

export function buatRepoOutboxWa(db: Db, opsi: OpsiRepoOutboxWa = {}): RepoPengirimWa {
  const leaseDetik = opsi.leaseDetik ?? 120;

  return {
    async jeda() {
      const r = await db.execute<{ cakupan: string }>(sql`SELECT cakupan FROM wa_jeda`);
      const template = new Set<string>();
      let semua = false;
      for (const b of r.rows) {
        if (b.cakupan === "SEMUA") semua = true;
        else if (b.cakupan.startsWith("template:")) template.add(b.cakupan.slice(9));
      }
      return { semua, template };
    },

    async pasangJeda(cakupan, alasan) {
      const a = alasan === "OTENTIKASI" || alasan === "KEBIJAKAN" ? alasan : "TEMPLATE";
      await db.execute(
        sql`INSERT INTO wa_jeda (cakupan, alasan) VALUES (${cakupan}, ${a}) ON CONFLICT (cakupan) DO NOTHING`,
      );
    },

    async klaim(o) {
      const lease = new Date(o.sekarang.getTime() + o.leaseDetik * 1000);
      const r = await db.execute<{
        id: string;
        kunci_idempotensi: string;
        akun_id: string | null;
        payload: Record<string, unknown> | null;
        percobaan: number;
        kedaluwarsa_pesan: Date | string | null;
        kritis: boolean;
        kirim_setelah: Date | string;
      }>(sql`
        UPDATE outbox SET lease_sampai = ${lease}, pemegang = ${o.pemegang}, diubah_pada = ${o.sekarang}
         WHERE id IN (
           SELECT id FROM outbox
            WHERE jenis = 'WA' AND status = 'MENUNGGU' AND kirim_setelah <= ${o.sekarang}
              AND (lease_sampai IS NULL OR lease_sampai <= ${o.sekarang})
            ORDER BY kritis DESC, kirim_setelah
            LIMIT ${o.batas}
            FOR UPDATE SKIP LOCKED)
        RETURNING id, kunci_idempotensi, akun_id, payload, percobaan, kedaluwarsa_pesan, kritis, kirim_setelah`);
      return [...r.rows]
        .sort(
          (a, b) =>
            Number(b.kritis) - Number(a.kritis) ||
            new Date(a.kirim_setelah).getTime() - new Date(b.kirim_setelah).getTime(),
        )
        .map((b): PesanOutboxWa => {
          const p = b.payload ?? {};
          const ref = p["ref"] as { jenis?: unknown; id?: unknown } | undefined;
          const parameter = p["parameter"];
          return {
            id: b.id,
            kunci: b.kunci_idempotensi,
            akunId: b.akun_id ?? uuidAtauNull(p["akunId"]),
            // T-041: template ber-penerima admin (WA-30) membawa id admin di payload (bukan akun).
            adminId: uuidAtauNull(p["adminId"]),
            template: typeof p["template"] === "string" ? p["template"] : "",
            percobaan: b.percobaan,
            kedaluwarsaPesan: tanggal(b.kedaluwarsa_pesan),
            parameter:
              parameter !== null && typeof parameter === "object" && !Array.isArray(parameter)
                ? (parameter as Record<string, unknown>)
                : {},
            ref:
              ref && typeof ref.jenis === "string" && typeof ref.id === "string"
                ? { jenis: ref.jenis, id: ref.id }
                : null,
          };
        });
    },

    async lepas(id, pemegang) {
      await db.execute(
        sql`UPDATE outbox SET lease_sampai = NULL, pemegang = NULL WHERE ${milik(id, pemegang)}`,
      );
    },

    async penerima(akunId, awalHari): Promise<PenerimaWa | null> {
      const r = await db.execute<{
        status: string;
        dianonimkan: boolean;
        ada_nomor: boolean;
        optin: boolean | null;
        tidak_tersedia: boolean | null;
        pengingat_ajak: boolean | null;
        terkirim: number;
      }>(sql`
        SELECT a.status, a.dianonimkan_pada IS NOT NULL AS dianonimkan,
               a.nomor_hp_e164 IS NOT NULL AS ada_nomor,
               (n.wa_optin_pada IS NOT NULL
                 AND (n.wa_optin_dicabut_pada IS NULL OR n.wa_optin_dicabut_pada < n.wa_optin_pada)) AS optin,
               n.wa_tidak_tersedia AS tidak_tersedia, n.pengingat_ajak,
               (SELECT count(*)::int FROM outbox o
                 WHERE o.jenis = 'WA' AND o.akun_id = a.id AND o.status = 'TERKIRIM'
                   AND o.terkirim_pada >= ${awalHari}
                   AND o.payload->>'template' IN (${DAFTAR_TIDAK_KRITIS})) AS terkirim
          FROM akun a LEFT JOIN akun_notifikasi n ON n.akun_id = a.id
         WHERE a.id = ${akunId}`);
      const b = r.rows[0];
      if (!b) return null;
      return {
        status: b.dianonimkan || !b.ada_nomor ? "DIHAPUS" : b.status,
        optin: b.optin === true,
        waTidakTersedia: b.tidak_tersedia === true,
        pengingatAjak: b.pengingat_ajak !== false,
        terkirimTidakKritisHariIni: b.terkirim,
      };
    },

    async konteks(p): Promise<KonteksWa> {
      const par = p.parameter;
      const refId = (jenis: string) => (p.ref?.jenis === jenis ? uuidAtauNull(p.ref.id) : null);
      const invoiceId = uuidAtauNull(par["invoiceId"]) ?? refId("invoice");
      const barisId = uuidAtauNull(par["barisInvoiceId"]) ?? refId("baris");
      let grupId = uuidAtauNull(par["grupId"]) ?? refId("grup");
      let kedaluwarsaTagihan: Date | null = null;
      let jadwalKirim: KonteksWa["jadwalKirim"] = null;
      if (invoiceId) {
        // T-053a: invoice individu (grup_id NULL) → jadwal dari slot `pesanan_individu` (tanpa grup).
        const r = await db.execute<{
          grup_id: string | null;
          kedaluwarsa_pada: Date | string | null;
          slot_mulai: Date | string | null;
          slot_selesai: Date | string | null;
        }>(sql`
          SELECT i.grup_id, i.kedaluwarsa_pada,
                 ((s.tanggal + s.mulai) AT TIME ZONE 'Asia/Jakarta') AS slot_mulai,
                 ((s.tanggal + s.selesai) AT TIME ZONE 'Asia/Jakarta') AS slot_selesai
            FROM invoice i
            LEFT JOIN pesanan_individu p ON i.grup_id IS NULL AND p.invoice_id = i.id
            LEFT JOIN slot_kirim s ON s.id = p.slot_kirim_id
           WHERE i.id = ${invoiceId}`);
        const b = r.rows[0];
        if (b) {
          kedaluwarsaTagihan = tanggal(b.kedaluwarsa_pada);
          grupId ??= b.grup_id;
          const mulai = tanggal(b.slot_mulai);
          const selesai = tanggal(b.slot_selesai);
          if (mulai && selesai) jadwalKirim = { mulai, selesai };
        }
      }
      let namaProduk: string | null = null;
      if (barisId) {
        const r = await db.execute<{ nama_snapshot: string }>(
          sql`SELECT nama_snapshot FROM baris_invoice WHERE id = ${barisId}`,
        );
        namaProduk = r.rows[0]?.nama_snapshot ?? null;
      }
      const kosong: KonteksWa = {
        namaGrup: null,
        kodeGrup: null,
        pesertaId: null,
        kedaluwarsaTagihan,
        cutOffPada: null,
        batasTerbit: null,
        slotMulai: null,
        batasTahan: null,
        jadwalBaru: null,
        namaDropPoint: null,
        namaProduk,
        jadwalKirim,
      };
      if (!grupId) return kosong;
      const r = await db.execute<{
        kode_link: string;
        cut_off_pada: Date | string;
        slot_mulai: Date | string;
        batas_tahan: Date | string | null;
        ttl: unknown;
        peserta_id: string | null;
        drop_point_id: string | null;
      }>(sql`
        SELECT g.kode_link, s.cut_off_pada,
               ((s.tanggal + s.mulai) AT TIME ZONE 'Asia/Jakarta') AS slot_mulai,
               -- T-039: batas tahan F-13 (WA-09 waktuKabar) = mulai − menit_siap_picking bila terisi.
               CASE WHEN s.menit_siap_picking IS NULL THEN NULL
                    ELSE ((s.tanggal + s.mulai) AT TIME ZONE 'Asia/Jakarta')
                         - make_interval(mins => s.menit_siap_picking) END AS batas_tahan,
               (SELECT nilai FROM konfigurasi WHERE kunci = 'invoice.ttl_menit') AS ttl,
               p.id AS peserta_id, p.drop_point_id
          FROM grup g
          JOIN slot_kirim s ON s.id = g.slot_kirim_id
          LEFT JOIN LATERAL (
            SELECT id, drop_point_id FROM peserta_grup
             WHERE grup_id = g.id AND akun_id = ${p.akunId}
             ORDER BY (status NOT IN ('DIKELUARKAN', 'BATAL', 'DIREFUND')) DESC, bergabung_pada DESC
             LIMIT 1) p ON true
         WHERE g.id = ${grupId}`);
      const g = r.rows[0];
      if (!g) return kosong;
      const cutOff = tanggal(g.cut_off_pada);
      const ttl =
        typeof g.ttl === "number" && Number.isSafeInteger(g.ttl) && g.ttl > 0 ? g.ttl : null;
      const dpId = uuidAtauNull(par["dropPointId"]) ?? g.drop_point_id;
      let namaDropPoint: string | null = null;
      if (dpId) {
        const d = await db.execute<{ nama: string }>(
          sql`SELECT nama FROM drop_point WHERE id = ${dpId}`,
        );
        namaDropPoint = d.rows[0]?.nama ?? null;
      }
      let jadwalBaru: KonteksWa["jadwalBaru"] = null;
      const slotTujuan = uuidAtauNull(par["slotTujuanId"]);
      if (slotTujuan) {
        const s = await db.execute<{ mulai: Date | string; selesai: Date | string }>(sql`
          SELECT ((tanggal + mulai) AT TIME ZONE 'Asia/Jakarta') AS mulai,
                 ((tanggal + selesai) AT TIME ZONE 'Asia/Jakarta') AS selesai
            FROM slot_kirim WHERE id = ${slotTujuan}`);
        const b = s.rows[0];
        if (b) jadwalBaru = { mulai: new Date(b.mulai), selesai: new Date(b.selesai) };
      }
      return {
        // Grup belum punya nama (LG-04) → sanitasi memakai "Belanja Bareng".
        namaGrup: null,
        kodeGrup: g.kode_link,
        pesertaId: g.peserta_id,
        kedaluwarsaTagihan,
        cutOffPada: cutOff,
        batasTerbit: cutOff && ttl !== null ? new Date(cutOff.getTime() - ttl * 60_000) : null,
        slotMulai: tanggal(g.slot_mulai),
        batasTahan: g.batas_tahan === null ? null : tanggal(g.batas_tahan),
        jadwalBaru,
        namaDropPoint,
        namaProduk,
      };
    },

    async nomor(akunId) {
      const r = await db.execute<{ nomor_hp_e164: string | null }>(sql`
        SELECT nomor_hp_e164 FROM akun
         WHERE id = ${akunId} AND status = 'AKTIF' AND dianonimkan_pada IS NULL`);
      return r.rows[0]?.nomor_hp_e164 ?? null;
    },

    async penerimaAdmin(adminId) {
      const r = await db.execute<{ status: string }>(
        sql`SELECT status FROM admin WHERE id = ${adminId}`,
      );
      const b = r.rows[0];
      return b ? { status: b.status } : null;
    },

    async nomorAdmin(adminId) {
      const r = await db.execute<{ nomor_hp_e164: string }>(
        sql`SELECT nomor_hp_e164 FROM admin WHERE id = ${adminId} AND status = 'AKTIF'`,
      );
      return r.rows[0]?.nomor_hp_e164 ?? null;
    },

    async tidakDikirim(p, pemegang, alasan: AlasanTidakDikirim, sekarang) {
      await db.execute(sql`
        UPDATE outbox SET status = 'KEDALUWARSA', alasan = ${alasan}, lease_sampai = NULL, pemegang = NULL,
               diubah_pada = ${sekarang}
         WHERE ${milik(p.id, pemegang)}`);
    },

    async tunda(p, pemegang, kirimSetelah) {
      await db.execute(sql`
        UPDATE outbox SET kirim_setelah = ${kirimSetelah}, lease_sampai = NULL, pemegang = NULL
         WHERE ${milik(p.id, pemegang)}`);
    },

    async mulaiKirim(p, pemegang, def, sekarang): Promise<HasilMulaiKirim> {
      return db.transaction(async (tx: Tx) => {
        const pegang = await tx.execute<{ id: string }>(sql`
          UPDATE outbox SET lease_sampai = ${new Date(sekarang.getTime() + leaseDetik * 1000)}
           WHERE ${milik(p.id, pemegang)} RETURNING id`);
        if (pegang.rows.length === 0) return "LEASE_HILANG";
        const baru = await tx.execute<{ id: string }>(sql`
          INSERT INTO pesan_wa (kunci, outbox_id, akun_id, template, kategori, status)
          VALUES (${p.kunci}, ${p.id}, ${p.akunId}, ${def.nama}, ${def.kategori}, 'ANTRE')
          ON CONFLICT (kunci) DO NOTHING RETURNING id`);
        if (baru.rows.length > 0) return "LANJUT";
        const ada = await tx.execute<{ status: string; waktu_kirim: Date | string | null }>(
          sql`SELECT status, waktu_kirim FROM pesan_wa WHERE kunci = ${p.kunci} FOR UPDATE`,
        );
        const b = ada.rows[0];
        if (b && STATUS_SUDAH_TERKIRIM.includes(b.status)) {
          await tx.execute(sql`
            UPDATE outbox SET status = 'TERKIRIM', terkirim_pada = ${tanggal(b.waktu_kirim) ?? sekarang},
                   lease_sampai = NULL, pemegang = NULL, galat_terakhir = NULL, diubah_pada = ${sekarang}
             WHERE id = ${p.id}`);
          return "SUDAH_TERKIRIM";
        }
        // ANTRE = pengirim lain berhenti di tengah panggilan gateway: hasil tidak diketahui (SP-03).
        await tx.execute(sql`
          UPDATE pesan_wa SET status = 'GAGAL', kode_galat = 'HASIL_TIDAK_DIKETAHUI',
                 waktu_gagal = ${sekarang}, diubah_pada = ${sekarang}
           WHERE kunci = ${p.kunci} AND status = 'ANTRE'`);
        await tx.execute(sql`
          UPDATE outbox SET status = 'GAGAL', galat_terakhir = 'HASIL_TIDAK_DIKETAHUI',
                 lease_sampai = NULL, pemegang = NULL, diubah_pada = ${sekarang}
           WHERE id = ${p.id}`);
        return "TIDAK_DIKETAHUI";
      });
    },

    async selesaiKirim(p, hasil, sekarang) {
      await db.transaction(async (tx: Tx) => {
        await tx.execute(sql`
          UPDATE pesan_wa SET status = ${hasil.mode === "log" ? "LOG" : "DIKIRIM_KE_PENYEDIA"},
                 wamid = ${hasil.idPesanPenyedia.slice(0, 200)}, waktu_kirim = ${sekarang},
                 kode_galat = NULL, diubah_pada = ${sekarang}
           WHERE kunci = ${p.kunci}`);
        // Sukses mengalahkan penanda lain (mis. lease diambil alih setelah panggilan lambat).
        await tx.execute(sql`
          UPDATE outbox SET status = 'TERKIRIM', terkirim_pada = ${sekarang}, alasan = NULL,
                 galat_terakhir = NULL, lease_sampai = NULL, pemegang = NULL, diubah_pada = ${sekarang}
           WHERE id = ${p.id} AND status IN ('MENUNGGU', 'GAGAL')`);
      });
    },

    async gagal(p, pemegang, o, sekarang) {
      const kode = kodeAman(o.kode);
      await db.transaction(async (tx: Tx) => {
        const naik = o.naikPercobaan ? 1 : 0;
        if (o.ulangPada !== null) {
          await tx.execute(sql`DELETE FROM pesan_wa WHERE kunci = ${p.kunci} AND status = 'ANTRE'`);
          await tx.execute(sql`
            UPDATE outbox SET percobaan = LEAST(percobaan + ${naik}, 32767), kirim_setelah = ${o.ulangPada},
                   galat_terakhir = ${kode}, lease_sampai = NULL, pemegang = NULL, diubah_pada = ${sekarang}
             WHERE ${milik(p.id, pemegang)}`);
        } else {
          await tx.execute(sql`
            UPDATE pesan_wa SET status = 'GAGAL', kode_galat = ${kode}, waktu_gagal = ${sekarang},
                   diubah_pada = ${sekarang}
             WHERE kunci = ${p.kunci} AND status = 'ANTRE'`);
          await tx.execute(sql`
            UPDATE outbox SET status = ${o.alasan ? "KEDALUWARSA" : "GAGAL"}, alasan = ${o.alasan ?? null},
                   percobaan = LEAST(percobaan + ${naik}, 32767), galat_terakhir = ${kode},
                   lease_sampai = NULL, pemegang = NULL, diubah_pada = ${sekarang}
             WHERE ${milik(p.id, pemegang)}`);
        }
        if (o.tandaiNomorTidakWa && p.akunId) {
          await tx.execute(sql`
            INSERT INTO akun_notifikasi (akun_id, wa_tidak_tersedia) VALUES (${p.akunId}, true)
            ON CONFLICT (akun_id) DO UPDATE SET wa_tidak_tersedia = true, diubah_pada = ${sekarang}`);
        }
      });
    },
  };
}
