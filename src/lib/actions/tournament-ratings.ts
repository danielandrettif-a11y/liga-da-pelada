"use server";

import { playerInMembership } from "@/lib/member-player";

import { revalidatePath } from "next/cache";
import { getCurrentAccount } from "@/lib/auth";
import { getSelectedLeague } from "@/lib/league-context";
import { drawTournamentTeams, type TournamentPlayer } from "@/lib/tournament";

export async function getTournamentRatings(): Promise<Record<string, number>> {
  const [account, league] = await Promise.all([getCurrentAccount(), getSelectedLeague()]);
  if (!account.isAdmin || !league || league.role !== "admin") throw new Error("Acesso restrito ao ADM desta pelada.");
  const { data, error } = await account.client.rpc("get_tournament_player_ratings", { p_league_id: league.id });
  if (error) throw new Error(error.message);
  return Object.fromEntries((data || []).map((rating: { player_id: string; stars: number }) => [rating.player_id, rating.stars]));
}

export async function setTournamentRating(playerId: string, stars: number): Promise<{ success: boolean; error?: string }> {
  const [account, league] = await Promise.all([getCurrentAccount(), getSelectedLeague()]);
  if (!account.isAdmin || !league || league.role !== "admin") return { success: false, error: "Acesso restrito ao ADM desta pelada." };
  if (!Number.isInteger(stars) || stars < 1 || stars > 5) return { success: false, error: "Escolha de 1 a 5 estrelas." };
  const { error } = await account.client.rpc("set_tournament_player_rating", {
    p_league_id: league.id, p_player_id: playerId, p_stars: stars,
  });
  if (error) return { success: false, error: error.message };
  revalidatePath("/admin/jogadores/avaliacoes-torneio");
  return { success: true };
}

export async function drawTournamentPlayers(playerIds: string[], teamCount: number): Promise<{ success: boolean; teams?: string[][]; error?: string }> {
  const [account, league] = await Promise.all([getCurrentAccount(), getSelectedLeague()]);
  if (!account.isAdmin || !league || league.role !== "admin") return { success: false, error: "Acesso restrito ao ADM desta pelada." };
  if (!Number.isInteger(teamCount) || teamCount < 2 || teamCount > 6 || playerIds.length < teamCount || new Set(playerIds).size !== playerIds.length) {
    return { success: false, error: "Lista de jogadores ou número de times inválido." };
  }
  const { data: members, error: memberError } = await account.client.from("league_members")
    .select("player_id, is_selectable, member_category, players!inner(id)")
    .eq("league_id", league.id).eq("is_active", true).in("player_id", playerIds);
  if (memberError) return { success: false, error: memberError.message };
  const eligible = new Set((members || []).filter((member: any) => {
    const player = playerInMembership(member);
    return player && member.is_selectable && ["player", "guest"].includes(member.member_category);
  }).map((member: any) => member.player_id));
  if (playerIds.some((id) => !eligible.has(id))) return { success: false, error: "Há jogadores indisponíveis nesta pelada." };
  try {
    const ratings = await getTournamentRatings();
    if (playerIds.some((id) => !ratings[id])) return { success: false, error: "Avalie todos os jogadores antes de sortear." };
    const players: TournamentPlayer[] = playerIds.map((id) => ({ id, stars: ratings[id] as TournamentPlayer["stars"] }));
    return { success: true, teams: drawTournamentTeams(players, teamCount).map((team) => team.map((player) => player.id)) };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : "Não foi possível sortear os times." };
  }
}
