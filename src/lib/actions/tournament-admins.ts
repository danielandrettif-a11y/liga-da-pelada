"use server";

import { revalidatePath } from "next/cache";
import { getCurrentAccount } from "@/lib/auth";
import { getSelectedLeague } from "@/lib/league-context";

export async function setTournamentAdmin(userId: string, makeAdmin: boolean): Promise<{ error?: string }> {
  const [account, league] = await Promise.all([getCurrentAccount(), getSelectedLeague()]);
  if (!account.user || !account.isAdmin || !league?.isTournamentMode || league.role !== "admin") {
    return { error: "Acesso restrito ao administrador do torneio." };
  }
  const { error } = await account.client.rpc("manage_tournament_admin", {
    p_league_id: league.id, p_user_id: userId, p_make_admin: makeAdmin,
  });
  if (error) return { error: error.message };
  revalidatePath("/mais");
  revalidatePath("/mais/torneio-administradores");
  revalidatePath("/lobby");
  return {};
}
