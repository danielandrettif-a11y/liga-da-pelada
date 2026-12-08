"use client";

import { Minus, Plus } from "@/components/icons";

/** Keep an empty draft while typing; convert to a number only on submission. */
export function normalizeTournamentMinutes(value: string) {
  const digits = value.replace(/\D/g, "").replace(/^0+/, "");
  return digits.slice(0, 2);
}

export function TournamentMinutesInput({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const minutes = Number(value);
  const change = (delta: number) => onChange(String(Math.max(1, Math.min(90, (minutes || (delta > 0 ? 0 : 2)) + delta))));
  return <div className="flex h-12 min-w-0 items-center overflow-hidden rounded-xl border border-border bg-background focus-within:border-accent">
    <button type="button" aria-label="Diminuir duração" disabled={!value || minutes <= 1} onClick={() => change(-1)} className="grid h-full w-8 shrink-0 place-items-center text-muted transition-colors hover:text-accent disabled:opacity-30"><Minus className="size-4" /></button>
    <input aria-label="Tempo em minutos" type="text" inputMode="numeric" pattern="(?:[1-9]|[1-8][0-9]|90)" title="Informe de 1 a 90 minutos" required value={value} onChange={(event) => onChange(normalizeTournamentMinutes(event.target.value))} className="min-w-0 flex-1 border-0 bg-transparent p-0 text-center text-base font-black text-foreground outline-none" />
    <span className="shrink-0 text-[10px] font-bold text-muted">min</span>
    <button type="button" aria-label="Aumentar duração" disabled={minutes >= 90} onClick={() => change(1)} className="grid h-full w-8 shrink-0 place-items-center text-muted transition-colors hover:text-accent disabled:opacity-30"><Plus className="size-4" /></button>
  </div>;
}
