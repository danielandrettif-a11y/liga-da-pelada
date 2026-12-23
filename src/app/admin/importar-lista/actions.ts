"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getCurrentAccount } from "@/lib/auth";
import { getSelectedLeague } from "@/lib/league-context";
import { rosterApiFor } from "@/modules/roster/infrastructure/roster-api-session";

export async function importGuestRoster(formData: FormData) {
  const result = await importGuestRosterNames(String(formData.get("names") || ""));
  if (result.error === "access") redirect("/lobby");
  if (result.error) redirect(`/admin/importar-lista?error=${result.error}`);
  redirect(`/admin/importar-lista?created=${result.count}`);
}

export async function importGuestRosterNames(text: string): Promise<{ count?: number; error?: "access" | "count" | "save" }> {
  const [account, league] = await Promise.all([getCurrentAccount(), getSelectedLeague()]);
  if (!account.isAdmin || !league || league.role !== "admin") return { error: "access" };
  if (text.length > 12000) return { error: "count" };
  const names = text
    .split(/\r?\n/)
    .map((name) => name.trim().replace(/\s+/g, " "))
    .filter((name) => name.length >= 2);
  if (!names.length || names.length > 100) return { error: "count" };
  let count: number;
  try {
    const api = await rosterApiFor(account.client);
    if (api) count = (await api.importGuestRoster(league.id, names)).length;
    else {
      const { data, error } = await account.client.rpc("import_league_guest_roster", {
        p_league_id: league.id,
        p_names: names,
      });
      if (error) return { error: "save" };
      count = data?.length || 0;
    }
  } catch {
    return { error: "save" };
  }
  revalidatePath("/admin/jogadores");
  revalidatePath("/convocacao");
  revalidatePath("/mais/torneios");
  return { count };
}
