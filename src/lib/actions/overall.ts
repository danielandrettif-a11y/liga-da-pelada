"use server";

import { playerInMembership } from "@/lib/member-player";

import { revalidatePath } from "next/cache";
import { getAdminClient, getCurrentAccount } from "../auth";
import { calculatePlayerOveralls, parseOverallFormulaConfig, type OverallPlayer, type OverallRole } from "../overall";
import { buildOverallHistoryInput, buildPositionEvidence } from "../overall-history";
import { calculatePositionModel } from "../overall-position-model";
import { calculateExperimentalLineOveralls } from "../overall-v21-experiment";
import { getSelectedLeague } from "../league-context";
import { StatisticsApiError } from "@/modules/statistics/infrastructure/http-statistics-gateway";
import { getStatisticsApiSession } from "@/modules/statistics/infrastructure/statistics-api-session";

const FORMULA_KEY = "adaptive-v20-statistical-confidence";
const COMPARISON_FORMULA_KEY = "adaptive-v19-admin-fixed-profile";

function numberValue(value: unknown) {
  const result = Number(value || 0);
  return Number.isFinite(result) ? result : 0;
}

async function loadOverallHistory(client: any) {
  const league = await getSelectedLeague();
  if (!league) throw new Error("Escolha uma pelada para calcular o OVR.");

  const [{ data: members, error: membersError }, { data: roundIdsData, error: roundsError }] = await Promise.all([
    client.from("league_members")
      .select("member_category, is_selectable, player_profile, initial_player_profile, overall_traits, overall_seed_mode, players!inner(id, name, player_profile, initial_player_profile, overall_traits, overall_seed_mode, is_goalkeeper, is_selectable, member_category)")
      .eq("league_id", league.id),
    client.from("rounds").select("id").eq("league_id", league.id).eq("round_type", "official").eq("status", "finished")
      .order("date", { ascending: true }).order("created_at", { ascending: true }),
  ]);
  if (membersError) throw new Error(`Não foi possível carregar os membros da liga: ${membersError.message}`);
  if (roundsError) throw new Error(`Não foi possível carregar o histórico: ${roundsError.message}`);

  const rounds: any[] = [];
  for (const round of roundIdsData || []) {
    const { data, error } = await client.from("rounds").select(`
      id, number, date, created_at, round_type, status,
      player_round_stats (player_id, player_profile_locked, goals, assists, own_goals),
      matches (
        id, status, team_a_id, team_b_id, score_a, score_b,
        duration_seconds, timer_accumulated_seconds, eligibility_elapsed_offset_seconds,
        match_events (player_id, assist_player_id, team_id, is_own_goal, elapsed_seconds, minute, goalkeeper_a_player_id, goalkeeper_b_player_id),
        match_players (player_id, team_id, entered_elapsed_seconds, left_elapsed_seconds),
        match_goalkeepers (player_id, team_id),
        match_goalkeeper_stints (player_id, team_id, entered_elapsed_seconds, left_elapsed_seconds, selected_at)
      )
    `).eq("league_id", league.id).eq("id", round.id).eq("round_type", "official").eq("status", "finished").maybeSingle();
    if (error) throw new Error(`Não foi possível carregar o histórico da rodada: ${error.message}`);
    if (data) rounds.push(data);
  }

  const leaguePlayers = (members || [])
    .map((member: any) => {
      const player = playerInMembership(member);
      return player ? {
        ...player,
        player_profile: member.player_profile ?? player.player_profile,
        initial_player_profile: member.initial_player_profile ?? member.player_profile ?? player.initial_player_profile ?? player.player_profile,
        overall_traits: Array.isArray(member.overall_traits) ? member.overall_traits : player.overall_traits,
        overall_seed_mode: member.overall_seed_mode ?? player.overall_seed_mode,
      } : null;
    })
    .filter((player: any) => player?.member_category === "player");
  const officialPlayers: Array<OverallPlayer & { name: string }> = [...new Map(
    leaguePlayers.map((player: any) => [player.id, player]),
  ).values()]
    .map((player: any) => ({ id: player.id, name: player.name || "Jogador", playerProfile: player.player_profile, initialPlayerProfile: player.initial_player_profile || player.player_profile, overallTraits: Array.isArray(player.overall_traits) ? player.overall_traits : [], overallSeedMode: player.overall_seed_mode, isGoalkeeper: Boolean(player.is_goalkeeper) }));
  // Uma ou duas características são obrigatórias: na v20 elas distribuem o
  // orçamento de aceleração do OVR em 100% ou 60/40.
  const pendingPlayers = officialPlayers
    .filter((player) => (player.overallTraits || []).length < 1 || (player.overallTraits || []).length > 2)
    .map(({ id, name }) => ({ id, name }));
  const players = officialPlayers
    .filter((player) => (player.overallTraits || []).length >= 1 && (player.overallTraits || []).length <= 2)
    .map(({ name: _name, ...player }) => player) satisfies OverallPlayer[];
  const roundIds = (rounds || []).map((round: any) => round.id);
  const { data: overrides, error: overridesError } = roundIds.length
    ? await client.from("player_round_stat_overrides").select("round_id, player_id").in("round_id", roundIds).eq("override_type", "zero_points")
    : { data: [], error: null };
  if (overridesError) throw new Error(`Não foi possível carregar correções: ${overridesError.message}`);
  const history = { players, rounds: rounds || [], zeroPointOverrides: overrides || [] };
  return { ...buildOverallHistoryInput(history), positionEvidence: buildPositionEvidence(history), pendingPlayers, names: officialPlayers.map(({ id, name }) => ({ id, name })) };
}

