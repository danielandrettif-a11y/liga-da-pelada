"use client";
import { useState, useTransition } from "react";
import { getTournamentViewInvite } from "@/lib/actions/tournament-view";

export function TournamentViewInvite() {
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState("");
  const [link, setLink] = useState("");
  return <section className="rounded-2xl border border-accent/25 bg-surface p-4 space-y-3">
    <h2 className="font-black">Convite de visualização</h2>
    <p className="text-sm text-muted">Quem receber o link poderá acompanhar times, partidas e estatísticas sem criar conta.</p>
    <button type="button" disabled={pending} onClick={() => startTransition(async () => {
      setMessage("");
      const result = await getTournamentViewInvite();
      if (!result.token) { setMessage(result.error || "Não foi possível gerar o convite."); return; }
      const url = `${window.location.origin}/visualizar-torneio/${result.token}`;
      setLink(url);
      try { await navigator.clipboard.writeText(url); setMessage("Link copiado!"); }
      catch { setMessage("Copie o link abaixo."); }
    })} className="rounded-xl border border-accent/40 bg-accent/10 px-4 py-3 text-sm font-bold text-accent disabled:opacity-50">{pending ? "Preparando…" : "Copiar link de visualização"}</button>
    {link && <input aria-label="Link de visualização" readOnly value={link} onFocus={(event) => event.currentTarget.select()} className="w-full rounded-xl border border-border bg-background p-3 text-xs" />}
    {message && <p role="status" className="text-xs text-muted">{message}</p>}
  </section>;
}
