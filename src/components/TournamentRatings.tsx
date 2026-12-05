"use client";

import { useState } from "react";
import { setTournamentRating } from "@/lib/actions/tournament-ratings";

type Player = { id: string; name: string };

export function TournamentRatings({ players, initialRatings }: { players: Player[]; initialRatings: Record<string, number> }) {
  const [ratings, setRatings] = useState(initialRatings);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const visible = players.filter((player) => player.name.toLocaleLowerCase("pt-BR").includes(query.trim().toLocaleLowerCase("pt-BR")));

  async function save(playerId: string, stars: number) {
    setPending(playerId);
    setError("");
    try {
      const result = await setTournamentRating(playerId, stars);
      if (!result.success) setError(result.error || "Não foi possível salvar a avaliação.");
      else setRatings((current) => ({ ...current, [playerId]: stars }));
    } catch {
      setError("Não foi possível salvar a avaliação.");
    } finally {
      setPending(null);
    }
  }

  return <div className="space-y-3">
    <label className="block text-xs font-bold text-muted" htmlFor="tournament-player-search">Buscar jogador</label>
    <input id="tournament-player-search" value={query} onChange={(event) => setQuery(event.target.value)} className="w-full rounded-xl border border-border bg-surface px-3 py-3 text-foreground" />
    <p className="text-xs text-muted">{players.filter((player) => !ratings[player.id]).length} jogadores sem avaliação</p>
    {error && <p role="alert" className="text-sm text-warning">{error}</p>}
    {visible.map((player) => <div key={player.id} className="glass-card flex items-center justify-between gap-3 p-3">
      <span className="text-sm font-bold text-foreground">{player.name}</span>
      <select aria-label={`Avaliação de ${player.name}`} value={ratings[player.id] || ""} disabled={pending !== null} onChange={(event) => void save(player.id, Number(event.target.value))} className="rounded-lg border border-border bg-background p-2 text-sm text-foreground">
        <option value="" disabled>Avaliar</option>
        {[1, 2, 3, 4, 5].map((stars) => <option key={stars} value={stars}>{stars} ★</option>)}
      </select>
    </div>)}
  </div>;
}
