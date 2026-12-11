"use client";

import Link from "next/link";
import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import {
  Cards,
  CartolaHat,
  ChevronDown,
  CheckCircle2,
  Clock,
  Crown,
  Eye,
  HelpCircle,
  History,
  Loader2,
  Lock,
  Search,
  Shirt,
  ShoppingCart,
  RotateCcw,
  Sparkles,
  Target,
  TrendingDown,
  Trophy,
  Users,
  X,
} from "@/components/icons";
import { PlayerAvatar } from "@/components/PlayerAvatar";
import { TeamCrest } from "@/components/TeamCrest";
import { TeamReferenceBadge } from "@/components/TeamReferenceBadge";
import { TeamMiniPitch } from "@/components/TeamMiniPitch";
import { CURRENT_FANTASY_SCORING_VERSION, formatFantasyMoney } from "@/lib/fantasy/config";
import { cosmeticImage } from "@/lib/fantasy/cosmetics";
import { CHALLENGE_LABELS, fantasyChallengeOffer } from "@/lib/fantasy/challenges";
import {
  saveFantasyLineup,
  type FantasyMarketPlayer,
} from "@/lib/actions/fantasy";
import { activateCardForRound } from "@/lib/actions/fantasy-cards";
import { supabase } from "@/lib/supabase";
import { useDialogViewport } from "@/lib/useDialogViewport";
import { getFantasySlotRoles, isCorrectFantasySlot, type FantasyFormation } from "@/lib/fantasy/lineup-positions";
import { resolveFantasyPitchPoints } from "@/lib/fantasy/pitch-points";
import { getFantasyReservePriceLimit, getFantasyReserveUpfrontCost, type FantasyReserveRole } from "@/lib/fantasy/reserve";
import { applyFantasyDiscount } from "@/lib/fantasy/cards/eligibility";
import { useUrlState } from "@/lib/useUrlState";
import { FantasyPackClaimBanner } from "./cards/FantasyPackClaimBanner";
import {
  lineupFormationFromSlots,
  lineupPlayersFromSource,
  lineupSignature,
  positionLabel,
  type FantasyExperienceProps,
} from "./fantasy-experience-model";

const FantasyTutorialModal = dynamic(
  () => import("./FantasyTutorialModal").then((mod) => mod.FantasyTutorialModal),
  { ssr: false },
);
const FantasyTacticalAnnouncementModal = dynamic(
  () => import("./FantasyTacticalAnnouncementModal").then((mod) => mod.FantasyTacticalAnnouncementModal),
  { ssr: false },
);
const FantasyPlayerDrawer = dynamic(
  () => import("./FantasyPlayerDrawer").then((mod) => mod.FantasyPlayerDrawer),
  { ssr: false },
);
const FantasyRevealedLineupsModal = dynamic(
  () => import("./FantasyRevealedLineupsModal").then((mod) => mod.FantasyRevealedLineupsModal),
  { ssr: false },
);
const FantasyInventoryModal = dynamic(
  () => import("./cards/FantasyInventoryModal").then((mod) => mod.FantasyInventoryModal),
  { ssr: false },
);
const FantasyScoringModal = dynamic(
  () => import("./FantasyScoringModal").then((mod) => mod.FantasyScoringModal),
  { ssr: false },
);
const FantasyRadarCarousel = dynamic(
  () => import("./FantasyRadarCarousel").then((mod) => mod.FantasyRadarCarousel),
  { loading: () => <div className="h-28 animate-pulse rounded-2xl border border-border bg-surface" /> },
);
const FantasyActiveCardSlot = dynamic(
  () => import("./cards/FantasyActiveCardSlot").then((mod) => mod.FantasyActiveCardSlot),
  { loading: () => <div className="h-20 animate-pulse rounded-2xl border border-border bg-surface" /> },
);

function preloadInventoryModal() {
  void import("./cards/FantasyInventoryModal").then((mod) => mod.preloadFantasyInventory());
}

const MOBILE_DRAG_HOLD_MS = 320;
const MOBILE_DRAG_CANCEL_DISTANCE_PX = 12;
const RESERVE_DRAG_SLOT = -1;
const FANTASY_TABS = ["team", "market"] as const;
const RESERVE_ROLE_LABELS: Record<FantasyReserveRole, string> = {
  GOL: "GOL",
  DEF: "DEF/VOL",
  ATA: "ATA/ALA",
};