/** Simulação temporária para administradores. Não grava nem publica notas. */
export async function getExperimentalOverallComparison() {
  const client = await getAdminClient();
  const league = await getSelectedLeague();
  if (!client || !league || league.role !== "admin") throw new Error("Somente administradores podem consultar esta comparação.");
  const database = client as any;
  const source = await loadOverallHistory(database);
  const { data: run, error: runError } = await database.from("overall_calculation_runs")
    .select("id, source_through_round_id").eq("league_id", league.id).eq("status", "published")
    .order("published_at", { ascending: false }).limit(1).maybeSingle();
  if (runError) throw new Error(`Não foi possível carregar o OVR publicado: ${runError.message}`);
  const { data: snapshots, error: snapshotsError } = run
    ? await database.from("player_overall_snapshots").select("player_id, overall, gol_overall").eq("calculation_run_id", run.id)
    : { data: [], error: null };
  if (snapshotsError) throw new Error(`Não foi possível carregar as notas publicadas: ${snapshotsError.message}`);
  const names = new Map(source.names.map(player => [player.id, player.name]));
  const published = new Map<string, { overall: number; gol_overall: number }>(
    (snapshots || []).map((row: any) => [row.player_id, row]),
  );
  const players = new Map(source.players.map(player => [player.id, player]));
  const models = [1, 1.25, 1.5].map(weight => new Map(calculatePositionModel(source.players, source.positionEvidence.evidence, source.rounds.length - 1, weight).map(row => [row.playerId, row])));
  return {
    throughRoundId: source.rounds.at(-1)?.id || null,
    publishedThroughRoundId: run?.source_through_round_id || null,
    coverage: { included: source.positionEvidence.includedMatches, excluded: source.positionEvidence.excludedMatches },
    rows: calculateExperimentalLineOveralls(source.players, source.rounds).map(row => ({
      ...row,
      name: names.get(row.playerId) || "Jogador",
      isGoalkeeper: Boolean(players.get(row.playerId)?.isGoalkeeper),
      published: published.has(row.playerId) ? Number(published.get(row.playerId)!.overall) : null,
      goalkeeper: published.has(row.playerId) ? Number(published.get(row.playerId)!.gol_overall) : null,
      positionModels: models.map(model => model.get(row.playerId) || null),
    })).sort((a, b) => a.name.localeCompare(b.name, "pt-BR")),
  };
}

type PositionMap = Record<OverallRole, number>;
type RecentRound = { date: string; goals: number; assists: number; goalsConceded: number; attackingScore: number; goalScore: number; assistScore: number; defensiveScore: number; timingQuality: "exact" | "fallback"; playedProfile: string | null; traitEvidence: PositionMap; positions: PositionMap };

export type OverallShadowAdminData = {
  latestRun: { id: string; status: string; created_at: string; completed_at: string | null; error_message: string | null; formulaLabel: string } | null;
  pendingPlayers: Array<{ id: string; name: string }>;
  snapshots: Array<{
    playerId: string; playerName: string; overall: number; def: number; alaMei: number; ata: number; gol: number; confidence: number;
    positionConfidence: PositionMap; provisional: boolean; stale: boolean; roundsPlayed: number; goals: number; assists: number;
    seedMode: "legacy_tag" | "observed"; recentRounds: RecentRound[];
    trend: "rising" | "steady" | "falling";
    positionTrends: Record<OverallRole, "rising" | "steady" | "falling">;
    effectiveProfile: "defensive" | "offensive";
    profileSource: "initial" | "overall";
    comparison: { overallDelta: number; defDelta: number; alaMeiDelta: number; ataDelta: number; golDelta: number } | null;
  }>;
};

