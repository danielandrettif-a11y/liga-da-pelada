"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getCurrentAccount } from "@/lib/auth";
import { ACTIVE_LEAGUE_COOKIE } from "@/lib/league-context";
import { ENTRY_FLOW_DONE_COOKIE, ENTRY_FLOW_PENDING_COOKIE, ENTRY_FLOW_VERSION } from "@/lib/entry-flow";

export async function enterSharedInvite(formData: FormData) {
  const token = String(formData.get("token") || "");
  const kind = formData.get("kind") === "callup" ? "callup" : "league";
  const path = kind === "callup" ? `/c/${encodeURIComponent(token)}` : `/convite/${encodeURIComponent(token)}`;
  const { client, user } = await getCurrentAccount();
  if (!user) {
    (await cookies()).set(ENTRY_FLOW_PENDING_COOKIE, `${path}?entrar=1`, {
      httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", maxAge: 60 * 60 * 24 * 7,
    });
    redirect(`/login?next=${encodeURIComponent(`${path}?entrar=1`)}`);
  }
  const { data: leagueId, error } = await client.rpc("join_shared_invite", { p_token: token, p_kind: kind });
  if (error || !leagueId) redirect(`${path}?error=entry`);
  const cookieStore = await cookies();
  cookieStore.set(ACTIVE_LEAGUE_COOKIE, String(leagueId), {
    httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", maxAge: 60 * 60 * 24 * 365,
  });
  const { error: flowError } = await client.rpc("complete_my_entry_flow", { p_version: ENTRY_FLOW_VERSION });
  if (flowError) redirect(`${path}?error=entry`);
  cookieStore.set(ENTRY_FLOW_DONE_COOKIE, String(ENTRY_FLOW_VERSION), {
    httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", maxAge: 60 * 60 * 24 * 365,
  });
  cookieStore.delete(ENTRY_FLOW_PENDING_COOKIE);
  revalidatePath("/", "layout");
  redirect(kind === "callup" ? `/convocacao?invite=${encodeURIComponent(token)}` : "/");
}
