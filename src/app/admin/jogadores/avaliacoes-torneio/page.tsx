import Link from "next/link";
import { redirect } from "next/navigation";
import { TournamentRatings } from "@/components/TournamentRatings";
import { getTournamentRatings } from "@/lib/actions/tournament-ratings";
import { getPlayers } from "@/lib/actions/players";
import { getCurrentAccount } from "@/lib/auth";
import { getSelectedLeague } from "@/lib/league-context";

export const revalidate = 0;

export default async function TournamentRatingsPage() {
  const [account, league] = await Promise.all([getCurrentAccount(), getSelectedLeague()]);
  if (!account.isAdmin || !league?.isTournamentMode) redirect("/lobby/criar");
  const [players, ratings] = await Promise.all([getPlayers(), getTournamentRatings()]);
  const eligiblePlayers = players.filter((player) => player.is_selectable && ["player", "guest"].includes(player.member_category));
  return <main className="space-y-5">
    <Link href="/mais/torneios" className="text-sm font-bold text-accent">← Voltar ao torneio</Link>
    <div><h1 className="text-xl font-black text-foreground">Avaliações do torneio</h1><p className="mt-1 text-xs text-muted">Defina de 1 a 5 estrelas para cada jogador.</p></div>
    <TournamentRatings players={eligiblePlayers} initialRatings={ratings} />
  </main>;
}
