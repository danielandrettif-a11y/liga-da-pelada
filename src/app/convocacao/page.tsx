import { Suspense } from "react";
import Link from "next/link";
import type { Metadata } from "next";
import { CallupBoard } from "@/components/CallupBoard";
import { CalendarPlus } from "@/components/icons";
import { getActiveCallup, getActiveCallups } from "@/lib/actions/callups";
import { getSelectableLeaguePlayers } from "@/lib/actions/players";
import { getCurrentAccount } from "@/lib/auth";
import { getLeagueConfig } from "@/lib/actions/league";

import { getFantasyQuickHighlights } from "@/lib/actions/fantasy";
import { getStadiums } from "@/lib/actions/stadiums";
import { labelCallupTabs } from "@/lib/callup-ui";
import { getAllPlayersEquippedCosmeticsMap } from "@/lib/actions/cosmetics";
import { getDraftWorkspace, hasCallupDraft } from "@/lib/actions/draft";
import { getCollectiveRoom } from "@/lib/actions/collective";
import { DraftBoard } from "@/components/DraftBoard";
import { CollectiveRoom } from "@/components/CollectiveRoom";
import { WeatherBadge } from "@/components/WeatherBadge";
import { CollectiveNavLink } from "@/components/CollectiveNavLink";
import { Flag, Sparkles } from "@/components/icons";
import { getEventWeather } from "@/lib/weather";
import { getSelectedLeague } from "@/lib/league-context";
import { TournamentGathering } from "@/components/TournamentGathering";

export const revalidate = 0;

async function safely<T>(value: Promise<T>, fallback: T): Promise<T> {
  try {
    return await value;
  } catch {
    return fallback;
  }
}

export async function generateMetadata(): Promise<Metadata> {
  const callup = await getActiveCallup();
  const dateFormatted = callup?.date
    ? new Intl.DateTimeFormat("pt-BR", { weekday: "short", day: "2-digit", month: "2-digit" }).format(
        new Date(`${callup.date}T12:00:00`)
      )
    : "";

  const title = callup
    ? `⚽ Convocação Aberta (${dateFormatted}) - Pelada de Baixa Qualidade`
    : "Convocação - Pelada de Baixa Qualidade";

  const description = callup
    ? `Presença aberta para a próxima pelada! Toque para confirmar sua vaga ou acompanhar a lista de confirmados.`
    : "Confirme sua presença e escale seu time no Cartola.";

  return {
    title,
    description,
    openGraph: {
      title,
      description,
      type: "website",
      images: [
        {
          url: "/icons/pelada-bq-v2-512.png",
          width: 512,
          height: 512,
          alt: "Pelada de Baixa Qualidade",
        },
      ],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: ["/icons/pelada-bq-v2-512.png"],
    },
  };
}

export default async function ConvocacaoPage({
  searchParams,
}: {
  searchParams: Promise<{ callup?: string; invite?: string; list?: string; section?: string; setup?: string }>;
}) {
  const params = await searchParams;
  const tournamentLeague = await getSelectedLeague();
  if (tournamentLeague?.isTournamentMode && !params.invite) return <TournamentGathering />;
  const [callups, account, selectedLeague] = await Promise.all([
    getActiveCallups({ callupId: params.callup, inviteToken: params.invite }),
    getCurrentAccount(),
    getSelectedLeague(),
  ]);
  if (callups.length === 0) {
    return (
      <div className="flex min-h-[65vh] flex-col items-center justify-center text-center">
        <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-surface"><CalendarPlus className="h-8 w-8 text-muted" /></div>
        <h1 className="mt-4 text-xl font-black text-foreground">Nenhuma convocação aberta</h1>
        <p className="mt-2 max-w-xs text-sm text-muted">
          {params.invite && !account.user ? "Entre na sua conta para abrir o convite da lista." : "Quando o ADM abrir a próxima lista, ela aparecerá aqui."}
        </p>
        {params.invite && !account.user && (
          <Link href={`/login?next=${encodeURIComponent(`/convocacao?invite=${params.invite}`)}`} className="mt-6 rounded-xl bg-accent px-5 py-3 text-sm font-black text-background">Entrar para abrir convite</Link>
        )}
        <Link href="/" className={params.invite && !account.user ? "mt-3 rounded-xl border border-border px-5 py-3 text-sm font-bold text-foreground" : "mt-6 rounded-xl border border-border px-5 py-3 text-sm font-bold text-foreground"}>Voltar ao início</Link>
      </div>
    );
  }

  const callup = callups.find((item) => item.id === params.callup) || callups[0];
  const labeledCallups = labelCallupTabs(callups);
  const canUseSections = Boolean(account.user && selectedLeague?.featureTier !== "quick");
  const [draftWorkspace, collectiveRoom, hasDraft] = await Promise.all([
    canUseSections && params.section === "draft" ? safely(getDraftWorkspace(callup.id), null) : null,
    canUseSections && params.section === "collective"
      ? safely(getCollectiveRoom(callup.id), null) : null,
    canUseSections && params.section !== "draft" ? safely(hasCallupDraft(callup.id), false) : false,
  ]);
  const section = draftWorkspace ? "draft" : collectiveRoom ? "collective" : "list";
  const showDraft = Boolean(draftWorkspace || hasDraft);
  const showCollective = Boolean(collectiveRoom);

  return (
    <div className="min-w-0 overflow-x-clip">
      {labeledCallups.length > 1 && (
        <nav className="mb-4 flex snap-x gap-2 overflow-x-auto pb-1 hide-scrollbar" aria-label="Convocações abertas">
          {labeledCallups.map((item) => {
            const active = item.id === callup.id;
            const date = new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit" })
              .format(new Date(`${item.date}T12:00:00`));
            return (
              <Link
                key={item.id}
                href={`/convocacao?callup=${item.id}`}
                aria-current={active ? "page" : undefined}
                className={`shrink-0 snap-start rounded-xl border px-3 py-2 text-[10px] font-black uppercase transition-colors ${active ? "border-accent bg-accent text-background" : "border-border bg-surface text-muted"}`}
              >
                {item.tabLabel} · {date}
              </Link>
            );
          })}
        </nav>
      )}
      {(showDraft || showCollective) && (
        <nav className={`mb-4 grid rounded-2xl border border-border bg-surface p-1 ${showDraft && showCollective ? "grid-cols-3" : "grid-cols-2"}`} aria-label="Áreas da convocação">
          <Link href={`/convocacao?callup=${callup.id}`} className={`flex items-center justify-center gap-1.5 rounded-xl px-2 py-2.5 text-[10px] font-black uppercase ${section === "list" ? "bg-accent text-background" : "text-muted"}`}><Flag className="h-4 w-4" /> Lista</Link>
          {showDraft && <Link href={`/convocacao?callup=${callup.id}&section=draft`} className={`flex items-center justify-center gap-1.5 rounded-xl px-2 py-2.5 text-[10px] font-black uppercase ${section === "draft" ? "bg-accent text-background" : "text-muted"}`}><Sparkles className="h-4 w-4" /> Draft</Link>}
          {showCollective && <CollectiveNavLink callupId={callup.id} currentUserId={account.user?.id || null} initialUnread={collectiveRoom?.summary.unreadCount || 0} active={section === "collective"} />}
        </nav>
      )}
      {section === "draft" && draftWorkspace ? <DraftBoard workspace={draftWorkspace} /> : section === "collective" && collectiveRoom ? <CollectiveRoom room={collectiveRoom} compact /> : (
        <Suspense fallback={<p role="status" className="py-4 text-sm text-muted">Carregando lista…</p>}>
          <CallupList callup={callup} account={account} selectedLeague={selectedLeague} params={params} />
        </Suspense>
      )}
    </div>
  );
}


