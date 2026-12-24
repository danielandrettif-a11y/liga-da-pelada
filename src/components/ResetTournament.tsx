"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { resetTournament } from "@/lib/actions/tournaments";

export function ResetTournament() {
  const [open, setOpen] = useState(false);
  const [redraw, setRedraw] = useState(false);
  const [error, setError] = useState("");
  const [pending, startTransition] = useTransition();
  const router = useRouter();
  return <section className="rounded-2xl border border-warning/35 bg-warning/5 p-4">
    <h2 className="font-black text-warning">Resetar torneio</h2>
    {!open ? <button type="button" onClick={() => setOpen(true)} className="mt-3 rounded-xl border border-warning/40 px-4 py-2 text-sm font-bold text-warning">Resetar torneio</button> : <div className="mt-3 space-y-3">
      <p className="text-sm text-muted">As partidas, gols e estatísticas serão apagados permanentemente. O elenco e o torneio serão mantidos.</p>
      <fieldset className="space-y-2"><legend className="text-sm font-bold">Deseja sortear os times novamente?</legend>
        <label className="flex items-center gap-2 text-sm"><input type="radio" checked={!redraw} onChange={() => setRedraw(false)} /> Não, manter os times</label>
        <label className="flex items-center gap-2 text-sm"><input type="radio" checked={redraw} onChange={() => setRedraw(true)} /> Sim, sortear novamente</label>
      </fieldset>
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      <div className="flex flex-wrap gap-2"><button type="button" disabled={pending} onClick={() => startTransition(async () => {
        setError(""); const result = await resetTournament(redraw);
        if (result.error) { setError(result.error); return; }
        if (result.roundId) router.push(`/rodadas/${result.roundId}`);
        router.refresh();
      })} className="rounded-xl bg-warning px-4 py-3 text-sm font-bold text-background disabled:opacity-50">{pending ? "Resetando…" : "Confirmar reset"}</button>
      <button type="button" disabled={pending} onClick={() => { setOpen(false); setError(""); }} className="rounded-xl border border-border px-4 py-3 text-sm font-bold">Cancelar</button></div>
    </div>}
  </section>;
}
