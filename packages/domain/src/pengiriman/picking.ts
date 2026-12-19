// T-040 aturan murni picking pasca cut-off (T-010 J-06 tambahan, J-08; T-009 §5).

import { batasTahanGrup } from "../grup/admin-grup.js";

/**
 * Alert `PICKING_BELUM_TERKIRIM` (T-010 §4.2 J-06 tambahan): permintaan `picking:{grup}` belum TERKIRIM pada
 * `mulai slot − menit_siap_picking`. Kolom kosong → alert hanya saat GAGAL (retry 6 jam habis / ditolak).
 */
export function perluAlertPicking(o: {
  readonly statusOutbox: string;
  readonly mulaiSlot: Date;
  readonly menitSiapPicking: number | null;
  readonly sekarang: Date;
}): boolean {
  if (o.statusOutbox === "TERKIRIM") return false;
  if (o.statusOutbox === "GAGAL") return true;
  if (o.menitSiapPicking === null) return false;
  return o.sekarang.getTime() >= batasTahanGrup(o.mulaiSlot, o.menitSiapPicking).getTime();
}

/**
 * Kapan daftar antar slot boleh disusun (J-08). Slot sudah DITUTUP (cut-off selesai, T-023) dan himpunan
 * paket berubah dibanding versi terakhir. Menunggu grup yang picking-nya masih dalam retry (MENUNGGU) agar
 * tidak membuat banyak versi berturut-turut, KECUALI waktu siap picking sudah tercapai (kolom kosong → awal
 * slot): daftar dibuat dengan paket yang ada, grup yang menyusul menambah versi baru. Picking GAGAL tidak
 * menunggu (grup itu ditangani admin lewat antrean tinjauan).
 */
export function slotSiapDaftarAntar(o: {
  readonly statusSlot: string;
  readonly adaPaket: boolean;
  readonly himpunanBerubah: boolean;
  readonly pickingMenunggu: number;
  readonly mulaiSlot: Date;
  readonly menitSiapPicking: number | null;
  readonly sekarang: Date;
}): boolean {
  if (o.statusSlot !== "DITUTUP" || !o.adaPaket || !o.himpunanBerubah) return false;
  if (o.pickingMenunggu === 0) return true;
  return o.sekarang.getTime() >= batasTahanGrup(o.mulaiSlot, o.menitSiapPicking).getTime();
}
