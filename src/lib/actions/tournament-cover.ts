"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { getCurrentAccount } from "@/lib/auth";
import { getSelectedLeague } from "@/lib/league-context";
import { saveTournamentCover } from "@/lib/tournament-cover";

export async function changeTournamentCover(formData: FormData) {
  const [account, league] = await Promise.all([getCurrentAccount(), getSelectedLeague()]);
  if (!account.user || !account.isAdmin || !league?.isTournamentMode || league.role !== "admin") redirect("/mais");
  const cover = formData.get("cover");
  const saved = cover instanceof File && await saveTournamentCover(account.client, league.id, cover);
  revalidatePath("/", "layout");
  redirect(`/mais?cover=${saved ? "ok" : "error"}#capa-torneio`);
}
