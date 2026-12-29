// CLI pembuatan admin (T-036). Dijalankan operator di server, BUKAN endpoint publik:
//
//   pnpm --filter @nekat/api admin:buat --peran owner      (nama & nomor HP ditanyakan)
//   node dist/cli-admin.js buat [--nama "Nama"] [--hp +628…] [--peran owner|admin]
//   node dist/cli-admin.js buka-kunci [--hp +628…]           (break-glass: lepas penguncian akun)
//   node dist/cli-admin.js peran [--hp +628…] --peran operasional_senior[,cs…] [--oleh "Nama operator"]
//                                                            (T-072 AG-01: ganti peran; operator = --oleh atau user OS,
//                                                            dicatat di log_audit)
//   node dist/cli-admin.js peran [--hp +628…] --peran operasional_gudang --gudang kode1[,kode2] [--oleh …]
//                                                            (T-078b: peran bercakupan gudang, eksklusif; --gudang
//                                                            wajib & mengganti cakupan seluruhnya; ditolak untuk peran
//                                                            lain; tercatat log_audit ADMIN_CAKUPAN_GUDANG)
//
// Peran (AG-01, keputusan.md §17 sementara): owner | admin | operasional_senior | cs (+ T-078b operasional_gudang,
// cakupan per gudang; hanya lewat `peran --gudang`, `buat --peran operasional_gudang` ditolak). `grup.batalkan` &
// `slot.batalkan` hanya owner + operasional_senior; cs baca saja + kontak penuh tercatat (AG-06). Belum ada UI
// kelola admin di panel → ganti peran lewat CLI ini (tercatat log_audit; owner terakhir tidak bisa dilepas).
//
// Nama & nomor HP sebaiknya diketik saat ditanya (tidak tersimpan di riwayat shell / daftar proses).
// Kata sandi diketik tersembunyi (2x) bila terminal interaktif; tanpa TTY dibaca dari stdin per baris:
// [nama bila tak diberi] [hp bila tak diberi] kata sandi, kode authenticator. Rahasia TOTP & kode pemulihan
// DITAMPILKAN SEKALI dan tidak disimpan dalam bentuk terbaca. Env: DATABASE_URL, ADMIN_TOTP_KUNCI,
// ADMIN_HMAC_KUNCI (lihat .env.example).
import { userInfo } from "node:os";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { buatDb, buatRepoAuthAdmin, GalatGantiPeran, gantiPeranAdmin } from "@nekat/db";
import { buatAdminBaru, GalatBuatAdmin, PERAN_ADMIN, type PeranAdmin } from "./admin/buat-admin.js";
import { bacaKonfigAdmin } from "./admin/konfig.js";
import { base32, buatRahasiaTotp, uriOtpauth } from "./admin/kripto.js";

function keluarGalat(pesan: string): never {
  console.error(pesan);
  process.exit(1);
}

/** Baca satu baris tanpa menampilkan ketikan (TTY). */
function tanyaTersembunyi(tanya: string): Promise<string> {
  return new Promise((selesai) => {
    const stdin = process.stdin;
    process.stdout.write(tanya);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    let isi = "";
    const saat = (c: string) => {
      for (const ch of c) {
        if (ch === "\r" || ch === "\n") {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.off("data", saat);
          process.stdout.write("\n");
          selesai(isi);
          return;
        }
        if (ch === "\u0003") {
          stdin.setRawMode(false);
          process.exit(130);
        }
        if (ch === "\u007f" || ch === "\b") isi = isi.slice(0, -1);
        else isi += ch;
      }
    };
    stdin.on("data", saat);
  });
}

