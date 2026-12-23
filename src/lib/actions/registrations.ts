"use server";

import { revalidatePath } from "next/cache";
import { getCurrentAccount } from "@/lib/auth";
import type { Player, PlayerRegistrationEvent, RosterUnreadState } from "@/lib/types";
import { calculateRoundStats } from "./stats";
import { refreshFluidOverallSafely } from "./overall";
import { getSelectedLeague } from "@/lib/league-context";
import { rosterApiFor } from "@/modules/roster/infrastructure/roster-api-session";

async function getSelectedRosterPlayerIds() {
  const league = await getSelectedLeague();
  if (!league) return [];
  const account = await getCurrentAccount();
  const { data } = await account.client.from("league_members").select("player_id")
    .eq("league_id", league.id).eq("is_active", true);
  return (data || []).map((member) => member.player_id);
}

export async function getRegistrationHistory(): Promise<PlayerRegistrationEvent[]> {
  const account = await getCurrentAccount();
  if (!account.isAdmin) return [];
  const league = await getSelectedLeague();
  if (!league || league.role !== "admin") return [];
  try {
    const api = await rosterApiFor(account.client);
    if (api) return await api.getRegistrationHistory(league.id);
  } catch (error) {
    console.error("Erro ao buscar historico de cadastros:", error);
    return [];
  }
  const rosterPlayerIds = await getSelectedRosterPlayerIds();
  if (!rosterPlayerIds.length) return [];

  const { data, error } = await account.client
    .from("player_registration_events")
    .select("id, player_id, player_name, avatar_url, member_category, source, created_by_user_id, created_at")
    .in("player_id", rosterPlayerIds)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(1000);

  if (error) {
    console.error("Erro ao buscar historico de cadastros:", error);
    return [];
  }
  const events = data as PlayerRegistrationEvent[];
  const creatorIds = [...new Set(events.map((event) => event.created_by_user_id).filter((id): id is string => Boolean(id)))];
  const { data: creators } = creatorIds.length
    ? await account.client
        .from("account_profiles")
        .select("user_id, players(name, avatar_url)")
        .in("user_id", creatorIds)
    : { data: [] };
  const creatorsById = new Map((creators || []).map((profile) => {
    const player = Array.isArray(profile.players) ? profile.players[0] : profile.players;
    return [profile.user_id, player || null];
  }));
  const playerIds = events.map((event) => event.player_id).filter((id): id is string => Boolean(id));
  if (playerIds.length === 0) return events.map((event) => ({
    ...event,
    created_by_name: event.created_by_user_id ? creatorsById.get(event.created_by_user_id)?.name || null : null,
    created_by_avatar_url: event.created_by_user_id ? creatorsById.get(event.created_by_user_id)?.avatar_url || null : null,
  }));
  const { data: currentPlayers } = await account.client
    .from("players")
    .select("id, name, avatar_url, member_category")
    .in("id", playerIds);
  const currentById = new Map((currentPlayers || []).map((player) => [player.id, player]));
  return events.map((event) => {
    const current = event.player_id ? currentById.get(event.player_id) : null;
    return current ? {
      ...event,
      player_name: current.name,
      avatar_url: current.avatar_url || event.avatar_url,
      member_category: current.member_category,
      created_by_name: event.created_by_user_id ? creatorsById.get(event.created_by_user_id)?.name || null : null,
      created_by_avatar_url: event.created_by_user_id ? creatorsById.get(event.created_by_user_id)?.avatar_url || null : null,
    } : {
      ...event,
      created_by_name: event.created_by_user_id ? creatorsById.get(event.created_by_user_id)?.name || null : null,
      created_by_avatar_url: event.created_by_user_id ? creatorsById.get(event.created_by_user_id)?.avatar_url || null : null,
    };
  }) as PlayerRegistrationEvent[];
}

export async function getRosterUnreadState(): Promise<RosterUnreadState> {
  const account = await getCurrentAccount();
  const league = await getSelectedLeague();
  if (!account.isAdmin || !account.user || !league || league.role !== "admin") return { count: 0, lastSeenAt: null };
  try {
    const api = await rosterApiFor(account.client);
    if (api) return await api.getRosterUnreadState(league.id);
  } catch (error) {
    console.error("Erro ao contar novos cadastros:", error);
    return { count: 0, lastSeenAt: null };
  }
  const rosterPlayerIds = await getSelectedRosterPlayerIds();
  if (!rosterPlayerIds.length) return { count: 0, lastSeenAt: null };

  const { data: readState } = await account.client
    .from("admin_roster_reads")
    .select("last_seen_at")
    .eq("user_id", account.user.id)
    .eq("league_id", league.id)
    .maybeSingle();

  if (!readState?.last_seen_at) return { count: 0, lastSeenAt: null };

  const { count, error } = await account.client
    .from("player_registration_events")
    .select("id", { count: "exact", head: true })
    .in("player_id", rosterPlayerIds)
    .gt("created_at", readState.last_seen_at);

  if (error) {
    console.error("Erro ao contar novos cadastros:", error);
    return { count: 0, lastSeenAt: readState.last_seen_at };
  }
  return { count: count || 0, lastSeenAt: readState.last_seen_at };
}

