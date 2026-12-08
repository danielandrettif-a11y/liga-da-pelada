import Link from "next/link";
import type { ComponentProps } from "react";
import { ArrowLeft, ChevronRight, Football, Trophy, Users } from "@/components/icons";
import { openTournamentFinal, readTournament } from "@/lib/actions/tournaments";
import { tournamentFixtures, scheduleTournamentFixtures, type TournamentMatch } from "@/lib/tournament";
import type { RoundLiveStats } from "./RoundLiveStats";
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
  const final = matches.find((match) => match.phase === "final");
  const winner = final?.finished && final.scoreA !== final.scoreB
    ? teams.get(final.scoreA > final.scoreB ? final.teamA : final.teamB)?.name : null;
  const finalists = tournament.finalists;
  const next = fixtures.find(({ teamA, teamB }) => !required.has(pair(teamA, teamB)));
  const matchLink = (a: string, b: string) => `/rodadas/${round.id}/nova-partida?a=${a}&b=${b}`;
  const teamName = (id: string) => teams.get(id)?.name || "Time";

  return <main className="mx-auto max-w-4xl space-y-5 pb-6">
    <Link href="/lobby" className="inline-flex min-h-10 items-center gap-2 text-sm font-bold text-accent"><ArrowLeft className="h-4 w-4" /> Lobby</Link>
    {finalists && <section className="relative isolate overflow-hidden rounded-3xl border border-[#e3c86a]/45 bg-[radial-gradient(ellipse_at_top,#51451c_0%,#162416_48%,#07120c_100%)] px-4 py-6 text-center shadow-[0_15px_45px_rgba(0,0,0,.35)]">
      <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-[#fff0ac] to-transparent" />
      {[false, true].map((right) => <svg key={String(right)} aria-hidden="true" viewBox="0 0 110 100" className={`pointer-events-none absolute top-16 w-20 text-[#eed98d]/20 sm:w-32 ${right ? "right-0 scale-x-[-1]" : "left-0"}`} fill="none" stroke="currentColor" strokeWidth="1.2"><path d="M5 91V18L86 7v77M5 18l22 12 59-23M27 30v58M5 91l22-3 59-4M5 38l81-11M5 57l81-10M5 75l81-9M22 16v73M43 13v73M64 10v75" /></svg>)}
      <div className="relative"><span className="mx-auto grid h-11 w-11 place-items-center rounded-2xl border border-[#f2d572]/40 bg-[#e5c65f]/15 text-[#f5d775] shadow-[0_0_24px_#e4c65e33]"><Trophy className="h-6 w-6" /></span>
        <p className="mt-3 text-[10px] font-black uppercase tracking-[.3em] text-[#e9d78f]">O grande momento</p><h2 className="font-athletic mt-1 text-4xl font-black uppercase tracking-wide text-white sm:text-5xl">Grande final</h2>
        <div className="mx-auto mt-4 grid max-w-lg grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2"><div className="min-w-0"><p className="text-[10px] font-bold uppercase tracking-wider text-[#d4c890]">1º colocado</p><p className="mt-1 break-words text-sm font-black text-white sm:text-lg">{teamName(finalists[0])}</p></div><span className="text-2xl font-black text-[#e9d78f]">×</span><div className="min-w-0"><p className="text-[10px] font-bold uppercase tracking-wider text-[#d4c890]">2º colocado</p><p className="mt-1 break-words text-sm font-black text-white sm:text-lg">{teamName(finalists[1])}</p></div></div>
        {winner && <p className="mt-4 text-sm font-black text-[#f7dc7b]">🏆 Campeão · {winner}</p>}
        {final?.finished && !winner && <p className="mt-4 text-sm font-bold text-warning">Final empatada · campeão pendente</p>}
        {(final || (canManage && !openMatch)) && <div className="tournament-final-action relative mx-auto mt-6 max-w-sm"><span aria-hidden="true" className="tournament-final-spark tournament-final-spark--left">✦</span><span aria-hidden="true" className="tournament-final-spark tournament-final-spark--right">✧</span><Link href={final ? `/partidas/${final.id}` : `/rodadas/${round.id}/final`} className="relative block rounded-xl bg-gradient-to-r from-[#b8ef00] via-accent to-[#f2e86e] px-4 py-4 text-sm font-black text-background shadow-[0_0_28px_#cdff0060] transition-transform hover:scale-[1.02]">{final ? `${final.finished ? "Ver resultado" : "Final em andamento"} · ${final.scoreA} × ${final.scoreB}` : "Preparar final"}</Link></div>}
      </div>
    </section>}
    {complete && !finalists && !openMatch && canManage && <section className="rounded-3xl border border-[#e3c86a]/40 bg-gradient-to-br from-[#302a15] via-surface to-surface p-5 shadow-lg"><p className="text-[10px] font-black uppercase tracking-[.2em] text-[#e9d78f]">Todos contra todos concluído</p><h2 className="mt-2 text-xl font-black text-white">O que vem agora?</h2><p className="mt-1 text-sm text-muted">Prepare a final com os dois primeiros ou continue com jogos extras.</p><div className="mt-4 grid gap-2 sm:grid-cols-2"><TournamentFinalButton roundId={round.id} openFinal={openTournamentFinal.bind(null, round.id)} /><Link href={`/rodadas/${round.id}/nova-partida`} className="rounded-xl border border-accent/35 px-4 py-3 text-center text-sm font-bold text-accent">Preparar jogo extra</Link></div></section>}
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

    {openMatch && openMatch.phase !== "final" && <Link href={`/partidas/${openMatch.id}`} className="flex min-h-16 items-center gap-3 rounded-2xl border border-accent/40 bg-accent/10 p-4">
      <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-accent" />
      <span className="min-w-0 flex-1"><span className="block text-[10px] font-black uppercase text-accent">Partida em andamento</span><span className="block truncate text-sm font-bold">{teamName(openMatch.teamA)} {openMatch.scoreA} × {openMatch.scoreB} {teamName(openMatch.teamB)}</span></span>
      <ChevronRight className="h-5 w-5 text-accent" />
    </Link>}
    {!openMatch && canManage && !finalists && !complete && next && <Link href={matchLink(next.teamA, next.teamB)} className="flex min-h-16 items-center gap-3 rounded-2xl bg-accent p-4 text-background">
      <Football className="h-6 w-6 shrink-0" /><span className="min-w-0 flex-1"><span className="block text-[10px] font-black uppercase opacity-70">Próxima partida sugerida</span><span className="block truncate text-sm font-black">{teamName(next.teamA)} × {teamName(next.teamB)}</span></span><ChevronRight className="h-5 w-5" />
    </Link>}

    <Link href="/ranking" className="group flex min-h-20 items-center gap-3 rounded-2xl border border-accent/25 bg-gradient-to-r from-accent/10 via-surface to-surface p-4 transition-colors hover:border-accent/60" aria-label="Ver classificação e ranking do torneio">
      <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-accent/15 text-accent"><Trophy className="h-5 w-5" /></span>
      <span className="min-w-0 flex-1"><span className="block text-sm font-black uppercase">Classificação e ranking</span><span className="mt-1 block text-xs text-muted">{completed} de {fixtures.length} jogos concluídos · Ver tabela e destaques</span></span>
      <ChevronRight className="h-5 w-5 shrink-0 text-accent transition-transform group-hover:translate-x-1" />
    </Link>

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

    <details open className="overflow-hidden rounded-2xl border border-border bg-surface">
      <summary className="flex cursor-pointer list-none items-center justify-between p-4"><div><h2 className="text-sm font-black uppercase">Confrontos</h2><p className="mt-1 text-xs text-muted">Todos contra todos · {completed}/{fixtures.length} · Placar e próximos jogos</p></div><ChevronRight className="h-5 w-5 text-accent" /></summary>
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

    {complete && matches.some((match) => match.phase === "extra") && <section className="space-y-3 rounded-2xl border border-border bg-surface p-4">
      <h2 className="text-sm font-black uppercase">Jogos extras</h2>
      {matches.filter((match) => match.phase === "extra").map((match) => <Link key={match.id} href={`/partidas/${match.id}`} className="block rounded-xl bg-background p-3 text-sm font-bold text-accent">{teamName(match.teamA)} {match.scoreA} × {match.scoreB} {teamName(match.teamB)}</Link>)}
    </section>}
  </main>;
}
