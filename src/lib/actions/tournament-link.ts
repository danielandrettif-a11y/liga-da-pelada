"use server";

import { revalidatePath } from "next/cache";
import { getCurrentAccount } from "@/lib/auth";
import { getSelectedLeague } from "@/lib/league-context";

export async function linkTournamentGuest(guestId: string, playerId: string): Promise<{ error?: string }> {
  const [account, league] = await Promise.all([getCurrentAccount(), getSelectedLeague()]);
  if (!account.isAdmin || !league?.isTournamentMode || league.role !== "admin") return { error: "Acesso restrito ao administrador do torneio." };
  const { error } = await account.client.rpc("link_tournament_guest", {
    p_league_id: league.id, p_guest_id: guestId, p_player_id: playerId,
  });
  if (error) return { error: error.message };
  revalidatePath("/", "layout");
  return {};
}
