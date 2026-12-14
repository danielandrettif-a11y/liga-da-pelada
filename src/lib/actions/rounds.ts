"use server";

import { revalidatePath, revalidateTag } from "next/cache";
import { after } from "next/server";
import { measureMatchStep } from "../match-performance";
import { cache } from "react";
import { getActiveSeason } from "./seasons";
import { createClient as createServerClient } from "../supabase/server";
import { getAdminClient, getCurrentAccount } from "../auth";
import type { PlayerProfile, RoundType, TeamFormationMode } from "../types";
import { VEST_COLORS } from "../vest-colors";
import {
  DEFAULT_PLAYERS_PER_TEAM,
  MAX_PLAYERS_PER_TEAM,
  MAX_TEAMS_PER_ROUND,
  MIN_TEAMS_PER_ROUND,
  TEAMS_PER_ROUND,
} from "../constants";
import { drawGoalkeeperOrder } from "../goalkeeperOrder";
import { TEAM_CREST_URLS } from "../teamPresets";
import { scheduleCartolaRoundReminders } from "../cartola-reminder-scheduler";
import { validateUnderfilledTeamSizes } from "../underfilled-rounds";
import { getLatestPlayerCardOverallMap } from "./stats";
import { previewRoundReshuffle, type RoundReshuffleMode } from "../round-reshuffle";
import { getPrivateBalanceTagsForDraw } from "../private-balance-tags";
import { sortMatchesChronologically } from "../next-match";
import { refreshFluidOverallSafely } from "./overall";
import { getSelectedLeague } from "../league-context";
import { parseCallupFormat } from "@/modules/callups/domain/callup-format";
import { changeCallupFormat } from "@/modules/callups/application/change-callup-format";
import { supabaseCallupFormatGateway } from "@/modules/callups/infrastructure/supabase-callup-format-gateway";
import { readMatchSetupRound } from "@/modules/matches/infrastructure/supabase-match-setup-reader";
import {
  finalizeRoundFinancials,
  restoreRoundFinancials,
} from "@/modules/rounds/infrastructure/supabase-round-financial-gateway";
import { roundApiFor } from "@/modules/rounds/infrastructure/round-api-session";

const getActiveLeagueCached = cache(async (leagueId: string) => {
  const client = await createServerClient();
  const { data, error } = await client
    .from("leagues")
    .select("id, players_per_team, teams_per_round, match_duration, stadium_name, stadium_map_url, event_duration_minutes, preseason_enabled, feature_tier")
    .eq("id", leagueId)
    .single();

  if (error || !data) throw new Error("Pelada selecionada não encontrada.");

  return data;
});

export async function getActiveLeague() {
  const league = await getSelectedLeague();
  if (!league) throw new Error("Escolha uma pelada no lobby.");
  const api = await roundApiFor();
  if (api) {
    return api.getActiveLeague(league.id);
  }
  return getActiveLeagueCached(league.id);
}

async function isRoundInSelectedLeague(
  client: Awaited<ReturnType<typeof getCurrentAccount>>["client"],
  roundId: string,
) {
  const league = await getSelectedLeague();
  if (!league || league.role !== "admin") return false;
  const { data } = await client.from("rounds").select("id")
    .eq("id", roundId).eq("league_id", league.id).maybeSingle();
  return Boolean(data);
}

const getRoundsCached = cache(async (seasonId: string) => {
  const client = await createServerClient();
  const query = client
    .from("rounds")
    .select(`
      id,
      number,
      date,
      start_time,
      status,
      round_type,
      preparation_stage,
      notes,
      created_at,
      season_id,
      league_id,
      best_goalkeeper_player_id,
      round_players (count),
      matches (count)
    `)
    .eq("season_id", seasonId)
    .eq("preparation_stage", "teams_ready");

  const { data, error } = await query
    .order("date", { ascending: false })
    .order("created_at", { ascending: false });

  if (error) {
    console.error("Erro ao buscar rodadas:", error);
    return [];
  }

  // Transformar o count que vem como array de objetos
  return data.map((round: any) => ({
    ...round,
    playersCount: round.round_players?.[0]?.count || 0,
    matchesCount: round.matches?.[0]?.count || 0,
  }));
});

export async function getRounds() {
  const season = await getActiveSeason();
  if (!season) return [];
  const api = await roundApiFor();
  if (api) {
    return api.getRounds(season.id);
  }
  return getRoundsCached(season.id);
}

export async function getRound(id: string) {
  const league = await getSelectedLeague();
  if (!league) return null;
  const api = await roundApiFor();
  if (api) {
    return api.getRound(league.id, id);
  }
  const client = await createServerClient();
  const { data, error } = await client
    .from("rounds")
    .select(`
      *,
      round_players (
        player_id,
        availability_status,
        availability_updated_at,
        attendance_status,
        attendance_order,
        attendance_marked_at,
        players (*)
      ),
      teams (
        *,
        team_players (
          player_id,
          goalkeeper_order,
          loan_order,
          players (*)
        )
      ),
      matches (
        *,
        match_events (*),
        match_players (
          player_id,
          team_id,
          original_team_id
        ),
        match_goalkeepers (*)
      ),
      callups (id, status),
      league:league_id (stadium_name, stadium_map_url, event_duration_minutes, players_per_team)
    `)
    .eq("id", id)
    .eq("league_id", league.id)
    .single();

  if (error) {
    console.error("Erro ao buscar rodada:", error);
    return null;
  }

  if (data.teams) data.teams.sort((a: any, b: any) => (a.position || 0) - (b.position || 0));
  if (data.matches) data.matches = sortMatchesChronologically(data.matches);
  return data;
}

export async function getRoundMatchSetup(id: string) {
  const league = await getSelectedLeague();
  if (!league) return null;

  const api = await roundApiFor();
  if (api) {
    return api.getRoundMatchSetup(league.id, id);
  }

  const client = await createServerClient();
  try {
    return await readMatchSetupRound(client, { roundId: id, leagueId: league.id });
  } catch (error) {
    console.error("Erro ao buscar dados para criar partida:", error);
    return null;
  }
}

export async function getAdminRoundPrelists() {
  const client = await getAdminClient();
  if (!client) return [];
  const league = await getActiveLeague();
  const api = await roundApiFor(client);
  if (api) {
    return api.getAdminRoundPrelists(league.id);
  }

  const season = await getActiveSeason(league.id);
  if (!season) return [];

  const { data, error } = await client
    .from("rounds")
    .select(`
      id,
      number,
      date,
      start_time,
      round_type,
      status,
      created_at,
      round_players (count),
      callups (id, status)
    `)
    .eq("league_id", league.id)
    .eq("season_id", season.id)
    .eq("status", "draft")
    .eq("preparation_stage", "prelist")
    .order("date", { ascending: true })
    .order("start_time", { ascending: true })
    .order("created_at", { ascending: true });

  if (error) {
    console.error("Erro ao buscar pre-listas:", error);
    return [];
  }

  return (data || []).map((round: any) => ({
    ...round,
    playersCount: round.round_players?.[0]?.count || 0,
    callupId: round.callups?.[0]?.id || null,
    callupStatus: round.callups?.[0]?.status || null,
  }));
}

export async function getAdminRoundPrelist(id: string) {
  const client = await getAdminClient();
  if (!client || !id) return null;
  const league = await getSelectedLeague();
  if (!league) return null;

  const api = await roundApiFor(client);
  if (api) {
    return api.getAdminRoundPrelist(league.id, id);
  }

  const { data, error } = await client
    .from("rounds")
    .select(`
      *,
      round_players (player_id, players (*))
    `)
    .eq("id", id)
    .eq("league_id", league.id)
    .eq("status", "draft")
    .eq("preparation_stage", "prelist")
    .maybeSingle();
  if (error || !data) return null;
  const { data: callup } = await client
    .from("callups")
    .select("id, status")
    .eq("round_id", id)
    .in("status", ["open", "locked"])
    .maybeSingle();
  return { ...data, callupId: callup?.id || null };
}

