// T-040 job pasca cut-off (T-010 §4.2): J-08 daftar antar per slot (versi tanpa PII) dan alert
// PICKING_BELUM_TERKIRIM (J-06 tambahan). Pengiriman picking sendiri tetap job T-019 `inventori-kirim-picking`
// (outbox + retry T-009 §5); transisi G12 (HARGA_TERKUNCI → DIPROSES + paket) terjadi di transaksi yang sama
// dengan penandaan TERKIRIM (repo outbox picking).
import type { RepoPengirimanWorker, RepoPesananIndividuSiap } from "@nekat/db";
import {
  jamWibAlert,
  perluAlertPicking,
  slotSiapDaftarAntar,
  type PencatatAlert,
} from "@nekat/domain";

/** Batas slot / entri per putaran (teknis, bukan angka bisnis). */
export const BATAS_PUTARAN_PENGIRIMAN = 50;

export type PeristiwaPengiriman =
  | {
      readonly kode: "DAFTAR_ANTAR_DIBUAT";
      readonly slotId: string;
      readonly kodeGudang: string;
      readonly versi: number;
    }
  | { readonly kode: "DAFTAR_ANTAR_GALAT"; readonly slotId: string; readonly kodeGudang: string }
  | {
      readonly kode: "ALERT_PICKING_BELUM_TERKIRIM";
      /** `grup` (picking grup) atau `invoice` (pesanan individu, T-052c). */
      readonly refJenis: "grup" | "invoice";
      readonly ref: string;
      readonly status: string;
      readonly baru: boolean;
    };

export interface OpsiJobPengiriman {
  readonly repo: RepoPengirimanWorker;
  readonly alert: PencatatAlert;
  readonly sekarang?: () => Date;
  readonly catat?: (p: PeristiwaPengiriman) => void;
}

export async function jalankanDaftarAntar(
  o: OpsiJobPengiriman,
): Promise<{ readonly dibuat: number; readonly galat: number }> {
  const sekarang = (o.sekarang ?? (() => new Date()))();
  const calon = await o.repo.slotCalonDaftarAntar(BATAS_PUTARAN_PENGIRIMAN);
  let dibuat = 0;
  let galat = 0;
  for (const s of calon) {
    const siap = slotSiapDaftarAntar({
      statusSlot: s.statusSlot,
      adaPaket: true,
      himpunanBerubah: true,
      pickingMenunggu: s.pickingMenunggu,
      mulaiSlot: s.mulaiSlot,
      menitSiapPicking: s.menitSiapPicking,
      sekarang,
    });
    if (!siap) continue;
    try {
      const h = await o.repo.bangunDaftarAntar(s.slotId, s.gudangId, sekarang);
      if (!h) continue;
      dibuat++;
      o.catat?.({
        kode: "DAFTAR_ANTAR_DIBUAT",
        slotId: s.slotId,
        kodeGudang: s.kodeGudang,
        versi: h.versi,
      });
      // Notifikasi admin "daftar antar siap" (T-010 J-08) per (slot, gudang) — T-080a S-19. Versi unik per slot,
      // jadi jendela `v{versi}` tidak bertabrakan antar gudang. Hanya id slot, kode gudang & versi, tanpa PII.
      await o.alert({
        kode: "DAFTAR_ANTAR_SIAP",
        refJenis: "slot",
        ref: s.slotId,
        jendela: `v${String(h.versi)}`,
        data: { versi: h.versi, paket: h.paket, gudang: s.kodeGudang },
      });
    } catch {
      // (Slot, gudang) lain tetap diproses; putaran berikutnya mencoba lagi (idempoten per himpunan paket).
      galat++;
      o.catat?.({ kode: "DAFTAR_ANTAR_GALAT", slotId: s.slotId, kodeGudang: s.kodeGudang });
    }
  }
  return { dibuat, galat };
}