async function CallupList({
  callup,
  account,
  selectedLeague,
  params,
}: {
  callup: Awaited<ReturnType<typeof getActiveCallups>>[number];
  account: Awaited<ReturnType<typeof getCurrentAccount>>;
  selectedLeague: Awaited<ReturnType<typeof getSelectedLeague>>;
  params: { list?: string; setup?: string; invite?: string };
}) {
  const [leagueConfig, fantasyHighlights, stadiums, cosmeticsMap, selectablePlayers] = await Promise.all([
    safely(getLeagueConfig(), null),
    selectedLeague?.featureTier === "complete" ? safely(getFantasyQuickHighlights(), null) : null,
    safely(getStadiums(), []),
    safely(getAllPlayersEquippedCosmeticsMap(), new Map()),
    account.user ? safely(getSelectableLeaguePlayers(callup.league_id), []) : [],
  ]);
  const visibleSelectablePlayers = selectedLeague?.featureTier === "quick"
    ? selectablePlayers.filter((player) => player.member_category === "guest")
    : selectablePlayers;
  const stadiumName = callup.stadium_name || leagueConfig?.stadium_name || null;
  const stadiumMapUrl = callup.stadium_map_url || leagueConfig?.stadium_map_url || null;
  const stadium = stadiums.find((item) => item.id === callup.stadium_id);

  return (
    <CallupBoard
      key={callup.id}
      callup={callup}
      currentUserId={account.user?.id || null}
      currentPlayerId={account.profile?.player_id || null}
      isAuthenticated={Boolean(account.user)}
      isAdmin={account.isAdmin}
      selectablePlayers={visibleSelectablePlayers}
      stadiumName={stadiumName}
      stadiumMapUrl={stadiumMapUrl}
      stadiums={stadiums}
      fantasyHighlights={fantasyHighlights}
      playerCosmetics={Object.fromEntries(cosmeticsMap)}
      initialListTab={params.list === "waitlist" ? "waitlist" : "confirmed"}
      initialPlayerSetupOpen={account.isAdmin && params.setup === "players"}
      cartolaEnabled={selectedLeague?.featureTier === "complete"}
      allowDirectRead={process.env.CALLUPS_API_ENABLED === "true" && Boolean(account.profile?.player_id && selectedLeague) && !params.invite}
      loginReturnTo={params.invite ? `/c/${encodeURIComponent(params.invite)}` : "/convocacao"}
      weatherBadge={
        <Suspense fallback={null}>
          <CallupWeather
            latitude={stadium?.latitude}
            longitude={stadium?.longitude}
            date={callup.date}
            startTime={callup.start_time || "08:00"}
            durationMinutes={leagueConfig?.event_duration_minutes || 120}
            locationName={stadiumName}
          />
        </Suspense>
      }
      soloMode={selectedLeague?.featureTier === "quick"}
    />
  );
}

async function CallupWeather({ locationName, ...event }: Parameters<typeof getEventWeather>[0] & {
  locationName: string | null;
}) {
  const weather = await safely(getEventWeather(event), null);
  return <WeatherBadge weather={weather} locationName={locationName} />;
}
