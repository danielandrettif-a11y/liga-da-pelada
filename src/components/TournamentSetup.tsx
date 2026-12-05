"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { createTournament } from "@/lib/actions/tournaments";

type Callup = { id: string; date: string; ids: string[]; teamCount: number; teamSize: number };

export function TournamentSetup({ players, ratings, callups, initialCallup }: {
  players: { id: string; name: string }[];
  ratings: Record<string, number>;
  callups: Callup[];
  initialCallup: string;
}) {
  const router = useRouter();
  const initial = callups.find((item) => item.id === initialCallup);
  const [callupId, setCallupId] = useState(initial?.id || "");
  const [date, setDate] = useState(initial?.date || new Date().toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" }));
  const [teamCount, setTeamCount] = useState(initial?.teamCount || 3);
  const [teamSize, setTeamSize] = useState(initial?.teamSize || 5);
  const [selected, setSelected] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [pending, startTransition] = useTransition();
  const request = useRef<string | null>(null);
  const source = callups.find((item) => item.id === callupId);
  const visible = source ? players.filter((player) => source.ids.includes(player.id)) : players;
  const missing = selected.filter((id) => !ratings[id]).length;

  return <form className="space-y-4" onSubmit={(event) => {
    event.preventDefault();
    setError("");
    request.current ??= crypto.randomUUID();
    const requestId = request.current;
    startTransition(async () => {
      try {
        const result = await createTournament({ playerIds: selected, teamCount, teamSize, date, requestId, callupId: callupId || null });
        if (result.roundId) router.replace(`/rodadas/${result.roundId}`);
        else setError(result.error || "Não foi possível criar o torneio.");
      } catch {
        setError("Não foi possível confirmar a criação. Tente novamente.");
      }
    });
  }}>
    <fieldset disabled={pending} className="space-y-4">
      <label className="block text-sm">Convocação
        <select value={callupId} onChange={(event) => {
          const next = callups.find((item) => item.id === event.target.value);
          setCallupId(event.target.value);
          setSelected([]);
          if (next) {
            setDate(next.date);
            setTeamCount(next.teamCount);
            setTeamSize(next.teamSize);
          }
        }} className="mt-1 block w-full rounded-xl border border-border bg-surface p-3">
          <option value="">Selecionar direto do elenco</option>
          {callups.map((item) => <option key={item.id} value={item.id}>{item.date.split("-").reverse().join("/")} · {item.ids.length} confirmados</option>)}
        </select>
      </label>
      <div className="grid grid-cols-3 gap-2">
        <label className="text-xs">Data<input type="date" required disabled={Boolean(source)} value={date} onChange={(event) => setDate(event.target.value)} className="mt-1 w-full rounded-lg bg-surface p-2" /></label>
        <label className="text-xs">Times<input type="number" min={2} max={6} required value={teamCount} onChange={(event) => setTeamCount(Number(event.target.value))} className="mt-1 w-full rounded-lg bg-surface p-2" /></label>
        <label className="text-xs">Jogadores por time<input type="number" min={5} max={10} required value={teamSize} onChange={(event) => setTeamSize(Number(event.target.value))} className="mt-1 w-full rounded-lg bg-surface p-2" /></label>
      </div>
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-bold">Presentes · {selected.length}</p>
        {source && <button type="button" onClick={() => setSelected(visible.map((player) => player.id))} className="text-xs font-bold text-accent">Marcar todos os confirmados</button>}
      </div>
      {missing > 0 && <p className="text-sm text-warning">{missing} sem avaliação. <Link href="/admin/jogadores/avaliacoes-torneio" target="_blank" className="underline">Avaliar jogadores</Link>{" "}
        <button type="button" onClick={() => router.refresh()} className="underline">Atualizar avaliações</button>
      </p>}
      <div className="grid max-h-80 gap-1 overflow-y-auto rounded-xl border border-border p-2 sm:grid-cols-2">
        {visible.map((player) => <label key={player.id} className="flex items-center gap-2 rounded-lg bg-surface p-2 text-sm">
          <input type="checkbox" checked={selected.includes(player.id)} onChange={(event) => setSelected((current) => event.target.checked ? [...current, player.id] : current.filter((id) => id !== player.id))} />
          <span className="flex-1">{player.name}</span><span className="text-xs text-muted">{ratings[player.id] ? `${ratings[player.id]} ★` : "Sem nota"}</span>
        </label>)}
      </div>
      <button disabled={missing > 0 || selected.length === 0} className="w-full rounded-xl bg-accent p-3 font-black text-background disabled:opacity-50">{pending ? "Criando…" : "Sortear e criar torneio"}</button>
    </fieldset>
    {error && <p role="alert" className="text-sm text-warning">{error}</p>}
  </form>;
}
