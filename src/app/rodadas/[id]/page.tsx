import Link from "next/link";
import { Suspense, type ComponentProps } from "react";
import { notFound, redirect } from "next/navigation";
import { ArrowLeft, CalendarDays } from "@/components/icons";
import { getRound } from "@/lib/actions/rounds";
import { formatDateShort, formatDuration, formatTimeRange, getMatchElapsedSeconds } from "@/lib/utils";
import { FinishRoundButton } from "@/components/FinishRoundButton";
import { getCurrentAccount } from "@/lib/auth";
import { TeamMiniPitch } from "@/components/TeamMiniPitch";
import { RoundAvailabilityManager } from "@/components/RoundAvailabilityManager";
import { TeamCrest } from "@/components/TeamCrest";
import { TeamReferenceBadge } from "@/components/TeamReferenceBadge";
import { StadiumLink } from "@/components/StadiumLink";
import { getRoundStatistics } from "@/lib/actions/stats";
import { RoundHistoryTabs } from "@/components/RoundHistoryTabs";
import { RoundAdminPlayerTools } from "@/components/RoundAdminPlayerTools";
import { getPlayers } from "@/lib/actions/players";
import { RoundTeamShuffleCard } from "@/components/RoundTeamShuffleCard";
import { getAppFeeConfig, getExpenseItems, getPaymentRecipients } from "@/lib/actions/payments";
import { DeleteMatchButton } from "@/components/DeleteMatchButton";
import { RoundLiveStats } from "@/components/RoundLiveStats";
import { getSelectedLeague } from "@/lib/league-context";
import { RoundMatchLauncher } from "@/components/RoundMatchLauncher";
import { hasCallupClosingMatch } from "@/lib/callup-lifecycle";
import { readTournament } from "@/lib/actions/tournaments";
import { TournamentDashboard } from "@/components/TournamentDashboard";

export const revalidate = 0;

async function DeferredFinishRound(props: Omit<ComponentProps<typeof FinishRoundButton>, "recipients" | "expenseItems" | "appFee">) {
  if (!props.canManage || props.status === "finished") return <FinishRoundButton {...props} />;
  const [recipients, expenseItems, appFee] = await Promise.all([getPaymentRecipients(), getExpenseItems(), getAppFeeConfig()]);
  return <FinishRoundButton {...props} recipients={recipients} expenseItems={expenseItems} appFee={appFee} />;
}

async function DeferredRoundAdminTools(props: Omit<ComponentProps<typeof RoundAdminPlayerTools>, "allPlayers">) {
  const allPlayers = await getPlayers(true);
  return <RoundAdminPlayerTools {...props} allPlayers={allPlayers} />;
}

