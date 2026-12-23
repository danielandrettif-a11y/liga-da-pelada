"use client";

import { useFormStatus } from "react-dom";

export function TournamentCreateButton() {
  const { pending } = useFormStatus();
  return <div aria-live="polite" className="space-y-2">
    <button type="submit" disabled={pending} className="w-full rounded-xl bg-accent p-3 text-sm font-black text-background disabled:cursor-wait disabled:opacity-70">
      {pending ? "Criando torneio..." : "Criar torneio"}
    </button>
    {pending && <p className="text-center text-xs text-muted">Aguarde enquanto salvamos os dados e enviamos a foto.</p>}
  </div>;
}
