import Link from "next/link";
import { ArrowLeft } from "@/components/icons";
import { PlayerAvatar } from "@/components/PlayerAvatar";
import { cosmeticImage } from "@/lib/fantasy/cosmetics";
import { formatDate } from "@/lib/utils";
import type { GlobalCareer } from "@/lib/global-profile";

const tabs = [["resumo", "Visão geral"], ["estatisticas", "Carreira"], ["conquistas", "Conquistas"]] as const;
type ProfileTab = typeof tabs[number][0] | "cosmeticos" | "trilha" | "perfil";

export function CareerNavigation({ path, tab, year, owner }: {
  path: string; tab: ProfileTab; year: number | null; owner: boolean;
}) {
  const links = owner ? [...tabs, ["trilha", "Trilha BQ"], ["cosmeticos", "Coleção"]] : tabs;
  return <nav aria-label="Áreas do perfil" className="flex flex-wrap gap-1 rounded-2xl border border-border bg-surface p-1.5">
    {links.map(([value, label]) => (
      <Link key={value} href={`${path}?aba=${value}${year && ["estatisticas", "conquistas"].includes(value) ? `&ano=${year}` : ""}`}
        aria-current={value === tab ? "page" : undefined}
        className={`flex-1 whitespace-nowrap rounded-xl px-2 py-2.5 text-center text-xs font-bold ${value === tab ? "bg-accent text-background" : "text-muted hover:bg-background"}`}>
        {label}
      </Link>
    ))}
  </nav>;
}

export function CareerHeader({ data, fallback, back }: {
  data: GlobalCareer["identity"] | null; fallback: string; back: string;
}) {
  const name = data?.name || fallback;
  const banner = cosmeticImage(data?.banner);
  return <header className="relative overflow-hidden rounded-3xl border border-accent/25 bg-surface p-5">
    {banner && <div className="pointer-events-none absolute inset-0 bg-cover bg-center opacity-35" style={{ backgroundImage: `url(${banner})` }} />}
    <div className="relative">
      <Link href={back} aria-label="Voltar" className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-background/85"><ArrowLeft className="h-4 w-4" /></Link>
      <div className="mt-3 flex items-center gap-4">
        <PlayerAvatar name={name} avatarUrl={data?.avatar} frameKey={data?.frame} auraKey={data?.aura}
          className="h-16 w-16 shrink-0 rounded-full border border-accent/40 bg-background text-xl font-black text-accent" />
        <div className="min-w-0">
          <h1 className="break-words text-2xl font-black">{name}</h1>
          {data?.nickname && data.nickname !== name && <p className="break-words text-sm text-muted">{data.nickname}</p>}
          {data?.title && <p className="mt-1 text-xs font-bold text-accent">{data.title}</p>}
        </div>
      </div>
    </div>
  </header>;
}

function StatStrip({ games, goals, assists, wins }: { games: number; goals: number; assists: number; wins: number }) {
  return <dl className="grid grid-cols-4 gap-1.5">
    {[[games, "Jogos"], [goals, "Gols"], [assists, "Assistências"], [wins, "Vitórias"]].map(([value, label]) => (
      <div key={label} className="rounded-xl bg-background/65 px-1 py-2 text-center">
        <dt className="text-[10px] text-muted">{label}</dt>
        <dd className="mt-0.5 font-athletic text-2xl font-black tabular-nums text-accent">{value}</dd>
      </div>
    ))}
  </dl>;
}

function YearNavigation({ path, tab, year, years }: { path: string; tab: string; year: number | null; years: number[] }) {
  if (!years.length) return null;
  return <nav aria-label="Escolher ano" className="flex flex-wrap gap-2">
    {[null, ...years].map((value) => <Link key={value ?? "all"} href={`${path}?aba=${tab}${value ? `&ano=${value}` : ""}`}
      aria-current={year === value ? "page" : undefined}
      className={`rounded-full border border-border px-3 py-2 text-xs font-bold ${year === value ? "bg-accent text-background" : "bg-surface text-muted"}`}>
      {value ?? "Todos os anos"}
    </Link>)}
  </nav>;
}

