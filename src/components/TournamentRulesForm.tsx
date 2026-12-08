"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { TournamentMinutesInput } from "@/components/TournamentMinutesInput";
import { updateTournamentRules } from "@/lib/actions/tournaments";

export function TournamentRulesForm({ duration, goals }: { duration: number; goals: number }) {
  const router = useRouter();
  const [minutes, setMinutes] = useState(String(duration));
  const [target, setTarget] = useState(goals);
  const [message, setMessage] = useState("");
  const [pending, startTransition] = useTransition();

  return <form className="glass-card space-y-4 p-4" onSubmit={(event) => {
    event.preventDefault();
    setMessage("");
    startTransition(async () => {
      try {
        const result = await updateTournamentRules(Number(minutes), target);
        setMessage(result.error || "Regras salvas para as próximas partidas.");
        if (!result.error) router.refresh();
      } catch {
        setMessage("Não foi possível salvar as regras.");
      }
    });
  }}>
    <div><h2 className="font-black">Regras das partidas</h2><p className="mt-1 text-xs text-muted">As alterações valem para as próximas partidas.</p></div>
    <div className="grid grid-cols-2 gap-3">
      <div className="min-w-0 text-sm font-bold"><span className="mb-2 block">Tempo em minutos</span>
        <TournamentMinutesInput value={minutes} onChange={setMinutes} />
      </div>
      <label className="min-w-0 text-sm font-bold">Gols para vencer
        <select value={target} onChange={(event) => setTarget(Number(event.target.value))} className="mt-2 h-12 w-full min-w-0 rounded-xl border border-border bg-background px-3 text-base">
          <option value={0}>Sem limite</option>
          {Array.from({ length: 20 }, (_, index) => <option key={index + 1} value={index + 1}>{index + 1}</option>)}
        </select>
      </label>
    </div>
    <button disabled={pending} className="min-h-11 w-full rounded-xl bg-accent p-3 text-sm font-black text-background disabled:opacity-50">{pending ? "Salvando…" : "Salvar regras"}</button>
    {message && <p role="status" className="text-sm text-accent">{message}</p>}
  </form>;
}
