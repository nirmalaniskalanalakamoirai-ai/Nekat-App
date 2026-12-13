// Orkestrasi job pengingat (J-02, J-03). Tanpa status yang diubah; hanya outbox.
import {
  KONFIG_PENGINGAT_WA_BAWAAN,
  pilihPengingatGrup,
  type KonfigPengingatWa,
} from "@nekat/domain";
import type { RepoPengingatWa } from "@nekat/db";

export interface HasilPengingat {
  readonly grupDiperiksa: number;
  readonly pesanBaru: number;
}

export async function jalankanPengingatGrup(
  repo: RepoPengingatWa,
  sekarang: Date,
  mode: "sapu" | "harian",
  k: KonfigPengingatWa = KONFIG_PENGINGAT_WA_BAWAAN,
): Promise<HasilPengingat> {
  const dari = mode === "harian" ? null : Math.max(k.menitKurangAkun, k.menitSiap);
  const grup = await repo.grupTerbuka(sekarang, dari);
  let pesanBaru = 0;
  for (const g of grup) {
    const pesan = pilihPengingatGrup(g, sekarang, mode, k);
    if (pesan.length > 0) pesanBaru += await repo.antre(pesan, sekarang);
  }
  return { grupDiperiksa: grup.length, pesanBaru };
}

export async function jalankanPengingatBayar(
  repo: RepoPengingatWa,
  sekarang: Date,
  k: KonfigPengingatWa = KONFIG_PENGINGAT_WA_BAWAAN,
): Promise<number> {
  return repo.antrePengingatBayar(sekarang, k);
}
