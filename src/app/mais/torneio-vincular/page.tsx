import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentAccount } from "@/lib/auth";
import { getSelectedLeague } from "@/lib/league-context";
import { TournamentProfileLink } from "@/components/TournamentProfileLink";

export default async function TournamentLinkProfilesPage() {
  const [account, league] = await Promise.all([getCurrentAccount(), getSelectedLeague()]);
  if (!account.isAdmin || !league?.isTournamentMode) redirect("/lobby");
  const { data, error } = await account.client.from("league_members")
    .select("player_id,user_id,players(id,name,nickname,member_category,is_selectable)")
    .eq("league_id", league.id).eq("is_active", true);
  if (error) throw new Error(error.message);
  const members = (data || []).flatMap((item: any) => {
    const player = Array.isArray(item.players) ? item.players[0] : item.players;
    return player?.is_selectable ? [{ id: player.id as string, name: (player.nickname || player.name) as string, guest: player.member_category === "guest" && !item.user_id, hasAccount: Boolean(item.user_id) }] : [];
  });
  return <main className="mx-auto max-w-lg space-y-5">
    <Link href="/mais" className="text-sm font-bold text-accent">← Configurações do torneio</Link>
    <h1 className="text-xl font-black">Vincular jogador</h1>
    <TournamentProfileLink guests={members.filter((item) => item.guest)} accounts={members.filter((item) => item.hasAccount)} />
  </main>;
}