export async function getUnreadRosterPlayers(): Promise<{ playerIds: string[]; seenThrough: string | null }> {
  const account = await getCurrentAccount();
  const league = await getSelectedLeague();
  if (!account.isAdmin || !account.user || !league || league.role !== "admin") return { playerIds: [], seenThrough: null };
  try {
    const api = await rosterApiFor(account.client);
    if (api) return await api.getUnreadRosterPlayers(league.id);
  } catch (error) {
    console.error("Erro ao buscar cadastros não vistos:", error);
    return { playerIds: [], seenThrough: null };
  }
  const rosterPlayerIds = await getSelectedRosterPlayerIds();
  if (!rosterPlayerIds.length) return { playerIds: [], seenThrough: null };

  const { data: readState } = await account.client
    .from("admin_roster_reads")
    .select("last_seen_at")
    .eq("user_id", account.user.id)
    .eq("league_id", league.id)
    .maybeSingle();
  if (!readState?.last_seen_at) return { playerIds: [], seenThrough: null };

  const { data, error } = await account.client
    .from("player_registration_events")
    .select("player_id, created_at")
    .in("player_id", rosterPlayerIds)
    .gt("created_at", readState.last_seen_at)
    .not("player_id", "is", null)
    .order("created_at", { ascending: true });
  if (error || !data) {
    if (error) console.error("Erro ao buscar cadastros não vistos:", error);
    return { playerIds: [], seenThrough: null };
  }

  return {
    playerIds: [...new Set(data.map((event) => event.player_id).filter((id): id is string => Boolean(id)))],
    seenThrough: data.at(-1)?.created_at || null,
  };
}

export async function markRosterActivitySeenThrough(seenThrough: string) {
  const account = await getCurrentAccount();
  const league = await getSelectedLeague();
  if (!account.isAdmin || !account.user || !league || league.role !== "admin") return { success: false, error: "Somente administradores podem atualizar esta leitura." };

  const parsed = new Date(seenThrough);
  if (Number.isNaN(parsed.getTime())) return { success: false, error: "Data de leitura inválida." };
  const safeSeenThrough = new Date(Math.min(parsed.getTime(), Date.now())).toISOString();

  try {
    const api = await rosterApiFor(account.client);
    if (api) {
      await api.markRosterActivitySeenThrough(league.id, safeSeenThrough);
      revalidatePath("/", "layout");
      revalidatePath("/jogadores");
      return { success: true };
    }
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : "Não foi possível atualizar esta leitura." };
  }

  const { error } = await account.client.rpc("mark_roster_activity_seen_through", {
    p_league_id: league.id,
    p_seen_through: safeSeenThrough,
  });
  if (error) return { success: false, error: error.message };

  revalidatePath("/", "layout");
  revalidatePath("/jogadores");
  return { success: true };
}

export async function markRosterActivitySeen() {
  const account = await getCurrentAccount();
  const league = await getSelectedLeague();
  if (!account.isAdmin || !league || league.role !== "admin") return { success: false, error: "Somente administradores podem atualizar esta leitura." };
  try {
    const api = await rosterApiFor(account.client);
    if (api) {
      await api.markRosterActivitySeen(league.id);
      revalidatePath("/", "layout");
      revalidatePath("/jogadores");
      return { success: true };
    }
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : "Não foi possível atualizar esta leitura." };
  }
  const { error } = await account.client.rpc("mark_roster_activity_seen", { p_league_id: league.id });
  if (error) return { success: false, error: error.message };
  revalidatePath("/", "layout");
  revalidatePath("/jogadores");
  return { success: true };
}

export async function getRegisteredMergeCandidates(guestId: string): Promise<Player[]> {
  const account = await getCurrentAccount();
  if (!account.isAdmin) return [];
  const league = await getSelectedLeague();
  if (!league || league.role !== "admin") return [];
  try {
    const api = await rosterApiFor(account.client);
    if (api) return await api.getRegisteredMergeCandidates(league.id, guestId);
  } catch (error) {
    console.error("Erro ao buscar candidatos para uniao:", error);
    return [];
  }
  const rosterPlayerIds = await getSelectedRosterPlayerIds();
  if (!rosterPlayerIds.includes(guestId)) return [];

  const { data, error } = await account.client.from("league_members")
    .select("member_category,is_selectable,players(*)")
    .eq("league_id", league.id).eq("is_active", true)
    .in("player_id", rosterPlayerIds).neq("player_id", guestId)
    .eq("is_selectable", true).in("member_category", ["player", "guest"]);
  if (error) return [];
  return (data || []).flatMap((member: any) => {
    const player = Array.isArray(member.players) ? member.players[0] : member.players;
    return player ? [{ ...player, member_category: member.member_category, is_selectable: member.is_selectable }] : [];
  }).sort((a: Player,b: Player) => a.name.localeCompare(b.name, "pt-BR"));
}

