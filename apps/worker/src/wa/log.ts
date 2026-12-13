// Pencatat peristiwa pengirim WA (T-035; T-010 §4.1 log wajib). JSON satu baris; HANYA kode, id outbox,
// nama template, kelas/kode galat. Nomor HP, nama, alamat, parameter pesan tidak pernah sampai ke sini
// (domain tidak meneruskannya). Alert operasional (WA_TEMPLATE/WA_TOKEN/WA_KEBIJAKAN) = level error (N-08).
import type { PeristiwaPengirimWa } from "@nekat/domain";

export function barisLogPengirimWa(p: PeristiwaPengirimWa): string {
  return JSON.stringify({
    job: "wa-kirim",
    kode: p.kode,
    ...(p.outboxId ? { outboxId: p.outboxId } : {}),
    ...(p.template ? { template: p.template } : {}),
    ...(p.alasan ? { alasan: p.alasan } : {}),
    ...(p.kelas ? { kelas: p.kelas } : {}),
    ...(p.kodePenyedia ? { kodePenyedia: p.kodePenyedia } : {}),
    ...(p.alert ? { alert: true, kodeAlert: p.alert } : {}),
  });
}

export function catatPengirimWa(p: PeristiwaPengirimWa): void {
  const baris = barisLogPengirimWa(p);
  if (p.alert) console.error(baris);
  else if (p.kode === "WA_GAGAL") console.warn(baris);
  else console.info(baris);
}
