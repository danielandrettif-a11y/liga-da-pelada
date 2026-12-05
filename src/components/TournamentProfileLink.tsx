"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { linkTournamentGuest } from "@/lib/actions/tournament-link";

type Person = { id: string; name: string };

export function TournamentProfileLink({ guests, accounts }: { guests: Person[]; accounts: Person[] }) {
  const router = useRouter();
  const [guest, setGuest] = useState("");
  const [account, setAccount] = useState("");
  const [message, setMessage] = useState("");
  const [pending, startTransition] = useTransition();
  const guestName = guests.find((item) => item.id === guest)?.name;
  const accountName = accounts.find((item) => item.id === account)?.name;

  return <section className="glass-card space-y-4 p-4">
    <div><h2 className="font-black">Vincular perfil à conta</h2><p className="mt-1 text-xs text-muted">O convidado e sua conta precisam ser a mesma pessoa. Os registros do torneio serão vinculados à conta oficial.</p></div>
    <label className="block text-sm font-bold">Perfil criado pelo ADM
      <select value={guest} onChange={(event) => setGuest(event.target.value)} className="mt-2 w-full rounded-xl border border-border bg-background p-3 text-base"><option value="">Selecione um convidado</option>{guests.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select>
    </label>
    <label className="block text-sm font-bold">Conta que entrou no torneio
      <select value={account} onChange={(event) => setAccount(event.target.value)} className="mt-2 w-full rounded-xl border border-border bg-background p-3 text-base"><option value="">Selecione uma conta</option>{accounts.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select>
    </label>
    <button disabled={!guest || !account || pending} className="w-full rounded-xl bg-accent p-3 text-sm font-bold text-background disabled:opacity-40" onClick={() => {
      if (!window.confirm(`Vincular os registros de ${guestName} à conta de ${accountName}? Confirme que são a mesma pessoa.`)) return;
      startTransition(async () => {
        setMessage("");
        try {
          const result = await linkTournamentGuest(guest, account);
          if (result.error) setMessage(result.error);
          else { setGuest(""); setAccount(""); setMessage("Perfis vinculados."); router.refresh(); }
        } catch { setMessage("Não foi possível vincular os perfis."); }
      });
    }}>{pending ? "Vinculando…" : "Vincular perfis"}</button>
    {message && <p role="status" className="text-sm text-muted">{message}</p>}
  </section>;
}
