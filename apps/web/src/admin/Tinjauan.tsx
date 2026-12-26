// Antrean tinjauan (T-039): daftar per jenis/status + tindakan yang DIIZINKAN dokumen saja.
// GRUP_DITAHAN → buka detail grup (lepas tahanan / batalkan); grup sudah tidak ditahan → tutup catatan.
// T-065: nominal tidak cocok → tutup tagihan, dana ditahan → lepas dana (four-eyes, panel operasi pembayaran).
// Jenis lain (pembayaran yatim, …) hanya dilihat: menunggu keputusan.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { apiGrup, LABEL_JENIS_TINJAUAN, nilaiForm, type TinjauanAdmin } from "./api";
import { ChipStatusGrup } from "./Grup";
import { PanelOperasiPembayaran } from "./OperasiPembayaran";
import { pesanGalat, waktu } from "./GrupUmum";
import { Paginasi } from "./Paginasi";

export function HalamanTinjauan({ bolehTutup }: { bolehTutup: boolean }) {
  const [jenis, setJenis] = useState("");
  const [status, setStatus] = useState("TERBUKA");
  const [halaman, setHalaman] = useState(1);
  const q = useQuery({
    queryKey: ["admin", "tinjauan", jenis, status, halaman],
    queryFn: () => apiGrup.tinjauan({ jenis, status, halaman }),
  });

  return (
    <section className="l-stack" aria-labelledby="judul-tinjauan">
      <h1 id="judul-tinjauan">Antrean tinjauan</h1>
      <p className="adm-catatan">
        Hanya tindakan yang sudah ditetapkan dokumen yang tersedia. Tindakan uang memerlukan alasan
        dan kode authenticator baru.
      </p>
      <div className="l-cluster">
        <label className="adm-field">
          <span>Jenis</span>
          <select
            className="input"
            value={jenis}
            onChange={(e) => {
              setJenis(e.target.value);
              setHalaman(1);
            }}
          >
            <option value="">Semua jenis</option>
            {Object.entries(LABEL_JENIS_TINJAUAN).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </label>
        <label className="adm-field">
          <span>Status</span>
          <select
            className="input"
            value={status}
            onChange={(e) => {
              setStatus(e.target.value);
              setHalaman(1);
            }}
          >
            <option value="TERBUKA">Terbuka</option>
            <option value="SELESAI">Selesai</option>
            <option value="DIABAIKAN">Diabaikan</option>
          </select>
        </label>
      </div>
      {q.isPending && <div className="skeleton adm-skeleton" aria-label="Memuat" />}
      {q.error && (
        <p className="adm-galat" role="alert">
          {pesanGalat(q.error, "Gagal memuat antrean.")}
        </p>
      )}
      {q.data?.tinjauan.length === 0 && <p>Antrean kosong.</p>}
      <ul className="l-stack adm-daftar">
        {q.data?.tinjauan.map((t) => (
          <KartuTinjauan key={t.id} t={t} bolehTutup={bolehTutup} />
        ))}
      </ul>
      {q.data && <Paginasi halaman={halaman} total={q.data.total} onGanti={setHalaman} />}
    </section>
  );
}

function KartuTinjauan({ t, bolehTutup }: { t: TinjauanAdmin; bolehTutup: boolean }) {
  const qc = useQueryClient();
  const [bukaOperasi, setBukaOperasi] = useState(false);
  const adaOperasi = t.tindakan.includes("TUTUP_TAGIHAN") || t.tindakan.includes("LEPAS_DANA");
  const tutup = useMutation({
    mutationFn: (alasan: string) => apiGrup.tutupTinjauan(t.id, alasan),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["admin", "tinjauan"] }),
  });
  return (
    <li className="card l-stack adm-kartu">
      <div className="adm-judul">
        <h2>{LABEL_JENIS_TINJAUAN[t.jenis] ?? t.jenis}</h2>
        <span className="chip">{t.status}</span>
      </div>
      <p>
        {t.alasan ? `Alasan: ${t.alasan} · ` : ""}Masuk {waktu(t.dibuatPada)}
      </p>
      {t.grup && (
        <p className="l-cluster">
          <Link className="adm-tautan" to={`/admin/grup/${t.grup.id}`}>
            Grup {t.grup.kode}
          </Link>
          <ChipStatusGrup status={t.grup.status} />
        </p>
      )}
      {t.tindakan.includes("LEPAS_TAHAN") && t.grup && (
        <p>
          <Link className="btn btn--primary" to={`/admin/grup/${t.grup.id}`}>
            Periksa & putuskan (lepas tahanan / batalkan)
          </Link>
        </p>
      )}
      {adaOperasi && (
        <p>
          <button
            type="button"
            className="btn btn--primary"
            aria-expanded={bukaOperasi}
            onClick={() => {
              setBukaOperasi((v) => !v);
            }}
          >
            {bukaOperasi
              ? "Tutup panel"
              : t.tindakan.includes("LEPAS_DANA")
                ? "Periksa & lepas dana (four-eyes)"
                : "Periksa & tutup tagihan (four-eyes)"}
          </button>
        </p>
      )}
      {adaOperasi && bukaOperasi && <PanelOperasiPembayaran tinjauanId={t.id} />}
      {t.tindakan.includes("TUTUP_CATATAN") && bolehTutup && (
        <form
          className="l-cluster"
          onSubmit={(e) => {
            e.preventDefault();
            tutup.mutate(nilaiForm(new FormData(e.currentTarget), "alasan"));
          }}
        >
          <label className="adm-field">
            <span>Catatan penutupan</span>
            <input
              className="input adm-cari"
              name="alasan"
              required
              minLength={3}
              maxLength={500}
            />
          </label>
          <button className="btn btn--secondary" disabled={tutup.isPending}>
            Tutup catatan
          </button>
        </form>
      )}
      {tutup.error && (
        <p className="adm-galat" role="alert">
          {pesanGalat(tutup.error, "Gagal menutup catatan.")}
        </p>
      )}
      {t.menungguKeputusan && (
        <p className="adm-catatan">Belum ada tindakan di panel: menunggu {t.menungguKeputusan}.</p>
      )}
      {t.catatan && <p className="adm-catatan">Catatan: {t.catatan}</p>}
    </li>
  );
}
