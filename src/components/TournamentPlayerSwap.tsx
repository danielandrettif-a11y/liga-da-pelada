"use client";

import { useState, useTransition, type ComponentProps } from "react";
import { useRouter } from "next/navigation";
import { swapTournamentPlayers } from "@/lib/actions/tournaments";
import type { TeamMiniPitch } from "./TeamMiniPitch";

type Team = ComponentProps<typeof TeamMiniPitch>["team"];
export function TournamentPlayerSwap({ roundId, teams }: { roundId: string; teams: Team[] }) {
  const router = useRouter();
  const [first, setFirst] = useState("");
  const [second, setSecond] = useState("");
  const [message, setMessage] = useState("");
  const [pending, startTransition] = useTransition();
  const firstTeam = teams.find((team) => team.team_players.some((player) => player.player_id === first));
  const secondTeam = teams.find((team) => team.team_players.some((player) => player.player_id === second));
  const valid = !!first && !!second && firstTeam?.id !== secondTeam?.id;
  const options = teams.map((team) => <optgroup key={team.id} label={team.name}>{team.team_players.map((entry) => entry.players && <option key={entry.player_id} value={entry.player_id}>{entry.players.name}</option>)}</optgroup>);
  return <details className="rounded-2xl border border-border bg-surface p-4">
    <summary className="cursor-pointer text-sm font-black">Trocar jogadores entre times</summary>
    <p className="mt-2 text-xs text-muted">Escolha um jogador de cada time. A troca vale para as próximas partidas; as partidas anteriores continuam registradas.</p>
    <div className="mt-3 grid gap-2 sm:grid-cols-2">
      <label className="text-xs font-bold">Primeiro jogador<select value={first} onChange={(e) => { setFirst(e.target.value); setMessage(""); }} className="mt-1 min-h-11 w-full rounded-lg border border-border bg-background px-2 text-sm"><option value="">Escolher jogador</option>{options}</select></label>
      <label className="text-xs font-bold">Segundo jogador<select value={second} onChange={(e) => { setSecond(e.target.value); setMessage(""); }} className="mt-1 min-h-11 w-full rounded-lg border border-border bg-background px-2 text-sm"><option value="">Escolher jogador</option>{options}</select></label>
    </div>
    {first && second && !valid && <p className="mt-2 text-xs text-warning">Escolha jogadores de times diferentes.</p>}
    <button type="button" disabled={!valid || pending} onClick={() => startTransition(async () => {
      try { const result = await swapTournamentPlayers(roundId, first, second); setMessage(result.error || "Jogadores trocados."); if (!result.error) { setFirst(""); setSecond(""); router.refresh(); } }
      catch { setMessage("Não foi possível trocar os jogadores."); }
    })} className="mt-3 min-h-11 w-full rounded-lg bg-accent px-3 text-sm font-bold text-background disabled:opacity-50">{pending ? "Trocando…" : "Confirmar troca"}</button>
    {message && <p role="status" className="mt-2 text-sm">{message}</p>}
  </details>;
}
