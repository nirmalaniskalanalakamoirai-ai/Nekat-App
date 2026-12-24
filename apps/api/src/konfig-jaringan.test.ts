// T-057: penjaga start TRUST_PROXY (CWE-770/348) & token endpoint kode OTP dev; HOST bawaan per NODE_ENV.
import { describe, expect, it } from "vitest";
import { cekKonfigJaringan, hostBawaan, hostLoopback } from "./konfig-jaringan.js";

const dasar = {
  nodeEnv: "production",
  host: "0.0.0.0",
  trustProxy: [] as string[],
  tanpaProxy: false,
  endpointDev: false,
  adaTokenDev: false,
};

describe("hostLoopback & hostBawaan", () => {
  it("hanya alamat loopback", () => {
    for (const h of [
      "127.0.0.1",
      "127.1.2.3",
      "::1",
      "[::1]",
      "localhost",
      "LOCALHOST",
      "::ffff:127.0.0.1",
    ])
      expect(hostLoopback(h), h).toBe(true);
    for (const h of ["0.0.0.0", "::", "10.0.0.5", "128.0.0.1", "127.0.0.256", "localhost.evil", ""])
      expect(hostLoopback(h), h).toBe(false);
  });

  it("dev/test → 127.0.0.1; staging/production → 0.0.0.0", () => {
    expect(hostBawaan("development")).toBe("127.0.0.1");
    expect(hostBawaan("test")).toBe("127.0.0.1");
    expect(hostBawaan("staging")).toBe("0.0.0.0");
    expect(hostBawaan("production")).toBe("0.0.0.0");
  });
});

describe("cekKonfigJaringan: TRUST_PROXY", () => {
  it("production/staging + TRUST_PROXY kosong + HOST bukan loopback → ditolak", () => {
    for (const nodeEnv of ["production", "staging"]) {
      const h = cekKonfigJaringan({ ...dasar, nodeEnv });
      expect(h.galat).toEqual(["TRUST_PROXY"]);
      // Pesan tanpa nilai host/proxy.
      expect(h.pesan.join(" ")).not.toContain("0.0.0.0");
    }
  });

  it("opt-out eksplisit TRUST_PROXY_TIDAK_ADA=1 → boleh", () => {
    expect(cekKonfigJaringan({ ...dasar, tanpaProxy: true }).galat).toEqual([]);
  });

  it("TRUST_PROXY terisi → boleh; bersama opt-out → ditolak (bertentangan)", () => {
    expect(cekKonfigJaringan({ ...dasar, trustProxy: ["10.0.0.0/8"] }).galat).toEqual([]);
    expect(
      cekKonfigJaringan({ ...dasar, trustProxy: ["10.0.0.0/8"], tanpaProxy: true }).galat,
    ).toEqual(["TRUST_PROXY_TIDAK_ADA"]);
  });

  it("HOST loopback tanpa TRUST_PROXY → hanya peringatan", () => {
    const h = cekKonfigJaringan({ ...dasar, host: "127.0.0.1" });
    expect(h.galat).toEqual([]);
    expect(h.peringatan).toHaveLength(1);
  });

  it("development/test tidak memakai penjaga TRUST_PROXY", () => {
    for (const nodeEnv of ["development", "test"])
      expect(cekKonfigJaringan({ ...dasar, nodeEnv }).galat).toEqual([]);
  });
});

describe("cekKonfigJaringan: DEV_OTP_TOKEN", () => {
  const dev = { ...dasar, nodeEnv: "development", endpointDev: true };

  it("endpoint dev + HOST bukan loopback + tanpa token → ditolak", () => {
    expect(cekKonfigJaringan(dev).galat).toEqual(["DEV_OTP_TOKEN"]);
    expect(cekKonfigJaringan({ ...dev, host: "::" }).galat).toEqual(["DEV_OTP_TOKEN"]);
  });

  it("dengan token, atau HOST loopback → boleh", () => {
    expect(cekKonfigJaringan({ ...dev, adaTokenDev: true }).galat).toEqual([]);
    for (const host of ["127.0.0.1", "::1", "localhost"])
      expect(cekKonfigJaringan({ ...dev, host }).galat).toEqual([]);
  });

  it("endpoint dev tidak didaftarkan → token tidak wajib", () => {
    expect(cekKonfigJaringan({ ...dev, endpointDev: false }).galat).toEqual([]);
  });

  it("HOST bawaan development (loopback) tanpa token → boleh", () => {
    expect(cekKonfigJaringan({ ...dev, host: hostBawaan("development") }).galat).toEqual([]);
  });
});
