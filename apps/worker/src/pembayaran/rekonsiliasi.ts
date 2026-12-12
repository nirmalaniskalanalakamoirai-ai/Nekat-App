// Rekonsiliasi pembayaran harian J-12 (T-030; T-010 §4.3; pembayaran.md §6.4, FP-08, X-05).
//
// 1. Tanggal WIB kemarin, lease `job_run(rekon:{tanggal})` (run ganda/`missed: once` aman).
// 2. Kandidat: MENUNGGU lewat kedaluwarsa_pada, KEDALUWARSA/GAGAL/LUNAS/LUNAS_TERLAMBAT yang berubah status
//    kemarin → GET Xendit (laju `xendit.rekon_per_detik`, DEFAULT 5). Status tertinggal → job J-13 (jalur
//    yang sama dengan webhook; job ini TIDAK PERNAH mengubah status/ledger sendiri). LUNAS yang tidak
//    dikonfirmasi gateway / QR-VA masih terbuka lewat TTL → alert (tanpa koreksi otomatis).
// 3. Tagihan Xendit yang tercatat gagal dibatalkan (outbox BATAL_PEMBAYARAN_XENDIT): best-effort ditutup
//    lagi; ternyata PAID → J-13 (+ tinjauan bila tagihan itu tidak tercatat di baris pembayaran).
// 4. Hasil agregat → `rekonsiliasi_harian`. Ada GET gagal → job_run GAGAL + alert REKON_GAGAL + lempar
//    (pg-boss mengulang; pemeriksaan idempoten).
import type { KlaimOutboxPembayaran, RepoJobPembayaran } from "@nekat/db";
import {
  GalatGateway,
  kategoriRekon,
  nilaiHasilCek,
  type KategoriRekon,
  type PaymentGateway,
} from "@nekat/domain";

const WIB_MS = 7 * 3_600_000;
const HARI_MS = 86_400_000;
const POLA_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const POLA_TANGGAL = /^\d{4}-\d{2}-\d{2}$/;
const POLA_REF = /^pr-[0-9a-f-]{36}$/;

/** Jendela [00.00, 24.00) WIB sebuah tanggal (bawaan: kemarin menurut WIB). Server tetap UTC. */
export function jendelaWib(
  sekarang: Date,
  tanggal?: string,
): {
  tanggal: string;
  mulai: Date;
  akhir: Date;
} {
  let mulaiMs: number;
  if (tanggal !== undefined) {
    mulaiMs = Date.parse(`${tanggal}T00:00:00+07:00`);
  } else {
    const w = new Date(sekarang.getTime() + WIB_MS);
    mulaiMs = Date.UTC(w.getUTCFullYear(), w.getUTCMonth(), w.getUTCDate()) - WIB_MS - HARI_MS;
  }
  return {
    tanggal: new Date(mulaiMs + WIB_MS).toISOString().slice(0, 10),
    mulai: new Date(mulaiMs),
    akhir: new Date(mulaiMs + HARI_MS),
  };
}

export type KodeAlertRekon =
  | "REKON_GAGAL"
  | "REKON_LUNAS_TIDAK_DIKONFIRMASI"
  | "REKON_MASIH_TERBUKA_LEWAT_TTL"
  | "REKON_BATAL_YATIM_GAGAL"
  | "REKON_YATIM_TERBAYAR";

export interface DepRekonsiliasi {
  readonly repo: RepoJobPembayaran;
  readonly gateway: PaymentGateway;
  readonly jadwalkanCek: (pembayaranId: string) => Promise<void>;
  /** Alert operasional (N-08). Hanya kode + id, tanpa PII/nominal. */
  readonly alert: (kode: KodeAlertRekon, ref: string) => void;
  readonly pemegang: string;
  readonly jam?: () => Date;
  readonly tidur?: (ms: number) => Promise<void>;
  readonly lajuBawaanPerDetik?: number;
  readonly ukuranHalaman?: number;
  /** Batas total kandidat per run (pengaman); sisanya ditandai `terpotong`. */
  readonly maksKandidat?: number;
  /** Tenggat waktu pemeriksaan kandidat (detik); lewat → berhenti & `terpotong`. Bawaan ANGGARAN_REKON_DETIK. */
  readonly anggaranDetik?: number;
}

