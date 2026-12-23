"use server";

import { playerInMembership } from "@/lib/member-player";

import { cache } from "react";
import { createClient as createServerClient } from "../supabase/server";
import { getSelectedLeague } from "../league-context";
import { getActiveSeason, getActiveSeasonRoundIds } from "./seasons";
import { getAdminClient, getCurrentAccount } from "../auth";
import { buildRankedPointBreakdown, calculateRankedPoints } from "../ranked-scoring";
import { buildAwardSeasonsByPlayer, countAwards } from "../awards";
import type { SeasonStatus } from "../types";
import type { Player } from "../types";
import { rankingActivePlayerIds, roundRankingPoints, sortRankingRounds, type OverallTrend, type RankingEntry, type RankingExperienceData } from "../ranking";
import { getAllPlayersEquippedCosmeticsMap } from "./cosmetics";
import { normalizeBQScoringSnapshot } from "../bq-scoring";
import { isCompetitiveProfileComplete } from "../player-eligibility";
import { isParticipantScoringEligible } from "../scoring-eligibility";
import { calculateGoalkeeperMatchScouts } from "../goalkeeper-timeline";
import { parseAchievementBelts, type PlayerAchievementBelt } from "../achievement-belts";
import { logStatsQuery } from "../stats-query-diagnostics";
import {
  calculateRankingPositionBonus,
  parseRankingRoleWeights,
  rankingRoleWeightsLabel,
  resolveRankingRoleWeights,
  type RankingRoleWeight,
} from "../ranking-position-bonus";
import { getStatisticsApiSession } from "@/modules/statistics/infrastructure/statistics-api-session";

type RankingStatsRow = {
  player_id: string;
  round_id: string;
  games: number;
  wins: number;
  draws: number;
  losses: number;
  goals: number;
  assists: number;
  points: number;
  goalkeeper_games: number;
  goalkeeper_goals: number;
  goalkeeper_assists: number;
  goalkeeper_own_goals: number;
  goals_conceded: number;
  clean_sheets: number;
  own_goals: number;
  defensive_clean_games: number;
  defensive_one_goal_games: number;
  team_goals_conceded: number;
  ranking_defensive_clean_games: number;
  ranking_defensive_one_goal_games: number;
  ranking_role_weights: unknown;
  ranking_position_bonus: number;
  ranking_points: number;
  player_profile_locked: "defensive" | "midfield" | "offensive" | null;
  profile_decision_source: "initial" | "overall" | null;
  profile_appearance_number: number | null;
  profile_def_overall: number | null;
  profile_ata_overall: number | null;
  player: Player;
};

export type RoundStatisticEntry = {
  player: Player;
  games: number;
  wins: number;
  draws: number;
  losses: number;
  goals: number;
  assists: number;
  points: number;
  winRate: number;
  isBestGoalkeeper: boolean;
};

export type RoundStatistics = {
  roundId: string;
  roundType: "official" | "friendly";
  entries: RoundStatisticEntry[];
  highlights: {
    scorers: RoundStatisticEntry[];
    assisters: RoundStatisticEntry[];
    topPoints: RoundStatisticEntry[];
    goalkeepers: RoundStatisticEntry[];
  };
};

function isSelectableAthlete(player: Player | null | undefined) {
  return Boolean(player?.is_selectable && (player.member_category === "player" || player.member_category === "guest"));
}

export type PlayerCardOverall = {
  overall: number;
  trend: OverallTrend;
  positions: { DEF: number; ALA_MEI: number; ATA: number; GOL: number } | null;
  positionTrends: Record<"DEF" | "ALA_MEI" | "ATA" | "GOL", OverallTrend>;
  goalkeeperGames: number;
  goalkeeperRounds: number;
  roundsPlayed: number;
};

function overallTrend(value: unknown): OverallTrend {
  return value === "rising" || value === "falling" ? value : "steady";
}

export async function getLatestPlayerCardOverallMap(client?: any) {
  const session = await getStatisticsApiSession(client);
  if (session) {
    const league = await getSelectedLeague();
    if (!league) return new Map<string, PlayerCardOverall>();
    return new Map(Object.entries(await session.gateway.getPlayerCardOveralls(league.id)));
  }
  client ||= await createServerClient();
  const league = await getSelectedLeague();
  if (!league) return new Map<string, PlayerCardOverall>();
  const { data: members } = await client.from("league_members").select("player_id")
    .eq("league_id", league.id).eq("is_active", true);
  const memberIds = new Set((members || []).map((item: any) => item.player_id));
  const { data, error } = await client.rpc("get_latest_player_card_overalls_for_league", {
    p_league_id: league.id,
  });
  if (error) {
    console.error("Erro ao buscar OVR para as cartas:", error);
    return new Map<string, PlayerCardOverall>();
  }

  return new Map<string, PlayerCardOverall>((data || []).flatMap((row: any) => {
    const overall = Number(row.overall);
    const trend = overallTrend(row.trend);
    const values = {
      DEF: Number(row.def_overall),
      ALA_MEI: Number(row.ala_mei_overall),
      ATA: Number(row.ata_overall),
      GOL: Number(row.gol_overall),
    };
    const positions = Object.values(values).every(Number.isFinite) ? values : null;
    const positionTrends = {
      DEF: overallTrend(row.def_trend),
      ALA_MEI: overallTrend(row.ala_mei_trend),
      ATA: overallTrend(row.ata_trend),
      GOL: overallTrend(row.gol_trend),
    };
    return memberIds.has(row.player_id) && Number.isFinite(overall) ? [[row.player_id, { overall, trend, positions, positionTrends, goalkeeperGames: Number(row.goalkeeper_games || 0), goalkeeperRounds: Number(row.goalkeeper_rounds || 0), roundsPlayed: Number(row.rounds_played || 0) }] as const] : [];
  }));
}

async function getPublicSpeedRatingMap(client?: any) {
  client ||= await createServerClient();
  const league = await getSelectedLeague();
  if (!league) return new Map<string, 1 | 2 | 3>();
  const { data, error } = await client.rpc("get_public_player_speed_ratings_for_league", {
    p_league_id: league.id,
  });
  if (error) {
    console.error("Erro ao buscar estrelas de velocidade para as cartas:", error);
    return new Map<string, 1 | 2 | 3>();
  }
  return new Map<string, 1 | 2 | 3>((data || []).flatMap((row: any) => (
    [1, 2, 3].includes(Number(row.speed_rating))
      ? [[row.player_id, Number(row.speed_rating) as 1 | 2 | 3] as const]
      : []
  )));
}

async function getAchievementBeltsByPlayer(client: any, leagueId: string) {
  const { data, error } = await client.rpc("get_league_achievement_belt_holders", {
    p_league_id: leagueId,
  });
  if (error) {
    if (error.code !== "PGRST202" && error.code !== "42883") {
      console.error("Erro ao buscar cinturões do ranking:", error);
    }
    return new Map<string, PlayerAchievementBelt[]>();
  }
  return new Map<string, PlayerAchievementBelt[]>((data || []).map((row: any) => [
    String(row.player_id),
    parseAchievementBelts(row.belts),
  ]));
}

function sortRankingEntries<T extends Pick<RankingEntry, "points" | "wins" | "goals" | "assists">>(entries: T[]) {
  return [...entries].sort((a, b) => {
    if (b.points !== a.points) return b.points - a.points;
    if (b.wins !== a.wins) return b.wins - a.wins;
    if (b.goals !== a.goals) return b.goals - a.goals;
    return b.assists - a.assists;
  });
}

