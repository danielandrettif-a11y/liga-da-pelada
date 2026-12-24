"use server";

import { revalidatePath, revalidateTag } from "next/cache";
import { getCurrentAccount } from "@/lib/auth";
import { getSelectedLeague } from "@/lib/league-context";
import { drawRandomTournamentTeams, validateTournamentTeams } from "@/lib/tournament";
import { drawTournamentPlayers } from "./tournament-ratings";

export async function readTournament(roundId: string) {
  const [account, league] = await Promise.all([getCurrentAccount(), getSelectedLeague()]);
  if (!league) return null;
  const { data, error } = await account.client.from("tournaments").select("finalists, draw_order, rounds!inner(league_id, matches(id, tournament_phase))")
    .eq("round_id", roundId).eq("rounds.league_id", league.id).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return null;
  const round = Array.isArray(data.rounds) ? data.rounds[0] : data.rounds;
  return {
    finalists: data.finalists as string[] | null,
    drawOrder: data.draw_order as string[] | null,
    phases: Object.fromEntries((round?.matches || []).map((match: { id: string; tournament_phase: string }) => [match.id, match.tournament_phase])),
  };
}

export async function createTournament(input: {
  playerIds: string[];
  teamCount: number;
  teamSize: number;
  date: string;
  callupId: string | null;
  requestId: string;
  duration: number;
  goals: number;
  mode?: "balanced" | "random" | "manual";
  teams?: string[][];
}) {
  const [account, league] = await Promise.all([getCurrentAccount(), getSelectedLeague()]);
  if (!account.isAdmin || league?.role !== "admin") return { error: "Acesso restrito ao ADM." };
  if (!league.isTournamentMode) return { error: "Abra o modo Torneio pelo lobby." };
  if (!Number.isInteger(input.teamSize) || input.teamSize < 5 || input.teamSize > 10 ||
      input.playerIds.length < input.teamCount * (input.teamSize - 1) ||
      input.playerIds.length > input.teamCount * input.teamSize) {
    return { error: "Ajuste a quantidade de presentes, times e jogadores por time." };
  }
  const { data: details, error: detailsError } = await account.client.from("leagues").select("tournament_start_time").eq("id", league.id).single();
  if (detailsError) return { error: "Não foi possível consultar o horário do torneio." };
  const rules = await updateTournamentRules(input.duration, input.goals);
  if (rules.error) return { error: rules.error };
  const mode = input.mode || "balanced";
  let teams: string[][];
  if (mode === "balanced") {
    const draw = await drawTournamentPlayers(input.playerIds, input.teamCount);
    if (!draw.success || !draw.teams) return { error: draw.error || "Não foi possível sortear os times." };
    teams = draw.teams;
  } else if (mode === "random") {
    try { teams = drawRandomTournamentTeams(input.playerIds, input.teamCount); }
    catch { return { error: "Lista de jogadores inválida." }; }
  } else if (mode === "manual" && input.teams) {
    teams = input.teams;
  } else return { error: "Escolha um modo de sorteio válido." };
  const invalidTeams = validateTournamentTeams(input.playerIds, teams, input.teamCount, input.teamSize);
  if (invalidTeams) return { error: invalidTeams };
  const { data, error } = await account.client.rpc("create_tournament_round_with_mode", {
    p_league: league.id, p_date: input.date, p_start: details?.tournament_start_time || "08:00",
    p_team_size: input.teamSize, p_teams: teams, p_callup: input.callupId, p_request: input.requestId, p_mode: mode,
  });
  if (error) return { error: error.message };
  revalidatePath("/mais/torneios");
  revalidatePath("/rodadas");
  revalidatePath("/convocacao");
  revalidateTag("rounds", "max");
  return { roundId: data as string };
}

export async function openTournamentFinal(roundId: string) {
  const [account, tournament] = await Promise.all([getCurrentAccount(), readTournament(roundId)]);
  if (!account.isAdmin || !tournament) return { error: "Acesso restrito ao ADM." };
  const { error } = await account.client.rpc("open_tournament_final", { p_round: roundId });
  if (error) return { error: error.message };
  revalidatePath(`/rodadas/${roundId}`);
  revalidateTag("rounds", "max");
  return {};
}

export async function updateTournamentRules(duration: number, goals: number): Promise<{ error?: string }> {
  const [account, league] = await Promise.all([getCurrentAccount(), getSelectedLeague()]);
  if (!account.isAdmin || league?.role !== "admin" || !league.isTournamentMode) return { error: "Acesso restrito ao administrador do torneio." };
  if (!Number.isInteger(duration) || duration < 1 || duration > 90 || !Number.isInteger(goals) || goals < 0 || goals > 20) {
    return { error: "Escolha duração de 1 a 90 minutos e meta de 0 a 20 gols." };
  }
  const { error } = await account.client.rpc("update_tournament_match_rules", {
    p_league_id: league.id, p_duration: duration, p_goals: goals,
  });
  if (error) return { error: error.message };
  revalidatePath("/mais");
  revalidatePath("/mais/torneios");
  return {};
}

export async function renameTournamentTeam(roundId: string, teamId: string, name: string) {
  const [account, league] = await Promise.all([getCurrentAccount(), getSelectedLeague()]);
  if (!account.user || !account.isAdmin || league?.role !== "admin" || !league.isTournamentMode) return { error: "Acesso restrito ao ADM do torneio." };
  const normalized = name.trim().replace(/\s+/g, " ");
  if (!normalized || normalized.length > 40) return { error: "Informe um nome de até 40 caracteres." };
  const { data: round } = await account.client.from("rounds").select("id").eq("id", roundId).eq("league_id", league.id).maybeSingle();
  if (!round) return { error: "Torneio não encontrado." };
  const { data, error } = await account.client.from("teams").update({ name: normalized }).eq("id", teamId).eq("round_id", roundId).select("id").maybeSingle();
  if (error || !data) return { error: error?.message || "Time não encontrado." };
  revalidatePath(`/rodadas/${roundId}`);
  revalidateTag("rounds", "max");
  return {};
}