export type HasilRekonsiliasi =
  | { readonly dilewati: true; readonly tanggal: string }
  | {
      readonly dilewati: false;
      readonly tanggal: string;
      readonly dicek: number;
      readonly beda: number;
      readonly galat: number;
      readonly batalYatim: number;
      readonly ringkasan: Record<string, number | boolean>;
    };

const LEASE_MS = 10 * 60_000;
const PERPANJANG_LEASE_MS = 60_000;
/** Pengaman jumlah kandidat per run. */
export const MAKS_KANDIDAT_REKON = 20_000;
/** Maks tagihan yatim yang dicoba ditutup per run. */
export const MAKS_BATAL_YATIM_REKON = 200;
/**
 * Anggaran waktu pemeriksaan kandidat per run (detik). Kandidat = min(MAKS_KANDIDAT_REKON, laju × anggaran);
 * sisanya `terpotong` (run berikutnya). `expireInSeconds` antrean dihitung dari angka ini (jobs.ts).
 */
export const ANGGARAN_REKON_DETIK = 3_600;
const MAKS_PERCOBAAN_BATAL = 5;

const tidurBawaan = (ms: number) =>
  new Promise<void>((s) => {
    setTimeout(s, ms);
  });

export class GalatRekonsiliasi extends Error {
  constructor(readonly galat: number) {
    super(`rekonsiliasi belum selesai: ${String(galat)} pemeriksaan gagal`);
    this.name = "GalatRekonsiliasi";
  }
}

