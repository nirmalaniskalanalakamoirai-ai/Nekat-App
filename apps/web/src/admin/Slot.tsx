// Slot kirim (T-039): daftar slot per zona + "Batalkan slot" (F-21): slot ditandai DIBATALKAN dan grup
// berharga terkunci dipindah ke slot pengganti di zona yang sama (harga & tagihan tetap, WA-16).
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { apiGrup, LABEL_STATUS_GRUP, nilaiForm, type SlotAdminWeb } from "./api";
import { FormTindakanUang, jadwalSlot, pesanGalat, waktu } from "./GrupUmum";
import { Paginasi } from "./Paginasi";

export function HalamanSlot({ bolehBatalkan }: { bolehBatalkan: boolean }) {
  const [zonaId, setZonaId] = useState("");
  const [status, setStatus] = useState("");
  const [halaman, setHalaman] = useState(1);
  const [dipilih, setDipilih] = useState<string | null>(null);
  const opsi = useQuery({ queryKey: ["admin", "grup-opsi"], queryFn: apiGrup.opsi });
  const q = useQuery({
    queryKey: ["admin", "slot", zonaId, status, halaman],
    queryFn: () => apiGrup.slot({ zonaId, status, halaman }),
  });
  const slot = q.data?.slot.find((s) => s.id === dipilih) ?? null;

  return (
    <section className="l-stack" aria-labelledby="judul-slot">
      <h1 id="judul-slot">Slot kirim</h1>
      <div className="l-cluster">
        <label className="adm-field">
          <span>Zona</span>
          <select
            className="input"
            value={zonaId}
            onChange={(e) => {
              setZonaId(e.target.value);
              setHalaman(1);
            }}
          >
            <option value="">Semua zona</option>
            {opsi.data?.zona.map((z) => (
              <option key={z.id} value={z.id}>
                {z.nama}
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
            <option value="">Semua</option>
            <option value="DIBUKA">Dibuka</option>
            <option value="DITUTUP">Ditutup</option>
            <option value="DIBATALKAN">Dibatalkan</option>
          </select>
        </label>
      </div>
      {q.isPending && <div className="skeleton adm-skeleton" aria-label="Memuat" />}
      {q.error && (
        <p className="adm-galat" role="alert">
          {pesanGalat(q.error, "Gagal memuat slot.")}
        </p>
      )}
      {q.data && q.data.slot.length > 0 && (
        <table className="adm-tabel">
          <thead>
            <tr>
              <th scope="col">Jadwal</th>
              <th scope="col">Zona</th>
              <th scope="col">Status</th>
              <th scope="col">Cut-off</th>
              <th scope="col">Grup</th>
              {bolehBatalkan && <th scope="col">Tindakan</th>}
            </tr>
          </thead>
          <tbody>
            {q.data.slot.map((s) => (
              <tr key={s.id}>
                <td data-label="Jadwal">{jadwalSlot(s)}</td>
                <td data-label="Zona">{s.zona.nama}</td>
                <td data-label="Status">{s.status}</td>
                <td data-label="Cut-off">{waktu(s.cutOffPada)}</td>
                <td data-label="Grup">
                  <Link className="adm-tautan" to={`/admin/grup?slotId=${s.id}`}>
                    {Object.entries(s.grupPerStatus)
                      .map(([k, n]) => `${String(n)} ${LABEL_STATUS_GRUP[k] ?? k}`)
                      .join(", ") || "—"}
                  </Link>
                </td>
                {bolehBatalkan && (
                  <td data-label="Tindakan">
                    {(s.status !== "DIBATALKAN" ||
                      (s.grupPerStatus["HARGA_TERKUNCI"] ?? 0) > 0) && (
                      <button
                        type="button"
                        className="btn btn--secondary"
                        onClick={() => {
                          setDipilih(s.id);
                        }}
                      >
                        {s.status === "DIBATALKAN" ? "Pindahkan sisa grup" : "Batalkan slot"}
                      </button>
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {q.data?.slot.length === 0 && <p>Tidak ada slot.</p>}
      {q.data && <Paginasi halaman={halaman} total={q.data.total} onGanti={setHalaman} />}
      {slot && bolehBatalkan && (
        <FormBatalSlot
          key={slot.id}
          slot={slot}
          onTutup={() => {
            setDipilih(null);
          }}
        />
      )}
    </section>
  );
}

function FormBatalSlot({ slot, onTutup }: { slot: SlotAdminWeb; onTutup: () => void }) {
  const qc = useQueryClient();
  const pengganti = useQuery({
    queryKey: ["admin", "slot", "pengganti", slot.zona.id],
    queryFn: () => apiGrup.slot({ zonaId: slot.zona.id, status: "DIBUKA", halaman: 1 }),
  });
  // BT-02: slot pengganti yang cut-off-nya sudah lewat ditolak server; tidak ditawarkan di sini (server tetap
  // memeriksa ulang di bawah kunci).
  const [dibukaMs] = useState(() => Date.now());
  const pilihan = (pengganti.data?.slot ?? []).filter(
    (s) => s.id !== slot.id && Date.parse(s.cutOffPada) > dibukaMs,
  );
  const m = useMutation({
    mutationFn: (d: Parameters<typeof apiGrup.batalkanSlot>[1]) => apiGrup.batalkanSlot(slot.id, d),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["admin"] }),
  });
  return (
    <div className="l-stack">
      <FormTindakanUang
        id="batal-slot"
        judul={`Batalkan slot ${jadwalSlot(slot)}`}
        bahaya
        penjelasan="Slot ditandai dibatalkan; grup yang harganya sudah terkunci dipindah ke slot pengganti. Harga & tagihan tidak berubah, anggota mendapat WA jadwal baru. Pesanan Beli sendiri di slot ini dibatalkan dan dananya kembali ke Poin NEKAT pembeli (IND-08). Grup ditahan, belum cut-off, atau pesanan Beli sendiri yang sudah dikemas menghalangi pembatalan."
        labelTombol="Batalkan slot & pindahkan grup"
        sibuk={m.isPending}
        galat={m.error ? pesanGalat(m.error, "Gagal membatalkan slot.") : null}
        onKirim={(d, f) => {
          m.mutate({
            ...d,
            versiSebelum: slot.versi,
            slotTujuanId: nilaiForm(f, "slotTujuanId"),
            abaikanKapasitas: f.get("abaikanKapasitas") === "on",
          });
        }}
      >
        <label className="adm-field">
          <span>Slot pengganti (zona {slot.zona.nama}, dibuka, cut-off belum lewat)</span>
          <select className="input" name="slotTujuanId" required>
            {pilihan.map((s) => (
              <option key={s.id} value={s.id}>
                {jadwalSlot(s)}
                {s.kapasitasGram !== null ? " · berkapasitas" : ""}
              </option>
            ))}
          </select>
        </label>
        <label className="adm-centang">
          <input type="checkbox" name="abaikanKapasitas" />
          <span>
            Abaikan kapasitas slot pengganti (muatan belum bisa dihitung otomatis; sudah dicek
            manual)
          </span>
        </label>
      </FormTindakanUang>
      {m.data && (
        <p className="adm-peringatan" role="status">
          {m.data.dipindah.length} grup dipindah.
          {m.data.perluSlotLain.length > 0 &&
            ` ${String(m.data.perluSlotLain.length)} grup belum dipindah (slot pengganti berkapasitas): pilih slot lain atau abaikan kapasitas.`}
          {m.data.individu && ` ${teksHasilIndividu(m.data.individu)}`}
        </p>
      )}
      <button type="button" className="btn btn--ghost" onClick={onTutup}>
        Tutup
      </button>
    </div>
  );
}

/** T-063 IND-08: ringkasan pesanan Beli sendiri yang ikut dibatalkan (tanpa nominal per pembeli). */
export function teksHasilIndividu(h: {
  dibatalkan: number;
  direfund: number;
  danaKembaliRp: number;
  danaDitahan: number;
}): string {
  const n = h.dibatalkan + h.direfund;
  if (n === 0) return "Tidak ada pesanan Beli sendiri di slot ini.";
  const dana =
    h.danaKembaliRp > 0
      ? ` Dana Rp${new Intl.NumberFormat("id-ID").format(h.danaKembaliRp)} kembali ke Poin NEKAT pembeli.`
      : "";
  const tahan =
    h.danaDitahan > 0
      ? ` ${String(h.danaDitahan)} dana ditahan (akun tidak aktif) → antrean tinjauan.`
      : "";
  return `${String(n)} pesanan Beli sendiri dibatalkan.${dana}${tahan}`;
}
