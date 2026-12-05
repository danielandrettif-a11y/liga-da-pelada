"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { importGuestRosterNames } from "@/app/admin/importar-lista/actions";

export function TournamentGuestEntry() {
  const router = useRouter();
  const [names, setNames] = useState("");
  const [status, setStatus] = useState("");
  const [pending, startTransition] = useTransition();

  return <form className="space-y-3 rounded-2xl border border-border bg-surface p-4" onSubmit={(event) => {
    event.preventDefault();
    setStatus("");
    startTransition(async () => {
      try {
        const result = await importGuestRosterNames(names);
        if (result.error) setStatus(result.error === "count" ? "Informe de 1 a 100 nomes." : "Não foi possível adicionar os jogadores.");
        else {
          setStatus(result.count ? `${result.count} jogador(es) adicionado(s).` : "Esses nomes já estão no torneio.");
          setNames("");
          router.refresh();
        }
      } catch { setStatus("Não foi possível adicionar os jogadores."); }
    });
  }}>
    <div><h2 className="font-black">Adicionar sem conta</h2><p className="mt-1 text-xs text-muted">Crie um perfil para quem não usa o aplicativo.</p></div>
    <label className="block text-sm font-bold">Um nome por linha
      <textarea required maxLength={12000} rows={3} value={names} onChange={(event) => setNames(event.target.value)} className="mt-2 w-full rounded-xl border border-border bg-background p-3 text-base" />
    </label>
    <button disabled={pending} className="rounded-xl border border-accent/40 px-4 py-3 text-sm font-bold text-accent disabled:opacity-50">{pending ? "Adicionando…" : "Adicionar jogadores"}</button>
    {status && <p role="status" className="text-xs text-muted">{status}</p>}
  </form>;
}
