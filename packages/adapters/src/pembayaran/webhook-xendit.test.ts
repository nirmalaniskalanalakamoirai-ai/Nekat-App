// Unit tes adapter webhook Xendit (T-030): token constant-time, parse/normalisasi, redaksi allowlist.
// Token = nilai jelas palsu ber-entropi rendah (bukan rahasia nyata).
import { describe, expect, it } from "vitest";
import {
  buatPemeriksaTokenCallback,
  parseWebhookXendit,
  redaksiPayloadXendit,
} from "./webhook-xendit.js";

const TOKEN = "token-palsu-uji" + "x".repeat(16);
const ID = "0193a1b2-c3d4-7e5f-8a9b-000000000001";

const body = (o: Record<string, unknown> = {}, data: Record<string, unknown> = {}) =>
  Buffer.from(
    JSON.stringify({
      event: "payment.capture",
      created: "2026-12-01T09:00:00Z",
      data: { reference_id: ID, status: "SUCCEEDED", channel_code: "QRIS", ...data },
      ...o,
    }),
  );

describe("buatPemeriksaTokenCallback (W1)", () => {
  const cek = buatPemeriksaTokenCallback(TOKEN);
  it("hanya token persis yang lolos; panjang beda/kosong/array/bukan string tidak melempar", () => {
    expect(cek(TOKEN)).toBe(true);
    for (const h of [
      undefined,
      null,
      "",
      "x",
      `${TOKEN} `,
      TOKEN.slice(1),
      "x".repeat(600),
      [TOKEN],
      1,
    ]) {
      expect(cek(h)).toBe(false);
    }
  });
  it("token konfigurasi kosong ditolak saat dibuat", () => {
    expect(() => buatPemeriksaTokenCallback("")).toThrow(TypeError);
  });
});

describe("parseWebhookXendit (W2)", () => {
  it("normalisasi status dari data.status, fallback nama event", () => {
    const st = (data: Record<string, unknown>, event = "payment.capture") => {
      const r = parseWebhookXendit(body({ event }, data), undefined);
      return r.ok ? r.event.status : r.kode;
    };
    expect(st({})).toBe("PAID");
    expect(st({ status: "FAILED" })).toBe("FAILED");
    expect(st({ status: "EXPIRED" })).toBe("EXPIRED");
    expect(st({ status: "CANCELED" })).toBe("EXPIRED");
    expect(st({ status: "ACCEPTING_PAYMENTS" })).toBe("LAINNYA");
    expect(st({ status: undefined }, "payment.failure")).toBe("FAILED");
    expect(st({ status: undefined }, "payment_request.expiry")).toBe("EXPIRED");
    expect(st({ status: undefined }, "lain")).toBe("LAINNYA");
  });

  it("event id: header webhook-id bila aman; selain itu sidik deterministik", () => {
    const a = parseWebhookXendit(body(), "wh-123");
    expect(a.ok && a.event.eventIdGateway).toBe("wh:wh-123:PAID");
    // webhook-id sama untuk status lain → id event berbeda.
    const a2 = parseWebhookXendit(body({}, { status: "EXPIRED" }), "wh-123");
    expect(a2.ok && a2.event.eventIdGateway).toBe("wh:wh-123:EXPIRED");
    const b1 = parseWebhookXendit(body(), "id berbahaya\n");
    const b2 = parseWebhookXendit(body(), undefined);
    expect(b1.ok && b1.event.eventIdGateway).toMatch(/^sidik:[0-9a-f]{64}$/);
    expect(b1.ok && b2.ok && b1.event.eventIdGateway === b2.event.eventIdGateway).toBe(true);
    const c = parseWebhookXendit(body({}, { status: "FAILED" }), undefined);
    expect(c.ok && b2.ok && c.event.eventIdGateway !== b2.event.eventIdGateway).toBe(true);
  });

  it("jenis produk & penolakan bentuk tidak valid", () => {
    const va = parseWebhookXendit(body({}, { channel_code: "BNI_VIRTUAL_ACCOUNT" }), undefined);
    expect(va.ok && va.event.jenisProduk).toBe("VA");
    expect(parseWebhookXendit(Buffer.from("bukan json"), undefined)).toEqual({
      ok: false,
      kode: "BUKAN_JSON",
    });
    expect(parseWebhookXendit(Buffer.from("[]"), undefined).ok).toBe(false);
    expect(parseWebhookXendit(Buffer.from('{"data":{}}'), undefined).ok).toBe(false);
    expect(parseWebhookXendit(body({}, { reference_id: 5 }), undefined).ok).toBe(false);
  });
});

describe("redaksiPayloadXendit", () => {
  it("allowlist: nama, HP, email, nomor VA, QR string, alamat, metadata lain tidak ikut", () => {
    const r = redaksiPayloadXendit({
      event: "payment.capture",
      business_id: "bisnis-uji",
      data: {
        reference_id: ID,
        payment_request_id: "pr-00000000-0000-0000-0000-000000000000",
        status: "SUCCEEDED",
        request_amount: 150_000,
        currency: "IDR",
        channel_code: "BNI_VIRTUAL_ACCOUNT",
        customer: {
          given_names: "Nama Palsu",
          email: "uji@contoh.invalid",
          mobile_number: "+62811",
        },
        actions: [{ descriptor: "VIRTUAL_ACCOUNT_NUMBER", value: "988800001111" }],
        channel_properties: { display_name: "Nama Palsu", virtual_account_number: "988800001111" },
        metadata: { invoice_id: ID, catatan: "Jalan Palsu 1" },
        captures: [{ capture_id: "cp-1", capture_amount: 150_000, payer: "Nama Palsu" }],
        description: "Nama Palsu",
      },
      shipping: { address: "Jalan Palsu 1" },
    });
    const teks = JSON.stringify(r);
    for (const pii of ["Nama Palsu", "contoh.invalid", "+62811", "988800001111", "Jalan Palsu"]) {
      expect(teks).not.toContain(pii);
    }
    expect(r).toEqual({
      event: "payment.capture",
      business_id: "bisnis-uji",
      data: {
        reference_id: ID,
        payment_request_id: "pr-00000000-0000-0000-0000-000000000000",
        status: "SUCCEEDED",
        request_amount: 150_000,
        currency: "IDR",
        channel_code: "BNI_VIRTUAL_ACCOUNT",
        metadata: { invoice_id: ID },
        captures: [{ capture_id: "cp-1", capture_amount: 150_000 }],
      },
    });
  });

  it("nilai teks berbahaya/aneh dibuang, bukan disalin", () => {
    const r = redaksiPayloadXendit({
      event: "<script>",
      data: { status: "A B", reference_id: ID },
    });
    expect(r).toEqual({ data: { reference_id: ID } });
    expect(redaksiPayloadXendit("x")).toEqual({});
  });
});