export async function mergeGuestWithRegistered(guestId: string, registeredId: string) {
  const account = await getCurrentAccount();
  if (!account.isAdmin) return { success: false, error: "Somente administradores podem unir perfis." };
  const league = await getSelectedLeague();
  if (!league || league.role !== "admin") return { success: false, error: "Somente administradores podem unir perfis." };

  try {
    const api = await rosterApiFor(account.client);
    if (api) {
      const merged = await api.mergeGuestWithRegistered(league.id, guestId, registeredId);
      const affectedRoundIds = merged.affectedRoundIds;
      for (const roundId of affectedRoundIds) {
        const result = await calculateRoundStats(roundId);
        if (!result.success) return { success: false, error: `Perfis unidos, mas a rodada precisa ser recalculada: ${result.error}` };
      }
      if (affectedRoundIds.length) {
        const { data: rounds } = await account.client.from("rounds").select("id, date, number, status, round_type").in("id", affectedRoundIds).order("date").order("number");
        const firstOfficial = (rounds || []).find((round) => round.status === "finished" && round.round_type === "official");
        if (firstOfficial) {
          const { data: fantasyRound } = await account.client.from("fantasy_rounds").select("id").eq("round_id", firstOfficial.id).maybeSingle();
          if (fantasyRound) {
            const { error: fantasyError } = await account.client.rpc("reprocess_fantasy_from_round", { p_round_id: firstOfficial.id });
            if (fantasyError) return { success: false, error: `Perfis unidos, mas o Cartola precisa ser reprocessado: ${fantasyError.message}` };
          }
        }
        await refreshFluidOverallSafely(`união de perfis ${registeredId} em ${guestId}`);
      }

      revalidatePath("/");
      revalidatePath("/jogadores");
      revalidatePath("/ranking");
      revalidatePath("/admin/jogadores");
      revalidatePath(`/jogadores/${guestId}`);
      return { success: true, playerId: guestId };
    }
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : "Não foi possível unir os perfis." };
  }

  const rosterPlayerIds = await getSelectedRosterPlayerIds();
  if (!rosterPlayerIds.includes(guestId) || !rosterPlayerIds.includes(registeredId)) {
    return { success: false, error: "Os dois perfis precisam pertencer à pelada selecionada." };
  }
  const { data: canMerge, error: mergeCheckError } = await account.client.rpc("can_merge_profiles_in_league", {
    p_league_id: league.id,
    p_guest_id: guestId,
    p_registered_id: registeredId,
  });
  if (mergeCheckError || !canMerge) {
    return { success: false, error: "A união de perfis usados em outra pelada exige uma rotina de migração própria." };
  }
  const { data, error } = await account.client.rpc("merge_selectable_player_profiles", {
    p_target_id: guestId,
    p_source_id: registeredId,
  });
  if (error) return { success: false, error: error.message };
  const affectedRoundIds = Array.isArray(data) ? data.map(String) : [];
  for (const roundId of affectedRoundIds) {
    const result = await calculateRoundStats(roundId);
    if (!result.success) return { success: false, error: `Perfis unidos, mas a rodada precisa ser recalculada: ${result.error}` };
  }
  if (affectedRoundIds.length) {
    const { data: rounds } = await account.client.from("rounds").select("id, date, number, status, round_type").in("id", affectedRoundIds).order("date").order("number");
    const firstOfficial = (rounds || []).find((round) => round.status === "finished" && round.round_type === "official");
    if (firstOfficial) {
      const { data: fantasyRound } = await account.client.from("fantasy_rounds").select("id").eq("round_id", firstOfficial.id).maybeSingle();
      if (fantasyRound) {
        const { error: fantasyError } = await account.client.rpc("reprocess_fantasy_from_round", { p_round_id: firstOfficial.id });
        if (fantasyError) return { success: false, error: `Perfis unidos, mas o Cartola precisa ser reprocessado: ${fantasyError.message}` };
      }
    }
    await refreshFluidOverallSafely(`união de perfis ${registeredId} em ${guestId}`);
  }

  revalidatePath("/");
  revalidatePath("/jogadores");
  revalidatePath("/ranking");
  revalidatePath("/admin/jogadores");
  revalidatePath(`/jogadores/${guestId}`);
  return { success: true, playerId: guestId };
}
