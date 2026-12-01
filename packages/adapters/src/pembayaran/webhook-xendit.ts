// Webhook Xendit (T-030): verifikasi token callback (W1), parse & normalisasi (W2), redaksi payload (W6).
//
// ASUMSI API (belum diuji ke Xendit nyata; lanjutan X-01..X-06 di xendit.ts):
//   X-07  Bentuk webhook Payments API v3: JSON `{ event, created?, business_id?, api_version?, data: { … } }`
//         dengan `data.reference_id` (= external_id kita), `data.status` (SUCCEEDED / FAILED / EXPIRED /
//         CANCELED / ACCEPTING_PAYMENTS / REQUIRES_ACTION …), `data.payment_request_id`, `data.payment_id`,
//         `data.channel_code`. Nama event (mis. `payment.capture`, `payment.failure`, `payment_request.expiry`)
//         hanya dipakai bila `data.status` tidak ada.
//   X-08  ID event: header `webhook-id` (bila ada & berpola aman). Tanpa header → sidik SHA-256 deterministik
//         dari (event, reference_id, status, payment_id, payment_request_id), sehingga pengiriman ulang
//         payload yang sama tetap terdedup. Dedup kedua: UK (gateway, external_id, status).
//   X-09  Token: header `x-callback-token` bernilai sama dengan "callback verification token" di dashboard
//         Xendit, terpisah untuk mode test & live.
// Payload tidak pernah dicatat utuh: hanya hasil `redaksiPayloadXendit` (allowlist) yang disimpan.
import { createHash, timingSafeEqual } from "node:crypto";
import type { EventWebhook, JenisProduk, StatusPayload } from "@nekat/domain";
import { normalkanStatus } from "./xendit.js";

/** Batas ukuran body webhook (nilai teknis T-030, W1 → 413). Payload Xendit normal < 4 KB. */
export const BATAS_BODY_WEBHOOK_BYTE = 32 * 1024;

/** Nama header token callback Xendit (huruf kecil, sesuai Node). */
export const HEADER_TOKEN_CALLBACK = "x-callback-token";
export const HEADER_ID_WEBHOOK = "webhook-id";

const sha256 = (b: string | Buffer) => createHash("sha256").update(b).digest();

/**
 * W1: pembanding token constant-time. Hash dulu (SHA-256) sehingga panjang selalu 32 byte:
 * `timingSafeEqual` tidak melempar dan panjang token tidak bocor lewat waktu. Token kosong/tidak ada → false.
 * Token asli hanya disimpan sebagai hash di closure (tidak ikut ter-serialisasi/log).
 */
export function buatPemeriksaTokenCallback(token: string): (header: unknown) => boolean {
  if (token.length === 0) throw new TypeError("token callback kosong");
  const harap = sha256(token);
  return (header: unknown): boolean => {
    // Header ganda (array) atau bukan string → tolak.
    if (typeof header !== "string" || header.length === 0 || header.length > 512) {
      // Tetap jalankan satu perbandingan agar waktu jalur tolak mirip (bukan rahasia, hanya kerapian).
      timingSafeEqual(harap, sha256("tolak"));
      return false;
    }
    return timingSafeEqual(harap, sha256(header));
  };
}

const POLA_ID_EVENT = /^[A-Za-z0-9_.:-]{1,128}$/;
const POLA_TEKS_AMAN = /^[A-Za-z0-9_.:/+-]{1,100}$/;
const POLA_REF_PR = /^pr-[0-9a-f-]{36}$/;
const POLA_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function statusDariEvent(event: string): StatusPayload {
  const e = event.toLowerCase();
  if (e === "payment.capture" || e === "payment_request.succeeded" || e === "payment.succeeded") {
    return "PAID";
  }
  if (e === "payment.failure" || e === "payment_request.failed") return "FAILED";
  if (e === "payment_request.expiry" || e === "payment_request.expired") return "EXPIRED";
  return "LAINNYA";
}

function statusPayload(event: string, status: unknown): StatusPayload {
  if (typeof status === "string" && status !== "") {
    const n = normalkanStatus(status.toUpperCase());
    return n === "MENUNGGU" ? "LAINNYA" : n;
  }
  return statusDariEvent(event);
}

function jenisProduk(channel: unknown): JenisProduk {
  if (typeof channel !== "string") return "LAINNYA";
  if (channel === "QRIS") return "QR";
  if (channel.endsWith("_VIRTUAL_ACCOUNT")) return "VA";
  if (/^(OVO|DANA|SHOPEEPAY|LINKAJA|ASTRAPAY|JENIUSPAY|GOPAY)/.test(channel)) return "EWALLET";
  return "LAINNYA";
}

const bukanObjek = (v: unknown): v is null | undefined =>
  v === null || v === undefined || typeof v !== "object" || Array.isArray(v);

function teksAman(v: unknown, maks = 100): string | undefined {
  if (typeof v !== "string") return undefined;
  const t = v.slice(0, maks);
  return POLA_TEKS_AMAN.test(t) ? t : undefined;
}

