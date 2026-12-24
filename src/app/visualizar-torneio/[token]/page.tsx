import { TournamentPlayerRanking } from "@/components/TournamentPlayerRanking";
import { individualTournamentRanking } from "@/lib/tournament-individual";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { tournamentStandings, type TournamentMatch } from "@/lib/tournament";
import { PlayerAvatar } from "@/components/PlayerAvatar";

export const dynamic = "force-dynamic";
export const metadata = { title: "Acompanhar torneio", robots: { index: false, follow: false }, referrer: "no-referrer" as const };
type Player = { id: string; name: string; nickname: string | null; avatar_url: string | null };
type Team = { id: string; name: string; color: string; players: Player[] };
type Event = { player_id: string | null; assist_player_id: string | null; is_own_goal: boolean | null };
type Match = { id: string; team_a_id: string; team_b_id: string; score_a: number; score_b: number; status: string; phase: TournamentMatch["phase"]; events: Event[]; participants: { playerId: string; teamId: string }[] };
type View = { name: string; date: string | null; location: string | null; roundId: string | null; teams: Team[]; players: Player[]; matches: Match[]; drawOrder: string[] | null };

export default async function TournamentView({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!/^[a-f0-9]{64}$/.test(token)) notFound();
  const client = await createClient();
  const { data, error } = await client.rpc("read_tournament_view", { p_token: token });
  if (error) throw new Error("Não foi possível carregar o torneio.");
  if (!data) notFound();
  const view = data as View;
  const names = new Map(view.teams.map((team) => [team.id, team.name]));
  const standings = tournamentStandings(view.teams.map((team) => team.id), view.matches.map((match) => ({
    teamA: match.team_a_id, teamB: match.team_b_id, scoreA: match.score_a, scoreB: match.score_b,
    finished: match.status === "finished", phase: match.phase,
  })), view.drawOrder || []);
  const final = view.matches.find((match) => match.phase === "final" && match.status === "finished" && match.score_a !== match.score_b);
  const championId = final && (final.score_a > final.score_b ? final.team_a_id : final.team_b_id);
  const champion = view.teams.find((team) => team.id === championId);
  const ranking = individualTournamentRanking(
    view.matches.map((match) => ({
      teamA: match.team_a_id, teamB: match.team_b_id, scoreA: match.score_a, scoreB: match.score_b,
      phase: match.phase, status: match.status, players: match.participants.map((player) => ({ ...player, eligible: true })),
      events: match.events.map((event) => ({ playerId: event.player_id, assistPlayerId: event.assist_player_id, ownGoal: Boolean(event.is_own_goal) })),
    })),
    champion?.players.map((player) => player.id),
  );
  const points = new Map(ranking.map((player) => [player.playerId, player.points]));
  const totals = new Map<string, { player: Player; goals: number; assists: number }>();
  for (const player of view.players) totals.set(player.id, { player, goals: 0, assists: 0 });
  for (const match of view.matches) for (const event of match.events) {
    if (event.is_own_goal) continue;
    const scorer = event.player_id && totals.get(event.player_id);
    const assistant = event.assist_player_id && totals.get(event.assist_player_id);
    if (scorer) scorer.goals++;
    if (assistant) assistant.assists++;
  }
  const players = [...totals.values()].sort((a, b) => b.goals - a.goals || b.assists - a.assists || a.player.name.localeCompare(b.player.name, "pt-BR"));
  return <main className="space-y-5 pb-6">
    <header className="rounded-2xl border border-accent/25 bg-accent/5 p-5"><p className="text-xs font-black uppercase tracking-wider text-accent">Visualização do torneio</p><h1 className="mt-1 text-2xl font-black">{view.name}</h1>{view.date && <p className="mt-2 text-sm text-muted">{view.date.split("-").reverse().join("/")}{view.location ? ` · ${view.location}` : ""}</p>}</header>
    {!view.roundId ? <p className="rounded-xl border border-border p-4 text-sm text-muted">Os times ainda não foram sorteados.</p> : <>
      <section className="rounded-2xl border border-border bg-surface p-4"><h2 className="font-black">Classificação</h2><div className="overflow-x-auto"><table className="mt-3 w-full text-center text-xs"><thead><tr>{["Time", "J", "V", "E", "D", "GP", "SG", "Pts"].map((name) => <th className="p-2 first:text-left" key={name}>{name}</th>)}</tr></thead><tbody>{standings.map((row) => <tr className="border-t border-border" key={row.teamId}><th className="p-2 text-left">{names.get(row.teamId)}</th>{[row.games,row.wins,row.draws,row.losses,row.goalsFor,row.goalsFor-row.goalsAgainst,row.points].map((n, i) => <td className="p-2" key={i}>{n}</td>)}</tr>)}</tbody></table></div></section>
      <section className="rounded-2xl border border-border bg-surface p-4"><h2 className="font-black">Partidas</h2>{view.matches.length === 0 && <p className="mt-3 text-sm text-muted">Nenhuma partida iniciada.</p>}<ul className="mt-3 divide-y divide-border">{view.matches.map((m) => <li key={m.id} className="py-3 text-sm"><span className="font-bold">{names.get(m.team_a_id)} {m.score_a} × {m.score_b} {names.get(m.team_b_id)}</span><span className="ml-2 text-xs text-muted">{m.phase === "final" ? "Final · " : m.phase === "extra" ? "Extra · " : ""}{m.status === "finished" ? "Encerrada" : m.status === "live" ? "Ao vivo" : "Pendente"}</span></li>)}</ul></section>
      <section className="rounded-2xl border border-border bg-surface p-4"><h2 className="font-black">Jogadores · gols e assistências</h2><ul className="mt-3 divide-y divide-border">{players.map(({player, goals, assists}) => <li key={player.id} className="flex items-center gap-3 py-2"><PlayerAvatar name={player.name} avatarUrl={player.avatar_url} className="h-9 w-9 rounded-full bg-background text-xs"/><span className="min-w-0 flex-1 truncate text-sm font-bold">{player.nickname || player.name}</span><span className="text-xs text-muted">{goals} G · {assists} A</span></li>)}</ul></section>
      <TournamentPlayerRanking players={view.players.map((player) => ({ id: player.id, name: player.nickname || player.name, points: points.get(player.id) ?? 0 }))} />
      <section className="rounded-2xl border border-border bg-surface p-4"><h2 className="font-black">Times</h2><div className="mt-3 grid gap-3 sm:grid-cols-2">{view.teams.map((team) => <div key={team.id} className="rounded-xl bg-background p-3"><h3 className="font-bold">{team.name}</h3><p className="mt-2 text-xs leading-5 text-muted">{team.players.map((p) => p.nickname || p.name).join(" · ")}</p></div>)}</div></section>
    </>}
  </main>;
}
