import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentAccount } from "@/lib/auth";
import { getSelectedLeague } from "@/lib/league-context";
import { TournamentAdminManager, type TournamentMember } from "@/components/TournamentAdminManager";

export default async function TournamentAdminsPage() {
  const [account, league] = await Promise.all([getCurrentAccount(), getSelectedLeague()]);
  if (!account.user || !account.isAdmin || !league?.isTournamentMode) redirect("/lobby");
  const { data, error } = await account.client.from("league_members").select("user_id, role, players(name, nickname)")
    .eq("league_id", league.id).eq("is_active", true).not("user_id", "is", null);
  if (error) throw new Error(error.message);
  const members: TournamentMember[] = (data || []).map((item: any) => {
    const player = Array.isArray(item.players) ? item.players[0] : item.players;
    return { userId: item.user_id, name: player?.nickname || player?.name || "Conta", role: item.role === "admin" ? "admin" : "player" };
  });
  members.sort((a, b) => Number(b.role === "admin") - Number(a.role === "admin") || a.name.localeCompare(b.name, "pt-BR"));
  return <main className="space-y-5">
    <Link href="/mais" className="text-sm font-bold text-accent">← Configurações do torneio</Link>
    <div><h1 className="text-xl font-black">Administradores</h1><p className="mt-1 text-sm text-muted">Promova pessoas que já entraram no torneio.</p></div>
    <TournamentAdminManager members={members} currentUserId={account.user.id} />
  </main>;
}
