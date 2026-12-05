import Link from "next/link";
import { notFound } from "next/navigation";
import { TournamentSetup } from "@/components/TournamentSetup";
import { getCurrentAccount } from "@/lib/auth";
import { getSelectedLeague } from "@/lib/league-context";
import { getPlayers } from "@/lib/actions/players";
import { getActiveCallups } from "@/lib/actions/callups";
import { getTournamentRatings } from "@/lib/actions/tournament-ratings";

export default async function TournamentList({ searchParams }: { searchParams: Promise<{ callup?: string }> }) {
  const [account, league, query] = await Promise.all([getCurrentAccount(), getSelectedLeague(), searchParams]);
  if (!league || league.featureTier === "quick") notFound();
  const [history, setup] = await Promise.all([
    account.client.from("tournaments").select("rounds!inner(id, league_id, date, number)").eq("rounds.league_id", league.id),
    account.isAdmin ? Promise.all([getPlayers(), getTournamentRatings(), getActiveCallups()]) : null,
  ]);
  if (history.error) throw new Error(history.error.message);
  const rounds = (history.data || []).flatMap(({ rounds }) => Array.isArray(rounds) ? rounds : [rounds])
    .sort((a, b) => b.date.localeCompare(a.date) || b.number - a.number);
  return <main className="space-y-5">
    <Link href="/mais" className="text-sm font-bold text-accent">← Mais</Link>
    <h1 className="text-xl font-black">Torneios</h1>
    {setup && <section className="glass-card space-y-4 p-4">
      <h2 className="font-bold">Criar torneio</h2>
      <TournamentSetup players={setup[0].filter((player) => player.is_selectable && ["player", "guest"].includes(player.member_category))}
        ratings={setup[1]} initialCallup={query.callup || ""} callups={setup[2].filter((callup) => callup.round_type === "friendly").map((callup) => ({
          id: callup.id, date: callup.date, teamCount: callup.teams_per_round || 3, teamSize: callup.players_per_team || 5,
          ids: callup.entries.filter((entry) => entry.status === "confirmed").map((entry) => entry.player_id),
        }))} />
    </section>}
    <section className="space-y-2">
      <h2 className="font-bold">Histórico</h2>
      {rounds.length === 0 && <p className="text-sm text-muted">Nenhum torneio criado.</p>}
      {rounds.map((round) => <Link key={round.id} href={`/rodadas/${round.id}`} className="glass-card block p-3 text-sm font-bold">Torneio · {round.date.split("-").reverse().join("/")}</Link>)}
    </section>
  </main>;
}