export function FantasyExperience({
  round,
  fantasySeasonId,
  status,
  latestFinishedRoundPaid = false,
  settings,
  market,
  budget,
  marketBudgetFloor = null,
  budgetSupportApplied = false,
  lineup,
  insights,
  radar,
  account,
  isTest = false,
  lastRound = null,
  challengeType = null,
  activeCard = null,
  availablePacks = [],
  availablePacksCount = 0,
  inventoryCount = 0,
  liveProjection,
  playersPerTeam = 5,
  initialPackId,
  initialTab = "team",
  pitchAssetKey = null,
  withdrawnPlayerId,
}: FantasyExperienceProps) {
  const router = useRouter();
  const persistedPlayers = lineupPlayersFromSource(lineup);
  const persistedReserve = lineup?.fantasy_lineup_reserves?.[0] || null;
  const withdrawnLineupPlayer = withdrawnPlayerId
    ? persistedPlayers.find((item: any) => item.player_id === withdrawnPlayerId)
      || (persistedReserve?.player_id === withdrawnPlayerId ? persistedReserve : null)
    : null;
  const lastRoundPointsByPlayerId = useMemo(
    () => new Map((lastRound?.playerScores || []).map((item) => [item.playerId, item.points] as const)),
    [lastRound?.playerScores],
  );
  const initialIds = persistedPlayers.map((item: any) => item.player_id as string);
  const draftStorageKey = `fantasy_draft_slots_${fantasySeasonId}_${round?.id || "portfolio"}`;
  const legacyStorageKey = `fantasy_slots_${fantasySeasonId}_${round?.id || "portfolio"}`;

  // Esquema tático selecionado: defensores-atacantes, além do goleiro.
  const [formation, setFormation] = useState<FantasyFormation>(() => {
    const persistedFormation = lineupFormationFromSlots(persistedPlayers, playersPerTeam);
    if (persistedFormation) return persistedFormation;
    if (typeof window !== "undefined") {
      try {
        const saved = localStorage.getItem(`fantasy_formation_${fantasySeasonId}`);
        if (saved === "3-2" || saved === "2-3") return saved;
      } catch {}
    }
    return playersPerTeam === 6 ? "2-3" : "2-3";
  });
  const recoveryPriceLimit = useMemo(() => {
    const prices = market.map((player) => player.price).sort((a, b) => a - b);
    if (!prices.length) return 0;
    return prices[Math.floor((prices.length - 1) * (settings.marketCheapPercentile ?? 0.35))];
  }, [market, settings.marketCheapPercentile]);

  const [selected, setSelected] = useState<string[]>(() => {
    const slots = Array(playersPerTeam).fill("");
    const dbPlayers = persistedPlayers;

    // Uma escalação salva sempre vem do banco. O cache nunca pode reposicionar
    // um atleta persistido em outro slot.
    const hasDbSlots = dbPlayers.some(
      (item: any) =>
        typeof item.slot_index === "number" &&
        item.slot_index >= 0 &&
        item.slot_index < playersPerTeam,
    );

    if (hasDbSlots) {
      const placed = new Set<string>();
      for (const item of dbPlayers) {
        if (
          typeof item.slot_index === "number" &&
          item.slot_index >= 0 &&
          item.slot_index < playersPerTeam &&
          !slots[item.slot_index]
        ) {
          slots[item.slot_index] = item.player_id;
          placed.add(item.player_id);
        }
      }
      // Se sobrou algum jogador sem slot_index válido, preencher nos primeiros vazios
      for (const item of dbPlayers) {
        if (!placed.has(item.player_id)) {
          const emptyIdx = slots.indexOf("");
          if (emptyIdx !== -1) {
            slots[emptyIdx] = item.player_id;
            placed.add(item.player_id);
          }
        }
      }
      return slots;
    }

    if (initialIds.length) {
      for (let i = 0; i < Math.min(initialIds.length, playersPerTeam); i++) {
        slots[i] = initialIds[i];
      }
      return slots;
    }

    // O cache serve apenas para um rascunho que ainda não existe no banco e é
    // isolado por temporada e rodada.
    if (typeof window !== "undefined") {
      try {
        const cached = localStorage.getItem(draftStorageKey);
        if (cached) {
          const parsed = JSON.parse(cached);
          if (Array.isArray(parsed)) {
            const knownIds = new Set(market.map((player) => player.id));
            const placed = new Set<string>();
            for (let i = 0; i < Math.min(parsed.length, playersPerTeam); i++) {
              const id = parsed[i];
              if (typeof id === "string" && knownIds.has(id) && !placed.has(id)) {
                slots[i] = id;
                placed.add(id);
              }
            }
            return slots;
          }
        }
      } catch {}
    }
    return slots;
  });

  // Sincronizar array de vagas quando a configuração da liga mudar (5 vs 6)
  useEffect(() => {
    setSelected((current) => {
      if (current.length === playersPerTeam) return current;
      if (current.length > playersPerTeam) {
        return current.slice(0, playersPerTeam);
      }
      const next = [...current];
      while (next.length < playersPerTeam) {
        next.push("");
      }
      return next;
    });
  }, [playersPerTeam]);

  // Salvar esquema tático no cache local
  useEffect(() => {
    try {
      if (typeof window !== "undefined") {
        localStorage.setItem(`fantasy_formation_${fantasySeasonId}`, formation);
      }
    } catch {}
  }, [formation, fantasySeasonId]);
  const [targetSlot, setTargetSlot] = useState<number | null>(null);
  const [reservePlayerId, setReservePlayerId] = useState<string | null>(persistedReserve?.player_id || null);
  const [reserveRole, setReserveRole] = useState<FantasyReserveRole | null>(persistedReserve?.slot_role || null);
  const [reserveTargetRole, setReserveTargetRole] = useState<FantasyReserveRole | null>(null);
  const [captainId, setCaptainId] = useState<string | null>(lineup?.captain_player_id || null);
  const [scorerId, setScorerId] = useState<string | null>(lineup?.top_scorer_player_id || null);
  const [assistId, setAssistId] = useState<string | null>(lineup?.top_assist_player_id || null);
  const [challengeId, setChallengeId] = useState<string | null>(lineup?.challenge_player_id || null);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState("points");
  const [activeTab, setActiveTab] = useUrlState({ key: "tab", initialValue: initialTab, defaultValue: "team", allowedValues: FANTASY_TABS });
  const [filterTag, setFilterTag] = useState<string>("ALL");
  const hasCurrentCallup = market.some((player) => player.isInCurrentRound);
  const [calledUpOnly, setCalledUpOnly] = useState(() => hasCurrentCallup);
  const [message, setMessage] = useState("");
  const [bargainPurchasePending, setBargainPurchasePending] = useState<string | null>(null);
  const [showTutorial, setShowTutorial] = useState(false);
  const [showScoringModal, setShowScoringModal] = useState(false);
  const [showInventoryModal, setShowInventoryModal] = useState(false);
  const [infoModal, setInfoModal] = useState<{ title: string; description: string } | null>(null);
  const [selectedDrawerPlayer, setSelectedDrawerPlayer] = useState<FantasyMarketPlayer | null>(null);
  const [showRevealedLineups, setShowRevealedLineups] = useState(false);
  const [revealedRound, setRevealedRound] = useState<{ id: string; number: number } | null>(null);
  const [showRoundTeams, setShowRoundTeams] = useState(false);
  const [selectedRoundTeamId, setSelectedRoundTeamId] = useState<string | null>(null);
  const [currentActiveCard, setCurrentActiveCard] = useState(activeCard);
  const [currentInventoryCount, setCurrentInventoryCount] = useState(inventoryCount);
  const [mounted, setMounted] = useState(false);
  const refreshTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => setCurrentActiveCard(activeCard), [activeCard]);
  useEffect(() => setCurrentInventoryCount(inventoryCount), [inventoryCount]);

  useEffect(() => {
    try {
      const hasSeen = localStorage.getItem("fantasy_tutorial_seen");
      if (!hasSeen) {
        setShowTutorial(true);
        localStorage.setItem("fantasy_tutorial_seen", "true");
      }
    } catch {
      // Ignore localStorage errors
    }
  }, []);

  // O elenco permanente preenche o campo como sugestão, mas não pode fazer
  // uma rodada parecer salva. Só uma linha ligada à rodada (ou à sessão de
  // teste) confirma a escalação e aparece no Radar.
  const hasPersistedRoundLineup = Boolean(
    lineup?.fantasy_round_id || (isTest && lineup?.test_session_id),
  );
  const roundTeams = useMemo(() => {
    const pointsByPlayerId = new Map(market.map((player) => [player.id, player.totalPoints] as const));
    return (round?.teams || [])
      .filter((team) => (team.team_players || []).length > 0)
      .map((team) => ({
        ...team,
        team_players: (team.team_players || []).map((entry) => ({
          ...entry,
          cartola_points: pointsByPlayerId.get(entry.player_id) || 0,
        })),
      }));
  }, [market, round?.teams]);
  const canShowRoundTeams = (status === "open" || status === "in_progress") && roundTeams.length >= 2;
  const roundTeamByPlayerId = useMemo(() => {
    const result = new Map<string, (typeof roundTeams)[number]>();
    for (const team of roundTeams) {
      for (const entry of team.team_players) result.set(entry.player_id, team);
    }
    return result;
  }, [roundTeams]);
  const selectedRoundTeam = selectedRoundTeamId
    ? roundTeams.find((team) => team.id === selectedRoundTeamId) || null
    : null;
  useDialogViewport(Boolean(infoModal) || Boolean(selectedRoundTeam));
  const [savedSignature, setSavedSignature] = useState(() =>
    hasPersistedRoundLineup
      ? lineupSignature({
          ids: selected,
          captain: lineup?.captain_player_id,
          scorer: lineup?.top_scorer_player_id,
          assist: lineup?.top_assist_player_id,
          challenge: lineup?.challenge_player_id,
          slotRoles: getFantasySlotRoles(playersPerTeam, formation),
          reservePlayerId: persistedReserve?.player_id,
          reserveRole: persistedReserve?.slot_role,
        })
      : "",
  );
  const [pending, startTransition] = useTransition();
  const [isRefreshing, startRefreshTransition] = useTransition();
  const betweenRounds = status === "between_rounds";
  const open = status === "open";
  const isMarketClosed = !open && (betweenRounds || status === "in_progress" || status === "finished");
  const marketClosedBetweenRounds = betweenRounds && latestFinishedRoundPaid;
  // Entre rodadas, o campo é o portfólio da próxima Ranked e deve apresentar
  // as funções vigentes; uma rodada aberta continua obedecendo ao seu snapshot.
  const guideScoringVersion = betweenRounds
    ? Math.max(CURRENT_FANTASY_SCORING_VERSION, Number(settings.scoringVersion || 5))
    : Number(settings.scoringVersion || 5);
  const scoringGuideSettings = guideScoringVersion === settings.scoringVersion
    ? settings
    : { ...settings, scoringVersion: guideScoringVersion };
  const roleReframeActive = guideScoringVersion >= 7;
  const defenseRoleLabel = roleReframeActive ? "Defensor / Volante · DEF/VOL" : "Defensor / DEF";

  function openRevealedLineups(roundId?: string | null, roundNumber?: number | null) {
    if (!roundId) return;
    setRevealedRound({ id: roundId, number: roundNumber || 0 });
    setShowRevealedLineups(true);
  }

  // V3: Bônus de orçamento temporário da carta Crédito Extra
  const budgetBonus = currentActiveCard?.card?.effectType === "BUDGET_BONUS" ? (currentActiveCard.card.effectConfig?.bonus || 5) : 0;
  const effectiveBudget = budget + budgetBonus;

  // V3: Desconto temporário no preço do jogador da carta Barganha
  const discountedPlayerId = currentActiveCard?.card?.effectType === "PLAYER_DISCOUNT" ? currentActiveCard.targetPlayerId : null;
  const bargainDiscountPercent = Number(currentActiveCard?.card?.effectConfig?.discountPercent ?? 20);
  const bargainAwaitingPurchase = currentActiveCard?.card?.effectType === "PLAYER_DISCOUNT" && !discountedPlayerId;
  const playerPurchasePrice = (player: FantasyMarketPlayer) => discountedPlayerId === player.id
    ? applyFantasyDiscount(player.price, bargainDiscountPercent)
    : player.price;
  const marketPlayerPurchasePrice = (player: FantasyMarketPlayer, bought: boolean) => bargainAwaitingPurchase && !bought
    ? applyFantasyDiscount(player.price, bargainDiscountPercent)
    : playerPurchasePrice(player);

  const selectedPlayers = selected.map((id) =>
    id ? market.find((player) => player.id === id) || null : null
  );

  const validSelectedPlayers = selectedPlayers.filter(Boolean) as FantasyMarketPlayer[];
  const currentSlotRoles = getFantasySlotRoles(playersPerTeam, formation);
  const starterPricesForReserve = selectedPlayers.flatMap((player, slotIndex) =>
    player
      ? [{
          slotRole: currentSlotRoles[slotIndex] || "ATA",
          price: playerPurchasePrice(player),
        }]
      : [],
  );
  const attackReservePriceLimit = getFantasyReservePriceLimit("ATA", starterPricesForReserve);
  const defenseReservePriceLimit = getFantasyReservePriceLimit("DEF", starterPricesForReserve);
  const goalkeeperReservePriceLimit = getFantasyReservePriceLimit("GOL", starterPricesForReserve);
  const reservePriceLimitByRole: Record<FantasyReserveRole, number | null> = {
    GOL: goalkeeperReservePriceLimit,
    DEF: defenseReservePriceLimit,
    ATA: attackReservePriceLimit,
  };
  const activeReservePriceLimit = reserveTargetRole ? reservePriceLimitByRole[reserveTargetRole] : null;
  const reservePlayer = reservePlayerId ? market.find((player) => player.id === reservePlayerId) || null : null;
  const reservePrice = reservePlayer?.price || 0;
  const selectedReservePriceLimit = reserveRole ? reservePriceLimitByRole[reserveRole] : null;
  const validSelectedCount = validSelectedPlayers.length;
  const livePlayerProjectionById = useMemo(
    () => new Map(
      (liveProjection?.currentUser?.players || []).map((item) => [item.playerId, item] as const),
    ),
    [liveProjection?.currentUser?.players],
  );
  const liveBasePlayerPoints = useMemo(
    () => (liveProjection?.currentUser?.players || []).reduce(
      (total, item) => total + item.basePoints,
      0,
    ),
    [liveProjection?.currentUser?.players],
  );
  const livePositionBonus = useMemo(
    () => (liveProjection?.currentUser?.players || []).reduce(
      (total, item) => total + item.positionBonus,
      0,
    ),
    [liveProjection?.currentUser?.players],
  );

  const cost = validSelectedPlayers.reduce((sum, player) => sum + playerPurchasePrice(player), 0)
    + getFantasyReserveUpfrontCost();

  const remaining = effectiveBudget - cost;


  // GOL não é tag: o filtro mostra o histórico real de atuações no rodízio.
  const [positionFilter, setPositionFilter] = useState<"ALL" | "GOL" | "DEF" | "ATA">("ALL");

  // Drag and drop / reposicionamento de atletas no campo
  const [draggedSlot, setDraggedSlot] = useState<number | null>(null);
  const [dragOverSlot, setDragOverSlot] = useState<number | null>(null);
  const [touchDragPosition, setTouchDragPosition] = useState<{ x: number; y: number } | null>(null);
  const touchHoldRef = useRef<{
    slot: number;
    startX: number;
    startY: number;
    timerId: number;
  } | null>(null);
  const activeTouchDragRef = useRef<number | null>(null);
  const suppressPlayerClickUntilRef = useRef(0);
  const draggedPreviewPlayer = draggedSlot === RESERVE_DRAG_SLOT
    ? reservePlayer
    : draggedSlot !== null ? selectedPlayers[draggedSlot] || null : null;

  // React registra touchmove como passivo em alguns navegadores. Depois que a
  // pressão longa arma o arrasto, este listener nativo impede a página de rolar
  // até o atleta ser solto. Antes disso, a rolagem continua totalmente livre.
  useEffect(() => {
    if (draggedSlot === null || activeTouchDragRef.current === null) return;
    const preventPageScroll = (event: TouchEvent) => event.preventDefault();
    document.addEventListener("touchmove", preventPageScroll, { passive: false });
    return () => document.removeEventListener("touchmove", preventPageScroll);
  }, [draggedSlot]);

  // Filtros e ordenação no mercado
  const filtered = useMemo(() => {
    const targetRole = reserveTargetRole || (targetSlot !== null
      ? getFantasySlotRoles(playersPerTeam, formation)[targetSlot] || "ATA"
      : positionFilter);
    return [...market]
      .filter((player) => {
        const matchesQuery = player.name.toLocaleLowerCase("pt-BR").includes(query.toLocaleLowerCase("pt-BR"));
        if (!matchesQuery) return false;
        // "Convocados" é um filtro estrito da round_players da rodada. Atletas
        // já escalados continuam no campo e podem ser removidos por lá, mas não
        // vazam para a lista do mercado quando não fazem parte da convocação.
        if (calledUpOnly && !player.isInCurrentRound) return false;
        if (reserveTargetRole && selected.includes(player.id)) return false;
        if (reserveTargetRole && reservePlayerId === player.id) return false;
        if (!reserveTargetRole && reservePlayerId === player.id) return false;
        if (
          reserveTargetRole
          && (activeReservePriceLimit === null || player.price > activeReservePriceLimit + 0.001)
        ) return false;

        // Ao comprar pelo campo, o mercado respeita a vaga escolhida. A vaga
        // GOL é a única aberta a todos porque o goleiro é definido pelo
        // rodízio real, não pela tag principal do atleta.
        if (targetRole !== "ALL" && !isCorrectFantasySlot(targetRole, player.profile)) return false;

        if (filterTag === "ALL") return true;
        if (filterTag === "TREND_UP") return player.trend === "UP";
        if (filterTag === "TREND_DOWN") return player.trend === "DOWN";
        if (filterTag === "HIGH_VALUE") return player.costBenefitScore >= 7.5;
        if (filterTag === "REVELATION") return player.allTags.some((t) => t.type === "REVELATION");
        if (filterTag === "BUDGET") return player.price <= 8.5;
        if (filterTag === "PREMIUM") return player.price >= 16.0;
        return true;
      })
      .sort((a, b) => {
        if (sort === "lastRound") {
          if (positionFilter === "GOL") {
            return b.roundGoalkeeperPoints - a.roundGoalkeeperPoints
              || b.roundGoalkeeperGames - a.roundGoalkeeperGames
              || a.name.localeCompare(b.name, "pt-BR");
          }
          return b.roundPoints - a.roundPoints || b.totalPoints - a.totalPoints;
        }
        if (positionFilter === "GOL" && sort === "points") {
          return b.goalkeeperPoints - a.goalkeeperPoints
            || b.goalkeeperGames - a.goalkeeperGames
            || a.name.localeCompare(b.name, "pt-BR");
        }
        // Prioridade por posição: jogadores da posição selecionada vêm primeiro
        if (positionFilter !== "ALL") {
          if (positionFilter === "GOL") {
            // Nível 1: quem tem melhor histórico no gol; nível 2: quem já atuou.
            // Nível 3: O resto dos atletas
            const getGkTier = (p: FantasyMarketPlayer) => {
              if (p.isGoodGoalkeeper) return 1;
              if ((p.goalkeeperGames || 0) > 0) return 2;
              return 3;
            };

            const tierA = getGkTier(a);
            const tierB = getGkTier(b);
            if (tierA !== tierB) {
              return tierA - tierB;
            }

            // Dentro do Tier 1 ou Tier 2, ordenar por melhor aproveitamento (menor média de gols sofridos)
            if (tierA <= 2) {
              const avgA = a.goalkeeperConcededAverage ?? 999;
              const avgB = b.goalkeeperConcededAverage ?? 999;
              if (avgA !== avgB) {
                return avgA - avgB;
              }
              // Desempate por mais jogos no gol
              if ((a.goalkeeperGames || 0) !== (b.goalkeeperGames || 0)) {
                return (b.goalkeeperGames || 0) - (a.goalkeeperGames || 0);
              }
            }
          } else {
            const getPosPriority = (p: FantasyMarketPlayer) => {
              if (positionFilter === "DEF") {
                return p.profile === "defensive" ? 3 : 0;
              }
              if (positionFilter === "ATA") {
                return p.profile === "offensive" || p.profile === "midfield" ? 3 : 0;
              }
              return 0;
            };

            const prioA = getPosPriority(a);
            const prioB = getPosPriority(b);
            if (prioA !== prioB) {
              return prioB - prioA;
            }
          }
        }

        if (sort === "priceLow") return a.price - b.price;
        if (sort === "priceHigh") return b.price - a.price;
        if (sort === "name") return a.name.localeCompare(b.name, "pt-BR");
        if (sort === "variation") return b.priceChange - a.priceChange;
        if (sort === "form") {
          const sumA = a.recentPointsList.slice(0, 3).reduce((x, y) => x + y, 0);
          const sumB = b.recentPointsList.slice(0, 3).reduce((x, y) => x + y, 0);
          return sumB - sumA;
        }
        if (sort === "costBenefit") return b.costBenefitScore - a.costBenefitScore;
        if (sort === "popularity") return b.popularityPercent - a.popularityPercent;
        return b.totalPoints - a.totalPoints;
      });
  }, [market, query, sort, filterTag, positionFilter, calledUpOnly, targetSlot, playersPerTeam, formation, reserveTargetRole, selected, reservePlayerId, activeReservePriceLimit]);

  const scheduledAt =
    round?.date && round.start_time ? new Date(`${round.date}T${round.start_time}`).getTime() : null;
  const requestRefresh = useCallback(
    (delay = 300) => {
      if (refreshTimerRef.current) return;
      refreshTimerRef.current = window.setTimeout(() => {
        refreshTimerRef.current = null;
        router.refresh();
      }, delay);
    },
    [router],
  );

  useEffect(() => {
    return () => {
      if (refreshTimerRef.current) window.clearTimeout(refreshTimerRef.current);
      if (touchHoldRef.current) window.clearTimeout(touchHoldRef.current.timerId);
    };
  }, []);
  const selectedChallengePlayer = market.find((player) => player.id === challengeId) || null;
  const challengeOffer =
    challengeType && selectedChallengePlayer
      ? fantasyChallengeOffer(
          challengeType,
          selectedChallengePlayer.price,
          market.map((player) => player.price),
          settings
        )
      : null;

  const currentSignature = lineupSignature({
    ids: selected,
    captain: captainId,
    scorer: scorerId,
    assist: assistId,
    challenge: challengeId,
    slotRoles: getFantasySlotRoles(playersPerTeam, formation),
    reservePlayerId,
    reserveRole,
  });
  const hasUnsavedChanges = open && savedSignature !== currentSignature;
  const lastAutoAttemptRef = useRef(currentSignature);
  const savingRef = useRef(false);
  const saveRef = useRef<() => void>(() => {});
  const serverStateKey = JSON.stringify({
    id: lineup?.id || null,
    updatedAt: lineup?.updated_at || null,
    players: persistedPlayers.map((item: any) => ({
      id: item.player_id,
      index: item.slot_index,
      role: item.slot_role,
    })),
    captain: lineup?.captain_player_id || null,
    reservePlayerId: persistedReserve?.player_id || null,
    reserveRole: persistedReserve?.slot_role || null,
  });
  const appliedServerStateRef = useRef(serverStateKey);
  const complete = validSelectedCount === playersPerTeam && Boolean(captainId) && remaining >= 0;
  const isSaved = Boolean(savedSignature && savedSignature === currentSignature);
  const saveState = !open
    ? "Mercado fechado"
    : isSaved
    ? betweenRounds
      ? "Elenco salvo"
      : "Escalação salva"
    : complete
    ? "Pronta para salvar"
    : "Escalação incompleta";

  // O navegador guarda apenas alterações ainda não salvas. Assim que o estado
  // coincide com o banco, o rascunho e o cache legado desaparecem.
  useEffect(() => {
    try {
      localStorage.removeItem(legacyStorageKey);
      if (hasUnsavedChanges) {
        localStorage.setItem(draftStorageKey, JSON.stringify(selected));
      } else {
        localStorage.removeItem(draftStorageKey);
      }
    } catch {}
  }, [draftStorageKey, hasUnsavedChanges, legacyStorageKey, selected]);

  // Atualizações vindas do servidor só entram quando não existe um rascunho
  // local pendente. Isso evita tanto sobrescrever uma edição em andamento quanto
  // manter uma escalação velha depois de uma atualização real do banco.
  useEffect(() => {
    if (appliedServerStateRef.current === serverStateKey || hasUnsavedChanges) return;
    const slots = Array(playersPerTeam).fill("");
    const placed = new Set<string>();
    for (const item of persistedPlayers) {
      if (typeof item.slot_index === "number" && item.slot_index >= 0 && item.slot_index < playersPerTeam && !slots[item.slot_index]) {
        slots[item.slot_index] = item.player_id;
        placed.add(item.player_id);
      }
    }
    for (const item of persistedPlayers) {
      if (!placed.has(item.player_id)) {
        const empty = slots.indexOf("");
        if (empty !== -1) slots[empty] = item.player_id;
      }
    }
    const serverFormation = lineupFormationFromSlots(persistedPlayers, playersPerTeam) || formation;
    setSelected(slots);
    setFormation(serverFormation);
    setCaptainId(lineup?.captain_player_id || null);
    setScorerId(lineup?.top_scorer_player_id || null);
    setAssistId(lineup?.top_assist_player_id || null);
    setChallengeId(lineup?.challenge_player_id || null);
    setReservePlayerId(persistedReserve?.player_id || null);
    setReserveRole(persistedReserve?.slot_role || null);
    setSavedSignature(lineupSignature({
      ids: slots,
      captain: lineup?.captain_player_id,
      scorer: lineup?.top_scorer_player_id,
      assist: lineup?.top_assist_player_id,
      challenge: lineup?.challenge_player_id,
      slotRoles: getFantasySlotRoles(playersPerTeam, serverFormation),
      reservePlayerId: persistedReserve?.player_id,
      reserveRole: persistedReserve?.slot_role,
    }));
    appliedServerStateRef.current = serverStateKey;
  }, [formation, hasUnsavedChanges, lineup, persistedPlayers, persistedReserve, playersPerTeam, serverStateKey]);

  useEffect(() => {
    if (status !== "in_progress" || !round) return;
    const channel = supabase
      .channel(`fantasy-${round.id}`)
      // Registrar um gol atualiza o placar em matches. Escutar match_events sem
      // filtro atualizava o Cartola desta pelada a cada gol de qualquer liga.
      .on("postgres_changes", { event: "*", schema: "public", table: "matches", filter: `round_id=eq.${round.id}` }, () => requestRefresh())
      .on("postgres_changes", { event: "*", schema: "public", table: "player_round_stats", filter: `round_id=eq.${round.id}` }, () => requestRefresh())
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, [requestRefresh, round, status]);

  useEffect(() => {
    if (status !== "in_progress") return;
    const refreshIfVisible = () => {
      if (document.visibilityState === "visible") requestRefresh(0);
    };
    const interval = window.setInterval(refreshIfVisible, 30_000);
    document.addEventListener("visibilitychange", refreshIfVisible);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", refreshIfVisible);
    };
  }, [requestRefresh, status]);

  function refreshLivePoints() {
    startRefreshTransition(() => router.refresh());
  }

  useEffect(() => {
    const channel = supabase
      .channel(`fantasy-market-players-${round?.id || "analysis"}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "players" }, () => requestRefresh(750))
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, [requestRefresh, round?.id]);

  // Durante o mercado aberto, o Radar acompanha novas escalações completas.
  // Realtime entrega a mudança imediatamente quando disponível; a atualização
  // periódica cobre ambientes em que essas tabelas não estão na publicação.
  useEffect(() => {
    if (status !== "open" || !round || isTest) return;
    const refreshRadarIfVisible = () => {
      if (document.visibilityState === "visible") requestRefresh(250);
    };
    const channel = supabase
      .channel(`fantasy-radar-lineups-${round.id}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "fantasy_lineups" }, refreshRadarIfVisible)
      .on("postgres_changes", { event: "*", schema: "public", table: "fantasy_lineup_players" }, refreshRadarIfVisible)
      .subscribe();
    const interval = window.setInterval(refreshRadarIfVisible, 45_000);
    document.addEventListener("visibilitychange", refreshRadarIfVisible);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", refreshRadarIfVisible);
      supabase.removeChannel(channel);
    };
  }, [isTest, requestRefresh, round, status]);

  useEffect(() => {
    if (!hasUnsavedChanges) return;
    const message = validSelectedCount === playersPerTeam && !captainId
      ? "Você ainda não escolheu o capitão. Tem certeza que quer sair sem salvar e completar a escalação?"
      : "Você tem alterações na escalação que ainda não foram salvas. Deseja sair mesmo assim?";
    const beforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    const interceptLink = (event: MouseEvent) => {
      const anchor = (event.target as HTMLElement | null)?.closest("a[href]") as HTMLAnchorElement | null;
      if (!anchor || anchor.target === "_blank" || anchor.href === window.location.href) return;
      if (!window.confirm(message)) event.preventDefault();
    };
    window.addEventListener("beforeunload", beforeUnload);
    document.addEventListener("click", interceptLink, true);
    return () => {
      window.removeEventListener("beforeunload", beforeUnload);
      document.removeEventListener("click", interceptLink, true);
    };
  }, [captainId, hasUnsavedChanges, playersPerTeam, validSelectedCount]);

  function sellAll() {
    if (!selected.some(Boolean)) return;
    if (!window.confirm("Vender todos os jogadores? A mudança só será aplicada quando você salvar a escalação.")) return;
    setSelected(Array(playersPerTeam).fill(""));
    setCaptainId(null);
    setScorerId(null);
    setAssistId(null);
    setChallengeId(null);
    setTargetSlot(null);
    setReservePlayerId(null);
    setReserveRole(null);
    setReserveTargetRole(null);
    setMessage("Elenco limpo. Salve para confirmar a venda de todos.");
  }

  function openReserveMarket(role: FantasyReserveRole) {
    const priceLimit = reservePriceLimitByRole[role];
    if (priceLimit === null) {
      setMessage(`Escolha primeiro pelo menos um titular de ${RESERVE_ROLE_LABELS[role]}.`);
      return;
    }
    setReserveTargetRole(role);
    setTargetSlot(null);
    setPositionFilter(role);
    setFilterTag("ALL");
    if (hasCurrentCallup) setCalledUpOnly(true);
    setActiveTab("market");
    setMessage(`Reservas disponíveis até ${formatFantasyMoney(priceLimit, settings.currencyName)} no preço cheio.`);
  }

  async function togglePlayer(player: FantasyMarketPlayer) {
    if (bargainPurchasePending) return;
    if (!open) {
      setSelectedDrawerPlayer(player);
      return;
    }
    if (reserveTargetRole) {
      if (selected.includes(player.id)) {
        return setMessage("Escolha para o banco um jogador que não esteja entre os titulares.");
      }
      if (!isCorrectFantasySlot(reserveTargetRole, player.profile)) {
        return setMessage(`Escolha um jogador de ${RESERVE_ROLE_LABELS[reserveTargetRole]} para o banco.`);
      }
      if (activeReservePriceLimit === null || player.price > activeReservePriceLimit + 0.001) {
        return setMessage(
          activeReservePriceLimit === null
            ? "Escolha primeiro um titular desta posição."
            : `O preço cheio do reserva deve ser de até ${formatFantasyMoney(activeReservePriceLimit, settings.currencyName)}.`,
        );
      }
      setReservePlayerId(player.id);
      setReserveRole(reserveTargetRole);
      setReserveTargetRole(null);
      setMessage(`${player.name} foi escolhido para o banco sem consumir cartoletas da escalação.`);
      setActiveTab("team");
      return;
    }
    if (reservePlayerId === player.id) {
      setReservePlayerId(null);
      setReserveRole(null);
      setMessage("Jogador removido do banco de reserva.");
      return;
    }
    // Se o jogador já está escalado, VENDER / REMOVER ele da vaga dele sem empurrar os demais:
    if (selected.includes(player.id)) {
      setSelected((current) => current.map((id) => (id === player.id ? "" : id)));
      if (captainId === player.id) setCaptainId(null);
      return;
    }

    const currentCount = selected.filter(Boolean).length;
    if (currentCount >= playersPerTeam) return setMessage(`Sua escalação já tem ${playersPerTeam} jogadores.`);
    if (targetSlot !== null) {
      const requiredRole = getFantasySlotRoles(playersPerTeam, formation)[targetSlot] || "ATA";
      if (!isCorrectFantasySlot(requiredRole, player.profile)) {
        return setMessage(
          requiredRole === "DEF"
            ? "Escolha um jogador com perfil DEF/VOL para esta vaga."
            : "Escolha um jogador com perfil ATA/ALA para esta vaga.",
        );
      }
    }
    if (reservePlayerId === player.id) {
      return setMessage("Remova este jogador do banco antes de colocá-lo entre os titulares.");
    }
    const purchasePrice = marketPlayerPurchasePrice(player, false);
    if (purchasePrice > remaining) return setMessage("Patrimônio insuficiente para comprar este jogador.");

    if (bargainAwaitingPurchase) {
      if (!round || !currentActiveCard) return setMessage("Não foi possível aplicar a Barganha agora.");
      setMessage("Aplicando a Barganha...");
      setBargainPurchasePending(player.id);
      try {
        const result = await activateCardForRound({
          roundId: round.id,
          userCardId: currentActiveCard.userCardId,
          targetPlayerId: player.id,
        });
        if (!result.success) return setMessage(result.error || "Não foi possível aplicar a Barganha.");
        setCurrentActiveCard({ ...currentActiveCard, targetPlayerId: player.id, targetPlayerName: player.name });
      } catch {
        return setMessage("Não foi possível aplicar a Barganha agora.");
      } finally {
        setBargainPurchasePending(null);
      }
    }

    // Ao entrar pelo campo, permanece no mercado até completar todas as vagas
    // daquela posição. Ex.: o primeiro DEF mantém o segundo slot DEF como alvo.
    const slotRoles = getFantasySlotRoles(playersPerTeam, formation);
    const next = [...selected];
    while (next.length < playersPerTeam) next.push("");
    const insertionSlot = targetSlot !== null && targetSlot >= 0 && targetSlot < playersPerTeam
      ? targetSlot
      : next.findIndex((id) => !id);
    if (insertionSlot < 0) return setMessage(`Sua escalação já tem ${playersPerTeam} jogadores.`);
    next[insertionSlot] = player.id;
    const insertedRole = slotRoles[insertionSlot];
    const nextSlotForRole = targetSlot !== null
      ? slotRoles.findIndex((role, index) => role === insertedRole && !next[index])
      : -1;
    setSelected(next.slice(0, playersPerTeam));
    setTargetSlot(nextSlotForRole >= 0 ? nextSlotForRole : null);
    setMessage("");
    if ((targetSlot !== null && nextSlotForRole < 0) || currentCount + 1 === playersPerTeam) {
      setTimeout(() => {
        setActiveTab("team");
      }, 160);
    }
  }

  function save() {
    if (savingRef.current) return;
    const normalizedSelected = selected.slice(0, playersPerTeam);
    const validPlayerIds = normalizedSelected.filter(Boolean);
    const slotRoles = getFantasySlotRoles(playersPerTeam, formation);
    const slotAssignments = normalizedSelected.flatMap((playerId, slotIndex) =>
      playerId
        ? [{ playerId, slotIndex, slotRole: slotRoles[slotIndex] || "ATA" }]
        : [],
    );
    if (
      reservePlayer
      && (selectedReservePriceLimit === null || reservePlayer.price > selectedReservePriceLimit + 0.001)
    ) {
      setMessage(
        selectedReservePriceLimit === null
          ? "Escolha titulares da mesma posição antes de salvar o reserva."
          : `Troque o reserva: o preço cheio máximo desta posição é ${formatFantasyMoney(selectedReservePriceLimit, settings.currencyName)}.`,
      );
      return;
    }
    savingRef.current = true;
    lastAutoAttemptRef.current = currentSignature;
    startTransition(async () => {
      try {
        const result = await saveFantasyLineup({
          fantasySeasonId,
          roundId: betweenRounds ? null : round?.id || null,
            playerIds: validPlayerIds,
            slotAssignments,
          captainId,
          scorerId,
          assistId,
          challengeId: betweenRounds ? null : challengeId,
          reservePlayerId,
          reserveRole,
        });
        setMessage(
          result.success
            ? result.warning || (betweenRounds
              ? "Elenco permanente salvo para a próxima Ranked!"
              : validPlayerIds.length === playersPerTeam && captainId
              ? "Escalação salva e pronta!"
              : "Rascunho salvo. Complete antes do primeiro jogo.")
            : result.error || "Não foi possível salvar."
        );
        if (result.success && result.confirmed) {
          setSavedSignature(currentSignature);
        }
        if (result.success) requestRefresh(0);
      } catch {
        setMessage("A conexão falhou ao salvar. Sua tela foi mantida; tente novamente.");
      } finally {
        savingRef.current = false;
      }
    });
  }
  saveRef.current = save;

  // Uma solicitação por vez: mudanças feitas durante o salvamento são enviadas
  // em seguida, sem deixar uma resposta antiga sobrescrever a mais recente.
  useEffect(() => {
    if (!open || !complete || pending || !hasUnsavedChanges || currentSignature === lastAutoAttemptRef.current) return;
    const timer = window.setTimeout(() => saveRef.current(), 350);
    return () => window.clearTimeout(timer);
  }, [open, complete, pending, hasUnsavedChanges, currentSignature]);

  function swapSlots(sourceIndex: number, targetIndex: number) {
    if (sourceIndex === targetIndex || isNaN(sourceIndex) || isNaN(targetIndex) || !open) return;

    if (sourceIndex === RESERVE_DRAG_SLOT && targetIndex >= 0) {
      if (!reservePlayer || !reserveRole) return;
      const targetRole = currentSlotRoles[targetIndex];
      if (targetRole !== reserveRole) {
        setMessage(`O reserva ${RESERVE_ROLE_LABELS[reserveRole]} só pode entrar em uma vaga da mesma posição.`);
        return;
      }
      const replacedPlayer = selectedPlayers[targetIndex];
      setSelected((current) => {
        const next = [...current];
        next[targetIndex] = reservePlayer.id;
        return next;
      });
      if (replacedPlayer && captainId === replacedPlayer.id) {
        setCaptainId(reservePlayer.id);
      }
      setReservePlayerId(null);
      setReserveRole(null);
      setMessage(
        replacedPlayer
          ? `${reservePlayer.name} foi promovido ao campo e herdou a vaga de ${replacedPlayer.name}, que voltou ao mercado.`
          : `${reservePlayer.name} foi promovido do banco para o campo.`,
      );
      return;
    }

    if (targetIndex === RESERVE_DRAG_SLOT && sourceIndex >= 0) {
      const player = selectedPlayers[sourceIndex];
      const sourceRole = currentSlotRoles[sourceIndex];
      if (!player) return;
      if (sourceRole !== "GOL" && sourceRole !== "ATA" && sourceRole !== "DEF") return;
      const nextSelected = [...selected];
      nextSelected[sourceIndex] = "";
      const nextStarterPrices = nextSelected.flatMap((playerId, slotIndex) => {
        const starter = playerId ? market.find((item) => item.id === playerId) : null;
        return starter
          ? [{ slotRole: currentSlotRoles[slotIndex] || "ATA", price: playerPurchasePrice(starter) }]
          : [];
      });
      const nextPriceLimit = getFantasyReservePriceLimit(sourceRole, nextStarterPrices);
      if (nextPriceLimit === null) {
        setMessage(`Mantenha ao menos um titular ${RESERVE_ROLE_LABELS[sourceRole]} antes de mover alguém para o banco.`);
        return;
      }
      if (player.price > nextPriceLimit + 0.001) {
        setMessage(
          `${player.name} não pode ir para o banco: o preço cheio máximo desta posição é ${formatFantasyMoney(nextPriceLimit, settings.currencyName)}.`,
        );
        return;
      }
      const previousReserveName = reservePlayer?.name || null;
      setSelected(nextSelected);
      setReservePlayerId(player.id);
      setReserveRole(sourceRole);
      if (captainId === player.id) setCaptainId(null);
      setMessage(
        previousReserveName
          ? `${player.name} foi para o banco, ${previousReserveName} voltou ao mercado e a vaga no campo ficou livre.`
          : `${player.name} foi para o banco e a vaga no campo ficou livre.`,
      );
      return;
    }

    if (sourceIndex < 0 || targetIndex < 0) return;
    setSelected((prev) => {
      const next = [...prev];
      while (next.length <= Math.max(sourceIndex, targetIndex)) {
        next.push("");
      }
      const temp = next[sourceIndex] || "";
      next[sourceIndex] = next[targetIndex] || "";
      next[targetIndex] = temp;
      return next;
    });
  }

  function clearPendingTouchDrag() {
    if (touchHoldRef.current) {
      window.clearTimeout(touchHoldRef.current.timerId);
      touchHoldRef.current = null;
    }
  }

  function finishTouchDrag() {
    clearPendingTouchDrag();
    activeTouchDragRef.current = null;
    setDraggedSlot(null);
    setDragOverSlot(null);
    setTouchDragPosition(null);
  }

  function renderSlot(
    slot: number,
    roleLabel: string,
    targetPos: "ALL" | "GOL" | "DEF" | "ATA" = "ALL"
  ) {
    const player = selectedPlayers[slot];
    const livePlayerProjection = player ? livePlayerProjectionById.get(player.id) : null;
    const displayedPoints = player
      ? resolveFantasyPitchPoints({
          status,
          marketRoundPoints: player.roundPoints,
          lastRoundLineupPoints: Number(settings.scoringVersion || 0) >= 14 && targetPos !== "GOL"
            ? undefined
            : lastRoundPointsByPlayerId.get(player.id),
          liveLineupPoints: livePlayerProjection?.totalPoints,
          isCaptain: captainId === player.id,
          captainMultiplier: settings.captainMultiplier,
        })
      : 0;
    const isBeingDragged = draggedSlot === slot;
    const isDragOver = dragOverSlot === slot;
    const isOutsideCallup = Boolean(player && hasCurrentCallup && !player.isInCurrentRound);
    const hasBargainDiscount = Boolean(player && discountedPlayerId === player.id);

    // O mesmo critério persistido no servidor decide o selo e o pacote de pontos.
    const isCorrectPosition = Boolean(
      player && targetPos !== "ALL" && isCorrectFantasySlot(targetPos, player.profile),
    );

    return (
      <div
        key={slot}
        data-slot-index={slot}
        draggable={open && Boolean(player)}
        onDragStart={(e) => {
          if (!open || !player) return;
          e.dataTransfer.setData("text/plain", String(slot));
          e.dataTransfer.effectAllowed = "move";
          setDraggedSlot(slot);
        }}
        onDragOver={(e) => {
          e.preventDefault();
          e.dataTransfer.dropEffect = "move";
          if (dragOverSlot !== slot) {
            setDragOverSlot(slot);
          }
        }}
        onDragLeave={() => {
          if (dragOverSlot === slot) {
            setDragOverSlot(null);
          }
        }}
        onDrop={(e) => {
          e.preventDefault();
          const source = Number(e.dataTransfer.getData("text/plain"));
          if (!isNaN(source)) {
            swapSlots(source, slot);
          }
          setDraggedSlot(null);
          setDragOverSlot(null);
        }}
        onDragEnd={() => {
          setDraggedSlot(null);
          setDragOverSlot(null);
        }}
        onTouchStart={(e) => {
          const target = e.target as HTMLElement;
          if (target.closest("[data-no-drag]")) return;
          if (!open || !player) return;
          const touch = e.touches[0];
          clearPendingTouchDrag();
          touchHoldRef.current = {
            slot,
            startX: touch.clientX,
            startY: touch.clientY,
            timerId: window.setTimeout(() => {
              const pending = touchHoldRef.current;
              if (!pending || pending.slot !== slot) return;
              touchHoldRef.current = null;
              activeTouchDragRef.current = slot;
              suppressPlayerClickUntilRef.current = Date.now() + 900;
              setDraggedSlot(slot);
              setDragOverSlot(slot);
              setTouchDragPosition({ x: pending.startX, y: pending.startY });
              if (typeof navigator !== "undefined" && navigator.vibrate) {
                navigator.vibrate(25);
              }
            }, MOBILE_DRAG_HOLD_MS),
          };
        }}
        onTouchMove={(e) => {
          const touch = e.touches[0];
          const pending = touchHoldRef.current;
          if (activeTouchDragRef.current === null) {
            if (pending) {
              const distance = Math.hypot(touch.clientX - pending.startX, touch.clientY - pending.startY);
              if (distance > MOBILE_DRAG_CANCEL_DISTANCE_PX) clearPendingTouchDrag();
            }
            return;
          }
          setTouchDragPosition({ x: touch.clientX, y: touch.clientY });
          const element = document.elementFromPoint(touch.clientX, touch.clientY);
          const slotEl = element?.closest("[data-slot-index]");
          if (slotEl) {
            const overIndex = Number(slotEl.getAttribute("data-slot-index"));
            if (!isNaN(overIndex) && dragOverSlot !== overIndex) {
              setDragOverSlot(overIndex);
              if (typeof navigator !== "undefined" && navigator.vibrate) {
                navigator.vibrate(10);
              }
            }
          }
        }}
        onTouchEnd={(e) => {
          const sourceSlot = activeTouchDragRef.current;
          clearPendingTouchDrag();
          const touch = e.changedTouches[0];
          const element = touch ? document.elementFromPoint(touch.clientX, touch.clientY) : null;
          const slotEl = element?.closest("[data-slot-index]");
          const targetSlotIndex = Number(slotEl?.getAttribute("data-slot-index"));
          if (sourceSlot !== null && !isNaN(targetSlotIndex) && sourceSlot !== targetSlotIndex) {
            swapSlots(sourceSlot, targetSlotIndex);
            if (typeof navigator !== "undefined" && navigator.vibrate) {
              navigator.vibrate([20, 30, 20]);
            }
          }
          finishTouchDrag();
        }}
        onTouchCancel={() => {
          finishTouchDrag();
        }}
        style={{ touchAction: open && Boolean(player) ? "pan-y" : "auto" }}
        className={`relative mx-auto flex w-full max-w-32 flex-col items-center transition-all duration-200 select-none ${
          open && Boolean(player) ? "cursor-grab active:cursor-grabbing" : ""
        } ${
          isBeingDragged
            ? "opacity-30 scale-90 rotate-2 ring-2 ring-dashed ring-accent/60 rounded-2xl"
            : isDragOver
            ? "scale-110 ring-4 ring-accent bg-accent/30 rounded-2xl shadow-[0_0_30px_rgba(204,255,0,0.8)] z-20"
            : ""
        }`}
      >
        {player ? (
          <div className="relative w-full flex flex-col items-center">
            {/* Botão de Capitão (Direita) - Isolado de eventos de arrasto */}
            <button
              type="button"
              data-no-drag="true"
              disabled={!open}
              onClick={(e) => {
                e.stopPropagation();
                setCaptainId((prev) => (prev === player.id ? null : player.id));
              }}
              className={`absolute -right-1 -top-1.5 z-30 flex h-7 w-7 items-center justify-center rounded-full border shadow-md transition-transform active:scale-90 touch-manipulation ${
                captainId === player.id
                  ? "border-amber-200 bg-gradient-to-br from-amber-300 to-amber-500 text-amber-950 scale-110 shadow-[0_0_14px_rgba(251,191,36,.8)]"
                  : "border-white/20 bg-background text-muted hover:text-white"
              }`}
              aria-label={captainId === player.id ? `Remover capitão de ${player.name}` : `Escolher ${player.name} como capitão`}
              title={captainId === player.id ? "Remover Capitão" : "Tornar Capitão (Pontos 1.5x)"}
            >
              <Crown className="h-4 w-4 pointer-events-none" />
            </button>

            <button
              type="button"
              onClick={(event) => {
                if (Date.now() < suppressPlayerClickUntilRef.current) {
                  event.preventDefault();
                  return;
                }
                setSelectedDrawerPlayer(player);
              }}
              className="flex flex-col items-center group"
            >
              <div className="relative">
                <PlayerAvatar
                  name={player.name}
                  avatarUrl={player.avatarUrl}
                  clickable={false}
                  className={`h-14 w-14 rounded-full border-2 bg-background text-sm font-black shadow-lg transition-all group-active:scale-95 ${
                    isOutsideCallup
                      ? "border-danger ring-2 ring-danger/80 shadow-[0_0_16px_rgba(239,68,68,.75)]"
                    : captainId === player.id
                      ? "border-amber-300 ring-2 ring-amber-300/70 shadow-[0_0_16px_rgba(251,191,36,.7)]"
                      : isCorrectPosition
                      ? "border-accent ring-2 ring-accent/60 shadow-[0_0_10px_rgba(204,255,0,0.4)]"
                      : "border-white/25 opacity-90"
                  }`}
                />
              </div>
              <span className="mt-1 max-w-32 truncate rounded-lg bg-black/85 px-2 py-0.5 text-center text-[10px] font-black leading-tight text-white shadow-sm">
                {player.name}
              </span>
              <span className="mt-0.5 text-[9px] font-black text-accent drop-shadow">
                {displayedPoints.toFixed(1)} pts
              </span>
              <span className="flex items-center gap-1 text-[8px] font-bold text-white/70">
                {hasBargainDiscount && <span className="line-through opacity-60">{formatFantasyMoney(player.price, settings.currencyName)}</span>}
                <strong className={hasBargainDiscount ? "text-accent" : ""}>
                  {formatFantasyMoney(playerPurchasePrice(player), settings.currencyName)}
                </strong>
              </span>
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => {
              setReserveTargetRole(null);
              setTargetSlot(slot);
              setPositionFilter(targetPos);
              setFilterTag("ALL");
              if (hasCurrentCallup) setCalledUpOnly(true);
              setActiveTab("market");
            }}
            className="mx-auto flex h-18 w-24 flex-col items-center justify-center rounded-2xl border border-dashed border-emerald-300/40 bg-black/25 text-center shadow-inner transition hover:border-accent hover:bg-black/40 active:scale-95 group"
          >
            <span className="text-[10px] font-bold text-accent group-hover:scale-105 transition-transform">+ Vaga {slot + 1}</span>
            <span className="text-[8px] text-emerald-200/60 font-semibold uppercase">{roleLabel}</span>
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="w-full space-y-4">
      {withdrawnPlayerId && withdrawnLineupPlayer && <section className="rounded-2xl border border-danger/40 bg-danger/10 p-4" role="alert"><p className="text-sm font-black text-foreground">Sua escalação precisa de uma troca</p><p className="mt-1 text-pretty text-xs leading-5 text-muted">{withdrawnLineupPlayer.player_name_locked || withdrawnLineupPlayer.players?.name || "Um atleta escalado"} saiu da convocação. Escolha outro jogador antes do mercado fechar.</p></section>}
      {/* Radar independente no topo da experiência. */}
      {radar && (
        <FantasyRadarCarousel
          radar={radar}
          onSelectPlayer={(player) => setSelectedDrawerPlayer(player)}
        />
      )}

      {/* O resultado anterior só sai quando a próxima Ranked começa de fato. */}
      {lastRound && !isTest && status !== "in_progress" && (
        <section className="flex w-full items-center justify-between gap-3 rounded-2xl border border-accent/40 bg-gradient-to-r from-accent/20 via-surface to-accent/10 p-4 shadow-lg">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-accent text-background shadow">
              <Eye className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-sm font-black uppercase text-foreground">Última Ranked</span>
                <span className="rounded-full bg-success/20 px-2 py-0.5 text-[8px] font-black uppercase text-success">Final</span>
              </div>
              <p className="text-[10px] text-muted">Escalações e classificação da rodada {lastRound.number}.</p>
            </div>
          </div>
          <div className="flex shrink-0 flex-col gap-1.5 text-center text-[9px] font-black sm:flex-row">
            <button
              type="button"
              onClick={() => openRevealedLineups(lastRound.roundId, lastRound.number)}
              className="rounded-lg bg-accent px-2.5 py-1.5 text-background transition-transform active:scale-95"
            >
              Escalações
            </button>
            <Link
              href={`/cartola/ranking?scope=round&roundId=${encodeURIComponent(lastRound.roundId)}`}
              className="rounded-lg border border-accent/45 px-2.5 py-1.5 text-accent transition-colors hover:bg-accent/10"
            >
              Classificação
            </Link>
          </div>
        </section>
      )}

      {/* Boletim da última Ranked fica junto ao acesso às escalações finais. */}
      {lastRound && !isTest && status !== "in_progress" && (
        <section className="overflow-hidden rounded-2xl border border-accent/25 bg-gradient-to-br from-[#0b2415] via-surface to-[#10190d] shadow-[0_12px_30px_rgba(0,0,0,.2)]">
          <div className="flex items-center justify-between gap-3 border-b border-white/10 px-4 py-3.5">
            <div className="flex min-w-0 items-center gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-accent/15 text-accent ring-1 ring-accent/25">
                <Trophy className="h-5 w-5" />
              </div>
              <div>
                <p className="text-[9px] font-black uppercase tracking-[.18em] text-accent">Boletim final</p>
                <p className="mt-0.5 text-sm font-black text-foreground">Ranked {String(lastRound.number).padStart(2, "0")}</p>
                <p className="text-[10px] text-muted">Sua atuação na última rodada</p>
              </div>
            </div>
            <div className="shrink-0 text-right">
              <strong className="block text-2xl font-black leading-none text-accent">{lastRound.totalPoints.toFixed(1)}</strong>
              <span className="text-[9px] font-black uppercase tracking-[.14em] text-muted">pontos</span>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2 p-3">
            <div className="rounded-xl border border-white/10 bg-black/20 p-3">
              <p className="text-[9px] font-black uppercase tracking-[.12em] text-muted">Em campo</p>
              <p className="mt-1 text-lg font-black text-foreground">{lastRound.playerPoints.toFixed(1)} <span className="text-[10px] text-muted">pts</span></p>
            </div>
            <div className="rounded-xl border border-warning/20 bg-warning/10 p-3">
              <p className="text-[9px] font-black uppercase tracking-[.12em] text-warning">Bônus da carta</p>
              <p className="mt-1 text-lg font-black text-warning">{lastRound.cardPoints > 0 ? "+" : ""}{lastRound.cardPoints.toFixed(1)} <span className="text-[10px] text-warning/70">pts</span></p>
            </div>
          </div>
          <Link
            href={`/cartola/ranking/${lastRound.userId}/${lastRound.roundId}`}
            className="mx-3 mb-3 flex items-center justify-between rounded-xl border border-accent/25 bg-accent/10 px-3 py-2.5 text-[10px] font-black text-accent transition-colors hover:bg-accent/15"
          >
            Clique aqui para ver seu time escalado na última rodada
            <span aria-hidden="true">→</span>
          </Link>
        </section>
      )}

      {/* Banner de Modo Teste */}
      {isTest && (
        <div className="overflow-hidden rounded-2xl border border-warning/45 bg-warning/12 p-4 text-center shadow-[0_0_28px_rgba(245,158,11,.08)]">
          <p className="text-[10px] font-black uppercase tracking-[.22em] text-warning">
            Modo teste · amistoso
          </p>
          <p className="mt-1 text-xs font-bold leading-5 text-foreground">
            Esta simulação não altera ranking, preços, patrimônio nem o histórico oficial do Cartola.
          </p>
        </div>
      )}

      {/* V3: BANNER DE PACOTES DISPONÍVEIS */}
      {availablePacks && availablePacks.length > 0 && (
        <FantasyPackClaimBanner
          packs={availablePacks}
          initialPackId={initialPackId}
          onPackClaimed={() => {
            void import("./cards/FantasyInventoryModal").then((mod) => mod.invalidateFantasyInventory());
            setCurrentInventoryCount((count) => count + 1);
            requestRefresh(0);
          }}
        />
      )}

      {/* Painel principal */}
      <header className="relative overflow-hidden rounded-2xl border border-accent/20 bg-[#07150d] shadow-[0_14px_36px_rgba(0,0,0,.22)]">
        <div className="absolute inset-x-0 top-0 h-0.5 bg-accent/75" />
        <div className="px-4 pb-4 pt-[18px] sm:px-5 sm:pb-5 sm:pt-5">
          <div className="flex items-start justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-accent/20 bg-accent/10 text-accent">
                <CartolaHat active className="h-6 w-6" />
              </span>
              <div className="min-w-0">
                <p className="text-[9px] font-bold uppercase tracking-[.16em] text-accent/75">Fantasy da pelada</p>
                <h1 className="mt-0.5 font-athletic text-[1.65rem] font-black uppercase leading-none text-foreground">Cartola</h1>
                <p className="mt-1 truncate text-[10px] text-muted">
                  {betweenRounds
                    ? "Aguardando a próxima Ranked"
                    : `Ranked ${round?.number || ""} · ${playersPerTeam} jogadores`}
                </p>
              </div>
            </div>
            <span
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1.5 text-[8px] font-black uppercase tracking-[.08em] ${
                isTest
                  ? "border-warning/30 bg-warning/15 text-warning"
                  : open
                  ? "border-accent/35 bg-accent/15 text-accent"
                  : status === "in_progress"
                  ? "border-warning/30 bg-warning/15 text-warning"
                  : "border-white/10 bg-black/20 text-muted"
              }`}
            >
              <span className={`h-1.5 w-1.5 rounded-full ${open ? "bg-accent" : "bg-current"}`} />
              {isTest
                ? `Teste · ${open ? "aberto" : status === "in_progress" ? "em jogo" : "finalizado"}`
                : betweenRounds
                ? "Janela fechada"
                : open
                ? "Mercado aberto"
                : status === "in_progress"
                ? "Em andamento"
                : "Finalizado"}
            </span>
          </div>

          <div className="mt-4 grid grid-cols-3 divide-x divide-white/10 rounded-xl border border-white/10 bg-black/15 py-3.5">
            <Metric label="Patrimônio" value={formatFantasyMoney(budget, settings.currencyName)} />
            <Metric
              label={status === "in_progress" ? "Ao vivo" : betweenRounds ? "Pontos" : "Escalação"}
              value={status === "in_progress" ? `${(liveProjection?.currentUser?.totalPoints || 0).toFixed(1)} pts` : betweenRounds ? account.totalPoints.toFixed(1) : formatFantasyMoney(cost, settings.currencyName)}
            />
            <Metric
              label={betweenRounds ? "Melhor rodada" : "Restante"}
              value={betweenRounds ? `${account.bestRoundPoints.toFixed(1)} pts` : formatFantasyMoney(remaining, settings.currencyName)}
              accent={betweenRounds || remaining >= 0}
            />
          </div>
          {budgetSupportApplied && marketBudgetFloor !== null && (
            <div className="mt-3 rounded-xl border border-accent/25 bg-accent/[.07] px-3 py-2.5">
              <p className="text-[9px] font-black uppercase tracking-[.14em] text-accent">Garantia de escalação</p>
              <p className="mt-1 text-[10px] leading-4 text-muted">
                Seu patrimônio recebeu o piso de {formatFantasyMoney(marketBudgetFloor, settings.currencyName)}, calculado pelo time válido mais barato deste mercado. Os preços dos atletas não foram alterados.
              </p>
            </div>
          )}
          {status === "in_progress" && (
            <div className="mt-3 flex items-center gap-2 text-[10px] font-bold text-accent">
              <span className="flex items-center gap-1.5"><span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent" /> Prévia ao vivo</span>
            </div>
          )}
        </div>

        {!betweenRounds && round && (
          <div className={`flex items-center gap-3 border-t px-4 py-3 sm:px-5 ${open ? "border-accent/15 bg-accent/[.06]" : "border-white/10 bg-black/15"}`}>
            <div className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${open ? "bg-accent/15 text-accent" : "bg-white/5 text-muted"}`}>
              {open ? <Clock className="h-4 w-4" /> : <Lock className="h-4 w-4" />}
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-[8px] font-bold uppercase tracking-[.16em] text-muted">Janela de escalação</p>
              <p className="mt-0.5 text-[11px] font-bold text-foreground">
                {open && scheduledAt ? <MarketCountdown scheduledAt={scheduledAt} /> : open ? "Fecha no início da primeira partida" : "Escalações bloqueadas"}
              </p>
            </div>
          </div>
        )}

        {marketClosedBetweenRounds && (
          <div className="flex items-center gap-3 border-t border-warning/20 bg-warning/[.05] px-4 py-3 sm:px-5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-warning/10 text-warning">
              <Lock className="h-4 w-4" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-[8px] font-bold uppercase tracking-[.16em] text-warning">Mercado fechado</p>
              <p className="mt-0.5 text-[11px] font-bold text-foreground">As transferências voltam quando uma nova Ranked for aberta.</p>
            </div>
          </div>
        )}

      </header>

      {/* Botão de Revelação de Escalações Pós-Fechamento */}
      {isMarketClosed && !betweenRounds && (
        <button
          type="button"
          onClick={() => openRevealedLineups(round?.id, round?.number)}
          className="flex w-full items-center justify-between gap-3 rounded-2xl border border-accent/40 bg-gradient-to-r from-accent/20 via-surface to-accent/10 p-4 text-left shadow-lg transition-all duration-300 hover:scale-[1.01] active:scale-[0.99]"
        >
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-accent text-background shadow">
              <Eye className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-sm font-black uppercase text-foreground">
                  Escalações reveladas
                </span>
                <span className="rounded-full bg-success/20 text-success px-2 py-0.5 text-[8px] font-black uppercase">
                  Ao Vivo
                </span>
              </div>
              <p className="text-[10px] text-muted">
                O mercado fechou! Toque para ver os {playersPerTeam} jogadores, capitão e cartas de todos os rivais.
              </p>
            </div>
          </div>
          <span className="rounded-xl bg-accent px-3 py-1.5 text-xs font-black text-background shrink-0">
            Ver Times →
          </span>
        </button>
      )}

      {/* Atalhos principais em uma única barra: menos ruído e alvos de toque maiores. */}
      <nav aria-label="Central do Cartola" className="grid grid-cols-4 divide-x divide-white/10 overflow-hidden rounded-2xl border border-white/10 bg-[#07150d]">
        <Link
          className="group flex min-h-16 min-w-0 flex-col items-center justify-center gap-1.5 px-1 py-2.5 text-center transition-colors hover:bg-white/[.04] focus-visible:z-10"
          href="/cartola/ranking"
          prefetch={true}
        >
          <Trophy className="h-[18px] w-[18px] text-muted transition-colors group-hover:text-accent" />
          <span className="w-full truncate text-[9px] font-bold text-foreground/85">Ranking</span>
        </Link>
        <Link
          className="group flex min-h-16 min-w-0 flex-col items-center justify-center gap-1.5 px-1 py-2.5 text-center transition-colors hover:bg-white/[.04] focus-visible:z-10"
          href="/cartola/historico"
          prefetch={true}
        >
          <History className="h-[18px] w-[18px] text-muted transition-colors group-hover:text-accent" />
          <span className="w-full truncate text-[9px] font-bold text-foreground/85">Histórico</span>
        </Link>
        <button
          type="button"
          onClick={() => setShowInventoryModal(true)}
          onPointerEnter={preloadInventoryModal}
          onFocus={preloadInventoryModal}
          onTouchStart={preloadInventoryModal}
          className="group flex min-h-16 min-w-0 flex-col items-center justify-center gap-1.5 bg-accent/[.055] px-1 py-2.5 text-center transition-colors hover:bg-accent/10 focus-visible:z-10"
        >
          <span className="relative"><Cards className="h-[18px] w-[18px] text-accent" />{currentInventoryCount > 0 && <span className="absolute -right-3 -top-2 min-w-4 rounded-full bg-accent px-1 text-[8px] font-black leading-4 text-background">{currentInventoryCount}</span>}</span>
          <span className="w-full truncate text-[9px] font-bold text-accent">Cartas</span>
        </button>
        <button
          type="button"
          onClick={() => setShowScoringModal(true)}
          className="group flex min-h-16 min-w-0 flex-col items-center justify-center gap-1.5 px-1 py-2.5 text-center transition-colors hover:bg-white/[.04] focus-visible:z-10"
        >
          <span aria-hidden="true" className="text-base leading-none text-muted transition-colors group-hover:text-accent">⚡</span>
          <span className="w-full truncate text-[9px] font-bold text-foreground/85">Pontuação</span>
        </button>
      </nav>

      {canShowRoundTeams && (
        <section className="relative overflow-hidden rounded-2xl border border-accent/45 bg-[#0a1d11] shadow-[0_12px_30px_rgba(0,0,0,.2)]">
          <span className="pointer-events-none absolute inset-y-0 left-0 w-1 bg-accent" aria-hidden="true" />
          <button
            type="button"
            onClick={() => setShowRoundTeams((current) => !current)}
            aria-expanded={showRoundTeams}
            aria-controls="times-da-rodada"
            className="group flex w-full items-center gap-3 py-4 pl-5 pr-4 text-left transition-colors duration-300 ease-out hover:bg-accent/[.07] motion-reduce:transition-none"
          >
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-accent text-background shadow-[0_8px_20px_rgba(0,0,0,.2)]">
              <Users className="h-5 w-5" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-[8px] font-black uppercase tracking-[.16em] text-accent/80">
                Escalações disponíveis
              </span>
              <span className="mt-0.5 flex items-center gap-2 text-[15px] font-black leading-tight text-foreground">
                Veja os times da rodada
              </span>
              <span className="mt-1 block text-[10px] text-muted">
                {roundTeams.length} {roundTeams.length === 1 ? "time sorteado" : "times sorteados"} · toque para conferir
              </span>
            </span>
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-accent/25 bg-accent/10 text-accent transition-colors duration-300 ease-out group-hover:bg-accent group-hover:text-background motion-reduce:transition-none">
              <ChevronDown className={`h-5 w-5 transition-transform duration-300 ease-out motion-reduce:transition-none ${showRoundTeams ? "rotate-180" : ""}`} />
            </span>
          </button>

          {showRoundTeams && (
            <div id="times-da-rodada" className="grid gap-3 border-t border-accent/15 bg-black/10 p-3 sm:grid-cols-2 xl:grid-cols-3">
              {roundTeams.map((team, index) => (
                <TeamMiniPitch key={team.id} team={team} index={index} showPositionDetails />
              ))}
            </div>
          )}
        </section>
      )}

      {/* SELETOR DE ABAS PRINCIPAIS (MEU TIME × MERCADO) */}
      <div className="sticky top-[calc(4rem+env(safe-area-inset-top)+0.5rem)] z-30 rounded-xl border border-white/10 bg-[#06130c]/95 p-1 backdrop-blur-xl shadow-[0_8px_24px_rgba(0,0,0,.28)]">
        <div className="grid grid-cols-2 gap-1" role="tablist" aria-label="Área do Cartola">
          <button
            type="button"
            onClick={() => setActiveTab("team")}
            role="tab"
            aria-selected={activeTab === "team"}
            className={`relative flex items-center justify-center gap-2 rounded-lg px-3 py-2.5 text-xs font-bold transition-colors duration-200 ${
              activeTab === "team"
                ? "bg-accent text-background"
                : "text-muted hover:bg-white/[.04] hover:text-foreground"
            }`}
          >
            <Shirt className="h-4 w-4" />
            <span>Meu time</span>
            <span
              className={`rounded-full px-2 py-0.5 text-[9px] font-black leading-none ${
                activeTab === "team"
                  ? "bg-background/25 text-background"
                  : validSelectedCount === playersPerTeam
                  ? "bg-success/20 text-success"
                  : "bg-white/10 text-muted"
              }`}
            >
              {validSelectedCount}/{playersPerTeam}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab("market")}
            role="tab"
            aria-selected={activeTab === "market"}
            className={`relative flex items-center justify-center gap-2 rounded-lg px-3 py-2.5 text-xs font-bold transition-colors duration-200 ${
              activeTab === "market"
                ? "bg-accent text-background"
                : "text-muted hover:bg-white/[.04] hover:text-foreground"
            }`}
          >
            <ShoppingCart className="h-4 w-4" />
            <span>Mercado</span>
            <span
              className={`rounded-full px-2 py-0.5 text-[9px] font-black leading-none ${
                activeTab === "market"
                  ? "bg-background/25 text-background"
                  : "bg-white/10 text-muted"
              }`}
            >
              {market.length}
            </span>
          </button>
        </div>
      </div>

      {/* CONTEÚDO PRINCIPAL: MEU TIME OU MERCADO */}
      <div className="w-full">
        {/* ABA: MEU TIME */}
        {activeTab === "team" && (
          <section className="space-y-4 w-full animate-fade-in">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-sm font-black uppercase text-foreground">
                  {betweenRounds ? "Meu elenco" : "Meu time"}
                </h2>
                <p className="text-[10px] text-muted">
                  {open ? "Toque na coroa para escolher o capitão (1,5x)" : "Escalação somente para consulta"}
                </p>
                <p
                  className={`mt-1 text-[9px] font-black uppercase ${
                    saveState.includes("salva") || saveState.includes("Pronta")
                      ? "text-accent"
                      : "text-warning"
                  }`}
                >
                  {saveState}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {open && selected.length > 0 && (
                  <button type="button" onClick={sellAll} className="rounded-lg border border-danger/30 bg-danger/[.07] px-2.5 py-1.5 text-[10px] font-bold text-danger transition-colors hover:bg-danger/15">Vender todos</button>
                )}
              </div>
            </div>

            {open && selected.length === playersPerTeam && !captainId && (
              <p className="rounded-xl border border-warning/35 bg-warning/10 px-3 py-2 text-[10px] font-bold text-warning">Falta escolher o capitão antes de concluir sua escalação.</p>
            )}
            {status === "in_progress" && (
              <div className="grid grid-cols-2 gap-2 rounded-2xl border border-accent/30 bg-gradient-to-r from-accent/15 to-surface p-3">
                <div>
                  <p className="text-[8px] font-black uppercase tracking-[.16em] text-muted">Sua rodada · prévia</p>
                  <p className="mt-1 text-2xl font-black text-accent">{(liveProjection?.currentUser?.totalPoints || 0).toFixed(1)} pts</p>
                </div>
                <div className="flex flex-col items-end justify-between gap-2">
                  <button type="button" onClick={refreshLivePoints} disabled={isRefreshing} className="flex items-center gap-1 rounded-lg border border-accent/25 bg-accent/10 px-2 py-1 text-[9px] font-black text-accent hover:bg-accent/20 disabled:opacity-50">
                    <RotateCcw className={`h-3.5 w-3.5 ${isRefreshing ? "animate-spin" : ""}`} /> Atualizar pontuação
                  </button>
                  <div className="grid grid-cols-2 gap-x-2 gap-y-1 text-right text-[9px] font-bold text-muted">
                  <span>Pontos-base</span><strong className="text-foreground">{liveBasePlayerPoints.toFixed(1)}</strong>
{Number(settings.scoringVersion || 0) < 14 && <><span>Bônus de posição</span><strong className="text-foreground">+{livePositionBonus.toFixed(1)}</strong></>}
                  <span>Capitão</span><strong className="text-foreground">+{(liveProjection?.currentUser?.captainBonus || 0).toFixed(1)}</strong>
                  <span>Carta</span><strong className="text-foreground">+{(liveProjection?.currentUser?.cardPoints || 0).toFixed(1)}</strong>
                  </div>
                </div>
                <p className="col-span-2 border-t border-accent/15 pt-2 text-[9px] font-bold text-muted">Temporada se terminasse agora: <span className="text-foreground">{(account.totalPoints + (liveProjection?.currentUser?.totalPoints || 0)).toFixed(1)} pts</span></p>
              </div>
            )}

            {/* SELETOR DE ESQUEMA TÁTICO */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2 rounded-2xl border border-white/10 bg-black/40 px-3.5 py-2 shadow-inner">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="text-[9px] font-black uppercase tracking-wider text-muted truncate">
                    Esquema Tático:
                  </span>
                  <span className="font-athletic text-xs font-black uppercase italic text-accent shrink-0">
                    {formation}
                  </span>
                </div>
                {playersPerTeam === 6 ? <div className="flex rounded-xl bg-black/60 p-0.5 border border-white/10 shrink-0">
                  <button
                    type="button"
                    onClick={() => setFormation("2-3")}
                    className={`rounded-lg px-2.5 py-1 font-athletic text-[10px] font-black uppercase transition-all ${
                      formation === "2-3"
                        ? "bg-accent text-background shadow-sm"
                        : "text-muted hover:text-white"
                    }`}
                  >
                    2 DEF · 3 ATA
                  </button>
                  <button
                    type="button"
                    onClick={() => setFormation("3-2")}
                    className={`rounded-lg px-2.5 py-1 font-athletic text-[10px] font-black uppercase transition-all ${
                      formation === "3-2"
                        ? "bg-accent text-background shadow-sm"
                        : "text-muted hover:text-white"
                    }`}
                  >
                    3 DEF · 2 ATA
                  </button>
                </div> : <span className="rounded-lg border border-accent/30 bg-accent/10 px-2 py-1 text-[9px] font-bold text-accent">{playersPerTeam === 7 ? "3 DEF · 3 ATA · 1 GOL" : "2 DEF · 2 ATA · 1 GOL"}</span>}
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 px-1 pt-0.5">
                <button
                  type="button"
                  onClick={() => setShowScoringModal(true)}
                  className="flex items-center gap-1.5 rounded-full border border-accent/40 bg-accent/15 px-2.5 py-1 text-[9px] font-black text-accent hover:bg-accent hover:text-background transition-all shadow-xs"
                >
                  <span>⚡ Guia de Pontuação</span>
                  <span className="rounded bg-accent/25 px-1 py-0.2 text-[8px] font-black">Ver Tabela</span>
                </button>
                {open && validSelectedCount > 1 && (
                  <p className="text-[9px] font-semibold text-emerald-200/70">
                    🖐️ No celular, segure e arraste para mover
                  </p>
                )}
              </div>

              <div className="flex items-center justify-between gap-3 rounded-2xl border border-accent/25 bg-[linear-gradient(120deg,rgba(204,255,0,.16),rgba(7,28,15,.9)_48%,rgba(3,13,8,.94))] px-3.5 py-2.5 shadow-[inset_0_1px_rgba(255,255,255,.06),0_10px_22px_rgba(0,0,0,.18)]">
                <div className="flex min-w-0 items-center gap-2.5">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-accent/35 bg-accent/15 text-accent">
                    <Shirt className="h-4 w-4" />
                  </span>
                  <div className="min-w-0">
                    <p className="text-[8px] font-black uppercase tracking-[.18em] text-muted">Valor do time escalado</p>
                    <p className="mt-0.5 font-athletic text-lg font-black leading-none text-accent">{formatFantasyMoney(cost, settings.currencyName)}</p>
                  </div>
                </div>
                <span className="shrink-0 rounded-full border border-white/10 bg-black/25 px-2 py-1 text-[9px] font-black text-foreground">
                  {validSelectedCount}/{playersPerTeam} no campo
                </span>
              </div>
            </div>

            {/* Campo de Bairro: metade defensiva, da linha central ao gol. */}
            <div
              className="relative min-h-[480px] w-full max-w-full overflow-hidden rounded-[2.5rem] border-2 border-emerald-400/35 bg-[#083b1f] p-3 sm:p-4 shadow-[0_20px_50px_rgba(0,0,0,0.7),inset_0_0_50px_rgba(0,0,0,0.6)]"
              style={{
                backgroundImage: `linear-gradient(rgba(2, 16, 7, .20), rgba(2, 16, 7, .42)), url('${cosmeticImage(pitchAssetKey) || "/images/cartola/campo-de-bairro-metade.webp"}')`,
                backgroundPosition: "center center",
                backgroundSize: "cover",
              }}
            >
              <div
                className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_50%_12%,rgba(255,255,255,.08),transparent_34%),linear-gradient(90deg,rgba(1,10,4,.18),transparent_18%,transparent_82%,rgba(1,10,4,.18))]"
                style={{
                  mixBlendMode: "soft-light",
                }}
              />

              {marketClosedBetweenRounds && (
                <>
                  <div className="pointer-events-none absolute inset-0 z-20 bg-[#020b06]/40 backdrop-blur-[10px] backdrop-saturate-[.35]" />
                  <div className="pointer-events-none absolute left-1/2 top-1/2 z-30 w-[132%] -translate-x-1/2 -translate-y-1/2 -rotate-[16deg] overflow-hidden border-y border-accent/80 bg-[linear-gradient(90deg,rgba(2,20,11,.97),rgba(10,70,36,.97)_25%,rgba(3,35,18,.98)_50%,rgba(10,70,36,.97)_75%,rgba(2,20,11,.97))] py-2.5 text-center shadow-[0_10px_32px_rgba(0,0,0,.65),0_0_20px_rgba(204,255,0,.12)]">
                    <div className="absolute inset-x-0 top-1 h-px bg-white/25" />
                    <div className="absolute inset-x-0 bottom-1 h-px bg-white/25" />
                    <div className="absolute left-1/2 top-1/2 h-20 w-20 -translate-x-1/2 -translate-y-1/2 rounded-full border border-white/10" />
                    <div className="absolute left-1/2 top-1/2 h-px w-full -translate-x-1/2 bg-white/[.07]" />
                    <div className="relative flex items-center justify-center gap-3 px-10">
                      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-accent/50 bg-black/30 text-lg shadow-[inset_0_0_10px_rgba(204,255,0,.12)]">⚽</span>
                      <div>
                        <p className="font-athletic text-base font-black uppercase italic leading-none tracking-[.16em] text-white sm:text-lg">Mercado fechado</p>
                        <p className="mt-1 text-[8px] font-black uppercase tracking-[.18em] text-accent">Janela abre na próxima Ranked</p>
                      </div>
                      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-accent/50 bg-black/30 text-lg shadow-[inset_0_0_10px_rgba(204,255,0,.12)]">⚽</span>
                    </div>
                  </div>
                </>
              )}

              {/* Campo de 7: três atletas em cada linha e goleiro. */}
              {playersPerTeam === 7 ? (
                <div className="relative z-10 flex min-h-[500px] flex-col justify-between py-2">
                  <div>
                    <span className="mb-1 block text-center font-athletic text-[8px] font-black uppercase italic tracking-[0.2em] text-emerald-200/50">Trio de ataque · 3 ATA/ALA</span>
                    <div className="mx-auto grid max-w-md grid-cols-3 gap-1.5 px-0.5 sm:gap-2 sm:px-4">
                      {[0, 1, 2].map((slot) => renderSlot(slot, "Atacante / ATA", "ATA"))}
                    </div>
                  </div>
                  <div>
                    <span className="mb-1 block text-center font-athletic text-[8px] font-black uppercase italic tracking-[0.2em] text-emerald-200/50">Linha defensiva · 3 DEF/VOL</span>
                    <div className="mx-auto grid max-w-md grid-cols-3 gap-1.5 px-0.5 sm:gap-2 sm:px-4">
                      {[3, 4, 5].map((slot) => renderSlot(slot, defenseRoleLabel, "DEF"))}
                    </div>
                  </div>
                  <div>
                    <span className="mb-1 block text-center font-athletic text-[8px] font-black uppercase italic tracking-[0.2em] text-emerald-200/50">Goleiro</span>
                    <div className="flex justify-center">{renderSlot(6, "Goleiro / GOL", "GOL")}</div>
                  </div>
                </div>
              ) : playersPerTeam === 6 ? (
                <div className="relative z-10 flex min-h-[480px] flex-col justify-between py-2">
                  <div>
                    <span className="mb-1 block text-center font-athletic text-[8px] font-black uppercase italic tracking-[0.2em] text-emerald-200/50">
                      {formation === "2-3" ? "Trio de ataque · 3 ATA/ALA" : "Dupla de ataque · 2 ATA/ALA"}
                    </span>
                    <div className={`mx-auto grid gap-2 px-1 sm:px-4 ${formation === "2-3" ? "max-w-md grid-cols-3" : "max-w-sm grid-cols-2"}`}>
                      {(formation === "2-3" ? [0, 1, 2] : [0, 1]).map((slot) => renderSlot(slot, "Atacante / ATA", "ATA"))}
                    </div>
                  </div>

                  <div>
                    <span className="mb-1 block text-center font-athletic text-[8px] font-black uppercase italic tracking-[0.2em] text-emerald-200/50">
                      {formation === "3-2" ? "Linha defensiva · 3 DEF/VOL" : "Linha defensiva · 2 DEF/VOL"}
                    </span>
                    <div className={`mx-auto grid gap-2 px-1 sm:px-4 ${formation === "3-2" ? "max-w-md grid-cols-3" : "max-w-sm grid-cols-2"}`}>
                      {(formation === "3-2" ? [2, 3, 4] : [3, 4]).map((slot) => renderSlot(slot, defenseRoleLabel, "DEF"))}
                    </div>
                  </div>

                  <div>
                    <span className="mb-1 block text-center font-athletic text-[8px] font-black uppercase italic tracking-[0.2em] text-emerald-200/50">Goleiro</span>
                    <div className="flex justify-center">
                      {renderSlot(5, "Goleiro / GOL", "GOL")}
                    </div>
                  </div>
                </div>
              ) : (
                formation === "3-2" ? (
                  <div className="relative z-10 flex min-h-[448px] flex-col justify-between py-2">
                    {/* 1. Centroavante (1 vaga) */}
                    <div>
                      <span className="block text-center font-athletic text-[8px] font-black uppercase italic tracking-[0.2em] text-emerald-200/50 mb-1">
                        Centroavante (Ataque)
                      </span>
                      <div className="flex justify-center">
                        {renderSlot(0, "Atacante / ATA", "ATA")}
                      </div>
                    </div>

                    {/* 2. Meio-Campo & Alas (2 vagas) */}
                    <div>
                      <span className="block text-center font-athletic text-[8px] font-black uppercase italic tracking-[0.2em] text-emerald-200/50 mb-1">
                        {roleReframeActive ? "Alas" : "Meio-Campo & Alas"}
                      </span>
                      <div className="grid grid-cols-2 gap-2 px-1 sm:px-4">
                        {[1, 2].map((slot) => renderSlot(slot, "Ala / ATA", "ATA"))}
                      </div>
                    </div>

                    {/* 3. Linha Defensiva (2 vagas) */}
                    <div>
                      <span className="block text-center font-athletic text-[8px] font-black uppercase italic tracking-[0.2em] text-emerald-200/50 mb-1">
                        Linha Defensiva
                      </span>
                      <div className="grid grid-cols-2 gap-2 px-1 sm:px-4">
                        {[3, 4].map((slot) => renderSlot(slot, defenseRoleLabel, "DEF"))}
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="relative z-10 flex min-h-[448px] flex-col justify-between py-2">
                    {/* 1. Ataque (2 vagas) */}
                    <div>
                      <span className="block text-center font-athletic text-[8px] font-black uppercase italic tracking-[0.2em] text-emerald-200/50 mb-1">
                        Ataque
                      </span>
                      <div className="grid grid-cols-2 gap-2 px-1 sm:px-4">
                        {[0, 1].map((slot) => renderSlot(slot, "Atacante / ATA", "ATA"))}
                      </div>
                    </div>

                    {/* 2. Meio-Campo & Alas (1 vaga) */}
                    <div>
                      <span className="block text-center font-athletic text-[8px] font-black uppercase italic tracking-[0.2em] text-emerald-200/50 mb-1">
                        {roleReframeActive ? "Ala" : "Meio-Campo & Alas"}
                      </span>
                      <div className="flex justify-center">
                        {renderSlot(2, "Ala / ATA", "ATA")}
                      </div>
                    </div>

                    {/* 3. Linha Defensiva (2 vagas) */}
                    <div>
                      <span className="block text-center font-athletic text-[8px] font-black uppercase italic tracking-[0.2em] text-emerald-200/50 mb-1">
                        Linha Defensiva
                      </span>
                      <div className="grid grid-cols-2 gap-2 px-1 sm:px-4">
                        {[3, 4].map((slot) => renderSlot(slot, defenseRoleLabel, "DEF"))}
                      </div>
                    </div>
                  </div>
                )
              )}
            </div>

            <section
              data-slot-index={RESERVE_DRAG_SLOT}
              draggable={open && Boolean(reservePlayer)}
              onDragStart={(event) => {
                const target = event.target as HTMLElement;
                if (target.closest("[data-no-drag]")) {
                  event.preventDefault();
                  return;
                }
                if (!open || !reservePlayer) return;
                event.dataTransfer.setData("text/plain", String(RESERVE_DRAG_SLOT));
                event.dataTransfer.effectAllowed = "move";
                setDraggedSlot(RESERVE_DRAG_SLOT);
              }}
              onDragOver={(event) => {
                if (!open) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = "move";
                setDragOverSlot(RESERVE_DRAG_SLOT);
              }}
              onDragLeave={(event) => {
                if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
                if (dragOverSlot === RESERVE_DRAG_SLOT) setDragOverSlot(null);
              }}
              onDrop={(event) => {
                event.preventDefault();
                const source = Number(event.dataTransfer.getData("text/plain"));
                if (!isNaN(source)) swapSlots(source, RESERVE_DRAG_SLOT);
                setDraggedSlot(null);
                setDragOverSlot(null);
              }}
              onDragEnd={() => {
                setDraggedSlot(null);
                setDragOverSlot(null);
              }}
              onTouchStart={(event) => {
                const target = event.target as HTMLElement;
                if (target.closest("[data-no-drag]")) return;
                if (!open || !reservePlayer) return;
                const touch = event.touches[0];
                clearPendingTouchDrag();
                touchHoldRef.current = {
                  slot: RESERVE_DRAG_SLOT,
                  startX: touch.clientX,
                  startY: touch.clientY,
                  timerId: window.setTimeout(() => {
                    const pending = touchHoldRef.current;
                    if (!pending || pending.slot !== RESERVE_DRAG_SLOT) return;
                    touchHoldRef.current = null;
                    activeTouchDragRef.current = RESERVE_DRAG_SLOT;
                    suppressPlayerClickUntilRef.current = Date.now() + 900;
                    setDraggedSlot(RESERVE_DRAG_SLOT);
                    setDragOverSlot(RESERVE_DRAG_SLOT);
                    setTouchDragPosition({ x: pending.startX, y: pending.startY });
                    if (typeof navigator !== "undefined" && navigator.vibrate) navigator.vibrate(25);
                  }, MOBILE_DRAG_HOLD_MS),
                };
              }}
              onTouchMove={(event) => {
                const touch = event.touches[0];
                const pending = touchHoldRef.current;
                if (activeTouchDragRef.current === null) {
                  if (pending) {
                    const distance = Math.hypot(touch.clientX - pending.startX, touch.clientY - pending.startY);
                    if (distance > MOBILE_DRAG_CANCEL_DISTANCE_PX) clearPendingTouchDrag();
                  }
                  return;
                }
                setTouchDragPosition({ x: touch.clientX, y: touch.clientY });
                const element = document.elementFromPoint(touch.clientX, touch.clientY);
                const slotElement = element?.closest("[data-slot-index]");
                if (slotElement) {
                  const overIndex = Number(slotElement.getAttribute("data-slot-index"));
                  if (!isNaN(overIndex) && dragOverSlot !== overIndex) {
                    setDragOverSlot(overIndex);
                    if (typeof navigator !== "undefined" && navigator.vibrate) navigator.vibrate(10);
                  }
                }
              }}
              onTouchEnd={(event) => {
                const sourceSlot = activeTouchDragRef.current;
                clearPendingTouchDrag();
                const touch = event.changedTouches[0];
                const element = touch ? document.elementFromPoint(touch.clientX, touch.clientY) : null;
                const slotElement = element?.closest("[data-slot-index]");
                const targetSlotIndex = Number(slotElement?.getAttribute("data-slot-index"));
                if (sourceSlot !== null && !isNaN(targetSlotIndex) && sourceSlot !== targetSlotIndex) {
                  swapSlots(sourceSlot, targetSlotIndex);
                  if (typeof navigator !== "undefined" && navigator.vibrate) navigator.vibrate([20, 30, 20]);
                }
                finishTouchDrag();
              }}
              onTouchCancel={finishTouchDrag}
              style={{ touchAction: open && reservePlayer ? "pan-y" : "auto" }}
              className={`rounded-2xl border bg-[linear-gradient(145deg,rgba(35,28,5,.92),rgba(5,25,14,.96))] p-3 shadow-[0_10px_30px_rgba(0,0,0,.2)] transition-all duration-200 ${
                draggedSlot === RESERVE_DRAG_SLOT
                  ? "scale-[.99] border-amber-300/40 opacity-55"
                  : dragOverSlot === RESERVE_DRAG_SLOT
                    ? "scale-[1.01] border-accent shadow-[0_0_30px_rgba(204,255,0,.28)]"
                    : "border-amber-300/30"
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="flex items-center gap-2 text-xs font-black uppercase tracking-wider text-amber-200">
                    <Users className="h-4 w-4" /> Banco de reserva
                  </p>
                  <p className="mt-1 text-[9px] leading-relaxed text-white/55">
                    O banco não consome cartoletas na escalação. Se o reserva entrar, a diferença de preço para o titular substituído volta ao patrimônio e passa a valer a valorização do reserva. O atleta deve custar ao menos {formatFantasyMoney(0.1, settings.currencyName)} menos que o titular mais barato da posição.
                  </p>
                </div>
                <span className="shrink-0 rounded-full border border-amber-300/30 bg-amber-300/10 px-2 py-1 text-[8px] font-black uppercase text-amber-200">
                  1 reserva
                </span>
              </div>

              {reservePlayer ? (
                <div
                  data-slot-index={RESERVE_DRAG_SLOT}
                  draggable={open}
                  onDragStart={(event) => {
                    event.stopPropagation();
                    if (!open) return;
                    event.dataTransfer.setData("text/plain", String(RESERVE_DRAG_SLOT));
                    event.dataTransfer.effectAllowed = "move";
                    setDraggedSlot(RESERVE_DRAG_SLOT);
                  }}
                  onDragOver={(event) => {
                    event.stopPropagation();
                    event.preventDefault();
                    event.dataTransfer.dropEffect = "move";
                    setDragOverSlot(RESERVE_DRAG_SLOT);
                  }}
                  onDragLeave={(event) => {
                    event.stopPropagation();
                    if (dragOverSlot === RESERVE_DRAG_SLOT) setDragOverSlot(null);
                  }}
                  onDrop={(event) => {
                    event.stopPropagation();
                    event.preventDefault();
                    const source = Number(event.dataTransfer.getData("text/plain"));
                    if (!isNaN(source)) swapSlots(source, RESERVE_DRAG_SLOT);
                    setDraggedSlot(null);
                    setDragOverSlot(null);
                  }}
                  onDragEnd={(event) => {
                    event.stopPropagation();
                    setDraggedSlot(null);
                    setDragOverSlot(null);
                  }}
                  onTouchStart={(event) => {
                    event.stopPropagation();
                    const target = event.target as HTMLElement;
                    if (target.closest("[data-no-drag]")) return;
                    if (!open) return;
                    const touch = event.touches[0];
                    clearPendingTouchDrag();
                    touchHoldRef.current = {
                      slot: RESERVE_DRAG_SLOT,
                      startX: touch.clientX,
                      startY: touch.clientY,
                      timerId: window.setTimeout(() => {
                        const pending = touchHoldRef.current;
                        if (!pending || pending.slot !== RESERVE_DRAG_SLOT) return;
                        touchHoldRef.current = null;
                        activeTouchDragRef.current = RESERVE_DRAG_SLOT;
                        suppressPlayerClickUntilRef.current = Date.now() + 900;
                        setDraggedSlot(RESERVE_DRAG_SLOT);
                        setDragOverSlot(RESERVE_DRAG_SLOT);
                        setTouchDragPosition({ x: pending.startX, y: pending.startY });
                        if (typeof navigator !== "undefined" && navigator.vibrate) navigator.vibrate(25);
                      }, MOBILE_DRAG_HOLD_MS),
                    };
                  }}
                  onTouchMove={(event) => {
                    event.stopPropagation();
                    const touch = event.touches[0];
                    const pending = touchHoldRef.current;
                    if (activeTouchDragRef.current === null) {
                      if (pending) {
                        const distance = Math.hypot(touch.clientX - pending.startX, touch.clientY - pending.startY);
                        if (distance > MOBILE_DRAG_CANCEL_DISTANCE_PX) clearPendingTouchDrag();
                      }
                      return;
                    }
                    setTouchDragPosition({ x: touch.clientX, y: touch.clientY });
                    const element = document.elementFromPoint(touch.clientX, touch.clientY);
                    const slotElement = element?.closest("[data-slot-index]");
                    if (slotElement) {
                      const overIndex = Number(slotElement.getAttribute("data-slot-index"));
                      if (!isNaN(overIndex) && dragOverSlot !== overIndex) {
                        setDragOverSlot(overIndex);
                        if (typeof navigator !== "undefined" && navigator.vibrate) navigator.vibrate(10);
                      }
                    }
                  }}
                  onTouchEnd={(event) => {
                    event.stopPropagation();
                    const sourceSlot = activeTouchDragRef.current;
                    clearPendingTouchDrag();
                    const touch = event.changedTouches[0];
                    const element = touch ? document.elementFromPoint(touch.clientX, touch.clientY) : null;
                    const slotElement = element?.closest("[data-slot-index]");
                    const targetSlotIndex = Number(slotElement?.getAttribute("data-slot-index"));
                    if (sourceSlot !== null && !isNaN(targetSlotIndex) && sourceSlot !== targetSlotIndex) {
                      swapSlots(sourceSlot, targetSlotIndex);
                      if (typeof navigator !== "undefined" && navigator.vibrate) navigator.vibrate([20, 30, 20]);
                    }
                    finishTouchDrag();
                  }}
                  onTouchCancel={(event) => {
                    event.stopPropagation();
                    finishTouchDrag();
                  }}
                  style={{ touchAction: open ? "pan-y" : "auto" }}
                  className={`relative mt-3 overflow-hidden rounded-2xl border bg-[linear-gradient(145deg,rgba(53,38,5,.72),rgba(2,17,9,.92))] p-3 transition-all duration-200 select-none ${
                    open ? "cursor-grab active:cursor-grabbing" : ""
                  } ${
                    draggedSlot === RESERVE_DRAG_SLOT
                      ? "scale-[.98] border-amber-300/40 opacity-40"
                      : dragOverSlot === RESERVE_DRAG_SLOT
                        ? "scale-[1.02] border-accent bg-accent/15 shadow-[0_0_28px_rgba(204,255,0,.35)]"
                        : "border-amber-200/25"
                  }`}
                >
                  <div className="relative mx-auto w-full max-w-xl" style={{ aspectRatio: "1712 / 872" }}>
                    <div
                      aria-hidden="true"
                      className="absolute inset-0 bg-contain bg-center bg-no-repeat drop-shadow-[0_10px_18px_rgba(0,0,0,.5)]"
                      style={{ backgroundImage: "url('/images/cartola/banco-reserva-premium-v1.webp')" }}
                    />
                    <button
                      type="button"
                      onClick={(event) => {
                        if (Date.now() < suppressPlayerClickUntilRef.current) {
                          event.preventDefault();
                          return;
                        }
                        setSelectedDrawerPlayer(reservePlayer);
                      }}
                      className="absolute left-1/2 top-[38%] flex w-[16%] -translate-x-1/2 -translate-y-1/2 flex-col items-center"
                    >
                      <PlayerAvatar
                        name={reservePlayer.name}
                        playerId={reservePlayer.id}
                        avatarUrl={reservePlayer.avatarUrl}
                        frameKey={reservePlayer.cosmetics?.frameKey}
                        auraKey={reservePlayer.cosmetics?.auraKey}
                        className="aspect-square h-auto w-full rounded-full border-2 border-amber-300 bg-background text-sm font-black text-amber-100 ring-2 ring-black/70 shadow-[0_0_18px_rgba(251,191,36,.5)]"
                      />
                      <span className="mt-1 w-max max-w-32 truncate rounded-lg border border-amber-200/20 bg-black/90 px-2.5 py-0.5 text-center text-[10px] font-black leading-tight text-white shadow-sm sm:text-xs">
                        {reservePlayer.name}
                      </span>
                      <span className="mt-0.5 rounded-full bg-amber-950/90 px-2 py-0.5 text-[8px] font-black uppercase tracking-wider text-amber-200">
                        Banco {reserveRole || "ATA"}
                      </span>
                    </button>
                  </div>
                  <div className="relative mt-1 flex items-start gap-3 rounded-xl border border-amber-200/15 bg-black/30 p-2.5">
                    <div className="min-w-0 flex-1">
                    <p className="mt-0.5 text-[9px] font-bold text-amber-200">
                      Reserva {reserveRole ? RESERVE_ROLE_LABELS[reserveRole] : "ATA/ALA"} · não consome saldo
                    </p>
                    <p className="mt-0.5 text-[8px] font-semibold text-white/45">
                      Preço de referência {formatFantasyMoney(reservePlayer.price, settings.currencyName)} · teto {selectedReservePriceLimit === null ? "indisponível" : formatFantasyMoney(selectedReservePriceLimit, settings.currencyName)}
                    </p>
                    {liveProjection?.currentUser?.reserve && (
                      <>
                      <p className={`mt-1 text-[8px] font-bold ${liveProjection.currentUser.reserve.applied ? "text-success" : "text-white/50"}`}>
                        {liveProjection.currentUser.reserve.applied
                          ? `Entrando no lugar do pior titular · +${liveProjection.currentUser.reserve.pointsGain.toFixed(1)} pts recuperados${liveProjection.currentUser.reserve.captainInherited ? " · herdou a faixa de capitão" : ""}`
                          : `Prévia: ${liveProjection.currentUser.reserve.basePoints.toFixed(1)} pts · ainda não acionado`}
                      </p>
                      {liveProjection.currentUser.reserve.captainInherited && (
                        <span className="mt-1 inline-flex rounded-full border border-amber-300/50 bg-amber-300/15 px-1.5 py-0.5 text-[8px] font-black uppercase text-amber-100">👑 Capitão</span>
                      )}
                      </>
                    )}
                    </div>
                    {open && (
                    <div data-no-drag="true" className="flex flex-col gap-1.5">
                      <button
                        type="button"
                        onClick={() => openReserveMarket(reserveRole || "ATA")}
                        className="rounded-lg border border-amber-300/30 px-2 py-1 text-[8px] font-black uppercase text-amber-200"
                      >
                        Trocar
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setReservePlayerId(null);
                          setReserveRole(null);
                        }}
                        className="rounded-lg border border-danger/30 px-2 py-1 text-[8px] font-black uppercase text-danger"
                      >
                        Remover
                      </button>
                    </div>
                    )}
                  </div>
                  {open && (
                    <div data-no-drag="true" className="relative mt-2 space-y-2">
                      <p className="text-center text-[8px] font-bold text-amber-100/60">
                        Segure e arraste para o campo · ou arraste um titular para cá
                      </p>
                      {!isSaved && (
                        <button
                          type="button"
                          onClick={save}
                          disabled={pending || remaining < 0 || !complete}
                          className="flex w-full items-center justify-center gap-2 rounded-xl bg-amber-300 px-3 py-2.5 text-[10px] font-black uppercase tracking-wide text-amber-950 shadow-lg shadow-amber-300/10 disabled:cursor-not-allowed disabled:opacity-45"
                        >
                          {pending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
                          {pending ? "Salvando banco..." : "Salvar jogador no banco"}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              ) : (
                <div className={`relative mt-3 overflow-hidden rounded-2xl border border-dashed p-3 text-center transition ${
                  dragOverSlot === RESERVE_DRAG_SLOT
                    ? "border-accent bg-accent/15 shadow-[0_0_24px_rgba(204,255,0,.25)]"
                    : "border-amber-300/30 bg-black/25"
                }`}>
                  <div className="relative mx-auto w-full max-w-xl" style={{ aspectRatio: "1712 / 872" }}>
                    <div
                      aria-hidden="true"
                      className="absolute inset-0 bg-contain bg-center bg-no-repeat opacity-90 drop-shadow-[0_10px_18px_rgba(0,0,0,.5)]"
                      style={{ backgroundImage: "url('/images/cartola/banco-reserva-premium-v1.webp')" }}
                    />
                    <div className="absolute left-1/2 top-[38%] flex aspect-square w-[14%] -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-black/65 text-2xl font-black text-amber-200/80 shadow-[0_0_18px_rgba(251,191,36,.22)]">
                      {open && !isTest ? "+" : <Lock className="h-5 w-5" />}
                    </div>
                    <span className="absolute left-1/2 top-[60%] -translate-x-1/2 whitespace-nowrap rounded-lg border border-amber-200/15 bg-black/90 px-2.5 py-0.5 text-[10px] font-black text-white/75 shadow-sm">
                      Vaga do reserva
                    </span>
                  </div>
                  {open && !isTest ? (
                    <>
                      <p className="relative mt-1 text-[8px] font-bold text-amber-100/55">
                        Arraste um titular elegível para cá ou escolha no mercado
                      </p>
                      <div data-no-drag="true" className="relative mt-2 grid grid-cols-3 gap-2">
                        {(["GOL", "DEF", "ATA"] as const).map((role) => (
                          <button
                            key={role}
                            type="button"
                            onClick={() => openReserveMarket(role)}
                            className="rounded-xl border border-amber-300/35 bg-amber-300/[.06] px-3 py-2.5 text-[9px] font-black uppercase text-amber-100 transition hover:border-amber-200 hover:bg-amber-300/10"
                          >
                            + {RESERVE_ROLE_LABELS[role]}
                          </button>
                        ))}
                      </div>
                    </>
                  ) : (
                    <p className="relative mt-2 rounded-lg border border-white/10 bg-black/25 px-3 py-2 text-[9px] font-bold text-white/45">
                      {isTest
                        ? "O banco não está disponível na rodada de testes."
                        : "Mercado fechado · escolha o reserva quando abrir a próxima Ranked."}
                    </p>
                  )}
                </div>
              )}
            </section>

            {/* V3: SLOT DE CARTA ESPECIAL ATIVA */}
            {!betweenRounds && round && (
              <FantasyActiveCardSlot
                roundId={round.id}
                activeCard={currentActiveCard}
                isMarketOpen={open}
                isRoundLive={liveProjection?.isLive || status === "in_progress"}
                liveStats={liveProjection?.playerStats || []}
                marketPlayers={market}
                lineupPlayers={validSelectedPlayers}
                captainPlayerId={captainId}
                lineupSaved={isSaved}
                onCardActivated={(replacedActiveCard) => {
                  if (!replacedActiveCard) setCurrentInventoryCount((count) => Math.max(0, count - 1));
                }}
                onCardRemoved={() => {
                  setCurrentActiveCard(null);
                  setCurrentInventoryCount((count) => count + 1);
                }}
                onRefresh={() => requestRefresh(0)}
              />
            )}

            {/* Botão de Salvar */}
            {open && (
              <button
                type="button"
                onClick={save}
                disabled={pending || remaining < 0 || isSaved}
                className={`flex w-full items-center justify-center gap-2 rounded-2xl py-4 text-sm font-black uppercase tracking-wider transition-all duration-300 active:scale-[0.99] ${
                  isSaved
                    ? "border border-success/40 bg-success/15 text-success shadow-[0_0_20px_rgba(34,197,94,0.15)] cursor-default"
                    : complete
                    ? "bg-accent text-background shadow-[0_0_25px_rgba(204,255,0,0.25)] hover:brightness-110"
                    : "border border-warning/40 bg-warning text-background shadow-[0_0_20px_rgba(234,179,8,0.2)]"
                } disabled:opacity-80`}
              >
                {pending ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>Salvando...</span>
                  </>
                ) : isSaved ? (
                  <>
                    <CheckCircle2 className="h-5 w-5 text-success" />
                    <span>{betweenRounds ? "Elenco Salvo" : "Escalação Salva"}</span>
                  </>
                ) : betweenRounds ? (
                  "Salvar Elenco para a Próxima Ranked"
                ) : complete ? (
                  "Salvar Escalação"
                ) : (
                  "Salvar Rascunho"
                )}
              </button>
            )}

            {message && (
              <p
                role="status"
                className="rounded-xl border border-border bg-surface p-3 text-center text-xs font-bold text-foreground"
              >
                {message}
              </p>
            )}
          </section>
        )}

        {/* ABA: MERCADO DE JOGADORES */}
        {activeTab === "market" && (
          <aside className="space-y-4 w-full animate-fade-in">
            {/* Barra de Resumo de Orçamento e Acesso Rápido ao Time */}
            <div className="flex items-center justify-between gap-3 rounded-2xl border border-accent/30 bg-gradient-to-r from-accent/15 via-[#06180e] to-surface p-3.5 shadow-md">
              <div className="min-w-0">
                <p className="text-[9px] font-black uppercase tracking-wider text-muted">
                  {betweenRounds ? "Elenco em Montagem" : "Orçamento da Rodada"}
                </p>
                <div className="flex items-baseline gap-2 mt-0.5">
                  <span className={`text-xs font-black ${remaining >= 0 ? "text-foreground" : "text-danger"}`}>
                    {formatFantasyMoney(remaining, settings.currencyName)}{" "}
                    <span className="text-[9px] font-bold text-muted">livres</span>
                  </span>
                  <span className="text-[10px] font-bold text-accent">
                    · {selected.length}/{playersPerTeam} escalados
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setActiveTab("team")}
                className="shrink-0 rounded-xl bg-accent px-3 py-1.5 text-xs font-black uppercase tracking-tight text-background shadow transition-transform active:scale-95"
              >
                Ver Time ({selected.length}/{playersPerTeam}) →
              </button>
            </div>

            {/* Cabeçalho Responsivo do Mercado */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div>
                <h2 className="text-sm font-black uppercase text-foreground">Mercado de Jogadores</h2>
                <p className="text-[10px] text-muted">
                  {isTest
                    ? "Convocados do amistoso · preços fictícios"
                    : open
                    ? "Preços vivos, valorização e histórico"
                    : "Mercado fechado · consulte estatísticas"}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-[10px] font-bold text-muted shrink-0">Ordenar:</span>
                <select
                  value={sort}
                  onChange={(e) => setSort(e.target.value)}
                  className="w-full sm:w-auto rounded-xl border border-border bg-surface px-3 py-1.5 text-xs font-bold text-foreground"
                >
                  <option value="points">Mais pontos</option>
                  <option value="lastRound">Maior pontuação na última rodada</option>
                  <option value="variation">Valorização</option>
                  <option value="form">Melhor forma</option>
                  <option value="costBenefit">Custo-benefício</option>
                  <option value="popularity">Mais escalado</option>
                  <option value="priceLow">Menor preço</option>
                  <option value="priceHigh">Maior preço</option>
                  <option value="name">Nome (A-Z)</option>
                </select>
              </div>
            </div>

            {reserveTargetRole && activeReservePriceLimit !== null && (
              <div className="rounded-xl border border-amber-300/35 bg-amber-300/[.08] px-3 py-2 text-[10px] font-bold leading-relaxed text-amber-100">
                Escolhendo reserva {RESERVE_ROLE_LABELS[reserveTargetRole]}: somente atletas com preço de até <strong>{formatFantasyMoney(activeReservePriceLimit, settings.currencyName)}</strong>. O banco não consome cartoletas na escalação.
              </div>
            )}

            {/* Chips de Filtros de Posição */}
            <div className="no-scrollbar -mx-1 flex items-center gap-1.5 overflow-x-auto px-1 pb-0.5 text-[9px] font-black uppercase tracking-wider">
              <span className="text-[8px] font-bold text-muted shrink-0 mr-0.5">Posição:</span>
              {[
                { id: "ALL", label: "Todas" },
                { id: "GOL", label: "🧤 Rodízio no gol" },
                { id: "DEF", label: roleReframeActive ? "🛡️ Def/Vol (DEF/VOL)" : "🛡️ Zaga (DEF)" },
                { id: "ATA", label: "⚡ Ataque / Ala (ATA/ALA)" },
              ].map((chip) => (
                <button
                  key={chip.id}
                  type="button"
                  onClick={() => setPositionFilter(chip.id as any)}
                  className={`shrink-0 rounded-xl px-2.5 py-1.5 transition-all border ${
                    positionFilter === chip.id
                      ? "border-accent bg-accent text-background font-black shadow-sm"
                      : "border-white/10 bg-surface/70 text-muted hover:text-foreground"
                  }`}
                >
                  {chip.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              aria-pressed={sort === "lastRound"}
              onClick={() => setSort((current) => current === "lastRound" ? "points" : "lastRound")}
              className={`flex w-full items-center justify-between gap-3 rounded-xl border px-3 py-2.5 text-left transition-colors ${
                sort === "lastRound"
                  ? "border-accent bg-accent/15 text-accent"
                  : "border-white/10 bg-surface/60 text-foreground hover:border-accent/35"
              }`}
            >
              <span>
                <span className="block text-[10px] font-black uppercase tracking-wider">🏆 Melhores da última rodada</span>
                <span className="mt-0.5 block text-[9px] font-semibold text-muted">
                  Combine com ATA/ALA, DEF/VOL ou GOL acima
                </span>
              </span>
              <span className={`shrink-0 rounded-full px-2 py-1 text-[8px] font-black uppercase ${
                sort === "lastRound" ? "bg-accent text-background" : "bg-white/10 text-muted"
              }`}>
                {sort === "lastRound" ? "Ativo" : "Ver ranking"}
              </span>
            </button>

            {/* Aviso de priorização da posição selecionada */}
            {positionFilter !== "ALL" && (
              <div className="flex items-center justify-between gap-2 rounded-xl border border-accent/30 bg-accent/10 px-3 py-1.5 text-[10px] text-accent">
                <span className="font-bold">
                  {positionFilter === "GOL" ? (
                    <>✨ <strong>Todos os atletas disponíveis</strong> · melhores no gol primeiro</>
                  ) : (
                    <>✨ Somente atletas de <strong>{
                      positionFilter === "DEF" ? (roleReframeActive ? "Defesa / Volância (DEF/VOL)" : "Defesa (DEF)") :
                      "Ataque / Ala (ATA/ALA)"
                    }</strong></>
                  )}
                </span>
                <button
                  type="button"
                  onClick={() => setPositionFilter("ALL")}
                  className="font-black text-[9px] uppercase tracking-wider text-muted hover:text-white underline"
                >
                  Limpar
                </button>
              </div>
            )}

            {hasCurrentCallup && (
              <div
                className="grid grid-cols-2 rounded-xl border border-accent/25 bg-black/25 p-1 text-[10px] font-black uppercase tracking-wider"
                aria-label="Origem dos atletas do mercado"
              >
                <button
                  type="button"
                  aria-pressed={calledUpOnly}
                  onClick={() => setCalledUpOnly(true)}
                  className={`rounded-lg px-3 py-2 transition-colors ${
                    calledUpOnly ? "bg-accent text-background shadow-sm" : "text-muted hover:text-foreground"
                  }`}
                >
                  ✅ Convocados
                </button>
                <button
                  type="button"
                  aria-pressed={!calledUpOnly}
                  onClick={() => setCalledUpOnly(false)}
                  className={`rounded-lg px-3 py-2 transition-colors ${
                    !calledUpOnly ? "bg-accent text-background shadow-sm" : "text-muted hover:text-foreground"
                  }`}
                >
                  Todos
                </button>
              </div>
            )}

            {/* Chips de Filtros Rápidos */}
            <div className="no-scrollbar -mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1 text-[9px] font-black uppercase tracking-wider">
              {[
                { id: "ALL", label: "Todos os Status" },
                { id: "TREND_UP", label: "🔥 Em Alta" },
                { id: "TREND_DOWN", label: "📉 Em Baixa" },
                { id: "HIGH_VALUE", label: "💎 Custo-Benefício" },
                { id: "REVELATION", label: "🚀 Revelação" },
                { id: "BUDGET", label: "💰 Baratos" },
                { id: "PREMIUM", label: "💸 Premium" },
              ].map((chip) => (
                <button
                  key={chip.id}
                  type="button"
                  onClick={() => setFilterTag(chip.id)}
                  className={`shrink-0 rounded-xl px-2.5 py-1.5 transition-colors border ${
                    filterTag === chip.id
                      ? "border-accent bg-accent text-background font-black shadow-sm"
                      : "border-white/10 bg-surface/60 text-muted hover:text-foreground"
                  }`}
                >
                  {chip.label}
                </button>
              ))}
            </div>

            {/* Campo de Busca */}
            <label className="flex items-center gap-2 rounded-xl border border-border bg-surface px-3">
              <Search className="h-4 w-4 text-muted shrink-0" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Buscar por nome do atleta..."
                className="h-11 w-full bg-transparent text-xs font-bold text-foreground outline-none placeholder:text-muted/60"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery("")}
                  className="text-muted hover:text-foreground text-xs p-1"
                  aria-label="Limpar busca"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </label>

            {/* Lista de Atletas do Mercado */}
            <div className="space-y-2.5 w-full">
              {filtered.map((player) => {
                const bought = selected.includes(player.id);
                const isReserveSelection = Boolean(reserveTargetRole);
                const purchasePrice = marketPlayerPurchasePrice(player, bought);
                const hasBargainDiscount = !isReserveSelection && purchasePrice < player.price;
                const simulatedRemaining = isReserveSelection
                  ? remaining
                  : bought ? remaining + purchasePrice : remaining - purchasePrice;
                const backgroundImage = cosmeticImage(player.cosmetics?.backgroundAssetKey);
                const goalkeeperView = positionFilter === "GOL";
                const lastRoundGoalkeeperView = goalkeeperView && sort === "lastRound";
                const displayedPoints = goalkeeperView
                  ? lastRoundGoalkeeperView ? player.roundGoalkeeperPoints : player.goalkeeperPoints
                  : sort === "lastRound" ? player.roundPoints : player.totalPoints;
                const displayedGoalkeeperGames = lastRoundGoalkeeperView
                  ? player.roundGoalkeeperGames
                  : player.goalkeeperGames;
                const displayedGoalkeeperGoals = lastRoundGoalkeeperView
                  ? player.roundGoalkeeperGoals
                  : player.goalkeeperGoals;
                const displayedGoalkeeperAssists = lastRoundGoalkeeperView
                  ? player.roundGoalkeeperAssists
                  : player.goalkeeperAssists;
                const displayedGoalkeeperConceded = lastRoundGoalkeeperView
                  ? player.roundGoalkeeperGoalsConceded
                  : player.goalsConceded;
                const displayedGoalkeeperCleanSheets = lastRoundGoalkeeperView
                  ? player.roundGoalkeeperCleanSheets
                  : player.cleanSheets;
                const playerRoundTeam = roundTeamByPlayerId.get(player.id) || null;

                return (
                  <div
                    key={player.id}
                    className={`relative flex flex-col gap-2 overflow-hidden rounded-2xl border p-3 text-left transition ${
                      bought
                        ? "border-accent/60 bg-accent/10 shadow-[0_0_15px_rgba(204,255,0,0.06)]"
                        : "border-border bg-surface hover:border-accent/30"
                    }`}
                  >
                    {backgroundImage && (
                      <div
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-0 bg-cover bg-center opacity-70"
                        style={{
                          backgroundImage: `linear-gradient(rgba(3, 15, 8, .22), rgba(3, 15, 8, .72)), url(${backgroundImage})`,
                        }}
                      />
                    )}
                    <div className="relative flex items-center gap-3">
                      <div className="group flex min-w-0 flex-1 items-center gap-3 text-left">
                        <span className="relative shrink-0">
                          <PlayerAvatar
                            name={player.name}
                            playerId={player.id}
                            avatarUrl={player.avatarUrl}
                            frameKey={player.cosmetics?.frameKey}
                            auraKey={player.cosmetics?.auraKey}
                            className="h-12 w-12 rounded-full border border-border bg-background text-xs font-black text-accent group-hover:border-accent transition-colors"
                          />
                          <span className="absolute -bottom-1 -right-1 text-[10px]">{player.trendIcon}</span>
                        </span>

                        {/* Dados Centrais */}
                        <button
                          type="button"
                          onClick={() => setSelectedDrawerPlayer(player)}
                          className="min-w-0 flex-1 text-left"
                          title="Ver perfil completo do Cartola"
                        >
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <p className="truncate text-xs font-black text-foreground hover:text-accent transition-colors">
                            {player.name}
                          </p>
                          {/* Badge de Posição */}
                          {goalkeeperView ? (
                            <span className="rounded border border-emerald-400/30 bg-emerald-400/15 px-1.5 py-0.2 text-[8px] font-black uppercase text-emerald-200">
                              GOL
                            </span>
                          ) : player.profile === "defensive" ? (
                            <span className="rounded bg-blue-500/20 px-1.5 py-0.2 text-[8px] font-black uppercase text-blue-300 border border-blue-500/30">
                              {roleReframeActive ? "DEF/VOL" : "DEF"}
                            </span>
                          ) : (
                            <span className="rounded bg-danger/20 px-1.5 py-0.2 text-[8px] font-black uppercase text-danger border border-danger/30">
                              ATA/ALA
                            </span>
                          )}
                          {!goalkeeperView && (
                            <span className="text-[8px] font-bold text-muted ml-auto">
                              {player.formIcon} {player.formLabel}
                            </span>
                          )}
                          {player.price <= recoveryPriceLimit && (
                            <span className="rounded bg-accent/15 px-1.5 py-0.5 text-[7px] font-black uppercase text-accent border border-accent/25">
                              Aposta de recuperação
                            </span>
                          )}
                          {player.demandPremiumPercent > 0 && (
                            <span className="rounded border border-warning/35 bg-warning/10 px-1.5 py-0.5 text-[7px] font-black uppercase text-warning">
                              🔥 Alta procura +{player.demandPremiumPercent}%
                            </span>
                          )}
                        </div>

                        {/* Tags Compactas */}
                        {!goalkeeperView && player.compactTags.length > 0 && (
                          <div className="mt-1 flex flex-wrap gap-1">
                            {player.compactTags.map((t) => (
                              <span
                                key={t.type}
                                className="rounded bg-black/40 px-1.5 py-0.2 text-[7px] font-black uppercase text-accent border border-accent/20"
                              >
                                {t.icon} {t.label}
                              </span>
                            ))}
                          </div>
                        )}

                        <div className="mt-1.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 rounded-lg border border-emerald-400/15 bg-emerald-400/[0.06] px-2 py-1 text-[8px] font-semibold text-emerald-100/85">
                          <span className="font-black text-emerald-300">
                            🧤 {lastRoundGoalkeeperView ? "Última rodada no gol:" : "No gol:"}
                          </span>
                          {displayedGoalkeeperGames > 0 ? (
                            <>
                              <span><strong className="text-foreground">{displayedGoalkeeperGames}</strong> {displayedGoalkeeperGames === 1 ? "partida" : "partidas"}</span>
                              <span className="text-emerald-200/45">·</span>
                              <span><strong className="text-foreground">{displayedGoalkeeperConceded}</strong> {displayedGoalkeeperConceded === 1 ? "gol tomado" : "gols tomados"}</span>
                              {displayedGoalkeeperGoals > 0 && <><span className="text-emerald-200/45">·</span><span><strong className="text-foreground">{displayedGoalkeeperGoals}</strong> {displayedGoalkeeperGoals === 1 ? "gol" : "gols"}</span></>}
                              {displayedGoalkeeperAssists > 0 && <><span className="text-emerald-200/45">·</span><span><strong className="text-foreground">{displayedGoalkeeperAssists}</strong> {displayedGoalkeeperAssists === 1 ? "assistência" : "assistências"}</span></>}
                              {displayedGoalkeeperCleanSheets > 0 && <><span className="text-emerald-200/45">·</span><span><strong className="text-foreground">{displayedGoalkeeperCleanSheets}</strong> sem sofrer</span></>}
                              <span className="text-emerald-200/45">·</span>
                              <span>média <strong className="text-accent">{(displayedGoalkeeperConceded / displayedGoalkeeperGames).toFixed(2)}</strong>/jogo</span>
                            </>
                          ) : (
                            <span className="text-muted">{lastRoundGoalkeeperView ? "não atuou no gol nesta rodada" : "sem partidas no rodízio"}</span>
                          )}
                        </div>

                        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[9px]">
                          {hasBargainDiscount && (
                            <span className="font-bold text-muted line-through">
                              {formatFantasyMoney(player.price, settings.currencyName)}
                            </span>
                          )}
                          <span className="font-black text-accent">
                            {formatFantasyMoney(purchasePrice, settings.currencyName)}
                          </span>
                          {isReserveSelection && (
                            <span className="rounded bg-amber-300/15 px-1.5 py-0.5 font-black text-amber-200">
                              Não consome saldo
                            </span>
                          )}
                          {hasBargainDiscount && (
                            <span className="rounded bg-accent/15 px-1.5 py-0.5 font-black text-accent">
                              Barganha -{bargainDiscountPercent}%
                            </span>
                          )}
                          <span
                            className={`font-black ${
                              player.variation >= 0 ? "text-success" : "text-danger"
                            }`}
                          >
                            {player.variation > 0 ? "+" : ""}
                            {(player.variation * 100).toFixed(1)}%
                            {player.priceChange !== 0 && (
                              <span className="ml-0.5 font-bold opacity-90">
                                ({player.priceChange > 0 ? "+" : ""}
                                {formatFantasyMoney(player.priceChange, settings.currencyName)})
                              </span>
                            )}
                          </span>
                          {(goalkeeperView ? player.roundGoalkeeperPoints : player.roundPoints) !== 0 && (
                            <span className="text-muted font-semibold">
                              · Última: <span className="font-bold text-foreground">{(goalkeeperView ? player.roundGoalkeeperPoints : player.roundPoints).toFixed(1)} pts</span>
                            </span>
                          )}
                          {player.popularityPercent > 0 && (
                            <span className="text-muted font-semibold">
                              · {player.popularityPercent}% escalado
                            </span>
                          )}
                        </div>
                        </button>
                      </div>

                      {/* Pontos & Ação */}
                      <div className="flex shrink-0 flex-col items-end text-right">
                        {playerRoundTeam && (
                          <button
                            type="button"
                            onClick={() => setSelectedRoundTeamId(playerRoundTeam.id)}
                            className="mb-1.5 flex h-9 w-9 items-center justify-center rounded-xl border border-accent/35 bg-black/30 transition hover:border-accent hover:bg-accent/10 active:scale-90"
                            title={`Ver escalação do ${playerRoundTeam.name}`}
                            aria-label={`Ver escalação do ${playerRoundTeam.name}`}
                          >
                            <TeamReferenceBadge position={playerRoundTeam.position} color={playerRoundTeam.color} className="h-8 w-8 rounded-lg text-base" />
                          </button>
                        )}
                        <p className="text-sm font-black text-foreground">
                          {displayedPoints.toFixed(1)}
                        </p>
                        <p className="text-[8px] uppercase text-muted">
                          {goalkeeperView
                            ? sort === "lastRound" ? "últ. rodada no gol" : "pontos no gol"
                            : sort === "lastRound" ? "últ. rodada" : "pontos"}
                        </p>

                        {open && (
                          <button
                            type="button"
                            onClick={() => togglePlayer(player)}
                            disabled={Boolean(bargainPurchasePending) || (!isReserveSelection && !bought && purchasePrice > remaining)}
                            className={`mt-1.5 rounded-xl px-3 py-1 text-[9px] font-black uppercase transition-transform active:scale-90 ${
                              bargainPurchasePending
                                ? "bg-white/5 text-muted cursor-wait opacity-60"
                                : bought
                                ? "bg-danger/20 text-danger border border-danger/30 hover:bg-danger/30"
                                : !isReserveSelection && purchasePrice > remaining
                                ? "bg-white/5 text-muted cursor-not-allowed opacity-50"
                                : "bg-accent text-background hover:brightness-110 shadow-sm"
                            }`}
                          >
                            {bargainPurchasePending === player.id ? "Aplicando..." : bought ? "Vender" : isReserveSelection ? "Escolher" : "Comprar"}
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Informação de Saldo Simulado */}
                    {open && (
                      <div className="relative flex flex-wrap sm:flex-nowrap items-center justify-between gap-1 border-t border-white/5 pt-1.5 text-[9px] text-muted min-w-0">
                        <span className="truncate">
                          {bought
                            ? `Saldo após venda: ${formatFantasyMoney(simulatedRemaining, settings.currencyName)}`
                            : isReserveSelection
                              ? `Saldo mantido: ${formatFantasyMoney(simulatedRemaining, settings.currencyName)}`
                              : `Saldo após compra: ${formatFantasyMoney(simulatedRemaining, settings.currencyName)}`}
                        </span>
                        <span className="shrink-0 font-bold text-accent">Toque no atleta para ver a ficha</span>
                      </div>
                    )}
                  </div>
                );
              })}
              {filtered.length === 0 && (
                <div className="rounded-2xl border border-dashed border-white/15 bg-surface/40 p-5 text-center">
                  <p className="text-xs font-black text-foreground">Nenhum atleta elegível</p>
                  <p className="mt-1 text-[10px] leading-relaxed text-muted">
                    {reserveTargetRole && activeReservePriceLimit !== null
                      ? `Não há jogador desta posição custando até ${formatFantasyMoney(activeReservePriceLimit, settings.currencyName)} com os filtros atuais.`
                      : "Ajuste a busca ou os filtros do mercado."}
                  </p>
                </div>
              )}
            </div>
          </aside>
        )}
      </div>

      {/* DRAWER INTERATIVO DE DETALHES DO JOGADOR */}
      {selectedDrawerPlayer && (
        <FantasyPlayerDrawer
          player={selectedDrawerPlayer}
          settings={settings}
          isOpen={Boolean(selectedDrawerPlayer)}
          onClose={() => setSelectedDrawerPlayer(null)}
          isBought={Boolean(selectedDrawerPlayer && selected.includes(selectedDrawerPlayer.id))}
          isMarketOpen={open}
          isRoundLive={Boolean(liveProjection?.isLive || status === "in_progress")}
          liveRevision={liveProjection?.calculatedAt}
          onToggleBuy={(p) => togglePlayer(p)}
        />
      )}

      {/* MODAL DE ESCALAÇÕES REVELADAS */}
      {showRevealedLineups && (
        <FantasyRevealedLineupsModal
          roundId={revealedRound?.id || round?.id}
          roundNumber={revealedRound?.number || round?.number}
          isOpen={showRevealedLineups}
          onClose={() => {
            setShowRevealedLineups(false);
            setRevealedRound(null);
          }}
        />
      )}

      {/* V3: MODAL DE INVENTÁRIO */}
      {showInventoryModal && (
        <FantasyInventoryModal
          isOpen={showInventoryModal}
          onClose={() => setShowInventoryModal(false)}
          roundId={round?.id}
          isMarketOpen={open}
          marketPlayers={market}
          lineupPlayers={validSelectedPlayers}
          captainPlayerId={captainId}
          lineupSaved={isSaved}
          activeCard={currentActiveCard}
          onCardActivated={() => {
            if (!currentActiveCard) setCurrentInventoryCount((count) => Math.max(0, count - 1));
            requestRefresh(0);
          }}
        />
      )}

      {/* MODAL DE TUTORIAL & MODAL DE SISTEMA DE PONTUAÇÃO */}
      {showTutorial && <FantasyTutorialModal isOpen={showTutorial} onClose={() => setShowTutorial(false)} scoringVersion={guideScoringVersion} playersPerTeam={playersPerTeam} />}
      {showScoringModal && <FantasyScoringModal isOpen={showScoringModal} onClose={() => setShowScoringModal(false)} settings={scoringGuideSettings} playersPerTeam={playersPerTeam} />}

      {mounted &&
        selectedRoundTeam &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            className="mobile-dialog-backdrop z-[99999] bg-black/85 px-4 backdrop-blur-md animate-fade-in"
            onClick={() => setSelectedRoundTeamId(null)}
            role="dialog"
            aria-modal="true"
            aria-label={`Escalação do ${selectedRoundTeam.name}`}
          >
            <div
              className="relative my-auto w-full max-w-sm overflow-hidden rounded-3xl border border-accent/45 bg-[#07150d] p-4 shadow-[0_24px_80px_rgba(0,0,0,.9)] animate-fade-in-up"
              onClick={(event) => event.stopPropagation()}
            >
              <div className="mb-3 flex items-center gap-3 pr-10">
                <TeamReferenceBadge position={selectedRoundTeam.position} color={selectedRoundTeam.color} className="h-14 w-14 text-3xl" />
                <TeamCrest
                  name={selectedRoundTeam.name}
                  crestUrl={selectedRoundTeam.crest_url}
                  color={selectedRoundTeam.color}
                  className="h-10 w-10"
                />
                <div className="min-w-0">
                  <p className="text-[9px] font-black uppercase tracking-[.16em] text-accent">Time da rodada</p>
                  <h3 className="truncate text-xs font-bold text-muted">{selectedRoundTeam.name}</h3>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedRoundTeamId(null)}
                className="absolute right-4 top-4 flex h-8 w-8 items-center justify-center rounded-full bg-white/10 text-white transition hover:bg-white/20"
                aria-label="Fechar escalação do time"
              >
                <X className="h-4 w-4" />
              </button>
              <TeamMiniPitch team={selectedRoundTeam} index={0} showPositionDetails />
            </div>
          </div>,
          document.body,
        )}

      {/* MODAL DE ANÚNCIO DA REVOLUÇÃO TÁTICA (RODADA 02) */}
      <FantasyTacticalAnnouncementModal scoringVersion={guideScoringVersion} playersPerTeam={playersPerTeam} />

      {/* POPUP BÁSICO DE AJUDA DO DESAFIO */}
      {mounted &&
        infoModal &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            className="mobile-dialog-backdrop z-[99999] bg-black/90 backdrop-blur-md animate-fade-in"
            onClick={() => setInfoModal(null)}
            role="dialog"
            aria-modal="true"
            aria-label={infoModal.title}
          >
            <div
              className="relative flex w-full max-w-sm flex-col overflow-hidden rounded-3xl border border-accent/40 bg-[#07150d] p-6 shadow-[0_0_60px_rgba(0,0,0,0.95)] animate-fade-in-up my-auto"
              onClick={(e) => e.stopPropagation()}
            >
              <button
                onClick={() => setInfoModal(null)}
                className="absolute right-4 top-4 flex h-8 w-8 items-center justify-center rounded-full bg-white/10 text-white hover:bg-white/20 transition-colors"
                aria-label="Fechar"
              >
                <X className="h-4 w-4" />
              </button>

              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-accent/15 text-accent">
                  <HelpCircle className="h-5 w-5" />
                </div>
                <h3 className="font-athletic text-base font-black uppercase italic tracking-wide text-foreground pr-6 leading-tight">
                  {infoModal.title}
                </h3>
              </div>

              <p className="mt-3.5 whitespace-pre-line text-xs leading-relaxed text-muted">
                {infoModal.description}
              </p>

              <button
                onClick={() => setInfoModal(null)}
                className="mt-5 w-full rounded-xl bg-accent py-3 text-xs font-black uppercase tracking-wider text-background shadow-[0_0_20px_rgba(204,255,0,0.2)] transition-transform active:scale-95"
              >
                Entendido
              </button>
            </div>
          </div>,
          document.body
        )}

      {/* PREVIEW FLUTUANTE DE ARRASTAR NO CELULAR */}
      {touchDragPosition &&
        draggedSlot !== null &&
        draggedPreviewPlayer &&
        mounted &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            className="pointer-events-none fixed z-[99999] flex -translate-x-1/2 -translate-y-1/2 flex-col items-center opacity-95 scale-110 drop-shadow-[0_20px_40px_rgba(0,0,0,0.95)]"
            style={{ left: touchDragPosition.x, top: touchDragPosition.y }}
          >
            <PlayerAvatar
              name={draggedPreviewPlayer.name}
              avatarUrl={draggedPreviewPlayer.avatarUrl}
              clickable={false}
              className={`h-16 w-16 rounded-full border-4 ring-4 shadow-2xl bg-background ${
                draggedSlot === RESERVE_DRAG_SLOT
                  ? "border-amber-300 ring-amber-300/40"
                  : "border-accent ring-accent/40"
              }`}
            />
            <span className={`mt-1 max-w-32 truncate rounded-lg bg-black/95 px-2.5 py-0.5 text-center text-[10px] font-black shadow-lg ${
              draggedSlot === RESERVE_DRAG_SLOT
                ? "border border-amber-300/40 text-amber-200"
                : "border border-accent/40 text-accent"
            }`}>
              {draggedPreviewPlayer.name}
            </span>
          </div>,
          document.body
        )}
    </div>
  );
}

function Metric({
  label,
  value,
  accent = false,
}: {
  label: string;
  value: string;
  accent?: boolean;
}) {
  return (
    <div className="min-w-0 px-2.5 first:pl-0 last:pr-0 sm:px-4">
      <p className="truncate text-[8px] font-bold uppercase tracking-[.12em] text-muted">{label}</p>
      <p className={`mt-1 truncate font-athletic text-[15px] font-black leading-none ${accent ? "text-accent" : "text-foreground"}`}>
        {value}
      </p>
    </div>
  );
}

function formatCountdown(value: number) {
  const seconds = Math.max(0, Math.floor(value / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = seconds % 60;
  return `${String(hours).padStart(2, "0")}h ${String(minutes).padStart(2, "0")}m ${String(rest).padStart(2, "0")}s`;
}

function MarketCountdown({ scheduledAt }: { scheduledAt: number }) {
  const [remaining, setRemaining] = useState(() => scheduledAt - Date.now());

  useEffect(() => {
    const update = () => setRemaining(scheduledAt - Date.now());
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [scheduledAt]);

  return remaining > 0
    ? <>Mercado fecha em {formatCountdown(remaining)}</>
    : <>Fechando mercado · Início da rodada iminente</>;
}