export async function rekonsiliasiPembayaran(
  d: DepRekonsiliasi,
  data?: unknown,
): Promise<HasilRekonsiliasi> {
  const jam = d.jam ?? (() => new Date());
  const tidur = d.tidur ?? tidurBawaan;
  const tanggalMinta =
    data !== null &&
    typeof data === "object" &&
    typeof (data as Record<string, unknown>)["tanggal"] === "string" &&
    POLA_TANGGAL.test((data as Record<string, string>)["tanggal"] ?? "")
      ? (data as Record<string, string>)["tanggal"]
      : undefined;
  const j = jendelaWib(jam(), tanggalMinta);
  const kunci = `rekon:${j.tanggal}`;
  if (!(await d.repo.ambilLease(kunci, d.pemegang, new Date(jam().getTime() + LEASE_MS)))) {
    return { dilewati: true, tanggal: j.tanggal };
  }

  const ringkasan: Record<string, number | boolean> = {};
  const tambah = (k: string) => {
    const n = ringkasan[k];
    ringkasan[k] = (typeof n === "number" ? n : 0) + 1;
  };
  let dicek = 0;
  let beda = 0;
  let galat = 0;
  let batalYatim = 0;

  // Lease diperpanjang berdasarkan WAKTU (bukan jumlah item), termasuk di jalur galat.
  let leaseTerakhir = jam().getTime();
  const jagaLease = async () => {
    if (jam().getTime() - leaseTerakhir < PERPANJANG_LEASE_MS) return;
    leaseTerakhir = jam().getTime();
    if (!(await d.repo.perpanjangLease(kunci, d.pemegang, new Date(leaseTerakhir + LEASE_MS)))) {
      // Lease diambil alih pemegang lain (worker ini dianggap mati) → berhenti.
      throw new Error("lease rekonsiliasi hilang");
    }
  };

  try {
    const laju = Math.max(1, await d.repo.lajuRekonPerDetik(d.lajuBawaanPerDetik ?? 5));
    const jedaMs = Math.ceil(1000 / laju);
    const ukuran = d.ukuranHalaman ?? 200;
    // Batas kandidat diturunkan dari anggaran waktu × laju agar run selesai sebelum expireInSeconds.
    const maks = Math.min(
      d.maksKandidat ?? MAKS_KANDIDAT_REKON,
      Math.floor(laju * ANGGARAN_REKON_DETIK),
    );
    // Tenggat berbasis WAKTU (bukan hanya jumlah): GET lambat/timeout tidak boleh membuat run melewati
    // expireInSeconds antrean. Sisa kandidat diperiksa run berikutnya.
    const tenggatMs = jam().getTime() + (d.anggaranDetik ?? ANGGARAN_REKON_DETIK) * 1000;
    let setelah: string | null = null;
    let total = 0;

    for (;;) {
      const halaman = await d.repo.kandidatRekon({
        mulai: j.mulai,
        akhir: j.akhir,
        sekarang: jam(),
        setelahId: setelah,
        batas: ukuran,
      });
      if (halaman.length === 0) break;
      for (const c of halaman) {
        setelah = c.id;
        if (total >= maks || jam().getTime() >= tenggatMs) {
          ringkasan["terpotong"] = true;
          break;
        }
        total++;
        let kat: KategoriRekon;
        try {
          const h = await d.gateway.cekStatus({ pembayaranId: c.id, xenditRef: c.xenditRef });
          const lewat = c.kedaluwarsaPada !== null && c.kedaluwarsaPada.getTime() < jam().getTime();
          kat = kategoriRekon(c, nilaiHasilCek(c, h), lewat);
          dicek++;
        } catch (e) {
          if (!(e instanceof GalatGateway)) throw e;
          if (e.kode === "KONFIGURASI") throw e; // kunci salah: hentikan run, jangan banjiri Xendit
          galat++;
          tambah(`galat_${e.kode}`);
          await jagaLease();
          await tidur(jedaMs);
          continue;
        }
        if (kat !== "SAMA") {
          beda++;
          tambah(kat);
        }
        if (kat === "PERLU_CEK") await d.jadwalkanCek(c.id);
        else if (kat === "LUNAS_TIDAK_DIKONFIRMASI")
          d.alert("REKON_LUNAS_TIDAK_DIKONFIRMASI", c.id);
        else if (kat === "MASIH_TERBUKA_LEWAT_TTL") d.alert("REKON_MASIH_TERBUKA_LEWAT_TTL", c.id);
        await jagaLease();
        await tidur(jedaMs);
      }
      if (ringkasan["terpotong"] === true || halaman.length < ukuran) break;
    }

    // Tagihan Xendit yang tercatat gagal dibatalkan (X-05).
    const klaim = await d.repo.klaimOutbox(
      "BATAL_PEMBAYARAN_XENDIT",
      MAKS_BATAL_YATIM_REKON,
      jam(),
      LEASE_MS,
    );
    for (const k of klaim) {
      const r = await tutupTagihanYatim(d, k, jam);
      if (r === "DITUTUP") batalYatim++;
      if (r === "TERBAYAR") beda++;
      tambah(`batal_${r}`);
      await jagaLease();
      await tidur(jedaMs);
    }

    const angka = {
      jumlahDicek: dicek,
      jumlahBeda: beda,
      jumlahGalat: galat,
      jumlahBatalYatim: batalYatim,
      ringkasan,
    };
    if (galat > 0) {
      await d.repo.simpanRekon(j.tanggal, angka, null);
      await d.repo.selesaiLease(kunci, d.pemegang, "GAGAL", jam());
      d.alert("REKON_GAGAL", kunci);
      throw new GalatRekonsiliasi(galat);
    }
    await d.repo.simpanRekon(j.tanggal, angka, jam());
    await d.repo.selesaiLease(kunci, d.pemegang, "SELESAI", jam());
    return { dilewati: false, tanggal: j.tanggal, dicek, beda, galat, batalYatim, ringkasan };
  } catch (e) {
    if (!(e instanceof GalatRekonsiliasi)) {
      await d.repo.selesaiLease(kunci, d.pemegang, "GAGAL", jam()).catch(() => undefined);
      d.alert("REKON_GAGAL", kunci);
    }
    throw e;
  }
}