function angkaAman(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

function waktuAman(v: unknown): string | undefined {
  if (typeof v !== "string" || v.length > 40) return undefined;
  return Number.isNaN(Date.parse(v)) ? undefined : v;
}

/**
 * Redaksi ALLOWLIST (W6, §6.5): hanya kolom identitas/status/nominal yang disalin. Nama, HP, email,
 * nomor VA/akun/e-wallet, QR string (`actions`), alamat, `customer`, `billing_details`, `metadata` selain
 * `invoice_id` (UUID kita) TIDAK pernah ikut, apa pun bentuk payload-nya.
 */
export function redaksiPayloadXendit(json: unknown): Record<string, unknown> {
  const hasil: Record<string, unknown> = {};
  if (bukanObjek(json)) return hasil;
  const o = json as Record<string, unknown>;
  const salin = (tujuan: Record<string, unknown>, kunci: string, nilai: unknown) => {
    if (nilai !== undefined) tujuan[kunci] = nilai;
  };
  salin(hasil, "event", teksAman(o["event"]));
  salin(hasil, "created", waktuAman(o["created"]));
  salin(hasil, "business_id", teksAman(o["business_id"]));
  salin(hasil, "api_version", teksAman(o["api_version"]));
  const d = o["data"];
  if (!bukanObjek(d)) {
    const s = d as Record<string, unknown>;
    const data: Record<string, unknown> = {};
    for (const k of [
      "payment_id",
      "payment_request_id",
      "reference_id",
      "status",
      "channel_code",
      "currency",
      "type",
      "country",
      "capture_method",
      "failure_code",
    ]) {
      salin(data, k, teksAman(s[k]));
    }
    for (const k of ["request_amount", "amount", "captured_amount"])
      salin(data, k, angkaAman(s[k]));
    for (const k of ["created", "updated"]) salin(data, k, waktuAman(s[k]));
    const m = s["metadata"];
    if (!bukanObjek(m)) {
      const inv = (m as Record<string, unknown>)["invoice_id"];
      if (typeof inv === "string" && POLA_UUID.test(inv)) data["metadata"] = { invoice_id: inv };
    }
    const cap = s["captures"];
    if (Array.isArray(cap)) {
      data["captures"] = cap.slice(0, 5).map((c: unknown) => {
        const x: Record<string, unknown> = {};
        if (!bukanObjek(c)) {
          const r = c as Record<string, unknown>;
          salin(x, "capture_id", teksAman(r["capture_id"]));
          salin(x, "capture_amount", angkaAman(r["capture_amount"]));
          salin(x, "capture_timestamp", waktuAman(r["capture_timestamp"]));
        }
        return x;
      });
    }
    hasil["data"] = data;
  }
  return hasil;
}

export type HasilParseWebhook =
  | { readonly ok: true; readonly event: EventWebhook }
  | { readonly ok: false; readonly kode: string };

/**
 * W2: parse body mentah (Buffer, sudah dibatasi ukurannya oleh rute) → EventWebhook ternormalisasi.
 * Gagal → `{ ok: false }` (rute menjawab 400). Tidak melempar, tidak mencatat isi.
 */
export function parseWebhookXendit(body: Buffer, idHeader: unknown): HasilParseWebhook {
  let json: unknown;
  try {
    json = JSON.parse(body.toString("utf8")) as unknown;
  } catch {
    return { ok: false, kode: "BUKAN_JSON" };
  }
  if (bukanObjek(json)) return { ok: false, kode: "BUKAN_OBJEK" };
  const o = json as Record<string, unknown>;
  const event = typeof o["event"] === "string" ? o["event"].slice(0, 100) : "";
  const d = o["data"];
  if (bukanObjek(d)) return { ok: false, kode: "TANPA_DATA" };
  const data = d as Record<string, unknown>;
  const ref = data["reference_id"];
  if (typeof ref !== "string" || ref.length === 0 || ref.length > 200) {
    return { ok: false, kode: "TANPA_REFERENCE_ID" };
  }
  const status = statusPayload(event, data["status"]);
  const idPembayaran = typeof data["payment_id"] === "string" ? data["payment_id"] : "";
  const idPr = typeof data["payment_request_id"] === "string" ? data["payment_request_id"] : "";
  const eventIdGateway =
    typeof idHeader === "string" && POLA_ID_EVENT.test(idHeader)
      ? // Status ikut dalam id: webhook-id yang dipakai ulang untuk status lain (mis. EXPIRED → PAID)
        // tidak dianggap event yang sama (L1 replay tanpa GET).
        `wh:${idHeader}:${status}`
      : `sidik:${createHash("sha256")
          .update(
            JSON.stringify([event, ref, status, idPembayaran.slice(0, 100), idPr.slice(0, 100)]),
          )
          .digest("hex")}`;
  return {
    ok: true,
    event: {
      gateway: "xendit",
      eventIdGateway,
      externalId: ref,
      status,
      jenisProduk: jenisProduk(data["channel_code"]),
      // Hanya data pembanding (tinjauan bila beda dengan xendit_ref DB), tidak dipakai untuk GET.
      refGateway: POLA_REF_PR.test(idPr) ? idPr : null,
      payloadRedaksi: redaksiPayloadXendit(o),
    },
  };
}
