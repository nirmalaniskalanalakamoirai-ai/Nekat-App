// Server web E2E (T-043): melayani hasil build apps/web/dist (fallback SPA ke index.html) dan
// meneruskan /api ke API — peran yang sama dengan `vite preview` di scripts/codespace-mulai.sh, tetapi
// port API tidak dipaku 3000 (proxy di vite.config.ts), jadi tumpukan E2E bisa memakai port acak dan
// tidak bentrok dengan dev server yang sedang jalan. Hanya untuk uji lokal/CI, mendengar di 127.0.0.1.
import { createReadStream, statSync } from "node:fs";
import { createServer, request } from "node:http";
import { extname, join, normalize, sep } from "node:path";

const PORT_WEB = Number(process.env["E2E_WEB_PORT"]);
const PORT_API = Number(process.env["E2E_API_PORT"]);
const DIST = process.env["E2E_WEB_DIST"] ?? "";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".map": "application/json",
  ".txt": "text/plain; charset=utf-8",
};

/** null = tidak ada berkas (fallback SPA); undefined = path tidak sah (400). */
function berkasStatis(pathname) {
  let terurai;
  try {
    terurai = decodeURIComponent(pathname);
  } catch {
    return undefined;
  }
  const relatif = normalize(terurai).replace(/^([/\\])+/, "");
  const penuh = join(DIST, relatif);
  if (!penuh.startsWith(DIST + sep) && penuh !== DIST) return null;
  try {
    return statSync(penuh).isFile() ? penuh : null;
  } catch {
    return null;
  }
}

createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
    const keluar = request(
      {
        host: "127.0.0.1",
        port: PORT_API,
        method: req.method,
        path: req.url,
        headers: req.headers,
      },
      (balas) => {
        res.writeHead(balas.statusCode ?? 502, balas.headers);
        balas.pipe(res);
      },
    );
    keluar.on("error", () => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    req.pipe(keluar);
    return;
  }
  const hasil = berkasStatis(url.pathname);
  if (hasil === undefined) {
    res.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
    res.end("path tidak sah");
    return;
  }
  const berkas = hasil ?? join(DIST, "index.html");
  res.writeHead(200, {
    "content-type": MIME[extname(berkas)] ?? "application/octet-stream",
    "cache-control": "no-store",
  });
  createReadStream(berkas).pipe(res);
}).listen(PORT_WEB, "127.0.0.1");
