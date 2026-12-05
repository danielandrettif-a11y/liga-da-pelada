"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

export function TournamentFinalButton({ openFinal }: { openFinal: () => Promise<{ error?: string }> }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState("");
  return <div>
    <button type="button" disabled={pending} className="rounded-xl bg-accent px-4 py-2 text-sm font-bold text-background"
      onClick={() => startTransition(async () => {
        try {
          const result = await openFinal();
          if (result.error) setError(result.error);
          else router.refresh();
        } catch {
          setError("Não foi possível abrir a final.");
        }
      })}>{pending ? "Abrindo…" : "Encerrar classificação e abrir final"}</button>
    {error && <p role="alert" className="text-xs text-warning">{error}</p>}
  </div>;
}
