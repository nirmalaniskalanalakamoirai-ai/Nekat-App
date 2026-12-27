// Rute panel admin penyelesaian pesanan COD (T-051; docs/flow/pembayaran.md §10.3, §12.4), didaftarkan DI DALAM
// plugin `ruteAdmin` sehingga mewarisi semua lapis T-036: sesi penuh ber-TOTP, CSRF untuk mutasi, Origin /
// Sec-Fetch-Site, JSON, batas laju, izin per rute.
//   GET  /api/admin/cod/pesanan                       pesanan COD terbuka (tanpa PII)          cod.lihat
//   GET  /api/admin/cod/pesanan/:id                   detail + konfirmasi + kejadian antar     cod.lihat
//   POST /api/admin/cod/pesanan/:id/tunai             "Tunai diterima" (nomor bukti)           cod.tunai_catat + TOTP
//   POST /api/admin/cod/pesanan/:id/tunai/putuskan    setujui/tolak konfirmasi admin LAIN      cod.tunai_setujui + TOTP
//   POST /api/admin/cod/pesanan/:id/antar             gagal antar / ditolak saat diantar       cod.antar_catat + TOTP
//   POST /api/admin/cod/pesanan/:id/batalkan          K-54 (T-072) batal manual + alasan       cod.batal_pesanan + TOTP
//   T-063 (keputusan.md §17 sementara; repo pasca-kirim):
//   GET  /api/admin/cod/retur                         IND-05 pesanan batal yang barangnya belum kembali  cod.lihat
//   POST /api/admin/cod/pesanan/:id/jadwal-ulang      IND-04 jadwal ulang ke slot lain         cod.jadwal_ulang + TOTP
//   POST /api/admin/cod/pesanan/:id/retur             IND-05 barang kembali + retur stok       pengiriman.retur + TOTP
//   POST /api/admin/cod/pesanan/:id/selisih           AC-02 catat selisih tunai                cod.selisih_catat + TOTP
//   POST /api/admin/cod/pesanan/:id/selisih/putuskan  AC-02 owner LAIN setujui/tolak           cod.selisih_setujui + TOTP
//
// Tindakan: alasan WAJIB, kunci optimistik `versiSebelum` (pesanan_individu.versi), TOTP ulang sekali pakai
// (prasyarat — pesanan ada, COD, DITERBITKAN, versi cocok — dicek SEBELUM kode TOTP dipakai; repo mengulang di
// kunci), log_admin + log_audit di transaksi yang sama (repo). K-60: konfirmasi tunai di atas ambang (ambang
// kosong = semua) menunggu persetujuan admin lain; pencatat tidak bisa memutus sendiri. K-55: tidak ada
// tindakan "tagih ongkir". "Tunai diterima" tetap wajib = sisa bayar; tunai KURANG dicatat lewat /selisih (AC-02:
// piutang/kerugian, LUNAS hanya setelah owner lain menyetujui). CD-09: tidak ada jadwal ulang otomatis.
import {
  bolehBatalManualCod,
  PESAN_BATAL_MANUAL_SUDAH_KIRIM,
  type DetailPascaKirim,
  type DetailPesananCodAdmin,
  type KonfirmasiTunaiAdmin,
  type KonteksLog,
  type PesananCodAdmin,
  type RepoPascaKirim,
  type RepoPenyelesaianCod,
  type SelisihTunaiAdmin,
} from "@nekat/db";
import {
  cekJadwalUlangCod,
  cekReturPaket,
  IZIN,
  JENIS_SELISIH_TUNAI,
  POLA_NOMOR_BUKTI_COD,
  punyaIzin,
} from "@nekat/domain";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { FastifyPluginCallbackZod } from "fastify-type-provider-zod";
import { z } from "zod";

type Router = Parameters<FastifyPluginCallbackZod>[0];

export interface DepRuteCodPesanan {
  readonly repo: RepoPenyelesaianCod | null;
  /** T-063: jadwal ulang, retur, selisih tunai. null → rute tindakan T-063 menjawab 503, detail tanpa blok ini. */
  readonly pascaKirim?: RepoPascaKirim | null;
  readonly sekarang?: () => Date;
  readonly konteks: (req: FastifyRequest, izinKode: string, alasan: string) => KonteksLog;
  readonly verifikasiTotp: (req: FastifyRequest, kode: string) => Promise<boolean>;
  readonly izinSesi: (req: FastifyRequest) => ReadonlySet<string>;
  readonly adminSesi: (req: FastifyRequest) => string;
}

