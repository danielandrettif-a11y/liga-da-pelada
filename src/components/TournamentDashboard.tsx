import Link from "next/link";
import { openTournamentFinal, readTournament } from "@/lib/actions/tournaments";
import { tournamentFixtures, tournamentStandings, type TournamentMatch } from "@/lib/tournament";
import { RoundLiveStats } from "./RoundLiveStats";
import { TournamentFinalButton } from "./TournamentFinalButton";
import { RoundAvailabilityManager } from "./RoundAvailabilityManager";
import type { ComponentProps } from "react";

type Round = {
  id: string;
  date: string;
  teams: Array<{ id: string; name: string; team_players?: Array<{ player_id: string; players?: { name: string } }> }>;
  matches: Array<ComponentProps<typeof RoundLiveStats>["matches"][number] & { id: string; score_a: number; score_b: number }>;
  round_players: ComponentProps<typeof RoundAvailabilityManager>["entries"];
};

export function TournamentDashboard({ round, tournament, canManage }: {
  round: Round;
  tournament: NonNullable<Awaited<ReturnType<typeof readTournament>>>;
  canManage: boolean;
}) {
  const teamIds = round.teams.map((team) => team.id);
  const names = new Map(round.teams.map((team) => [team.id, team.name]));
  const pair = (a: string, b: string) => [a, b].sort().join(":");
  const matches = round.matches.map((match) => ({
    ...match, teamA: match.team_a_id, teamB: match.team_b_id, scoreA: match.score_a, scoreB: match.score_b,
    finished: match.status === "finished", phase: tournament.phases[match.id] as TournamentMatch["phase"],
  }));
  const fixtures = tournamentFixtures(teamIds);
  const required = new Map(matches.filter((match) => match.phase === "classification").map((match) => [pair(match.teamA, match.teamB), match]));
  const complete = fixtures.every(({ teamA, teamB }) => required.get(pair(teamA, teamB))?.finished);
  const openMatch = matches.find((match) => !match.finished);
  const drawOrder = tournament.drawOrder || [];
  const standings = tournamentStandings(teamIds, matches, drawOrder);
  const final = matches.find((match) => match.phase === "final");
  const winner = final?.finished && final.scoreA !== final.scoreB
    ? names.get(final.scoreA > final.scoreB ? final.teamA : final.teamB) : null;
  const finalists = tournament.finalists;
  const matchLink = (a: string, b: string) => `/rodadas/${round.id}/nova-partida?a=${a}&b=${b}`;

  return <main className="space-y-5">
    <Link href="/mais/torneios" className="text-sm font-bold text-accent">← Torneios</Link>
    <header>
      <h1 className="text-xl font-black">Torneio · {round.date.split("-").reverse().join("/")}</h1>
      {winner && <p className="mt-2 font-black text-accent">Campeão · {winner}</p>}
      {final?.finished && !winner && <p className="mt-2 text-sm font-bold text-warning">Final empatada. Campeão pendente.</p>}
    </header>
    <section className="glass-card space-y-2 overflow-x-auto p-3">
      <h2 className="font-black">Classificação</h2>
      <table className="w-full text-center text-xs">
        <thead><tr>{["Time", "J", "V", "E", "D", "GP", "SG", "Pts"].map((label) => <th key={label} scope="col" className="p-1 first:text-left">{label}</th>)}</tr></thead>
        <tbody>{standings.map((row, index) => <tr key={row.teamId} className="border-t border-border">
          <th scope="row" className="p-2 text-left">{index + 1}. {names.get(row.teamId)}</th>
          {[row.games, row.wins, row.draws, row.losses, row.goalsFor, row.goalsFor - row.goalsAgainst, row.points].map((value, cell) => <td key={cell} className="p-1 last:font-black">{value}</td>)}
        </tr>)}</tbody>
      </table>
      {drawOrder.length > 0 && <p className="text-xs text-muted">Ordem de sorteio para empate total · {drawOrder.map((id) => names.get(id)).join(", ")}</p>}
    </section>
    <section className="glass-card space-y-2 p-3">
      <h2 className="font-black">Turno obrigatório</h2>
      {fixtures.map(({ teamA, teamB }) => {
        const match = required.get(pair(teamA, teamB));
        const title = `${names.get(teamA)} × ${names.get(teamB)}`;
        return <div key={pair(teamA, teamB)} className="flex items-center justify-between gap-2 border-t border-border py-2 text-sm">
          <span>{title}</span>
          {match ? <Link href={`/partidas/${match.id}`} className="font-bold text-accent">{match.finished ? `${match.teamA === teamA ? match.scoreA : match.scoreB} × ${match.teamA === teamA ? match.scoreB : match.scoreA}` : "Abrir partida"}</Link>
            : canManage && !openMatch && !finalists ? <Link href={matchLink(teamA, teamB)} className="font-bold text-accent">Preparar</Link> : <span className="text-muted">Pendente</span>}
        </div>;
      })}
    </section>
    {complete && <section className="glass-card space-y-3 p-3">
      <h2 className="font-black">Jogos extras</h2>
      {matches.filter((match) => match.phase === "extra").map((match) => <Link key={match.id} href={`/partidas/${match.id}`} className="block text-sm text-accent">
        {names.get(match.teamA)} {match.scoreA} × {match.scoreB} {names.get(match.teamB)}
      </Link>)}
      {canManage && !openMatch && !finalists && <div className="flex flex-wrap items-center gap-3">
        <Link href={`/rodadas/${round.id}/nova-partida`} className="text-sm font-bold text-accent">Preparar jogo extra</Link>
        <TournamentFinalButton openFinal={openTournamentFinal.bind(null, round.id)} />
      </div>}
    </section>}
    {finalists && <section className="glass-card space-y-2 p-3">
      <h2 className="font-black">Final</h2>
      <p className="text-sm">{names.get(finalists[0])} × {names.get(finalists[1])}</p>
      {final ? <Link href={`/partidas/${final.id}`} className="text-sm font-bold text-accent">Ver partida · {final.scoreA} × {final.scoreB}</Link>
        : canManage && <Link href={matchLink(finalists[0], finalists[1])} className="text-sm font-bold text-accent">Preparar final</Link>}
    </section>}
    <section className="glass-card grid gap-3 p-3 sm:grid-cols-2">
      <h2 className="font-black sm:col-span-2">Elencos</h2>
      {round.teams.map((team) => <div key={team.id} className="text-sm">
        <h3 className="font-bold">{team.name}</h3>
        <ul>{team.team_players?.map((entry) => <li key={entry.player_id}>{entry.players?.name}</li>)}</ul>
      </div>)}
    </section>
    {canManage && !final?.finished && <RoundAvailabilityManager roundId={round.id} entries={round.round_players} canManage />}
    <RoundLiveStats matches={matches} players={round.round_players.flatMap((entry) => entry.players || [])} teams={round.teams} showTeamPoints={false} />
  </main>;
}
