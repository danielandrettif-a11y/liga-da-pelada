"use client";

import { useState } from "react";
import { Check, Plus, Search, Users } from "@/components/icons";
import { PlayerAvatar } from "@/components/PlayerAvatar";

const TEAM_COLORS = ["#22c55e", "#3b82f6", "#ef4444", "#eab308", "#a855f7", "#f97316"];
type Player = { id: string; name: string; avatar_url?: string | null };

export function TournamentManualBuilder({ players, teamCount, teamSize, assignments, onChange, pending, onConfirm, onBack }: {
  players: Player[];
  teamCount: number;
  teamSize: number;
  assignments: Record<string, number>;
  onChange: (assignments: Record<string, number>) => void;
  pending: boolean;
  onConfirm: () => void;
  onBack: () => void;
}) {
  const [activeTeam, setActiveTeam] = useState(0);
  const [search, setSearch] = useState("");
  const [notice, setNotice] = useState("");
  const selected = players.filter((player) => assignments[player.id] === activeTeam);
  const assigned = players.filter((player) => assignments[player.id] !== undefined).length;
  const filter = (value: string) => value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("pt-BR").trim();
  const available = players.filter((player) => filter(player.name).includes(filter(search)));
  const full = selected.length >= teamSize;
  const sizes = Array.from({ length: teamCount }, (_, index) => players.filter((player) => assignments[player.id] === index).length);
  const ready = assigned === players.length && sizes.every((size) => size >= teamSize - 1 && size <= teamSize) && Math.max(...sizes) - Math.min(...sizes) <= 1;
  const changePlayer = (player: Player) => {
    const oldTeam = assignments[player.id];
    if (oldTeam === activeTeam) {
      const next = { ...assignments }; delete next[player.id]; onChange(next);
      setNotice(`${player.name} saiu do Time ${activeTeam + 1}.`);
      return;
    }
    if (full) { setNotice(`O Time ${activeTeam + 1} já tem ${teamSize} jogadores. Retire alguém antes de adicionar.`); return; }
    onChange({ ...assignments, [player.id]: activeTeam });
    setNotice(oldTeam === undefined ? `${player.name} entrou no Time ${activeTeam + 1}.` : `${player.name} foi movido do Time ${oldTeam + 1} para o Time ${activeTeam + 1}.`);
  };

  return <div className="mt-4 space-y-4">
    <div><div className="flex items-center justify-between gap-2"><p className="text-xs font-bold text-muted">1. Escolha um time</p><p className="text-xs font-black text-accent">{assigned}/{players.length} distribuídos</p></div>
      <div role="group" aria-label="Selecionar time" className="-mx-1 mt-2 flex gap-2 overflow-x-auto px-1 pb-2">{sizes.map((size, index) => <button key={index} type="button" disabled={pending} aria-pressed={activeTeam === index} onClick={() => { setActiveTeam(index); setNotice(""); }} className={`flex min-w-[92px] shrink-0 items-center gap-2 rounded-xl border px-2.5 py-2 text-left transition-colors ${activeTeam === index ? "border-accent bg-accent/10" : "border-border bg-background"}`}>
        <span className="grid size-7 shrink-0 place-items-center rounded-full border-2 text-[11px] font-black" style={{ borderColor: TEAM_COLORS[index], color: TEAM_COLORS[index] }}>{String.fromCharCode(65 + index)}</span>
        <span><span className="block whitespace-nowrap text-xs font-black">Time {index + 1}</span><span className="block text-[10px] font-semibold text-muted">{size}/{teamSize} jogadores</span></span>
      </button>)}</div>
    </div>
    <section aria-label={`Escalação do Time ${activeTeam + 1}`} className="relative overflow-hidden rounded-2xl border border-white/20 p-3" style={{ background: "repeating-linear-gradient(90deg,#0d5b32 0,#0d5b32 36px,#0b512c 36px,#0b512c 72px)" }}>
      <div aria-hidden="true" className="pointer-events-none absolute inset-2 rounded-sm border border-white/25" />
      <div aria-hidden="true" className="pointer-events-none absolute inset-y-2 left-1/2 w-px bg-white/25" />
      <div aria-hidden="true" className="pointer-events-none absolute left-1/2 top-1/2 size-12 -translate-x-1/2 -translate-y-1/2 rounded-full border border-white/25" />
      <div className="relative flex items-center justify-between gap-2"><h3 className="rounded-lg bg-black/55 px-2 py-1 text-xs font-black text-white">Time {activeTeam + 1}</h3><span className="rounded-lg bg-black/55 px-2 py-1 text-[10px] font-bold text-white">{selected.length}/{teamSize} vagas</span></div>
      <div className="relative flex min-h-28 flex-wrap content-center justify-center gap-2 py-3">{selected.length ? selected.map((player) => <button type="button" key={player.id} disabled={pending} onClick={() => changePlayer(player)} aria-label={`Retirar ${player.name} do Time ${activeTeam + 1}`} className="flex w-[4.4rem] flex-col items-center gap-1 rounded-lg p-1 text-center focus-visible:outline-2 focus-visible:outline-accent"><PlayerAvatar name={player.name} avatarUrl={player.avatar_url} clickable={false} className="size-9 shrink-0 overflow-hidden rounded-full border-2 border-white bg-background text-xs font-black text-accent" imageClassName="object-cover" /><span className="w-full truncate rounded bg-black/70 px-1 py-0.5 text-[10px] font-bold text-white">{player.name}</span></button>) : <div className="self-center rounded-xl bg-black/45 px-4 py-3 text-center text-xs font-bold text-white">Toque nos jogadores abaixo<br /><span className="font-normal text-white/75">para escalar este time</span></div>}</div>
    </section>
    <div><div className="flex items-center justify-between gap-2"><p className="text-xs font-bold text-muted">2. Toque para escalar</p><span className="text-[10px] text-muted">{players.length - assigned} sem time</span></div>
      <label className="relative mt-2 block"><span className="sr-only">Buscar jogador</span><Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" /><input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Buscar jogador" className="h-11 w-full min-w-0 rounded-xl border border-border bg-background pl-9 pr-3 text-base outline-none focus:border-accent" /></label>
      <p className="mt-2 text-[11px] leading-relaxed text-muted">Toque para adicionar ou retirar. Toque em alguém de outro time para movê-lo.</p>
      {full && <p className="mt-2 rounded-lg bg-accent/10 p-2 text-xs font-bold text-accent">Time completo. Escolha outro time ou retire um jogador.</p>}
      <div className="mt-2 grid grid-cols-2 gap-2">{available.map((player) => { const assignedTeam = assignments[player.id]; const isSelected = assignedTeam === activeTeam; return <button key={player.id} type="button" disabled={pending} aria-pressed={isSelected} onClick={() => changePlayer(player)} className={`flex min-h-14 min-w-0 items-center gap-2 rounded-xl border p-2 text-left transition-colors ${isSelected ? "border-accent/60 bg-accent/10" : "border-border bg-background"}`}>
        <PlayerAvatar name={player.name} avatarUrl={player.avatar_url} clickable={false} className="size-8 shrink-0 overflow-hidden rounded-full bg-surface text-[10px] font-black text-accent" imageClassName="object-cover" />
        <span className="min-w-0 flex-1"><span className="block truncate text-xs font-black">{player.name}</span><span className="mt-0.5 block text-[10px] text-muted">{assignedTeam === undefined ? "Sem time" : `Time ${assignedTeam + 1}`}</span></span>
        {isSelected ? <Check aria-hidden="true" className="size-4 shrink-0 text-accent" /> : <Plus aria-hidden="true" className="size-4 shrink-0 text-muted" />}
      </button>; })}</div>
      {!available.length && <p className="py-4 text-center text-xs text-muted">Nenhum jogador encontrado.</p>}
      <p aria-live="polite" className="sr-only">{notice}</p>{notice && <p aria-hidden="true" className="mt-2 text-xs font-semibold text-accent">{notice}</p>}
    </div>
    <div className="sticky bottom-0 -mx-1 rounded-2xl border border-border bg-background/95 p-3 shadow-lg backdrop-blur"><p className="mb-2 text-center text-[11px] text-muted">{ready ? "Times prontos para confirmar." : `Distribua todos: cada time deve ter ${teamSize - 1} ou ${teamSize} jogadores.`}</p><button type="button" disabled={pending || !ready} onClick={onConfirm} className="min-h-12 w-full rounded-xl bg-accent font-black text-background disabled:opacity-40">{pending ? "Criando…" : "Confirmar times"}</button><button type="button" disabled={pending} onClick={onBack} className="mt-1 w-full p-2 text-sm font-bold text-accent">Voltar às opções</button></div>
  </div>;
}