export async function getOverallShadowAdminData(): Promise<OverallShadowAdminData | null> {
  const session = await getStatisticsApiSession();
  if (session) {
    const league = await getSelectedLeague();
    if (!league) return null;
    try {
      return await session.gateway.getOverallShadowAdminData(league.id);
    } catch (error) {
      if (!(error instanceof StatisticsApiError) || error.statusCode !== 404) throw error;
    }
  }
  const client = await getAdminClient();
  const league = await getSelectedLeague();
  if (!client || !league || league.role !== "admin") return null;
  const database = client as any;
  const { data: formula, error: formulaError } = await database.from("overall_formula_versions").select("id, label").eq("key", FORMULA_KEY).maybeSingle();
  if (formulaError) throw new Error(`Não foi possível carregar a fórmula: ${formulaError.message}`);
  if (!formula) return { latestRun: null, snapshots: [], pendingPlayers: [] };
  const source = await loadOverallHistory(database);
  const { data: latestRun, error: runError } = await database.from("overall_calculation_runs")
    .select("id, status, created_at, completed_at, error_message").eq("formula_version_id", formula.id)
    .eq("league_id", league.id)
    .in("status", ["succeeded", "published", "failed"]).order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (runError) throw new Error(`Não foi possível carregar o modo sombra: ${runError.message}`);
  if (!latestRun) return { latestRun: null, snapshots: [], pendingPlayers: source.pendingPlayers };
  const { data: comparisonFormula } = await database
    .from("overall_formula_versions")
    .select("id")
    .eq("key", COMPARISON_FORMULA_KEY)
    .maybeSingle();
  const { data: comparisonRun } = comparisonFormula
    ? await database.from("overall_calculation_runs").select("id")
      .eq("formula_version_id", comparisonFormula.id).in("status", ["succeeded", "published"])
      .eq("league_id", league.id)
      .order("created_at", { ascending: false }).limit(1).maybeSingle()
    : { data: null };
  const [{ data: rows, error: snapshotsError }, { data: breakdownRows, error: breakdownError }, { data: comparisonRows }] = await Promise.all([
    database.from("player_overall_snapshots").select("player_id, overall, def_overall, ala_mei_overall, ata_overall, gol_overall, confidence, rounds_played, is_provisional, is_stale, data_quality, player:player_id(name)").eq("calculation_run_id", latestRun.id).order("overall", { ascending: false }),
    database.from("player_overall_round_breakdowns").select("player_id, round_date, round_index, goals, assists, goals_conceded, attacking_score, goal_score, assist_score, defensive_score, timing_quality, played_profile, trait_evidence, positions").eq("calculation_run_id", latestRun.id).order("round_index", { ascending: false }),
    comparisonRun
      ? database.from("player_overall_snapshots").select("player_id, overall, def_overall, ala_mei_overall, ata_overall, gol_overall").eq("calculation_run_id", comparisonRun.id)
      : Promise.resolve({ data: [] }),
  ]);
  if (snapshotsError) throw new Error(`Não foi possível carregar os OVRs: ${snapshotsError.message}`);
  if (breakdownError) throw new Error(`Não foi possível carregar a explicação dos OVRs: ${breakdownError.message}`);
  const roundsByPlayer = new Map<string, any[]>();
  for (const row of breakdownRows || []) {
    const current = roundsByPlayer.get(row.player_id) || [];
    if (current.length < 8) current.push(row);
    roundsByPlayer.set(row.player_id, current);
  }
  const comparisonByPlayer = new Map((comparisonRows || []).map((row: any) => [row.player_id, row]));
  return {
    latestRun: { ...latestRun, formulaLabel: formula.label },
    pendingPlayers: source.pendingPlayers,
    snapshots: (rows || []).map((row: any) => ({
      playerId: row.player_id, playerName: row.player?.name || "Jogador", overall: numberValue(row.overall), def: numberValue(row.def_overall), alaMei: numberValue(row.ala_mei_overall), ata: numberValue(row.ata_overall), gol: numberValue(row.gol_overall), confidence: numberValue(row.confidence),
      positionConfidence: row.data_quality?.position_confidence || { DEF: 0, ALA_MEI: 0, ATA: 0, GOL: 0 }, provisional: Boolean(row.is_provisional), stale: Boolean(row.is_stale), roundsPlayed: numberValue(row.rounds_played), goals: numberValue(row.data_quality?.scout_totals?.goals), assists: numberValue(row.data_quality?.scout_totals?.assists), seedMode: row.data_quality?.seed_mode === "legacy_tag" ? "legacy_tag" : "observed",
      trend: row.data_quality?.overall_trend === "rising" || row.data_quality?.overall_trend === "falling" ? row.data_quality.overall_trend : "steady",
      positionTrends: Object.fromEntries((["DEF", "ALA_MEI", "ATA", "GOL"] as OverallRole[]).map((role) => [role, row.data_quality?.position_trends?.[role] === "rising" || row.data_quality?.position_trends?.[role] === "falling" ? row.data_quality.position_trends[role] : "steady"])) as Record<OverallRole, "rising" | "steady" | "falling">,
      effectiveProfile: row.data_quality?.effective_profile === "defensive" ? "defensive" : "offensive",
      profileSource: row.data_quality?.profile_source === "overall" ? "overall" : "initial",
      recentRounds: (roundsByPlayer.get(row.player_id) || []).map((item) => ({ date: item.round_date, goals: numberValue(item.goals), assists: numberValue(item.assists), goalsConceded: numberValue(item.goals_conceded), attackingScore: numberValue(item.attacking_score), goalScore: numberValue(item.goal_score), assistScore: numberValue(item.assist_score), defensiveScore: numberValue(item.defensive_score), timingQuality: item.timing_quality === "exact" ? "exact" : "fallback", playedProfile: item.played_profile || null, traitEvidence: item.trait_evidence || { DEF: 0, ALA_MEI: 0, ATA: 0, GOL: 0 }, positions: item.positions || { DEF: 0, ALA_MEI: 0, ATA: 0, GOL: 0 } })),
      comparison: (() => {
        const previous = comparisonByPlayer.get(row.player_id) as any;
        return previous ? {
          overallDelta: numberValue(row.overall) - numberValue(previous.overall),
          defDelta: numberValue(row.def_overall) - numberValue(previous.def_overall),
          alaMeiDelta: numberValue(row.ala_mei_overall) - numberValue(previous.ala_mei_overall),
          ataDelta: numberValue(row.ata_overall) - numberValue(previous.ata_overall),
          golDelta: numberValue(row.gol_overall) - numberValue(previous.gol_overall),
        } : null;
      })(),
    })),
  };
}

