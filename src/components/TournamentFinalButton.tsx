"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

export function TournamentFinalButton({ openFinal, roundId }: { openFinal: () => Promise<{ error?: string }>; roundId: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState("");
  return <div>
    <button type="button" disabled={pending} className="w-full rounded-xl bg-accent px-4 py-3 text-sm font-black text-background disabled:opacity-50"
      onClick={() => startTransition(async () => {
        try {
          const result = await openFinal();
          if (result.error) setError(result.error);
          else router.push(`/rodadas/${roundId}/final`);
        } catch {
          setError("Não foi possível abrir a final.");
        }
      })}>{pending ? "Abrindo…" : "Preparar a final"}</button>
    {error && <p role="alert" className="text-xs text-warning">{error}</p>}
  </div>;
}