function aggregateRankingRows(
  rows: RankingStatsRow[],
  roundsMap?: Map<string, { id: string; number: number; date: string; scoringSnapshot?: Record<string, unknown> | null }>,
  maxBestRounds: number = 6,
) {
  const playerRowsMap = new Map<string, RankingStatsRow[]>();
  for (const row of rows) {
    // A rodada guarda uma linha zerada para todos os convocados, inclusive
    // quem acabou não entrando em campo. Essa linha é útil na consolidação,
    // mas não é uma partida e jamais deve aparecer entre as melhores atuações.
    if (Number(row.games || 0) <= 0) continue;
    const list = playerRowsMap.get(row.player_id) || [];
    list.push(row);
    playerRowsMap.set(row.player_id, list);
  }

  const entries: Omit<RankingEntry, "awards" | "awardSeasons" | "seasonPosition" | "positionChange">[] = [];

  for (const [, playerRows] of playerRowsMap.entries()) {
    if (!playerRows.length) continue;
    const first = playerRows[0];

    const officialRows = sortRankingRounds(playerRows, (row) => roundRankingPoints(Number(row.ranking_points ?? row.points)));
    const legacyRows = sortRankingRounds(playerRows, (row) => row.points);

    let totalRawPoints = 0;
    let games = 0;
    let wins = 0;
    let draws = 0;
    let losses = 0;
    let goals = 0;
    let assists = 0;
    let goalkeeperGames = 0;
    let goalsConceded = 0;
    let cleanSheets = 0;

    for (const r of playerRows) {
      totalRawPoints += r.points;
      games += r.games;
      wins += r.wins;
      draws += r.draws;
      losses += r.losses;
      goals += r.goals;
      assists += r.assists;
      goalkeeperGames += r.goalkeeper_games;
      goalsConceded += r.goals_conceded;
      cleanSheets += r.clean_sheets;
    }

    const mapRound = (r: RankingStatsRow, countedInTop6: boolean, legacy = false) => {
      const roundInfo = roundsMap?.get(r.round_id);
      const playerProfile: "defensive" | "offensive" | null =
        r.player_profile_locked === "defensive"
          ? "defensive"
          : r.player_profile_locked === "offensive"
            ? "offensive"
            : null;
      // Cada rodada guarda sua própria regra, garantindo que o detalhamento use o mesmo snapshot do fechamento.
      const scoringSnapshot = normalizeBQScoringSnapshot(roundInfo?.scoringSnapshot);
      const pointBreakdown = buildRankedPointBreakdown({
        goals: r.goals,
        assists: r.assists,
        wins: r.wins,
        draws: r.draws,
        losses: r.losses,
        goalkeeperAppearances: r.goalkeeper_games,
        goalkeeperGoalsConceded: r.goals_conceded,
        goalkeeperGoals: r.goalkeeper_goals,
        goalkeeperAssists: r.goalkeeper_assists,
        goalkeeperOwnGoals: r.goalkeeper_own_goals,
        goalkeeperCleanSheets: r.clean_sheets,
        teamGoalsConceded: r.team_goals_conceded,
        defensiveCleanGames: r.ranking_defensive_clean_games,
        defensiveOneGoalGames: r.ranking_defensive_one_goal_games,
        lineRole: r.player_profile_locked === "defensive" ? "DEF" : "ATA",
        ownGoals: r.own_goals,
      }, scoringSnapshot);
      const roleWeights = parseRankingRoleWeights(r.ranking_role_weights);
      const positionBonus = roundRankingPoints(Number(r.ranking_position_bonus || 0));
      if (!legacy && positionBonus !== 0) {
        pointBreakdown.push({
          label: `Bônus posicional · ${rankingRoleWeightsLabel(roleWeights)}`,
          count: 1,
          points: positionBonus,
        });
      }
      return {
        roundId: r.round_id,
        roundNumber: roundInfo?.number ?? 0,
        date: roundInfo?.date ?? "",
        points: roundRankingPoints(legacy ? r.points : Number(r.ranking_points ?? r.points)),
        legacyPoints: roundRankingPoints(r.points),
        positionBonus,
        roleWeights,
        goals: r.goals,
        assists: r.assists,
        teamGoalsConceded: r.team_goals_conceded,
        defensiveCleanGames: r.ranking_defensive_clean_games,
        defensiveOneGoalGames: r.ranking_defensive_one_goal_games,
        goalkeeperGames: r.goalkeeper_games,
        goalkeeperGoals: r.goalkeeper_goals,
        goalkeeperAssists: r.goalkeeper_assists,
        goalkeeperGoalsConceded: r.goals_conceded,
        goalkeeperCleanSheets: r.clean_sheets,
        wins: r.wins,
        draws: r.draws,
        losses: r.losses,
        games: r.games,
        pointBreakdown,
        countedInTop6,
        playerProfile,
        profileDecisionSource: r.profile_decision_source,
        profileAppearanceNumber: r.profile_appearance_number,
        profileDefOverall: r.profile_def_overall !== null && Number.isFinite(Number(r.profile_def_overall)) ? Number(r.profile_def_overall) : null,
        profileAtaOverall: r.profile_ata_overall !== null && Number.isFinite(Number(r.profile_ata_overall)) ? Number(r.profile_ata_overall) : null,
      };
    };

    const bestRounds = officialRows.map((row, index) => mapRound(row, index < maxBestRounds));
    const legacyBestRounds = legacyRows.map((row, index) => mapRound(row, index < maxBestRounds, true));

    const top6Points = roundRankingPoints(bestRounds
      .filter((r) => r.countedInTop6)
      .reduce((sum, r) => sum + r.points, 0));

    const minPointsToEnterTop6 = bestRounds.length >= maxBestRounds
      ? bestRounds[maxBestRounds - 1].points
      : null;
    const legacyMinPointsToEnterTop6 = legacyBestRounds.length >= maxBestRounds
      ? legacyBestRounds[maxBestRounds - 1].points
      : null;
    const legacyPoints = roundRankingPoints(legacyBestRounds
      .filter((r) => r.countedInTop6)
      .reduce((sum, r) => sum + r.points, 0));
    const positionBonus = roundRankingPoints(bestRounds
      .filter((r) => r.countedInTop6)
      .reduce((sum, r) => sum + r.positionBonus, 0));

    const winRate = games === 0 ? 0 : Math.round(((wins * 3 + draws) / (games * 3)) * 100);

    entries.push({
      player: first.player,
      games,
      wins,
      draws,
      losses,
      goals,
      assists,
      goalkeeperStats: goalkeeperGames > 0 ? { games: goalkeeperGames, goalsConceded, cleanSheets } : null,
      points: top6Points,
      legacyPoints,
      positionBonus,
      totalRawPoints: roundRankingPoints(totalRawPoints),
      bestRounds,
      legacyBestRounds,
      minPointsToEnterTop6,
      legacyMinPointsToEnterTop6,
      winRate,
    });
  }

  return sortRankingEntries(entries);
}

