"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { setTournamentAdmin } from "@/lib/actions/tournament-admins";

export type TournamentMember = { userId: string; name: string; role: "admin" | "player" };

export function TournamentAdminManager({ members, currentUserId }: { members: TournamentMember[]; currentUserId: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState("");
  return <div className="space-y-2">
    {members.map((member) => <article key={member.userId} className="glass-card flex items-center gap-3 p-4">
      <div className="min-w-0 flex-1"><p className="truncate text-sm font-bold">{member.name}</p>
        <p className="mt-1 text-xs text-muted">{member.role === "admin" ? "Administrador" : "Participante"}{member.userId === currentUserId ? " · Você" : ""}</p>
      </div>
      {member.userId !== currentUserId && <button type="button" disabled={pending} className="rounded-xl border border-accent/35 px-3 py-2 text-xs font-bold text-accent disabled:opacity-50"
        onClick={() => startTransition(async () => {
          setMessage("");
          try {
            const result = await setTournamentAdmin(member.userId, member.role !== "admin");
            if (result.error) setMessage(result.error);
            else router.refresh();
          } catch { setMessage("Não foi possível alterar o acesso."); }
        })}>{member.role === "admin" ? "Remover ADM" : "Tornar ADM"}</button>}
    </article>)}
    {!members.length && <p className="text-sm text-muted">Ainda não há participantes com conta.</p>}
    {message && <p role="status" className="text-sm text-warning">{message}</p>}
  </div>;
}