/** Gera um rascunho auditável. Nunca publica OVR, muda ranking ou altera sorteio. */
export async function recalculateOverallShadow() {
  const session = await getStatisticsApiSession();
  if (session) {
    const league = await getSelectedLeague();
    if (!league) return { success: false, error: "Escolha uma pelada para calcular o OVR." };
    try {
      const result = await session.gateway.recalculateOverallShadow(league.id);
      if (result.success) revalidatePath("/admin/overall");
      return result;
    } catch (error) {
      if (!(error instanceof StatisticsApiError) || error.statusCode !== 404) throw error;
    }
  }
  return recalculateOverallFromDatabase();
}

async function recalculateOverallFromDatabase() {
  const account = await getCurrentAccount();
  const client = await getAdminClient();
  const league = await getSelectedLeague();
  if (!client || !account.user || !league || league.role !== "admin") return { success: false, error: "Somente administradores podem recalcular o OVR." };
  const database = client as any;
  let runId: string | null = null;
  try {
    const { data: formula, error: formulaError } = await database.from("overall_formula_versions").select("id, config").eq("key", FORMULA_KEY).single();
    if (formulaError || !formula) throw new Error("A fórmula v20 não foi encontrada. Confirme a migration 242.");
    const source = await loadOverallHistory(database);
    const latestRound = [...source.rounds].filter((round) => round.roundType === "official" && round.status === "finished").at(-1);
    const { data: run, error: runError } = await database.from("overall_calculation_runs").insert({ league_id: league.id, formula_version_id: formula.id, status: "processing", source_through_round_id: latestRound?.id || null, started_at: new Date().toISOString(), created_by: account.user.id }).select("id").single();
    if (runError || !run) throw new Error(runError?.code === "23505" ? "Já existe um cálculo de OVR em andamento. Aguarde ele terminar." : runError?.message || "Não foi possível criar a execução de OVR.");
    runId = run.id;
    const parsedFormula = parseOverallFormulaConfig(formula.config);
    const calculation = calculatePlayerOveralls(source.players, source.rounds, parsedFormula);
    const rows = calculation.snapshots.map((snapshot) => ({
      calculation_run_id: runId, player_id: snapshot.playerId, overall: snapshot.overall, def_overall: snapshot.positions.DEF.value, ala_mei_overall: snapshot.positions.ATA.value, ata_overall: snapshot.positions.ATA.value, gol_overall: snapshot.positions.GOL.value,
      confidence: Math.max(snapshot.positions.DEF.confidence, snapshot.positions.ALA_MEI.confidence, snapshot.positions.ATA.confidence), rounds_played: snapshot.roundsPlayed, goalkeeper_rounds: snapshot.goalkeeperRounds, goalkeeper_games: snapshot.goalkeeperGames, is_provisional: snapshot.isProvisional, is_stale: snapshot.isStale, last_round_id: snapshot.lastRoundId,
      data_quality: { mode: "shadow", goal_timing: parsedFormula.allConcededGoalTimingEnabled ? "all_conceded_goals_with_legacy_fallback" : "first_conceded_goal_with_legacy_fallback", scoring_unit: "weekly_round_with_per_seven_minute_attack_rates", characteristics: "admin_fixed_profile_with_distributed_trait_boost", seed_mode: "disabled_in_v5", effective_profile: snapshot.effectiveProfile, profile_source: "admin_fixed", scout_totals: snapshot.scoutTotals, position_confidence: Object.fromEntries(Object.entries(snapshot.positions).map(([role, position]) => [role, position.confidence])), overall_trend: snapshot.trend, position_trends: snapshot.positionTrends },
    }));
    if (rows.length) {
      const { error } = await database.from("player_overall_snapshots").insert(rows);
      if (error) throw new Error(`Não foi possível gravar os OVRs: ${error.message}`);
    }
    if (calculation.breakdowns.length) {
      const { error } = await database.from("player_overall_round_breakdowns").insert(calculation.breakdowns.map((item) => ({ calculation_run_id: runId, player_id: item.playerId, round_id: item.roundId, round_date: item.roundDate, round_index: item.roundIndex, goals: item.goals, assists: item.assists, own_goals: item.ownGoals, goals_conceded: item.goalsConceded, attacking_score: item.attackingScore, goal_score: item.goalScore, assist_score: item.assistScore, defensive_score: item.defensiveScore, timing_quality: item.timingQuality, played_profile: item.playedProfile, profile_decision_source: item.profileSource, profile_appearance_number: item.appearanceNumber, profile_def_overall: item.profileDefOverall, profile_ata_overall: item.profileAtaOverall, role_evidence: item.roleEvidence, trait_evidence: item.traitEvidence, positions: item.positions, position_confidence: item.confidence })));
      if (error) throw new Error(`Não foi possível gravar a auditoria das rodadas: ${error.message}`);
    }
    const { error: finishError } = await database.from("overall_calculation_runs").update({ status: "succeeded", completed_at: new Date().toISOString() }).eq("id", runId).eq("league_id", league.id);
    if (finishError) throw new Error(`OVRs calculados, mas a execução não foi concluída: ${finishError.message}`);
    revalidatePath("/admin/overall");
    return { success: true, runId, players: rows.length, pendingPlayers: source.pendingPlayers.length, rounds: source.rounds.length };
  } catch (error: any) {
    if (runId) await database.from("overall_calculation_runs").update({ status: "failed", completed_at: new Date().toISOString(), error_message: error.message || "Erro desconhecido" }).eq("id", runId).eq("league_id", league.id);
    return { success: false, error: error.message || "Não foi possível calcular os OVRs." };
  }
}