/** Pembaca baris untuk stdin non-TTY (otomasi). */
function pembacaBaris(): () => Promise<string> {
  const rl = createInterface({ input: process.stdin });
  const antre: string[] = [];
  const tunggu: ((s: string) => void)[] = [];
  rl.on("line", (l) => {
    const t = tunggu.shift();
    if (t) t(l);
    else antre.push(l);
  });
  rl.on("close", () => {
    for (const t of tunggu.splice(0)) t("");
  });
  return () => {
    const ada = antre.shift();
    return ada !== undefined ? Promise.resolve(ada) : new Promise((s) => tunggu.push(s));
  };
}

// pnpm meneruskan "--" apa adanya: buang agar `admin:buat -- --nama …` juga jalan.
const argumen = process.argv.slice(2);
while (argumen[0] === "--") argumen.shift();
const { positionals, values } = parseArgs({
  args: argumen,
  allowPositionals: true,
  options: {
    nama: { type: "string" },
    hp: { type: "string" },
    // Tanpa nilai bawaan untuk `peran` (perintah ganti peran wajib menyebut peran secara eksplisit).
    peran: { type: "string" },
    oleh: { type: "string" },
    // T-078b: kode gudang (kode_konfig) untuk peran operasional_gudang, dipisah koma.
    gudang: { type: "string" },
  },
});

const perintah = positionals[0];
if (perintah !== "buat" && perintah !== "buka-kunci" && perintah !== "peran") {
  keluarGalat(
    `Pemakaian: cli-admin.js buat [--nama N] [--hp +62…] [--peran ${PERAN_ADMIN.join("|")}] | buka-kunci [--hp +62…] | peran [--hp +62…] --peran p1[,p2] [--gudang k1[,k2]]`,
  );
}
if (perintah === "peran" && values.peran === undefined) keluarGalat("--peran wajib diisi.");
if (perintah !== "peran" && values.gudang !== undefined) {
  keluarGalat("--gudang hanya untuk perintah peran (peran operasional_gudang).");
}
const peran = values.peran ?? "owner";
if (perintah === "buat" && peran === "operasional_gudang") {
  keluarGalat(
    "Peran operasional_gudang tidak bisa dipakai saat membuat admin. Buat dengan peran lain, lalu jalankan: cli-admin.js peran --hp … --peran operasional_gudang --gudang <kode>.",
  );
}
const daftarPeran = peran
  .split(",")
  .map((p) => p.trim())
  .filter((p) => p !== "");
if (
  daftarPeran.length === 0 ||
  !daftarPeran.every((p) => (PERAN_ADMIN as readonly string[]).includes(p)) ||
  (perintah === "buat" && daftarPeran.length !== 1)
) {
  keluarGalat(`--peran wajib salah satu dari: ${PERAN_ADMIN.join(", ")}.`);
}

const url = process.env["DATABASE_URL"];
if (!url) keluarGalat("DATABASE_URL belum diatur.");

const tty = process.stdin.isTTY;
const bacaBaris = tty ? null : pembacaBaris();
const minta = (tanya: string) => (bacaBaris ? bacaBaris() : tanyaTersembunyi(tanya));
async function mintaTerlihat(tanya: string): Promise<string> {
  if (bacaBaris) return (await bacaBaris()).trim();
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const jawab = await new Promise<string>((s) => {
    rl.question(tanya, s);
  });
  rl.close();
  return jawab.trim();
}
const selesaiStdin = () => {
  if (bacaBaris) process.stdin.destroy();
};

const db = buatDb(url);
const repo = buatRepoAuthAdmin(db);

if (perintah === "buka-kunci") {
  const hp = values.hp ?? (await mintaTerlihat("Nomor HP admin (+62…): "));
  const a = await repo.cariUntukMasuk(hp);
  if (!a) {
    await db.$client.end();
    selesaiStdin();
    keluarGalat("Admin tidak ditemukan.");
  }
  await repo.resetGagal(a.id);
  await repo.catatAudit("ADMIN_BUKA_KUNCI_CLI", { gagalSebelum: a.gagalBeruntun }, a.id);
  console.log(`Penguncian admin ${a.id} dilepas (tercatat di log_audit).`);
  await db.$client.end();
  selesaiStdin();
  process.exit(0);
}

