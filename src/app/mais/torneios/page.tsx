import Link from "next/link";
import { redirect } from "next/navigation";
import { TournamentSetup } from "@/components/TournamentSetup";
import { getCurrentAccount } from "@/lib/auth";
import { getSelectedLeague } from "@/lib/league-context";
import { getPlayers } from "@/lib/actions/players";
import { getActiveCallups } from "@/lib/actions/callups";
import { getTournamentRatings } from "@/lib/actions/tournament-ratings";

export default async function TournamentList({ searchParams }: { searchParams: Promise<{ callup?: string }> }) {
  const [account, league, query] = await Promise.all([getCurrentAccount(), getSelectedLeague(), searchParams]);
  if (!league?.isTournamentMode) redirect("/lobby/criar/torneio");
  const history = await account.client.from("tournaments").select("rounds!inner(id, league_id, date, number)").eq("rounds.league_id", league.id);
  if (history.error) throw new Error(history.error.message);
  const existing = (history.data || []).flatMap(({ rounds }) => Array.isArray(rounds) ? rounds : [rounds])[0];
  if (existing) redirect(`/rodadas/${existing.id}`);
  const setup = account.isAdmin ? await Promise.all([getPlayers(), getTournamentRatings(), getActiveCallups()]) : null;
  return <main className="space-y-5">
    <Link href="/lobby" className="text-sm font-bold text-accent">← Lobby</Link>
    <h1 className="text-xl font-black">{league.name}</h1>
    {setup && <section className="glass-card space-y-4 p-4">
      <h2 className="font-bold">Montar os times</h2>
      <div className="flex flex-wrap gap-3 text-xs font-bold text-accent">
        <Link href="/admin/jogadores/avaliacoes-torneio">Avaliar jogadores</Link>
        <Link href="/admin/importar-lista">Adicionar jogadores</Link>
        <Link href="/mais?aba=admin">Abrir convocação</Link>
      </div>
      <TournamentSetup players={setup[0].filter((player) => player.is_selectable && ["player", "guest"].includes(player.member_category))}
        ratings={setup[1]} initialCallup={query.callup || ""} callups={setup[2].filter((callup) => callup.round_type === "friendly").map((callup) => ({
          id: callup.id, date: callup.date, teamCount: callup.teams_per_round || 3, teamSize: callup.players_per_team || 5,
          ids: callup.entries.filter((entry) => entry.status === "confirmed").map((entry) => entry.player_id),
        }))} />
    </section>}
    {!setup && <p className="text-sm text-muted">O administrador ainda está montando os times.</p>}
  </main>;
}
