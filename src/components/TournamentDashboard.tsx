import Link from "next/link";
import type { ComponentProps } from "react";
import { ArrowLeft, ChevronRight, Football, Trophy, Users } from "@/components/icons";
import { openTournamentFinal, readTournament } from "@/lib/actions/tournaments";
import { tournamentFixtures, scheduleTournamentFixtures, tournamentStandings, type TournamentMatch } from "@/lib/tournament";
import { RoundLiveStats } from "./RoundLiveStats";
import { TournamentFinalButton } from "./TournamentFinalButton";
import { RoundAvailabilityManager } from "./RoundAvailabilityManager";
import { TeamMiniPitch } from "./TeamMiniPitch";
import { TournamentPlayerSwap } from "./TournamentPlayerSwap";
import { TeamReferenceBadge } from "./TeamReferenceBadge";

type Round = {
  id: string;
  date: string;
  teams: ComponentProps<typeof TeamMiniPitch>["team"][];
  matches: Array<ComponentProps<typeof RoundLiveStats>["matches"][number] & { id: string; score_a: number; score_b: number }>;
  round_players: ComponentProps<typeof RoundAvailabilityManager>["entries"];
};

export function TournamentDashboard({ round, tournament, canManage }: {
  round: Round;
  tournament: NonNullable<Awaited<ReturnType<typeof readTournament>>>;
  canManage: boolean;
}) {
  const teamIds = round.teams.map((team) => team.id);
  const teams = new Map(round.teams.map((team) => [team.id, team]));
  const pair = (a: string, b: string) => [a, b].sort().join(":");
  const matches = round.matches.map((match) => ({
    ...match, teamA: match.team_a_id, teamB: match.team_b_id, scoreA: match.score_a, scoreB: match.score_b,
    finished: match.status === "finished", phase: tournament.phases[match.id] as TournamentMatch["phase"],
  }));
  const originalFixtures = tournamentFixtures(teamIds);
  const playedFixtures = matches.filter((match) => match.phase === "classification").map((match) => ({ teamA: match.teamA, teamB: match.teamB }));
  const fixtures = [...playedFixtures, ...scheduleTournamentFixtures(teamIds, playedFixtures)];
  const required = new Map(matches.filter((match) => match.phase === "classification").map((match) => [pair(match.teamA, match.teamB), match]));
  const completed = fixtures.filter(({ teamA, teamB }) => required.get(pair(teamA, teamB))?.finished).length;
  const complete = completed === originalFixtures.length;
  const openMatch = matches.find((match) => !match.finished);
  const standings = tournamentStandings(teamIds, matches, tournament.drawOrder || []);
  const final = matches.find((match) => match.phase === "final");
  const winner = final?.finished && final.scoreA !== final.scoreB
    ? teams.get(final.scoreA > final.scoreB ? final.teamA : final.teamB)?.name : null;
  const finalists = tournament.finalists;
  const next = fixtures.find(({ teamA, teamB }) => !required.has(pair(teamA, teamB)));
  const matchLink = (a: string, b: string) => `/rodadas/${round.id}/nova-partida?a=${a}&b=${b}`;
  const teamName = (id: string) => teams.get(id)?.name || "Time";

  return <main className="mx-auto max-w-4xl space-y-5 pb-6">
    <Link href="/lobby" className="inline-flex min-h-10 items-center gap-2 text-sm font-bold text-accent"><ArrowLeft className="h-4 w-4" /> Lobby</Link>
    <header className="relative overflow-hidden rounded-3xl border border-accent/25 bg-gradient-to-br from-accent/15 via-surface to-background p-5">
      <div className="relative flex items-center gap-3">
        <span className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-accent text-background"><Trophy className="h-6 w-6" /></span>
        <div className="min-w-0"><p className="text-[10px] font-black uppercase tracking-widest text-accent">{finalists ? "Final" : "Pontos corridos"}</p>
          <h1 className="font-athletic text-2xl font-black uppercase text-foreground">Torneio</h1>
          <p className="text-xs text-muted">{round.date.split("-").reverse().join("/")} · {round.teams.length} times</p>
        </div>
      </div>
      {winner && <p className="mt-4 rounded-xl bg-accent/10 p-3 text-sm font-black text-accent">🏆 Campeão · {winner}</p>}
      {final?.finished && !winner && <p className="mt-4 rounded-xl bg-warning/10 p-3 text-sm font-bold text-warning">Final empatada · campeão pendente</p>}
    </header>

    {openMatch && <Link href={`/partidas/${openMatch.id}`} className="flex min-h-16 items-center gap-3 rounded-2xl border border-accent/40 bg-accent/10 p-4">
      <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-accent" />
      <span className="min-w-0 flex-1"><span className="block text-[10px] font-black uppercase text-accent">Partida em andamento</span><span className="block truncate text-sm font-bold">{teamName(openMatch.teamA)} {openMatch.scoreA} × {openMatch.scoreB} {teamName(openMatch.teamB)}</span></span>
      <ChevronRight className="h-5 w-5 text-accent" />
    </Link>}
    {!openMatch && canManage && !finalists && !complete && next && <Link href={matchLink(next.teamA, next.teamB)} className="flex min-h-16 items-center gap-3 rounded-2xl bg-accent p-4 text-background">
      <Football className="h-6 w-6 shrink-0" /><span className="min-w-0 flex-1"><span className="block text-[10px] font-black uppercase opacity-70">Próxima partida sugerida</span><span className="block truncate text-sm font-black">{teamName(next.teamA)} × {teamName(next.teamB)}</span></span><ChevronRight className="h-5 w-5" />
    </Link>}

    <section className="overflow-hidden rounded-2xl border border-border bg-surface">
      <div className="flex items-center justify-between gap-2 p-4"><div><h2 className="text-sm font-black uppercase">Classificação</h2><p className="mt-1 text-xs text-muted">{completed} de {fixtures.length} jogos concluídos</p></div><Trophy className="h-5 w-5 text-accent" /></div>
      <div className="overflow-x-auto"><table className="w-full text-center text-xs">
        <thead className="bg-background/40 text-muted"><tr>{["Time", "J", "V", "E", "D", "GP", "GC", "SG", "Pts"].map((label) => <th key={label} scope="col" className="px-1 py-2 first:pl-3 first:text-left">{label}</th>)}</tr></thead>
        <tbody>{standings.map((row, index) => { const team = teams.get(row.teamId); return <tr key={row.teamId} className="border-t border-border">
          <th scope="row" className="min-w-[110px] p-2 text-left"><span className="flex items-center gap-1.5"><span className="w-4 text-center text-muted">{index + 1}</span><TeamReferenceBadge position={team?.position} fallbackIndex={teamIds.indexOf(row.teamId)} color={team?.color} className="h-6 w-6 shrink-0 text-xs" /><span className="truncate">{team?.name}</span></span></th>
          {[row.games, row.wins, row.draws, row.losses, row.goalsFor, row.goalsAgainst, row.goalsFor - row.goalsAgainst, row.points].map((value, cell) => <td key={cell} className={`px-1 py-3 ${cell === 7 ? "font-black text-accent" : "text-muted"}`}>{value}</td>)}
        </tr>; })}</tbody>
      </table></div>
      {tournament.drawOrder?.length && <p className="border-t border-border p-3 text-xs text-muted">Sorteio para empate total · {tournament.drawOrder.map(teamName).join(", ")}</p>}
    </section>

    <section className="space-y-3">
      <div className="flex items-center justify-between px-1"><h2 className="flex items-center gap-2 text-sm font-black uppercase"><Users className="h-4 w-4 text-accent" /> Times formados</h2><span className="text-xs font-bold text-muted">{round.teams.length} times</span></div>
      <div role="region" aria-label="Times formados. Deslize para ver os demais." tabIndex={0} className="-mx-1 flex snap-x snap-mandatory gap-2 overflow-x-auto px-1 pb-2 focus-visible:outline-2 focus-visible:outline-accent">
        {round.teams.map((team, index) => <div key={team.id} className="w-[46%] min-w-[145px] max-w-[220px] shrink-0 snap-start">
          <TeamMiniPitch team={team} index={index} roundId={round.id} canManageIdentity={canManage && !final?.finished} allowRename />
        </div>)}
      </div>
    </section>

    {canManage && !final?.finished && <TournamentPlayerSwap roundId={round.id} teams={round.teams} />}
    {canManage && !final?.finished && <RoundAvailabilityManager roundId={round.id} entries={round.round_players} canManage />}

    {finalists && <section className="rounded-2xl border border-accent/30 bg-accent/5 p-4 space-y-3">
      <h2 className="flex items-center gap-2 text-sm font-black uppercase"><Trophy className="h-4 w-4 text-accent" /> Final</h2>
      <p className="text-sm font-bold">{teamName(finalists[0])} × {teamName(finalists[1])}</p>
      {final ? <Link href={`/partidas/${final.id}`} className="block rounded-xl bg-surface p-3 text-sm font-bold text-accent">Ver partida · {final.scoreA} × {final.scoreB}</Link>
        : canManage && !openMatch && <Link href={matchLink(finalists[0], finalists[1])} className="block rounded-xl bg-accent p-3 text-center text-sm font-black text-background">Preparar final</Link>}
    </section>}

    <details className="overflow-hidden rounded-2xl border border-border bg-surface">
      <summary className="flex cursor-pointer list-none items-center justify-between p-4"><div><h2 className="text-sm font-black uppercase">Confrontos</h2><p className="mt-1 text-xs text-muted">Todos contra todos · {completed}/{fixtures.length} · Toque para abrir</p></div><ChevronRight className="h-5 w-5 text-accent" /></summary>
      <div className="divide-y divide-border">{fixtures.map(({ teamA, teamB }) => {
        const match = required.get(pair(teamA, teamB));
        const a = teams.get(teamA); const b = teams.get(teamB);
        const score = match && (match.teamA === teamA ? `${match.scoreA} × ${match.scoreB}` : `${match.scoreB} × ${match.scoreA}`);
        return <div key={pair(teamA, teamB)} className="flex items-center gap-2 px-3 py-3">
          <div className="flex min-w-0 flex-1 items-center gap-1.5"><TeamReferenceBadge position={a?.position} fallbackIndex={teamIds.indexOf(teamA)} color={a?.color} className="h-7 w-7 shrink-0 text-xs" /><span className="truncate text-xs font-bold">{a?.name}</span></div>
          <span className="text-[10px] font-black text-muted">×</span>
          <div className="flex min-w-0 flex-1 items-center gap-1.5"><TeamReferenceBadge position={b?.position} fallbackIndex={teamIds.indexOf(teamB)} color={b?.color} className="h-7 w-7 shrink-0 text-xs" /><span className="truncate text-xs font-bold">{b?.name}</span></div>
          {match ? <Link href={`/partidas/${match.id}`} className="shrink-0 rounded-lg bg-background px-2 py-2 text-xs font-black text-accent">{match.finished ? score : "Abrir"}</Link>
            : canManage && !openMatch && !finalists ? <Link href={matchLink(teamA, teamB)} className="shrink-0 rounded-lg border border-accent/30 px-2 py-2 text-xs font-black text-accent">Preparar</Link> : <span className="shrink-0 text-xs text-muted">Pendente</span>}
        </div>;
      })}</div>
    </details>

    {complete && <section className="space-y-3 rounded-2xl border border-border bg-surface p-4">
      <h2 className="text-sm font-black uppercase">Jogos extras</h2>
      {matches.filter((match) => match.phase === "extra").map((match) => <Link key={match.id} href={`/partidas/${match.id}`} className="block rounded-xl bg-background p-3 text-sm font-bold text-accent">{teamName(match.teamA)} {match.scoreA} × {match.scoreB} {teamName(match.teamB)}</Link>)}
      {canManage && !openMatch && !finalists && <div className="grid gap-2">
        <Link href={`/rodadas/${round.id}/nova-partida`} className="rounded-xl border border-accent/35 px-4 py-3 text-center text-sm font-bold text-accent">Preparar jogo extra</Link>
        <TournamentFinalButton openFinal={openTournamentFinal.bind(null, round.id)} />
      </div>}
    </section>}
    <RoundLiveStats matches={matches} players={round.round_players.flatMap((entry) => entry.players || [])} teams={round.teams} showTeamPoints={false} />
  </main>;
}