export async function calculateRoundStats(roundId: string) {
  const session = await getStatisticsApiSession();
  if (session) {
    const league = await getSelectedLeague();
    if (!league) return { success: false, error: "Selecione uma pelada no lobby." };
    try {
      return await session.gateway.calculateRoundStats(league.id, roundId);
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : "Erro ao recalcular estatísticas." };
    }
  }
  try {
    const client = await getAdminClient();
    if (!client) return { success: false, error: "Somente administradores podem recalcular estatisticas." };
    const selectedLeague = await getSelectedLeague();
    if (!selectedLeague) return { success: false, error: "Selecione uma pelada no lobby." };

    // 1. Buscar a rodada e todas as partidas finalizadas com colunas explícitas
    const { data: round, error } = await client
      .from("rounds")
      .select(`
        id,
        league_id,
        date,
        number,
        created_at,
        status,
        round_type,
        suppress_goalkeeper_rewards,
        scoring_version,
        scoring_snapshot,
        best_goalkeeper_player_id,
        matches (
          id,
          status,
          team_a_id,
          team_b_id,
          score_a,
          score_b,
          duration_seconds,
          timer_accumulated_seconds,
          eligibility_elapsed_offset_seconds,
          match_events (
            id,
            event_type,
            player_id,
            assist_player_id,
            team_id,
            goalkeeper_a_player_id,
            goalkeeper_b_player_id,
            is_own_goal
          ),
          match_players (
            player_id,
            team_id,
            result_eligible,
            scoring_eligible
          ),
          match_goalkeepers (
            player_id,
            team_id
          ),
          match_goalkeeper_stints (
            player_id,
            team_id,
            entered_elapsed_seconds,
            left_elapsed_seconds,
            selected_at
          )
        ),
        round_players (
          player_id,
          player_profile_locked,
          profile_decision_source,
          profile_appearance_number,
          profile_def_overall,
          profile_ata_overall
        )
      `)
      .eq("id", roundId)
      .eq("league_id", selectedLeague.id)
      .single();

    if (error || !round) throw new Error("Erro ao buscar rodada para estatísticas");
    const countsForRanking = round.round_type !== "friendly";
    const suppressGoalkeeperRewards = Boolean(round.suppress_goalkeeper_rewards);
    const scoringSnapshot = normalizeBQScoringSnapshot(round.scoring_snapshot as Record<string, unknown> | null);
    const columnCActive = Number(scoringSnapshot.version || 0) >= 11;
    const roundPlayerIds = (round.round_players || []).map((item: any) => item.player_id);
    const { data: roundPlayerMemberships, error: profileError } = roundPlayerIds.length
      ? await client.from("league_members")
        .select("player_id, member_category, is_selectable, player_profile, overall_traits, players!inner(id, name, avatar_url, member_category, is_selectable)")
        .eq("league_id", selectedLeague.id).eq("is_active", true).in("player_id", roundPlayerIds)
      : { data: [], error: null };
    if (profileError) throw new Error(`Erro ao buscar posições dos atletas: ${profileError.message}`);
    const roundPlayerProfiles = (roundPlayerMemberships || []).map((membership: any) => {
      const player = playerInMembership(membership);
      const traits = Array.isArray(membership.overall_traits) ? membership.overall_traits : [];
      return {
        ...player,
        player_profile: membership.player_profile,
        overall_traits: traits,
        is_competitive_profile_complete: player?.member_category === "player"
          && player?.is_selectable === true
          && Boolean(String(player?.name || "").trim())
          && Boolean(String(player?.avatar_url || "").trim())
          && ["defensive", "offensive"].includes(membership.player_profile)
          && traits.length >= 1 && traits.length <= 2,
      };
    });
    const currentProfileByPlayerId = new Map((roundPlayerProfiles || []).map((player: any) => [player.id, player.player_profile]));
    const roundPlayerById = new Map((round.round_players || []).map((item: any) => [item.player_id, item]));
    const profileByPlayerId = new Map(roundPlayerIds.map((playerId: string) => {
      const locked = roundPlayerById.get(playerId) as any;
      return [playerId, locked?.player_profile_locked || currentProfileByPlayerId.get(playerId)];
    }));
    const playerById = new Map((roundPlayerProfiles || []).map((player: any) => [player.id, player]));
    const [{ data: frozenRankingRows, error: frozenRankingError }, { data: playedRankingRows, error: playedRankingError }, overallByPlayer] = await Promise.all([
      !columnCActive && roundPlayerIds.length
        ? client.from("player_round_stats").select("player_id, ranking_role_weights").eq("round_id", roundId).in("player_id", roundPlayerIds)
        : Promise.resolve({ data: [], error: null }),
      !columnCActive && roundPlayerIds.length
        ? client.from("player_round_stats")
          .select("player_id, games, round:round_id(id, date, created_at, round_type, status)")
          .eq("league_id", round.league_id).in("player_id", roundPlayerIds).gt("games", 0)
        : Promise.resolve({ data: [], error: null }),
      columnCActive ? Promise.resolve(new Map<string, PlayerCardOverall>()) : getLatestPlayerCardOverallMap(client),
    ]);
    if (frozenRankingError) throw new Error(`Erro ao buscar posições congeladas do ranking: ${frozenRankingError.message}`);
    if (playedRankingError) throw new Error(`Erro ao buscar histórico do ranking: ${playedRankingError.message}`);
    const frozenRankingWeights = new Map((frozenRankingRows || []).map((row: any) => [row.player_id, parseRankingRoleWeights(row.ranking_role_weights)]));
    const currentRoundOrder = `${round.date}|${round.created_at}|${round.id}`;
    const playersWithPriorOfficialRound = new Set((playedRankingRows || []).flatMap((row: any) => {
      const previousRound = Array.isArray(row.round) ? row.round[0] : row.round;
      if (!previousRound || previousRound.id === roundId || previousRound.round_type !== "official" || previousRound.status !== "finished") return [];
      return `${previousRound.date}|${previousRound.created_at}|${previousRound.id}` < currentRoundOrder ? [row.player_id] : [];
    }));

    // Correções administrativas são persistentes e reaplicadas a cada consolidação.
    // Isso permite zerar apenas um jogador sem apagar gols/assistências dos demais.
    const { data: voidedRows, error: voidedError } = await client
      .from("player_round_stat_overrides")
      .select("player_id")
      .eq("round_id", roundId)
      .eq("override_type", "zero_points");
    if (voidedError && !/relation .* does not exist/i.test(voidedError.message)) {
      throw new Error(`Erro ao buscar correções de pontuação: ${voidedError.message}`);
    }
    const voidedPlayerIds = new Set((voidedRows || []).map((row: any) => row.player_id));

    const finishedMatches = round.matches.filter((m: any) => m.status === "finished");
    
    // Objeto temporário para acumular os stats de cada player_id
    const statsMap: Record<string, any> = {};

    // 2. Inicializar todos os inscritos, inclusive machucados e emprestados.
    for (const roundPlayer of round.round_players || []) {
      if (!statsMap[roundPlayer.player_id]) {
        statsMap[roundPlayer.player_id] = {
          player_id: roundPlayer.player_id,
          round_id: roundId,
          league_id: round.league_id,
          games: 0,
          wins: 0,
          draws: 0,
          losses: 0,
          goals: 0,
          assists: 0,
          goalkeeper_games: 0,
          goalkeeper_goals: 0,
          goalkeeper_assists: 0,
          goalkeeper_own_goals: 0,
          goalkeeper_wins: 0,
          goalkeeper_draws: 0,
          goalkeeper_losses: 0,
          clean_sheets: 0,
          goals_conceded: 0,
          defensive_clean_games: 0,
          defensive_one_goal_games: 0,
          ranking_defensive_clean_games: 0,
          ranking_defensive_one_goal_games: 0,
          own_goals: 0,
          team_goals_conceded: 0,
          player_profile_locked: roundPlayer.player_profile_locked || profileByPlayerId.get(roundPlayer.player_id) || null,
          profile_decision_source: roundPlayer.profile_decision_source || null,
          profile_appearance_number: roundPlayer.profile_appearance_number || null,
          profile_def_overall: roundPlayer.profile_def_overall || null,
          profile_ata_overall: roundPlayer.profile_ata_overall || null,
          points: 0,
        };
      }
    }

    // 3. Processar cada partida finalizada
    for (const match of finishedMatches) {
      const isDraw = match.score_a === match.score_b;
      const winnerId = isDraw ? null : (match.score_a > match.score_b ? match.team_a_id : match.team_b_id);

      const goalkeeperScouts = calculateGoalkeeperMatchScouts({
        status: match.status,
        teamAId: match.team_a_id,
        teamBId: match.team_b_id,
        scoreA: Number(match.score_a || 0),
        scoreB: Number(match.score_b || 0),
        officialElapsedSeconds: Number(match.timer_accumulated_seconds || 0)
          + Number(match.eligibility_elapsed_offset_seconds || 0),
        durationSeconds: Number(match.duration_seconds || 0),
        goalkeepers: (match.match_goalkeepers || []).map((item: any) => ({ playerId: item.player_id, teamId: item.team_id })),
        goalkeeperStints: (match.match_goalkeeper_stints || []).map((item: any) => ({
          playerId: item.player_id,
          teamId: item.team_id,
          enteredElapsedSeconds: Number(item.entered_elapsed_seconds || 0),
          leftElapsedSeconds: item.left_elapsed_seconds,
          selectedAt: item.selected_at,
        })),
        events: (match.match_events || [])
          .filter((item: any) => item.event_type === "goal")
          .map((item: any) => ({
            playerId: item.player_id,
            assistPlayerId: item.assist_player_id,
            teamId: item.team_id,
            isOwnGoal: Boolean(item.is_own_goal),
            goalkeeperAPlayerId: item.goalkeeper_a_player_id,
            goalkeeperBPlayerId: item.goalkeeper_b_player_id,
          })),
      });
      const goalkeeperIds = new Set(goalkeeperScouts.keys());
      const scoringEligiblePlayerIds = new Set(
        (match.match_players || [])
          .filter((participant: any) => isParticipantScoringEligible(round.number, participant.scoring_eligible))
          .map((participant: any) => participant.player_id),
      );
      // Resultado vale somente para participantes marcados como elegiveis.
      const processTeamMatch = (teamId: string, result: 'win' | 'draw' | 'loss') => {
        const teamGoalsConceded = teamId === match.team_a_id ? match.score_b : match.score_a;
        const participants = (match.match_players || []).filter(
          (participant: any) => participant.team_id === teamId
            && participant.result_eligible
            && isParticipantScoringEligible(round.number, participant.scoring_eligible)
            && !voidedPlayerIds.has(participant.player_id),
        );
        for (const participant of participants) {
          const s = statsMap[participant.player_id];
          if (!s) continue;
          s.games += 1;
          s.team_goals_conceded += teamGoalsConceded;
          // Mantém os scouts defensivos brutos exclusivamente para o motor do
          // Cartola. Eles não entram no cálculo da Ranked.
          const profile = profileByPlayerId.get(participant.player_id);
          // Na V7 o scout bruto é guardado para todo jogador de linha. Quem
          // pode convertê-lo em bônus continua sendo decidido pela posição
          // travada na escalação, não pela tag que o perfil tiver depois.
          const receivesLineDefenseScout = profile === "defensive"
            || Number(round.scoring_version || 5) >= 7;
          if (!goalkeeperIds.has(participant.player_id)) {
            if (teamGoalsConceded === 0) {
              s.ranking_defensive_clean_games += 1;
            } else if (teamGoalsConceded === 1) {
              s.ranking_defensive_one_goal_games += 1;
            }
          }
          if (receivesLineDefenseScout && !goalkeeperIds.has(participant.player_id)) {
            if (teamGoalsConceded === 0) {
              s.defensive_clean_games += 1;
            } else if (teamGoalsConceded === 1) {
              s.defensive_one_goal_games += 1;
            }
          }
          if (result === 'win') s.wins += 1;
          if (result === 'draw') s.draws += 1;
          if (result === 'loss') s.losses += 1;
        }
      };

      processTeamMatch(match.team_a_id, isDraw ? 'draw' : (winnerId === match.team_a_id ? 'win' : 'loss'));
      processTeamMatch(match.team_b_id, isDraw ? 'draw' : (winnerId === match.team_b_id ? 'win' : 'loss'));

      for (const goalkeeper of goalkeeperScouts.values()) {
        if (voidedPlayerIds.has(goalkeeper.playerId) || !scoringEligiblePlayerIds.has(goalkeeper.playerId)) continue;
        const s = statsMap[goalkeeper.playerId];
        if (!s) continue;
        s.goalkeeper_games += goalkeeper.goalkeeperGames;
        s.goals_conceded += goalkeeper.goalsConceded;
        s.clean_sheets += goalkeeper.cleanSheets;
        s.goalkeeper_wins += goalkeeper.goalkeeperWins;
        s.goalkeeper_draws += goalkeeper.goalkeeperDraws;
        s.goalkeeper_losses += goalkeeper.goalkeeperLosses;
        s.goalkeeper_goals += goalkeeper.goalkeeperGoals;
        s.goalkeeper_assists += goalkeeper.goalkeeperAssists;
        s.goalkeeper_own_goals += goalkeeper.goalkeeperOwnGoals;
      }

      // Processar eventos (gols e assistências)
      for (const ev of match.match_events) {
        if (ev.event_type === 'goal') {
          if (ev.is_own_goal) {
            const offender = statsMap[ev.player_id];
            if (offender && scoringEligiblePlayerIds.has(ev.player_id) && !voidedPlayerIds.has(ev.player_id)) {
              offender.own_goals += 1;
            }
            continue;
          }
          // Gols
          const scorer = statsMap[ev.player_id];
          if (scorer && scoringEligiblePlayerIds.has(ev.player_id) && !voidedPlayerIds.has(ev.player_id)) {
            scorer.goals += 1;
          }
          // Assistências
          if (ev.assist_player_id) {
            const assister = statsMap[ev.assist_player_id];
            if (assister && scoringEligiblePlayerIds.has(ev.assist_player_id) && !voidedPlayerIds.has(ev.assist_player_id)) {
              assister.assists += 1;
            }
          }
        }
      }
    }

    // 4. Salvar tudo (Upsert)
    const statsArray = Object.values(statsMap).map((stats: any) => {
      const frozen = frozenRankingWeights.get(stats.player_id) || [];
      const overallPositions = overallByPlayer.get(stats.player_id)?.positions;
      const player = playerById.get(stats.player_id);
      const primaryTrait = Array.isArray(player?.overall_traits) ? player.overall_traits[0] : null;
      const suppressGoalkeeperRewardsForScoring = suppressGoalkeeperRewards;
      const lineRole = stats.player_profile_locked === "defensive" ? "DEF" : "ATA";
      const fallbackRole = primaryTrait === "defensive" ? "DEF" : primaryTrait === "midfield" ? "MEI" : "ATA";
      const roleWeights: RankingRoleWeight[] = !countsForRanking || stats.games <= 0 || !player?.is_competitive_profile_complete
        ? []
        : columnCActive
          ? [{ role: lineRole, overall: 0, weight: 1 }]
        : frozen.length
          ? frozen
          : overallPositions
            ? resolveRankingRoleWeights(
              { DEF: overallPositions.DEF, ALA_MEI: overallPositions.ALA_MEI, ATA: overallPositions.ATA },
              primaryTrait,
              !playersWithPriorOfficialRound.has(stats.player_id),
            )
            : [{ role: fallbackRole, overall: 0, weight: 1 }];
      const rankingPositionBonus = columnCActive ? 0 : calculateRankingPositionBonus({
        roleWeights,
        goals: stats.goals,
        assists: stats.assists,
        draws: stats.draws,
        defensiveCleanGames: stats.ranking_defensive_clean_games,
        defensiveOneGoalGames: stats.ranking_defensive_one_goal_games,
        goalkeeperGames: stats.goalkeeper_games,
        cleanSheets: stats.clean_sheets,
        suppressGoalkeeperRewards: suppressGoalkeeperRewardsForScoring,
      });
      return {
        ...stats,
        ranking_role_weights: roleWeights,
        ranking_position_bonus: rankingPositionBonus,
        points: countsForRanking ? calculateRankedPoints({
        wins: stats.wins,
        goals: stats.goals,
        assists: stats.assists,
        draws: stats.draws,
        losses: stats.losses,
        ownGoals: stats.own_goals,
        goalkeeperAppearances: stats.goalkeeper_games,
        goalkeeperGoalsConceded: stats.goals_conceded,
        goalkeeperGoals: stats.goalkeeper_goals,
        goalkeeperAssists: stats.goalkeeper_assists,
        goalkeeperOwnGoals: stats.goalkeeper_own_goals,
        goalkeeperCleanSheets: stats.clean_sheets,
        teamGoalsConceded: stats.team_goals_conceded,
        defensiveCleanGames: stats.ranking_defensive_clean_games,
        defensiveOneGoalGames: stats.ranking_defensive_one_goal_games,
        lineRole,
        }, scoringSnapshot, { suppressGoalkeeperRewards: suppressGoalkeeperRewardsForScoring }) : 0,
      };
    });
    if (statsArray.length > 0) {
      const { error: upsertError } = await client
        .from("player_round_stats")
        .upsert(statsArray, { onConflict: "player_id, round_id" });
        
      if (upsertError) throw new Error(upsertError.message);
    }

    // Uma correção feita depois do fechamento precisa atualizar também os
    // atletas escalados, o capitão, o ranking do Cartola e os agregados da
    // temporada. Antes, só player_round_stats mudava e o campo ficava preso
    // ao valor antigo.
    if (round.status === "finished" && round.round_type === "official") {
      const { error: reconcileError } = await client.rpc("reconcile_fantasy_round_totals", {
        p_round_id: roundId,
      });
      if (reconcileError) {
        const migrationPending = /reconcile_fantasy_round_totals|schema cache|function .* does not exist/i.test(
          reconcileError.message,
        );
        if (migrationPending) {
          console.warn("Migration 217 pendente; totais do Cartola ainda não foram reconciliados.");
        } else {
          throw new Error(`Erro ao reconciliar os totais do Cartola: ${reconcileError.message}`);
        }
      }
    }

    return { success: true };

  } catch (err: any) {
    console.error("Erro calcular estatísticas:", err);
    return { success: false, error: err.message };
  }
}