const GALAT = {
  BELUM_SIAP: {
    kode: "COD_ADMIN_BELUM_SIAP",
    pesan: "Panel pesanan COD belum tersedia di server ini.",
  },
  TOTP: {
    kode: "TOTP_TIDAK_VALID",
    pesan:
      "Kode authenticator salah atau sudah dipakai. Tunggu kode berikutnya (30 detik) lalu coba lagi.",
  },
  TIDAK_ADA: { kode: "TIDAK_ADA", pesan: "Pesanan COD tidak ditemukan." },
  VERSI: { kode: "KONFLIK", pesan: "Pesanan ini sudah berubah. Muat ulang lalu periksa lagi." },
  TIDAK_TERBUKA: {
    kode: "KONFLIK",
    pesan: "Pesanan ini sudah selesai atau dibatalkan. Muat ulang lalu periksa lagi.",
  },
  ADA_KONFIRMASI: {
    kode: "KONFLIK",
    pesan: "Tunai pesanan ini sudah dicatat dan menunggu persetujuan admin lain.",
  },
  SUDAH_DITERIMA: { kode: "KONFLIK", pesan: PESAN_BATAL_MANUAL_SUDAH_KIRIM },
  TANPA_KONFIRMASI: {
    kode: "DITOLAK",
    pesan: "Tidak ada konfirmasi tunai yang menunggu untuk pesanan ini.",
  },
  ADMIN_SAMA: {
    kode: "DITOLAK",
    pesan: "Konfirmasi tunai harus diputus admin lain, bukan admin yang mencatatnya.",
  },
  JUMLAH_BEDA: {
    kode: "DITOLAK",
    pesan:
      "Jumlah tunai harus sama dengan sisa bayar pesanan. Selisih tunai belum bisa dicatat di sini.",
  },
} as const;

function adaKontrol(v: string): boolean {
  for (let i = 0; i < v.length; i++) {
    const k = v.charCodeAt(i);
    if ((k < 32 && k !== 9 && k !== 10 && k !== 13) || k === 127) return true;
  }
  return false;
}
const alasanWajib = z
  .string()
  .trim()
  .min(3)
  .max(500)
  .refine((v) => !adaKontrol(v), "Alasan memuat karakter kontrol");
const kodeTotp = z.string().regex(/^\d{6}$/);
const versi = z.string().regex(/^\d{1,20}$/);
const paramId = z.object({ id: z.uuid() });

const iso = (d: Date | null) => (d === null ? null : d.toISOString());

function dtoSelisih(s: SelisihTunaiAdmin, adminSesi: string) {
  return {
    id: s.id,
    sisaBayarRp: s.sisaBayarRp,
    jumlahDiterimaRp: s.jumlahDiterimaRp,
    selisihRp: s.selisihRp,
    jenis: s.jenis,
    nomorBukti: s.nomorBukti,
    status: s.status,
    dicatatOlehNama: s.dicatatOlehNama,
    dicatatOlehSaya: s.dicatatOlehId === adminSesi,
    dicatatPada: s.dicatatPada.toISOString(),
    diputusOlehNama: s.diputusOlehNama,
    diputusPada: iso(s.diputusPada),
  };
}

function dtoPascaKirim(d: DetailPascaKirim, adminSesi: string) {
  return {
    jumlahJadwalUlang: d.jumlahJadwalUlang,
    dibatalkanPada: iso(d.dibatalkanPada),
    paket: d.paket ? { ...d.paket, kembaliPada: iso(d.paket.kembaliPada) } : null,
    jadwalUlang: d.jadwalUlang.map((j) => ({ ...j, dibuatPada: j.dibuatPada.toISOString() })),
    retur: d.retur ? { ...d.retur, dibuatPada: d.retur.dibuatPada.toISOString() } : null,
    selisih: d.selisih.map((s) => dtoSelisih(s, adminSesi)),
    selisihMenunggu: d.selisihMenunggu ? dtoSelisih(d.selisihMenunggu, adminSesi) : null,
    sumberStokRetur: d.sumberStokRetur,
  };
}