if (perintah === "peran") {
  const hp = values.hp ?? (await mintaTerlihat("Nomor HP admin (+62…): "));
  const a = await repo.cariUntukMasuk(hp);
  if (!a) {
    await db.$client.end();
    selesaiStdin();
    keluarGalat("Admin tidak ditemukan.");
  }
  try {
    const oleh = values.oleh ?? `os:${userInfo().username}`;
    // Validasi --gudang (wajib untuk operasional_gudang, ditolak untuk peran lain) ada di gantiPeranAdmin.
    const h = await gantiPeranAdmin(db, {
      adminId: a.id,
      peran: daftarPeran,
      oleh,
      gudang: values.gudang?.split(","),
    });
    console.log(
      `Peran admin ${a.id}: ${h.sebelum.join(",") || "-"} → ${h.sesudah.join(",")}${
        h.gudang.length > 0 ? ` (gudang: ${h.gudang.join(",")})` : ""
      } (tercatat di log_audit).`,
    );
  } catch (err) {
    await db.$client.end();
    selesaiStdin();
    if (err instanceof GalatGantiPeran) keluarGalat(err.message);
    throw err;
  }
  await db.$client.end();
  selesaiStdin();
  process.exit(0);
}

let konfig;
try {
  konfig = bacaKonfigAdmin(process.env);
} catch (err) {
  keluarGalat((err as Error).message);
}
if (!konfig) keluarGalat("ADMIN_TOTP_KUNCI dan ADMIN_HMAC_KUNCI wajib diatur.");

const nama = values.nama ?? (await mintaTerlihat("Nama admin: "));
const hp = values.hp ?? (await mintaTerlihat("Nomor HP admin (+62…): "));

// Cek awal sebelum meminta kata sandi / menampilkan rahasia (diulang lagi saat menyimpan).
const galatAwal =
  (await repo.jumlahAdmin()) === 0 && peran !== "owner"
    ? "Admin pertama wajib berperan owner."
    : (await repo.adaNomorHp(hp))
      ? "Nomor HP sudah dipakai admin lain."
      : null;
if (galatAwal) {
  await db.$client.end();
  selesaiStdin();
  keluarGalat(galatAwal);
}

const sandi = await minta("Kata sandi (min. 12 karakter): ");
if (tty) {
  const ulang = await tanyaTersembunyi("Ulangi kata sandi: ");
  if (ulang !== sandi) keluarGalat("Kata sandi tidak sama.");
}

const rahasia = buatRahasiaTotp();
// Ditampilkan SEKALI. Jangan salin ke chat/tiket; masukkan langsung ke aplikasi authenticator.
console.log("\n=== Rahasia TOTP (tampil sekali) ===");
console.log(
  `Kunci manual : ${base32(rahasia)
    .replace(/(.{4})/g, "$1 ")
    .trim()}`,
);
console.log(`URI otpauth  : ${uriOtpauth(rahasia, nama)}`);
console.log("Tambahkan ke aplikasi authenticator, lalu masukkan kode 6 digit.\n");
const kode = (await minta("Kode authenticator: ")).trim();

try {
  const hasil = await buatAdminBaru(repo, konfig, {
    nama,
    nomorHpE164: hp,
    peran: peran as PeranAdmin,
    kataSandi: sandi,
    rahasiaTotp: rahasia,
    kodeKonfirmasi: kode,
  });
  console.log(`\nAdmin dibuat (id ${hasil.id}, peran ${peran}).`);
  console.log("=== Kode pemulihan (tampil sekali, simpan di password manager tim) ===");
  for (const k of hasil.kodePemulihan) console.log(`  ${k}`);
} catch (err) {
  if (err instanceof GalatBuatAdmin) keluarGalat(err.message);
  throw err;
} finally {
  rahasia.fill(0);
  await db.$client.end();
  selesaiStdin();
}
