// Kartu "Bayar di tempat tersedia" (T-034). Tidak merender APA PUN bila COD tidak tersedia, belum dimuat, atau
// gagal dimuat (tanpa hitungan minggu / alasan untuk akun yang belum layak).
import { useQuery } from "@tanstack/react-query";
import { ambilStatusCod } from "./api";
import { T_COD, tampilkanCod, teksBatasCod } from "./teks";
import "./cod.css";

export function KartuCod() {
  const q = useQuery({ queryKey: ["cod", "saya"], queryFn: ambilStatusCod, staleTime: 60_000 });
  if (!tampilkanCod(q.data)) return null;
  return (
    <aside className="card l-stack" aria-labelledby="judul-cod">
      <h2 id="judul-cod" className="cod__judul">
        {T_COD.judul}
      </h2>
      <ul className="cod__syarat">
        {T_COD.syarat.map((s) => (
          <li key={s}>{s}</li>
        ))}
        <li>{teksBatasCod(q.data.batasRp)}</li>
      </ul>
    </aside>
  );
}