/** Nama admin pencatat hanya ditampilkan; id pencatat tidak dikirim. */
function dtoKonfirmasi(k: KonfirmasiTunaiAdmin, adminSesi: string) {
  return {
    id: k.id,
    jumlahRp: k.jumlahRp,
    nomorBukti: k.nomorBukti,
    status: k.status,
    perluPersetujuan: k.perluPersetujuan,
    dicatatOlehNama: k.dicatatOlehNama,
    dicatatPada: k.dicatatPada.toISOString(),
    dicatatOlehSaya: k.dicatatOlehId === adminSesi,
    diputusOlehNama: k.diputusOlehNama,
    diputusPada: iso(k.diputusPada),
  };
}

function dtoPesanan(p: PesananCodAdmin, adminSesi: string) {
  return {
    invoiceId: p.invoiceId,
    nomor: p.nomor,
    status: p.status,
    totalRp: p.totalRp,
    saldoDipakaiRp: p.saldoDipakaiRp,
    sisaBayarRp: p.sisaBayarRp,
    diterbitkanPada: p.diterbitkanPada.toISOString(),
    slot: p.slot,
    jumlahGagalAntar: p.jumlahGagalAntar,
    versi: p.versi,
    konfirmasiMenunggu: p.konfirmasiMenunggu
      ? dtoKonfirmasi(p.konfirmasiMenunggu, adminSesi)
      : null,
  };
}