export async function publishOverallShadow(runId: string) {
  const session = await getStatisticsApiSession();
  if (session) {
    const league = await getSelectedLeague();
    if (!league) return { success: false, error: "Escolha uma pelada para publicar o OVR." };
    try {
    const result = await session.gateway.publishOverallShadow(league.id, runId);
    if (result.success) {
      revalidatePath("/admin/overall");
      revalidatePath("/ranking");
      revalidatePath("/jogadores", "layout");
      revalidatePath("/cartola", "layout");
      revalidatePath("/rodadas", "layout");
      revalidatePath("/convocacao", "layout");
      revalidatePath("/admin", "layout");
    }
    return result;
    } catch (error) {
      if (!(error instanceof StatisticsApiError) || error.statusCode !== 404) throw error;
    }
  }
  return publishOverallFromDatabase(runId);
}

async function publishOverallFromDatabase(runId: string) {
  const account = await getCurrentAccount();
  const client = await getAdminClient();
  const league = await getSelectedLeague();
  if (!client || !account.user || !league || league.role !== "admin") return { success: false, error: "Somente administradores podem publicar o OVR." };
  const database = client as any;
  const { data: formula } = await database.from("overall_formula_versions").select("id").eq("key", FORMULA_KEY).maybeSingle();
  if (!formula) return { success: false, error: "A fórmula v20 não foi encontrada." };
  const { data: run } = await database.from("overall_calculation_runs").select("id, status, formula_version_id").eq("id", runId).eq("league_id", league.id).maybeSingle();
  if (!run || run.formula_version_id !== formula.id || run.status !== "succeeded") return { success: false, error: "Escolha um rascunho v20 concluído e ainda não publicado." };
  const { error } = await database.from("overall_calculation_runs").update({ status: "published", published_at: new Date().toISOString() }).eq("id", runId).eq("league_id", league.id).eq("status", "succeeded");
  if (error) {
    await database.from("overall_calculation_runs").update({
      status: "failed",
      completed_at: new Date().toISOString(),
      error_message: `Falha ao publicar a v20: ${error.message}`,
    }).eq("id", runId).eq("league_id", league.id).eq("status", "succeeded");
    return { success: false, error: error.message };
  }
  revalidatePath("/admin/overall");
  revalidatePath("/ranking");
  revalidatePath("/jogadores", "layout");
  revalidatePath("/cartola", "layout");
  revalidatePath("/rodadas", "layout");
  revalidatePath("/convocacao", "layout");
  revalidatePath("/admin", "layout");
  return { success: true };
}

