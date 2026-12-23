"use client";

import { useState, useEffect, useRef, useMemo, memo, useCallback, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import dynamic from "next/dynamic";
import {
  registerGoal,
  changeMatchGoalkeeper,
  correctFinishedGoalkeeper,
  finishMatch,
  deleteEvent,
  addFinishedGoalEvent,
  correctFinishedGoal,
  correctFinishedGoalEvent,
  type MatchAdminAuditEntry,
  updateMatchTimer,
  resetMatchTimer,
  addMatchExtraTime,
  notifyMatchTimerThreshold,
  undoLastMatchSubstitution,
} from "@/lib/actions/matches";
import {
  ArrowLeft,
  Plus,
  Clock,
  Trophy,
  Trash2,
  Play,
  Pause,
  RotateCcw,
  Football,
  Target,
  X,
  ArrowLeftRight,
  PencilLine,
  History,
} from "@/components/icons";
import Link from "next/link";
import { supabase } from "@/lib/supabase";
import { PlayerAvatar } from "./PlayerAvatar";
import { MatchSubstitutionManager } from "./MatchSubstitutionManager";
import {
  getMatchTimerElapsedSeconds,
  getOfficialElapsedSeconds,
  shouldOfferMatchFinishAfterGoal,
  transitionMatchTimer,
} from "@/lib/match-rules";
import { TeamCrest } from "./TeamCrest";
import { TeamReferenceBadge } from "./TeamReferenceBadge";
import { useDialogViewport } from "@/lib/useDialogViewport";
import { formatGoalTime } from "@/lib/goal-time";
import { cosmeticBackgroundPosition, cosmeticImage } from "@/lib/fantasy/cosmetics";
import {
  createLiveGoalOutboxItem,
  enqueueLiveGoal,
  getLiveGoalOutboxScoreDelta,
  liveGoalOutboxItemToOptimisticEvent,
  loadLiveGoalOutbox,
  reconcileLiveGoalOutbox,
  removeLiveGoalOutboxItem,
  saveLiveGoalOutbox,
  updateLiveGoalOutboxItem,
  type LiveGoalOutboxItem,
} from "@/lib/live-goal-outbox";

const QuickNextMatchModal = dynamic(() => import("./QuickNextMatchModal").then((module) => module.QuickNextMatchModal));

function reportMatchAction(name: "register_goal" | "finish_match" | "change_goalkeeper", startedAt: number, success: boolean) {
  if (typeof navigator === "undefined" || !navigator.sendBeacon) return;
  const payload = JSON.stringify({
    kind: "client_action",
    name,
    value: Math.round(performance.now() - startedAt),
    path: window.location.pathname,
    metadata: { success },
  });
  navigator.sendBeacon("/api/internal/observability", new Blob([payload], { type: "application/json" }));
}

// ============================================
// MatchTimer: Isolado com memo para evitar re-render global da tela a cada segundo
// ============================================
type MatchTimerProps = {
  initialSeconds: number;
  timerState: { startedAt: string | null; accumulated: number };
  canManage: boolean;
  timerSaving: boolean;
  onToggle: () => void;
  onReset: () => void;
  onAddExtraTime: (seconds: number) => void;
  onThreshold: (threshold: "one_minute" | "thirty_seconds" | "finished") => Promise<boolean>;
};

const MatchTimer = memo(function MatchTimer({
  initialSeconds,
  timerState,
  canManage,
  timerSaving,
  onToggle,
  onReset,
  onAddExtraTime,
  onThreshold,
}: MatchTimerProps) {
  const [secondsLeft, setSecondsLeft] = useState(() =>
    Math.max(0, initialSeconds - getMatchTimerElapsedSeconds(timerState))
  );
  const isRunning = !!timerState.startedAt;
  const notifiedThresholds = useRef({ oneMinute: false, thirtySeconds: false, finished: false });
  const notifyingThresholds = useRef({ oneMinute: false, thirtySeconds: false, finished: false });

  useEffect(() => {
    const updateTimer = () => {
      setSecondsLeft(Math.max(0, initialSeconds - getMatchTimerElapsedSeconds(timerState)));
    };

    updateTimer();

    if (timerState.startedAt) {
      const interval = setInterval(updateTimer, 1000);
      return () => clearInterval(interval);
    }
  }, [timerState, initialSeconds]);

  useEffect(() => {
    if (secondsLeft > 60) {
      notifiedThresholds.current = { oneMinute: false, thirtySeconds: false, finished: false };
      return;
    }
    if (!isRunning) return;

    // O aviso de um minuto é local quando a tela está aberta; o QStash cobre
    // o mesmo marco quando o PWA está suspenso ou com o celular bloqueado.
    if (!notifiedThresholds.current.oneMinute && !notifyingThresholds.current.oneMinute) {
      notifyingThresholds.current.oneMinute = true;
      void onThreshold("one_minute").then((handled) => {
        if (handled) notifiedThresholds.current.oneMinute = true;
        notifyingThresholds.current.oneMinute = false;
      });
    }
    if (!notifiedThresholds.current.thirtySeconds && !notifyingThresholds.current.thirtySeconds) {
      notifyingThresholds.current.thirtySeconds = true;
      if (typeof navigator !== "undefined" && "vibrate" in navigator) navigator.vibrate?.([80, 60, 80]);
      void onThreshold("thirty_seconds").then((handled) => {
        if (handled) notifiedThresholds.current.thirtySeconds = true;
        notifyingThresholds.current.thirtySeconds = false;
      });
    }
    if (secondsLeft === 0 && !notifiedThresholds.current.finished && !notifyingThresholds.current.finished) {
      notifyingThresholds.current.finished = true;
      if (typeof navigator !== "undefined" && "vibrate" in navigator) navigator.vibrate?.([180, 90, 180, 90, 260]);
      void onThreshold("finished").then((handled) => {
        if (handled) notifiedThresholds.current.finished = true;
        notifyingThresholds.current.finished = false;
      });
    }
  }, [isRunning, onThreshold, secondsLeft]);

  const formatTime = (totalSeconds: number) => {
    const m = Math.floor(totalSeconds / 60);
    const s = totalSeconds % 60;
    return `${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}`;
  };

  return (
    <div className="flex flex-col items-center mb-6 w-full">
      {secondsLeft <= 60 && secondsLeft > 0 && (
        <div className="mb-1 flex items-center gap-1.5 text-[9px] font-black uppercase tracking-[0.22em] text-danger animate-pulse">
          <span className="h-1.5 w-1.5 rounded-full bg-danger shadow-[0_0_8px_var(--danger)]" />
          Último minuto
        </div>
      )}
      {secondsLeft === 0 && (
        <div className="mb-1 flex items-center gap-1.5 text-[10px] font-black uppercase tracking-[0.22em] text-danger animate-pulse">
          <span className="h-1.5 w-1.5 rounded-full bg-danger shadow-[0_0_8px_var(--danger)]" />
          Fim de jogo!!
        </div>
      )}
      <div className="text-4xl font-black font-mono tracking-wider text-foreground">
        {formatTime(secondsLeft)}
      </div>
      {canManage ? (
        <div className="flex flex-col items-center gap-2 mt-3">
          <div className="flex items-center gap-3">
            <button
              onClick={onToggle}
              disabled={timerSaving}
              className="w-10 h-10 rounded-full bg-surface hover:bg-surface-hover border border-border flex items-center justify-center text-foreground transition-all active:scale-95 disabled:opacity-60"
              aria-label={isRunning ? "Pausar cronômetro" : "Iniciar cronômetro"}
            >
              {isRunning ? <Pause className="w-4 h-4 text-warning" /> : <Play className="w-4 h-4 text-accent" />}
            </button>
            <button
              onClick={onReset}
              disabled={timerSaving}
              className="w-10 h-10 rounded-full bg-surface hover:bg-surface-hover border border-border flex items-center justify-center text-foreground transition-all active:scale-95 disabled:opacity-60"
              aria-label="Zerar cronômetro"
            >
              <RotateCcw className="w-4 h-4 text-muted" />
            </button>
          </div>

          {/* Botões de Acréscimo com Proteção Anti-Toque Acidental (Segure para confirmar) */}
          <div className="flex flex-col items-center gap-1.5 mt-2">
            <div className="flex items-center gap-1.5">
              <span className="text-[9px] font-black uppercase tracking-wider text-muted mr-1">
                Acréscimos:
              </span>
              <HoldExtraTimeButton
                label="+1'"
                seconds={60}
                disabled={timerSaving}
                onConfirm={onAddExtraTime}
              />
              <HoldExtraTimeButton
                label="+2'"
                seconds={120}
                disabled={timerSaving}
                onConfirm={onAddExtraTime}
              />
              <HoldExtraTimeButton
                label="+3'"
                seconds={180}
                disabled={timerSaving}
                onConfirm={onAddExtraTime}
              />
            </div>
            <span className="text-[8px] font-bold uppercase tracking-wider text-muted/60">
              Segure para adicionar tempo
            </span>
          </div>
        </div>
      ) : (
        <p className="mt-2 text-[10px] font-bold uppercase tracking-wider text-muted">
          Acompanhamento ao vivo
        </p>
      )}
      <div className="w-full h-px bg-border my-4" />
    </div>
  );
});

// ============================================
// HoldExtraTimeButton: Proteção Anti-Acidente (Long-press)
// ============================================
function HoldExtraTimeButton({
  label,
  seconds,
  disabled,
  onConfirm,
}: {
  label: string;
  seconds: number;
  disabled: boolean;
  onConfirm: (sec: number) => void;
}) {
  const [progress, setProgress] = useState(0);
  const [isPressing, setIsPressing] = useState(false);
  const [confirmedFlash, setConfirmedFlash] = useState(false);
  const pressTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const startTimeRef = useRef<number>(0);
  const HOLD_DURATION_MS = 550;

  const cancelPress = useCallback(() => {
    setIsPressing(false);
    setProgress(0);
    if (pressTimer.current) {
      clearInterval(pressTimer.current);
      pressTimer.current = null;
    }
  }, []);

  const startPress = useCallback(
    (e: React.SyntheticEvent) => {
      if (disabled) return;
      setIsPressing(true);
      setProgress(0);
      startTimeRef.current = Date.now();

      if (pressTimer.current) clearInterval(pressTimer.current);

      pressTimer.current = setInterval(() => {
        const elapsed = Date.now() - startTimeRef.current;
        const currentProgress = Math.min(100, Math.round((elapsed / HOLD_DURATION_MS) * 100));
        setProgress(currentProgress);

        if (elapsed >= HOLD_DURATION_MS) {
          if (pressTimer.current) {
            clearInterval(pressTimer.current);
            pressTimer.current = null;
          }
          setIsPressing(false);
          setProgress(0);
          setConfirmedFlash(true);
          setTimeout(() => setConfirmedFlash(false), 800);

          try {
            if (typeof window !== "undefined" && "vibrate" in navigator) {
              navigator.vibrate(40);
            }
          } catch {
            // Ignore vibration errors
          }

          onConfirm(seconds);
        }
      }, 20);
    },
    [disabled, onConfirm, seconds]
  );

  return (
    <button
      type="button"
      disabled={disabled}
      onMouseDown={startPress}
      onMouseUp={cancelPress}
      onMouseLeave={cancelPress}
      onTouchStart={startPress}
      onTouchEnd={cancelPress}
      onTouchCancel={cancelPress}
      className={`relative overflow-hidden rounded-xl border px-3 py-1.5 text-xs font-black select-none transition-all active:scale-95 disabled:opacity-50 ${
        confirmedFlash
          ? "border-emerald-400 bg-emerald-500 text-black shadow-[0_0_15px_rgba(34,197,94,0.5)]"
          : isPressing
          ? "border-accent bg-accent/20 text-accent scale-105"
          : "border-accent/40 bg-accent/10 text-accent hover:bg-accent/20"
      }`}
      title={`Segure para adicionar ${label} de acréscimo`}
    >
      {/* Barra de progresso de preenchimento ao segurar */}
      {isPressing && (
        <span
          className="absolute inset-0 bg-accent/40 transition-all ease-linear"
          style={{ width: `${progress}%` }}
        />
      )}
      <span className="relative z-10">{confirmedFlash ? "Adicionado!" : label}</span>
    </button>
  );
}
type MatchLiveBoardProps = {
  match: any;
  matchDuration: number;
  /** Zero significa partida sem limite de gols. */
  goalsToFinish: number;
  canManage: boolean;
  auditLog?: MatchAdminAuditEntry[];
  isTournament?: boolean;
};

type GoalPickerPlayerOptionProps = {
  entry: any;
  cosmetics?: Record<string, { bannerAssetKey?: string | null; frameKey?: string | null; auraKey?: string | null }>;
  isGoalkeeper?: boolean;
  onClick: () => void;
  disabled?: boolean;
  icon: ReactNode;
  tone?: "accent" | "danger";
};

function GoalPickerPlayerOption({ entry, cosmetics, isGoalkeeper = false, onClick, disabled, icon, tone = "accent" }: GoalPickerPlayerOptionProps) {
  const cosmetic = cosmetics?.[entry.player_id];
  const bannerImage = cosmeticImage(cosmetic?.bannerAssetKey);
  const border = tone === "danger" ? "border-danger/30 hover:border-danger/60" : "border-border hover:border-accent/40";

  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={`relative flex w-full items-center gap-3 overflow-hidden rounded-xl border bg-surface p-3 text-left transition-colors disabled:opacity-50 ${border}`}
    >
      {bannerImage && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-0"
          style={{
            backgroundImage: `linear-gradient(90deg, rgba(3,14,8,.08), rgba(3,14,8,.58)), url(${bannerImage})`,
            backgroundPosition: cosmeticBackgroundPosition("banner", cosmetic?.bannerAssetKey),
            backgroundSize: "cover",
          }}
        />
      )}
      <span className="relative z-10 flex min-w-0 flex-1 items-center gap-3">
        <PlayerAvatar
          name={entry.player?.name || "Jogador"}
          avatarUrl={entry.player?.avatar_url}
          clickable={false}
          frameKey={cosmetic?.frameKey}
          auraKey={cosmetic?.auraKey}
          className="h-10 w-10 shrink-0 rounded-full bg-background text-xs font-bold"
        />
        <span className="min-w-0">
          <span className="block truncate font-bold text-foreground">{entry.player?.name}</span>
          <span className="mt-0.5 flex flex-wrap items-center gap-1">
            {isGoalkeeper && <span className="rounded-full border border-cyan-300/35 bg-cyan-300/10 px-1.5 py-0.5 text-[8px] font-black uppercase tracking-wide text-cyan-100">🧤 Goleiro desta partida</span>}
            {bannerImage && <span className="text-[10px] font-semibold uppercase tracking-wide text-foreground/70">Capa equipada</span>}
          </span>
        </span>
      </span>
      <span className={`relative z-10 shrink-0 ${tone === "danger" ? "text-danger" : "text-accent"}`}>{icon}</span>
    </button>
  );
}