export function daftarRuteCodPesananAdmin(r: Router, dep: DepRuteCodPesanan): void {
  function repo(reply: FastifyReply): RepoPenyelesaianCod | null {
    if (!dep.repo) {
      void reply.code(503).send(GALAT.BELUM_SIAP);
      return null;
    }
    return dep.repo;
  }
  async function totpLolos(req: FastifyRequest, reply: FastifyReply, kode: string) {
    if (await dep.verifikasiTotp(req, kode)) return true;
    void reply.code(403).send(GALAT.TOTP);
    return false;
  }
  /** Prasyarat umum sebelum TOTP dipakai: ada, versi cocok, masih terbuka. */
  async function prasyarat(
    o: RepoPenyelesaianCod,
    reply: FastifyReply,
    id: string,
    versiSebelum: string,
  ): Promise<DetailPesananCodAdmin | null> {
    const d = await o.detail(id);
    if (!d) {
      void reply.code(404).send(GALAT.TIDAK_ADA);
      return null;
    }
    if (d.versi !== versiSebelum) {
      void reply.code(409).send(GALAT.VERSI);
      return null;
    }
    if (d.status !== "DITERBITKAN") {
      void reply.code(409).send(GALAT.TIDAK_TERBUKA);
      return null;
    }
    return d;
  }

  r.get(
    "/cod/pesanan",
    {
      config: { izinAdmin: IZIN.COD_LIHAT },
      schema: {
        querystring: z.strictObject({
          halaman: z.coerce.number().int().min(1).max(10_000).default(1),
          perHalaman: z.coerce.number().int().min(1).max(100).default(25),
        }),
      },
    },
    async (req, reply) => {
      const o = repo(reply);
      if (!o) return reply;
      const h = await o.daftarTerbuka(req.query.halaman, req.query.perHalaman);
      const saya = dep.adminSesi(req);
      return { total: h.total, pesanan: h.isi.map((p) => dtoPesanan(p, saya)) };
    },
  );

  // T-063 IND-05: pesanan batal yang barangnya perlu dicatat kembali (tanpa PII).
  r.get("/cod/retur", { config: { izinAdmin: IZIN.COD_LIHAT } }, async (_req, reply) => {
    if (!dep.pascaKirim) return reply.code(503).send(GALAT.BELUM_SIAP);
    const isi = await dep.pascaKirim.daftarPerluRetur(100);
    return {
      pesanan: isi.map((x) => ({ ...x, dibatalkanPada: iso(x.dibatalkanPada) })),
    };
  });

  r.get(
    "/cod/pesanan/:id",
    { config: { izinAdmin: IZIN.COD_LIHAT }, schema: { params: paramId } },
    async (req, reply) => {
      const o = repo(reply);
      if (!o) return reply;
      const d = await o.detail(req.params.id);
      if (!d) return reply.code(404).send(GALAT.TIDAK_ADA);
      const izin = dep.izinSesi(req);
      const saya = dep.adminSesi(req);
      const terbuka = d.status === "DITERBITKAN";
      const pk = dep.pascaKirim ? await dep.pascaKirim.detail(req.params.id) : null;
      const sekarang = (dep.sekarang ?? (() => new Date()))();
      const selisihMenunggu = pk?.selisihMenunggu ?? null;
      const tanpaTunaiMenunggu = d.konfirmasiMenunggu === null && selisihMenunggu === null;
      const bolehJadwalUlang =
        pk !== null &&
        tanpaTunaiMenunggu &&
        punyaIzin(izin, IZIN.COD_JADWAL_ULANG) &&
        // Cek syarat tanpa slot tujuan (slot dipilih di form): pakai slot asal yang lebih lambat sebagai dummy.
        cekJadwalUlangCod({
          metodeBayar: pk.metodeBayar,
          statusInvoice: pk.statusInvoice,
          dibatalkan: pk.dibatalkanPada !== null,
          paket: pk.paket,
          jumlahGagalAntar: pk.jumlahGagalAntar,
          jumlahJadwalUlang: pk.jumlahJadwalUlang,
          slotAsal: {
            id: "asal",
            zonaId: pk.zonaId,
            status: pk.slot.status,
            mulaiPada: new Date(0),
          },
          slotTujuan: {
            id: "tujuan",
            zonaId: pk.zonaId,
            status: "DIBUKA",
            mulaiPada: new Date(sekarang.getTime() + 1),
          },
          sekarang,
        }) === null;
      return {
        pesanan: {
          ...dtoPesanan(d, saya),
          konfirmasi: d.konfirmasi.map((k) => dtoKonfirmasi(k, saya)),
          kejadian: d.kejadian.map((k) => ({ ...k, dibuatPada: k.dibuatPada.toISOString() })),
          ambangFourEyesRp: d.ambangFourEyesRp,
          maksJadwalUlang: d.maksJadwalUlang,
          pascaKirim: pk ? dtoPascaKirim(pk, saya) : null,
        },
        calonSlotJadwalUlang:
          bolehJadwalUlang && dep.pascaKirim
            ? await dep.pascaKirim.calonSlot(req.params.id, sekarang)
            : [],
        bolehJadwalUlang,
        bolehRetur:
          pk !== null &&
          punyaIzin(izin, IZIN.PENGIRIMAN_RETUR) &&
          cekReturPaket({
            jenisPesanan: "INDIVIDU",
            statusInvoice: pk.statusInvoice,
            statusPaket: pk.paket?.status ?? null,
          }) === null,
        bolehCatatSelisih:
          pk !== null && terbuka && tanpaTunaiMenunggu && punyaIzin(izin, IZIN.COD_SELISIH_CATAT),
        bolehPutuskanSelisih:
          terbuka &&
          selisihMenunggu !== null &&
          selisihMenunggu.dicatatOlehId !== saya &&
          punyaIzin(izin, IZIN.COD_SELISIH_SETUJUI),
        // Tampilan saja; server tetap memeriksa izin, versi, four-eyes, dan aturan.
        bolehCatatTunai: terbuka && tanpaTunaiMenunggu && punyaIzin(izin, IZIN.COD_TUNAI_CATAT),
        bolehPutuskanTunai:
          terbuka &&
          d.konfirmasiMenunggu !== null &&
          d.konfirmasiMenunggu.dicatatOlehId !== saya &&
          punyaIzin(izin, IZIN.COD_TUNAI_SETUJUI),
        bolehCatatAntar: terbuka && tanpaTunaiMenunggu && punyaIzin(izin, IZIN.COD_ANTAR_CATAT),
        // K-54 (T-072, sementara): batal manual hanya sebelum barang berangkat (repo mengulang di kunci).
        bolehBatalkan:
          terbuka &&
          tanpaTunaiMenunggu &&
          bolehBatalManualCod(pk?.paket?.status ?? null) &&
          punyaIzin(izin, IZIN.COD_BATAL_PESANAN),
      };
    },
  );

  r.post(
    "/cod/pesanan/:id/tunai",
    {
      config: { izinAdmin: IZIN.COD_TUNAI_CATAT },
      schema: {
        params: paramId,
        body: z.strictObject({
          versiSebelum: versi,
          jumlahRp: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
          nomorBukti: z.string().trim().regex(POLA_NOMOR_BUKTI_COD),
          alasan: alasanWajib,
          kodeTotp,
        }),
      },
    },
    async (req, reply) => {
      const o = repo(reply);
      if (!o) return reply;
      const b = req.body;
      const d = await prasyarat(o, reply, req.params.id, b.versiSebelum);
      if (!d) return reply;
      if (d.konfirmasiMenunggu !== null) return reply.code(409).send(GALAT.ADA_KONFIRMASI);
      if (b.jumlahRp !== d.sisaBayarRp) return reply.code(422).send(GALAT.JUMLAH_BEDA);
      if (!(await totpLolos(req, reply, b.kodeTotp))) return reply;
      const log = { ...dep.konteks(req, IZIN.COD_TUNAI_CATAT, b.alasan), alasan: b.alasan };
      return o.catatTunai({
        invoiceId: req.params.id,
        versiSebelum: b.versiSebelum,
        jumlahRp: b.jumlahRp,
        nomorBukti: b.nomorBukti,
        log,
      });
    },
  );

  r.post(
    "/cod/pesanan/:id/tunai/putuskan",
    {
      config: { izinAdmin: IZIN.COD_TUNAI_SETUJUI },
      schema: {
        params: paramId,
        body: z.strictObject({
          versiSebelum: versi,
          konfirmasiId: z.uuid(),
          setuju: z.boolean(),
          alasan: alasanWajib,
          kodeTotp,
        }),
      },
    },
    async (req, reply) => {
      const o = repo(reply);
      if (!o) return reply;
      const b = req.body;
      const d = await prasyarat(o, reply, req.params.id, b.versiSebelum);
      if (!d) return reply;
      if (d.konfirmasiMenunggu?.id !== b.konfirmasiId) {
        return reply.code(422).send(GALAT.TANPA_KONFIRMASI);
      }
      if (d.konfirmasiMenunggu.dicatatOlehId === dep.adminSesi(req)) {
        return reply.code(422).send(GALAT.ADMIN_SAMA);
      }
      if (!(await totpLolos(req, reply, b.kodeTotp))) return reply;
      const log = { ...dep.konteks(req, IZIN.COD_TUNAI_SETUJUI, b.alasan), alasan: b.alasan };
      return o.putuskanTunai({
        invoiceId: req.params.id,
        konfirmasiId: b.konfirmasiId,
        versiSebelum: b.versiSebelum,
        setuju: b.setuju,
        log,
      });
    },
  );

  r.post(
    "/cod/pesanan/:id/antar",
    {
      config: { izinAdmin: IZIN.COD_ANTAR_CATAT },
      schema: {
        params: paramId,
        body: z.strictObject({
          versiSebelum: versi,
          jenis: z.enum(["GAGAL_ANTAR", "DITOLAK"]),
          alasan: alasanWajib,
          kodeTotp,
        }),
      },
    },
    async (req, reply) => {
      const o = repo(reply);
      if (!o) return reply;
      const b = req.body;
      const d = await prasyarat(o, reply, req.params.id, b.versiSebelum);
      if (!d) return reply;
      if (d.konfirmasiMenunggu !== null) return reply.code(409).send(GALAT.ADA_KONFIRMASI);
      if (!(await totpLolos(req, reply, b.kodeTotp))) return reply;
      const log = { ...dep.konteks(req, IZIN.COD_ANTAR_CATAT, b.alasan), alasan: b.alasan };
      return o.catatAntar({
        invoiceId: req.params.id,
        versiSebelum: b.versiSebelum,
        jenis: b.jenis,
        log,
      });
    },
  );

  // K-54 (T-072): pesanan COD yang sudah dibuat tetap COD; admin boleh membatalkan manual dengan alasan.
  r.post(
    "/cod/pesanan/:id/batalkan",
    {
      config: { izinAdmin: IZIN.COD_BATAL_PESANAN },
      schema: {
        params: paramId,
        body: z.strictObject({ versiSebelum: versi, alasan: alasanWajib, kodeTotp }),
      },
    },
    async (req, reply) => {
      const o = repo(reply);
      if (!o) return reply;
      const b = req.body;
      const d = await prasyarat(o, reply, req.params.id, b.versiSebelum);
      if (!d) return reply;
      if (d.konfirmasiMenunggu !== null) return reply.code(409).send(GALAT.ADA_KONFIRMASI);
      const pk = dep.pascaKirim ? await dep.pascaKirim.detail(req.params.id) : null;
      if (!bolehBatalManualCod(pk?.paket?.status ?? null)) {
        return reply.code(409).send(GALAT.SUDAH_DITERIMA);
      }
      if (pk?.selisihMenunggu) return reply.code(409).send(GALAT.ADA_KONFIRMASI);
      if (!(await totpLolos(req, reply, b.kodeTotp))) return reply;
      const log = { ...dep.konteks(req, IZIN.COD_BATAL_PESANAN, b.alasan), alasan: b.alasan };
      return o.batalkanManual({ invoiceId: req.params.id, versiSebelum: b.versiSebelum, log });
    },
  );

  // ---------- T-063 (keputusan.md §17 sementara) ----------

  function pasca(reply: FastifyReply): RepoPascaKirim | null {
    if (!dep.pascaKirim) {
      void reply.code(503).send(GALAT.BELUM_SIAP);
      return null;
    }
    return dep.pascaKirim;
  }
  /** Prasyarat sebelum TOTP dipakai: pesanan individu ada & versi cocok (aturan lain diulang repo di kunci). */
  async function prasyaratPasca(
    o: RepoPascaKirim,
    reply: FastifyReply,
    id: string,
    versiSebelum: string,
  ): Promise<DetailPascaKirim | null> {
    const d = await o.detail(id);
    if (!d) {
      void reply.code(404).send(GALAT.TIDAK_ADA);
      return null;
    }
    if (d.versi !== versiSebelum) {
      void reply.code(409).send(GALAT.VERSI);
      return null;
    }
    return d;
  }

  r.post(
    "/cod/pesanan/:id/jadwal-ulang",
    {
      config: { izinAdmin: IZIN.COD_JADWAL_ULANG },
      schema: {
        params: paramId,
        body: z.strictObject({
          versiSebelum: versi,
          slotTujuanId: z.uuid(),
          alasan: alasanWajib,
          kodeTotp,
        }),
      },
    },
    async (req, reply) => {
      const o = pasca(reply);
      if (!o) return reply;
      const b = req.body;
      const d = await prasyaratPasca(o, reply, req.params.id, b.versiSebelum);
      if (!d) return reply;
      if (d.metodeBayar !== "COD" || d.statusInvoice !== "DITERBITKAN") {
        return reply.code(409).send(GALAT.TIDAK_TERBUKA);
      }
      if (d.selisihMenunggu !== null) return reply.code(409).send(GALAT.ADA_KONFIRMASI);
      if (!(await totpLolos(req, reply, b.kodeTotp))) return reply;
      const log = { ...dep.konteks(req, IZIN.COD_JADWAL_ULANG, b.alasan), alasan: b.alasan };
      return o.jadwalUlang({
        invoiceId: req.params.id,
        versiSebelum: b.versiSebelum,
        slotTujuanId: b.slotTujuanId,
        log,
        ...(dep.sekarang ? { sekarang: dep.sekarang() } : {}),
      });
    },
  );

  r.post(
    "/cod/pesanan/:id/retur",
    {
      config: { izinAdmin: IZIN.PENGIRIMAN_RETUR },
      schema: {
        params: paramId,
        body: z.strictObject({ versiSebelum: versi, alasan: alasanWajib, kodeTotp }),
      },
    },
    async (req, reply) => {
      const o = pasca(reply);
      if (!o) return reply;
      const b = req.body;
      const d = await prasyaratPasca(o, reply, req.params.id, b.versiSebelum);
      if (!d) return reply;
      const h = cekReturPaket({
        jenisPesanan: "INDIVIDU",
        statusInvoice: d.statusInvoice,
        statusPaket: d.paket?.status ?? null,
      });
      if (h === "PAKET_TIDAK_BISA_DIRETUR") {
        return reply
          .code(409)
          .send({ kode: "KONFLIK", pesan: "Paket ini sudah kembali atau diterima." });
      }
      if (h) {
        return reply.code(422).send({
          kode: "DITOLAK",
          pesan:
            h === "PESANAN_BELUM_BATAL"
              ? "Pesanan ini belum dibatalkan. Catat penolakan / gagal antar lebih dulu."
              : "Pesanan ini belum dipaketkan; stoknya sudah dilepas saat dibatalkan.",
        });
      }
      if (!(await totpLolos(req, reply, b.kodeTotp))) return reply;
      const log = { ...dep.konteks(req, IZIN.PENGIRIMAN_RETUR, b.alasan), alasan: b.alasan };
      return o.retur({ invoiceId: req.params.id, versiSebelum: b.versiSebelum, log });
    },
  );

  r.post(
    "/cod/pesanan/:id/selisih",
    {
      config: { izinAdmin: IZIN.COD_SELISIH_CATAT },
      schema: {
        params: paramId,
        body: z.strictObject({
          versiSebelum: versi,
          jumlahDiterimaRp: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
          jenis: z.enum(JENIS_SELISIH_TUNAI),
          nomorBukti: z.string().trim().regex(POLA_NOMOR_BUKTI_COD),
          alasan: alasanWajib,
          kodeTotp,
        }),
      },
    },
    async (req, reply) => {
      const o = pasca(reply);
      if (!o) return reply;
      const b = req.body;
      const d = await prasyaratPasca(o, reply, req.params.id, b.versiSebelum);
      if (!d) return reply;
      if (d.metodeBayar !== "COD" || d.statusInvoice !== "DITERBITKAN") {
        return reply.code(409).send(GALAT.TIDAK_TERBUKA);
      }
      if (d.selisihMenunggu !== null) return reply.code(409).send(GALAT.ADA_KONFIRMASI);
      if (b.jumlahDiterimaRp >= d.sisaBayarRp) {
        return reply.code(422).send({
          kode: "DITOLAK",
          pesan:
            'Selisih tunai hanya untuk tunai yang diterima KURANG dari sisa bayar. Jumlah sama dengan sisa bayar dicatat lewat "Tunai diterima".',
        });
      }
      if (!(await totpLolos(req, reply, b.kodeTotp))) return reply;
      const log = { ...dep.konteks(req, IZIN.COD_SELISIH_CATAT, b.alasan), alasan: b.alasan };
      return o.catatSelisih({
        invoiceId: req.params.id,
        versiSebelum: b.versiSebelum,
        jumlahDiterimaRp: b.jumlahDiterimaRp,
        jenis: b.jenis,
        nomorBukti: b.nomorBukti,
        log,
      });
    },
  );

  r.post(
    "/cod/pesanan/:id/selisih/putuskan",
    {
      config: { izinAdmin: IZIN.COD_SELISIH_SETUJUI },
      schema: {
        params: paramId,
        body: z.strictObject({
          versiSebelum: versi,
          selisihId: z.uuid(),
          setuju: z.boolean(),
          alasan: alasanWajib,
          kodeTotp,
        }),
      },
    },
    async (req, reply) => {
      const o = pasca(reply);
      if (!o) return reply;
      const b = req.body;
      const d = await prasyaratPasca(o, reply, req.params.id, b.versiSebelum);
      if (!d) return reply;
      if (d.selisihMenunggu?.id !== b.selisihId) {
        return reply.code(422).send({
          kode: "DITOLAK",
          pesan: "Tidak ada catatan selisih tunai yang menunggu untuk pesanan ini.",
        });
      }
      if (d.selisihMenunggu.dicatatOlehId === dep.adminSesi(req)) {
        return reply.code(422).send({
          kode: "DITOLAK",
          pesan: "Selisih tunai harus diputus owner lain, bukan admin yang mencatatnya.",
        });
      }
      if (!(await totpLolos(req, reply, b.kodeTotp))) return reply;
      const log = { ...dep.konteks(req, IZIN.COD_SELISIH_SETUJUI, b.alasan), alasan: b.alasan };
      return o.putuskanSelisih({
        invoiceId: req.params.id,
        selisihId: b.selisihId,
        versiSebelum: b.versiSebelum,
        setuju: b.setuju,
        log,
      });
    },
  );
}
