"use server";
import { getCurrentAccount } from "@/lib/auth";
import { getSelectedLeague } from "@/lib/league-context";

export async function getTournamentViewInvite() {
  const [account, league] = await Promise.all([getCurrentAccount(), getSelectedLeague()]);
  if (!account.isAdmin || league?.role !== "admin" || !league.isTournamentMode) return { error: "Acesso restrito ao administrador do torneio." };
  const { data, error } = await account.client.rpc("get_tournament_view_invite", { p_league: league.id });
  return error || typeof data !== "string" ? { error: error?.message || "Não foi possível gerar o convite." } : { token: data };
}
