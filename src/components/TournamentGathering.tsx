import Link from "next/link";
import { getCurrentAccount } from "@/lib/auth";
import { getSelectedLeague } from "@/lib/league-context";
import { getPlayers } from "@/lib/actions/players";
import { LeagueInviteCard } from "@/components/LeagueInviteCard";
import { TournamentGuestEntry } from "@/components/TournamentGuestEntry";

export async function TournamentGathering() {
  const [account, league] = await Promise.all([getCurrentAccount(), getSelectedLeague()]);
  if (!league) return null;
  const [{ data: event, error }, players] = await Promise.all([
    account.client.from("tournaments").select("round_id, rounds!inner(league_id)").eq("rounds.league_id", league.id).maybeSingle(),
    getPlayers(),
  ]);
  if (error) throw new Error(error.message);
  const { data: draft } = await account.client.from("tournament_drafts").select("id,status").eq("league_id", league.id).in("status", ["active", "completed"]).maybeSingle();
  const participants = players.filter((player) => player.is_selectable && ["player", "guest"].includes(player.member_category));
  return <main className="space-y-4">
    <div><p className="text-xs font-black uppercase tracking-wider text-accent">{league.name}</p><h1 className="mt-1 text-2xl font-black">Convocação</h1><p className="mt-1 text-sm text-muted">Participantes do torneio</p></div>
    {account.isAdmin && <><LeagueInviteCard returnTo="/convocacao" /><TournamentGuestEntry />
      <Link href="/mais/torneio-vincular" className="block rounded-xl border border-border bg-surface p-4 text-sm font-bold text-accent">Vincular convidado a uma conta →</Link>
    </>}
    <section className="rounded-2xl border border-border bg-surface p-4"><h2 className="font-black">Participantes · {participants.length}</h2>
      <ul className="mt-3 divide-y divide-border">{participants.map((player) => <li key={player.id} className="py-3 text-sm font-bold">{player.nickname || player.name}</li>)}</ul>
      {!participants.length && <p className="mt-3 text-sm text-muted">Ainda não há participantes.</p>}
    </section>
    {draft ? <Link href="/torneio/draft" className="block rounded-xl bg-accent p-4 text-center text-sm font-black text-background">Acompanhar draft</Link> : event?.round_id ? <Link href={`/rodadas/${event.round_id}`} className="block rounded-xl border border-accent/30 p-4 text-center text-sm font-bold text-accent">Ver times e partidas</Link>
      : account.isAdmin && <Link href="/mais/torneios?etapa=sorteio" className="block rounded-xl bg-accent p-4 text-center text-sm font-black text-background">Continuar para o sorteio</Link>}
  </main>;
}
