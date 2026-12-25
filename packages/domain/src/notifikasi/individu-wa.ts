// WA pesanan individu "Beli sendiri" (T-053a; IND-06 DIPUTUSKAN sesuai default; T-010 §1.4 catatan "template
// `individu_*`"). Fungsi murni: kunci outbox deterministik + payload. Penulis outbox (repo) memanggil ini di
// transaksi yang sama dengan perubahan status:
//   - pembayaran Xendit LUNAS (webhook T-030)        → `individu_pembayaran_diterima`
//   - pembayaran Xendit LUNAS_TERLAMBAT (T-030, K-47) → `individu_pembayaran_terlambat` (T-061; nominal ke saldo)
//   - tagihan Xendit KEDALUWARSA (job TTL J-01)       → `individu_tagihan_kedaluwarsa` / `_poin` (satu kunci)
//   - pesanan COD diterbitkan (penerbitan T-051)      → `individu_cod_diterbitkan` ("siapkan uang tunai Rp X")
// Payload tanpa grup id, tanpa PII: hanya id invoice/pembayaran + nominal MILIK penerima (T-010 §1.1). Jadwal
// kirim diambil pengirim dari `pesanan_individu` → `slot_kirim` tepat sebelum kirim.
// Kunci mengikuti ADR §3.3 / T-010 §2.1: `wa:{template}:{ref_jenis}:{ref_id}:{akun_id}`.

const POLA_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function uuid(nilai: string): string {
  const v = nilai.toLowerCase();
  if (!POLA_UUID.test(v)) throw new Error("ID harus UUID");
  return v;
}

export type TemplateWaIndividu =
  | "individu_pembayaran_diterima"
  | "individu_pembayaran_terlambat"
  | "individu_tagihan_kedaluwarsa"
  | "individu_tagihan_kedaluwarsa_poin"
  | "individu_cod_diterbitkan"
  | "individu_jadwal_ulang"
  | "individu_slot_batal"
  | "individu_slot_batal_dana";

/** Basi WA pembayaran diterima & kedaluwarsa individu: + 24 jam (sama dengan WA-02; WA-03 grup = cut-off + 24). */
export const BASI_WA_INDIVIDU_JAM = 24;

/** 1 per pembayaran (seperti WA-02). */
export const kunciWaIndividuPembayaran = (pembayaranId: string, akunId: string): string =>
  `wa:individu_pembayaran_diterima:pembayaran:${uuid(pembayaranId)}:${uuid(akunId)}`;

/** 1 per pembayaran (seperti WA-15). */
export const kunciWaIndividuTerlambat = (pembayaranId: string, akunId: string): string =>
  `wa:individu_pembayaran_terlambat:pembayaran:${uuid(pembayaranId)}:${uuid(akunId)}`;

/** Basi WA bayar terlambat individu = WA-15: + 72 jam (T-010 §2.1). */
export const BASI_WA_INDIVIDU_TERLAMBAT_JAM = 72;

/** 1 per tagihan per akun; satu kunci untuk varian biasa & `_poin` (seperti WA-03/03s). */
export const kunciWaIndividuKedaluwarsa = (invoiceId: string, akunId: string): string =>
  `wa:individu_tagihan_kedaluwarsa:invoice:${uuid(invoiceId)}:${uuid(akunId)}`;

/** 1 per pesanan COD. */
export const kunciWaIndividuCod = (invoiceId: string, akunId: string): string =>
  `wa:individu_cod_diterbitkan:invoice:${uuid(invoiceId)}:${uuid(akunId)}`;

/** Saldo kembali > 0 → varian `_poin` (dipilih di transaksi kedaluwarsa, sama dengan WA-03s). */
export function templateWaKedaluwarsaIndividu(
  saldoBalikRp: number,
): "individu_tagihan_kedaluwarsa" | "individu_tagihan_kedaluwarsa_poin" {
  return saldoBalikRp > 0 ? "individu_tagihan_kedaluwarsa_poin" : "individu_tagihan_kedaluwarsa";
}

/** T-063 IND-04: 1 per jadwal ulang ke-n (`ke` di kunci → tiap jadwal ulang satu pesan). */
export const kunciWaIndividuJadwalUlang = (invoiceId: string, akunId: string, ke: number): string =>
  `wa:individu_jadwal_ulang:invoice:${uuid(invoiceId)}:${uuid(akunId)}:${String(ke)}`;

/** T-063 IND-08: 1 per pesanan per akun; satu kunci untuk varian tanpa dana & `_dana`. */
export const kunciWaIndividuSlotBatal = (invoiceId: string, akunId: string): string =>
  `wa:individu_slot_batal:invoice:${uuid(invoiceId)}:${uuid(akunId)}`;

/** Dana kembali > 0 → varian `_dana`. */
export function templateWaSlotBatalIndividu(
  danaRp: number,
): "individu_slot_batal" | "individu_slot_batal_dana" {
  return danaRp > 0 ? "individu_slot_batal_dana" : "individu_slot_batal";
}

export type PeristiwaWaIndividu =
  | "PESANAN_INDIVIDU_JADWAL_ULANG"
  | "PESANAN_INDIVIDU_SLOT_BATAL"
  | "PESANAN_INDIVIDU_LUNAS"
  | "PESANAN_INDIVIDU_TERLAMBAT"
  | "PESANAN_INDIVIDU_KEDALUWARSA"
  | "COD_DITERBITKAN";

/** Payload outbox WA (bentuk sama dengan penulis grup; `kritis` = katalog, tanpa grupId). */
export function payloadWaIndividu(o: {
  readonly template: TemplateWaIndividu;
  readonly peristiwa: PeristiwaWaIndividu;
  readonly akunId: string;
  readonly ref: { readonly jenis: "pembayaran" | "invoice"; readonly id: string };
  readonly invoiceId: string;
  /** Nominal milik penerima (pembayaran / tunai yang disiapkan / poin kembali). 0 = tanpa nominal. */
  readonly nominalRp: number;
}): Record<string, unknown> {
  return {
    template: o.template,
    versi: 1,
    peristiwa: o.peristiwa,
    // Semua template individu kritis (T-010 kolom Krit. WA-02/03/04: transaksi & tagihan).
    kritis: true,
    akunId: uuid(o.akunId),
    ref: { jenis: o.ref.jenis, id: uuid(o.ref.id) },
    parameter: { invoiceId: uuid(o.invoiceId), nominalRp: o.nominalRp },
  };
}
