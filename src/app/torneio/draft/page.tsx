import { redirect } from "next/navigation";
import { getCurrentAccount } from "@/lib/auth";
import { getSelectedLeague } from "@/lib/league-context";
import { getPlayers } from "@/lib/actions/players";
import { TournamentDraftBoard } from "@/components/TournamentDraftBoard";

export default async function TournamentDraftPage() {
  const [account, league] = await Promise.all([getCurrentAccount(), getSelectedLeague()]);
  if (!account.user || !league?.isTournamentMode) redirect("/lobby");
  const { data: draft, error } = await account.client.from("tournament_drafts").select("id,player_ids,captain_ids,picks,status,round_id").eq("league_id", league.id).maybeSingle();
  if (error) throw new Error(error.message);
  if (!draft) redirect("/convocacao");
  if (draft.status === "confirmed" && draft.round_id) redirect(`/rodadas/${draft.round_id}`);
  const players = await getPlayers();
  return <TournamentDraftBoard draft={draft} players={players.map(p => ({ id: p.id, name: p.nickname || p.name }))} currentPlayerId={account.profile?.player_id || null} isAdmin={league.role === "admin"} />;
}
