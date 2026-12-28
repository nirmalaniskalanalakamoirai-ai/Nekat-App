# Image NEKAT untuk server (T-045b). SATU Dockerfile, tiga target:
#   api    → Fastify (apps/api) + CLI database (migrasi/seed/sinkron-lokasi/muat-legal) + CLI admin
#   worker → pg-boss (apps/worker)
#   web    → Caddy: hasil build PWA (apps/web) + reverse proxy /api → api
# Konteks build = AKAR repo (lihat deploy/docker-compose.yml). Daftar abaikan: deploy/Dockerfile.dockerignore.
#
# Contoh build manual dari akar repo:
#   docker build -f deploy/Dockerfile --target api -t nekat-api:uji .
#
# Base image dipin ke versi PERSIS (Node sama dengan .nvmrc).
# TODO T-045: pin juga per digest (`@sha256:…`) saat registry terjangkau — T-045b dikerjakan tanpa akses
# Docker Hub. Cara: `docker buildx imagetools inspect node:22.23.4-bookworm-slim` → salin digest index.
# Dependabot (ekosistem docker, .github/dependabot.yml) memperbarui tag/digest di file ini.
# Versi ditulis langsung di setiap FROM (bukan ARG) agar Dependabot & hadolint bisa membacanya; ubah
# bersamaan (node: 4 tempat, caddy: 1 tempat).

# ---------------------------------------------------------------------------------------------------
# Tahap 1: dependensi (lockfile beku). Hanya berkas lockfile → cache layer bertahan selama lockfile sama.
FROM node:26.15.1-bookworm-slim AS dasar
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    TZ=UTC \
    CI=true \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0
WORKDIR /src
# Versi pnpm dibaca corepack dari field "packageManager" package.json (sama dengan dev & CI).
COPY package.json ./
RUN corepack enable pnpm && corepack install

FROM dasar AS dependensi
COPY pnpm-lock.yaml pnpm-workspace.yaml ./
RUN --mount=type=cache,id=nekat-pnpm,target=/pnpm/store pnpm fetch --frozen-lockfile

# ---------------------------------------------------------------------------------------------------
# Tahap 2: build. Tidak ada rahasia yang masuk ke tahap mana pun (rahasia hanya env saat container jalan).
FROM dependensi AS sumber
COPY . .
RUN --mount=type=cache,id=nekat-pnpm,target=/pnpm/store pnpm install --frozen-lockfile --offline

FROM sumber AS bangun-api
# `@nekat/api...` = api + semua paket workspace yang dipakainya. `deploy --prod` = folder mandiri berisi
# dist + node_modules produksi saja (tanpa devDependencies, tanpa kode sumber app lain).
RUN --mount=type=cache,id=nekat-pnpm,target=/pnpm/store \
    pnpm --filter "@nekat/api..." run build \
 && pnpm --filter @nekat/api deploy --prod --legacy /keluar \
 && rm -rf /keluar/src /keluar/tsconfig*.json

FROM sumber AS bangun-worker
RUN --mount=type=cache,id=nekat-pnpm,target=/pnpm/store \
    pnpm --filter "@nekat/worker..." run build \
 && pnpm --filter @nekat/worker deploy --prod --legacy /keluar \
 && rm -rf /keluar/src /keluar/tsconfig*.json

FROM sumber AS bangun-web
# Base URL link undangan grup (T-024) ikut ke bundle PUBLIK → bukan rahasia. Kosong = origin halaman.
ARG VITE_BASE_URL_PUBLIK=""
ENV VITE_BASE_URL_PUBLIK=${VITE_BASE_URL_PUBLIK}
# Sourcemap "hidden" tidak ikut disajikan ke publik.
RUN pnpm --filter @nekat/web run build \
 && find apps/web/dist -name '*.map' -delete

# ---------------------------------------------------------------------------------------------------
# Target api. Kode milik root & hanya-baca untuk user `node` (uid 1000) yang menjalankan proses.
FROM node:26.15.1-bookworm-slim AS api
ENV TZ=UTC \
    HOST=0.0.0.0 \
    PORT=3000 \
    LEGAL_DIR=docs/legal \
    LOKASI_CONFIG=konfig/lokasi.json
WORKDIR /app
COPY --from=bangun-api /keluar/ ./
# Dokumen legal (versi.json + teks) dibaca API saat start & oleh CLI muat-legal.
COPY docs/legal/ ./docs/legal/
# Contoh config zona (koordinat FIKTIF, bertanda uji) — config asli di-mount ke /app/konfig.
COPY config/lokasi.example.json ./config/lokasi.example.json
COPY deploy/bin/siapkan-db.sh deploy/bin/sehat-api.js deploy/bin/cek-server.js ./bin/
RUN mkdir -p /app/konfig && chmod 0555 /app/bin/siapkan-db.sh
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 CMD ["node", "bin/sehat-api.js"]
CMD ["node", "dist/server.js"]

# ---------------------------------------------------------------------------------------------------
FROM node:26.15.1-bookworm-slim AS worker
# T-069: J-04 terbit otomatis membaca config zona yang SAMA dengan API (di-mount ke /app/konfig).
ENV TZ=UTC \
    LOKASI_CONFIG=konfig/lokasi.json
WORKDIR /app
COPY --from=bangun-worker /keluar/ ./
COPY deploy/bin/sehat-worker.js ./bin/
RUN mkdir -p /app/konfig
USER node
HEALTHCHECK --interval=60s --timeout=10s --start-period=30s --retries=3 CMD ["node", "bin/sehat-worker.js"]
CMD ["node", "dist/main.js"]

# ---------------------------------------------------------------------------------------------------
# Target web: Caddy (HTTPS otomatis Let's Encrypt) menyajikan PWA + meneruskan /api ke container api.
FROM caddy:2.10.2-alpine AS web
ENV XDG_CONFIG_HOME=/config \
    XDG_DATA_HOME=/data
# User tanpa hak root. Port 80/443 tetap bisa dibuka karena biner caddy image resmi membawa file capability
# cap_net_bind_service. compose: cap_drop ALL + cap_add NET_BIND_SERVICE (capability itu wajib tetap ada di
# bounding set, kalau tidak exec biner ber-file-capability ditolak kernel) + sysctl
# ip_unprivileged_port_start=0 (cadangan bila file capability hilang, mis. image dibangun ulang tanpa setcap).
RUN addgroup -S -g 10001 caddy \
 && adduser -S -D -H -u 10001 -G caddy caddy \
 && mkdir -p /data/caddy /config/caddy \
 && chown -R caddy:caddy /data /config
COPY deploy/Caddyfile /etc/caddy/Caddyfile
COPY --from=bangun-web /src/apps/web/dist/ /srv/web/
USER caddy
EXPOSE 80 443 443/udp
# Endpoint sehat internal (port 2019 admin Caddy dimatikan; lihat blok :8081 di Caddyfile).
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["wget", "-q", "-O", "/dev/null", "http://127.0.0.1:8081/sehat"]
CMD ["caddy", "run", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile"]
