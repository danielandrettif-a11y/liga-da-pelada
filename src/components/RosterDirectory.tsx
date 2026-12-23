"use client";

import { useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import Image from "next/image";
import type { Player } from "@/lib/types";
import { PlayerAvatar } from "./PlayerAvatar";
import { PlayersStatsGrid, type PlayerStats } from "./PlayersStatsGrid";
import { RosterUnreadLink } from "./RosterUnreadLink";
import { markRosterActivitySeen } from "@/lib/actions/registrations";
import { Crown, Loader2, Microphone, Users } from "@/components/icons";

import type { EquippedCosmeticsSummary } from "@/lib/actions/cosmetics";
import { cosmeticBackgroundPosition, cosmeticHighResolutionImage, cosmeticVisual } from "@/lib/fantasy/cosmetics";
import { useUrlState } from "@/lib/useUrlState";

type RosterFilter = "all" | "players" | "wags" | "supporters";
type RosterView = "roster" | "collective" | "pass";
type StatsMode = "ranked" | "friendly";

type Props = {
  officialPlayers: Record<StatsMode, PlayerStats[]>;
  activeGuests: Record<StatsMode, PlayerStats[]>;
  wags: PlayerStats[];
  supporters: PlayerStats[];
  playerCosmetics?: Record<string, EquippedCosmeticsSummary>;
  unreadPlayerIds?: string[];
  unreadSeenThrough?: string | null;
  initialView?: RosterView;
  initialFilter?: RosterFilter;
  initialStatsMode?: StatsMode;
  seasonPass?: ReactNode;
  collective?: ReactNode;
  collectiveLoaded?: boolean;
  tournamentMode?: boolean;
  showCollective?: boolean;
  showPass?: boolean;
  seasonPassProgress?: number;
  seasonPassMaxProgress?: number;
};

const FILTERS: Array<{ value: RosterFilter; label: string }> = [
  { value: "all", label: "Todos" },
  { value: "players", label: "Jogadores" },
  { value: "wags", label: "WAGs" },
  { value: "supporters", label: "Torcida" },
];
const ROSTER_VIEWS: readonly RosterView[] = ["roster", "collective", "pass"];
const ROSTER_FILTERS: readonly RosterFilter[] = ["all", "players", "wags", "supporters"];
const STATS_MODES: readonly StatsMode[] = ["ranked", "friendly"];

function SectionDivider({ title, subtitle, count, tone = "accent" }: { title: string; subtitle: string; count?: number; tone?: "accent" | "warning" | "muted" }) {
  const toneClass = tone === "warning"
    ? "border-warning/30 bg-warning/10 text-warning"
    : tone === "muted"
      ? "border-border bg-surface text-muted"
      : "border-accent/30 bg-accent/10 text-accent";

  return (
    <div className="flex items-center gap-3 py-1">
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <h2 className="whitespace-nowrap text-sm font-black text-foreground">{title}</h2>
          {count != null && <span className={`rounded-full border px-2 py-0.5 text-[9px] font-black ${toneClass}`}>{count}</span>}
        </div>
        <p className="mt-0.5 text-[10px] text-muted">{subtitle}</p>
      </div>
      <div className="h-px min-w-5 flex-1 bg-gradient-to-r from-border to-transparent" />
    </div>
  );
}

function CommunityGrid({ players, label, unreadPlayerIds, playerCosmetics }: { players: Player[]; label: "WAG" | "Torcida"; unreadPlayerIds: Set<string>; playerCosmetics?: Record<string, EquippedCosmeticsSummary> }) {
  if (players.length === 0) {
    return <div className="rounded-2xl border border-dashed border-border p-6 text-center text-xs text-muted">Nenhum perfil nesta categoria.</div>;
  }

  return (
    <div className="grid min-w-0 grid-cols-2 gap-3">
      {players.map((player) => {
        const cosmetic = playerCosmetics?.[player.id];
        const bannerImg = cosmeticHighResolutionImage(cosmetic?.bannerAssetKey);
        const cardGradient = cosmetic?.bannerAssetKey ? `bg-gradient-to-b ${cosmeticVisual(cosmetic.bannerAssetKey)}/30` : "";

        return (
          <RosterUnreadLink key={player.id} href={`/jogadores/${player.id}`} unread={unreadPlayerIds.has(player.id)} className="block h-full min-w-0">
            <div
              className={`glass-card glass-card-hover relative min-w-0 overflow-hidden p-3.5 text-center h-full ${cardGradient}`}
            >
              {bannerImg && <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 h-28 overflow-hidden"><Image src={bannerImg} alt="" fill quality={90} sizes="(max-width: 768px) 50vw, 360px" className="object-cover" style={{ objectPosition: cosmeticBackgroundPosition("banner", cosmetic?.bannerAssetKey) }} /><div className="absolute inset-0 bg-gradient-to-b from-black/5 via-[#06150d]/30 to-[#06150d]" /></div>}
              {cosmetic?.bannerAssetKey && <div className="pointer-events-none absolute inset-0 opacity-15 bg-[radial-gradient(ellipse_at_top,_var(--tw-gradient-stops))] from-accent via-transparent to-transparent" />}
              <div className="relative z-10">
                <div className="relative mx-auto w-fit">
                  <PlayerAvatar name={player.name} avatarUrl={player.avatar_url} frameKey={cosmetic?.frameKey} auraKey={cosmetic?.auraKey} className="h-20 w-20 rounded-full border-2 border-accent/25 bg-surface text-lg font-black text-muted ring-4 ring-background" />
                  <span className="absolute -bottom-2 left-1/2 z-30 -translate-x-1/2 whitespace-nowrap rounded-full border border-accent/35 bg-background px-2 py-0.5 text-[8px] font-black uppercase tracking-wider text-accent shadow-[0_2px_8px_rgba(0,0,0,.6)]">{label}</span>
                </div>
                <p className="mt-3 truncate text-sm font-black text-foreground">{player.name}</p>
                {player.nickname && <p className="mt-0.5 truncate text-[10px] italic text-muted">“{player.nickname}”</p>}
              </div>
            </div>
          </RosterUnreadLink>
        );
      })}
    </div>
  );
}

export function RosterDirectory({ officialPlayers, activeGuests, wags, supporters, playerCosmetics, unreadPlayerIds = [], unreadSeenThrough = null, initialView = "roster", initialFilter = "all", initialStatsMode = "ranked", seasonPass, collective, collectiveLoaded = false, showCollective = false, showPass = true, seasonPassProgress, seasonPassMaxProgress = 40, tournamentMode = false }: Props) {
  const router = useRouter();
  const [selectedView, setView] = useUrlState({ key: "view", initialValue: initialView, defaultValue: "roster", allowedValues: ROSTER_VIEWS });
  const [passPending, startPassTransition] = useTransition();
  const [selectedFilter, setFilter] = useUrlState({ key: "filter", initialValue: initialFilter, defaultValue: "all", allowedValues: ROSTER_FILTERS, history: "replace" });
  const [selectedStatsMode, setStatsMode] = useUrlState({ key: "stats", initialValue: initialStatsMode, defaultValue: "ranked", allowedValues: STATS_MODES, history: "replace" });
  const view = tournamentMode ? "roster" : selectedView;
  const filter = tournamentMode && selectedFilter !== "supporters" ? "players" : selectedFilter;
  const statsMode = tournamentMode ? "ranked" : selectedStatsMode;
  const filters = tournamentMode ? FILTERS.filter(({ value }) => value === "players" || value === "supporters") : FILTERS;
  const [visibleUnreadPlayerIds, setVisibleUnreadPlayerIds] = useState(unreadPlayerIds);
  const passPanelRef = useRef<HTMLElement>(null);
  const unreadIds = new Set(visibleUnreadPlayerIds);
  const showPlayers = filter === "all" || filter === "players";
  const showWags = filter === "all" || filter === "wags";
  const showSupporters = filter === "all" || filter === "supporters";
  const visibleOfficialPlayers = officialPlayers[statsMode];
  const visibleGuests = activeGuests[statsMode];

  useEffect(() => setVisibleUnreadPlayerIds(unreadPlayerIds), [unreadPlayerIds]);

  // A visita ao Elenco é a confirmação de leitura. Antes, a confirmação só
  // ocorria se o card individual atingisse 55% da tela, o que fazia o aviso
  // voltar quando a pessoa já tinha visto a novidade pela própria aba.
  useEffect(() => {
    if (view !== "roster" || !unreadSeenThrough || visibleUnreadPlayerIds.length === 0) return;

    let cancelled = false;
    // O RPC grava o horario do proprio banco. Isso evita o badge reaparecer por
    // diferencas de relogio ou por um evento com o mesmo timestamp do cursor.
    void markRosterActivitySeen().then((result) => {
      if (cancelled || !result.success) return;
      setVisibleUnreadPlayerIds([]);
      window.dispatchEvent(new CustomEvent("roster-unread-cleared"));
    });

    return () => {
      cancelled = true;
    };
  }, [unreadSeenThrough, view, visibleUnreadPlayerIds.length]);

  useEffect(() => {
    if (view !== "pass") return;

    const frame = window.requestAnimationFrame(() => {
      passPanelRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    });

    return () => window.cancelAnimationFrame(frame);
  }, [view]);

  function openSeasonPass() {
    if (seasonPass) {
      setView("pass");
      return;
    }
    startPassTransition(() => router.push("/jogadores?view=pass"));
  }

  function openCollective() {
    if (collectiveLoaded) {
      setView("collective");
      return;
    }
    startPassTransition(() => router.push("/jogadores?view=collective"));
  }

  return (
    <div className="space-y-7">
      {!tournamentMode && <div className="sticky top-20 z-30 -mx-1 rounded-[1.4rem] border border-border bg-background/95 p-1.5 shadow-xl shadow-black/20 backdrop-blur-xl">
        <div className={`grid gap-1.5 ${showCollective && showPass ? "grid-cols-3" : "grid-cols-2"}`} role="tablist" aria-label="Alternar entre elenco, coletiva e passe de temporada">
          <button
            type="button"
            role="tab"
            aria-selected={view === "roster"}
            onClick={() => setView("roster")}
            className={`flex min-h-16 min-w-0 flex-col items-center justify-center rounded-[1.05rem] border px-1.5 py-2 text-center transition-all ${view === "roster" ? "border-accent bg-accent text-background shadow-[0_0_18px_rgba(204,255,0,.16)]" : "border-transparent text-muted hover:border-border hover:bg-surface hover:text-foreground"}`}
          >
            <span className="flex items-center justify-center gap-1.5 text-[11px] font-black leading-none min-[390px]:text-xs">
              <Users className="h-4 w-4 shrink-0" /> Elenco
            </span>
            <span className={`mt-1 text-[8px] font-bold uppercase tracking-[0.1em] ${view === "roster" ? "text-background/65" : "text-muted/70"}`}>Jogadores</span>
          </button>

          {showCollective && (
            <button
              type="button"
              role="tab"
              aria-selected={view === "collective"}
              disabled={passPending}
              onClick={openCollective}
              className={`flex min-h-16 min-w-0 flex-col items-center justify-center rounded-[1.05rem] border px-1.5 py-2 text-center transition-all disabled:opacity-70 ${view === "collective" ? "border-accent bg-accent text-background shadow-[0_0_18px_rgba(204,255,0,.16)]" : "border-transparent text-muted hover:border-border hover:bg-surface hover:text-foreground"}`}
            >
              <span className="flex items-center justify-center gap-1.5 text-[11px] font-black leading-none min-[390px]:text-xs">
                <Microphone className="h-4 w-4 shrink-0" /> Coletiva
              </span>
              <span className={`mt-1 text-[8px] font-bold uppercase tracking-[0.1em] ${view === "collective" ? "text-background/65" : "text-muted/70"}`}>Resenha</span>
            </button>
          )}

          {showPass && (
            <button
              type="button"
              role="tab"
              aria-selected={view === "pass"}
              disabled={passPending}
              onClick={openSeasonPass}
              className={`relative flex min-h-16 min-w-0 flex-col items-center justify-center overflow-hidden rounded-[1.05rem] border px-1.5 py-2 text-center transition-all disabled:opacity-70 ${view === "pass" ? "border-[#cb8cff] bg-gradient-to-b from-[#7135a5] to-[#4a226e] text-white shadow-[0_0_18px_rgba(159,92,255,.32)]" : "border-[#8249aa]/45 bg-[#24122f]/65 text-[#ead8f8] hover:border-[#a761e8]/70 hover:bg-[#321844]"}`}
            >
              <span className="pointer-events-none absolute -right-5 -top-7 h-16 w-16 rounded-full bg-[#d5ff37]/10 blur-xl" />
              <span className="relative flex items-center justify-center gap-1.5 text-[11px] font-black leading-none min-[390px]:text-xs">
                {passPending ? <Loader2 className="h-4 w-4 shrink-0 animate-spin" /> : <Crown className="h-4 w-4 shrink-0" />}
                <span className="whitespace-nowrap">Passe BQ</span>
              </span>
              <span className={`relative mt-1 rounded-full px-2 py-0.5 text-[8px] font-black uppercase tracking-[0.08em] ${view === "pass" ? "bg-black/20 text-[#e7ff76]" : "bg-[#a761e8]/15 text-[#d9b6f5]"}`}>
                {passPending ? "Carregando" : seasonPassProgress == null ? "Abrir trilha" : `${seasonPassProgress}/${seasonPassMaxProgress} casas`}
              </span>
            </button>
          )}
        </div>
      </div>}

      {view === "roster" && <>
        <div className="rounded-2xl border border-border bg-surface p-1.5">
          <div className={`grid gap-1 ${tournamentMode ? "grid-cols-2" : "grid-cols-4"}`} role="tablist" aria-label="Filtrar elenco por categoria">
          {filters.map((item) => (
            <button key={item.value} type="button" role="tab" aria-selected={filter === item.value} onClick={() => setFilter(item.value)} className={`min-w-0 rounded-xl px-1 py-2.5 text-[10px] font-black transition-colors ${filter === item.value ? "bg-accent text-background shadow-[0_0_18px_rgba(204,255,0,.16)]" : "text-muted hover:bg-background hover:text-foreground"}`}>
              <span className="block truncate">{item.label}</span>
            </button>
          ))}
          </div>
        </div>

      {showPlayers && !tournamentMode && (
        <div className="rounded-2xl border border-border bg-surface p-1.5">
          <p className="px-2 pb-1.5 pt-1 text-[9px] font-black uppercase tracking-[0.16em] text-muted">Estatísticas exibidas</p>
          <div className="grid grid-cols-2 gap-1" role="tablist" aria-label="Alternar estatísticas por modo de jogo">
            <button type="button" role="tab" aria-selected={statsMode === "ranked"} onClick={() => setStatsMode("ranked")} className={`rounded-xl py-2.5 text-[11px] font-black transition-colors ${statsMode === "ranked" ? "bg-accent text-background" : "text-muted hover:bg-background"}`}>
              Ranked
            </button>
            <button type="button" role="tab" aria-selected={statsMode === "friendly"} onClick={() => setStatsMode("friendly")} className={`rounded-xl py-2.5 text-[11px] font-black transition-colors ${statsMode === "friendly" ? "bg-warning text-background" : "text-muted hover:bg-background"}`}>
              Amistosos
            </button>
          </div>
        </div>
      )}

      {showPlayers && (
        <section className="scroll-mt-36 space-y-4">
          <SectionDivider title={tournamentMode ? "Jogadores" : "Jogadores oficiais"} subtitle={tournamentMode ? "Participantes do torneio" : statsMode === "ranked" ? "Atletas que disputam o Ranked" : "Desempenho separado nos amistosos"} count={visibleOfficialPlayers.length} />
          <PlayersStatsGrid players={visibleOfficialPlayers} unreadPlayerIds={unreadIds} playerCosmetics={playerCosmetics} />
        </section>
      )}

      {showPlayers && visibleGuests.length > 0 && (
        <section className="scroll-mt-36 space-y-4">
          <SectionDivider title="Convidados" subtitle="Participações temporárias com histórico preservado" count={visibleGuests.length} tone="warning" />
          <PlayersStatsGrid players={visibleGuests} unreadPlayerIds={unreadIds} playerCosmetics={playerCosmetics} />
        </section>
      )}

      {showWags && (
        <section className="scroll-mt-36 space-y-4">
          <SectionDivider title="WAGs" subtitle="A comissão que acompanha a resenha" count={wags.length} tone="warning" />
          <CommunityGrid players={wags} label="WAG" unreadPlayerIds={unreadIds} playerCosmetics={playerCosmetics} />
        </section>
      )}

      {showSupporters && (
        <section className="scroll-mt-36 space-y-4">
          <SectionDivider title="Torcida" subtitle="Quem empurra a pelada do lado de fora" count={supporters.length} tone="muted" />
          <CommunityGrid players={supporters} label="Torcida" unreadPlayerIds={unreadIds} playerCosmetics={playerCosmetics} />
        </section>
      )}
      </>}

      {view === "collective" && <section className="scroll-mt-36">{collective || <div className="rounded-2xl border border-border bg-surface p-6 text-center"><p className="font-black text-foreground">Nenhuma coletiva recente</p><p className="mt-2 text-pretty text-xs leading-5 text-muted">A conversa aparece aqui quando os times da próxima rodada forem definidos.</p></div>}</section>}
      {view === "pass" && <section ref={passPanelRef} className="scroll-mt-36">{seasonPass}</section>}
    </div>
  );
}