export async function suppressRoundGoalkeeperPoints(roundId: string) {
  try {
    const client = await getAdminClient();
    if (!client) return { success: false, error: "Somente administradores podem corrigir a pontuação." };
    const league = await getSelectedLeague();
    if (!league || league.role !== "admin") return { success: false, error: "Rodada fora da pelada selecionada." };

    const { data: round, error: roundError } = await client.from("rounds")
      .select("id, status, round_type")
      .eq("id", roundId).eq("league_id", league.id).maybeSingle();
    if (roundError || !round) return { success: false, error: "Rodada não encontrada." };
    if (round.status !== "finished" || round.round_type !== "official") {
      return { success: false, error: "A correção só pode ser aplicada a uma rodada oficial encerrada." };
    }

    const { error: updateError } = await client.from("rounds")
      .update({ suppress_goalkeeper_rewards: true })
      .eq("id", roundId).eq("league_id", league.id);
    if (updateError) throw new Error(updateError.message);

    const { data: fantasyRound, error: fantasyRoundError } = await client.from("fantasy_rounds")
      .select("id, settings_snapshot").eq("round_id", roundId).maybeSingle();
    if (fantasyRoundError) throw new Error(fantasyRoundError.message);
    if (fantasyRound) {
      const snapshot = (fantasyRound.settings_snapshot || {}) as Record<string, unknown>;
      const { error: fantasyUpdateError } = await client.from("fantasy_rounds").update({
        settings_snapshot: {
          ...snapshot,
          goalkeeper_appearance_points: 0,
          goal_conceded_points: 0,
          goalkeeper_slot_appearance_points: 0,
          goalkeeper_slot_goal_conceded_points: 0,
          goalkeeper_slot_clean_sheet_points: 0,
          goalkeeper_slot_one_goal_points: 0,
        },
      }).eq("id", fantasyRound.id);
      if (fantasyUpdateError) throw new Error(fantasyUpdateError.message);
    }

    const recalculation = await calculateRoundStats(roundId);
    if (!recalculation.success) {
      return {
        success: false,
        error: `A regra foi salva, mas o reprocessamento falhou: ${recalculation.error || "tente novamente"}.`,
      };
    }
    return { success: true };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : "Não foi possível corrigir a pontuação de goleiro." };
  }
}

