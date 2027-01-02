// T-082a1: daftar status di skema DB = daftar di @nekat/domain (aturan murni akun usaha); teks kunci advisory.
import {
  JENIS_AKUN_USAHA as JENIS_DOMAIN,
  STATUS_PENGAJUAN_MITRA as STATUS_DOMAIN,
  STATUS_PENGAJUAN_MITRA_HIDUP as HIDUP_DOMAIN,
} from "@nekat/domain";
import { describe, expect, it } from "vitest";
import { teksKunciAkunUsaha } from "./repo/akun-usaha.js";
import {
  JENIS_AKUN_USAHA,
  STATUS_PENGAJUAN_MITRA,
  STATUS_PENGAJUAN_MITRA_HIDUP,
} from "./skema/akun-usaha.js";

describe("T-082a1 akun usaha: konstanta", () => {
  it("skema DB dan domain memakai daftar status/jenis yang sama", () => {
    expect([...STATUS_PENGAJUAN_MITRA]).toEqual([...STATUS_DOMAIN]);
    expect([...STATUS_PENGAJUAN_MITRA_HIDUP]).toEqual([...HIDUP_DOMAIN]);
    expect([...JENIS_AKUN_USAHA]).toEqual([...JENIS_DOMAIN]);
  });

  it("teks kunci advisory = `'akun-usaha:' || akun_id::text` (uuid huruf kecil)", () => {
    expect(teksKunciAkunUsaha("0190ABCD-0000-7000-8000-00000000000F")).toBe(
      "akun-usaha:0190abcd-0000-7000-8000-00000000000f",
    );
  });
});
