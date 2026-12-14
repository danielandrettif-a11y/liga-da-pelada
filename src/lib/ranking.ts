import type { Player } from "./types";
import type { PlayerAwardSeason } from "./awards";
import type { PlayerAchievementBelt } from "./achievement-belts";

export type RankingAwards = {
  roundMvp: number;
  topScorer: number;
  topAssister: number;
  kingOfWins: number;
};

export type OverallTrend = "rising" | "steady" | "falling";

export type RankingBestRound = {
  roundId: string;
  roundNumber: number;
  date: string;
  points: number;
  legacyPoints: number;
  positionBonus: number;
  roleWeights: Array<{ role: "DEF" | "MEI" | "ATA"; overall: number; weight: 1 | 0.5 }>;
  goals: number;
  assists: number;
  teamGoalsConceded: number;
  defensiveCleanGames: number;
  defensiveOneGoalGames: number;
  goalkeeperGames: number;
  goalkeeperGoals: number;
  goalkeeperAssists: number;
  goalkeeperGoalsConceded: number;
  goalkeeperCleanSheets: number;
  wins: number;
  draws: number;
  losses: number;
  games: number;
  pointBreakdown: Array<{
    label: string;
    count: number;
    points: number;
  }>;
  countedInTop6: boolean;
  playerProfile: "defensive" | "offensive" | null;
  profileDecisionSource: "initial" | "overall" | null;
  profileAppearanceNumber: number | null;
  profileDefOverall: number | null;
  profileAtaOverall: number | null;
};

export type RankingEntry = {
  player: Player;
  games: number;
  wins: number;
  draws: number;
  losses: number;
  goals: number;
  assists: number;
  points: number;
  legacyPoints: number;
  positionBonus: number;
  overall?: number | null;
  overallTrend?: OverallTrend | null;
  overallPositions?: { DEF: number; ALA_MEI: number; ATA: number; GOL: number } | null;
  overallPositionTrends?: Record<"DEF" | "ALA_MEI" | "ATA" | "GOL", OverallTrend> | null;
  overallGoalkeeperGames?: number;
  overallGoalkeeperRounds?: number;
  goalkeeperStats?: {
    games: number;
    goalsConceded: number;
    cleanSheets: number;
  } | null;
  speedRating?: 1 | 2 | 3 | null;
  totalRawPoints?: number;
  bestRounds?: RankingBestRound[];
  legacyBestRounds?: RankingBestRound[];
  minPointsToEnterTop6?: number | null;
  legacyMinPointsToEnterTop6?: number | null;
  winRate: number;
  awards: RankingAwards;
  awardSeasons: PlayerAwardSeason[];
  seasonPosition: number;
  positionChange: number | null;
  fitness?: { distanceKm: number; averageSpeedKmh: number; entries: number } | null;
  achievementBelts?: PlayerAchievementBelt[];
  cosmetics?: {
    frameKey: string | null;
    auraKey: string | null;
    titleName: string | null;
    bannerAssetKey: string | null;
    nameplateKey: string | null;
  } | null;
};

export type RankingExperienceData = {
  seasonLabel: string;
  general: RankingEntry[];
  monthly: {
    key: string;
    label: string;
    entries: RankingEntry[];
  } | null;
  currentRound?: {
    id: string;
    number: number;
    date: string;
    entries: RankingEntry[];
  } | null;
  latestRound: {
    id: string;
    number: number;
    date: string;
    entries: RankingEntry[];
  } | null;
};

export type RankingFilter = "general" | "pointsDef" | "pointsAta" | "legacy" | "goals" | "assists" | "wins" | "winRate" | "awards" | "overall" | "overallDef" | "overallAlaMei" | "overallAta" | "overallGol";
export type RankingView = "season" | "month" | "latest" | "current";

/** Datas de rodada podem chegar como YYYY-MM-DD ou como timestamp ISO da API. */
export function formatRankingRoundDate(value: string | null | undefined, roundNumber: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:$|T)/.exec(value || "");
  if (!match) return `Rodada ${roundNumber}`;
  const [, year, month, day] = match;
  const date = new Date(`${year}-${month}-${day}T12:00:00Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== `${year}-${month}-${day}`) {
    return `Rodada ${roundNumber}`;
  }
  return `${day}/${month}/${year}`;
}

export function roundRankingPoints(value: number) {
  return Math.round(Number(value || 0) * 100) / 100;
}

export function formatRankingPoints(value: number) {
  return roundRankingPoints(value).toLocaleString("pt-BR", { maximumFractionDigits: 2 });
}

export function sortRankingRounds<T>(rows: T[], points: (row: T) => number) {
  return [...rows].sort((a, b) => points(b) - points(a));
}

export function rankingActivePlayerIds(
  recentRoundIds: string[],
  rows: Array<{ round_id: string; player_id: string; games: number }>,
) {
  const recent = new Set(recentRoundIds.slice(0, 3));
  return new Set(rows.flatMap((row) => (
    recent.has(row.round_id) && Number(row.games || 0) > 0 ? [row.player_id] : []
  )));
}
