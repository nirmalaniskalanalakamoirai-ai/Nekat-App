// T-040 job pasca cut-off (T-010 §4.2): J-08 daftar antar per slot (versi tanpa PII) dan alert
// PICKING_BELUM_TERKIRIM (J-06 tambahan). Pengiriman picking sendiri tetap job T-019 `inventori-kirim-picking`
// (outbox + retry T-009 §5); transisi G12 (HARGA_TERKUNCI → DIPROSES + paket) terjadi di transaksi yang sama
// dengan penandaan TERKIRIM (repo outbox picking).
import type { RepoPengirimanWorker } from "@nekat/db";
import {
  jamWibAlert,
  perluAlertPicking,
  slotSiapDaftarAntar,
  type PencatatAlert,
} from "@nekat/domain";

/** Batas slot / entri per putaran (teknis, bukan angka bisnis). */
export const BATAS_PUTARAN_PENGIRIMAN = 50;

export type PeristiwaPengiriman =
  | { readonly kode: "DAFTAR_ANTAR_DIBUAT"; readonly slotId: string; readonly versi: number }
  | { readonly kode: "DAFTAR_ANTAR_GALAT"; readonly slotId: string }
  | {
      readonly kode: "ALERT_PICKING_BELUM_TERKIRIM";
      readonly grupId: string;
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
      const h = await o.repo.bangunDaftarAntar(s.slotId, sekarang);
      if (!h) continue;
      dibuat++;
      o.catat?.({ kode: "DAFTAR_ANTAR_DIBUAT", slotId: s.slotId, versi: h.versi });
      // Notifikasi admin "daftar antar siap" (T-010 J-08): hanya id slot & versi, tanpa PII.
      await o.alert({
        kode: "DAFTAR_ANTAR_SIAP",
        refJenis: "slot",
        ref: s.slotId,
        jendela: `v${String(h.versi)}`,
        data: { versi: h.versi, paket: h.paket },
      });
    } catch {
      // Slot lain tetap diproses; putaran berikutnya mencoba lagi (idempoten per himpunan paket).
      galat++;
      o.catat?.({ kode: "DAFTAR_ANTAR_GALAT", slotId: s.slotId });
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
    // Sekali per grup per jam WIB (T-010 §4.3).
    const baru = await o.alert({
      kode: "PICKING_BELUM_TERKIRIM",
      refJenis: "grup",
      ref: c.grupId,
      jendela: jamWibAlert(sekarang),
      data: { status: c.statusOutbox, galat: c.galatTerakhir },
    });
    if (baru) alertBaru++;
    o.catat?.({
      kode: "ALERT_PICKING_BELUM_TERKIRIM",
      grupId: c.grupId,
      status: c.statusOutbox,
      baru,
    });
  }
  return { alertBaru };
}