export async function getRanking() {
  const session = await getStatisticsApiSession();
  if (session) {
    const league = await getSelectedLeague();
    if (league) {
      return session.gateway.getRanking(league.id);
    }
  }
  // Todas as superfícies de ranking usam o mesmo read model (atividade,
  // elegibilidade e seis melhores rodadas), evitando totais divergentes.
  return (await getRankingExperienceData()).general;
}

export async function getRoundStatistics(roundId: string): Promise<RoundStatistics | null> {
  const league = await getSelectedLeague();
  if (!league) return null;
  const session = await getStatisticsApiSession();
  if (session) return session.gateway.getRoundStatistics(league.id, roundId);
  const supabase = await createServerClient();
  const [{ data: round, error: roundError }, { data: rows, error: statsError }] = await Promise.all([
    supabase
      .from("rounds")
      .select("id, status, round_type, league_id")
      .eq("id", roundId)
      .maybeSingle(),
    supabase
      .from("player_round_stats")
      .select("games, wins, draws, losses, goals, assists, points, ranking_points, player:player_id(*)")
      .eq("round_id", roundId),
  ]);

  if (roundError || statsError || !round || round.league_id !== league.id || round.status !== "finished") {
    if (roundError || statsError) console.error("Erro ao buscar estatísticas da rodada:", roundError || statsError);
    return null;
  }

  const entries = (rows || []).flatMap((raw: any) => {
    const player = Array.isArray(raw.player) ? raw.player[0] : raw.player;
    if (!player) return [];
    const games = Number(raw.games || 0);
    // Convocados que não participaram recebem uma linha 0 no fechamento da
    // rodada. Ela não representa presença, portanto não vai para o histórico.
    if (games <= 0) return [];
    const wins = Number(raw.wins || 0);
    const draws = Number(raw.draws || 0);
    return [{
      player: player as Player,
      games,
      wins,
      draws,
      losses: Number(raw.losses || 0),
      goals: Number(raw.goals || 0),
      assists: Number(raw.assists || 0),
      points: Number(raw.ranking_points ?? raw.points ?? 0),
      winRate: games > 0 ? Math.round(((wins * 3 + draws) / (games * 3)) * 100) : 0,
      isBestGoalkeeper: false,
    } satisfies RoundStatisticEntry];
  }).sort((a, b) => b.goals - a.goals || b.assists - a.assists || b.points - a.points || a.player.name.localeCompare(b.player.name, "pt-BR"));

  const leaders = (key: "goals" | "assists" | "points", requirePositive = true) => {
    const maximum = Math.max(0, ...entries.map((entry) => entry[key]));
    if (requirePositive && maximum <= 0) return [];
    return entries.filter((entry) => entry[key] === maximum);
  };

  return {
    roundId,
    roundType: round.round_type === "friendly" ? "friendly" : "official",
    entries,
    highlights: {
      scorers: leaders("goals"),
      assisters: leaders("assists"),
      topPoints: round.round_type === "friendly" ? [] : leaders("points"),
      goalkeepers: [],
    },
  };
}

