import type { FantasyActiveCardDTO, FantasyPackDTO } from "@/lib/actions/fantasy-cards";
import type {
  FantasyDashboardInsights,
  FantasyLiveProjection,
  FantasyMarketPlayer,
  FantasyPublicMarketHealth,
  FantasyRadarData,
} from "@/lib/actions/fantasy";
import type { FantasyChallengeType } from "@/lib/fantasy/challenges";
import type { FantasySettings } from "@/lib/fantasy/config";
import { getFantasySlotRoles, type FantasyFormation } from "@/lib/fantasy/lineup-positions";
import type { FantasyReserveRole } from "@/lib/fantasy/reserve";

export type FantasyExperienceProps = {
  round: {
    id: string;
    number: number;
    date: string;
    start_time: string | null;
    teams?: Array<{
      id: string;
      name: string;
      position?: number | null;
      color: string;
      crest_url?: string | null;
      team_players?: Array<{
        player_id: string;
        goalkeeper_order?: number | null;
        loan_order?: number | null;
        cartola_points?: number;
        players?: {
          id: string;
          name: string;
          nickname?: string | null;
          avatar_url?: string | null;
          player_profile?: string | null;
          is_goalkeeper?: boolean;
        } | null;
      }>;
    }>;
  } | null;
  fantasySeasonId: string;
  status: string;
  latestFinishedRoundPaid?: boolean;
  settings: FantasySettings;
  market: FantasyMarketPlayer[];
  budget: number;
  marketBudgetFloor?: number | null;
  budgetSupportApplied?: boolean;
  lineup: any;
  insights: FantasyDashboardInsights;
  radar?: FantasyRadarData;
  marketHealth?: FantasyPublicMarketHealth | null;
  account: { totalPoints: number; roundsPlayed: number; bestRoundPoints: number };
  isTest?: boolean;
  lastRound?: { roundId: string; userId: string; number: number; date: string; playerPoints: number; cardPoints: number; totalPoints: number; playerScores: Array<{ playerId: string; points: number }> } | null;
  challengeType?: FantasyChallengeType | null;
  activeCard?: FantasyActiveCardDTO | null;
  availablePacks?: FantasyPackDTO[];
  availablePacksCount?: number;
  inventoryCount?: number;
  liveProjection?: FantasyLiveProjection;
  playersPerTeam?: number;
  initialPackId?: string;
  initialTab?: "team" | "market";
  pitchAssetKey?: string | null;
  withdrawnPlayerId?: string;
};

export const positionLabel: Record<string, string> = {
  defensive: "Defesa",
  midfield: "Meio",
  offensive: "Ataque",
};

export function lineupPlayersFromSource(lineup: any) {
  return (lineup?.fantasy_lineup_players?.length
    ? lineup.fantasy_lineup_players
    : lineup?.fantasy_portfolio_players || []).filter((item: any) => Boolean(item?.player_id));
}

export function lineupFormationFromSlots(players: any[], playersPerTeam: number): FantasyFormation | null {
  const roles = Array(playersPerTeam).fill("");
  for (const item of players) {
    if (typeof item.slot_index === "number" && item.slot_index >= 0 && item.slot_index < playersPerTeam && typeof item.slot_role === "string") {
      roles[item.slot_index] = item.slot_role;
    }
  }
  if (!roles.some(Boolean)) return null;
  for (const candidate of ["3-2", "2-3"] as const) {
    const expected = getFantasySlotRoles(playersPerTeam, candidate);
    if (roles.every((role, index) => !role || role === expected[index])) return candidate;
  }
  return null;
}

export function lineupSignature({ ids, captain, scorer, assist, challenge, slotRoles, reservePlayerId, reserveRole }: {
  ids: Array<string | null | undefined>;
  captain: string | null | undefined;
  scorer: string | null | undefined;
  assist: string | null | undefined;
  challenge: string | null | undefined;
  slotRoles?: string[];
  reservePlayerId?: string | null;
  reserveRole?: FantasyReserveRole | null;
}) {
  return JSON.stringify({
    ids: ids.map((id) => id || null),
    captain: captain || null,
    scorer: scorer || null,
    assist: assist || null,
    challenge: challenge || null,
    slotRoles: slotRoles || null,
    reservePlayerId: reservePlayerId || null,
    reserveRole: reserveRole || null,
  });
}