export default async function RodadaDetalhePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ tab?: string; sort?: string }>;
}) {
  const { id } = await params;
  const query = await searchParams;
  const roundPromise = getRound(id);
  const accountPromise = getCurrentAccount();
  const selectedLeaguePromise = getSelectedLeague();

  const [round, account, roundStatistics, selectedLeague, tournament] = await Promise.all([
    roundPromise,
    accountPromise,
    roundPromise.then((currentRound) => currentRound?.status === "finished"
      ? getRoundStatistics(currentRound.id).catch((error) => {
          console.error("Falha ao carregar estatísticas da rodada:", currentRound.id, error);
          return null;
        })
      : null),
    selectedLeaguePromise,
    readTournament(id),
  ]);

  if (!round) {
    notFound();
  }
  if (round.preparation_stage === "prelist") {
    if (!account.isAdmin) notFound();
    redirect(`/admin/rodada?round=${round.id}&mount=1`);
  }
  if (tournament) return <TournamentDashboard round={round} tournament={tournament} canManage={account.isAdmin} />;

  const participants = (round.round_players || [])
    .map((entry: any) => entry.players)
    .filter(Boolean)
    .sort((a: any, b: any) => a.name.localeCompare(b.name, "pt-BR"));
  const roundElapsedSeconds = (round.matches || []).reduce((total: number, match: any) => total + getMatchElapsedSeconds(match), 0);
  const liveMatch = (round.matches || []).find((match: any) => match.status === "live") || null;
  const openCallup = round.status !== "finished" && !hasCallupClosingMatch(round.matches)
    ? (round.callups || []).find((callup: any) => ["open", "locked", "converted"].includes(callup.status))
    : null;
  const liveMatchTeamA = liveMatch
    ? (round.teams || []).find((team: any) => team.id === liveMatch.team_a_id)
    : null;
  const liveMatchTeamB = liveMatch
    ? (round.teams || []).find((team: any) => team.id === liveMatch.team_b_id)
    : null;
  const matchSetupRound = {
    id: round.id,
    league_id: round.league_id,
    number: round.number,
    target_players_per_team: round.target_players_per_team,
    formation_mode: round.formation_mode,
    arrival_order_enabled: round.arrival_order_enabled,
    round_players: (round.round_players || []).map((entry: any) => ({
      player_id: entry.player_id,
      availability_status: entry.availability_status,
      attendance_status: entry.attendance_status,
    })),
    teams: (round.teams || []).map((team: any) => ({
      id: team.id,
      name: team.name,
      position: team.position,
      color: team.color,
      crest_url: team.crest_url,
      captain_player_id: team.captain_player_id,
      fixed_goalkeeper_player_id: team.fixed_goalkeeper_player_id,
      team_players: (team.team_players || []).map((entry: any) => ({
        player_id: entry.player_id,
        goalkeeper_order: entry.goalkeeper_order,
        loan_order: entry.loan_order,
        players: entry.players ? {
          id: entry.players.id,
          name: entry.players.name,
          is_goalkeeper: entry.players.is_goalkeeper,
        } : null,
      })),
    })),
    matches: (round.matches || []).map((match: any) => ({
      id: match.id,
      team_a_id: match.team_a_id,
      team_b_id: match.team_b_id,
      match_order: match.match_order,
      started_at: match.started_at,
      created_at: match.created_at,
      match_players: (match.match_players || []).map((player: any) => ({
        player_id: player.player_id,
        team_id: player.team_id,
        original_team_id: player.original_team_id,
      })),
      match_goalkeepers: (match.match_goalkeepers || []).map((goalkeeper: any) => ({
        player_id: goalkeeper.player_id,
        team_id: goalkeeper.team_id,
        rotation_order: goalkeeper.rotation_order,
      })),
    })),
    league: { players_per_team: (round.league as any)?.players_per_team },
  };
  const overview = (
    <div className="space-y-6">
      {/* Top bar */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <Link
            href="/rodadas"
            className="w-10 h-10 rounded-full bg-surface hover:bg-surface-hover flex items-center justify-center transition-colors"
          >
            <ArrowLeft className="w-5 h-5 text-muted" />
          </Link>
          <div>
            <h1 className="text-xl font-bold text-foreground">
              {selectedLeague?.featureTier === "quick" ? "Pelada descartável" : round.round_type === "friendly" ? "Amistoso" : "Rodada"} {String(round.number).padStart(2, "0")}
            </h1>
            <p className="text-xs text-muted flex items-center gap-1 mt-0.5">
              <CalendarDays className="w-3 h-3" />
              {formatDateShort(round.date)}{round.start_time ? ` · ${round.start_time.slice(0, 5)}` : ""}
            </p>
            {round.round_type === "friendly" && <p className="mt-1 text-[9px] font-black uppercase text-warning">{selectedLeague?.featureTier === "quick" ? "Histórico privado · sem ranking" : "Estatísticas fora do Ranked"}</p>}
            {roundElapsedSeconds > 0 && <p className="mt-1 text-[10px] font-bold text-accent">Tempo total da rodada: {formatDuration(roundElapsedSeconds)}</p>}
          </div>
        </div>
      </div>

      <StadiumLink name={(round.league as any)?.stadium_name} mapUrl={(round.league as any)?.stadium_map_url} />

      {openCallup && (
        <Link href={`/convocacao?callup=${openCallup.id}`} className="flex items-center justify-between rounded-2xl border border-accent/30 bg-accent/10 px-4 py-3 text-sm font-black text-accent">
          Ver lista de convocação <span aria-hidden="true">→</span>
        </Link>
      )}

      {round.status !== "finished" && account.isAdmin && (
        <RoundMatchLauncher round={matchSetupRound} userId={account.user!.id} />
      )}

      <RoundLiveStats matches={round.matches || []} players={participants} teams={round.teams || []} />

      {/* Teams Grid */}
      <section className="space-y-4">
        <h2 className="text-xs font-bold text-muted uppercase tracking-wider px-1">
          Times Formados
        </h2>
        {liveMatch && (
          <Link
            href={`/partidas/${liveMatch.id}`}
            className="block overflow-hidden rounded-2xl border border-accent/45 bg-accent/[0.07] shadow-[0_0_28px_rgba(190,255,0,0.08)] transition-transform active:scale-[0.99]"
          >
            <div className="flex items-center justify-between gap-3 border-b border-accent/20 px-3 py-2">
              <span className="inline-flex items-center gap-1.5 text-[10px] font-black uppercase tracking-wider text-accent">
                <span className="h-2 w-2 animate-pulse rounded-full bg-accent" /> Partida ao vivo
              </span>
              <span className="text-[9px] font-bold text-muted">Abrir placar</span>
            </div>
            <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 px-3 py-2.5">
              <div className="flex min-w-0 items-center justify-end gap-1.5 text-right">
                <span className="truncate text-[10px] font-bold text-foreground">{liveMatchTeamA?.name || "Time A"}</span>
                <TeamReferenceBadge position={liveMatchTeamA?.position} fallbackIndex={0} color={liveMatchTeamA?.color} className="h-7 w-7 shrink-0 text-sm" />
              </div>
              <div className="flex items-center gap-1.5 rounded-lg border border-accent/25 bg-background/60 px-2.5 py-1.5">
                <span className="stat-number text-xl text-foreground">{liveMatch.score_a}</span>
                <span className="text-[10px] font-black text-muted">×</span>
                <span className="stat-number text-xl text-foreground">{liveMatch.score_b}</span>
              </div>
              <div className="flex min-w-0 items-center gap-1.5">
                <TeamReferenceBadge position={liveMatchTeamB?.position} fallbackIndex={1} color={liveMatchTeamB?.color} className="h-7 w-7 shrink-0 text-sm" />
                <span className="truncate text-[10px] font-bold text-foreground">{liveMatchTeamB?.name || "Time B"}</span>
              </div>
            </div>
          </Link>
        )}
        <div className="-mx-2 grid grid-cols-3 gap-1.5">
          {round.teams.map((team: any, index: number) => (
            <TeamMiniPitch
              key={team.id}
              team={team}
              index={index}
              roundId={round.id}
              canManageIdentity={account.isAdmin && round.status !== "finished"}
            />
          ))}
          {round.teams.length === 0 && (
            <div className="col-span-full p-6 text-center text-muted text-sm glass-card">
              Nenhum time formado ainda.
            </div>
          )}
        </div>

        <RoundTeamShuffleCard
          roundId={round.id}
          canManage={account.isAdmin && round.status !== "finished" && round.teams.length >= 2}
          teams={round.teams || []}
        />
      </section>

      <RoundAvailabilityManager
        roundId={round.id}
        entries={round.round_players || []}
        canManage={account.isAdmin && round.status !== "finished"}
      />

      {/* Partidas */}
      <section>
        <div className="flex items-center justify-between mb-3 px-1">
          <h2 className="text-xs font-bold text-muted uppercase tracking-wider">
            Partidas
          </h2>
        </div>
        
        <div className="space-y-3">
          {round.matches.length === 0 ? (
            <div className="glass-card p-6 text-center">
              <p className="text-sm text-muted">Ainda não há partidas cadastradas.</p>
              <p className="text-[10px] text-muted/70 mt-1">Crie uma para começar a registrar os gols!</p>
            </div>
          ) : (
            round.matches.map((match: any, index: number) => {
              const teamA = round.teams.find((t: any) => t.id === match.team_a_id);
              const teamB = round.teams.find((t: any) => t.id === match.team_b_id);
              const isFinished = match.status === "finished";
              const isLive = match.status === "live";
              const matchNumber = Number(match.match_order) > 0 ? Number(match.match_order) : index + 1;
              
              return (
                <div key={match.id} className="space-y-2">
                  {isFinished && (index === 0 || round.matches[index - 1]?.status !== "finished") && (
                    <p className="px-1 pt-2 text-[10px] font-black uppercase tracking-wider text-muted">Histórico de partidas</p>
                  )}
                <div className={`glass-card glass-card-hover overflow-hidden p-4 animate-fade-in stagger-${Math.min(index + 1, 5)} ${isLive ? "border-accent/40 shadow-[0_0_24px_rgba(190,255,0,0.06)]" : ""}`}>
                    <div className="mb-3 flex items-center justify-between border-b border-border pb-2.5">
                      <span className="text-[10px] font-black uppercase tracking-wider text-muted">
                        Partida {String(matchNumber).padStart(2, "0")}
                      </span>
                      <div className="flex items-center gap-2">
                        <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[9px] font-black uppercase tracking-wider ${isFinished ? "bg-muted/15 text-muted" : isLive ? "bg-accent/15 text-accent" : "bg-warning/15 text-warning"}`}>
                          {isLive && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent" />}
                          {isFinished ? "Finalizada" : isLive ? "Ao vivo" : "Aguardando"}
                        </span>
                        {account.isAdmin && round.status !== "finished" && <DeleteMatchButton matchId={match.id} matchNumber={index + 1} />}
                      </div>
                    </div>
                    <Link href={`/partidas/${match.id}`} className="block">
                      {formatTimeRange(match.started_at, match.finished_at) && <p className="mb-3 text-[10px] font-bold text-muted">⏱ {formatTimeRange(match.started_at, match.finished_at)} · {formatDuration(getMatchElapsedSeconds(match))}</p>}

                      <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3">
                      <div className="flex min-w-0 items-center justify-end gap-2 text-right">
                        <span className="truncate text-[10px] font-bold text-muted">{teamA?.name}</span>
                        <TeamCrest name={teamA?.name || "Time A"} crestUrl={teamA?.crest_url} color={teamA?.color} className="h-6 w-6" />
                        <TeamReferenceBadge position={teamA?.position} fallbackIndex={0} color={teamA?.color} className="h-9 w-9 text-lg" />
                      </div>

                      <div className="flex min-w-[5.75rem] items-center justify-center gap-2 rounded-xl border border-border bg-background/60 px-3 py-2">
                        <span className={`stat-number text-2xl ${isFinished && match.score_a > match.score_b ? "text-accent" : "text-foreground"}`}>{match.score_a}</span>
                        <span className="text-xs font-black text-muted">×</span>
                        <span className={`stat-number text-2xl ${isFinished && match.score_b > match.score_a ? "text-accent" : "text-foreground"}`}>{match.score_b}</span>
                      </div>

                      <div className="flex min-w-0 items-center gap-2">
                        <TeamReferenceBadge position={teamB?.position} fallbackIndex={1} color={teamB?.color} className="h-9 w-9 text-lg" />
                        <TeamCrest name={teamB?.name || "Time B"} crestUrl={teamB?.crest_url} color={teamB?.color} className="h-6 w-6" />
                        <span className="truncate text-[10px] font-bold text-muted">{teamB?.name}</span>
                      </div>
                      </div>
                    </Link>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </section>
      
      <Suspense fallback={null}>
        <DeferredFinishRound roundId={round.id} roundVersion={round.updated_at || round.created_at} status={round.status} canManage={account.isAdmin} participantCount={participants.length} quickMode={selectedLeague?.featureTier === "quick"} />
      </Suspense>

      {account.isAdmin && <Suspense fallback={null}>
        <DeferredRoundAdminTools
          roundId={round.id}
          status={round.status}
          participants={round.round_players || []}
          teams={round.teams || []}
          canReopenCallup={
            round.status === "draft" &&
            Boolean((round.callups || []).length) &&
            !(round.matches || []).some((match: any) => match.started_at || match.status === "live" || match.status === "finished")
          }
        />
      </Suspense>}
    </div>
  );

  return roundStatistics
    ? <RoundHistoryTabs
        overview={overview}
        statistics={roundStatistics}
        initialTab={query.tab === "statistics" ? "statistics" : "overview"}
        initialSort={query.sort === "assists" || query.sort === "points" || query.sort === "wins" || query.sort === "losses" || query.sort === "winRate" ? query.sort : "goals"}
      />
    : overview;
}