async function getRankingExperienceDataUncached(includeEnrichment = true): Promise<RankingExperienceData> {
  const supabase = await createServerClient();
  const season = await getActiveSeason();
  const emptyData: RankingExperienceData = {
    seasonLabel: "Temporada atual",
    general: [],
    monthly: null,
    latestRound: null,
  };

  if (!season) return emptyData;

  const seasonYear = new Date(season.started_at).getFullYear();
  const seasonLabel = `Temporada ${season.number} · ${seasonYear}`;
  const { data: previousSeasons, error: previousSeasonError } = await supabase
    .from("seasons")
    .select("id, number, status")
    .eq("league_id", season.league_id)
    .eq("status", "finished")
    .order("number", { ascending: false })
    .limit(1);

  if (previousSeasonError) console.error("Erro ao buscar temporada anterior:", previousSeasonError);

  const visibleSeasons = [
    { id: season.id, number: season.number, status: season.status },
    ...(previousSeasons || []),
  ];
  const visibleSeasonsById = new Map(visibleSeasons.map((item) => [item.id, item]));
  const { data: rounds, error: roundsError } = await supabase
    .from("rounds")
    .select("id, number, date, season_id, best_goalkeeper_player_id, scoring_snapshot")
    .in("season_id", visibleSeasons.map((item) => item.id))
    .eq("status", "finished")
    .eq("round_type", "official")
    .order("date", { ascending: false })
    .order("number", { ascending: false });

  const currentRounds = (rounds || []).filter((round) => round.season_id === season.id);
  if (roundsError || currentRounds.length === 0) {
    if (roundsError) console.error("Erro ao buscar rodadas do ranking:", roundsError);
    return { ...emptyData, seasonLabel };
  }

  const historyStartedAt = performance.now();
  const { data: rawStats, error: statsError } = await supabase
    .from("player_round_stats")
    .select(`
      player_id,
      round_id,
      games,
      wins,
      draws,
      losses,
      goals,
      assists,
      points,
      goalkeeper_games,
      goalkeeper_goals,
      goalkeeper_assists,
      goalkeeper_own_goals,
      goals_conceded,
      clean_sheets,
      own_goals,
      defensive_clean_games,
      defensive_one_goal_games,
      team_goals_conceded,
      ranking_defensive_clean_games,
      ranking_defensive_one_goal_games,
      ranking_role_weights,
      ranking_position_bonus,
      ranking_points,
      player_profile_locked,
      profile_decision_source,
      profile_appearance_number,
      profile_def_overall,
      profile_ata_overall,
      player:player_id (*)
    `)
    .in("round_id", (rounds || []).map((round) => round.id));
  logStatsQuery("ranking_history", "round_stats", historyStartedAt, rawStats?.length || 0, Boolean(statsError));

  if (statsError || !rawStats) {
    if (statsError) console.error("Erro ao buscar dados detalhados do ranking:", statsError);
    return { ...emptyData, seasonLabel };
  }

  const stats = (rawStats as any[]).map((row) => ({
    ...row,
    player: Array.isArray(row.player) ? row.player[0] || null : row.player,
  })) as RankingStatsRow[];
  const currentRoundIds = new Set(currentRounds.map((round) => round.id));
  // O histórico permanece intacto. A classificação pública exige cadastro
  // competitivo completo e ao menos uma atuação nas três peladas mais recentes.
  const eligibleCurrentStats = stats.filter(
    (row) => currentRoundIds.has(row.round_id) && isCompetitiveProfileComplete(row.player),
  );
  const latestRound = currentRounds[0];
  const roundsMap = new Map((rounds || []).map((round) => [round.id, {
    id: round.id,
    number: round.number,
    date: round.date,
    scoringSnapshot: round.scoring_snapshot as Record<string, unknown> | null,
  }]));
  const activePlayerIds = rankingActivePlayerIds(currentRounds.slice(0, 3).map((round) => round.id), eligibleCurrentStats);
  const previousActivePlayerIds = rankingActivePlayerIds(currentRounds.slice(1, 4).map((round) => round.id), eligibleCurrentStats);
  const currentStats = eligibleCurrentStats.filter((row) => activePlayerIds.has(row.player_id));
  const generalBase = aggregateRankingRows(currentStats, roundsMap, 6);
  const previousBase = aggregateRankingRows(
    eligibleCurrentStats.filter((row) => row.round_id !== latestRound.id && previousActivePlayerIds.has(row.player_id)),
    roundsMap,
    6,
  );
  const latestBase = aggregateRankingRows(currentStats.filter((row) => row.round_id === latestRound.id), roundsMap, 6);
  // A lista vem ordenada por data decrescente. Portanto, o primeiro mês é o
  // mês atual quando há jogo nele ou, caso contrário, o último mês com dados.
  const monthlyKey = String(latestRound.date).slice(0, 7);
  const monthlyRoundIds = new Set(currentRounds
    .filter((round) => String(round.date).slice(0, 7) === monthlyKey)
    .map((round) => round.id));
  // No mês entram todas as rodadas (normalmente quatro ou cinco), sem o corte
  // das seis melhores usado apenas na classificação da temporada.
  const monthlyBase = aggregateRankingRows(
    currentStats.filter((row) => monthlyRoundIds.has(row.round_id)),
    roundsMap,
    Number.MAX_SAFE_INTEGER,
  );
  const previousPositions = new Map(previousBase.map((entry, index) => [entry.player.id, index + 1]));
  const seasonPositions = new Map(generalBase.map((entry, index) => [entry.player.id, index + 1]));
  const awardSeasonsByPlayer = buildAwardSeasonsByPlayer(
    (rounds || []).flatMap((round) => {
      const roundSeason = visibleSeasonsById.get(round.season_id);
      return roundSeason ? [{
        id: round.id,
        number: round.number,
        date: round.date,
        seasonId: roundSeason.id,
        seasonNumber: roundSeason.number,
        seasonStatus: roundSeason.status as SeasonStatus,
        bestGoalkeeperPlayerId: round.best_goalkeeper_player_id,
      }] : [];
    }),
    stats,
  );
  const rankingAccount = await getCurrentAccount();
  const fitnessClient = rankingAccount.user ? rankingAccount.client : supabase;
  const [{ data: fitnessRows }, cosmeticsByPlayer, overallByPlayer, speedByPlayer, achievementBeltsByPlayer] = includeEnrichment ? await Promise.all([
    fitnessClient
      .from("player_round_fitness")
      .select("player_id, distance_km, average_speed_kmh")
      .in("round_id", currentRounds.map((round) => round.id)),
    getAllPlayersEquippedCosmeticsMap(),
    getLatestPlayerCardOverallMap(fitnessClient),
    getPublicSpeedRatingMap(fitnessClient),
    getAchievementBeltsByPlayer(fitnessClient, season.league_id),
  ]) : [
    { data: [] },
    new Map(),
    new Map(),
    new Map(),
    new Map(),
  ] as const;
  const fitnessByPlayer = new Map<string, { distanceKm: number; speedTotal: number; entries: number }>();
  for (const row of fitnessRows || []) {
    const current = fitnessByPlayer.get(row.player_id) || { distanceKm: 0, speedTotal: 0, entries: 0 };
    current.distanceKm += Number(row.distance_km);
    current.speedTotal += Number(row.average_speed_kmh);
    current.entries += 1;
    fitnessByPlayer.set(row.player_id, current);
  }
  function getFitness(playerId: string) {
    const value = fitnessByPlayer.get(playerId);
    return value ? { distanceKm: Math.round(value.distanceKm * 100) / 100, averageSpeedKmh: Math.round((value.speedTotal / value.entries) * 100) / 100, entries: value.entries } : null;
  }

  function getAwardSeasons(playerId: string) {
    return awardSeasonsByPlayer.get(playerId) || [];
  }

  function getMonthlyAwardSeasons(playerId: string) {
    return getAwardSeasons(playerId).map((awardSeason) => ({
      ...awardSeason,
      awards: awardSeason.awards.filter((award) => String(award.roundDate).slice(0, 7) === monthlyKey),
    }));
  }

  const general = generalBase.map((entry, index): RankingEntry => {
    const previousPosition = previousPositions.get(entry.player.id);
    return {
      ...entry,
      awards: countAwards(getAwardSeasons(entry.player.id), "active"),
      awardSeasons: getAwardSeasons(entry.player.id),
      seasonPosition: index + 1,
      positionChange: previousPosition ? previousPosition - (index + 1) : null,
      overall: overallByPlayer.get(entry.player.id)?.overall ?? null,
      overallTrend: overallByPlayer.get(entry.player.id)?.trend ?? null,
      overallPositions: overallByPlayer.get(entry.player.id)?.positions ?? null,
      overallPositionTrends: overallByPlayer.get(entry.player.id)?.positionTrends ?? null,
      overallGoalkeeperGames: overallByPlayer.get(entry.player.id)?.goalkeeperGames ?? 0,
      overallGoalkeeperRounds: overallByPlayer.get(entry.player.id)?.goalkeeperRounds ?? 0,
      speedRating: speedByPlayer.get(entry.player.id) ?? null,
      fitness: getFitness(entry.player.id),
      achievementBelts: achievementBeltsByPlayer.get(entry.player.id) || [],
      cosmetics: cosmeticsByPlayer.get(entry.player.id) || null,
    };
  });
  const generalByPlayer = new Map(general.map((entry) => [entry.player.id, entry]));

  const latestEntries = latestBase.map((entry): RankingEntry => ({
    ...entry,
    awards: countAwards(getAwardSeasons(entry.player.id), "active"),
    awardSeasons: getAwardSeasons(entry.player.id),
    seasonPosition: seasonPositions.get(entry.player.id) || general.length + 1,
    positionChange: generalByPlayer.get(entry.player.id)?.positionChange ?? null,
    overall: overallByPlayer.get(entry.player.id)?.overall ?? null,
    overallTrend: overallByPlayer.get(entry.player.id)?.trend ?? null,
    overallPositions: overallByPlayer.get(entry.player.id)?.positions ?? null,
    overallPositionTrends: overallByPlayer.get(entry.player.id)?.positionTrends ?? null,
    overallGoalkeeperGames: overallByPlayer.get(entry.player.id)?.goalkeeperGames ?? 0,
    overallGoalkeeperRounds: overallByPlayer.get(entry.player.id)?.goalkeeperRounds ?? 0,
    speedRating: speedByPlayer.get(entry.player.id) ?? null,
    fitness: getFitness(entry.player.id),
    achievementBelts: achievementBeltsByPlayer.get(entry.player.id) || [],
    cosmetics: cosmeticsByPlayer.get(entry.player.id) || null,
  }));

  const monthlyEntries = monthlyBase.map((entry): RankingEntry => ({
    ...entry,
    awards: countAwards(getMonthlyAwardSeasons(entry.player.id), "active"),
    awardSeasons: getMonthlyAwardSeasons(entry.player.id),
    seasonPosition: seasonPositions.get(entry.player.id) || general.length + 1,
    positionChange: null,
    overall: overallByPlayer.get(entry.player.id)?.overall ?? null,
    overallTrend: overallByPlayer.get(entry.player.id)?.trend ?? null,
    overallPositions: overallByPlayer.get(entry.player.id)?.positions ?? null,
    overallPositionTrends: overallByPlayer.get(entry.player.id)?.positionTrends ?? null,
    overallGoalkeeperGames: overallByPlayer.get(entry.player.id)?.goalkeeperGames ?? 0,
    overallGoalkeeperRounds: overallByPlayer.get(entry.player.id)?.goalkeeperRounds ?? 0,
    speedRating: speedByPlayer.get(entry.player.id) ?? null,
    fitness: getFitness(entry.player.id),
    achievementBelts: achievementBeltsByPlayer.get(entry.player.id) || [],
    cosmetics: cosmeticsByPlayer.get(entry.player.id) || null,
  }));
  const [monthlyYear, monthlyMonth] = monthlyKey.split("-").map(Number);
  const monthlyLabel = new Intl.DateTimeFormat("pt-BR", {
    month: "long",
    year: "numeric",
    timeZone: "America/Sao_Paulo",
  }).format(new Date(Date.UTC(monthlyYear, monthlyMonth - 1, 15)));

  return {
    seasonLabel,
    general,
    monthly: {
      key: monthlyKey,
      label: monthlyLabel.charAt(0).toUpperCase() + monthlyLabel.slice(1),
      entries: monthlyEntries,
    },
    latestRound: {
      id: latestRound.id,
      number: latestRound.number,
      date: latestRound.date,
      entries: latestEntries,
    },
  };
}