export async function jalankanAlertPicking(
  o: OpsiJobPengiriman,
): Promise<{ readonly alertBaru: number }> {
  const sekarang = (o.sekarang ?? (() => new Date()))();
  const calon = await o.repo.pickingBelumTerkirim(BATAS_PUTARAN_PENGIRIMAN * 4);
  let alertBaru = 0;
  for (const c of calon) {
    if (
      !perluAlertPicking({
        statusOutbox: c.statusOutbox,
        mulaiSlot: c.mulaiSlot,
        menitSiapPicking: c.menitSiapPicking,
        sekarang,
      })
    ) {
      continue;
    }
    // Sekali per grup / pesanan individu per jam WIB (T-010 §4.3). T-080a (S-19): satu permintaan picking = satu
    // gudang pemenuhan, jadi alert tidak pernah mencampur gudang; data memuat slot & kode gudang.
    const refJenis = c.invoiceId ? "invoice" : "grup";
    const ref = c.invoiceId ?? c.grupId ?? c.outboxId;
    const baru = await o.alert({
      kode: "PICKING_BELUM_TERKIRIM",
      refJenis,
      ref,
      jendela: jamWibAlert(sekarang),
      data: {
        status: c.statusOutbox,
        galat: c.galatTerakhir,
        slotId: c.slotId,
        gudang: c.kodeGudang,
      },
    });
    if (baru) alertBaru++;
    o.catat?.({
      kode: "ALERT_PICKING_BELUM_TERKIRIM",
      refJenis,
      ref,
      status: c.statusOutbox,
      baru,
    });
  }
  return { alertBaru };
}

// ---------------------------------------------------------------------------------------------------
// T-052c: pesanan individu siap diproses → outbox picking (konsumen COD_DITERBITKAN + sapuan Xendit LUNAS)
// ---------------------------------------------------------------------------------------------------

export interface HasilPesananIndividuSiap {
  readonly cod: { readonly diantrekan: number; readonly dilewati: number; readonly gagal: number };
  readonly xendit: {
    readonly diantrekan: number;
    readonly dilewati: number;
    readonly gagal: number;
  };
  readonly pickingDihentikan: number;
  /** Pesanan yang baru masuk antrean tinjauan (alert PESANAN_INDIVIDU_PERLU_TINJAUAN). */
  readonly tinjauanBaru: number;
}

/**
 * Satu putaran (tiap menit, antrean singleton): event `cod-terbit:{invoice}` → picking; Xendit LUNAS yang belum
 * punya picking → picking; picking individu MENUNGGU yang pesanannya sudah batal → KEDALUWARSA. Data rusak,
 * slot yang sudah lewat, atau galat berulang → antrean tinjauan + alert (tidak dicoba tiap menit selamanya).
 * Semua langkah idempoten (kunci outbox `picking:{invoice}:v1`, update bersyarat), jadi putaran ganda aman.
 */
export async function jalankanPesananIndividuSiap(o: {
  readonly repo: RepoPesananIndividuSiap;
  /** Alert operasional per invoice yang masuk tinjauan (sekali per invoice per jam WIB). */
  readonly alert?: PencatatAlert;
  readonly sekarang?: () => Date;
  readonly batas?: number;
}): Promise<HasilPesananIndividuSiap> {
  const sekarang = (o.sekarang ?? (() => new Date()))();
  const batas = o.batas ?? BATAS_PUTARAN_PENGIRIMAN;
  const cod = await o.repo.prosesCodDiterbitkan(batas, sekarang);
  const xendit = await o.repo.sapuLunasXendit(batas, sekarang);
  const pickingDihentikan = await o.repo.hentikanPickingBatal(batas, sekarang);
  const tinjauan = [...cod.tinjauanBaru, ...xendit.tinjauanBaru];
  for (const t of tinjauan) {
    // Hanya id invoice & kode alasan (tanpa PII/nominal).
    await o.alert?.({
      kode: "PESANAN_INDIVIDU_PERLU_TINJAUAN",
      refJenis: "invoice",
      ref: t.invoiceId,
      jendela: jamWibAlert(sekarang),
      data: { alasan: t.alasan },
    });
  }
  return {
    cod: { diantrekan: cod.diantrekan, dilewati: cod.dilewati, gagal: cod.gagal },
    xendit: { diantrekan: xendit.diantrekan, dilewati: xendit.dilewati, gagal: xendit.gagal },
    pickingDihentikan,
    tinjauanBaru: tinjauan.length,
  };
}
