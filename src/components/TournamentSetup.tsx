"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition, type FormEvent } from "react";
import { CalendarDays, Check, ChevronDown, Plus, Search, Trophy, Users } from "@/components/icons";
import { TournamentMinutesInput } from "@/components/TournamentMinutesInput";
import { createTournament, startTournamentDraft } from "@/lib/actions/tournaments";
import { setTournamentRating } from "@/lib/actions/tournament-ratings";
import { importGuestRosterNames } from "@/app/admin/importar-lista/actions";

type Callup = { id: string; date: string; ids: string[]; teamCount: number; teamSize: number };

const fieldClass = "mt-2 min-h-12 w-full min-w-0 rounded-xl border border-border bg-background px-3 text-base text-foreground focus-visible:border-accent focus-visible:outline-none";

export function TournamentSetup({ players, ratings, callups, initialCallup, initialDate, initialDuration, initialGoals }: {
  players: { id: string; name: string; is_competitive_profile_complete?: boolean }[];
  ratings: Record<string, number>;
  callups: Callup[];
  initialCallup: string;
  initialDate?: string | null;
  initialDuration: number;
  initialGoals: number;
}) {
  const router = useRouter();
  const initial = callups.find((item) => item.id === initialCallup);
  const [callupId, setCallupId] = useState(initial?.id || "");
  const [date, setDate] = useState(initial?.date || initialDate || new Date().toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" }));
  const [teamCount, setTeamCount] = useState(initial?.teamCount || 3);
  const [duration, setDuration] = useState(String(initialDuration));
  const [goals, setGoals] = useState(initialGoals);
  const [teamSize, setTeamSize] = useState(initial?.teamSize || 5);
  const [selected, setSelected] = useState<string[]>([]);
  const [savedRatings, setSavedRatings] = useState<Record<string, number>>({});
  const [savingRating, setSavingRating] = useState<string | null>(null);
  const [ratingError, setRatingError] = useState<{ playerId: string; message: string } | null>(null);
  const [search, setSearch] = useState("");
  const [addingPlayers, setAddingPlayers] = useState(false);
  const [newNames, setNewNames] = useState("");
  const [playerStatus, setPlayerStatus] = useState<{ error?: string; message?: string }>({});
  const [importing, startImport] = useTransition();
  const [error, setError] = useState("");
  const [showDrawModes, setShowDrawModes] = useState(false);
  const [manualMode, setManualMode] = useState(false);
  const [captainMode, setCaptainMode] = useState(false);
  const [captains, setCaptains] = useState<string[]>([]);
  const [assignments, setAssignments] = useState<Record<string, number>>({});
  const [pending, startTransition] = useTransition();
  const request = useRef<string | null>(null);
  useEffect(() => {
    if (!showDrawModes) return;
    const previous = document.body.style.overflow;
    const focused = document.activeElement as HTMLElement | null;
    document.body.style.overflow = "hidden";
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape" && !pending) setShowDrawModes(false); };
    document.addEventListener("keydown", onKey);
    return () => { document.body.style.overflow = previous; document.removeEventListener("keydown", onKey); focused?.focus(); };
  }, [showDrawModes, pending]);

  const source = callups.find((item) => item.id === callupId);
  const roster = source ? players.filter((player) => source.ids.includes(player.id)) : players;
  const searchKey = normalizeName(search);
  const visible = roster.filter((player) => normalizeName(player.name).includes(searchKey));
  const playerRatings = { ...ratings, ...savedRatings };
  const presentIds = selected.filter((id) => roster.some((player) => player.id === id));
  const presentCount = presentIds.length;
  const missing = presentIds.filter((id) => !playerRatings[id]).length;
  const minimum = teamCount * (teamSize - 1);
  const capacity = teamCount * teamSize;
  const sizeHint = presentCount < minimum ? `Marque pelo menos ${minimum} presentes.`
    : presentCount > capacity ? `O formato comporta até ${capacity} jogadores.` : null;
  const readiness = sizeHint || "Escolha como formar os times.";

  function changeSource(value: string) {
    const next = callups.find((item) => item.id === value);
    setCallupId(value);
    setSelected([]);
    setSearch("");
    setError("");
    if (next) {
      setDate(next.date);
      setTeamCount(next.teamCount);
      setTeamSize(next.teamSize);
    }
  }

  async function saveRating(playerId: string, stars: number) {
    setSavingRating(playerId);
    setRatingError(null);
    try {
      const result = await setTournamentRating(playerId, stars);
      if (!result.success) throw new Error(result.error || "Não foi possível salvar a nota.");
      setSavedRatings((current) => ({ ...current, [playerId]: stars }));
    } catch (cause) {
      setRatingError({ playerId, message: cause instanceof Error ? cause.message : "Não foi possível salvar a nota." });
    } finally {
      setSavingRating(null);
    }
  }

  function addPlayers() {
    setPlayerStatus({});
    startImport(async () => {
      try {
        const result = await importGuestRosterNames(newNames);
        if (result.error) {
          setPlayerStatus({ error: result.error === "count" ? "Informe de 1 a 100 nomes, um por linha." : "Não foi possível adicionar os jogadores." });
          return;
        }
        setPlayerStatus({ message: result.count ? `${result.count} ${result.count === 1 ? "jogador adicionado" : "jogadores adicionados"}.` : "Esses nomes já estão no elenco." });
        setNewNames("");
        setSearch("");
        setAddingPlayers(false);
        router.refresh();
      } catch {
        setPlayerStatus({ error: "Não foi possível confirmar a inclusão. Tente novamente." });
      }
    });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sizeHint || savingRating || importing) return;
    setError(""); setManualMode(false); setCaptainMode(false); setCaptains([]); setAssignments({}); setShowDrawModes(true);
  }

  function formTeams(mode: "balanced" | "random" | "manual") {
    if (sizeHint || savingRating || importing || (mode === "balanced" && missing)) return;
    const teams = mode === "manual" ? Array.from({ length: teamCount }, (_, index) => presentIds.filter((id) => assignments[id] === index)) : undefined;
    if (mode === "manual" && (presentIds.some((id) => assignments[id] === undefined) || teams!.some((team) => team.length < teamSize - 1 || team.length > teamSize) || Math.max(...teams!.map(t => t.length)) - Math.min(...teams!.map(t => t.length)) > 1)) {
      setError(`Distribua todos os jogadores: cada time precisa de ${teamSize - 1} a ${teamSize} jogadores, com diferença máxima de um.`); return;
    }
    setError("");
    request.current ??= crypto.randomUUID();
    const requestId = request.current;
    startTransition(async () => {
      try {
        const result = await createTournament({ playerIds: presentIds, teamCount, teamSize, date, duration: Number(duration), goals, requestId, callupId: callupId || null, mode, teams });
        if (result.roundId) router.replace(`/rodadas/${result.roundId}`);
        else setError(result.error || "Não foi possível criar o torneio.");
      } catch {
        setError("Não foi possível confirmar a criação. Tente novamente.");
      }
    });
  }

  function startDraft() {
    if (captains.length !== teamCount || Array.from({ length: teamCount }, (_, index) => captains[index]).some(id => !id) || new Set(captains).size !== teamCount) { setError("Escolha um capitão diferente para cada time."); return; }
    setError(""); request.current ??= crypto.randomUUID();
    const requestId = request.current;
    startTransition(async () => {
      try {
        const result = await startTournamentDraft({ playerIds: presentIds, captains, teamSize, date, requestId, duration: Number(duration), goals, callupId: callupId || null });
        if (result.draftId) router.replace("/torneio/draft"); else setError(result.error || "Não foi possível iniciar o draft.");
      } catch { setError("Não foi possível iniciar o draft."); }
    });
  }

  return (
    <form className="grid items-start gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)]" onSubmit={submit}>
      <fieldset disabled={pending} className="min-w-0 space-y-4 overflow-hidden rounded-2xl border border-border bg-surface p-4 sm:p-5">
        <legend className="sr-only">Formato do torneio</legend>
        <div className="flex items-center gap-3">
          <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-accent/15 text-accent"><CalendarDays className="size-5" /></span>
          <div><p className="text-[10px] font-black uppercase tracking-[.15em] text-accent">Preparação</p><h2 className="mt-0.5 text-base font-black">Formato do torneio</h2></div>
        </div>
        <div className="min-w-0 overflow-hidden rounded-xl border border-border bg-background/60 p-3">
          <label htmlFor="tournament-date" className="block text-xs font-bold text-muted">Data do torneio</label>
          <div className="mt-1 min-w-0 overflow-hidden">
            <input id="tournament-date" type="date" required disabled={Boolean(source || initialDate)} value={date} onChange={(event) => setDate(event.target.value)}
              className="block h-11 w-full min-w-0 max-w-full appearance-none box-border rounded-lg border border-border bg-background px-3 text-base font-bold text-foreground [color-scheme:dark] disabled:opacity-80" />
          </div>
        </div>
        <div className="rounded-xl border border-accent/15 bg-accent/[.035] p-3">
          <div className="mb-3 flex items-center justify-between gap-2"><h3 className="text-xs font-black uppercase tracking-wide text-accent">Times e jogadores</h3><span className="rounded-md bg-accent/10 px-2 py-1 text-[10px] font-bold text-accent">Até {capacity} vagas</span></div>
          <div className="grid min-w-0 grid-cols-2 gap-3">
            <label className="block min-w-0 text-xs font-bold text-muted">Times
              <span className="relative mt-1.5 block"><select value={teamCount} onChange={(event) => setTeamCount(Number(event.target.value))} className="h-12 w-full min-w-0 appearance-none rounded-xl border border-border bg-background pl-3 pr-8 text-base font-black text-foreground focus-visible:border-accent focus-visible:outline-none">{[2, 3, 4, 5, 6].map((count) => <option key={count} value={count}>{count} times</option>)}</select><ChevronDown aria-hidden="true" className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-accent" /></span>
            </label>
            <label className="block min-w-0 text-xs font-bold text-muted">Jogadores por time
              <span className="relative mt-1.5 block"><select value={teamSize} onChange={(event) => setTeamSize(Number(event.target.value))} className="h-12 w-full min-w-0 appearance-none rounded-xl border border-border bg-background pl-3 pr-8 text-base font-black text-foreground focus-visible:border-accent focus-visible:outline-none">{[5, 6, 7, 8, 9, 10].map((size) => <option key={size} value={size}>{size} jogadores</option>)}</select><ChevronDown aria-hidden="true" className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-accent" /></span>
            </label>
          </div>
        </div>
        <div className="rounded-xl border border-border bg-background/40 p-3">
          <h3 className="mb-3 text-xs font-black uppercase tracking-wide text-foreground">Regras das partidas</h3>
          <div className="grid min-w-0 grid-cols-2 gap-3">
            <div className="min-w-0"><span className="mb-1.5 block text-xs font-bold text-muted">Tempo</span><TournamentMinutesInput value={duration} onChange={setDuration} /></div>
            <label className="block min-w-0 text-xs font-bold text-muted">Gols para vencer
              <span className="relative mt-1.5 block"><select value={goals} onChange={(event) => setGoals(Number(event.target.value))} className="h-12 w-full min-w-0 appearance-none rounded-xl border border-border bg-background pl-3 pr-8 text-base font-black text-foreground focus-visible:border-accent focus-visible:outline-none"><option value={0}>Sem limite</option>{Array.from({ length: 20 }, (_, i) => <option key={i + 1} value={i + 1}>{i + 1} {i === 0 ? "gol" : "gols"}</option>)}</select><ChevronDown aria-hidden="true" className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-accent" /></span>
            </label>
          </div>
          <p className="mt-3 text-[11px] leading-relaxed text-muted">Você pode ajustar essas regras depois, nas configurações.</p>
        </div>
        {callups.length > 0 ? (
          <label className="block text-sm font-bold text-muted">
            Lista de jogadores
            <select value={callupId} onChange={(event) => changeSource(event.target.value)} className={fieldClass}>
              <option value="">Elenco do torneio</option>
              {callups.map((item) => <option key={item.id} value={item.id}>{item.date.split("-").reverse().join("/")} · {item.ids.length} confirmados</option>)}
            </select>
          </label>
        ) : null}
      </fieldset>

      <fieldset disabled={pending} className="min-w-0 rounded-2xl border border-border bg-surface">
        <legend className="sr-only">Presença e avaliações</legend>
        <div className="space-y-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-3">
              <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-accent/10 text-accent"><Users className="size-5" /></span>
              <div>
                <h2 className="text-base font-black">Presença e notas</h2>
                <p className="text-xs text-muted">{presentCount} de {roster.length} presentes</p>
              </div>
            </div>
            <button type="button" aria-expanded={addingPlayers} aria-controls="add-tournament-players" onClick={() => setAddingPlayers((open) => !open)}
              className="inline-flex min-h-10 items-center gap-1.5 rounded-xl border border-border px-3 text-xs font-bold text-accent">
              <Plus className="size-4" /> Adicionar
            </button>
          </div>
          {addingPlayers && <div id="add-tournament-players" className="space-y-2 rounded-xl border border-border bg-background p-3">
            <label className="block text-sm font-bold text-muted">
              Um nome por linha
              <textarea rows={3} maxLength={12000} value={newNames} onChange={(event) => setNewNames(event.target.value)} className={`${fieldClass} py-2`} />
            </label>
            <button type="button" disabled={!newNames.trim() || importing} onClick={addPlayers} className="min-h-10 rounded-lg bg-accent px-3 text-sm font-bold text-background disabled:opacity-50">
              {importing ? "Adicionando…" : "Adicionar ao elenco"}
            </button>
          </div>}
          {playerStatus.error && <p role="alert" className="text-xs text-warning">{playerStatus.error}</p>}
          {playerStatus.message && <p role="status" className="text-xs text-accent">{playerStatus.message}</p>}
          <label className="relative block">
            <span className="sr-only">Buscar jogador</span>
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" />
            <input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Buscar jogador"
              className={`${fieldClass} mt-0 pl-9`} />
          </label>
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-muted">Marque os presentes e dê uma nota de 1 a 5.</span>
            {roster.length > 0 && <button type="button" onClick={() => setSelected(presentCount === roster.length ? [] : roster.map((player) => player.id))}
              className="min-h-9 font-bold text-accent">
              {presentCount === roster.length ? "Desmarcar todos" : "Marcar todos"}
            </button>}
          </div>
        </div>
        {visible.length ? <ul className="divide-y divide-border border-t border-border">
          {visible.map((player) => {
            const isPresent = presentIds.includes(player.id);
            const stars = playerRatings[player.id];
            return <li key={player.id} className={`px-4 py-1 ${isPresent ? "bg-accent/[.04]" : ""}`}>
              <div className="flex min-w-0 items-center gap-2">
                <label className="relative flex min-h-12 min-w-0 flex-1 cursor-pointer items-center gap-3 text-sm font-semibold">
                  <input type="checkbox" className="peer sr-only" checked={isPresent} onChange={(event) => setSelected((current) =>
                    event.target.checked ? [...current, player.id] : current.filter((id) => id !== player.id))}
                  />
                  <span className="grid size-6 shrink-0 place-items-center rounded-md border border-muted/60 peer-checked:border-accent peer-checked:bg-accent peer-focus-visible:ring-2 peer-focus-visible:ring-accent peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-background">
                    {isPresent && <Check className="size-4 text-background" aria-hidden="true" />}
                  </span>
                  <span className="break-words [overflow-wrap:anywhere]">{player.name}</span>
                </label>
                <div className="relative shrink-0">
                  <select aria-label={`Nota de ${player.name}`} value={stars || ""} disabled={savingRating !== null}
                    onChange={(event) => void saveRating(player.id, Number(event.target.value))}
                    className={`min-h-10 appearance-none rounded-lg border border-border bg-background py-1 pl-2 pr-7 text-base font-semibold ${stars ? "text-accent" : "text-muted"}`}>
                    <option value="" disabled>{savingRating === player.id ? "Salvando…" : "Dar nota"}</option>
                    {[1, 2, 3, 4, 5].map((rating) => <option key={rating} value={rating}>{rating} ★</option>)}
                  </select>
                  <ChevronDown className="pointer-events-none absolute right-2 top-1/2 size-3 -translate-y-1/2 text-muted" aria-hidden="true" />
                </div>
              </div>
              {ratingError?.playerId === player.id && <p role="alert" className="pb-2 text-xs text-warning">{ratingError.message}</p>}
            </li>;
          })}
        </ul> : <p className="border-t border-border p-4 text-sm text-muted">{roster.length ? "Nenhum jogador encontrado." : "Adicione jogadores para montar os times."}</p>}
      </fieldset>

      <div className="sticky bottom-[calc(var(--bottom-nav-height)+env(safe-area-inset-bottom)+.5rem)] z-20 rounded-2xl border border-border bg-background/95 p-3 shadow-lg backdrop-blur md:col-span-2">
        <p id="tournament-readiness" aria-live="polite" className="mb-2 text-center text-xs font-semibold text-muted">{readiness}</p>
        <button type="submit" aria-describedby="tournament-readiness" disabled={Boolean(sizeHint || savingRating || pending || importing)}
          className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-accent px-3 font-black text-background disabled:opacity-50">
          <Trophy className="size-4" /> {pending ? "Sorteando…" : "Sortear e criar torneio"}
        </button>
        {error && <p role="alert" className="mt-2 text-center text-sm text-warning">{error}</p>}
      </div>
      {showDrawModes && <div className="fixed inset-0 z-[200] flex items-end justify-center bg-black/75 p-3 sm:items-center" role="presentation" onClick={() => { if (!pending) setShowDrawModes(false); }}>
        <section role="dialog" aria-modal="true" aria-labelledby="draw-mode-title" className="max-h-[90dvh] w-full max-w-lg overflow-y-auto rounded-3xl border border-border bg-surface p-4 shadow-2xl" onClick={(event) => event.stopPropagation()}>
          <div className="flex items-center justify-between gap-3"><div><p className="text-[10px] font-black uppercase tracking-widest text-accent">Montar os times</p><h2 id="draw-mode-title" className="mt-1 text-xl font-black">{manualMode ? "Distribuição manual" : captainMode ? "Escolher capitães" : "Como vamos jogar?"}</h2></div><button type="button" disabled={pending} onClick={() => setShowDrawModes(false)} className="grid size-10 place-items-center rounded-xl bg-background text-xl" aria-label="Fechar" autoFocus>×</button></div>
          {captainMode ? <div className="mt-4 space-y-3"><p className="text-xs text-muted">Escolha um capitão com conta e perfil completo para cada time. Cada capitão escolherá os jogadores pela própria conta.</p>
            {Array.from({length:teamCount}, (_, index) => <label key={index} className="block text-sm font-bold">Capitão do time {index+1}<select value={captains[index] || ""} onChange={event => setCaptains(current => { const next=[...current]; next[index]=event.target.value; return next; })} className="mt-1 min-h-11 w-full rounded-xl border border-border bg-background p-2 text-sm"><option value="">Escolher capitão</option>{roster.filter(p => presentIds.includes(p.id) && p.is_competitive_profile_complete).map(p => <option key={p.id} value={p.id} disabled={captains.some((id,i) => id === p.id && i !== index)}>{p.name}</option>)}</select></label>)}
            <button type="button" disabled={pending} onClick={startDraft} className="min-h-12 w-full rounded-xl bg-accent font-black text-background disabled:opacity-50">{pending ? "Iniciando…" : "Iniciar draft"}</button><button type="button" onClick={() => {setCaptainMode(false);setError("");}} className="w-full p-2 text-sm font-bold text-accent">Voltar às opções</button>
          </div> : manualMode ? <div className="mt-4 space-y-3"><p className="text-xs text-muted">Escolha o time de cada presente. Cada equipe deve ter entre {teamSize - 1} e {teamSize} jogadores.</p>
            <div className="flex flex-wrap gap-2">{Array.from({length:teamCount}, (_, index) => <span key={index} className="rounded-lg bg-background p-2 text-xs font-bold">Time {index + 1} · {presentIds.filter(id => assignments[id] === index).length}</span>)}</div>
            <div className="divide-y divide-border">{roster.filter(player => presentIds.includes(player.id)).map(player => <label key={player.id} className="flex items-center gap-2 py-2 text-sm font-bold"><span className="min-w-0 flex-1 break-words">{player.name}</span><select aria-label={`Time de ${player.name}`} value={assignments[player.id] ?? ""} onChange={event => setAssignments(current => ({...current, [player.id]: Number(event.target.value)}))} className="max-w-[48%] rounded-lg border border-border bg-background p-2 text-sm"><option value="" disabled>Escolher</option>{Array.from({length:teamCount}, (_, index) => <option key={index} value={index}>Time {index + 1}</option>)}</select></label>)}</div>
            <button type="button" disabled={pending} onClick={() => formTeams("manual")} className="min-h-12 w-full rounded-xl bg-accent font-black text-background disabled:opacity-50">{pending ? "Criando…" : "Confirmar times"}</button><button type="button" onClick={() => {setManualMode(false);setError("");}} className="w-full p-2 text-sm font-bold text-accent">Voltar às opções</button>
          </div> : <div className="mt-4 space-y-2">
            <button type="button" disabled={Boolean(missing || pending)} onClick={() => formTeams("balanced")} className="w-full rounded-xl border border-border bg-background p-3 text-left disabled:opacity-45"><span className="block text-sm font-black">⭐ Sorteio equilibrado</span><span className="mt-1 block text-xs text-muted">{missing ? `Faltam estrelas para ${missing} ${missing === 1 ? "jogador" : "jogadores"}.` : "Distribui as estrelas entre os times."}</span></button>
            <button type="button" disabled={pending} onClick={() => formTeams("random")} className="w-full rounded-xl border border-border bg-background p-3 text-left"><span className="block text-sm font-black">🎲 Sorteio aleatório</span><span className="mt-1 block text-xs text-muted">Divide os jogadores sem precisar de estrelas.</span></button>
            <button type="button" disabled={pending} onClick={() => {setCaptainMode(true);setError("");}} className="w-full rounded-xl border border-border bg-background p-3 text-left"><span className="block text-sm font-black">👑 Draft</span><span className="mt-1 block text-xs text-muted">Capitães escolhem jogadores.</span></button>
            <button type="button" disabled={pending} onClick={() => {setManualMode(true);setError("");}} className="w-full rounded-xl border border-border bg-background p-3 text-left"><span className="block text-sm font-black">✋ Manual</span><span className="mt-1 block text-xs text-muted">O ADM escolhe o time de cada jogador.</span></button>
          </div>}
          {error && <p role="alert" className="mt-3 text-sm text-warning">{error}</p>}
        </section>
      </div>}
    </form>
  );
}

function normalizeName(value: string) {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLocaleLowerCase("pt-BR");
}