const getRankingExperienceDataCached = cache(getRankingExperienceDataUncached);
const getRankingEssentialDataCached = cache(() => getRankingExperienceDataUncached(false));

async function withLeagueRankingProfiles(dataPromise: Promise<RankingExperienceData>): Promise<RankingExperienceData> {
  const profilesPromise = (async () => {
    const startedAt = performance.now();
    let failed = true;
    let count = 0;
    try {
      const league = await getSelectedLeague();
      if (!league) return null;
      const client = await createServerClient();
      if (!client) return null;
      const { data: profiles, error } = await client.from("league_members")
        .select("player_id, player_profile").eq("league_id", league.id);
      if (error) console.error("Erro ao buscar posições da pelada para o ranking:", error);
      failed = Boolean(error);
      count = profiles?.length || 0;
      return profiles || [];
    } finally {
      logStatsQuery("ranking_page", "profiles", startedAt, count, failed);
    }
  })();
  const [data, profiles] = await Promise.all([dataPromise, profilesPromise]);
  if (!profiles) return data;
  const positions = new Map(profiles.map((item) => [item.player_id, item.player_profile]));
  const apply = (entries: RankingEntry[]) => entries.map((entry) => ({
    ...entry, player: { ...entry.player, player_profile: positions.get(entry.player.id) ?? null },
  }));
  return {
    ...data,
    general: apply(data.general),
    monthly: data.monthly ? { ...data.monthly, entries: apply(data.monthly.entries) } : null,
    latestRound: data.latestRound ? { ...data.latestRound, entries: apply(data.latestRound.entries) } : null,
  };
}

/** Classificação provisória das partidas concluídas da rodada aberta, sem gravar dados. */
export async function getCurrentRoundRanking(): Promise<RankingExperienceData["currentRound"]> {
  const [league, season] = await Promise.all([getSelectedLeague(), getActiveSeason()]);
  if (!league || !season || season.league_id !== league.id) return null;
  const client = await createServerClient();
  const { data: rounds, error: roundsError } = await client.from("rounds")
    .select("id, number, date, scoring_snapshot")
    .eq("league_id", league.id).eq("season_id", season.id).eq("status", "active")
    .eq("round_type", "official").order("date", { ascending: false })
    .order("created_at", { ascending: false }).limit(1);
  if (roundsError) throw new Error(`Não foi possível buscar a rodada atual: ${roundsError.message}`);
  const round = rounds?.[0];
  if (!round) return null;
  const [{ data: rawStats, error: statsError }, { data: members, error: membersError }] = await Promise.all([
    client.from("player_round_stats").select("*, player:player_id (*)")
      .eq("league_id", league.id).eq("round_id", round.id),
    client.from("league_members").select("player_id, player_profile").eq("league_id", league.id),
  ]);
  if (statsError || membersError) throw new Error(`Não foi possível buscar o ranking da rodada: ${(statsError || membersError)?.message}`);
  const profiles = new Map((members || []).map((member: any) => [member.player_id, member.player_profile]));
  const rows = (rawStats || []).map((row: any) => ({
    ...row, player: Array.isArray(row.player) ? row.player[0] || null : row.player,
  })).filter((row: any) => isCompetitiveProfileComplete(row.player))
    .map((row: any) => ({ ...row, player: { ...row.player, player_profile: profiles.get(row.player_id) ?? null } })) as RankingStatsRow[];
  const roundInfo = { id: round.id, number: round.number, date: round.date, scoringSnapshot: round.scoring_snapshot as Record<string, unknown> | null };
  const entries = aggregateRankingRows(rows, new Map([[round.id, roundInfo]]), 1)
    .map((entry, index): RankingEntry => ({
      ...entry, awards: { roundMvp: 0, topScorer: 0, topAssister: 0, kingOfWins: 0 },
      awardSeasons: [], seasonPosition: index + 1, positionChange: null,
    }));
  return { id: round.id, number: round.number, date: round.date, entries };
}

export async function getRankingEssentialData(): Promise<RankingExperienceData> {
  const startedAt = performance.now();
  let failed = true;
  let count = 0;
  try {
    const [session, league] = await Promise.all([getStatisticsApiSession(), getSelectedLeague()]);
    const dataPromise = session && league
      ? session.gateway.getRankingExperience(league.id, { includeEnrichment: false })
      : getRankingEssentialDataCached();
    const result = await withLeagueRankingProfiles(dataPromise);
    failed = false;
    count = result.general.length;
    return result;
  } finally {
    logStatsQuery("ranking_page", "essential", startedAt, count, failed);
  }
}

type RankingEnrichment = Pick<RankingEntry,
  "overall" | "overallTrend" | "overallPositions" | "overallPositionTrends" |
  "overallGoalkeeperGames" | "overallGoalkeeperRounds" | "speedRating" |
  "fitness" | "achievementBelts" | "cosmetics"
>;

/** Carrega só os detalhes dos jogadores visíveis, sem recalcular a classificação. */
export async function getRankingEnrichmentForPlayers(playerIds: string[]): Promise<Record<string, RankingEnrichment>> {
  const requested = [...new Set(playerIds)].filter((id) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)).slice(0, 150);
  if (!requested.length) return {};
  const session = await getStatisticsApiSession();
  if (session) {
    const league = await getSelectedLeague();
    if (league) {
      return session.gateway.getRankingEnrichmentForPlayers(league.id, requested);
    }
  }
  const [league, season, account] = await Promise.all([getSelectedLeague(), getActiveSeason(), getCurrentAccount()]);
  if (!league || !season || season.league_id !== league.id || !account.user) return {};
  const client = account.client;
  const [{ data: members, error: membersError }, { data: rounds, error: roundsError }] = await Promise.all([
    client.from("league_members").select("player_id")
      .eq("league_id", league.id).eq("is_active", true).in("player_id", requested),
    client.from("rounds").select("id")
      .eq("season_id", season.id).eq("status", "finished").eq("round_type", "official"),
  ]);
  if (membersError || roundsError) return {};
  const allowed = (members || []).map((member) => member.player_id);
  if (!allowed.length) return {};
  const roundIds = (rounds || []).map((round) => round.id);
  const [{ data: fitnessRows }, cosmetics, overalls, speeds, belts] = await Promise.all([
    roundIds.length ? client.from("player_round_fitness")
      .select("player_id, distance_km, average_speed_kmh")
      .in("round_id", roundIds).in("player_id", allowed) : Promise.resolve({ data: [] }),
    getAllPlayersEquippedCosmeticsMap(allowed),
    getLatestPlayerCardOverallMap(client),
    getPublicSpeedRatingMap(client),
    getAchievementBeltsByPlayer(client, league.id),
  ]);
  const fitnessByPlayer = new Map<string, { distanceKm: number; speedTotal: number; entries: number }>();
  for (const row of fitnessRows || []) {
    const current = fitnessByPlayer.get(row.player_id) || { distanceKm: 0, speedTotal: 0, entries: 0 };
    current.distanceKm += Number(row.distance_km);
    current.speedTotal += Number(row.average_speed_kmh);
    current.entries += 1;
    fitnessByPlayer.set(row.player_id, current);
  }
  return Object.fromEntries(allowed.map((id) => {
    const overall = overalls.get(id);
    const fitness = fitnessByPlayer.get(id);
    return [id, {
      overall: overall?.overall ?? null,
      overallTrend: overall?.trend ?? null,
      overallPositions: overall?.positions ?? null,
      overallPositionTrends: overall?.positionTrends ?? null,
      overallGoalkeeperGames: overall?.goalkeeperGames ?? 0,
      overallGoalkeeperRounds: overall?.goalkeeperRounds ?? 0,
      speedRating: speeds.get(id) ?? null,
      fitness: fitness ? {
        distanceKm: Math.round(fitness.distanceKm * 100) / 100,
        averageSpeedKmh: Math.round(fitness.speedTotal / fitness.entries * 100) / 100,
        entries: fitness.entries,
      } : null,
      achievementBelts: belts.get(id) || [],
      cosmetics: cosmetics.get(id) || null,
    } satisfies RankingEnrichment];
  }));
}