export function CareerContent({ data, tab, year, path }: {
  data: GlobalCareer | null; tab: "resumo" | "estatisticas" | "conquistas"; year: number | null; path: string;
}) {
  if (!data) return <p className="glass-card p-4 text-sm text-muted">A carreira aparece quando a conta é vinculada a um jogador.</p>;
  const totals = [...data.leagues, ...data.tournaments].reduce((sum, item) => ({
    games: sum.games + item.games, goals: sum.goals + item.goals,
    assists: sum.assists + item.assists, wins: sum.wins + item.wins,
  }), { games: 0, goals: 0, assists: 0, wins: 0 });
  const byLeague = new Map<string, GlobalCareer["leagues"]>();
  for (const row of data.leagues) {
    const rows = byLeague.get(row.leagueId) || [];
    rows.push(row);
    byLeague.set(row.leagueId, rows);
  }
  const latest = [...byLeague.values()].map(([row]) => ({ id: row.leagueId, name: row.leagueName, date: row.date }))
    .concat(data.tournaments).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 4);

  return <div className="space-y-5">
    {tab !== "resumo" && <YearNavigation path={path} tab={tab} year={year} years={data.years} />}
    {tab !== "conquistas" && <section className="glass-card space-y-3 p-4">
      <h2 className="text-sm font-black">{year ? `Temporada de ${year}` : "Totais da carreira"}</h2>
      <StatStrip {...totals} />
    </section>}

    {tab === "resumo" && latest.length > 0 && <section className="glass-card space-y-2 p-4">
      <h2 className="text-sm font-black">Participações recentes</h2>
      {latest.map((item) => <p key={item.id} className="flex flex-wrap justify-between gap-2 text-sm">
        <span className="font-semibold">{item.name}</span><time dateTime={item.date} className="text-muted">{formatDate(item.date)}</time>
      </p>)}
      <Link href={`${path}?aba=estatisticas`} className="inline-block text-xs font-bold text-accent">Ver toda a carreira</Link>
    </section>}

    {tab === "estatisticas" && <>
      <section className="space-y-2">
        <h2 className="text-sm font-black">Peladas</h2>
        {[...byLeague.values()].map((rows) => {
          const seasons = Map.groupBy(rows, (row) => row.seasonId);
          return <details key={rows[0].leagueId} className="glass-card p-4">
            <summary className="cursor-pointer text-sm font-black">{rows[0].leagueName}</summary>
            {[...seasons.values()].map((season) => <section key={season[0].seasonId ?? "sem-temporada"} className="mt-4 space-y-2 border-t border-border pt-3">
              <h3 className="text-xs font-bold text-muted">{season[0].seasonNumber ? `Temporada ${season[0].seasonNumber}` : "Sem temporada"}</h3>
              {season.map((row) => <div key={row.roundType} className="space-y-1">
                <p className="text-xs font-bold">{row.roundType === "official" ? "Oficiais" : "Amistosos"}{row.roundType === "official" ? ` · ${row.points} pts` : ""}</p>
                <StatStrip {...row} />
              </div>)}
            </section>)}
          </details>;
        })}
        {!byLeague.size && <p className="text-sm text-muted">Nenhuma pelada neste período.</p>}
      </section>
      <section className="space-y-2">
        <h2 className="text-sm font-black">Torneios</h2>
        {data.tournaments.map((tour) => <article className="glass-card space-y-2 p-4" key={tour.id}>
          <h3 className="text-sm font-black">{tour.name}</h3>
          <p className="text-xs text-muted">{formatDate(tour.date)} · {tour.points} pts{tour.champion ? " · Campeão" : ""}</p>
          <StatStrip {...tour} />
        </article>)}
        {!data.tournaments.length && <p className="text-sm text-muted">Nenhum torneio neste período.</p>}
      </section>
    </>}

    {tab !== "estatisticas" && <section className="glass-card space-y-2 p-4">
      <h2 className="text-sm font-black">{tab === "resumo" ? "Conquistas recentes" : "Conquistas"}</h2>
      {(tab === "resumo" ? data.achievements.slice(0, 3) : data.achievements).map((honor) => (
        <article className="rounded-xl bg-background/60 p-3" key={`${honor.origin}:${honor.kind}:${honor.date}`}>
          <p className="text-sm font-bold text-accent">{honor.label}</p>
          <p className="text-xs text-muted">{honor.name} · {formatDate(honor.date)}</p>
        </article>
      ))}
      {!data.achievements.length && <p className="text-sm text-muted">Nenhuma conquista registrada neste período.</p>}
    </section>}
  </div>;
}