export async function swapTournamentPlayers(roundId: string, playerAId: string, playerBId: string) {
  const [account, league] = await Promise.all([getCurrentAccount(), getSelectedLeague()]);
  if (!account.user || !account.isAdmin || league?.role !== "admin" || !league.isTournamentMode) return { error: "Acesso restrito ao ADM do torneio." };
  const { data: round } = await account.client.from("rounds").select("id").eq("id", roundId).eq("league_id", league.id).maybeSingle();
  if (!round) return { error: "Torneio não encontrado." };
  const { error } = await account.client.rpc("swap_round_team_players", { p_round_id: roundId, p_player_a_id: playerAId, p_player_b_id: playerBId });
  if (error) return { error: error.message };
  revalidatePath(`/rodadas/${roundId}`);
  revalidateTag("rounds", "max");
  return {};
}

export async function startTournamentDraft(input: { playerIds: string[]; captains: string[]; teamSize: number; date: string; requestId: string; duration: number; goals: number; callupId: string | null }): Promise<{ error?: string; draftId?: string }> {
  const [account, league] = await Promise.all([getCurrentAccount(), getSelectedLeague()]);
  if (!account.user || !account.isAdmin || !league?.isTournamentMode || league.role !== "admin") return { error: "Acesso restrito ao ADM do torneio." };
  const { data: details, error: detailsError } = await account.client.from("leagues").select("tournament_start_time").eq("id", league.id).single();
  if (detailsError) return { error: "Não foi possível consultar o horário do torneio." };
  const rules = await updateTournamentRules(input.duration, input.goals);
  if (rules.error) return rules;
  const { data, error } = await account.client.rpc("start_tournament_draft", { p_league: league.id, p_request: input.requestId, p_date: input.date, p_start: details?.tournament_start_time || "08:00", p_team_size: input.teamSize, p_players: input.playerIds, p_captains: input.captains, p_callup: input.callupId });
  if (error) return { error: error.message };
  revalidatePath("/", "layout"); return { draftId: String(data) };
}
export async function pickTournamentDraftPlayer(draftId: string, playerId: string) {
  const [account, league] = await Promise.all([getCurrentAccount(), getSelectedLeague()]);
  if (!account.user || !league?.isTournamentMode) return { error: "Entre no torneio para escolher." };
  const { error } = await account.client.rpc("pick_tournament_draft_player", { p_draft: draftId, p_player: playerId });
  if (error) return { error: error.message };
  revalidatePath("/torneio/draft"); return {};
}
export async function finishTournamentDraft(draftId: string): Promise<{ error?: string; roundId?: string }> {
  const [account, league] = await Promise.all([getCurrentAccount(), getSelectedLeague()]);
  if (!account.user || !account.isAdmin || !league?.isTournamentMode || league.role !== "admin") return { error: "Acesso restrito ao ADM do torneio." };
  const { data, error } = await account.client.rpc("finish_tournament_draft", { p_draft: draftId });
  if (error) return { error: error.message };
  revalidatePath("/", "layout"); return { roundId: String(data) };
}

export async function cancelTournamentDraft(draftId: string): Promise<{ error?: string }> {
  const [account, league] = await Promise.all([getCurrentAccount(), getSelectedLeague()]);
  if (!account.user || !account.isAdmin || !league?.isTournamentMode || league.role !== "admin") return { error: "Acesso restrito ao ADM do torneio." };
  const { error } = await account.client.rpc("cancel_tournament_draft", { p_draft: draftId });
  if (error) return { error: error.message };
  revalidatePath("/", "layout"); return {};
}

export async function resetTournament(redraw: boolean): Promise<{ error?: string; roundId?: string }> {
  const [account, league] = await Promise.all([getCurrentAccount(), getSelectedLeague()]);
  if (!account.isAdmin || league?.role !== "admin" || !league.isTournamentMode) return { error: "Acesso restrito ao administrador do torneio." };
  let teams: string[][] | null = null;
  if (redraw) {
    const { data: tournament, error } = await account.client.from("tournaments")
      .select("rounds!inner(id,league_id,teams(id,position,team_players(player_id)))")
      .eq("rounds.league_id", league.id).maybeSingle();
    if (error || !tournament) return { error: error?.message || "Torneio ainda não iniciado." };
    const round = Array.isArray(tournament.rounds) ? tournament.rounds[0] : tournament.rounds;
    const current = round?.teams || [];
    const ids = current.flatMap((team: { team_players: { player_id: string }[] }) => team.team_players.map((player) => player.player_id));
    const draw = await drawTournamentPlayers(ids, current.length);
    if (!draw.success || !draw.teams) return { error: draw.error || "Não foi possível sortear os times." };
    teams = draw.teams;
  }
  const { data, error } = await account.client.rpc("reset_tournament", { p_league: league.id, p_teams: teams });
  if (error) return { error: error.message };
  for (const path of ["/", "/mais", "/mais/torneios", "/ranking", "/jogadores", "/rodadas", `/rodadas/${data}`]) revalidatePath(path);
  revalidateTag("rounds", "max");
  revalidateTag("ranking", "max");
  return { roundId: data as string };
}
