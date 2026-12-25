// Rute panel admin "Harga & Margin" (T-037), didaftarkan DI DALAM plugin `ruteAdmin` sehingga mewarisi
// semua lapis T-036: sesi penuh ber-TOTP (H9), CSRF untuk mutasi, origin/Sec-Fetch-Site, JSON, batas laju.
//   GET  /api/admin/harga                          daftar produk + status tayang (filter)     harga.ubah
//   GET  /api/admin/harga/produk/:id               isian + hasil engine per satuan jual         harga.ubah
//   POST /api/admin/harga/produk/:id/pratinjau     hasil harga per level SEBELUM simpan         harga.ubah
//   PUT  /api/admin/harga/produk/:id               simpan                                       harga.ubah + TOTP
//
// Simpan: alasan WAJIB, kunci optimistik `versiSebelum` (beda → 409), TOTP ulang sekali pakai (`kodeTotp`),
// konfirmasi peringatan (`tandaKonfirmasi` = tanda yang dilihat admin di pratinjau; beda → 422
// PERLU_KONFIRMASI), log_admin + log_audit sebelum/sesudah di transaksi yang sama (repo).
// Validasi = engine T-020 (domain `nilaiPanelHarga`, `galatSimpanHarga`): ≥ modal, pagar KETAT antar level,
// pagar kemasan, tanpa pembulatan. Isian KOSONG boleh disimpan → satuan tidak tayang. Tidak ada angka bawaan.
import { GalatSimpanHarga, type KonteksLog, type RepoAdminHarga } from "@nekat/db";
import {
  dampakPromoBaru,
  dampakPromoHarga,
  galatSimpanHarga,
  IZIN,
  isianSatuan,
  LEVEL_HARGA,
  markupBp,
  nilaiPanelHarga,
  perubahanTayang,
  peringatanHarga,
  snapshotLogHarga,
  tandaKonfirmasi,
  terapkanUbahHarga,
  timpaanDiBawahModalGudang,
  ALASAN_LUAR_HARGA,
  type AturanDiskon,
  type DampakPromoHarga,
  type DataHargaProduk,
  type GalatIsianHarga,
  type HasilPanelHarga,
  type KonfigurasiHarga,
  type PeringatanHarga,
  type PerubahanTayang,
  type UbahHargaProduk,
} from "@nekat/domain";
import type { NamaSumberInventory } from "@nekat/shared";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { FastifyPluginCallbackZod } from "fastify-type-provider-zod";
import { z } from "zod";

type Router = Parameters<FastifyPluginCallbackZod>[0];

/** Bacaan promo untuk peringatan dampak (T-032). null = tanpa peringatan promo. */
export interface SumberPromoHarga {
  aturanDiskonAktif(): Promise<AturanDiskon[]>;
  konfigurasi(): Promise<{ readonly batasBawahBp: number | null }>;
}

export interface DepRuteHargaAdmin {
  readonly repo: RepoAdminHarga | null;
  readonly sumber: NamaSumberInventory;
  readonly konfigurasiHarga: KonfigurasiHarga;
  readonly promo: SumberPromoHarga | null;
  readonly konteks: (req: FastifyRequest, izinKode: string, alasan: string) => KonteksLog;
  /** TOTP ulang per simpan; false = kode salah / sudah dipakai / akun terkunci. */
  readonly verifikasiTotp: (req: FastifyRequest, kode: string) => Promise<boolean>;
  /** Dipanggil setelah simpan berhasil (mis. kosongkan cache katalog agar kartu/detail segera baru). */
  readonly setelahSimpan?: (() => void) | undefined;
  readonly sekarang?: (() => Date) | undefined;
}

const GALAT = {
  BELUM_SIAP: {
    kode: "HARGA_ADMIN_BELUM_SIAP",
    pesan: "Panel harga belum tersedia di server ini.",
  },
  TOTP: {
    kode: "TOTP_TIDAK_VALID",
    pesan:
      "Kode authenticator salah atau sudah dipakai. Tunggu kode berikutnya (30 detik) lalu coba lagi.",
  },
  TIDAK_ADA: { kode: "TIDAK_ADA", pesan: "Produk tidak ditemukan." },
  KONFLIK: {
    kode: "KONFLIK",
    pesan:
      "Harga produk ini sudah diubah admin lain sejak halaman dimuat. Muat ulang lalu periksa lagi.",
  },
} as const;