export async function getNextTeamPresetOffset(roundType: RoundType = "official") {
  const league = await getActiveLeague();
  const api = await roundApiFor();
  if (api) {
    const res = await api.getNextTeamPresetOffset(league.id, roundType);
    return res.offset;
  }

  const season = await getActiveSeason(league.id);
  if (!season) return 0;

  const client = await createServerClient();
  const { data, error } = await client
    .from("rounds")
    .select("number")
    .eq("league_id", league.id)
    .eq("season_id", season.id)
    .eq("round_type", roundType)
    .order("number", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) {
    console.error("Erro ao calcular rodízio dos clubes:", error);
    return 0;
  }
  return (data?.number || 0) % 4;
}

export type TeamInput = {
  name: string;
  color: string;
  crestUrl?: string | null;
  playerIds: string[];
};

export async function setRoundPlayerAvailability(
  roundId: string,
  playerId: string,
  status: "available" | "injured",
) {
  try {
    const client = await getAdminClient();
    if (!client) return { success: false, error: "Somente administradores podem alterar a disponibilidade." };
    const league = await getSelectedLeague();
    if (league) {
      const api = await roundApiFor(client);
      if (api) {
        await api.setRoundPlayerAvailability(league.id, roundId, playerId, status);
        revalidatePath(`/rodadas/${roundId}`);
        revalidatePath(`/rodadas/${roundId}/nova-partida`);
        return { success: true };
      }
    }

    if (!roundId || !playerId || !["available", "injured"].includes(status)) {
      return { success: false, error: "Dados de disponibilidade invalidos." };
    }

    const { error } = await client.rpc("set_round_player_availability", {
      p_round_id: roundId,
      p_player_id: playerId,
      p_status: status,
    });

    if (error) throw new Error(error.message);

    revalidatePath(`/rodadas/${roundId}`);
    revalidatePath(`/rodadas/${roundId}/nova-partida`);
    return { success: true };
  } catch (err: any) {
    console.error("Erro ao alterar disponibilidade:", err);
    return { success: false, error: err.message };
  }
}

function refreshRoundManagement(roundId: string) {
  revalidatePath(`/rodadas/${roundId}`);
  revalidatePath(`/rodadas/${roundId}/nova-partida`);
  after(() => {
    revalidatePath("/rodadas");
    revalidatePath("/");
  });
}