/** Fecha o ciclo automático sem tornar a finalização da rodada dependente do OVR. */
export async function recalculateAndPublishFluidOverall() {
  const session = await getStatisticsApiSession();
  if (session) {
    const league = await getSelectedLeague();
    if (!league) return { success: false, error: "Escolha uma pelada para calcular o OVR." };
    const result = await session.gateway.recalculateAndPublishFluidOverall(league.id);
    if (result.success) {
      revalidatePath("/admin/overall");
      revalidatePath("/ranking");
      revalidatePath("/jogadores", "layout");
      revalidatePath("/cartola", "layout");
      revalidatePath("/rodadas", "layout");
      revalidatePath("/convocacao", "layout");
      revalidatePath("/admin", "layout");
    }
    return result;
  }
  return recalculateAndPublishOverallFromDatabase();
}

async function recalculateAndPublishOverallFromDatabase() {
  const recalculation = await recalculateOverallFromDatabase();
  if (!recalculation.success || !recalculation.runId) return recalculation;
  const publication = await publishOverallFromDatabase(recalculation.runId);
  return publication.success
    ? { ...recalculation, published: true }
    : { success: false, error: publication.error, runId: recalculation.runId };
}

export async function refreshFluidOverallSafely(reason: string) {
  try {
    const session = await getStatisticsApiSession();
    if (session) {
      const league = await getSelectedLeague();
      if (!league) return { success: false, error: "Escolha uma pelada para calcular o OVR." };
      try {
        const result = await session.gateway.refreshFluidOverallSafely(league.id, reason);
        if (result.success) {
          revalidatePath("/admin/overall");
          revalidatePath("/ranking");
          revalidatePath("/jogadores", "layout");
          revalidatePath("/cartola", "layout");
          revalidatePath("/rodadas", "layout");
          revalidatePath("/convocacao", "layout");
          revalidatePath("/admin", "layout");
        }
        return result;
      } catch (error) {
        // Some backends expose the statistics API without the Overall routes.
        if (!(error instanceof StatisticsApiError) || error.statusCode !== 404) throw error;
      }
    }

    const result = await recalculateAndPublishOverallFromDatabase();
    if (!result.success) console.error(`Falha ao atualizar OVR com tags fixas (${reason}):`, result.error);
    return result;
  } catch (error) {
    console.error(`Falha ao atualizar OVR com tags fixas (${reason}):`, error);
    return { success: false, error: "Não foi possível atualizar o OVR." };
  }
}