function adaKontrol(v: string): boolean {
  for (let i = 0; i < v.length; i++) {
    const k = v.charCodeAt(i);
    if ((k < 32 && k !== 9 && k !== 10 && k !== 13) || k === 127) return true;
  }
  return false;
}
const teksWajib = z
  .string()
  .trim()
  .min(3)
  .max(500)
  .refine((v) => !adaKontrol(v), "Memuat karakter kontrol");
const rupiah = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const isianSel = z
  .discriminatedUnion("mode", [
    // Format persen diperiksa domain (galat per isian FORMAT_PERSEN), di sini hanya batas panjang.
    z.strictObject({ mode: z.literal("PERSEN"), persen: z.string().trim().min(1).max(20) }),
    z.strictObject({ mode: z.literal("RUPIAH"), rupiah }),
  ])
  .nullable();
const skemaSatuan = z.strictObject({
  id: z.uuid(),
  // Ketiga level WAJIB dikirim (null = kosong) agar "lupa kirim" tidak menjadi "kosong".
  sel: z.strictObject({ SATUAN: isianSel, MITRA_GROSIR: isianSel, FRANCHISE: isianSel }),
  moqMitraGrosir: z.number().int().positive().max(1_000_000).nullable(),
  bolehGrup: z.boolean(),
  modalRp: rupiah.nullable().optional(),
  timpaan: z
    .strictObject({
      modalRp: rupiah,
      catatan: teksWajib,
      kedaluwarsaPada: z.iso.date().nullable(),
    })
    .nullable()
    .optional(),
});
const skemaUbah = {
  bebasPpn: z.boolean().optional(),
  satuan: z.array(skemaSatuan).max(200),
};
const skemaPratinjau = z.strictObject(skemaUbah);
const skemaSimpan = z.strictObject({
  ...skemaUbah,
  versiSebelum: z.string().regex(/^[0-9a-f]{32}$/),
  alasan: teksWajib,
  kodeTotp: z.string().regex(/^\d{6}$/),
  /** Tanda konfirmasi dari pratinjau (string kosong = tidak ada yang perlu dikonfirmasi). */
  tandaKonfirmasi: z.string().max(20_000),
});
const paramId = z.object({ id: z.uuid() });
const STATUS_FILTER = ["semua", "tidak_tayang", "kurang_lengkap", "tayang"] as const;

// ---------------------------------------------------------------------------------------------------
// DTO
// ---------------------------------------------------------------------------------------------------

function dtoHasil(h: HasilPanelHarga, data: DataHargaProduk) {
  const mentah = new Map(data.sku.flatMap((k) => k.satuan.map((s) => [s.id, s])));
  return {
    status: h.ringkas.status,
    ringkas: h.ringkas,
    bebasPpn: h.bebasPpn,
    sku: h.sku.map((k) => ({
      id: k.id,
      kodeSku: k.kodeSku,
      namaVarian: k.namaVarian,
      aktif: k.aktif,
      satuan: k.satuan.map((s) => {
        const m = mentah.get(s.id);
        return {
          id: s.id,
          jenis: s.jenis,
          label: s.label,
          isi: s.isi,
          isian: m ? isianSatuan(m) : null,
          moqMitraGrosir: m?.moqMitraGrosir ?? null,
          bolehGrup: m?.bolehGrup ?? true,
          modal: {
            efektifRp: s.modalEfektifRp,
            sumber: s.sumberModal,
            tersimpanRp: m?.modal.modalRp ?? null,
            sumberTersimpan: m?.modal.sumber ?? null,
            dataPada: m?.modal.dataPada?.toISOString() ?? null,
          },
          timpaan: m?.timpaan ?? null,
          // T-059 (audit T-046 #7): timpaan aktif < modal Gudang terkini → tandai untuk ditinjau admin.
          timpaanDiBawahModalGudang: m ? timpaanDiBawahModalGudang(m) : false,
          sel: Object.fromEntries(
            LEVEL_HARGA.map((l) => {
              const c = s.tabel.sel[l];
              return [
                l,
                {
                  hargaTerhitung: c.hargaTerhitung,
                  harga: c.harga,
                  margin: c.margin,
                  markupBp: markupBp(c.hargaTerhitung, s.modalEfektifRp),
                  valid: c.valid,
                  aktif: c.aktif,
                  masalah: c.masalah.map((x) => ({ kode: x.kode, jenis: x.jenis, pesan: x.pesan })),
                },
              ];
            }),
          ),
          tayang: s.tayang,
          statusTayang: s.status,
          alasan: [
            ...s.alasanLuar.map((a) => ({ kode: a, pesan: ALASAN_LUAR_HARGA[a] })),
            ...s.tabel.alasanTidakTayang.map((x) => ({ kode: x.kode, pesan: x.pesan })),
          ],
          // Harga kartu = detail (PG-6): fungsi yang sama dengan katalog.
          tampilan: s.tampilan,
          hematGrupRp: s.hematGrupRp,
        };
      }),
    })),
  };
}

