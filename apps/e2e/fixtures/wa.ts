// Fixture baca WA (PL-12 lajur A, T-058): verifikasi outbox WA & `pesan_wa` lewat koneksi DB uji (RT-03), bukan
// endpoint publik. WA_MODE=log: pesan yang lolos aturan kirim tercatat `pesan_wa.status = 'LOG'` (tanpa nomor &
// parameter). Pengirim outbox dipicu sekali per pemeriksaan (RT-02 opsi a), bukan menunggu cron.
import { expect } from "@playwright/test";
import { q } from "./db.js";
import { ANTREAN, picuJob } from "./pekerja.js";

export interface BarisWa {
  readonly template: string;
  readonly outbox: string;
  readonly ditunda: boolean;
  readonly pesan: string | null;
  readonly namaTemplate: string | null;
}

/** Semua baris outbox WA milik akun (urut dibuat), dengan status `pesan_wa` bila sudah diproses pengirim. */
export async function waAkun(akunId: string): Promise<BarisWa[]> {
  const r = await q(
    `SELECT o.payload->>'template' AS template, o.status AS outbox,
            (o.status = 'MENUNGGU' AND o.kirim_setelah > now() + interval '1 minute') AS ditunda,
            p.status AS pesan, p.template AS nama_template
       FROM outbox o LEFT JOIN pesan_wa p ON p.kunci = o.kunci_idempotensi
      WHERE o.jenis = 'WA' AND o.akun_id = $1
      ORDER BY o.dibuat_pada, o.id`,
    [akunId],
  );
  return r.map((b) => ({
    template: String(b["template"]),
    outbox: String(b["outbox"]),
    ditunda: b["ditunda"] === true,
    pesan: typeof b["pesan"] === "string" ? b["pesan"] : null,
    namaTemplate: typeof b["nama_template"] === "string" ? b["nama_template"] : null,
  }));
}

/** Kode template outbox milik akun (urut dibuat), untuk memeriksa "WA sesuai transisi". */
export async function templateWa(akunId: string): Promise<string[]> {
  return (await waAkun(akunId)).map((b) => b.template);
}

/**
 * Tunggu WA `template` akun ini diproses pengirim: `pesan_wa` LOG dengan nama template `<template>_v1`.
 * Template TIDAK kritis boleh DITUNDA jam tenang (21.00–07.00 WIB, T-010 §2.2) — keputusan pengirim itu juga
 * bukti WA sampai ke pengirim; tes tidak bergantung pada jam dinding.
 */
export async function tungguWaTerkirim(
  akunId: string,
  template: string,
  o: { kritis: boolean },
): Promise<void> {
  await picuJob(ANTREAN.waKirim);
  await expect
    .poll(
      async () => {
        const b = (await waAkun(akunId)).filter((x) => x.template === template);
        if (b.length !== 1) return `jumlah baris ${template}: ${String(b.length)}`;
        const x = b[0];
        if (x?.pesan === "LOG" && x.namaTemplate === `${template}_v1`) return "LOG";
        if (!o.kritis && x?.ditunda) return "LOG";
        return `outbox ${x?.outbox ?? "?"}, pesan_wa ${x?.pesan ?? "belum ada"}`;
      },
      { message: `WA ${template} untuk akun uji`, timeout: 30_000 },
    )
    .toBe("LOG");
}
