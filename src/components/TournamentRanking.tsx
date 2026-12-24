import Link from "next/link";
import { getCurrentAccount } from "@/lib/auth";
import { getSelectedLeague } from "@/lib/league-context";
import { calculateGoalkeeperMatchScouts } from "@/lib/goalkeeper-timeline";
import { getRound } from "@/lib/actions/rounds";
import { readTournament } from "@/lib/actions/tournaments";
import { tournamentStandings, type TournamentMatch } from "@/lib/tournament";
import { individualTournamentRanking } from "@/lib/tournament-individual";
import { PlayerAvatar } from "./PlayerAvatar";
import { TeamReferenceBadge } from "./TeamReferenceBadge";

export async function TournamentRanking({ individual = false }: { individual?: boolean }) {
  const [account, league] = await Promise.all([getCurrentAccount(), getSelectedLeague()]);
  if (!league?.isTournamentMode) return null;
  const { data: tournament, error } = await account.client.from("tournaments")
    .select("round_id, rounds!inner(league_id)").eq("rounds.league_id", league.id).maybeSingle();
  if (error) throw new Error(error.message);
  if (!tournament) return <div className="space-y-4"><h1 className="text-xl font-black">Ranking do torneio</h1><p className="text-sm text-muted">A classificação aparecerá depois que os times forem sorteados.</p><Link href="/mais/torneios" className="text-sm font-bold text-accent">Abrir torneio →</Link></div>;
  const [round, state, detail] = await Promise.all([
    getRound(tournament.round_id), readTournament(tournament.round_id),
    account.client.from("matches").select("id, status, team_a_id, team_b_id, score_a, score_b, duration_seconds, timer_accumulated_seconds, match_players(player_id, team_id, result_eligible), match_events(event_type, player_id, assist_player_id, team_id, is_own_goal, goalkeeper_a_player_id, goalkeeper_b_player_id), match_goalkeepers(player_id, team_id), match_goalkeeper_stints(player_id, team_id, entered_elapsed_seconds, left_elapsed_seconds, selected_at)")
      .eq("round_id", tournament.round_id).eq("status", "finished"),
  ]);
  if (!round || !state) return null;
  if (detail.error) throw new Error(detail.error.message);
  const teams = new Map<string, any>(round.teams.map((team: any) => [team.id, team]));
  const players = new Map<string, string>((round.round_players || []).flatMap((entry: any) => entry.players ? [[entry.player_id, entry.players.nickname || entry.players.name]] : []));
  const playerAvatars = new Map<string, string | null>((round.round_players || []).flatMap((entry: any) => entry.players ? [[entry.player_id, entry.players.avatar_url || null]] : []));
  const matches = (detail.data || []) as any[];
  const standings = tournamentStandings(round.teams.map((team: any) => team.id), matches.map((match) => ({
    teamA: match.team_a_id, teamB: match.team_b_id, scoreA: match.score_a, scoreB: match.score_b,
    phase: state.phases[match.id] as TournamentMatch["phase"], finished: true,
  })), state.drawOrder || []);
  const finalMatch = matches.find((match) => state.phases[match.id] === "final" && match.score_a !== match.score_b);
  const championId = finalMatch ? (finalMatch.score_a > finalMatch.score_b ? finalMatch.team_a_id : finalMatch.team_b_id) : null;
  const championPlayers = championId ? (teams.get(championId)?.team_players || []).map((entry: any) => entry.player_id) : [];
  const individualScores = individualTournamentRanking(matches.map((match) => ({
    status: match.status, phase: state.phases[match.id], teamA: match.team_a_id, teamB: match.team_b_id,
    scoreA: match.score_a, scoreB: match.score_b,
    players: (match.match_players || []).map((p: any) => ({ playerId: p.player_id, teamId: p.team_id, eligible: p.result_eligible !== false })),
    events: (match.match_events || []).filter((e: any) => e.event_type === "goal").map((e: any) => ({ playerId: e.player_id, assistPlayerId: e.assist_player_id, ownGoal: e.is_own_goal })),
  })), championPlayers);
  const scorers = new Map<string, number>();
  const assists = new Map<string, number>();
  const goalkeepers = new Map<string, { games: number; conceded: number; clean: number }>();
  for (const match of matches) {
    const events = (match.match_events || []).filter((event: any) => event.event_type === "goal").map((event: any) => ({
      playerId: event.player_id, assistPlayerId: event.assist_player_id, teamId: event.team_id,
      isOwnGoal: event.is_own_goal, goalkeeperAPlayerId: event.goalkeeper_a_player_id, goalkeeperBPlayerId: event.goalkeeper_b_player_id,
    }));
    for (const event of events) {
      if (event.isOwnGoal) continue;
      if (event.playerId) scorers.set(event.playerId, (scorers.get(event.playerId) || 0) + 1);
      if (event.assistPlayerId) assists.set(event.assistPlayerId, (assists.get(event.assistPlayerId) || 0) + 1);
    }
    const scouts = calculateGoalkeeperMatchScouts({
      status: match.status, teamAId: match.team_a_id, teamBId: match.team_b_id,
      scoreA: match.score_a, scoreB: match.score_b, durationSeconds: match.duration_seconds,
      officialElapsedSeconds: match.timer_accumulated_seconds,
      goalkeepers: (match.match_goalkeepers || []).map((item: any) => ({ playerId: item.player_id, teamId: item.team_id })),
      goalkeeperStints: (match.match_goalkeeper_stints || []).map((item: any) => ({ playerId: item.player_id, teamId: item.team_id, enteredElapsedSeconds: item.entered_elapsed_seconds, leftElapsedSeconds: item.left_elapsed_seconds, selectedAt: item.selected_at })),
      events,
    });
    for (const scout of scouts.values()) {
      const total = goalkeepers.get(scout.playerId) || { games: 0, conceded: 0, clean: 0 };
      total.games += scout.goalkeeperGames;
      total.conceded += scout.goalsConceded;
      total.clean += scout.cleanSheets;
      goalkeepers.set(scout.playerId, total);
    }
  }
  const leader = (values: Map<string, number>) => {
    const sorted = [...values].filter(([, value]) => value > 0).sort((a, b) => b[1] - a[1]);
    if (!sorted.length) return "Ainda sem registros";
    return `${sorted.filter(([, value]) => value === sorted[0][1]).map(([id]) => players.get(id) || "Jogador").join(", ")} · ${sorted[0][1]}`;
  };
  const keeper = [...goalkeepers].sort((a, b) => b[1].clean - a[1].clean || a[1].conceded / a[1].games - b[1].conceded / b[1].games);
  const goalkeeperLabel = keeper.length ? `${players.get(keeper[0][0]) || "Jogador"} · ${keeper[0][1].clean} jogos sem sofrer gols` : "Ainda sem registros";
  const played = standings.filter((team) => team.games > 0);
  const defensive = [...played].sort((a, b) => a.goalsAgainst / a.games - b.goalsAgainst / b.games)[0];
  const attack = [...played].sort((a, b) => b.goalsFor / b.games - a.goalsFor / a.games)[0];
  const totalGoals = matches.reduce((sum, match) => sum + match.score_a + match.score_b, 0);
  const highlights = [
    ["⚽", "Artilharia", "Quem mais balançou a rede", leader(scorers)], ["👟", "Garçom", "Quem deixou o gol pronto", leader(assists)],
    ["🧤", "Goleiro destaque", "Mãos seguras em campo", goalkeeperLabel],
    ["🛡️", "Melhor defesa", "A defesa mais difícil de furar", defensive ? `${teams.get(defensive.teamId)?.name} · ${(defensive.goalsAgainst / defensive.games).toFixed(2).replace(".", ",")} gols sofridos/jogo` : "Ainda sem jogos"],
    ["🔥", "Melhor ataque", "O ataque que mais marcou", attack ? `${teams.get(attack.teamId)?.name} · ${(attack.goalsFor / attack.games).toFixed(2).replace(".", ",")} gols/jogo` : "Ainda sem jogos"],
    ["🥅", "Gols no torneio", "Bola na rede até agora", `${totalGoals} em ${matches.length} partidas`],
  ];
  return <main className="mx-auto max-w-3xl space-y-5">
    <header className="rounded-3xl bg-gradient-to-br from-accent/15 to-surface p-5">
      <p className="text-xs font-black uppercase tracking-widest text-accent">Estatísticas</p>
      <h1 className="mt-1 font-athletic text-3xl font-black uppercase">Ranking do torneio</h1>
      <p className="mt-1 text-sm text-muted">{league.name}</p>
    </header>
    <nav aria-label="Tipo de ranking" className="grid grid-cols-2 gap-2 rounded-2xl bg-surface p-1">
      <Link href="/ranking" aria-current={!individual ? "page" : undefined} className={`rounded-xl p-3 text-center text-sm font-black ${!individual ? "bg-accent text-background" : "text-muted"}`}>Times</Link>
      <Link href="/ranking?aba=individual" aria-current={individual ? "page" : undefined} className={`rounded-xl p-3 text-center text-sm font-black ${individual ? "bg-accent text-background" : "text-muted"}`}>Individual</Link>
    </nav>
    {individual ? <section className="space-y-3">
      <p className="px-1 text-xs leading-5 text-muted">Gol +5 · Assistência +3 · Jogo sem sofrer gol +3 · Vitória +2 · Título +4 · Cada gol sofrido −1</p>
      <div className="rounded-2xl border border-accent/20 bg-gradient-to-br from-accent/15 via-surface to-background p-4">
        <div className="flex items-center gap-3"><span aria-hidden="true" className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-accent text-2xl">🏅</span><div><h2 className="font-athletic text-2xl font-black uppercase">Os destaques em campo</h2><p className="mt-0.5 text-xs text-muted">A disputa individual do torneio</p></div></div>
        <p className="mt-3 border-t border-white/10 pt-3 text-[11px] leading-relaxed text-muted">Gol +5 · Assistência +3 · Sem sofrer gol +3 · Vitória +2 · Campeão +4</p>
      </div>
      {individualScores.length ? <ol className="space-y-2">{individualScores.map((row, i) => {
        const name = players.get(row.playerId) || "Jogador";
        const top = i === 0;
        return <li key={row.playerId} className={`relative overflow-hidden rounded-2xl border p-3.5 ${top ? "border-accent/45 bg-gradient-to-br from-accent/15 via-surface to-surface" : "border-border bg-surface"}`}>
          <div className="flex min-w-0 items-center gap-3">
            <span className={`grid h-8 w-8 shrink-0 place-items-center rounded-xl text-sm font-black ${top ? "bg-accent text-background" : "bg-background text-muted"}`} aria-label={`${i + 1}º lugar`}>{top ? "👑" : i + 1}</span>
            <PlayerAvatar name={name} avatarUrl={playerAvatars.get(row.playerId)} clickable={false} className="h-11 w-11 shrink-0 overflow-hidden rounded-full border border-accent/35 bg-background text-sm font-black text-accent" imageClassName="object-cover" />
            <div className="min-w-0 flex-1"><p className="truncate text-sm font-black">{name} {row.champion && <span title="Campeão">🏆</span>}</p><p className="mt-1 text-[10px] font-bold uppercase tracking-wider text-muted">{top ? "Na liderança" : `${i + 1}º lugar`}</p></div>
            <div className="shrink-0 text-right"><p className="font-athletic text-3xl font-black leading-none text-accent">{row.points}</p><p className="mt-0.5 text-[9px] font-black uppercase text-muted">pontos</p></div>
          </div>
          <div className="mt-3 grid grid-cols-5 gap-1.5 border-t border-white/10 pt-3">{[["⚽",row.goals,"Gols"],["👟",row.assists,"Assistências"],["🛡️",row.cleanSheets,"Sem sofrer"],["🏆",row.wins,"Vitórias"],["🥅",row.goalsAgainst,"Sofridos (−1)"]].map(([icon,value,label]) => <div key={String(label)} className="min-w-0 rounded-lg bg-background/70 px-1 py-2 text-center"><span aria-hidden="true" className="text-sm">{icon}</span><span className="ml-1 text-xs font-black">{value}</span><span className="mt-1 block truncate text-[9px] font-semibold text-muted">{label}</span></div>)}</div>
        </li>;
      })}</ol> : <div className="rounded-2xl border border-dashed border-border bg-surface p-6 text-center"><span aria-hidden="true" className="text-3xl">⚽</span><p className="mt-3 text-sm font-black">O jogo ainda vai começar</p><p className="mt-1 text-xs text-muted">O ranking aparece após a primeira partida concluída.</p></div>}
    </section> : <><section className="rounded-2xl bg-surface">
      <div className="flex items-center gap-2 p-4">
        <h2 className="text-sm font-black uppercase">Classificação</h2>
        <details className="relative">
          <summary aria-label="Critérios de desempate" className="grid size-8 cursor-pointer list-none place-items-center rounded-full border border-accent/30 text-sm font-black text-accent [&::-webkit-details-marker]:hidden">i</summary>
          <div className="absolute left-0 top-full z-20 mt-2 w-48 rounded-xl bg-background p-3 text-xs shadow-xl ring-1 ring-border">
            <p className="mb-2 font-black">Critérios de desempate</p>
            <ol className="list-decimal space-y-1 pl-4 text-muted">
              <li>Saldo de gols</li><li>Confronto direto entre os empatados</li><li>Vitórias</li>
              <li>Gols marcados</li><li>Menos gols sofridos</li><li>Ordem do sorteio</li>
            </ol>
          </div>
        </details>
      </div>
      <div className="overflow-x-auto"><table className="w-full text-center text-xs">
        <thead className="bg-background/40 text-muted"><tr>{["Time", "J", "V", "E", "D", "GP", "GC", "SG", "Pts"].map((label) => <th key={label} className="p-2 first:text-left" scope="col">{label}</th>)}</tr></thead>
        <tbody>{standings.map((row, index) => { const team = teams.get(row.teamId); return <tr key={row.teamId} className="border-t border-border">
          <th scope="row" className="min-w-[120px] p-2 text-left"><span className="flex items-center gap-2"><span className="text-muted">{index + 1}</span><TeamReferenceBadge position={team?.position} fallbackIndex={index} color={team?.color} className="h-6 w-6 text-xs" />{team?.name}</span></th>
          {[row.games, row.wins, row.draws, row.losses, row.goalsFor, row.goalsAgainst, row.goalsFor - row.goalsAgainst, row.points].map((value, cell) => <td key={cell} className={`p-2 ${cell === 7 ? "font-black text-accent" : "text-muted"}`}>{value}</td>)}
        </tr>; })}</tbody>
      </table></div>
    </section>
    <section><h2 className="mb-3 px-1 text-sm font-black uppercase">Destaques dos jogos</h2>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">{highlights.map(([icon, label, subtitle, value], index) => <article key={label} className="relative min-w-0 overflow-hidden rounded-2xl border border-border bg-gradient-to-br from-surface via-surface to-accent/[.06] p-3.5 sm:p-4">
        <span aria-hidden="true" className="pointer-events-none absolute -right-2 -top-3 select-none text-5xl opacity-[.07]">{icon}</span>
        <div className={`relative grid h-10 w-10 place-items-center rounded-xl text-xl ${index % 2 ? "bg-amber-400/10" : "bg-accent/10"}`} aria-hidden="true">{icon}</div>
        <h3 className="relative mt-3 text-[10px] font-black uppercase tracking-wide text-accent">{label}</h3>
        <p className="mt-1 text-[10px] leading-snug text-muted">{subtitle}</p>
        <p className="relative mt-2 break-words text-sm font-black leading-snug [overflow-wrap:anywhere]">{value}</p>
      </article>)}</div>
      <p className="mt-3 px-1 text-xs text-muted">Destaques incluem jogos extras e final. Defesa e ataque usam os jogos da classificação. Goleiro destaque considera jogos sem sofrer gols e média sofrida.</p>
    </section>
    </> }
    <Link href={`/rodadas/${tournament.round_id}`} className="block rounded-xl border border-accent/30 p-3 text-center text-sm font-bold text-accent">Voltar ao torneio</Link>
  </main>;
}
