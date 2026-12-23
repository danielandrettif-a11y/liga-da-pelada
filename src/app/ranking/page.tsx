import { RankingHub } from "@/components/RankingHub";
import { getFantasyRanking } from "@/lib/actions/fantasy";
import { getCurrentRoundRanking, getRankingEssentialData, getRankingExperienceData } from "@/lib/actions/stats";
import { getCurrentAccount } from "@/lib/auth";
import { getSeasonTeamStandings } from "@/lib/actions/team-standings";
import { getSelectedLeague } from "@/lib/league-context";
import { TournamentRanking } from "@/components/TournamentRanking";

export const revalidate = 0;

export default async function RankingPage({ searchParams }: PageProps<"/ranking">) {
  const selectedLeague = await getSelectedLeague();
  const params = await searchParams;
  if (selectedLeague?.isTournamentMode) return <TournamentRanking individual={params.aba === "individual"} />;
  const initialMode = params.mode === "fantasy" ? "fantasy" : params.mode === "teams" ? "teams" : "ranked";
  const initialView = params.period === "latest" || params.period === "month" || params.period === "current" ? params.period : "season";
  const allowedFilters = new Set(["general", "pointsDef", "pointsAta", "goals", "assists", "wins", "winRate", "awards", "overall", "overallDef", "overallAta", "overallGol"]);
  const initialFilter = typeof params.filter === "string" && allowedFilters.has(params.filter) ? params.filter : "general";
  const needsEnrichment = initialMode === "ranked" && !initialFilter.startsWith("overall");
  // Cada aba carrega apenas o próprio conjunto de dados. Antes, a abertura do
  // ranking esperava também Cartola e times, mesmo sem exibi-los.
  const [data, fantasyRanking, account, teamStandings, currentRound] = await Promise.all([
    initialMode === "ranked"
      ? (needsEnrichment ? getRankingEssentialData() : getRankingExperienceData())
      : Promise.resolve(null),
    initialMode === "fantasy" ? getFantasyRanking() : Promise.resolve(null),
    getCurrentAccount(),
    initialMode === "teams" ? getSeasonTeamStandings() : Promise.resolve(null),
    initialMode === "ranked" ? getCurrentRoundRanking() : Promise.resolve(null),
  ]);

  return (
    <RankingHub
      data={data ? { ...data, currentRound } : null}
      fantasyRanking={fantasyRanking}
      currentPlayerId={account.profile?.player_id || null}
      initialMode={initialMode}
      initialView={initialView}
      initialFilter={initialFilter}
      teamStandings={teamStandings}
      needsEnrichment={needsEnrichment}
    />
  );
}
