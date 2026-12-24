// HEALTHCHECK container api (T-045b): GET /health di alamat dengar API sendiri. Exit 0 = sehat.
const host =
  process.env["HOST"] === "0.0.0.0" || !process.env["HOST"] ? "127.0.0.1" : process.env["HOST"];
const port = process.env["PORT"] || "3000";
const alamat = host.includes(":") ? `[${host}]` : host;

try {
  const r = await fetch(`http://${alamat}:${port}/health`, { signal: AbortSignal.timeout(4_000) });
  process.exit(r.ok ? 0 : 1);
} catch {
  process.exit(1);
}
