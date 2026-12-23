"use client";
import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { cancelTournamentDraft, finishTournamentDraft, pickTournamentDraftPlayer } from "@/lib/actions/tournaments";

type Draft = { id: string; player_ids: string[]; captain_ids: string[]; picks: string[]; status: string; round_id: string | null };
export function TournamentDraftBoard({ draft, players, currentPlayerId, isAdmin }: { draft: Draft; players: { id: string; name: string }[]; currentPlayerId: string | null; isAdmin: boolean }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState("");
  useEffect(() => { const id = window.setInterval(() => router.refresh(), 5000); return () => window.clearInterval(id); }, [router]);
  const names = new Map(players.map(p => [p.id, p.name]));
  const n = draft.captain_ids.length;
  const slotFor = (i: number) => Math.floor(i / n) % 2 === 0 ? i % n : n - 1 - i % n;
  const nextSlot = slotFor(draft.picks.length);
  const mine = draft.status === "active" && draft.captain_ids[nextSlot] === currentPlayerId;
  const available = draft.player_ids.filter(id => !draft.captain_ids.includes(id) && !draft.picks.includes(id));
  return <main className="mx-auto max-w-xl space-y-4 pb-5"><header className="rounded-2xl border border-accent/30 bg-accent/10 p-4"><p className="text-xs font-black uppercase text-accent">Escolha dos times</p><h1 className="mt-1 text-2xl font-black">Draft do torneio</h1><p className="mt-2 text-sm text-muted">{draft.status === "completed" ? "Todas as escolhas foram feitas." : `Vez de ${names.get(draft.captain_ids[nextSlot]) || "capitão"} · Time ${nextSlot + 1}`}</p></header>
    <section className="grid grid-cols-2 gap-2">{draft.captain_ids.map((captain, slot) => <article key={captain} className="rounded-xl border border-border bg-surface p-3"><h2 className="text-xs font-black text-accent">Time {slot + 1}</h2><p className="mt-2 text-sm font-bold">👑 {names.get(captain) || "Capitão"}</p>{draft.picks.filter((_, i) => slotFor(i) === slot).map(id => <p key={id} className="mt-1 text-xs text-muted">{names.get(id) || "Jogador"}</p>)}</article>)}</section>
    {draft.status === "active" && <section className="rounded-2xl border border-border bg-surface p-4"><h2 className="font-black">Jogadores disponíveis</h2><p className="mt-1 text-xs text-muted">{mine ? "Sua vez: escolha um jogador." : "Aguarde o capitão da vez."}</p><ul className="mt-3 divide-y divide-border">{available.map(id => <li key={id} className="flex items-center gap-2 py-2"><span className="min-w-0 flex-1 text-sm font-bold">{names.get(id) || "Jogador"}</span><button type="button" disabled={!mine || pending} onClick={() => startTransition(async () => { setError(""); try { const result=await pickTournamentDraftPlayer(draft.id,id); if(result.error) setError(result.error); router.refresh(); } catch {setError("Não foi possível registrar a escolha.");} })} className="rounded-lg border border-accent px-3 py-2 text-xs font-black text-accent disabled:opacity-30">Escolher</button></li>)}</ul></section>}
    {draft.status === "completed" && isAdmin && <button disabled={pending} onClick={() => startTransition(async () => { setError(""); try { const result=await finishTournamentDraft(draft.id); if(result.roundId) router.replace(`/rodadas/${result.roundId}`); else setError(result.error || "Não foi possível confirmar."); } catch {setError("Não foi possível confirmar.");} })} className="min-h-12 w-full rounded-xl bg-accent font-black text-background disabled:opacity-50">{pending ? "Confirmando…" : "Confirmar times e criar torneio"}</button>}
    {draft.status === "completed" && !isAdmin && <p className="text-sm text-muted">Aguarde o administrador confirmar os times.</p>}
    {isAdmin && <button type="button" disabled={pending} onClick={() => { if (!window.confirm("Cancelar o draft e apagar as escolhas feitas?")) return; startTransition(async () => { try { const result=await cancelTournamentDraft(draft.id); if(result.error) setError(result.error); else router.replace("/mais/torneios?etapa=sorteio"); } catch {setError("Não foi possível cancelar o draft.");} }); }} className="w-full rounded-xl border border-border p-3 text-sm font-bold text-muted disabled:opacity-50">Cancelar draft</button>}
    {error && <p role="alert" className="text-sm text-warning">{error}</p>}
  </main>;
}
