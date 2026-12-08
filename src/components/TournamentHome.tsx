import Link from "next/link";
import Image from "next/image";
import { CalendarDays, ChevronRight, Flag, MapPin, Trophy, Users } from "@/components/icons";
import { LeagueInviteCard } from "./LeagueInviteCard";
import { getCurrentAccount } from "@/lib/auth";
import { publicTournamentCoverUrl } from "@/lib/tournament-cover";
import { getSelectedLeague } from "@/lib/league-context";

export async function TournamentHome({ coverError = false }: { coverError?: boolean }) {
  const [account, league] = await Promise.all([getCurrentAccount(), getSelectedLeague()]);
  if (!league) return null;
  const [{ data: info, error }, { count }] = await Promise.all([
    account.client.from("leagues").select("tournament_date,tournament_start_time,stadium_name,stadium_map_url,cover_url").eq("id", league.id).single(),
    account.client.from("league_members").select("player_id", { count: "exact", head: true }).eq("league_id", league.id).eq("is_active", true),
  ]);
  if (error) throw new Error(error.message);
  const { data: event } = await account.client.from("tournaments").select("round_id, rounds!inner(league_id)").eq("rounds.league_id", league.id).maybeSingle();
  const { data: draft } = await account.client.from("tournament_drafts").select("id,status").eq("league_id", league.id).in("status", ["active", "completed"]).maybeSingle();
  const date = info?.tournament_date ? new Intl.DateTimeFormat("pt-BR", { dateStyle: "full" }).format(new Date(`${info.tournament_date}T12:00:00`)) : null;
  return <main className="space-y-5">
    {coverError && <p role="alert" className="rounded-xl border border-warning/40 p-3 text-sm text-warning">O torneio foi criado, mas não foi possível enviar a foto. <Link href="/mais#capa-torneio" className="font-bold underline">Tente novamente nas configurações</Link>.</p>}
    <section className="relative isolate overflow-hidden rounded-3xl border border-accent/25 bg-surface">
      <div className="relative h-44"><Image src={info?.cover_url ? publicTournamentCoverUrl(info.cover_url) : "/images/cosmetics/covers/campo-domingo-profile-square-v1.webp"} fill sizes="(max-width: 640px) 100vw, 512px" alt="" className="object-cover" />
        <div className="absolute inset-0 bg-gradient-to-t from-[#06140b] via-[#06140b]/50 to-black/20" />
        <div className="absolute inset-x-4 bottom-3"><p className="text-[10px] font-black uppercase tracking-[.18em] text-accent">Modo torneio</p><h1 className="mt-1 break-words font-athletic text-3xl font-black uppercase text-white">{league.name}</h1></div>
      </div>
      <div className="space-y-2 p-4 text-sm">
        {date && <p className="flex items-center gap-2 text-foreground"><CalendarDays className="h-4 w-4 shrink-0 text-accent" /><span className="capitalize">{date}{info?.tournament_start_time && ` · ${info.tournament_start_time.slice(0, 5)}`}</span></p>}
        {info?.stadium_name && <p className="flex items-center gap-2 text-foreground"><MapPin className="h-4 w-4 shrink-0 text-accent" />{info.stadium_name}</p>}
        {info?.stadium_map_url && <a href={info.stadium_map_url} target="_blank" rel="noreferrer" className="ml-6 inline-block text-xs font-bold text-accent">Abrir no mapa ↗</a>}
      </div>
    </section>
    {account.isAdmin && <><LeagueInviteCard returnTo="/" /><Link href="/mais/torneio-vincular" className="glass-card block p-4 text-sm font-bold text-accent">Vincular convidado a uma conta →</Link></>}
    {draft && <Link href="/torneio/draft" className="flex min-h-16 items-center justify-between rounded-2xl bg-accent p-4 text-sm font-black text-background"><span>👑 Acompanhar draft dos times</span><ChevronRight className="h-5 w-5" /></Link>}
    <section className="space-y-2"><h2 className="px-1 text-xs font-black uppercase tracking-wider text-muted">Seu torneio</h2>
      <Link href={event?.round_id ? `/rodadas/${event.round_id}` : "/convocacao"} className="glass-card flex min-h-20 items-center gap-3 p-4">
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-accent/15 text-accent">{event?.round_id ? <Trophy className="h-5 w-5" /> : <Flag className="h-5 w-5" />}</span>
        <span className="min-w-0 flex-1"><span className="block text-sm font-black">{event?.round_id ? "Acompanhar torneio" : "Reunir jogadores"}</span><span className="mt-1 block text-xs text-muted">{event?.round_id ? "Times, classificação e partidas" : "Convites e lista de participantes"}</span></span>
        <ChevronRight className="h-5 w-5 text-muted" />
      </Link>
      <Link href="/jogadores" className="glass-card flex min-h-16 items-center gap-3 p-4"><Users className="h-5 w-5 text-accent" /><span className="flex-1 text-sm font-bold">Elenco · {count || 0} participantes</span><ChevronRight className="h-4 w-4 text-muted" /></Link>
      {event?.round_id && <Link href="/ranking" className="glass-card flex min-h-16 items-center gap-3 p-4"><Trophy className="h-5 w-5 text-accent" /><span className="flex-1 text-sm font-bold">Ranking e destaques</span><ChevronRight className="h-4 w-4 text-muted" /></Link>}
    </section>
  </main>;
}