type HasilTutup = "DITUTUP" | "SUDAH_TIDAK_AKTIF" | "TERBAYAR" | "DIULANG" | "GAGAL" | "RUSAK";

async function tutupTagihanYatim(
  d: DepRekonsiliasi,
  k: KlaimOutboxPembayaran,
  jam: () => Date,
): Promise<HasilTutup> {
  const p = k.payload as Record<string, unknown> | null;
  const pid = typeof p?.["pembayaranId"] === "string" ? p["pembayaranId"].toLowerCase() : "";
  // xenditRef null (T-033a R1, J-01 "tidak ada" pasti): tutup berbasis reference_id = pembayaran.id.
  const tanpaRef = p !== null && p["xenditRef"] === null;
  const ref = typeof p?.["xenditRef"] === "string" ? p["xenditRef"] : "";
  if (!POLA_UUID.test(pid) || (!tanpaRef && !POLA_REF.test(ref))) {
    await d.repo.selesaiOutbox(k, "GAGAL", jam(), "PAYLOAD_RUSAK");
    return "RUSAK";
  }
  const ulang = async (kode: string): Promise<HasilTutup> => {
    if (k.percobaan >= MAKS_PERCOBAAN_BATAL) {
      await d.repo.selesaiOutbox(k, "GAGAL", jam(), kode);
      d.alert("REKON_BATAL_YATIM_GAGAL", pid);
      return "GAGAL";
    }
    // Dicoba lagi di run rekonsiliasi berikutnya.
    await d.repo.jadwalUlangOutbox(k, new Date(jam().getTime() + 3_600_000), kode);
    return "DIULANG";
  };
  try {
    const h = await d.gateway.cekStatus({ pembayaranId: pid, xenditRef: tanpaRef ? null : ref });
    // Tanpa ref: "tidak ada" yang tidak pasti (pencarian tidak tersedia) → coba lagi, bukan selesai.
    if (tanpaRef && !h.ditemukan && !h.pasti) return await ulang("TIDAK_DIKETAHUI");
    if (!h.ditemukan || h.statusNormal === "EXPIRED" || h.statusNormal === "FAILED") {
      await d.repo.selesaiOutbox(k, "TERKIRIM", jam());
      return "SUDAH_TIDAK_AKTIF";
    }
    if (h.statusNormal === "PAID") {
      // Uang masuk ke tagihan yang seharusnya ditutup → jalur J-13 (LUNAS_TERLAMBAT + saldo). Bila tagihan
      // ini bukan xendit_ref baris pembayaran, GET J-13 bisa tidak melihatnya → tinjauan admin (K-58).
      await d.jadwalkanCek(pid);
      const refDb = await d.repo.bacaXenditRef(pid);
      // Termasuk refDb NULL (baris tanpa ref: GET J-13 lewat pencarian reference_id belum tentu
      // menemukan tagihan ini, X-05) dan baris yang tidak ada.
      if (!tanpaRef && refDb !== ref) {
        await d.repo.tinjauanYatimTerbayar(pid, ref, {
          refDb: refDb ?? null,
          alasan: "TAGIHAN_YATIM_TERBAYAR",
        });
        d.alert("REKON_YATIM_TERBAYAR", pid);
      }
      await d.repo.selesaiOutbox(k, "TERKIRIM", jam());
      return "TERBAYAR";
    }
    if (h.statusNormal !== "MENUNGGU") return await ulang("STATUS_LAIN");
    await d.gateway.batalkan({ pembayaranId: pid, xenditRef: tanpaRef ? h.xenditRef : ref });
    await d.repo.selesaiOutbox(k, "TERKIRIM", jam());
    return "DITUTUP";
  } catch (e) {
    if (!(e instanceof GalatGateway)) throw e;
    return ulang(e.kode);
  }
}
