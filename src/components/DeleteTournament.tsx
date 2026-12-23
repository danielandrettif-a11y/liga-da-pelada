"use client";

import { useState, useTransition } from "react";
import { deleteCurrentLeague } from "@/app/mais/league-mode-actions";

export function DeleteTournament({ name }: { name: string }) {
  const [open, setOpen] = useState(false);
  const [confirmation, setConfirmation] = useState("");
  const [error, setError] = useState("");
  const [pending, startTransition] = useTransition();
  return <section className="rounded-2xl border border-danger/35 bg-danger/5 p-4">
    <h2 className="font-black text-danger">Apagar torneio</h2>
    {!open ? <button type="button" onClick={() => setOpen(true)} className="mt-3 rounded-xl border border-danger/40 px-4 py-2 text-sm font-bold text-danger">Apagar torneio</button>
      : <div className="mt-3 space-y-3">
        <p className="text-sm text-muted">Essa ação apaga permanentemente o torneio, seus times, partidas e resultados. Digite <strong className="text-foreground">{name}</strong> para confirmar.</p>
        <label className="block text-xs font-bold text-muted">Nome do torneio<input value={confirmation} onChange={(event) => setConfirmation(event.target.value)} className="mt-2 w-full rounded-xl border border-border bg-background p-3 text-base text-foreground" /></label>
        {error && <p role="alert" className="text-sm text-warning">{error}</p>}
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={pending || confirmation !== name} onClick={() => startTransition(async () => {
            setError("");
            const result = await deleteCurrentLeague(confirmation);
            setError(result.error);
          })} className="rounded-xl bg-danger px-4 py-3 text-sm font-bold text-white disabled:opacity-40">{pending ? "Apagando…" : "Confirmar exclusão"}</button>
          <button type="button" disabled={pending} onClick={() => { setOpen(false); setConfirmation(""); setError(""); }} className="rounded-xl border border-border px-4 py-3 text-sm font-bold">Cancelar</button>
        </div>
      </div>}
  </section>;
}
