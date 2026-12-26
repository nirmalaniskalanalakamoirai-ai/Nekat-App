// T-062 (PK-11): kriptografi kode ambil drop point. Hanya `node:crypto`.
// - Kunci induk KODE_AMBIL_KUNCI (32 byte, env) → HKDF-SHA256 dua sub-kunci terpisah: enkripsi & HMAC.
// - Sandi: AES-256-GCM, iv acak 12 byte, AAD = `kode-ambil|v1|{paket_id}` → iv(12)‖tag(16)‖ciphertext.
//   Sandi milik paket A tidak bisa dibuka sebagai paket B (AAD beda → tag gagal).
// - HMAC-SHA256(`kode-ambil|v1|{paket_id}|{kode}`) untuk pencocokan constant-time tanpa dekripsi.
// - Kode: 6 simbol dari alfabet tanpa karakter ambigu (domain `kodeAmbilDariAcak`, tanpa bias modulo).
// Kode & kunci TIDAK pernah dicatat ke log.
import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import type { PenyandiKodeAmbil } from "@nekat/db";
import { kodeAmbilDariAcak, kodeAmbilSah, normalisasiKodeAmbil } from "@nekat/domain";

const PANJANG_IV = 12;
const PANJANG_TAG = 16;

function subKunci(induk: Buffer, label: string): Buffer {
  return Buffer.from(
    hkdfSync("sha256", induk, Buffer.alloc(0), `nekat/kode-ambil/${label}/v1`, 32),
  );
}

const aad = (paketId: string) => Buffer.from(`kode-ambil|v1|${paketId.toLowerCase()}`, "utf8");

/** Kode acak baru (byte acak ditambah bila penolakan bias menghabiskan byte). */
export function kodeAmbilAcak(): string {
  for (;;) {
    const k = kodeAmbilDariAcak(randomBytes(16));
    if (k !== null) return k;
  }
}

export function buatPenyandiKodeAmbil(kunciInduk: Buffer, versiKunci = 1): PenyandiKodeAmbil {
  if (kunciInduk.length !== 32) throw new Error("KODE_AMBIL_KUNCI harus 32 byte");
  const kEnk = subKunci(kunciInduk, "enkripsi");
  const kMac = subKunci(kunciInduk, "hmac");
  const hmac = (paketId: string, kode: string) =>
    createHmac("sha256", kMac)
      .update(`kode-ambil|v1|${paketId.toLowerCase()}|${kode}`, "utf8")
      .digest();

  return {
    versiKunci,
    buat(paketId) {
      const kode = kodeAmbilAcak();
      const iv = randomBytes(PANJANG_IV);
      const c = createCipheriv("aes-256-gcm", kEnk, iv);
      c.setAAD(aad(paketId));
      const isi = Buffer.concat([c.update(kode, "utf8"), c.final()]);
      return { kode, sandi: Buffer.concat([iv, c.getAuthTag(), isi]), hmac: hmac(paketId, kode) };
    },
    buka(paketId, sandi) {
      if (sandi.length <= PANJANG_IV + PANJANG_TAG) throw new Error("sandi terlalu pendek");
      const d = createDecipheriv("aes-256-gcm", kEnk, sandi.subarray(0, PANJANG_IV));
      d.setAAD(aad(paketId));
      d.setAuthTag(sandi.subarray(PANJANG_IV, PANJANG_IV + PANJANG_TAG));
      const kode = Buffer.concat([
        d.update(sandi.subarray(PANJANG_IV + PANJANG_TAG)),
        d.final(),
      ]).toString("utf8");
      if (!kodeAmbilSah(kode)) throw new Error("isi sandi bukan kode ambil");
      return kode;
    },
    cocok(paketId, kodeMasukan, hmacTersimpan) {
      // Bentuk salah tetap dihitung HMAC-nya (waktu seragam); hasilnya pasti tidak cocok.
      const normal = normalisasiKodeAmbil(kodeMasukan);
      const h = hmac(paketId, normal);
      const sama = hmacTersimpan.length === h.length && timingSafeEqual(h, hmacTersimpan);
      return sama && kodeAmbilSah(normal);
    },
  };
}
