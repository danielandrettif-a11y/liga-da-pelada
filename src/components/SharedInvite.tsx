import Link from "next/link";
import { enterSharedInvite } from "@/app/convite/invite-actions";
import { AutoInviteForm } from "./SharedInviteForm";

export function SharedInvite({ token, kind, name, user, autoEnter, error }: {
  token: string; kind: "league" | "callup"; name: string; user: boolean; autoEnter: boolean; error?: string;
}) {
  const path = kind === "callup" ? `/c/${encodeURIComponent(token)}` : `/convite/${encodeURIComponent(token)}`;
  return <div className="mx-auto max-w-md px-1 py-8 sm:py-14">
    <div className="relative overflow-hidden rounded-[2rem] border border-accent/25 bg-gradient-to-br from-[#153b24] via-[#0b2115] to-[#07130d] p-6 shadow-2xl shadow-black/40 sm:p-8">
      <div aria-hidden="true" className="pointer-events-none absolute -right-14 -top-20 size-56 rounded-full border border-accent/20 shadow-[0_0_0_28px_rgba(204,255,0,0.025),0_0_0_56px_rgba(204,255,0,0.025)]" />
      <div className="relative">
        <span className="inline-flex rounded-full border border-accent/30 bg-accent/10 px-3 py-1.5 text-[10px] font-black uppercase tracking-[.18em] text-accent">⚽ Você recebeu um convite</span>
        <p className="mt-10 text-xs font-bold uppercase tracking-[.18em] text-muted">Sua próxima partida começa aqui</p>
        <h1 className="mt-3 break-words font-athletic text-4xl font-black uppercase leading-tight text-white sm:text-5xl">{name}</h1>
        <p className="mt-4 max-w-sm text-sm leading-6 text-[#b0c9b9]">Entre com sua conta para fazer parte da turma e acompanhar a convocação.</p>
        <div className="mt-8 rounded-2xl border border-white/10 bg-black/20 p-4 text-sm leading-6 text-[#c5dacb]">
          <span className="mr-2 text-accent">✓</span> Com este convite, você entra diretamente na pelada ou torneio.
        </div>
        {error && <p role="alert" className="mt-4 rounded-xl border border-danger/30 bg-danger/10 p-3 text-sm text-red-200">Não foi possível entrar. Confira se o convite ainda está válido e tente novamente.</p>}
        {user ? <AutoInviteForm action={enterSharedInvite} token={token} kind={kind} autoEnter={autoEnter && !error} />
          : <Link href={`/login?next=${encodeURIComponent(`${path}?entrar=1`)}`} className="mt-6 flex min-h-14 w-full items-center justify-center rounded-2xl bg-accent px-5 py-3 text-sm font-black text-black transition hover:bg-accent-light">Entrar na pelada <span aria-hidden="true" className="ml-2 text-lg">→</span></Link>}
        {!user && <p className="mt-4 text-center text-xs leading-5 text-muted">Ainda não tem conta? Você poderá criar uma no próximo passo.</p>}
      </div>
    </div>
  </div>;
}