interface Evaluasi {
  readonly sesudah: DataHargaProduk;
  readonly hasilSesudah: HasilPanelHarga;
  readonly galat: GalatIsianHarga[];
  readonly peringatan: PeringatanHarga[];
  readonly info: PeringatanHarga[];
  readonly tayang: PerubahanTayang[];
  readonly promo: DampakPromoHarga[];
  readonly tanda: string;
}

export function daftarRuteHargaAdmin(r: Router, dep: DepRuteHargaAdmin): void {
  const H = IZIN.HARGA_UBAH;
  const sekarang = dep.sekarang ?? (() => new Date());

  function repo(reply: FastifyReply): RepoAdminHarga | null {
    if (!dep.repo) {
      void reply.code(503).send(GALAT.BELUM_SIAP);
      return null;
    }
    return dep.repo;
  }

  async function bacaPromo(): Promise<{
    aturan: AturanDiskon[];
    batasBawahBp: number | null;
  }> {
    if (!dep.promo) return { aturan: [], batasBawahBp: null };
    const [aturan, k] = await Promise.all([dep.promo.aturanDiskonAktif(), dep.promo.konfigurasi()]);
    return { aturan, batasBawahBp: k.batasBawahBp };
  }

  /** Penilaian penuh: sebelum vs sesudah. Galat struktural → `{ struktur }`. */
  function evaluasi(
    sebelum: DataHargaProduk,
    ubah: UbahHargaProduk,
    promo: { aturan: AturanDiskon[]; batasBawahBp: number | null },
  ): { struktur: GalatIsianHarga[] } | Evaluasi {
    const t = terapkanUbahHarga(sebelum, ubah, dep.sumber);
    if (!t.ok) return { struktur: t.galat };
    const k = dep.konfigurasiHarga;
    const kini = sekarang();
    const hSebelum = nilaiPanelHarga(sebelum, k, kini);
    const hSesudah = nilaiPanelHarga(t.data, k, kini);
    const pk = { batasBawahBp: promo.batasBawahBp };
    const p = peringatanHarga(hSesudah);
    const pLama = new Set(
      peringatanHarga(hSebelum).konfirmasi.map(
        (x) => `${x.satuanJualId ?? ""}|${x.level ?? ""}|${x.kode}`,
      ),
    );
    // Hanya peringatan yang BARU muncul karena perubahan ini yang wajib dikonfirmasi.
    const peringatanBaru = p.konfirmasi.filter(
      (x) => !pLama.has(`${x.satuanJualId ?? ""}|${x.level ?? ""}|${x.kode}`),
    );
    const tayang = perubahanTayang(hSebelum, hSesudah);
    const promoBaru = dampakPromoBaru(
      dampakPromoHarga(hSebelum, promo.aturan, pk, k),
      dampakPromoHarga(hSesudah, promo.aturan, pk, k),
    );
    return {
      sesudah: t.data,
      hasilSesudah: hSesudah,
      galat: galatSimpanHarga(hSesudah),
      peringatan: peringatanBaru,
      info: [...p.info, ...p.konfirmasi.filter((x) => !peringatanBaru.includes(x))],
      tayang,
      promo: promoBaru,
      tanda: tandaKonfirmasi(peringatanBaru, tayang, promoBaru),
    };
  }

  function dtoEvaluasi(e: Evaluasi) {
    return {
      hasil: dtoHasil(e.hasilSesudah, e.sesudah),
      galat: e.galat,
      peringatan: e.peringatan,
      info: e.info,
      perubahanTayang: e.tayang,
      dampakPromo: e.promo,
      tandaKonfirmasi: e.tanda,
      bisaDisimpan: e.galat.length === 0,
    };
  }

  function konteksPanel() {
    const k = dep.konfigurasiHarga;
    return {
      sumberInventori: dep.sumber,
      ppnDikonfigurasi: k.ppnFaktor !== null,
      levelAktif: k.levelAktif,
      mitraWajibUntukTayang: k.mitraWajibUntukTayang,
    };
  }

  r.get(
    "/harga",
    {
      config: { izinAdmin: H },
      schema: {
        querystring: z.object({
          cari: z
            .string()
            .trim()
            .max(100)
            .optional()
            .transform((v) => (v === "" ? undefined : v)),
          status: z.enum(STATUS_FILTER).default("semua"),
          halaman: z.coerce.number().int().min(1).max(10_000).default(1),
          perHalaman: z.coerce.number().int().min(1).max(100).default(25),
        }),
      },
    },
    async (req, reply) => {
      const o = repo(reply);
      if (!o) return reply;
      const q = req.query;
      const d = await o.daftar({ cari: q.cari });
      const kini = sekarang();
      const semua = d.isi.map((x) => ({ x, h: nilaiPanelHarga(x, dep.konfigurasiHarga, kini) }));
      const tersaring = semua.filter(({ h }) => {
        switch (q.status) {
          case "tidak_tayang":
            return h.ringkas.status === "TIDAK_TAYANG";
          case "kurang_lengkap":
            return h.ringkas.status === "KURANG_LENGKAP";
          case "tayang":
            return h.ringkas.status === "TAYANG";
          default:
            return true;
        }
      });
      const awal = (q.halaman - 1) * q.perHalaman;
      return {
        konteks: konteksPanel(),
        total: tersaring.length,
        halaman: q.halaman,
        terpotong: d.terpotong,
        jumlahStatus: {
          tidakTayang: semua.filter(({ h }) => h.ringkas.status === "TIDAK_TAYANG").length,
          kurangLengkap: semua.filter(({ h }) => h.ringkas.status === "KURANG_LENGKAP").length,
          tayang: semua.filter(({ h }) => h.ringkas.status === "TAYANG").length,
        },
        produk: tersaring.slice(awal, awal + q.perHalaman).map(({ x, h }) => ({
          id: x.produk.id,
          nama: x.produk.nama,
          aktif: x.produk.aktif,
          bebasPpn: x.produk.bebasPpn,
          status: h.ringkas.status,
          satuan: h.ringkas.satuan,
          satuanTayang: h.ringkas.tayang,
          tanpaHargaGrup: h.ringkas.tanpaHargaGrup,
          // Kode alasan unik (tanpa nominal) untuk lencana daftar.
          alasan: [
            ...new Set(
              h.sku.flatMap((k) =>
                k.satuan.flatMap((s) => [
                  ...s.alasanLuar,
                  ...s.tabel.alasanTidakTayang.map((m) => m.kode),
                ]),
              ),
            ),
          ],
        })),
      };
    },
  );

  r.get(
    "/harga/produk/:id",
    { config: { izinAdmin: H }, schema: { params: paramId } },
    async (req, reply) => {
      const o = repo(reply);
      if (!o) return reply;
      const d = await o.ambil(req.params.id);
      if (!d) return reply.code(404).send(GALAT.TIDAK_ADA);
      const h = nilaiPanelHarga(d.data, dep.konfigurasiHarga, sekarang());
      const p = peringatanHarga(h);
      return {
        konteks: konteksPanel(),
        produk: {
          id: d.data.produk.id,
          nama: d.data.produk.nama,
          aktif: d.data.produk.aktif,
          bebasPpn: d.data.produk.bebasPpn,
          kategoriKode: d.data.kategori.kode,
        },
        versi: d.versi,
        hasil: dtoHasil(h, d.data),
        peringatan: p.konfirmasi,
        info: p.info,
        galat: galatSimpanHarga(h),
      };
    },
  );

  r.post(
    "/harga/produk/:id/pratinjau",
    { config: { izinAdmin: H }, schema: { params: paramId, body: skemaPratinjau } },
    async (req, reply) => {
      const o = repo(reply);
      if (!o) return reply;
      const d = await o.ambil(req.params.id);
      if (!d) return reply.code(404).send(GALAT.TIDAK_ADA);
      const e = evaluasi(
        d.data,
        { bebasPpn: req.body.bebasPpn, satuan: req.body.satuan },
        await bacaPromo(),
      );
      if ("struktur" in e) {
        return reply.code(422).send({
          kode: "DITOLAK",
          pesan: "Isian tidak sesuai produk ini.",
          galat: e.struktur,
        });
      }
      return { versi: d.versi, ...dtoEvaluasi(e) };
    },
  );

  r.put(
    "/harga/produk/:id",
    { config: { izinAdmin: H }, schema: { params: paramId, body: skemaSimpan } },
    async (req, reply) => {
      const o = repo(reply);
      if (!o) return reply;
      const b = req.body;
      const ubah: UbahHargaProduk = { bebasPpn: b.bebasPpn, satuan: b.satuan };
      // Pra-cek tanpa memakai kode TOTP: produk ada, versi sama, tanpa galat, konfirmasi cocok.
      const d = await o.ambil(req.params.id);
      if (!d) return reply.code(404).send(GALAT.TIDAK_ADA);
      if (d.versi !== b.versiSebelum) return reply.code(409).send(GALAT.KONFLIK);
      const promo = await bacaPromo();
      const tolak = (e: { struktur: GalatIsianHarga[] } | Evaluasi, sebelum: DataHargaProduk) => {
        if ("struktur" in e) {
          return {
            kode: "DITOLAK" as const,
            pesan: "Isian tidak sesuai produk ini.",
            rincian: { galat: e.struktur },
          };
        }
        if (e.galat.length > 0) {
          return {
            kode: "DITOLAK" as const,
            pesan: "Harga ditolak: perbaiki isian yang ditandai.",
            rincian: { galat: e.galat },
          };
        }
        // Tanpa perubahan → ditolak di PRA-CEK (sebelum kode TOTP dipakai); repo memeriksa ulang di transaksi.
        if (
          JSON.stringify(snapshotLogHarga(sebelum)) === JSON.stringify(snapshotLogHarga(e.sesudah))
        ) {
          return {
            kode: "TIDAK_ADA_PERUBAHAN" as const,
            pesan: "Tidak ada perubahan untuk disimpan.",
            rincian: {},
          };
        }
        if (e.tanda !== b.tandaKonfirmasi) {
          return {
            kode: "PERLU_KONFIRMASI" as const,
            pesan: "Ada peringatan atau perubahan status tayang yang belum dikonfirmasi.",
            rincian: {
              peringatan: e.peringatan,
              perubahanTayang: e.tayang,
              dampakPromo: e.promo,
              tandaKonfirmasi: e.tanda,
            },
          };
        }
        return null;
      };
      const pra = tolak(evaluasi(d.data, ubah, promo), d.data);
      if (pra) return reply.code(422).send({ kode: pra.kode, pesan: pra.pesan, ...pra.rincian });

      if (!(await dep.verifikasiTotp(req, b.kodeTotp))) return reply.code(403).send(GALAT.TOTP);

      try {
        const h = await o.simpan(
          req.params.id,
          b.versiSebelum,
          ubah,
          (sebelum) => {
            // Validasi ulang atas data SEGAR di dalam transaksi (modal bisa berubah sejak pra-cek).
            const e = evaluasi(sebelum, ubah, promo);
            const t = tolak(e, sebelum);
            if (t) return { ok: false, kode: t.kode, pesan: t.pesan, rincian: t.rincian };
            const ev = e as Evaluasi;
            const tayang = new Map(
              ev.hasilSesudah.sku.flatMap((k) =>
                k.satuan.map((s) => [
                  s.id,
                  {
                    tayang: s.tayang,
                    alasan: [...s.alasanLuar, ...s.tabel.alasanTidakTayang.map((m) => m.kode)],
                  },
                ]),
              ),
            );
            return {
              ok: true,
              sesudah: ev.sesudah,
              tayang,
              dikonfirmasi: ev.tanda === "" ? [] : ev.tanda.split(";"),
            };
          },
          { ...dep.konteks(req, H, b.alasan), alasan: b.alasan },
        );
        dep.setelahSimpan?.();
        return { versi: h.versi };
      } catch (err) {
        if (err instanceof GalatSimpanHarga) {
          return reply.code(422).send({ kode: err.kodeSimpan, pesan: err.alasan, ...err.rincian });
        }
        throw err;
      }
    },
  );
}
