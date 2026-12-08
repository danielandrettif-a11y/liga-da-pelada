import Link from "next/link";
import { redirect } from "next/navigation";
import { TournamentSetup } from "@/components/TournamentSetup";
import { ArrowLeft, Trophy } from "@/components/icons";
import { getCurrentAccount } from "@/lib/auth";
import { getSelectedLeague } from "@/lib/league-context";
import { getPlayers } from "@/lib/actions/players";
import { getActiveCallups } from "@/lib/actions/callups";
import { getTournamentRatings } from "@/lib/actions/tournament-ratings";
import { LeagueInviteCard } from "@/components/LeagueInviteCard";
import { TournamentGuestEntry } from "@/components/TournamentGuestEntry";

export default async function TournamentList({ searchParams }: { searchParams: Promise<{ callup?: string; etapa?: string }> }) {
  const [account, league, query] = await Promise.all([getCurrentAccount(), getSelectedLeague(), searchParams]);
  if (!league?.isTournamentMode) redirect("/lobby/criar/torneio");
  const { data: draft } = await account.client.from("tournament_drafts").select("id,status").eq("league_id", league.id).in("status", ["active", "completed"]).maybeSingle();
  if (draft) redirect("/torneio/draft");
  const history = await account.client.from("tournaments").select("rounds!inner(id, league_id, date, number)").eq("rounds.league_id", league.id);
  if (history.error) throw new Error(history.error.message);
  const existing = (history.data || []).flatMap(({ rounds }) => Array.isArray(rounds) ? rounds : [rounds])[0];
  if (existing) redirect(`/rodadas/${existing.id}`);
  if (query.etapa !== "sorteio" && !query.callup) redirect("/convocacao");
  const { data: details, error: detailsError } = await account.client.from("leagues").select("tournament_date,match_duration,goals_to_finish").eq("id", league.id).single();
  if (detailsError) throw new Error(detailsError.message);
  const setup = account.isAdmin ? await Promise.all([getPlayers(), getTournamentRatings(), getActiveCallups(), account.client.from("league_members").select("player_id,user_id").eq("league_id", league.id).eq("is_active", true)]) : null;
  return <main className="mx-auto max-w-4xl space-y-4 pb-3">
    <Link href="/lobby" className="inline-flex min-h-10 items-center gap-2 text-sm font-bold text-accent">
      <ArrowLeft className="size-4" /> Lobby
    </Link>
    <header className="flex items-center gap-3 rounded-2xl border border-accent/25 bg-gradient-to-br from-accent/10 to-surface p-4">
      <span className="grid size-12 shrink-0 place-items-center rounded-2xl bg-accent text-background"><Trophy className="size-6" /></span>
      <div className="min-w-0">
        <h1 className="break-words font-athletic text-2xl font-black leading-tight [overflow-wrap:anywhere]">{league.name}</h1>
        {setup && <p className="mt-1 text-sm text-muted">{query.etapa === "sorteio" ? "Montar os times" : "Reunir participantes"}</p>}
      </div>
    </header>
    {setup && query.etapa !== "sorteio" && !query.callup && <>
      <LeagueInviteCard returnTo="/mais/torneios" />
      <TournamentGuestEntry />
      <Link href="/mais/torneio-vincular" className="block rounded-xl border border-border bg-surface p-4 text-sm font-bold text-accent">Vincular convidado a uma conta →</Link>
      <section className="rounded-2xl border border-border bg-surface p-4">
        <h2 className="font-black">Participantes · {setup[0].filter((player) => player.is_selectable && ["player", "guest"].includes(player.member_category)).length}</h2>
        <ul className="mt-3 divide-y divide-border">{setup[0].filter((player) => player.is_selectable && ["player", "guest"].includes(player.member_category)).map((player) =>
          <li key={player.id} className="py-2 text-sm">{player.nickname || player.name}</li>)}</ul>
      </section>
      <Link href="/mais/torneios?etapa=sorteio" className="block rounded-xl bg-accent p-4 text-center text-sm font-black text-background">Continuar para o sorteio</Link>
    </>}
    {setup && (query.etapa === "sorteio" || query.callup) && <TournamentSetup players={setup[0].filter((player) => player.is_selectable && ["player", "guest"].includes(player.member_category)).map(player => ({ ...player, is_competitive_profile_complete: Boolean(player.is_competitive_profile_complete && setup[3].data?.some(member => member.player_id === player.id && member.user_id)) }))}
        ratings={setup[1]} initialDuration={details?.match_duration || 7} initialGoals={details?.goals_to_finish ?? 2} initialDate={details?.tournament_date} initialCallup={query.callup || ""} callups={setup[2].filter((callup) => callup.round_type === "friendly").map((callup) => ({
          id: callup.id, date: callup.date, teamCount: callup.teams_per_round || 3, teamSize: callup.players_per_team || 5,
          ids: callup.entries.filter((entry) => entry.status === "confirmed").map((entry) => entry.player_id),
        }))} />}
    {!setup && <p className="text-sm text-muted">O administrador ainda está montando os times.</p>}
  </main>;
}