export async function setRoundPlayerAttendance(roundId: string, playerId: string, present: boolean) {
  try {
    const client = await getAdminClient();
    if (!client) return { success: false, error: "Somente administradores podem alterar a presenca." };
    const league = await getSelectedLeague();
    if (league) {
      const api = await roundApiFor(client);
      if (api) {
        await api.setRoundPlayerAttendance(league.id, roundId, playerId, present);
        refreshRoundManagement(roundId);
        return { success: true };
      }
    }

    if (!(await isRoundInSelectedLeague(client, roundId))) return { success: false, error: "Rodada fora da pelada selecionada." };
    const { error } = await client.rpc("set_round_player_attendance", {
      p_round_id: roundId,
      p_player_id: playerId,
      p_present: present,
    });
    if (error) throw new Error(error.message);
    refreshRoundManagement(roundId);
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}

export async function setRoundAttendanceBulk(roundId: string, presentPlayerIds: string[]) {
  try {
    const client = await getAdminClient();
    if (!client) return { success: false, error: "Somente administradores podem alterar a presenca." };
    const league = await getSelectedLeague();
    if (league) {
      const api = await roundApiFor(client);
      if (api) {
        await api.setRoundAttendanceBulk(league.id, roundId, presentPlayerIds);
        refreshRoundManagement(roundId);
        return { success: true };
      }
    }

    if (!(await isRoundInSelectedLeague(client, roundId))) return { success: false, error: "Rodada fora da pelada selecionada." };
    const { error } = await client.rpc("set_round_attendance_bulk", {
      p_round_id: roundId,
      p_present_player_ids: [...new Set(presentPlayerIds)],
    });
    if (error) throw new Error(error.message);
    refreshRoundManagement(roundId);
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}

export async function markRoundTeamArrived(roundId: string, teamId: string) {
  try {
    const client = await getAdminClient();
    if (!client) return { success: false, error: "Somente administradores podem alterar a presenca." };
    const league = await getSelectedLeague();
    if (league) {
      const api = await roundApiFor(client);
      if (api) {
        await api.markRoundTeamArrived(league.id, roundId, teamId, true);
        refreshRoundManagement(roundId);
        return { success: true };
      }
    }

    if (!(await isRoundInSelectedLeague(client, roundId))) return { success: false, error: "Rodada fora da pelada selecionada." };
    const { error } = await client.rpc("mark_round_team_arrived", { p_round_id: roundId, p_team_id: teamId });
    if (error) throw new Error(error.message);
    refreshRoundManagement(roundId);
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}

export async function swapRoundTeamPlayers(roundId: string, playerAId: string, playerBId: string) {
  try {
    const client = await getAdminClient();
    if (!client) return { success: false, error: "Somente administradores podem trocar jogadores." };
    const league = await getSelectedLeague();
    if (league) {
      const api = await roundApiFor(client);
      if (api) {
        await api.swapRoundTeamPlayers(league.id, roundId, playerAId, playerBId);
        refreshRoundManagement(roundId);
        return { success: true };
      }
    }

    if (!(await isRoundInSelectedLeague(client, roundId))) return { success: false, error: "Rodada fora da pelada selecionada." };
    const { error } = await client.rpc("swap_round_team_players", {
      p_round_id: roundId,
      p_player_a_id: playerAId,
      p_player_b_id: playerBId,
    });
    if (error) throw new Error(error.message);
    refreshRoundManagement(roundId);
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}

/**
 * Refaz a distribuição de todos os atletas entre os times da rodada.
 * Partidas já encerradas preservam a escalação em match_players; somente os
 * próximos jogos usarão a nova composição.
 */
export async function shuffleRoundTeams(roundId: string) {
  try {
    const client = await getAdminClient();
    if (!client) return { success: false, error: "Somente administradores podem misturar os times." };
    if (!roundId) return { success: false, error: "Rodada inválida." };
    const league = await getSelectedLeague();
    if (league) {
      const api = await roundApiFor(client);
      if (api) {
        await api.applyRoundTeamShuffle(league.id, roundId, { mode: "random" });
        refreshRoundManagement(roundId);
        return { success: true };
      }
    }

    if (!(await isRoundInSelectedLeague(client, roundId))) return { success: false, error: "Rodada fora da pelada selecionada." };

    const { error } = await client.rpc("shuffle_round_teams", { p_round_id: roundId });
    if (error) throw new Error(error.message);

    refreshRoundManagement(roundId);
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message || "Não foi possível misturar os times." };
  }
}

export type RoundTeamShufflePreview = {
  success: boolean;
  mode?: RoundReshuffleMode;
  assignments?: Array<{ teamId: string; playerIds: string[] }>;
  summaries?: Array<{
    overallAverage: number;
    speedAverage: number;
    profiles: { defensive: number; midfield: number; offensive: number };
  }>;
  balanceScore?: number;
  error?: string;
};

const ROUND_RESHUFFLE_MODES: RoundReshuffleMode[] = ["random", "balanced", "speed", "adaptive"];

/** Gera uma formação de teste. Não grava nada enquanto o ADM estiver comparando os times. */
export async function previewRoundTeamShuffle(roundId: string, mode: RoundReshuffleMode): Promise<RoundTeamShufflePreview> {
  try {
    const account = await getCurrentAccount();
    const selectedLeague = await getSelectedLeague();
    if (!account.user || !selectedLeague || selectedLeague.role !== "admin") {
      return { success: false, error: "Somente administradores desta pelada podem sortear os times." };
    }

    try {
      const api = await roundApiFor(account.client);
      if (api) {
        return await api.previewRoundTeamShuffle(selectedLeague.id, roundId, mode);
      }
    } catch (apiErr: any) {
      console.error("Erro no preview de sorteio via API:", apiErr);
      return { success: false, error: apiErr?.message || "Não foi possível preparar a nova formação." };
    }

    const client = account.client;
    if (!roundId || !ROUND_RESHUFFLE_MODES.includes(mode)) return { success: false, error: "Tipo de sorteio inválido." };
    if (!(await isRoundInSelectedLeague(client, roundId))) return { success: false, error: "Rodada fora da pelada selecionada." };

    const { data: round, error: roundError } = await client
      .from("rounds")
      .select(`
        id,
        status,
        matches (status),
        teams (
          id,
          position,
          team_players (
            player_id,
            players (id, is_goalkeeper)
          )
        )
      `)
      .eq("id", roundId)
      .single();
    if (roundError || !round) throw new Error(roundError?.message || "Rodada não encontrada.");
    if (round.status === "finished") return { success: false, error: "A rodada já foi encerrada." };
    if ((round.matches || []).some((match: any) => match.status === "live")) {
      return { success: false, error: "Encerre a partida ao vivo antes de preparar uma nova formação." };
    }

    const teams = [...(round.teams || [])].sort((left: any, right: any) => (left.position || 0) - (right.position || 0));
    const playerIds = teams.flatMap((team: any) => (team.team_players || []).map((entry: any) => entry.player_id).filter(Boolean));
    if (teams.length < 2 || playerIds.length < teams.length * 2) {
      return { success: false, error: "São necessários pelo menos dois times completos para criar uma nova formação." };
    }

    const [{ data: profileRows, error: profileError }, overallByPlayer, balanceTags] = await Promise.all([
      client.from("league_members").select("player_id, player_profile, speed_rating")
        .eq("league_id", selectedLeague.id).eq("is_active", true).in("player_id", playerIds),
      getLatestPlayerCardOverallMap(client),
      mode === "adaptive" ? getPrivateBalanceTagsForDraw(playerIds, client) : Promise.resolve(new Map()),
    ]);
    if (profileError) throw new Error(profileError.message);

    const speedByPlayer = new Map<string, 1 | 2 | 3 | null>((profileRows || []).map((attribute: any) => [
      attribute.player_id,
      [1, 2, 3].includes(attribute.speed_rating) ? attribute.speed_rating : null,
    ]));
    const playerById = new Map<string, any>(teams.flatMap((team: any) => (team.team_players || []).map((entry: any) => [entry.player_id, entry.players])));
    const profileByPlayerId = new Map<string, PlayerProfile | null>((profileRows || []).map((row: any) => [row.player_id, row.player_profile]));
    const preview = previewRoundReshuffle({
      players: playerIds.map((playerId) => {
        const player = playerById.get(playerId);
        return {
          id: playerId,
          overall: overallByPlayer.get(playerId)?.overall ?? null,
          speedRating: speedByPlayer.get(playerId) ?? null,
          playerProfile: profileByPlayerId.get(playerId) || null,
          isGoalkeeper: player?.is_goalkeeper === true,
          balanceTag: balanceTags.get(playerId) ?? null,
        };
      }),
      capacities: teams.map((team: any) => (team.team_players || []).length),
      mode,
    });

    return {
      success: true,
      mode,
      assignments: teams.map((team: any, index: number) => ({ teamId: team.id, playerIds: preview.teams[index] || [] })),
      summaries: preview.summaries,
      balanceScore: preview.balanceScore,
    };
  } catch (err: any) {
    return { success: false, error: err.message || "Não foi possível preparar a nova formação." };
  }
}

/** Aplica exatamente a prévia aprovada pelo ADM após a confirmação textual. */
export async function applyRoundTeamShuffle(input: {
  roundId: string;
  mode: RoundReshuffleMode;
  assignments: Array<{ teamId: string; playerIds: string[] }>;
  confirmation: string;
}) {
  try {
    const client = await getAdminClient();
    if (!client) return { success: false, error: "Somente administradores podem misturar os times." };
    if (input.confirmation.trim().toUpperCase() !== "MISTURAR") return { success: false, error: "Digite MISTURAR para confirmar a nova formação." };
    const league = await getSelectedLeague();
    if (league) {
      const api = await roundApiFor(client);
      if (api) {
        await api.applyRoundTeamShuffle(league.id, input.roundId, {
          mode: input.mode,
          assignments: input.assignments,
        });
        refreshRoundManagement(input.roundId);
        return { success: true };
      }
    }

    if (!input.roundId || !ROUND_RESHUFFLE_MODES.includes(input.mode)) return { success: false, error: "Dados do sorteio inválidos." };
    if (!Array.isArray(input.assignments) || input.assignments.length < 2) return { success: false, error: "A formação precisa conter pelo menos dois times." };
    if (!(await isRoundInSelectedLeague(client, input.roundId))) return { success: false, error: "Rodada fora da pelada selecionada." };

    const assignments = input.assignments.map((assignment) => ({
      team_id: assignment.teamId,
      player_ids: [...new Set(assignment.playerIds.filter(Boolean))],
    }));
    const { error } = await client.rpc("apply_round_team_shuffle", {
      p_round_id: input.roundId,
      p_assignments: assignments,
      p_formation_mode: input.mode,
    });
    if (error) throw new Error(error.message);

    refreshRoundManagement(input.roundId);
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message || "Não foi possível aplicar a nova formação." };
  }
}

/** Salva de uma vez o rascunho montado pelo ADM no editor de troca permanente. */
export async function applyPermanentRoundTeamFormation(input: {
  roundId: string;
  assignments: Array<{ teamId: string; playerIds: string[] }>;
}) {
  try {
    const client = await getAdminClient();
    if (!client) return { success: false, error: "Somente administradores podem alterar os times." };
    const league = await getSelectedLeague();
    if (league) {
      const api = await roundApiFor(client);
      if (api) {
        await api.applyPermanentRoundTeamFormation(league.id, input.roundId, input);
        refreshRoundManagement(input.roundId);
        return { success: true };
      }
    }

    if (!input.roundId || !Array.isArray(input.assignments) || input.assignments.length < 2) {
      return { success: false, error: "A formação precisa conter pelo menos dois times." };
    }
    const assignments = input.assignments.map((assignment) => ({
      team_id: assignment.teamId,
      player_ids: [...new Set(assignment.playerIds.filter(Boolean))],
    }));
    const { error } = await client.rpc("apply_round_team_shuffle", {
      p_round_id: input.roundId,
      p_assignments: assignments,
      p_formation_mode: "adaptive",
    });
    if (error) throw new Error(error.message);

    refreshRoundManagement(input.roundId);
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message || "Não foi possível salvar a nova formação." };
  }
}

export async function setRoundTeamCaptain(roundId: string, teamId: string, playerId: string | null) {
  try {
    const client = await getAdminClient();
    if (!client) return { success: false, error: "Somente administradores podem definir capitaes." };
    const league = await getSelectedLeague();
    if (league) {
      const api = await roundApiFor(client);
      if (api) {
        await api.setRoundTeamCaptain(league.id, roundId, teamId, playerId);
        refreshRoundManagement(roundId);
        return { success: true };
      }
    }

    if (!(await isRoundInSelectedLeague(client, roundId))) return { success: false, error: "Rodada fora da pelada selecionada." };
    const { error } = await client.rpc("set_round_team_captain", {
      p_round_id: roundId,
      p_team_id: teamId,
      p_player_id: playerId,
    });
    if (error) throw new Error(error.message);
    refreshRoundManagement(roundId);
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}

export async function setRoundTeamVestColor(roundId: string, teamId: string, color: string) {
  try {
    const client = await getAdminClient();
    if (!client) return { success: false, error: "Somente administradores podem definir os coletes." };
    const league = await getSelectedLeague();
    if (league) {
      const api = await roundApiFor(client);
      if (api) {
        await api.setRoundTeamVestColor(league.id, roundId, teamId, color);
        refreshRoundManagement(roundId);
        return { success: true };
      }
    }

    if (!(await isRoundInSelectedLeague(client, roundId))) return { success: false, error: "Rodada fora da pelada selecionada." };
    if (!VEST_COLORS.some((item) => item.color === color)) return { success: false, error: "Cor de colete inválida." };
    const { error } = await client.from("teams").update({ color }).eq("id", teamId).eq("round_id", roundId);
    if (error) throw new Error(error.message);
    refreshRoundManagement(roundId);
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}

export async function deleteRound(roundId: string, confirmation: string) {
  try {
    if (confirmation.trim().toUpperCase() !== "EXCLUIR") return { success: false, error: "Digite EXCLUIR para confirmar." };
    const client = await getAdminClient();
    if (!client) return { success: false, error: "Somente administradores podem excluir rodadas." };
    const league = await getSelectedLeague();
    if (league) {
      const api = await roundApiFor(client);
      if (api) {
        await api.deleteRound(league.id, roundId);
        for (const path of ["/rodadas", "/ranking", "/pagamentos", "/cartola", "/cartola/ranking", "/cartola/historico", "/admin/cartola", "/admin/transfermarket", "/admin/prelistas", "/convocacao", "/mais"]) {
          revalidatePath(path);
        }
        revalidatePath("/");
        return { success: true };
      }
    }

    if (!(await isRoundInSelectedLeague(client, roundId))) return { success: false, error: "Rodada fora da pelada selecionada." };
    const { data: linkedCallup } = await client.from("callups")
      .select("id").eq("round_id", roundId).maybeSingle();
    const { error } = await client.rpc("delete_round_cascade", { p_round_id: roundId });
    if (error) throw new Error(error.message);
    // Compatibilidade com bancos ainda sem a migration 329. Com a migration,
    // esta escrita é idempotente e apenas confirma o estado transacional.
    if (linkedCallup?.id) {
      const { error: callupError } = await client.from("callups")
        .update({ status: "closed", round_id: null, updated_at: new Date().toISOString() })
        .eq("id", linkedCallup.id);
      if (callupError) throw new Error(`A rodada foi excluída, mas não foi possível encerrar a convocação: ${callupError.message}`);
    }
    for (const path of ["/rodadas", "/ranking", "/pagamentos", "/cartola", "/cartola/ranking", "/cartola/historico", "/admin/cartola", "/admin/transfermarket", "/admin/prelistas", "/convocacao", "/mais"]) {
      revalidatePath(path);
    }
    revalidatePath("/");
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}

export type SaveRoundPrelistInput = {
  roundId?: string | null;
  date: string;
  startTime: string;
  roundType: RoundType;
  playerIds: string[];
  callupId?: string | null;
  stadiumId?: string | null;
  stadiumName?: string | null;
  stadiumMapUrl?: string | null;
};

export async function saveRoundPrelist(input: SaveRoundPrelistInput) {
  try {
    const client = await getAdminClient();
    if (!client) return { success: false, error: "Somente administradores podem salvar uma pre-lista." };
    const league = await getActiveLeague();
    const api = await roundApiFor(client);
    if (api) {
      const res = await api.saveRoundPrelist(league.id, input);
      if (res.effectiveRoundType === "official" && league.feature_tier === "complete") {
        try {
          await scheduleCartolaRoundReminders({
            roundId: res.roundId,
            date: res.effectiveDate,
            startTime: res.effectiveStartTime,
            includeOpening: res.created,
          });
        } catch (scheduleError) {
          console.error("Pré-lista salva, mas os lembretes do Cartola não foram agendados:", scheduleError);
        }
      }
      revalidatePath("/admin/rodada");
      revalidatePath("/admin/prelistas");
      revalidatePath("/rodadas");
      revalidatePath("/convocacao");
      revalidatePath("/cartola");
      revalidatePath("/");
      return { success: true, roundId: res.roundId };
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(input.startTime)) {
      return { success: false, error: "Informe uma data e um horario validos." };
    }
    const playerIds = [...new Set(input.playerIds.filter(Boolean))];
    const { data: leagueConfig, error: configError } = await client
      .from("leagues")
      .select("players_per_team, teams_per_round, stadium_name, stadium_map_url")
      .eq("id", league.id)
      .single();
    if (configError) throw new Error(configError.message);
    let capacity = Math.min(MAX_PLAYERS_PER_TEAM, Math.max(1, leagueConfig?.players_per_team || DEFAULT_PLAYERS_PER_TEAM))
      * Math.min(MAX_TEAMS_PER_ROUND, Math.max(MIN_TEAMS_PER_ROUND, leagueConfig?.teams_per_round || TEAMS_PER_ROUND));
    if (input.roundId) {
      const { data: scopedRound } = await client.from("rounds").select("id, target_players_per_team, target_teams_per_round")
        .eq("id", input.roundId).eq("league_id", league.id).maybeSingle();
      if (!scopedRound) return { success: false, error: "Rodada fora da pelada selecionada." };
      capacity = (scopedRound.target_players_per_team || leagueConfig?.players_per_team || DEFAULT_PLAYERS_PER_TEAM)
        * (scopedRound.target_teams_per_round || leagueConfig?.teams_per_round || TEAMS_PER_ROUND);
    }

    let effectivePlayerIds = playerIds;
    let effectiveDate = input.date;
    let effectiveRoundType = input.roundType;
    let effectiveStadiumId = input.stadiumId || null;
    let effectiveStadiumName = input.stadiumName || null;
    let effectiveStadiumMapUrl = input.stadiumMapUrl || null;

    if (input.callupId) {
      const { data: callup, error: callupError } = await client
        .from("callups")
        .select("date, round_type, start_time, stadium_id, stadium_name, stadium_map_url, capacity, callup_entries(player_id, status)")
        .eq("id", input.callupId)
        .eq("league_id", league.id)
        .eq("status", "open")
        .single();
      if (callupError || !callup) throw new Error(callupError?.message || "Convocacao aberta nao encontrada.");
      effectivePlayerIds = (callup.callup_entries || [])
        .filter((entry: any) => entry.status === "confirmed")
        .map((entry: any) => entry.player_id);
      capacity = callup.capacity;
      effectiveDate = callup.date;
      effectiveRoundType = callup.round_type as RoundType;
      effectiveStadiumId = effectiveStadiumId || callup.stadium_id;
      effectiveStadiumName = effectiveStadiumName || callup.stadium_name;
      effectiveStadiumMapUrl = effectiveStadiumMapUrl || callup.stadium_map_url;
    }
    if (effectivePlayerIds.length > capacity) return { success: false, error: `A pré-lista aceita no máximo ${capacity} jogadores.` };

    if (effectiveStadiumId) {
      const { data: stadiumData } = await client
        .from("stadiums")
        .select("name, google_maps_url")
        .eq("id", effectiveStadiumId)
        .eq("league_id", league.id)
        .maybeSingle();
      if (!stadiumData) return { success: false, error: "Estádio fora da pelada selecionada." };
      effectiveStadiumName = stadiumData.name;
      effectiveStadiumMapUrl = stadiumData.google_maps_url;
    }

    if (effectivePlayerIds.length) {
      const { data: memberships, error: membershipError } = await client.from("league_members")
        .select("player_id").eq("league_id", league.id).eq("is_active", true)
        .in("player_id", effectivePlayerIds);
      if (membershipError || (memberships || []).length !== new Set(effectivePlayerIds).size) {
        return { success: false, error: "A pré-lista contém jogador fora da pelada selecionada." };
      }
    }

    const { data: roundId, error } = await client.rpc("save_round_prelist", {
      p_league_id: league.id,
      p_round_id: input.roundId || null,
      p_date: effectiveDate,
      p_start_time: input.startTime,
      p_round_type: effectiveRoundType === "friendly" ? "friendly" : "official",
      p_player_ids: effectivePlayerIds,
      p_callup_id: input.callupId || null,
      p_stadium_id: effectiveStadiumId,
      p_stadium_name: effectiveStadiumName,
      p_stadium_map_url: effectiveStadiumMapUrl,
    });
    if (error) {
      if (error.code === "23505") throw new Error("Houve um conflito na numeracao. Atualize a pagina e tente novamente.");
      throw new Error(error.message);
    }

    if (effectiveRoundType === "official" && league.feature_tier === "complete") {
      try {
        await scheduleCartolaRoundReminders({ roundId: String(roundId), date: effectiveDate, startTime: input.startTime, includeOpening: !input.roundId });
      } catch (scheduleError) {
        console.error("Pré-lista salva, mas os lembretes do Cartola não foram agendados:", scheduleError);
      }
    }

    revalidatePath("/admin/rodada");
    revalidatePath("/admin/prelistas");
    revalidatePath("/rodadas");
    revalidatePath("/convocacao");
    revalidatePath("/cartola");
    revalidatePath("/");
    return { success: true, roundId: String(roundId) };
  } catch (err: any) {
    console.error("Erro ao salvar pre-lista:", err);
    return { success: false, error: err.message };
  }
}

export type CreateRoundOptions = {
  roundType?: RoundType;
  callupId?: string | null;
  formationMode?: TeamFormationMode;
  attendanceOrder?: string[];
  prelistRoundId?: string | null;
  startTime?: string;
  stadiumId?: string | null;
  stadiumName?: string | null;
  stadiumMapUrl?: string | null;
  targetPlayersPerTeam?: number;
  confirmUnderfilled?: boolean;
};

export async function setCallupFormat(callupId: string, playersPerTeam: number, teamsPerRound: number) {
  try {
    const client = await getAdminClient();
    if (!client) return { success: false as const, error: "Somente administradores podem alterar a capacidade da convocação." };
    const format = parseCallupFormat(callupId, playersPerTeam, teamsPerRound);
    if (!format) return { success: false as const, error: "Escolha de 5 a 7 jogadores e de 2 a 6 times." };
    const league = await getActiveLeague();
    const api = await roundApiFor(client);
    if (api) {
      const res = await api.setCallupFormat(league.id, callupId, { playersPerTeam, teamsPerRound });
      revalidatePath("/admin/rodada");
      revalidatePath("/admin/prelistas");
      revalidatePath("/convocacao");
      revalidatePath("/cartola");
      revalidatePath("/rodadas");
      return {
        success: true as const,
        fantasySizePreserved: res?.fantasySizePreserved ?? true,
        fantasyLineupSize: res?.fantasyLineupSize ?? playersPerTeam,
      };
    }
    const result = await changeCallupFormat(format, league.id, supabaseCallupFormatGateway(client));
    if (!result.success) return result;

    revalidatePath("/admin/rodada");
    revalidatePath("/admin/prelistas");
    revalidatePath("/convocacao");
    revalidatePath("/cartola");
    revalidatePath("/rodadas");
    return result;
  } catch (err: any) {
    return { success: false as const, error: err.message || "Não foi possível ajustar a capacidade." };
  }
}

export async function setCallupMatchSize(callupId: string, targetPlayersPerTeam: number, teamsPerRound: number) {
  return setCallupFormat(callupId, targetPlayersPerTeam, teamsPerRound);
}

export async function createRoundWithTeams(
  date: string,
  teams: TeamInput[],
  options: CreateRoundOptions = {},
) {
  try {
    const client = await getAdminClient();
    if (!client) return { success: false, error: "Somente administradores podem criar rodadas." };

    const normalizedTeams = teams.map((team) => ({
      ...team,
      name: team.name.trim(),
      crestUrl: team.crestUrl && TEAM_CREST_URLS.has(team.crestUrl) ? team.crestUrl : null,
    }));
    if (normalizedTeams.some((team) => !team.name)) {
      return { success: false, error: "Todos os times precisam ter um nome." };
    }
    if (normalizedTeams.some((team) => team.name.length > 40)) {
      return { success: false, error: "O nome de cada time deve ter no máximo 40 caracteres." };
    }
    const uniqueNames = new Set(normalizedTeams.map((team) => team.name.toLocaleLowerCase("pt-BR")));
    if (uniqueNames.size !== normalizedTeams.length) {
      return { success: false, error: "Use um nome diferente para cada time." };
    }

    const league = await getActiveLeague();
    const api = await roundApiFor(client);
    if (api) {
      const res = await api.createRoundWithTeams(league.id, {
        date,
        roundType: options.roundType || "official",
        playersPerTeam: options.targetPlayersPerTeam || league.players_per_team || DEFAULT_PLAYERS_PER_TEAM,
        teams: normalizedTeams,
        ...options,
      });
      revalidatePath("/rodadas");
      revalidatePath("/admin/prelistas");
      revalidatePath("/convocacao");
      revalidatePath("/");
      revalidateTag("rounds", "max");
      return { success: true, roundId: res.roundId };
    }

    const roundType: RoundType = options.roundType === "friendly" ? "friendly" : "official";
    const formationMode: TeamFormationMode = options.formationMode === "random" || options.formationMode === "balanced" || options.formationMode === "speed" || options.formationMode === "adaptive"
      ? options.formationMode
      : "manual";
    const rawPlayerIds = normalizedTeams.flatMap((team) => team.playerIds);
    const allPlayerIds = Array.from(new Set(rawPlayerIds));
    if (rawPlayerIds.length !== allPlayerIds.length) {
      return { success: false, error: "Um jogador nao pode aparecer em mais de um time." };
    }
    const { data: leagueConfig, error: leagueConfigError } = await client
      .from("leagues")
      .select("players_per_team, teams_per_round")
      .eq("id", league.id)
      .single();
    if (leagueConfigError) throw new Error(`Erro ao consultar configurações da liga: ${leagueConfigError.message}`);
    let playersPerTeam = Math.min(
      MAX_PLAYERS_PER_TEAM,
      Math.max(1, leagueConfig?.players_per_team || DEFAULT_PLAYERS_PER_TEAM),
    );
    let teamsPerRound = Math.min(
      MAX_TEAMS_PER_ROUND,
      Math.max(MIN_TEAMS_PER_ROUND, leagueConfig?.teams_per_round || TEAMS_PER_ROUND),
    );
    if (options.callupId) {
      const { data: formatCallup, error: formatError } = await client.from("callups")
        .select("players_per_team, teams_per_round")
        .eq("id", options.callupId).eq("league_id", league.id).maybeSingle();
      if (formatError || !formatCallup) return { success: false, error: "Convocação desta pelada não encontrada." };
      playersPerTeam = formatCallup.players_per_team || playersPerTeam;
      teamsPerRound = formatCallup.teams_per_round || teamsPerRound;
    } else if (options.prelistRoundId) {
      const { data: formatRound, error: formatError } = await client.from("rounds")
        .select("target_players_per_team, target_teams_per_round")
        .eq("id", options.prelistRoundId).eq("league_id", league.id).maybeSingle();
      if (formatError || !formatRound) return { success: false, error: "Pré-lista desta pelada não encontrada." };
      playersPerTeam = formatRound.target_players_per_team || playersPerTeam;
      teamsPerRound = formatRound.target_teams_per_round || teamsPerRound;
    }
    if (normalizedTeams.length !== teamsPerRound) {
      return { success: false, error: `Esta convocação usa ${teamsPerRound} times.` };
    }
    const configuredCapacity = playersPerTeam * teamsPerRound;
    const targetPlayersPerTeam = options.targetPlayersPerTeam || playersPerTeam;
    if (!Number.isInteger(targetPlayersPerTeam) || targetPlayersPerTeam < 5 || targetPlayersPerTeam > playersPerTeam) {
      return { success: false, error: "O formato da partida é incompatível com a convocação." };
    }
    const isUnderfilledChoice = allPlayerIds.length < configuredCapacity;
    if (isUnderfilledChoice || targetPlayersPerTeam < playersPerTeam) {
      if (!options.confirmUnderfilled) {
        return { success: false, error: "Confirme a criação da rodada com menos jogadores." };
      }
      const sizeError = validateUnderfilledTeamSizes(
        normalizedTeams.map((team) => team.playerIds.length),
        allPlayerIds.length,
        targetPlayersPerTeam,
      );
      if (sizeError) return { success: false, error: sizeError };
    } else if (normalizedTeams.some((team) => team.playerIds.length > playersPerTeam)) {
      return { success: false, error: `Cada time pode ter no máximo ${playersPerTeam} jogadores.` };
    }
    const attendanceOrder = [...new Set(options.attendanceOrder || [])];
    const minimumPresent = targetPlayersPerTeam * 2;
    if (attendanceOrder.length > 0) {
      if (allPlayerIds.length < minimumPresent) {
        return { success: false, error: `Selecione pelo menos ${minimumPresent} jogadores para sortear por ordem de chegada.` };
      }
      if (attendanceOrder.length < minimumPresent || attendanceOrder.some((id) => !allPlayerIds.includes(id))) {
        return { success: false, error: `Marque pelo menos ${minimumPresent} presenças válidas.` };
      }
      const starterIds = new Set(attendanceOrder.slice(0, minimumPresent));
      const startingTeamIds = new Set(normalizedTeams.slice(0, 2).flatMap((team) => team.playerIds));
      if (starterIds.size !== minimumPresent || startingTeamIds.size !== minimumPresent
        || [...starterIds].some((id) => !startingTeamIds.has(id))) {
        return { success: false, error: "Os primeiros presentes precisam formar os dois times titulares." };
      }
    }
    const season = await getActiveSeason(league.id);
    if (!season) throw new Error("Temporada ativa não encontrada. Execute a migration 005.");

    if (allPlayerIds.length > 0) {
      const { data: eligiblePlayers, error: eligibleError } = await client
        .from("players")
        .select("id")
        .in("id", allPlayerIds)
        .eq("is_selectable", true)
        .in("member_category", ["player", "guest"]);
      if (eligibleError || (eligiblePlayers?.length || 0) !== allPlayerIds.length) {
        return { success: false, error: "A lista contem uma pessoa que nao pode participar de partidas." };
      }
    }

    if (options.callupId) {
      const { data: callup, error: callupReadError } = await client
        .from("callups")
        .select("date, round_type, status, capacity, round_id, callup_entries(player_id, status)")
        .eq("id", options.callupId)
        .eq("league_id", league.id)
        .single();
      if (callupReadError || !callup || !["open", "locked"].includes(callup.status)) {
        return { success: false, error: "A convocacao precisa estar aberta ou bloqueada antes de montar a rodada." };
      }
      const confirmedIds = (callup.callup_entries || [])
        .filter((entry) => entry.status === "confirmed")
        .map((entry) => entry.player_id)
        .sort();
      if (callup.date !== date || callup.round_type !== roundType || confirmedIds.join(",") !== [...allPlayerIds].sort().join(",")) {
        return { success: false, error: "Use a data, o tipo e todos os confirmados atuais da convocacao." };
      }
      if (options.prelistRoundId && callup.round_id !== options.prelistRoundId) {
        return { success: false, error: "A convocacao nao esta vinculada a esta pre-lista." };
      }
    }

    let stadiumId = options.stadiumId || null;
    let stadiumName = options.stadiumName || null;
    let stadiumMapUrl = options.stadiumMapUrl || null;
    let startTime = options.startTime || "08:00";

    if (stadiumId && (!stadiumName || !stadiumMapUrl)) {
      const { data: stadiumData } = await client
        .from("stadiums")
        .select("name, google_maps_url")
        .eq("id", stadiumId)
        .maybeSingle();
      if (stadiumData) {
        stadiumName = stadiumData.name;
        stadiumMapUrl = stadiumData.google_maps_url;
      }
    }

    // 1. Descobrir o número da nova rodada (maior number + 1)
    let round: any;
    if (options.prelistRoundId) {
      const { data: existingRound, error: existingRoundError } = await client
        .from("rounds")
        .select("*, round_players(player_id), teams(id)")
        .eq("id", options.prelistRoundId)
        .eq("league_id", league.id)
        .eq("season_id", season.id)
        .eq("status", "draft")
        .eq("preparation_stage", "prelist")
        .single();
      if (existingRoundError || !existingRound) return { success: false, error: "Pre-lista editavel nao encontrada." };
      const prelistIds = (existingRound.round_players || []).map((entry: any) => entry.player_id).sort();
      if (existingRound.date !== date || existingRound.round_type !== roundType || prelistIds.join(",") !== [...allPlayerIds].sort().join(",")) {
        return { success: false, error: "Salve a pre-lista com todos os jogadores antes de montar os times." };
      }
      if ((existingRound.teams || []).length > 0) return { success: false, error: "Esta rodada ja possui times montados." };
      
      if (stadiumId || startTime) {
        const { error: updateRoundError } = await client.from("rounds").update({
          start_time: startTime || existingRound.start_time,
          stadium_id: stadiumId || existingRound.stadium_id,
          stadium_name: stadiumName || existingRound.stadium_name,
          stadium_map_url: stadiumMapUrl || existingRound.stadium_map_url,
          target_players_per_team: targetPlayersPerTeam,
          target_teams_per_round: teamsPerRound,
        }).eq("id", existingRound.id);
        if (updateRoundError) throw new Error(`Erro ao atualizar a pre-lista: ${updateRoundError.message}`);
      } else {
        const { error: updateTargetError } = await client.from("rounds").update({ target_players_per_team: targetPlayersPerTeam, target_teams_per_round: teamsPerRound }).eq("id", existingRound.id);
        if (updateTargetError) throw new Error(`Erro ao salvar o formato da rodada: ${updateTargetError.message}`);
      }
      round = existingRound;
    } else {
    const { data: lastRound } = await client
      .from("rounds")
      .select("number")
      .eq("league_id", league.id)
      .eq("season_id", season.id)
      .eq("round_type", roundType)
      .order("number", { ascending: false })
      .limit(1)
      .maybeSingle();

    const nextNumber = lastRound ? lastRound.number + 1 : 1;

    // 2. Criar a rodada
    const { data: createdRound, error: roundError } = await client
      .from("rounds")
      .insert({
        league_id: league.id,
        season_id: season.id,
        number: nextNumber,
        date,
        start_time: startTime,
        stadium_id: stadiumId,
        stadium_name: stadiumName,
        stadium_map_url: stadiumMapUrl,
        status: "draft",
        round_type: roundType,
        formation_mode: formationMode,
        preparation_stage: "teams_ready",
        target_players_per_team: targetPlayersPerTeam,
        target_teams_per_round: teamsPerRound,
      })
      .select()
      .single();

    if (roundError) throw new Error(`Erro ao criar rodada: ${roundError.message}`);
    round = createdRound;

    // 3. Obter todos os jogadores únicos selecionados
    // 4. Inserir round_players
    if (allPlayerIds.length > 0) {
      const { error: rpError } = await client
        .from("round_players")
        .insert(
          allPlayerIds.map((playerId) => ({ round_id: round.id, player_id: playerId }))
        );
      if (rpError) throw new Error(`Erro ao vincular jogadores: ${rpError.message}`);
    }
    }

    const arrivalOrderEnabled = attendanceOrder.length > 0;
    const initialPresentPlayerIds = arrivalOrderEnabled ? attendanceOrder : allPlayerIds;
    const { error: attendanceError } = await client.rpc("set_round_attendance_bulk", {
      p_round_id: round.id,
      p_present_player_ids: initialPresentPlayerIds,
    });
    if (attendanceError) throw new Error(`Erro ao preparar presencas: ${attendanceError.message}`);

    // 5. Inserir times e team_players
    for (const [teamIndex, team] of normalizedTeams.entries()) {
      const { data: teamData, error: teamError } = await client
        .from("teams")
        .insert({
          round_id: round.id,
          name: team.name,
          color: team.color,
          crest_url: team.crestUrl,
          position: teamIndex + 1,
        })
        .select()
        .single();

      if (teamError) throw new Error(`Erro ao criar time ${team.name}: ${teamError.message}`);

      if (team.playerIds.length > 0) {
        const goalkeeperOrder = drawGoalkeeperOrder(team.playerIds);
        const loanOrder = new Map(drawGoalkeeperOrder(team.playerIds).map((entry) => [entry.playerId, entry.order]));
        const { error: tpError } = await client
          .from("team_players")
          .insert(
            goalkeeperOrder.map(({ playerId, order }) => ({
              team_id: teamData.id,
              player_id: playerId,
              goalkeeper_order: order,
              ...(isUnderfilledChoice ? { loan_order: loanOrder.get(playerId) } : {}),
            }))
          );
        if (tpError) throw new Error(`Erro ao vincular jogadores ao time ${team.name}: ${tpError.message}`);
      }
    }

    const { error: readyError } = await client
      .from("rounds")
      .update({ preparation_stage: "teams_ready", formation_mode: formationMode, arrival_order_enabled: arrivalOrderEnabled })
      .eq("id", round.id);
    if (readyError) throw new Error(`Erro ao concluir a rodada: ${readyError.message}`);

    if (options.callupId) {
      const { error: lockError } = await client
        .from("callups")
        .update({ status: "locked", updated_at: new Date().toISOString() })
        .eq("id", options.callupId)
        .eq("status", "open");
      if (lockError) throw new Error(`Erro ao bloquear convocacao: ${lockError.message}`);
      const { error: callupError } = await client
        .from("callups")
        .update({ status: "converted", round_id: round.id, updated_at: new Date().toISOString() })
        .eq("id", options.callupId)
        .eq("league_id", league.id)
        .in("status", ["open", "locked"]);
      if (callupError) throw new Error(`Erro ao vincular convocacao: ${callupError.message}`);
    }

    revalidatePath("/rodadas");
    revalidatePath("/admin/prelistas");
    revalidatePath("/convocacao");
    revalidatePath("/");
    revalidateTag("rounds", "max");
    return { success: true, roundId: round.id };

  } catch (err: any) {
    console.error("Erro em createRoundWithTeams:", err);
    return { success: false, error: err.message };
  }
}

export async function finishRound(roundId: string, paymentPix: string, paymentTotal: number, recipient?: { id?: string | null; name?: string | null }, options?: { expenseItemIds?: string[]; expectedVersion?: string }) {
  try {
    let pix = paymentPix.trim();
    const total = Number(paymentTotal);
    if (!Number.isFinite(total) || total <= 0) {
      return { success: false, error: "Informe um valor total valido para a pelada." };
    }

    if (total > 99999999.99) return { success: false, error: "O valor informado e muito alto." };

    const client = await getAdminClient();
    if (!client) return { success: false, error: "Somente administradores podem encerrar rodadas." };
    const selectedLeague = await getSelectedLeague();
    if (!selectedLeague) return { success: false, error: "Selecione uma pelada no lobby." };
    if (!recipient?.id && !pix) return { success: false, error: "Informe a chave PIX que recebera os pagamentos." };
    if (!recipient?.id && pix.length > 200) return { success: false, error: "A chave PIX deve ter no maximo 200 caracteres." };

    const api = await roundApiFor(client);
    if (api) {
      const result = await measureMatchStep("finish_round", "backend_finish", () => api.finishRound(selectedLeague.id, roundId, {
        paymentPix: pix,
        paymentTotal: total,
        recipientId: recipient?.id || null,
        recipientName: recipient?.name || null,
        expenseItemIds: options?.expenseItemIds || [],
        ...(options?.expectedVersion ? { expectedVersion: options.expectedVersion } : {}),
      }));
      let overallWarning: string | undefined;
      if (result.shouldRefreshOverall) {
        let refresh = await refreshFluidOverallSafely(`fechamento da rodada ${roundId}`);
        if (!refresh.success) refresh = await refreshFluidOverallSafely(`nova tentativa após fechamento da rodada ${roundId}`);
        if (!refresh.success) overallWarning = "A rodada foi encerrada e os pagamentos foram registrados, mas o OVR não foi atualizado. Consulte a administração do OVR para recalcular.";
      }
      if (result.archived) revalidatePath("/lobby");
      revalidatePath(`/rodadas/${roundId}`);
      revalidatePath("/rodadas");
      revalidatePath("/convocacao");
      revalidatePath("/", "layout");
      revalidatePath("/ranking");
      revalidatePath("/pagamentos");
      revalidatePath("/cartola", "layout");
      revalidateTag("rounds", "max");
      revalidateTag("ranking", "max");
      return { success: true, archived: result.archived, ...(overallWarning ? { overallWarning } : {}) };
    }

    const { data: scopedRound } = await client.from("rounds").select("id")
      .eq("id", roundId).eq("league_id", selectedLeague.id).maybeSingle();
    if (!scopedRound) return { success: false, error: "Rodada fora da pelada selecionada." };

    let recipientId: string | null = null;
    let recipientName = recipient?.name?.trim() || null;
    if (recipient?.id) {
      const { data: preset } = await client.from("payment_recipients").select("id, name, pix_key, is_active")
        .eq("id", recipient.id).eq("league_id", selectedLeague.id).eq("is_active", true).maybeSingle();
      if (!preset) return { success: false, error: "O PIX escolhido não está disponível." };
      recipientId = preset.id;
      recipientName = preset.name;
      pix = preset.pix_key;
    }
    if (!pix) return { success: false, error: "Informe a chave PIX que recebera os pagamentos." };
    if (pix.length > 200) return { success: false, error: "A chave PIX deve ter no maximo 200 caracteres." };

    const { data: originalRound, error: originalRoundError } = await client
      .from("rounds")
      .select("status, round_type, created_at, payment_pix, payment_total, payment_recipient_id, payment_recipient_name")
      .eq("id", roundId)
      .single();
    if (originalRoundError || !originalRound) {
      throw new Error(originalRoundError?.message || "Rodada não encontrada.");
    }
    const { data: fantasyRoundForClose } = await client.from("fantasy_rounds")
      .select("id").eq("round_id", roundId).maybeSingle();
    if (selectedLeague.featureTier === "complete" && originalRound.round_type === "official" && !fantasyRoundForClose) {
      const { data: leagueMode } = await client.from("leagues").select("full_enabled_at")
        .eq("id", selectedLeague.id).single();
      const createdAfterUpgrade = !leagueMode?.full_enabled_at
        || new Date(originalRound.created_at).getTime() >= new Date(leagueMode.full_enabled_at).getTime();
      if (createdAfterUpgrade) throw new Error("O Cartola desta rodada não foi criado. Corrija antes de encerrá-la.");
    }

    // Consolida as estatísticas antes de encerrar. Se esta etapa falhar, a rodada
    // continua ativa em vez de ficar finalizada com o Cartola vazio.
    const { calculateRoundStats } = await import("./stats");
    const statsResult = await calculateRoundStats(roundId);
    if (!statsResult.success) {
      throw new Error(`Não foi possível consolidar as estatísticas da rodada: ${statsResult.error || "erro desconhecido"}`);
    }

    const { data: financialSnapshot, error: financialError } = await finalizeRoundFinancials(client, {
      roundId,
      leagueId: selectedLeague.id,
      paymentPix: pix,
      paymentTotal: total,
      recipientId,
      recipientName,
      expenseItemIds: options?.expenseItemIds || [],
    });
    if (financialError || !financialSnapshot) {
      throw new Error(`Não foi possível encerrar a cobrança da rodada: ${financialError?.message || "estado financeiro indisponível"}`);
    }

    const { data: fantasyTest } = await client.from("fantasy_test_sessions").select("id").eq("round_id", roundId).maybeSingle();
    const { error: fantasyError } = fantasyRoundForClose || fantasyTest
      ? await client.rpc(fantasyTest ? "process_fantasy_test_round" : "process_fantasy_round", { p_round_id: roundId })
      : { error: null };
    if (fantasyError) {
      // A atualização da rodada e o RPC são requisições diferentes. Se o Cartola
      // falhar, restaura o estado anterior para o ADM poder corrigir e tentar de novo.
      const { error: rollbackError } = await restoreRoundFinancials(client, {
        roundId,
        leagueId: selectedLeague.id,
        originalState: financialSnapshot,
      });
      if (rollbackError) {
        throw new Error(`O Cartola não foi processado (${fantasyError.message}) e não foi possível restaurar a rodada (${rollbackError.message}).`);
      }
      throw new Error(`O Cartola não foi processado e a rodada foi restaurada para nova tentativa: ${fantasyError.message}`);
    }

    // Gerar pacotes de recompensa V3 para participantes da rodada oficial finalizada
    if (fantasyRoundForClose && !fantasyTest) {
      try {
        const { generatePacksForFinishedRound } = await import("./fantasy-cards");
        await generatePacksForFinishedRound(roundId);
      } catch (packErr) {
        console.error("Erro ao gerar pacotes da rodada:", packErr);
      }
    }

    let overallWarning: string | undefined;
    if (!fantasyTest && originalRound.status !== "finished") {
      let refresh = await refreshFluidOverallSafely(`fechamento da rodada ${roundId}`);
      if (!refresh.success) refresh = await refreshFluidOverallSafely(`nova tentativa após fechamento da rodada ${roundId}`);
      if (!refresh.success) overallWarning = "A rodada foi encerrada e os pagamentos foram registrados, mas o OVR não foi atualizado. Consulte a administração do OVR para recalcular.";
    }

    let archived = false;
    if (selectedLeague.featureTier === "quick") {
      const { data: archiveResult, error: archiveError } = await client.rpc("archive_quick_league", {
        p_league_id: selectedLeague.id,
      });
      if (archiveError) {
        console.error("Rodada encerrada, mas a pelada descartável não foi arquivada:", archiveError);
      } else {
        archived = archiveResult === true;
        revalidatePath("/lobby");
      }
    }

    revalidatePath(`/rodadas/${roundId}`);
    revalidatePath("/rodadas");
    revalidatePath("/convocacao");
    revalidatePath("/", "layout");
    revalidatePath("/ranking");
    revalidatePath("/pagamentos");
    revalidatePath("/cartola", "layout");
    revalidateTag("rounds", "max");
    revalidateTag("ranking", "max");
    return { success: true, archived, ...(overallWarning ? { overallWarning } : {}) };
  } catch (err: any) {
    console.error("Erro ao encerrar rodada:", err);
    return { success: false, error: err.message };
  }
}

async function refreshRoundCorrection(
  client: Awaited<ReturnType<typeof getAdminClient>>,
  roundId: string,
  fantasyFailurePrefix: string,
  overallReason: string,
) {
  if (!client) throw new Error("Somente administradores podem corrigir a rodada.");
  const { calculateRoundStats } = await import("./stats");
  const stats = await calculateRoundStats(roundId);
  if (!stats.success) throw new Error(stats.error || "Não foi possível recalcular as estatísticas.");
  const { data: fantasyRound } = await client.from("fantasy_rounds").select("id").eq("round_id", roundId).maybeSingle();
  if (fantasyRound) {
    const { error: fantasyError } = await client.rpc("reprocess_fantasy_from_round", { p_round_id: roundId });
    if (fantasyError) throw new Error(`${fantasyFailurePrefix}: ${fantasyError.message}`);
  }
  await refreshFluidOverallSafely(overallReason);
}

export async function transferRoundPlayerIdentity(roundId: string, sourcePlayerId: string, targetPlayerId: string) {
  try {
    const client = await getAdminClient();
    if (!client) return { success: false, error: "Somente administradores podem corrigir participantes." };
    const league = await getSelectedLeague();
    if (league) {
      const api = await roundApiFor(client);
      if (api) {
        await api.transferRoundPlayerIdentity(league.id, roundId, sourcePlayerId, targetPlayerId);
        await refreshRoundCorrection(
          client,
          roundId,
          "Participação transferida, mas o Cartola precisa ser reprocessado",
          `transferência de participante na rodada ${roundId}`,
        );
        revalidatePath(`/rodadas/${roundId}`);
        revalidatePath("/ranking");
        revalidatePath("/cartola", "layout");
        return { success: true };
      }
    }

    if (!(await isRoundInSelectedLeague(client, roundId))) return { success: false, error: "Rodada fora da pelada selecionada." };
    const { error } = await client.rpc("transfer_round_player_identity", {
      p_round_id: roundId,
      p_source_player_id: sourcePlayerId,
      p_target_player_id: targetPlayerId,
    });
    if (error) throw new Error(error.message);
    await refreshRoundCorrection(
      client,
      roundId,
      "Participação transferida, mas o Cartola precisa ser reprocessado",
      `transferência de participante na rodada ${roundId}`,
    );
    revalidatePath(`/rodadas/${roundId}`);
    revalidatePath("/ranking");
    revalidatePath("/cartola", "layout");
    return { success: true };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

export async function zeroPlayerRoundPoints(roundId: string, playerId: string, reason: string) {
  try {
    const client = await getAdminClient();
    if (!client) return { success: false, error: "Somente administradores podem corrigir pontuação." };
    const league = await getSelectedLeague();
    if (league) {
      const api = await roundApiFor(client);
      if (api) {
        await api.zeroPlayerRoundPoints(league.id, roundId, playerId, reason);
        await refreshRoundCorrection(
          client,
          roundId,
          "Pontuação corrigida, mas o Cartola precisa ser reprocessado",
          `correção de pontuação na rodada ${roundId}`,
        );
        revalidatePath(`/rodadas/${roundId}`);
        revalidatePath("/ranking");
        revalidatePath("/jogadores");
        revalidatePath(`/jogadores/${playerId}`);
        revalidatePath("/cartola", "layout");
        revalidatePath("/");
        return { success: true };
      }
    }
    if (!(await isRoundInSelectedLeague(client, roundId))) return { success: false, error: "Rodada fora da pelada selecionada." };
    const { error } = await client.rpc("zero_player_round_points", {
      p_round_id: roundId,
      p_player_id: playerId,
      p_reason: reason.trim() || "Jogador não participou da rodada",
    });
    if (error) throw new Error(error.message);
    await refreshRoundCorrection(
      client,
      roundId,
      "Pontuação corrigida, mas o Cartola precisa ser reprocessado",
      `correção de pontuação na rodada ${roundId}`,
    );

    revalidatePath(`/rodadas/${roundId}`);
    revalidatePath("/ranking");
    revalidatePath("/jogadores");
    revalidatePath(`/jogadores/${playerId}`);
    revalidatePath("/cartola", "layout");
    revalidatePath("/");
    return { success: true };
  } catch (error: any) {
    return { success: false, error: error.message || "Não foi possível zerar a pontuação." };
  }
}

export async function addRoundEmergencySubstitute(roundId: string, outPlayerId: string, inPlayerId: string, teamId: string) {
  try {
    const client = await getAdminClient();
    if (!client) return { success: false, error: "Somente administradores podem incluir substitutos." };
    const league = await getSelectedLeague();
    if (league) {
      const api = await roundApiFor(client);
      if (api) {
        await api.addRoundEmergencySubstitute(league.id, roundId, { outPlayerId, inPlayerId, teamId });
        revalidatePath(`/rodadas/${roundId}`);
        revalidatePath(`/rodadas/${roundId}/nova-partida`);
        revalidatePath("/convocacao");
        revalidatePath("/pagamentos");
        return { success: true };
      }
    }
    if (!(await isRoundInSelectedLeague(client, roundId))) return { success: false, error: "Rodada fora da pelada selecionada." };
    const { error } = await client.rpc("add_round_emergency_substitute", {
      p_round_id: roundId,
      p_out_player_id: outPlayerId,
      p_in_player_id: inPlayerId,
      p_team_id: teamId,
    });
    if (error) throw new Error(error.message);
    revalidatePath(`/rodadas/${roundId}`);
    revalidatePath(`/rodadas/${roundId}/nova-partida`);
    revalidatePath("/convocacao");
    revalidatePath("/pagamentos");
    return { success: true };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

export async function openCallupReplacementVacancy(roundId: string, outPlayerId: string) {
  try {
    const client = await getAdminClient();
    if (!client) return { success: false, error: "Somente administradores podem abrir vagas na convocação." };
    const league = await getSelectedLeague();
    if (league) {
      const api = await roundApiFor(client);
      if (api) {
        await api.openCallupReplacementVacancy(league.id, roundId, outPlayerId);
        revalidatePath(`/rodadas/${roundId}`);
        revalidatePath(`/rodadas/${roundId}/nova-partida`);
        revalidatePath("/convocacao");
        revalidatePath("/");
        revalidatePath("/admin/rodada");
        return { success: true };
      }
    }
    if (!(await isRoundInSelectedLeague(client, roundId))) return { success: false, error: "Rodada fora da pelada selecionada." };
    const { error } = await client.rpc("open_callup_replacement_vacancy", {
      p_round_id: roundId,
      p_out_player_id: outPlayerId,
    });
    if (error) throw new Error(error.message);

    revalidatePath(`/rodadas/${roundId}`);
    revalidatePath(`/rodadas/${roundId}/nova-partida`);
    revalidatePath("/convocacao");
    revalidatePath("/");
    revalidatePath("/admin/rodada");
    return { success: true };
  } catch (error: any) {
    return { success: false, error: error.message || "Não foi possível abrir a vaga na convocação." };
  }
}