export function MatchLiveBoard({ match, matchDuration, goalsToFinish, canManage, auditLog = [], isTournament = false }: MatchLiveBoardProps) {
  const router = useRouter();
  const refreshTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  const submittingGoalRef = useRef(false);
  const processingGoalOutboxRef = useRef(false);
  const goalOutboxItemsRef = useRef<LiveGoalOutboxItem[]>([]);
  const goalOutboxUserIdRef = useRef<string | null>(null);
  const flushGoalOutboxRef = useRef<() => Promise<void>>(async () => undefined);
  const goalOutboxRetryTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const deletingEventRef = useRef<Set<string>>(new Set());

  const [loading, setLoading] = useState(false);
  const [goalRetrying, setGoalRetrying] = useState(false);
  const [networkOnline, setNetworkOnline] = useState(true);
  const [goalOutboxItems, setGoalOutboxItems] = useState<LiveGoalOutboxItem[]>([]);
  const [finishing, setFinishing] = useState(false);
  const [error, setError] = useState("");
  const [quickStart, setQuickStart] = useState<any | null>(null);
  const [finishPrompt, setFinishPrompt] = useState<string | null>(null);
  const [goalkeeperChangeTeamId, setGoalkeeperChangeTeamId] = useState<string | null>(null);
  const [goalkeeperSaving, setGoalkeeperSaving] = useState(false);
  const [goalkeeperOverrideByTeam, setGoalkeeperOverrideByTeam] = useState<Record<string, string>>({});
  const playerCosmetics = match.player_cosmetics as GoalPickerPlayerOptionProps["cosmetics"] | undefined;
  useDialogViewport(Boolean(quickStart), () => !loading && setQuickStart(null));
  useDialogViewport(Boolean(finishPrompt), () => !loading && setFinishPrompt(null));
  useDialogViewport(Boolean(goalkeeperChangeTeamId), () => !goalkeeperSaving && setGoalkeeperChangeTeamId(null));

  // Placar e Eventos locais para Optimistic UI
  const [displayScore, setDisplayScore] = useState({
    a: Number(match.score_a || 0),
    b: Number(match.score_b || 0),
  });
  const [events, setEvents] = useState<any[]>(() => match.match_events || []);

  const commitGoalOutbox = useCallback((update: (current: LiveGoalOutboxItem[]) => LiveGoalOutboxItem[]) => {
    const next = update(goalOutboxItemsRef.current);
    goalOutboxItemsRef.current = next;
    setGoalOutboxItems(next);
    const userId = goalOutboxUserIdRef.current;
    if (userId && typeof window !== "undefined") {
      saveLiveGoalOutbox(window.localStorage, userId, match.id, next);
    }
    return next;
  }, [match.id]);

  const reconcileConfirmedGoal = useCallback((idempotencyKey: string) => {
    if (!idempotencyKey) return;
    commitGoalOutbox((current) => removeLiveGoalOutboxItem(current, idempotencyKey));
  }, [commitGoalOutbox]);

  const activateGoalOutboxScope = useCallback((userId: string | null) => {
    goalOutboxUserIdRef.current = userId;
    goalOutboxItemsRef.current = [];
    setGoalOutboxItems([]);
    setEvents((current) => current.filter((event) => !event.outboxStatus));
    setDisplayScore({ a: Number(match.score_a || 0), b: Number(match.score_b || 0) });
    if (!userId || typeof window === "undefined") return;

    const confirmedKeys = new Set<string>((match.match_events || [])
      .map((event: any) => event.idempotency_key)
      .filter(Boolean));
    const stored = loadLiveGoalOutbox(window.localStorage, userId, match.id);
    const unresolved = reconcileLiveGoalOutbox(stored, confirmedKeys);
    saveLiveGoalOutbox(window.localStorage, userId, match.id, unresolved);
    goalOutboxItemsRef.current = unresolved;
    setGoalOutboxItems(unresolved);

    if (unresolved.length > 0) {
      const delta = getLiveGoalOutboxScoreDelta(unresolved, match.team_a_id);
      setDisplayScore({
        a: Number(match.score_a || 0) + delta.a,
        b: Number(match.score_b || 0) + delta.b,
      });
      setEvents((current) => {
        const knownKeys = new Set(current.map((event) => event.idempotency_key).filter(Boolean));
        const restored = unresolved
          .filter((item) => !knownKeys.has(item.idempotencyKey))
          .map(liveGoalOutboxItemToOptimisticEvent);
        return [...restored, ...current];
      });
    }
  }, [match.id, match.match_events, match.score_a, match.score_b, match.team_a_id]);

  // Timer State
  const initialSeconds = match.duration_seconds || matchDuration * 60;
  const [durationSeconds, setDurationSeconds] = useState(initialSeconds);
  const [timerState, setTimerState] = useState({
    startedAt: match.timer_started_at as string | null,
    accumulated: Number(match.timer_accumulated_seconds || 0),
  });
  const [timerSaving, setTimerSaving] = useState(false);
  const [eligibilityOffset, setEligibilityOffset] = useState(
    Number(match.eligibility_elapsed_offset_seconds || 0)
  );

  const isFinished = match.status === "finished";
  const [correctionsUnlocked, setCorrectionsUnlocked] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void supabase.auth.getSession().then(({ data }) => {
      if (!cancelled) activateGoalOutboxScope(data.session?.user.id || null);
    });
    const { data: authListener } = supabase.auth.onAuthStateChange((_event, session) => {
      if (!cancelled && session?.user.id !== goalOutboxUserIdRef.current) {
        activateGoalOutboxScope(session?.user.id || null);
      }
    });
    return () => {
      cancelled = true;
      authListener.subscription.unsubscribe();
    };
  }, [activateGoalOutboxScope]);

  useEffect(() => {
    const updateNetworkState = () => {
      const online = navigator.onLine;
      setNetworkOnline(online);
      if (online) void flushGoalOutboxRef.current();
    };
    updateNetworkState();
    window.addEventListener("online", updateNetworkState);
    window.addEventListener("offline", updateNetworkState);
    return () => {
      window.removeEventListener("online", updateNetworkState);
      window.removeEventListener("offline", updateNetworkState);
      if (goalOutboxRetryTimeoutRef.current) clearTimeout(goalOutboxRetryTimeoutRef.current);
    };
  }, []);

  function unlockFinishedCorrections() {
    const confirmation = window.prompt("Digite EDITAR para liberar a alteração de gols e assistências desta partida.");
    if (confirmation?.trim().toUpperCase() === "EDITAR") {
      setCorrectionsUnlocked(true);
      setError("");
    } else if (confirmation !== null) {
      setError("Palavra incorreta. Digite EDITAR para liberar as correções.");
    }
  }

  // Sincronizações com props vindas do servidor
  useEffect(() => {
    if (match.duration_seconds) {
      setDurationSeconds(match.duration_seconds);
    }
  }, [match.duration_seconds]);

  useEffect(() => {
    setTimerState({
      startedAt: match.timer_started_at as string | null,
      accumulated: Number(match.timer_accumulated_seconds || 0),
    });
  }, [match.timer_started_at, match.timer_accumulated_seconds]);

  useEffect(() => {
    const delta = getLiveGoalOutboxScoreDelta(goalOutboxItemsRef.current, match.team_a_id);
    setDisplayScore({
      a: Number(match.score_a || 0) + delta.a,
      b: Number(match.score_b || 0) + delta.b,
    });
  }, [match.score_a, match.score_b, match.team_a_id]);

  useEffect(() => {
    const serverEvents = match.match_events || [];
    const confirmedKeys = new Set<string>(serverEvents.map((event: any) => event.idempotency_key).filter(Boolean));
    const unresolved = reconcileLiveGoalOutbox(goalOutboxItemsRef.current, confirmedKeys);
    if (unresolved.length !== goalOutboxItemsRef.current.length) {
      commitGoalOutbox(() => unresolved);
    }
    const pendingEvents = unresolved.map(liveGoalOutboxItemToOptimisticEvent);
    setEvents([...pendingEvents, ...serverEvents]);
  }, [commitGoalOutbox, match.match_events]);

  useEffect(() => {
    setEligibilityOffset(Number(match.eligibility_elapsed_offset_seconds || 0));
  }, [match.eligibility_elapsed_offset_seconds]);

  // Atualizações pequenas de placar/eventos não devem remontar a página inteira.
  // Substituições, troca de goleiro e encerramento ainda exigem os dados completos.
  useEffect(() => {
    const scheduleRefresh = () => {
      if (refreshTimeout.current) clearTimeout(refreshTimeout.current);
      refreshTimeout.current = setTimeout(() => router.refresh(), 350);
    };

    const playerById = new Map((match.match_players || []).map((entry: any) => [entry.player_id, entry.player]));
    const applyGoalEvent = (payload: any) => {
      const row = payload.new || payload.old;
      if (!row?.id) return;
      if (row.idempotency_key) reconcileConfirmedGoal(row.idempotency_key);
      if (payload.eventType === "DELETE") {
        setEvents((current) => current.filter((event) =>
          event.id !== row.id && (!row.idempotency_key || event.idempotency_key !== row.idempotency_key)));
        return;
      }
      if (row.event_type !== "goal") return;
      const enriched = {
        ...row,
        player: playerById.get(row.player_id) || { name: "Jogador" },
        assist_player: row.assist_player_id ? playerById.get(row.assist_player_id) || { name: "Jogador" } : null,
      };
      setEvents((current) => {
        const prior = current.find((event) => event.id === row.id || (row.idempotency_key && event.idempotency_key === row.idempotency_key));
        if (prior) return current.map((event) => event === prior ? enriched : event);
        return [enriched, ...current];
      });
    };

    const channel = supabase
      .channel(`match-${match.id}`)
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "matches", filter: `id=eq.${match.id}` }, (payload: any) => {
        const row = payload.new;
        if (!row) return;
        if (row.status === "finished" || row.team_a_id !== match.team_a_id || row.team_b_id !== match.team_b_id) {
          scheduleRefresh();
          return;
        }
        const pendingDelta = getLiveGoalOutboxScoreDelta(goalOutboxItemsRef.current, match.team_a_id);
        setDisplayScore((current) => ({
          a: pendingDelta.a > 0 ? Math.max(current.a, Number(row.score_a || 0)) : Number(row.score_a || 0),
          b: pendingDelta.b > 0 ? Math.max(current.b, Number(row.score_b || 0)) : Number(row.score_b || 0),
        }));
        setTimerState({ startedAt: row.timer_started_at || null, accumulated: Number(row.timer_accumulated_seconds || 0) });
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "match_events", filter: `match_id=eq.${match.id}` }, (payload) => {
        applyGoalEvent(payload);
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "match_players", filter: `match_id=eq.${match.id}` }, () => {
        scheduleRefresh();
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "match_substitutions", filter: `match_id=eq.${match.id}` }, () => {
        scheduleRefresh();
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "match_goalkeepers", filter: `match_id=eq.${match.id}` }, () => {
        scheduleRefresh();
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "match_goalkeeper_stints", filter: `match_id=eq.${match.id}` }, () => {
        scheduleRefresh();
      })
      .subscribe();

    return () => {
      if (refreshTimeout.current) clearTimeout(refreshTimeout.current);
      supabase.removeChannel(channel);
    };
  }, [match.id, match.team_a_id, match.team_b_id, match.match_players, reconcileConfirmedGoal, router]);

  // Controles do cronômetro
  const toggleTimer = useCallback(async () => {
    if (!canManage || timerSaving) return;
    const isRunning = !!timerState.startedAt;
    const previous = timerState;
    const action = isRunning ? "pause" : "start";
    const next = transitionMatchTimer(timerState, action);
    setTimerState(next);
    setTimerSaving(true);
    setError("");

    const result = await updateMatchTimer(match.id, action);
    if (!result.success) {
      setTimerState(previous);
      setError(result.error || "Não foi possível atualizar o cronômetro.");
    }
    setTimerSaving(false);
  }, [canManage, timerSaving, timerState, match.id]);

  const resetTimer = useCallback(async () => {
    if (!canManage || timerSaving) return;
    if (confirm("Deseja realmente zerar o cronômetro?")) {
      const previous = timerState;
      const previousOffset = eligibilityOffset;
      const elapsedBeforeReset = getMatchTimerElapsedSeconds(timerState);
      setTimerState({ startedAt: null, accumulated: 0 });
      setEligibilityOffset((current) => current + elapsedBeforeReset);
      setTimerSaving(true);

      const result = await resetMatchTimer(match.id);
      if (!result.success) {
        setTimerState(previous);
        setEligibilityOffset(previousOffset);
        setError(result.error || "Não foi possível zerar o cronômetro.");
      }
      setTimerSaving(false);
    }
  }, [canManage, timerSaving, timerState, eligibilityOffset, match.id]);

  const addExtraTime = useCallback(async (seconds: number) => {
    if (!canManage || timerSaving) return;
    setDurationSeconds((current: number) => current + seconds);
    setTimerSaving(true);
    setError("");

    const result = await addMatchExtraTime(match.id, seconds);
    if (!result.success) {
      setDurationSeconds((current: number) => Math.max(60, current - seconds));
      setError(result.error || "Não foi possível adicionar acréscimo.");
    }
    setTimerSaving(false);
  }, [canManage, timerSaving, match.id]);

  const notifyTimerThreshold = useCallback(async (threshold: "one_minute" | "thirty_seconds" | "finished") => {
    const result = await notifyMatchTimerThreshold(match.id, threshold);
    if (!result.success) {
      setError(result.error || "Não foi possível enviar o aviso do cronômetro.");
      return false;
    }
    return true;
  }, [match.id]);

  // Modal de Gol
  const [goalModal, setGoalModal] = useState<{
    open: boolean;
    teamId: string;
    scorerId: string | null;
    isOwnGoal: boolean;
  }>({ open: false, teamId: "", scorerId: null, isOwnGoal: false });
  useDialogViewport(goalModal.open, () => !loading && setGoalModal({ open: false, teamId: "", scorerId: null, isOwnGoal: false }));
  const [goalEdit, setGoalEdit] = useState<{ event: any; scorerId: string; assistId: string | null } | null>(null);
  useDialogViewport(Boolean(goalEdit), () => !loading && setGoalEdit(null));

  // Jogadores ativos para o modal
  const activePlayers = useMemo(() => {
    return (match.match_players || []).filter(
      (entry: any) => entry.team_id === goalModal.teamId && (isFinished || entry.is_active)
    );
  }, [match.match_players, goalModal.teamId, isFinished]);

  const otherPlayers = useMemo(() => {
    return activePlayers.filter((entry: any) => entry.player_id !== goalModal.scorerId);
  }, [activePlayers, goalModal.scorerId]);

  const opposingActivePlayers = useMemo(() => {
    return (match.match_players || []).filter(
      (entry: any) => entry.team_id !== goalModal.teamId && entry.is_active,
    );
  }, [match.match_players, goalModal.teamId]);

  const goalkeeperPlayerIds = useMemo(
    () => new Set([match.team_a_id, match.team_b_id].map((teamId) => {
      const stints = (match.match_goalkeeper_stints || []).filter((item: any) => item.team_id === teamId);
      const current = stints.find((item: any) => item.left_elapsed_seconds == null)
        || [...stints].sort((a: any, b: any) => Number(b.entered_elapsed_seconds || 0) - Number(a.entered_elapsed_seconds || 0))[0];
      return goalkeeperOverrideByTeam[teamId] || current?.player_id
        || (match.match_goalkeepers || []).find((item: any) => item.team_id === teamId)?.player_id;
    }).filter(Boolean)),
    [match.match_goalkeepers, match.match_goalkeeper_stints, match.team_a_id, match.team_b_id, goalkeeperOverrideByTeam],
  );
  const goalkeeperByTeam = useMemo(() => Object.fromEntries([match.team_a_id, match.team_b_id].map((teamId) => {
    const stints = (match.match_goalkeeper_stints || []).filter((item: any) => item.team_id === teamId);
    const current = stints.find((item: any) => item.left_elapsed_seconds == null)
      || [...stints].sort((a: any, b: any) => Number(b.entered_elapsed_seconds || 0) - Number(a.entered_elapsed_seconds || 0))[0];
    return [teamId, goalkeeperOverrideByTeam[teamId] || current?.player_id
      || (match.match_goalkeepers || []).find((item: any) => item.team_id === teamId)?.player_id || ""];
  })), [match.match_goalkeepers, match.match_goalkeeper_stints, match.team_a_id, match.team_b_id, goalkeeperOverrideByTeam]);

  const goalEditPlayers = useMemo(() => {
    if (!goalEdit) return [];
    return [...new Map(
      (match.match_players || [])
        .filter((entry: any) => entry.team_id === goalEdit.event.team_id)
        .map((entry: any) => [entry.player_id, entry]),
    ).values()] as any[];
  }, [goalEdit, match.match_players]);
  const playerNameById = useMemo(() => {
    const names = new Map<string, string>();
    const add = (id: unknown, player: any) => {
      if (id && player?.name) names.set(String(id), String(player.name));
    };
    for (const entry of match.round?.round_players || []) add(entry.player_id, entry.players);
    for (const team of [match.team_a, match.team_b]) {
      for (const entry of team?.team_players || []) add(entry.player_id, entry.players);
    }
    for (const entry of match.match_players || []) add(entry.player_id, entry.player);
    for (const entry of match.match_goalkeeper_stints || []) add(entry.player_id, entry.player);
    return names;
  }, [match.match_players, match.match_goalkeeper_stints, match.round?.round_players, match.team_a, match.team_b]);

  // Timeline unificada e ordenada
  const timelineItems = useMemo(() => {
    return [
      ...events.map((event: any) => ({ ...event, timelineType: "goal" as const })),
      ...(match.match_substitutions || []).map((sub: any) => ({ ...sub, timelineType: "substitution" as const })),
    ].sort((a: any, b: any) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  }, [events, match.match_substitutions]);

  const goalOutboxFailedCount = goalOutboxItems.filter((item) => item.status === "failed").length;
  const goalOutboxRetryingCount = goalOutboxItems.filter((item) => item.status === "retrying").length;

  async function ensureGoalOutboxUser() {
    if (goalOutboxUserIdRef.current) return goalOutboxUserIdRef.current;
    try {
      const { data } = await supabase.auth.getSession();
      const userId = data.session?.user.id || null;
      if (userId) activateGoalOutboxScope(userId);
      return userId;
    } catch {
      return null;
    }
  }

  function updateOptimisticEventStatus(item: LiveGoalOutboxItem) {
    setEvents((current) => current.map((event) => event.isOptimistic && event.idempotency_key === item.idempotencyKey
      ? { ...event, outboxStatus: item.status, outboxRetryable: item.retryable, isOptimistic: true }
      : event));
  }

  async function flushGoalOutbox() {
    if (processingGoalOutboxRef.current || typeof navigator === "undefined" || !navigator.onLine) return;
    if (!goalOutboxUserIdRef.current) return;
    if (goalOutboxRetryTimeoutRef.current) {
      clearTimeout(goalOutboxRetryTimeoutRef.current);
      goalOutboxRetryTimeoutRef.current = null;
    }
    processingGoalOutboxRef.current = true;
    const attempted = new Set<string>();

    try {
      while (navigator.onLine) {
        const item = goalOutboxItemsRef.current.find((candidate) =>
          candidate.retryable && !attempted.has(candidate.idempotencyKey));
        if (!item) break;
        attempted.add(item.idempotencyKey);
        const startedAt = performance.now();
        let result: Awaited<ReturnType<typeof registerGoal>> | null = null;
        let attemptsMade = 0;

        for (let attempt = 0; attempt < 3 && navigator.onLine; attempt += 1) {
          attemptsMade = attempt + 1;
          const retryingItem = {
            ...item,
            status: "retrying" as const,
            attempts: item.attempts + attempt + 1,
            updatedAt: new Date().toISOString(),
          };
          commitGoalOutbox((current) => updateLiveGoalOutboxItem(current, item.idempotencyKey, retryingItem));
          updateOptimisticEventStatus(retryingItem);
          setGoalRetrying(attempt > 0 || item.attempts > 0);

          try {
            result = await registerGoal(item.input);
          } catch (cause: any) {
            result = { success: false, error: cause?.message || "Falha de conexão", uncertain: true };
          }
          if (result.success || !("uncertain" in result && result.uncertain)) break;
          if (attempt < 2 && navigator.onLine) {
            await new Promise((resolve) => setTimeout(resolve, attempt === 0 ? 600 : 1400));
          }
        }

        // O Realtime pode confirmar e retirar a entrada enquanto a resposta da
        // Server Action ainda está em trânsito.
        if (!goalOutboxItemsRef.current.some((entry) => entry.idempotencyKey === item.idempotencyKey)) {
          reportMatchAction("register_goal", startedAt, true);
          continue;
        }

        if (result?.success) {
          const remaining = commitGoalOutbox((current) => removeLiveGoalOutboxItem(current, item.idempotencyKey));
          const remainingDelta = getLiveGoalOutboxScoreDelta(remaining, match.team_a_id);
          setEvents((current) => current.map((event) => event.isOptimistic && event.idempotency_key === item.idempotencyKey
            ? { ...event, id: result.eventId || event.id, isOptimistic: false, outboxStatus: undefined, outboxRetryable: undefined }
            : event));
          setDisplayScore({
            a: Number(result.scoreA || 0) + remainingDelta.a,
            b: Number(result.scoreB || 0) + remainingDelta.b,
          });
          setError("");

          const isTeamA = item.input.team_id === match.team_a_id;
          const currentTeamScore = Number(isTeamA ? result.scoreA : result.scoreB);
          if (!result.idempotent && shouldOfferMatchFinishAfterGoal(currentTeamScore - 1, currentTeamScore, goalsToFinish)) {
            const teamName = isTeamA ? match.team_a.name : match.team_b.name;
            setFinishPrompt(`${teamName} chegou a ${goalsToFinish} ${goalsToFinish === 1 ? "gol" : "gols"}. Encerrar a partida e preparar a próxima?`);
          }
          reportMatchAction("register_goal", startedAt, true);
          continue;
        }

        const uncertain = result === null || Boolean("uncertain" in result && result.uncertain);
        const failedItem = {
          ...item,
          status: "failed" as const,
          attempts: Math.max(item.attempts + attemptsMade, 1),
          retryable: uncertain,
          lastError: result?.error || "Não foi possível confirmar o gol.",
          updatedAt: new Date().toISOString(),
        };
        commitGoalOutbox((current) => updateLiveGoalOutboxItem(current, item.idempotencyKey, failedItem));
        updateOptimisticEventStatus(failedItem);
        if (!uncertain) {
          const isTeamA = item.input.team_id === match.team_a_id;
          setDisplayScore((current) => isTeamA
            ? { ...current, a: Math.max(0, current.a - 1) }
            : { ...current, b: Math.max(0, current.b - 1) });
        }
        setError(uncertain
          ? "O lance segue pendente e será reenviado com a mesma chave quando a conexão melhorar."
          : result?.error || "O servidor recusou o lance. Revise ou remova a falha antes de encerrar.");
        if (uncertain) {
          const retryDelay = Math.min(30_000, 2_000 * (2 ** Math.min(4, failedItem.attempts - 1)));
          goalOutboxRetryTimeoutRef.current = setTimeout(() => {
            goalOutboxRetryTimeoutRef.current = null;
            void flushGoalOutboxRef.current();
          }, retryDelay);
        }
        reportMatchAction("register_goal", startedAt, false);
      }
    } finally {
      processingGoalOutboxRef.current = false;
      setGoalRetrying(false);
    }
  }

  flushGoalOutboxRef.current = flushGoalOutbox;

  function discardRejectedGoal(item: LiveGoalOutboxItem) {
    if (item.retryable) return;
    commitGoalOutbox((current) => removeLiveGoalOutboxItem(current, item.idempotencyKey));
    setEvents((current) => current.filter((event) => event.idempotency_key !== item.idempotencyKey));
  }

  // Encerramento da partida
  async function finishCurrentMatch() {
    if (goalOutboxItemsRef.current.length > 0) {
      setError("Confirme ou resolva os gols pendentes antes de encerrar a partida.");
      return;
    }
    const startedAt = performance.now();
    let succeeded = false;
    setLoading(true);
    setFinishing(true);
    try {
      const res = await finishMatch(match.id, displayScore);
      if (!res.success) {
        setError(res.error || "Erro ao finalizar a partida.");
        return;
      }
      succeeded = true;
      if (res.quickStart && !isTournament) setQuickStart(res.quickStart);
      else router.replace(`/rodadas/${res.roundId || match.round_id}`);
    } catch (cause: any) {
      setError(cause?.message || "Não foi possível encerrar a partida. Tente novamente.");
    } finally {
      reportMatchAction("finish_match", startedAt, succeeded);
      setLoading(false);
      setFinishing(false);
    }
  }

  function handleFinish() {
    if (!canManage) return;
    if (goalOutboxItemsRef.current.length > 0) {
      setError("A partida só pode ser encerrada depois que todos os gols forem confirmados pelo servidor.");
      return;
    }
    setFinishPrompt("Encerrar esta partida e preparar a próxima?");
  }

  async function handleChangeGoalkeeper(teamId: string, playerId: string) {
    if (!canManage || (isFinished && !correctionsUnlocked) || goalkeeperSaving || playerId === goalkeeperByTeam[teamId]) return;
    const startedAt = performance.now();
    setGoalkeeperSaving(true);
    setError("");
    let succeeded = false;
    try {
      const result = isFinished
        ? await correctFinishedGoalkeeper(match.id, teamId, playerId, "EDITAR")
        : await changeMatchGoalkeeper(match.id, teamId, playerId);
      if (!result.success) {
        setError(result.error || "Não foi possível trocar o goleiro.");
      } else {
        succeeded = true;
        setGoalkeeperOverrideByTeam((current) => ({ ...current, [teamId]: playerId }));
        setGoalkeeperChangeTeamId(null);
        if ("warning" in result && result.warning) setError(`Goleiro corrigido. ${result.warning}`);
        router.refresh();
      }
    } catch (cause: any) {
      setError(cause?.message || "Não foi possível trocar o goleiro. Tente novamente.");
    } finally {
      reportMatchAction("change_goalkeeper", startedAt, succeeded);
      setGoalkeeperSaving(false);
    }
  }

  // Registro de gol (Optimistic UI com proteção double-tap e RPC transacional)
  async function handleRegisterGoal(
    assistPlayerId: string | null = null,
    requestOverride?: typeof goalModal,
  ) {
    const request = requestOverride || { ...goalModal };
    if (!canManage || submittingGoalRef.current || !request.scorerId) return;
    if (isFinished && !correctionsUnlocked) return;
    submittingGoalRef.current = true;

    if (isFinished) {
      setLoading(true);
      setError("");
      const result = await addFinishedGoalEvent(match.id, request.teamId, request.scorerId, assistPlayerId, "EDITAR");
      if (!result.success) {
        setError(result.error || "Não foi possível adicionar o gol.");
      } else {
        setGoalModal({ open: false, teamId: "", scorerId: null, isOwnGoal: false });
        if (result.warning) setError(`Gol adicionado. ${result.warning}`);
        router.refresh();
      }
      setLoading(false);
      submittingGoalRef.current = false;
      return;
    }

    const isTeamA = match.team_a_id === request.teamId;

    const outboxUserId = await ensureGoalOutboxUser();
    if (!outboxUserId) {
      setError("Não foi possível preparar a sincronização segura. Entre novamente na conta e tente de novo.");
      submittingGoalRef.current = false;
      return;
    }

    // Idempotency Key única para esta submissão
    const idempotencyKey = `goal-${match.id}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    // Cálculo do minuto oficial
    const elapsedSecs = getMatchTimerElapsedSeconds(timerState);
    const officialElapsedSeconds = getOfficialElapsedSeconds(elapsedSecs, eligibilityOffset);
    const minute = Math.floor(officialElapsedSeconds / 60);

    // Dados do jogador para UI instantânea
    const scorerPool = request.isOwnGoal ? opposingActivePlayers : activePlayers;
    const scorerEntry = scorerPool.find((p: any) => p.player_id === request.scorerId);
    const assistEntry = assistPlayerId ? activePlayers.find((p: any) => p.player_id === assistPlayerId) : null;

    const goalInput = {
      match_id: match.id,
      player_id: request.scorerId!,
      assist_player_id: assistPlayerId || undefined,
      team_id: request.teamId,
      minute,
      idempotency_key: idempotencyKey,
      is_own_goal: request.isOwnGoal,
    };
    const queuedGoal = createLiveGoalOutboxItem(goalInput, {
      scorerName: scorerEntry?.player?.name || "Jogador",
      assistName: assistEntry?.player?.name || null,
      createdAt: new Date().toISOString(),
    });

    const optimisticEvent = {
      id: `opt-${idempotencyKey}`,
      match_id: match.id,
      player_id: request.scorerId!,
      assist_player_id: assistPlayerId || null,
      team_id: request.teamId,
      event_type: "goal",
      is_own_goal: request.isOwnGoal,
      minute,
      elapsed_seconds: officialElapsedSeconds,
      created_at: queuedGoal.createdAt,
      idempotency_key: idempotencyKey,
      player: scorerEntry?.player || { name: "Jogador" },
      assist_player: assistEntry?.player || null,
      isOptimistic: true,
      outboxStatus: "pending",
      outboxRetryable: true,
    };

    // Persiste antes de enviar. Uma queda de conexão ou recarga não perde o lance.
    commitGoalOutbox((current) => enqueueLiveGoal(current, queuedGoal));
    setDisplayScore((current) =>
      isTeamA ? { ...current, a: current.a + 1 } : { ...current, b: current.b + 1 }
    );
    setEvents((prev) => [optimisticEvent, ...prev]);
    setGoalModal({ open: false, teamId: "", scorerId: null, isOwnGoal: false });
    setError("");
    submittingGoalRef.current = false;
    if (!navigator.onLine) {
      setNetworkOnline(false);
      setError("Sem internet. O gol ficou salvo neste aparelho e será enviado quando a conexão voltar.");
      return;
    }
    void flushGoalOutbox();
  }

  async function handleRegisterOwnGoal(playerId: string) {
    await handleRegisterGoal(null, { ...goalModal, scorerId: playerId, isOwnGoal: true });
  }

  // Remoção de gol (Optimistic UI com RPC transacional)
  async function handleDeleteEvent(eventId: string, teamId: string) {
    if (!canManage || deletingEventRef.current.has(eventId)) return;

    if (isFinished) {
      if (!correctionsUnlocked) return;
      const confirmation = window.prompt(
        "Digite CORRIGIR para remover o gol e atualizar o placar."
      );
      if (confirmation === null) return;
      if (confirmation.trim().toUpperCase() !== "CORRIGIR") {
        setError("Digite CORRIGIR para confirmar a remoção.");
        return;
      }
      setLoading(true);
      setError("");
      const result = await correctFinishedGoal(eventId, "EDITAR");
      if (!result.success) setError(result.error || "Não foi possível corrigir o gol.");
      else {
        if (result.warning) setError(`Gol removido. ${result.warning}`);
        router.refresh();
      }
      setLoading(false);
      return;
    }

    if (!confirm("Deseja remover este gol?")) return;

    deletingEventRef.current.add(eventId);
    const previousScore = displayScore;
    const previousEvents = events;
    const isTeamA = match.team_a_id === teamId;

    // Atualização otimista imediata
    setDisplayScore((current) =>
      isTeamA
        ? { ...current, a: Math.max(0, current.a - 1) }
        : { ...current, b: Math.max(0, current.b - 1) }
    );
    setEvents((prev) => prev.filter((e) => e.id !== eventId));
    setError("");
    setLoading(true);

    try {
      const res = await deleteEvent(eventId, match.id, teamId);
      if (!res.success) {
        setDisplayScore(previousScore);
        setEvents(previousEvents);
        setError(res.error || "Erro ao deletar evento.");
      }
    } catch (err: any) {
      setDisplayScore(previousScore);
      setEvents(previousEvents);
      setError(err?.message || "Erro inesperado ao deletar evento.");
    } finally {
      setLoading(false);
      deletingEventRef.current.delete(eventId);
    }
  }

  async function handleCorrectGoalEvent() {
    if (!canManage || !goalEdit || loading || (isFinished ? !correctionsUnlocked : !isTournament)) return;
    const scorer = goalEditPlayers.find((entry: any) => entry.player_id === goalEdit.scorerId);
    const assist = goalEditPlayers.find((entry: any) => entry.player_id === goalEdit.assistId);
    setLoading(true);
    setError("");
    const result = await correctFinishedGoalEvent(goalEdit.event.id, goalEdit.scorerId, goalEdit.assistId, "EDITAR");
    if (!result.success) {
      setError(result.error || "Não foi possível corrigir o gol.");
    } else {
      setEvents((current) => current.map((event) => event.id === goalEdit.event.id
        ? {
            ...event,
            player_id: goalEdit.scorerId,
            player: scorer?.player || event.player,
            assist_player_id: goalEdit.assistId,
            assist_player: assist?.player || null,
          }
        : event));
      setGoalEdit(null);
      if (result.warning) setError(`Gol corrigido. ${result.warning}`);
      router.refresh();
    }
    setLoading(false);
  }

  async function handleUndoSubstitution(substitutionId: string) {
    if (!canManage || isFinished) return;
    if (!confirm("Desfazer a última substituição registrada?")) return;
    setLoading(true);
    const result = await undoLastMatchSubstitution(substitutionId, match.id);
    if (!result.success) setError(result.error || "Não foi possível desfazer a substituição.");
    setLoading(false);
  }

  function renderGoalkeeperControl(teamId: string) {
    const goalkeeperId = goalkeeperByTeam[teamId];
    const label = goalkeeperId ? playerNameById.get(goalkeeperId) || "Nome indisponível" : "Não definido";
    const teamName = teamId === match.team_a_id ? match.team_a.name : match.team_b.name;
    return (
      <div className="flex max-w-full items-center gap-1 rounded-2xl border border-cyan-300/25 bg-cyan-300/[.07] pl-2 pr-1 text-[11px] font-bold text-cyan-100">
        <span aria-hidden="true">🧤</span>
        <span className="max-w-16 truncate py-2 sm:max-w-24" title={label}>{label}</span>
        {canManage && (!isFinished || correctionsUnlocked) && (
          <button
            type="button"
            onClick={() => { setError(""); setGoalkeeperChangeTeamId(teamId); }}
            disabled={loading || goalkeeperSaving}
            aria-label={`${isFinished ? "Corrigir" : "Trocar"} goleiro do ${teamName}`}
            className="min-h-9 shrink-0 rounded-r-2xl border-l border-cyan-300/25 px-2 text-accent underline underline-offset-2 disabled:opacity-50"
          >
            {isFinished ? "Corrigir" : "Trocar"}
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Top bar */}
      <div className="flex items-center justify-between">
        <Link
          href={`/rodadas/${match.round_id}`}
          className="w-10 h-10 rounded-full bg-surface hover:bg-surface-hover flex items-center justify-center transition-colors"
        >
          <ArrowLeft className="w-5 h-5 text-muted" />
        </Link>
        <div
          className={`px-3 py-1 rounded-full text-xs font-bold uppercase tracking-wider ${
            isFinished
              ? "bg-muted/20 text-muted"
              : "bg-accent/20 text-accent animate-pulse"
          }`}
        >
          {isFinished ? "Finalizada" : "Em Andamento"}
        </div>
      </div>

      {error && (
        <div className="w-full p-3 rounded-lg bg-danger/10 text-danger text-xs font-semibold text-center animate-fade-in">
          {error}
        </div>
      )}
      {goalOutboxItems.length > 0 && (
        <div role="status" aria-live="polite" className="w-full rounded-xl border border-warning/40 bg-warning/10 p-3 text-warning">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs font-black">
                {!networkOnline
                  ? `${goalOutboxItems.length} lance${goalOutboxItems.length > 1 ? "s" : ""} salvo${goalOutboxItems.length > 1 ? "s" : ""} neste aparelho`
                  : goalRetrying || goalOutboxRetryingCount > 0
                    ? "Sincronizando sem duplicar o lance…"
                    : `${goalOutboxItems.length} lance${goalOutboxItems.length > 1 ? "s" : ""} aguardando confirmação`}
              </p>
              <p className="mt-0.5 text-[10px] font-semibold text-warning/80">
                {networkOnline ? "Só serão confirmados depois da resposta do servidor." : "O envio recomeça automaticamente quando a internet voltar."}
              </p>
            </div>
            {networkOnline && !goalRetrying && (
              <button type="button" onClick={() => void flushGoalOutbox()} className="shrink-0 rounded-lg border border-warning/40 px-2.5 py-2 text-[9px] font-black uppercase">
                Tentar agora
              </button>
            )}
          </div>
          {goalOutboxFailedCount > 0 && goalOutboxItems.some((item) => item.status === "failed" && !item.retryable) && (
            <div className="mt-2 space-y-1 border-t border-warning/20 pt-2">
              {goalOutboxItems.filter((item) => item.status === "failed" && !item.retryable).map((item) => (
                <div key={item.idempotencyKey} className="flex items-center justify-between gap-2 text-[10px] font-semibold">
                  <span className="truncate">Falhou: {item.presentation.scorerName} · {item.lastError}</span>
                  <button type="button" onClick={() => discardRejectedGoal(item)} className="shrink-0 underline underline-offset-2">Remover</button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
      {finishing && (
        <div role="status" aria-live="polite" className="rounded-xl border border-accent/30 bg-accent/10 px-4 py-3 text-xs font-bold text-accent">
          Encerrando partida e preparando a próxima… Os scouts estão sendo atualizados.
        </div>
      )}

      {/* Cronômetro e Placar */}
      <div className="glass-card flex flex-col items-center p-4 animate-fade-in sm:p-6">
        {match.referee?.name && <p className="mb-2 text-xs font-semibold text-muted">Juiz · {match.referee.name}</p>}
        {/* Timer Section (Isolado com memo) */}
        {!isFinished && (
          <MatchTimer
            initialSeconds={durationSeconds}
            timerState={timerState}
            canManage={canManage}
            timerSaving={timerSaving}
            onToggle={toggleTimer}
            onReset={resetTimer}
            onAddExtraTime={addExtraTime}
            onThreshold={notifyTimerThreshold}
          />
        )}

        <div className="flex items-center justify-between w-full">
          {/* Team A */}
          <div className="flex min-w-0 flex-1 flex-col items-center gap-2 sm:gap-3">
            <TeamReferenceBadge position={match.team_a.position} fallbackIndex={0} color={match.team_a.color} className="h-16 w-16 text-3xl sm:h-20 sm:w-20 sm:text-4xl" />
            <TeamCrest
              name={match.team_a.name}
              crestUrl={match.team_a.crest_url}
              color={match.team_a.color}
              className="h-14 w-14 sm:h-16 sm:w-16"
            />
            <span className="max-w-[8rem] truncate text-center text-[10px] font-bold text-muted">
              {match.team_a.name}
            </span>
            <span className="stat-number text-5xl text-foreground">{displayScore.a}</span>
            {renderGoalkeeperControl(match.team_a_id)}

            {canManage && (!isFinished || correctionsUnlocked) && (
              <button
                onClick={() => setGoalModal({ open: true, teamId: match.team_a_id, scorerId: null, isOwnGoal: false })}
                disabled={loading}
                title={isFinished ? "Adicionar gol à partida finalizada" : "Registrar gol"}
                className="mt-2 w-12 h-12 rounded-full bg-surface hover:bg-surface-hover flex items-center justify-center text-foreground border border-border transition-transform active:scale-95 disabled:opacity-50"
                aria-label={`Registrar gol para ${match.team_a.name}`}
              >
                <Plus className="w-6 h-6" />
              </button>
            )}
          </div>

          <div className="px-2 text-2xl font-black text-muted sm:px-4">×</div>

          {/* Team B */}
          <div className="flex min-w-0 flex-1 flex-col items-center gap-2 sm:gap-3">
            <TeamReferenceBadge position={match.team_b.position} fallbackIndex={1} color={match.team_b.color} className="h-16 w-16 text-3xl sm:h-20 sm:w-20 sm:text-4xl" />
            <TeamCrest
              name={match.team_b.name}
              crestUrl={match.team_b.crest_url}
              color={match.team_b.color}
              className="h-14 w-14 sm:h-16 sm:w-16"
            />
            <span className="max-w-[8rem] truncate text-center text-[10px] font-bold text-muted">
              {match.team_b.name}
            </span>
            <span className="stat-number text-5xl text-foreground">{displayScore.b}</span>
            {renderGoalkeeperControl(match.team_b_id)}

            {canManage && (!isFinished || correctionsUnlocked) && (
              <button
                onClick={() => setGoalModal({ open: true, teamId: match.team_b_id, scorerId: null, isOwnGoal: false })}
                disabled={loading}
                title={isFinished ? "Adicionar gol à partida finalizada" : "Registrar gol"}
                className="mt-2 w-12 h-12 rounded-full bg-surface hover:bg-surface-hover flex items-center justify-center text-foreground border border-border transition-transform active:scale-95 disabled:opacity-50"
                aria-label={`Registrar gol para ${match.team_b.name}`}
              >
                <Plus className="w-6 h-6" />
              </button>
            )}
          </div>
        </div>
      </div>

      {isFinished && canManage && (
        <div className={`rounded-2xl border p-4 ${correctionsUnlocked ? "border-accent/30 bg-accent/5" : "border-warning/30 bg-warning/5"}`}>
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="text-xs font-black uppercase tracking-wider text-foreground">
                {correctionsUnlocked ? "🔓 Correções liberadas" : "🔒 Correções bloqueadas"}
              </p>
              <p className="mt-1 text-[10px] font-semibold text-muted">
                {correctionsUnlocked ? "Você pode corrigir goleiros, gols e assistências." : "Proteção contra alterações acidentais na partida finalizada."}
              </p>
            </div>
            <button
              type="button"
              onClick={correctionsUnlocked ? () => setCorrectionsUnlocked(false) : unlockFinishedCorrections}
              className="shrink-0 rounded-xl border border-border bg-surface px-3 py-2 text-[10px] font-black uppercase text-foreground hover:border-accent/50"
            >
              {correctionsUnlocked ? "Bloquear" : "Liberar"}
            </button>
          </div>
        </div>
      )}

      {/* Timeline de Eventos */}
      <section className="animate-fade-in-up stagger-1">
        <h2 className="text-xs font-bold text-muted uppercase tracking-wider mb-3 px-1 flex items-center gap-1.5">
          <Clock className="w-4 h-4" /> Timeline
        </h2>

        <div className="space-y-2">
          {timelineItems.length === 0 ? (
            <div className="glass-card p-4 text-center text-xs text-muted">
              Nenhum evento registrado ainda.
            </div>
          ) : (
            timelineItems.map((ev: any, index: number) => {
              const isTeamA = ev.team_id === match.team_a_id;
              if (ev.timelineType === "substitution") {
                const minutes = Math.floor(ev.elapsed_seconds / 60)
                  .toString()
                  .padStart(2, "0");
                const seconds = (ev.elapsed_seconds % 60).toString().padStart(2, "0");
                return (
                  <div
                    key={`sub-${ev.id}`}
                    className="glass-card relative flex items-center gap-3 overflow-hidden p-3"
                  >
                    <div
                      className={`absolute bottom-0 top-0 w-1 ${isTeamA ? "left-0" : "right-0"}`}
                      style={{ backgroundColor: isTeamA ? match.team_a.color : match.team_b.color }}
                    />
                    <ArrowLeftRight className="h-6 w-6 shrink-0 text-warning" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-black text-foreground">
                        Sai {ev.player_out?.name}
                        {ev.player_in ? ` · Entra ${ev.player_in.name}` : " · Sem substituto"}
                      </p>
                      <p className="mt-0.5 truncate text-[10px] text-muted">
                        {ev.player_in_original_team
                          ? `Emprestado do ${ev.player_in_original_team.name} · `
                          : ""}
                        {minutes}:{seconds}
                        {ev.marked_injured ? " · marcado como machucado" : ""}
                      </p>
                    </div>
                    {!isFinished && canManage && index === 0 && (
                      <button
                        type="button"
                        onClick={() => handleUndoSubstitution(ev.id)}
                        disabled={loading}
                        className="shrink-0 rounded-lg border border-border px-2.5 py-2 text-[9px] font-black uppercase text-muted hover:text-foreground disabled:opacity-50"
                      >
                        Desfazer
                      </button>
                    )}
                  </div>
                );
              }

              const goalTime = formatGoalTime(ev);

              return (
                <div
                  key={ev.id}
                  className={`glass-card p-3 flex items-center gap-3 relative overflow-hidden transition-opacity ${
                    ev.isOptimistic ? "opacity-75" : "opacity-100"
                  }`}
                >
                  <div
                    className={`absolute top-0 bottom-0 w-1 ${isTeamA ? "left-0" : "right-0"}`}
                    style={{ backgroundColor: isTeamA ? match.team_a.color : match.team_b.color }}
                  />

                  <div
                    className={`flex items-center gap-3 w-full ${
                      isTeamA ? "flex-row" : "flex-row-reverse text-right"
                    }`}
                  >
                    <Football className="h-6 w-6 text-accent" strokeWidth={1.8} />
                    <div className="flex-1">
                      <p className="text-sm font-bold text-foreground">
                        {ev.is_own_goal && <span className="mr-1.5 text-danger">Gol contra ·</span>}
                        {ev.player?.name}
                        {goalTime && (
                          <span className="ml-1.5 text-[10px] font-normal text-muted">
                            ({goalTime})
                          </span>
                        )}
                      </p>
                      {ev.assist_player && (
                        <p className="text-[10px] text-muted flex items-center gap-1 justify-start">
                          <span className={`${!isTeamA && "ml-auto"}`}>
                            Passe: {ev.assist_player?.name}
                          </span>
                        </p>
                      )}
                      {ev.outboxStatus && (
                        <p className={`mt-1 text-[9px] font-black uppercase tracking-wide ${
                          ev.outboxStatus === "failed" ? "text-warning" : "text-accent"
                        }`}>
                          {ev.outboxStatus === "retrying"
                            ? "Sincronizando…"
                            : ev.outboxStatus === "failed" && ev.outboxRetryable
                              ? "Sem confirmação · salvo neste aparelho"
                              : ev.outboxStatus === "failed"
                                ? "Lance recusado"
                                : "Pendente de confirmação"}
                        </p>
                      )}
                    </div>

                    {canManage && (!isFinished || correctionsUnlocked) && <div className="flex shrink-0 items-center gap-1">
                      {(isFinished || isTournament) && <button
                        type="button"
                        onClick={() => { setError(""); setGoalEdit({ event: ev, scorerId: ev.player_id, assistId: ev.assist_player_id || null }); }}
                        disabled={loading || ev.isOptimistic || ev.is_own_goal}
                        title="Editar gol e assistência"
                        className="flex h-8 w-8 items-center justify-center rounded-lg text-muted transition-colors hover:bg-accent/10 hover:text-accent disabled:opacity-50"
                        aria-label="Editar autor e assistência do gol"
                      >
                        <PencilLine className="h-4 w-4" />
                      </button>}
                      <button
                        onClick={() => handleDeleteEvent(ev.id, ev.team_id)}
                        disabled={loading || ev.isOptimistic}
                        title={isFinished ? "Corrigir gol finalizado" : "Remover gol"}
                        className="w-8 h-8 rounded-lg flex items-center justify-center text-muted hover:text-danger hover:bg-danger/10 transition-colors disabled:opacity-50"
                        aria-label="Remover gol"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </section>

      {isFinished && canManage && (
        <details className="animate-fade-in-up overflow-hidden rounded-2xl border border-border bg-surface/70">
          <summary className="flex cursor-pointer list-none items-center justify-between p-4 text-xs font-bold uppercase tracking-wider text-muted">
            <span className="flex items-center gap-1.5"><History className="h-4 w-4" /> Histórico de correções</span>
            <span className="rounded-full bg-background/60 px-2 py-1 text-[9px]">Ver ({auditLog.length})</span>
          </summary>
          <div className="border-t border-border p-4 pt-3">
            {auditLog.length === 0 ? (
              <p className="text-xs text-muted">Nenhuma correção registrada nesta partida.</p>
            ) : (
              <div className="space-y-2">
              {auditLog.map((entry) => {
                const payload = entry.payload as Record<string, any>;
                const playerName = (id: unknown, empty = "sem assistência") => id
                  ? playerNameById.get(String(id)) || "Jogador"
                  : empty;
                const description = entry.action === "goal_event_added"
                  ? `Gol adicionado: ${playerName(payload.player_id)} · Assistência: ${playerName(payload.assist_player_id)}`
                  : entry.action === "goal_corrected"
                    ? `Gol de ${playerName(payload.player_id)} removido`
                    : entry.action === "goal_assist_corrected"
                      ? `Gol de ${playerName(payload.player_id)} · Assistência: ${playerName(payload.previous_assist_player_id)} → ${playerName(payload.assist_player_id)}`
                      : `Gol: ${playerName(payload.previous_player_id)} → ${playerName(payload.player_id)} · Assistência: ${playerName(payload.previous_assist_player_id)} → ${playerName(payload.assist_player_id)}`;
                return (
                  <div key={entry.id} className="rounded-xl bg-background/40 px-3 py-2.5">
                    <p className="text-xs font-bold text-foreground">{description}</p>
                    <p className="mt-1 text-[10px] font-semibold text-muted">
                      {entry.changedByName} · {new Date(entry.createdAt).toLocaleString("pt-BR")}
                    </p>
                  </div>
                );
              })}
              </div>
            )}
          </div>
        </details>
      )}

      {/* Substituições */}
      <MatchSubstitutionManager
        match={match}
        canManage={canManage}
        elapsedSeconds={getOfficialElapsedSeconds(
          getMatchTimerElapsedSeconds(timerState),
          match.eligibility_elapsed_offset_seconds || 0
        )}
      />

      {/* Botão de Encerrar Partida */}
      {!isFinished && canManage && (
        <div className="pt-6 animate-fade-in-up stagger-2">
          <button
            onClick={handleFinish}
            disabled={loading || goalOutboxItems.length > 0}
            className="w-full bg-surface border border-danger/30 hover:bg-danger/10 text-danger font-bold py-4 rounded-xl transition-all active:scale-[0.98] disabled:opacity-50 flex items-center justify-center gap-2"
          >
            <Trophy className="w-5 h-5" />
            {goalOutboxItems.length > 0 ? "Aguardando gols pendentes" : "Encerrar Partida"}
          </button>
        </div>
      )}

      {finishPrompt && canManage && !isFinished && (
        <div className="mobile-dialog-backdrop bg-background/85 animate-fade-in" role="dialog" aria-modal="true" aria-label="Encerrar partida">
          <div className="glass-card w-full max-w-sm space-y-4 p-5">
            <div className="flex items-start gap-3">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-accent/15 text-accent"><Trophy className="h-5 w-5" /></span>
              <div>
                <h3 className="text-base font-black text-foreground">Fim de jogo?</h3>
                <p className="mt-1 text-xs leading-relaxed text-muted">{finishPrompt}</p>
              </div>
            </div>
            <p className="text-[11px] text-muted">O placar deixa de aceitar gols ao encerrar. Você ainda poderá fazer correções como ADM.</p>
            <div className="grid grid-cols-2 gap-2">
              <button type="button" onClick={() => setFinishPrompt(null)} disabled={loading} className="rounded-xl border border-border bg-surface px-3 py-3 text-xs font-black text-foreground disabled:opacity-50">Continuar jogo</button>
              <button type="button" onClick={() => { setFinishPrompt(null); void finishCurrentMatch(); }} disabled={loading || goalOutboxItems.length > 0} className="rounded-xl bg-accent px-3 py-3 text-xs font-black text-background disabled:opacity-50">Encerrar e avançar</button>
            </div>
          </div>
        </div>
      )}

      {goalkeeperChangeTeamId && canManage && (!isFinished || correctionsUnlocked) && (
        <div className="mobile-dialog-backdrop bg-background/85 animate-fade-in" role="dialog" aria-modal="true" aria-label="Trocar goleiro">
          <div className="glass-card flex max-h-[85dvh] w-full max-w-sm flex-col overflow-hidden">
            <div className="flex shrink-0 items-center justify-between border-b border-border p-4">
              <div>
                <h3 className="text-sm font-black text-foreground">🧤 {isFinished ? "Corrigir goleiro" : "Trocar goleiro"}</h3>
                <p className="mt-1 text-[10px] text-muted">{isFinished ? "Quem foi o goleiro deste time? A correção vale para toda a partida e recalcula os scouts." : "Quem entra no gol agora? Os scouts seguem o período de cada goleiro."}</p>
              </div>
              <button type="button" onClick={() => setGoalkeeperChangeTeamId(null)} disabled={goalkeeperSaving} aria-label="Fechar troca de goleiro" className="rounded-lg p-2 text-muted disabled:opacity-50"><X className="h-5 w-5" /></button>
            </div>
            <div className="mobile-dialog-scroll min-h-0 flex-1 space-y-2 overflow-y-auto overscroll-contain p-4 pb-6">
              {error && <p role="alert" className="text-sm text-danger">{error}</p>}
              {!(match.match_players || []).some((entry: any) => entry.team_id === goalkeeperChangeTeamId && (isFinished || entry.is_active)) && (
                <p className="text-sm text-muted">Nenhum participante encontrado para este time nesta partida.</p>
              )}
              {(match.match_players || [])
                .filter((entry: any) => entry.team_id === goalkeeperChangeTeamId && (isFinished || entry.is_active))
                .map((entry: any) => {
                  const current = entry.player_id === goalkeeperByTeam[goalkeeperChangeTeamId];
                  return <button
                    key={entry.player_id}
                    type="button"
                    onClick={() => void handleChangeGoalkeeper(goalkeeperChangeTeamId, entry.player_id)}
                    disabled={current || goalkeeperSaving}
                    className={`flex w-full items-center gap-3 rounded-xl border p-3 text-left disabled:opacity-70 ${current ? "border-cyan-300/40 bg-cyan-300/10" : "border-border bg-surface hover:border-accent/50"}`}
                  >
                    <PlayerAvatar name={entry.player?.name || "Jogador"} avatarUrl={entry.player?.avatar_url} clickable={false} className="h-10 w-10 shrink-0 rounded-full bg-background text-xs font-bold" />
                    <span className="min-w-0 flex-1 truncate text-sm font-bold text-foreground">{entry.player?.name || "Jogador"}</span>
                    <span className="shrink-0 text-[10px] font-black text-accent">{current ? "🧤 No gol" : goalkeeperSaving ? "Salvando..." : "Colocar no gol"}</span>
                  </button>;
                })}
            </div>
          </div>
        </div>
      )}

      {/* MODAL DE REGISTRO DE GOL */}
      {goalEdit && canManage && (
        <div className="mobile-dialog-backdrop bg-background/85 backdrop-blur-sm animate-fade-in">
          <div className="glass-card flex max-h-[85dvh] w-full max-w-sm flex-col overflow-hidden animate-fade-in-up">
            <div className="flex shrink-0 items-center justify-between border-b border-border bg-surface p-4">
              <div><h3 className="font-bold text-foreground">Editar gol e assistência</h3></div>
              <button type="button" onClick={() => setGoalEdit(null)} className="text-muted hover:text-foreground" aria-label="Fechar edição"><X className="h-5 w-5" /></button>
            </div>
            <div className="mobile-dialog-scroll min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-4 pb-6 touch-pan-y" style={{ WebkitOverflowScrolling: "touch", touchAction: "pan-y" }}>
              {error && <p role="alert" className="text-sm text-danger">{error}</p>}
              <label className="block text-xs font-bold text-muted">
                Autor do gol
                <select value={goalEdit.scorerId} onChange={(event) => setGoalEdit((current) => current ? { ...current, scorerId: event.target.value, assistId: current.assistId === event.target.value ? null : current.assistId } : current)} className="mt-1.5 w-full rounded-xl border border-border bg-surface px-3 py-3 text-sm font-bold text-foreground">
                  {goalEditPlayers.map((entry: any) => <option key={entry.player_id} value={entry.player_id}>{entry.player?.name}</option>)}
                </select>
              </label>
              <label className="block text-xs font-bold text-muted">
                Assistência
                <select value={goalEdit.assistId || ""} onChange={(event) => setGoalEdit((current) => current ? { ...current, assistId: event.target.value || null } : current)} className="mt-1.5 w-full rounded-xl border border-border bg-surface px-3 py-3 text-sm font-bold text-foreground">
                  <option value="">Sem assistência</option>
                  {goalEditPlayers.filter((entry: any) => entry.player_id !== goalEdit.scorerId).map((entry: any) => <option key={entry.player_id} value={entry.player_id}>{entry.player?.name}</option>)}
                </select>
              </label>
              <button type="button" disabled={loading || (goalEdit.scorerId === goalEdit.event.player_id && goalEdit.assistId === (goalEdit.event.assist_player_id || null))} onClick={handleCorrectGoalEvent} className="w-full rounded-xl bg-accent px-4 py-3 text-sm font-black text-background transition-colors hover:bg-accent/90 disabled:opacity-50">
                Salvar correção
              </button>
            </div>
          </div>
        </div>
      )}

      {goalModal.open && canManage && (
        <div className="mobile-dialog-backdrop bg-background/85 backdrop-blur-sm animate-fade-in">
          <div className="glass-card flex max-h-[calc(100dvh-2rem-env(safe-area-inset-top)-env(safe-area-inset-bottom))] w-full max-w-sm flex-col overflow-hidden animate-fade-in-up sm:max-h-[85dvh]">
            <div className="flex shrink-0 items-center justify-between border-b border-border bg-surface p-4">
              <h3 className="font-bold text-foreground">
                {goalModal.isOwnGoal ? "Quem fez o gol contra?" : goalModal.scorerId ? "Quem deu o passe?" : "Quem fez o gol?"}
              </h3>
              <button
                onClick={() => setGoalModal({ open: false, teamId: "", scorerId: null, isOwnGoal: false })}
                className="text-muted hover:text-foreground"
                aria-label="Fechar modal"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="no-scrollbar min-h-0 flex-1 space-y-2 overflow-y-auto overscroll-contain p-4 pb-6">
              {goalModal.isOwnGoal ? (
                <>
                  <p className="rounded-xl border border-danger/30 bg-danger/10 p-3 text-xs font-semibold leading-relaxed text-danger">
                    Escolha o jogador do outro time que marcou contra. O gol entra no placar do time selecionado e o autor recebe o desconto configurado.
                  </p>
                  {opposingActivePlayers.map((tp: any) => (
                    <GoalPickerPlayerOption
                      key={tp.player_id}
                      entry={tp}
                      cosmetics={playerCosmetics}
                      isGoalkeeper={goalkeeperPlayerIds.has(tp.player_id)}
                      disabled={loading}
                      onClick={() => handleRegisterOwnGoal(tp.player_id)}
                      icon={<Football className="h-5 w-5" strokeWidth={1.8} />}
                      tone="danger"
                    />
                  ))}
                </>
              ) : !goalModal.scorerId ? (
                // SELECIONAR ARTILHEIRO
                <>
                  {!isFinished && <button
                    onClick={() => setGoalModal((current) => ({ ...current, isOwnGoal: true }))}
                    className="mb-2 flex w-full items-center justify-center gap-2 rounded-xl border border-danger/40 bg-danger/10 p-3 text-sm font-black text-danger transition-colors hover:bg-danger hover:text-background"
                  >
                    <Football className="h-5 w-5" /> Gol contra
                  </button>}
                  {activePlayers.map((tp: any) => (
                    <GoalPickerPlayerOption
                      key={tp.player_id}
                      entry={tp}
                      cosmetics={playerCosmetics}
                      isGoalkeeper={goalkeeperPlayerIds.has(tp.player_id)}
                      onClick={() => setGoalModal((p) => ({ ...p, scorerId: tp.player_id }))}
                      icon={<Football className="h-5 w-5" strokeWidth={1.8} />}
                    />
                  ))}
                </>
              ) : (
                // SELECIONAR ASSISTÊNCIA
                <>
                  <button
                    onClick={() => handleRegisterGoal(null)}
                    disabled={loading}
                    className="w-full p-4 bg-accent/20 border border-accent text-accent font-bold rounded-xl mb-4 hover:bg-accent hover:text-background transition-colors"
                  >
                    Sem assistência (Jogada Individual)
                  </button>

                  <p className="text-xs font-bold text-muted uppercase tracking-wider mb-2">
                    Com passe de:
                  </p>

                  {otherPlayers.map((tp: any) => (
                    <GoalPickerPlayerOption
                      key={tp.player_id}
                      entry={tp}
                      cosmetics={playerCosmetics}
                      isGoalkeeper={goalkeeperPlayerIds.has(tp.player_id)}
                      disabled={loading}
                      onClick={() => handleRegisterGoal(tp.player_id)}
                      icon={<Target className="h-5 w-5" strokeWidth={1.8} />}
                    />
                  ))}
                </>
              )}
            </div>
          </div>
        </div>
      )}
      {quickStart && canManage && (
        <QuickNextMatchModal
          suggestion={quickStart}
          onClose={() => router.replace(`/rodadas/${match.round_id}`)}
        />
      )}
    </div>
  );
}
