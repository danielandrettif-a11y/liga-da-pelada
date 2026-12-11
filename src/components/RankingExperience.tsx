"use client";

import { useEffect, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import {
  ArrowDown,
  ArrowUp,
  CalendarDays,
  Crown,
  Share2,
  Sparkles,
  Target,
  Trophy,
} from "@/components/icons";
import type {
  RankingEntry,
  RankingExperienceData,
  RankingFilter,
  RankingView,
} from "@/lib/ranking";
import { formatRankingPoints, roundRankingPoints } from "@/lib/ranking";
import { formatDateShort } from "@/lib/utils";
import { PlayerAvatar } from "./PlayerAvatar";
import { CosmeticNameplate } from "./fantasy/CosmeticNameplate";
import { RANKED_GOALKEEPER_SCORING_RULES, RANKED_SCORING_RULES } from "@/lib/ranked-scoring";
import { useUrlState } from "@/lib/useUrlState";
import { CombatBeltBadges } from "./CombatBeltBadges";

const loadRankingPlayerCardModal = () =>
  import("./RankingPlayerCardModal").then((module) => module.RankingPlayerCardModal);

const RankingPlayerCardModal = dynamic(loadRankingPlayerCardModal, {
  loading: () => (
    <div className="mobile-dialog-backdrop z-[99999] flex items-center justify-center bg-black/80 backdrop-blur-sm">
      <p className="rounded-xl border border-accent/30 bg-[#07150d] px-4 py-3 text-xs font-black text-accent">
        Abrindo carta…
      </p>
    </div>
  ),
});

type Props = {
  data: RankingExperienceData;
  currentPlayerId: string | null;
  initialView?: RankingView;
  initialFilter?: string;
};

const RANKING_VIEWS: readonly RankingView[] = ["season", "latest", "month", "current"];
const RANKING_FILTERS: readonly RankingFilter[] = ["general", "pointsDef", "pointsAta", "goals", "assists", "wins", "winRate", "awards", "overall", "overallDef", "overallAta", "overallGol"];

const FILTERS: Array<{ key: RankingFilter; label: string }> = [
  { key: "general", label: "Geral" },
  { key: "pointsDef", label: "Pontos · DEF/VOL" },
  { key: "pointsAta", label: "Pontos · ATA/ALA" },
  { key: "goals", label: "Gols" },
  { key: "assists", label: "Assistências" },
  { key: "wins", label: "Vitórias" },
  { key: "winRate", label: "Aproveitamento" },
  { key: "awards", label: "Prêmios" },
  { key: "overall", label: "OVR geral" },
  { key: "overallDef", label: "OVR DEF/VOL" },
  { key: "overallAta", label: "OVR ATA/ALA" },
  { key: "overallGol", label: "OVR GOL" },
];

const FILTER_LABELS: Record<RankingFilter, string> = {
  general: "pontos",
  pointsDef: "pontos",
  pointsAta: "pontos",
  legacy: "pontos básicos",
  goals: "gols",
  assists: "assistências",
  wins: "vitórias",
  winRate: "p.p. de aproveitamento",
  awards: "prêmios",
  overall: "OVR geral",
  overallDef: "OVR DEF/VOL",
  overallAlaMei: "OVR ALA",
  overallAta: "OVR ATA/ALA",
  overallGol: "OVR GOL",
};

function awardsTotal(entry: RankingEntry) {
  return entry.awards.roundMvp + entry.awards.topScorer + entry.awards.topAssister + entry.awards.kingOfWins;
}

function AwardBadges({ entry, compact = false }: { entry: RankingEntry; compact?: boolean }) {
  const size = compact ? "px-1 py-0.5 text-[6px]" : "px-1.5 py-0.5 text-[8px]";
  return (
    <div className={`flex flex-wrap ${compact ? "mt-1 justify-center gap-0.5" : "mt-1.5 gap-1"}`}>
      {entry.awards.roundMvp > 0 && <span className={`rounded bg-warning/10 font-black text-warning ${size}`}>Craque da rodada {entry.awards.roundMvp}x</span>}
      {entry.awards.topScorer > 0 && <span className={`rounded bg-accent/10 font-black text-accent ${size}`}>Artilheiro da rodada {entry.awards.topScorer}x</span>}
      {entry.awards.topAssister > 0 && <span className={`rounded bg-accent/10 font-black text-accent ${size}`}>Garçom da rodada {entry.awards.topAssister}x</span>}
      {entry.awards.kingOfWins > 0 && <span className={`rounded bg-amber-400/10 font-black text-amber-300 ${size}`}>Rei das vitórias {entry.awards.kingOfWins}x</span>}
    </div>
  );
}

function metricValue(entry: RankingEntry, filter: RankingFilter): number | null {
  if (filter === "legacy") return entry.legacyPoints;
  if (filter === "goals") return entry.goals;
  if (filter === "assists") return entry.assists;
  if (filter === "wins") return entry.wins;
  if (filter === "winRate") return entry.winRate;
  if (filter === "awards") return awardsTotal(entry);
  if (filter === "overall") return entry.overall ?? null;
  if (filter === "overallDef") return entry.overallPositions?.DEF ?? null;
  if (filter === "overallAlaMei") return entry.overallPositions?.ALA_MEI ?? null;
  if (filter === "overallAta") return entry.overallPositions?.ATA ?? null;
  if (filter === "overallGol") return entry.overallPositions?.GOL ?? null;
  return entry.points;
}

function sortRanking(entries: RankingEntry[], filter: RankingFilter) {
  return [...entries].sort((a, b) => {
    const metricDifference = (metricValue(b, filter) ?? Number.NEGATIVE_INFINITY) - (metricValue(a, filter) ?? Number.NEGATIVE_INFINITY);
    if (metricDifference !== 0) return metricDifference;
    if (b.points !== a.points) return b.points - a.points;
    if (b.wins !== a.wins) return b.wins - a.wins;
    if (b.goals !== a.goals) return b.goals - a.goals;
    return a.player.name.localeCompare(b.player.name, "pt-BR");
  });
}

function metricDisplay(entry: RankingEntry, filter: RankingFilter) {
  const value = metricValue(entry, filter);
  if (value == null) return "—";
  if (filter === "winRate") return `${value}%`;
  if (filter.startsWith("overall")) return value.toFixed(1);
  if (filter === "general" || filter === "pointsDef" || filter === "pointsAta" || filter === "legacy") return formatRankingPoints(value);
  return String(value);
}

function metricGap(above: RankingEntry | null, entry: RankingEntry, filter: RankingFilter) {
  if (!above) return null;
  const aboveValue = metricValue(above, filter);
  const currentValue = metricValue(entry, filter);
  if (aboveValue == null || currentValue == null) return null;
  if (filter.startsWith("overall")) return Math.max(0.1, Math.round((aboveValue - currentValue) * 10) / 10).toFixed(1);
  return formatRankingPoints(Math.max(1, roundRankingPoints(aboveValue - currentValue + 1)));
}

function podiumStyle(position: number) {
  if (position === 1) {
    return {
      ring: "border-[#f5cf52] shadow-[0_0_24px_rgba(245,207,82,.28)]",
      base: "from-[#866714]/80 via-[#4f3c08]/70 to-[#211a05]/80 border-[#d5ad38]/50",
      label: "text-[#f5d45e]",
    };
  }
  if (position === 2) {
    return {
      ring: "border-slate-300 shadow-[0_0_20px_rgba(203,213,225,.18)]",
      base: "from-slate-400/40 via-slate-600/25 to-slate-900/40 border-slate-300/30",
      label: "text-slate-300",
    };
  }
  return {
    ring: "border-[#c47a43] shadow-[0_0_20px_rgba(196,122,67,.18)]",
    base: "from-[#9b542a]/45 via-[#5b2c17]/35 to-[#271109]/60 border-[#b86d3b]/40",
    label: "text-[#d98a50]",
  };
}

export function RankingExperience({ data, currentPlayerId, initialView = "season", initialFilter = "general" }: Props) {
  const router = useRouter();
  const safeInitialFilter = RANKING_FILTERS.includes(initialFilter as RankingFilter) ? initialFilter as RankingFilter : "general";
  const [view, setView] = useUrlState({ key: "period", initialValue: initialView, defaultValue: "season", allowedValues: RANKING_VIEWS });
  const [filter, setFilter] = useUrlState({ key: "filter", initialValue: safeInitialFilter, defaultValue: "general", allowedValues: RANKING_FILTERS, history: "replace" });
  const [selected, setSelected] = useState<{ entry: RankingEntry; position: number } | null>(null);
  const [sharing, setSharing] = useState(false);
  const [shareMessage, setShareMessage] = useState("");

  useEffect(() => {
    const preload = window.setTimeout(() => void loadRankingPlayerCardModal(), 300);
    return () => window.clearTimeout(preload);
  }, []);

  useEffect(() => {
    if (!data.currentRound || view !== "current") return;
    const timer = window.setInterval(() => router.refresh(), 20000);
    return () => window.clearInterval(timer);
  }, [data.currentRound?.id, view, router]);

  useEffect(() => {
    if (view === "current" && !data.currentRound) setView("season");
  }, [view, data.currentRound, setView]);

  const sourceEntries = view === "current" && data.currentRound
    ? data.currentRound.entries
    : view === "latest" && data.latestRound
    ? data.latestRound.entries
    : view === "month" && data.monthly
      ? data.monthly.entries
      : data.general;
  const ranking = useMemo(() => sortRanking(sourceEntries.filter((entry) => {
    if (filter === "pointsDef") return entry.player.player_profile === "defensive";
    if (filter === "pointsAta") return entry.player.player_profile === "offensive";
    return true;
  }), filter), [sourceEntries, filter]);
  const podium = ranking.slice(0, 3);
  const podiumOrder = podium.length === 3 ? [podium[1], podium[0], podium[2]] : podium;
  const showPodium = podium.length >= 3;
  const currentPlayerIndex = currentPlayerId
    ? ranking.findIndex((entry) => entry.player.id === currentPlayerId)
    : -1;
  const pinnedEntry = currentPlayerIndex >= 5 ? ranking[currentPlayerIndex] : null;

  async function handleShare() {
    if (podium.length < 3) return;
    setSharing(true);
    setShareMessage("");
    try {
      // O gerador usa canvas e imagens em alta resolução; só entra no bundle
      // quando a pessoa realmente pede a arte para compartilhar.
      const { createPodiumStory: createStory } = await import("@/lib/ranking-story");
      const filterLabel = FILTERS.find((item) => item.key === filter)?.label || "Geral";
      const roundLabel = view === "current" && data.currentRound
        ? `Rodada ${String(data.currentRound.number).padStart(2, "0")} · ${filterLabel}`
        : view === "latest" && data.latestRound
        ? `Rodada ${String(data.latestRound.number).padStart(2, "0")} · ${filterLabel}`
        : view === "month" && data.monthly
          ? `${data.monthly.label} · ${filterLabel}`
          : filterLabel;
      const periodTitle = view === "current" || view === "latest" ? "PÓDIO DA RODADA" : view === "month" ? "PÓDIO DO MÊS" : "PÓDIO DA TEMPORADA";
      const blob = await createStory(podium, data.seasonLabel, roundLabel, periodTitle);
      const file = new File([blob], "podio-pelada-de-baixa-qualidade.png", { type: "image/png" });

      if (navigator.share && navigator.canShare?.({ files: [file] })) {
        await navigator.share({
          title: "Pódio da Pelada de Baixa Qualidade",
          text: "Veja o pódio da nossa pelada!",
          files: [file],
        });
      } else {
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = file.name;
        anchor.click();
        URL.revokeObjectURL(url);
        setShareMessage("Arte do pódio baixada!");
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      console.error("Erro ao compartilhar pódio:", error);
      setShareMessage("Não foi possível gerar a arte. Tente novamente.");
    } finally {
      setSharing(false);
    }
  }

  if (data.general.length === 0 && !data.currentRound) {
    return (
      <div className="glass-card flex flex-col items-center justify-center space-y-3 p-10 text-center">
        <div className="flex h-16 w-16 items-center justify-center rounded-full bg-surface">
          <Trophy className="h-8 w-8 text-muted" />
        </div>
        <h2 className="font-bold text-foreground">Nenhum dado ainda!</h2>
        <p className="text-sm text-muted">Jogue e encerre partidas para começar a pontuar no ranking.</p>
      </div>
    );
  }

  return (
    <div className={`space-y-5 ${pinnedEntry ? "pb-24" : "pb-16"}`}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-black text-foreground">Ranking</h1>
          <p className="mt-0.5 text-xs text-accent">{data.seasonLabel}</p>
        </div>
        <button
          type="button"
          onClick={handleShare}
          disabled={sharing || podium.length < 3}
          className="flex h-11 items-center gap-2 rounded-xl border border-accent/25 bg-accent/10 px-3 text-xs font-black text-accent disabled:opacity-40"
        >
          <Share2 className="h-4 w-4" />
          {sharing ? "Gerando..." : "Compartilhar"}
        </button>
      </div>

      <div className={`grid ${data.currentRound ? "grid-cols-4" : "grid-cols-3"} rounded-xl border border-border bg-surface p-1`} role="tablist" aria-label="Período do ranking">
        <button
          type="button"
          role="tab"
          aria-selected={view === "season"}
          onClick={() => setView("season")}
          className={`rounded-lg py-2.5 text-xs font-black transition-colors ${view === "season" ? "bg-accent text-background" : "text-muted"}`}
        >
          Temporada
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={view === "month"}
          onClick={() => data.monthly && setView("month")}
          disabled={!data.monthly}
          className={`rounded-lg py-2.5 text-xs font-black transition-colors disabled:opacity-40 ${view === "month" ? "bg-accent text-background" : "text-muted"}`}
        >
          Mês
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={view === "latest"}
          onClick={() => data.latestRound && setView("latest")}
          disabled={!data.latestRound}
          className={`rounded-lg py-2.5 text-xs font-black transition-colors disabled:opacity-40 ${view === "latest" ? "bg-accent text-background" : "text-muted"}`}
        >
          Última rodada
        </button>
        {data.currentRound && (
          <button type="button" role="tab" aria-selected={view === "current"} onClick={() => setView("current")}
            className={`rounded-lg px-1 py-2.5 text-[10px] font-black leading-tight transition-colors sm:text-xs ${view === "current" ? "bg-accent text-background" : "text-muted"}`}>
            Rodada atual
          </button>
        )}
      </div>

      {view === "season" && (
        <details className="group rounded-2xl border border-accent/30 bg-accent/[0.08] shadow-sm">
          <summary className="flex cursor-pointer list-none items-center gap-3 p-3.5 marker:hidden">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-xl bg-accent text-background font-black text-xs shadow-[0_0_10px_rgba(204,255,0,0.4)]">!</span>
            <span className="min-w-0 flex-1">
              <span className="block text-[11px] font-black uppercase tracking-wider text-accent">Ranking pelas 6 melhores partidas</span>
              <span className="block truncate text-[10px] text-muted group-open:hidden">Toque para entender a regra</span>
            </span>
            <span className="text-sm font-black text-accent transition-transform group-open:rotate-45">+</span>
          </summary>
          <p className="border-t border-accent/15 px-4 pb-4 pt-3 text-[11px] leading-relaxed text-foreground/90">
            {filter === "legacy"
              ? <>O Legado soma as <strong className="text-accent">6 melhores atuações pelos scouts básicos</strong>, sem bônus de posição.</>
              : <>A Geral soma as <strong className="text-accent">6 melhores atuações oficiais</strong>, já com os bônus posicionais.</>} Faltas ou dias ruins não prejudicam sua classificação. Toque em qualquer atleta para ver as partidas e a nota de corte.
          </p>
        </details>
      )}

      {view === "current" && data.currentRound && (
        <div className="flex items-center gap-2 rounded-xl border border-accent/25 bg-accent/[0.06] px-3 py-2.5 text-xs text-muted">
          <CalendarDays className="h-4 w-4 shrink-0 text-accent" />
          <span>Rodada {String(data.currentRound.number).padStart(2, "0")} · {formatDateShort(data.currentRound.date)} · prévia das partidas encerradas</span>
        </div>
      )}

      {view === "latest" && data.latestRound && (
        <div className="flex items-center gap-2 rounded-xl border border-border bg-surface/60 px-3 py-2.5 text-xs text-muted">
          <CalendarDays className="h-4 w-4 text-accent" />
          Rodada {String(data.latestRound.number).padStart(2, "0")} · {formatDateShort(data.latestRound.date)}
        </div>
      )}

      {view === "month" && data.monthly && (
        <div className="flex items-center gap-2 rounded-xl border border-border bg-surface/60 px-3 py-2.5 text-xs text-muted">
          <CalendarDays className="h-4 w-4 text-accent" />
          {data.monthly.label} · todas as rodadas finalizadas do mês
        </div>
      )}

      <details className="group overflow-hidden rounded-2xl border border-border bg-surface/60">
        <summary className="flex cursor-pointer list-none items-center gap-3 p-3.5 marker:hidden">
          <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-accent/10 text-accent">⚡</span>
          <span className="min-w-0 flex-1">
            <span className="block text-xs font-black text-foreground">Como pontuar no ranking</span>
            <span className="block text-[10px] text-muted">Regras Coluna C por função jogada</span>
          </span>
          <span className="text-lg font-black text-accent transition-transform group-open:rotate-45">+</span>
        </summary>
        <div className="grid grid-cols-2 gap-2 border-t border-border p-3 sm:grid-cols-4">
          {[...RANKED_SCORING_RULES, ...RANKED_GOALKEEPER_SCORING_RULES].map((rule) => (
            <div key={rule.key} className="rounded-xl border border-white/[.06] bg-background/55 p-2.5">
              <p className="text-[11px] font-black text-foreground">{rule.icon} {rule.label}</p>
              <p className={`mt-1 font-athletic text-base font-black ${rule.points >= 0 ? "text-accent" : "text-danger"}`}>
                {rule.points > 0 ? "+" : ""}{rule.points.toLocaleString("pt-BR")}{"suffix" in rule ? rule.suffix : " pts"}
              </p>
            </div>
          ))}
          <p className="col-span-2 rounded-xl border border-accent/15 bg-accent/[0.06] p-2.5 text-[10px] leading-relaxed text-muted sm:col-span-4">
            Vitória, empate e derrota não pontuam. Quem alternar entre linha e gol recebe cada scout pela função em que o lance aconteceu, sem duplicação.
          </p>
        </div>
      </details>

      <details className="rounded-xl border border-border bg-surface p-3">
        <summary className="cursor-pointer text-xs font-black text-foreground">Filtros · {FILTERS.find((item) => item.key === filter)?.label}</summary>
        <p className="mt-2 text-[10px] text-muted">Pontos por posição usam a tag atual do jogador nesta pelada.</p>
        <div className="mt-3 flex flex-wrap gap-2">
        {FILTERS.map((item) => (
          <button
            key={item.key}
            type="button"
            onClick={() => setFilter(item.key)}
            className={`shrink-0 rounded-full border px-3.5 py-2 text-xs font-black transition-colors ${filter === item.key ? "border-accent bg-accent text-background" : "border-border bg-surface text-muted"}`}
          >
            {item.label}
          </button>
        ))}
        </div>
      </details>

      {shareMessage && (
        <p className={`rounded-lg p-2.5 text-center text-xs font-bold ${shareMessage.includes("baixada") ? "bg-success/10 text-success" : "bg-danger/10 text-danger"}`}>
          {shareMessage}
        </p>
      )}

      {showPodium && (
        <section aria-label="Pódio do ranking" className="mx-auto grid w-full max-w-[368px] grid-cols-3 items-end gap-2 pt-7 sm:gap-3">
            {podiumOrder.map((entry, visualIndex) => {
              const position = visualIndex === 0 ? 2 : visualIndex === 1 ? 1 : 3;
              const style = podiumStyle(position);
              const height = position === 1 ? "h-20" : position === 2 ? "h-[3.5rem]" : "h-10";
              return (
                <button
                  key={entry.player.id}
                  type="button"
                  onClick={() => setSelected({ entry, position })}
                  className="flex w-full min-w-0 flex-col items-center gap-2 rounded-xl text-center focus-visible:outline-2 focus-visible:outline-accent"
                  aria-label={`Abrir carta de ${entry.player.name}, ${position}º lugar`}
                >
                  <div className="relative mx-auto mb-1">
                    {position === 1 && (
                      <Crown className="absolute z-40 -top-8 left-1/2 h-8 w-8 -translate-x-1/2 rotate-[-7deg] text-[#f5d45e] drop-shadow-lg" fill="currentColor" />
                    )}
                    <PlayerAvatar
                      name={entry.player.name}
                      avatarUrl={entry.player.avatar_url}
                      clickable={false}
                      frameKey={entry.cosmetics?.frameKey}
                      auraKey={entry.cosmetics?.auraKey}
                      className={`h-16 w-16 rounded-full border-[3px] bg-background text-sm font-black text-muted ${style.ring}`}
                    />
                  </div>
                  <div className="flex h-10 w-full min-w-0 items-center justify-center overflow-hidden">
                    {entry.cosmetics?.nameplateKey ? (
                      <CosmeticNameplate assetKey={entry.cosmetics.nameplateKey} playerName={entry.player.name} titleName={entry.cosmetics.titleName} compact className="ranking-podium-nameplate" />
                    ) : (
                      <p className="line-clamp-2 w-full break-words px-1 text-xs font-black leading-tight text-foreground">{entry.player.name}</p>
                    )}
                  </div>
                  <p className={`w-full min-w-0 truncate px-0.5 text-xs font-black leading-4 ${style.label}`}>
                    {metricDisplay(entry, filter)}
                    <span className="block truncate text-[8px] font-bold uppercase leading-3 opacity-75">{FILTER_LABELS[filter]}</span>
                  </p>
                  <div aria-hidden="true" className={`flex w-full items-start justify-center rounded-t-xl border-x border-t bg-gradient-to-b pt-1 ${height} ${style.base}`}>
                    <span className={`font-athletic text-2xl font-black ${style.label}`}>{position}</span>
                  </div>
                </button>
              );
            })}
        </section>
      )}

      <section className="space-y-2">
        <div className="flex items-center justify-between px-1">
          <h2 className="text-xs font-black uppercase tracking-wider text-muted">Classificação</h2>
          <span className="text-[10px] font-bold text-muted">{ranking.length} jogadores</span>
        </div>
        {ranking.length === 0 && <p className="rounded-xl border border-border bg-surface p-4 text-center text-xs text-muted">{view === "current" ? "A classificação aparecerá após as primeiras partidas encerradas." : "Ainda não há jogadores para este período."}</p>}
        {(showPodium ? ranking.slice(3) : ranking).map((entry, listIndex) => {
          const index = showPodium ? listIndex + 3 : listIndex;
          const position = index + 1;
          const above = index > 0 ? ranking[index - 1] : null;
          const gap = metricGap(above, entry, filter);
          const displayName = entry.player.name;
          return (
            <button
              key={entry.player.id}
              type="button"
              onClick={() => setSelected({ entry, position })}
              className="group relative w-full overflow-hidden rounded-2xl border border-white/10 bg-gradient-to-br from-[#10251a] via-[#091a11] to-[#041009] p-3 text-left shadow-[0_12px_28px_rgba(0,0,0,.22)] transition-all hover:-translate-y-0.5 hover:border-accent/35 animate-fade-in"
            >
              <span className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-accent/35 to-transparent" />
              <span className="pointer-events-none absolute -right-10 -top-10 h-28 w-28 rounded-full border border-accent/10" />
              <div className="relative flex items-center gap-3">
                <div className="flex h-10 w-10 shrink-0 flex-col items-center justify-center rounded-xl border border-white/10 bg-black/25">
                  <span className="font-athletic text-base font-black leading-none text-foreground">{position}º</span>
                  <span className="mt-0.5 text-[6px] font-black uppercase tracking-[.12em] text-muted">Rank</span>
                </div>
                <PlayerAvatar
                  name={entry.player.name}
                  avatarUrl={entry.player.avatar_url}
                  clickable={false}
                  frameKey={entry.cosmetics?.frameKey}
                  auraKey={entry.cosmetics?.auraKey}
                  className="h-11 w-11 shrink-0 rounded-full border border-border bg-surface text-xs font-black text-foreground"
                />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    {entry.cosmetics?.nameplateKey ? (
                      <CosmeticNameplate assetKey={entry.cosmetics.nameplateKey} playerName={displayName} titleName={entry.cosmetics.titleName} compact className="ranking-row-nameplate" />
                    ) : (
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-athletic text-sm font-black uppercase tracking-wide text-foreground">{displayName}</p>
                        {entry.cosmetics?.titleName && <p className="truncate text-[8px] font-black uppercase tracking-wider text-accent">✦ {entry.cosmetics.titleName}</p>}
                      </div>
                    )}
                    {view === "season" && entry.positionChange !== null && (
                      <span className={`inline-flex items-center text-[9px] font-black ${entry.positionChange > 0 ? "text-success" : entry.positionChange < 0 ? "text-danger" : "text-muted"}`}>
                        {entry.positionChange > 0 ? <ArrowUp className="h-3 w-3" /> : entry.positionChange < 0 ? <ArrowDown className="h-3 w-3" /> : "—"}
                        {entry.positionChange !== 0 ? Math.abs(entry.positionChange) : ""}
                      </span>
                    )}
                  </div>
                  <AwardBadges entry={entry} />
                  <CombatBeltBadges belts={entry.achievementBelts} compact />
                </div>
                <div className="shrink-0 text-right">
                  <p className="stat-number text-xl text-foreground">{metricDisplay(entry, filter)}</p>
                  <p className="text-[8px] font-black uppercase tracking-wider text-muted">{FILTER_LABELS[filter]}</p>
                </div>
              </div>
              <div className="relative mt-3 grid grid-cols-5 gap-1 border-t border-white/10 pt-2.5">
                {[[entry.wins, "VIT"], [entry.draws, "EMP"], [entry.losses, "DER"], [entry.goals, "GOL"], [entry.assists, "AST"]].map(([value, label]) => (
                  <div key={label} className="rounded-lg border border-white/[.07] bg-black/20 px-1 py-1.5 text-center">
                    <p className="font-athletic text-sm font-black leading-none text-foreground">{value}</p>
                    <p className="mt-1 text-[6px] font-black uppercase tracking-[.12em] text-muted">{label}</p>
                  </div>
                ))}
              </div>
              {above && gap != null && <p className="relative mt-2 text-center text-[8px] font-semibold uppercase tracking-wide text-muted/80">Faltam {gap} {FILTER_LABELS[filter]} para subir</p>}
            </button>
          );
        })}
      </section>

      {pinnedEntry && (
        <button
          type="button"
          onClick={() => setSelected({ entry: pinnedEntry, position: currentPlayerIndex + 1 })}
          className="fixed bottom-[4.65rem] left-1/2 z-40 flex w-[calc(100%-2rem)] max-w-[30rem] -translate-x-1/2 items-center gap-3 rounded-2xl border border-accent/50 bg-[#0b2116]/95 p-3 text-left shadow-[0_-8px_30px_rgba(0,0,0,.45)] backdrop-blur-xl"
        >
          <span className="font-athletic text-lg font-black text-accent">{currentPlayerIndex + 1}º</span>
          <PlayerAvatar
            name={pinnedEntry.player.name}
            avatarUrl={pinnedEntry.player.avatar_url}
            clickable={false}
            frameKey={pinnedEntry.cosmetics?.frameKey}
            auraKey={pinnedEntry.cosmetics?.auraKey}
            className="h-10 w-10 rounded-full border border-accent/40 bg-surface text-xs font-black"
          />
          <div className="min-w-0 flex-1">
            {pinnedEntry.cosmetics?.nameplateKey ? (
              <CosmeticNameplate assetKey={pinnedEntry.cosmetics.nameplateKey} playerName={pinnedEntry.player.name} titleName={pinnedEntry.cosmetics.titleName} compact className="ranking-row-nameplate" />
            ) : <p className="truncate text-xs font-black text-foreground">Sua posição · {pinnedEntry.player.name}</p>}
            <CombatBeltBadges belts={pinnedEntry.achievementBelts} compact />
            <p className="text-[9px] text-muted">Toque para abrir sua carta</p>
          </div>
          <span className="stat-number text-xl text-accent">{metricDisplay(pinnedEntry, filter)}</span>
        </button>
      )}

      {selected && (
        <RankingPlayerCardModal
          entry={sourceEntries.find((entry) => entry.player.id === selected.entry.player.id) ?? selected.entry}
          position={selected.position}
          scoringMode={filter === "legacy" ? "legacy" : "official"}
          onClose={() => setSelected(null)}
        />
      )}
    </div>
  );
}