export async function getRankingExperienceData(): Promise<RankingExperienceData> {
  const session = await getStatisticsApiSession();
  if (session) {
    const league = await getSelectedLeague();
    if (league) {
      return session.gateway.getRankingExperience(league.id, { includeEnrichment: true });
    }
  }
  // React.cache compartilha o resultado somente dentro da requisição atual.
  // Pelada e sessão continuam resolvidas pelo contexto autenticado dessa
  // requisição; nenhum dado é persistido entre usuários.
  return withLeagueRankingProfiles(getRankingExperienceDataCached());
}

export async function getPlayerRankingEntry(playerId: string): Promise<{ entry: RankingEntry; position: number } | null> {
  const league = await getSelectedLeague();
  if (!league) return null;
  const session = await getStatisticsApiSession();
  if (session) {
    return session.gateway.getPlayerRankingEntry(league.id, playerId);
  }
  const supabase = await createServerClient();
  const data = await getRankingExperienceData();
  const index = data.general.findIndex((item) => item.player.id === playerId);
  if (index >= 0) {
    return {
      entry: data.general[index],
      position: index + 1,
    };
  }

  const { data: membership } = await supabase.from("league_members").select("player_id")
    .eq("league_id", league.id).eq("player_id", playerId).eq("is_active", true).maybeSingle();
  if (!membership) return null;
  const { data: player } = await supabase.from("players").select("*").eq("id", playerId).maybeSingle();
  if (!player) return null;

  const [{ data: cosmeticsData }, overallByPlayer, speedByPlayer] = await Promise.all([
    supabase
      .from("player_equipped_cosmetics")
      .select("slot, cosmetic:cosmetic_id(name, asset_key, slot)")
      .eq("player_id", playerId),
    getLatestPlayerCardOverallMap(supabase),
    getPublicSpeedRatingMap(supabase),
  ]);

  const cosmeticsMap = new Map((cosmeticsData || []).map((item: any) => [item.slot, item.cosmetic]));
  const frame = cosmeticsMap.get("frame");
  const aura = cosmeticsMap.get("aura");
  const title = cosmeticsMap.get("title");
  const banner = cosmeticsMap.get("banner");
  const nameplate = cosmeticsMap.get("nameplate");

  const entry: RankingEntry = {
    player: player as unknown as Player,
    games: 0,
    wins: 0,
    draws: 0,
    losses: 0,
    goals: 0,
    assists: 0,
    points: 0,
    legacyPoints: 0,
    positionBonus: 0,
    overall: overallByPlayer.get(playerId)?.overall ?? null,
    overallTrend: overallByPlayer.get(playerId)?.trend ?? null,
    overallPositions: overallByPlayer.get(playerId)?.positions ?? null,
    overallPositionTrends: overallByPlayer.get(playerId)?.positionTrends ?? null,
    overallGoalkeeperGames: overallByPlayer.get(playerId)?.goalkeeperGames ?? 0,
    overallGoalkeeperRounds: overallByPlayer.get(playerId)?.goalkeeperRounds ?? 0,
    speedRating: speedByPlayer.get(playerId) ?? null,
    winRate: 0,
    awards: { roundMvp: 0, topScorer: 0, topAssister: 0, kingOfWins: 0 },
    awardSeasons: [],
    seasonPosition: data.general.length + 1,
    positionChange: null,
    fitness: null,
    cosmetics: {
      frameKey: frame?.asset_key || null,
      auraKey: aura?.asset_key || null,
      titleName: title?.name || null,
      bannerAssetKey: banner?.asset_key || null,
      nameplateKey: nameplate?.asset_key || null,
    },
  };

  return {
    entry,
    position: data.general.length + 1,
  };
}

export type FriendlyStatsEntry = {
  player: Player;
  rounds: number;
  games: number;
  wins: number;
  draws: number;
  losses: number;
  goals: number;
  assists: number;
  bestGoalkeeper: number;
};

export async function getFriendlyStats(): Promise<FriendlyStatsEntry[]> {
  const session = await getStatisticsApiSession();
  if (session) {
    const league = await getSelectedLeague();
    if (!league) return [];
    return session.gateway.getFriendlyStats(league.id);
  }
  const supabase = await createServerClient();
  const season = await getActiveSeason();
  if (!season) return [];

  // 1. Tentar buscar estatísticas de amistosos via VIEW SQL
  const [{ data: viewData, error: viewError }, { data: rounds, error: roundsError }] = await Promise.all([
    supabase
      .from("player_season_stats")
      .select(`
        player_id,
        player_name,
        player_nickname,
        player_avatar_url,
        player_profile,
        player_is_goalkeeper,
        player_member_category,
        player_is_selectable,
        rounds_count,
        games,
        wins,
        draws,
        losses,
        goals,
        assists
      `)
      .eq("season_id", season.id)
      .eq("round_type", "friendly")
      .eq("player_is_selectable", true)
      .in("player_member_category", ["player", "guest"]),
    supabase
      .from("rounds")
      .select("id, best_goalkeeper_player_id")
      .eq("season_id", season.id)
      .eq("round_type", "friendly")
      .eq("status", "finished"),
  ]);

  if (!viewError && viewData) {
    const goalkeeperCounts = new Map<string, number>();
    for (const round of rounds || []) {
      if (round.best_goalkeeper_player_id) {
        goalkeeperCounts.set(
          round.best_goalkeeper_player_id,
          (goalkeeperCounts.get(round.best_goalkeeper_player_id) || 0) + 1
        );
      }
    }

    return viewData
      .map((row: any) => ({
        player: {
          id: row.player_id,
          name: row.player_name,
          nickname: row.player_nickname,
          avatar_url: row.player_avatar_url,
          player_profile: row.player_profile,
          is_goalkeeper: row.player_is_goalkeeper,
          member_category: row.player_member_category,
          is_selectable: row.player_is_selectable,
        } as Player,
        rounds: Number(row.rounds_count || 0),
        games: Number(row.games || 0),
        wins: Number(row.wins || 0),
        draws: Number(row.draws || 0),
        losses: Number(row.losses || 0),
        goals: Number(row.goals || 0),
        assists: Number(row.assists || 0),
        bestGoalkeeper: goalkeeperCounts.get(row.player_id) || 0,
      }))
      .sort((a, b) => a.player.name.localeCompare(b.player.name, "pt-BR"));
  }

  // Fallback seguro
  const roundIds = await getActiveSeasonRoundIds(season.league_id, "friendly");
  if (roundIds.length === 0) return [];
  const [{ data: rows, error }, { data: fallbackRounds, error: fbRoundsError }] = await Promise.all([
    supabase
      .from("player_round_stats")
      .select(`
        player_id,
        round_id,
        games,
        wins,
        draws,
        losses,
        goals,
        assists,
        player:player_id (
          id,
          name,
          nickname,
          avatar_url,
          player_profile,
          is_goalkeeper,
          member_category,
          is_selectable
        )
      `)
      .in("round_id", roundIds),
    supabase.from("rounds").select("id, best_goalkeeper_player_id").in("id", roundIds).eq("status", "finished"),
  ]);

  if (error || fbRoundsError) {
    console.error("Erro ao buscar estatisticas de amistosos:", error || fbRoundsError);
    return [];
  }
  const goalkeeperCounts = new Map<string, number>();
  for (const round of fallbackRounds || []) {
    if (round.best_goalkeeper_player_id) {
      goalkeeperCounts.set(round.best_goalkeeper_player_id, (goalkeeperCounts.get(round.best_goalkeeper_player_id) || 0) + 1);
    }
  }
  const map = new Map<string, FriendlyStatsEntry>();
  for (const raw of rows || []) {
    const row = raw as unknown as Omit<RankingStatsRow, "points">;
    if (!isSelectableAthlete(row.player)) continue;
    const current = map.get(row.player_id) || {
      player: row.player,
      rounds: 0,
      games: 0,
      wins: 0,
      draws: 0,
      losses: 0,
      goals: 0,
      assists: 0,
      bestGoalkeeper: goalkeeperCounts.get(row.player_id) || 0,
    };
    current.rounds += 1;
    current.games += row.games;
    current.wins += row.wins;
    current.draws += row.draws;
    current.losses += row.losses;
    current.goals += row.goals;
    current.assists += row.assists;
    map.set(row.player_id, current);
  }
  return [...map.values()].sort((a, b) => a.player.name.localeCompare(b.player.name, "pt-BR"));
}
