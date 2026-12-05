import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentAccount } from "@/lib/auth";
import { createTournamentWorkspace } from "../../actions";

export default async function TournamentModeCreation({ searchParams }: {
  searchParams: Promise<{ error?: string }>;
}) {
  const { user } = await getCurrentAccount();
  if (!user) redirect("/login?next=/lobby/criar/torneio");
  const { error } = await searchParams;

  return <main className="mx-auto max-w-lg space-y-5 py-5">
    <Link href="/lobby/criar" className="text-sm font-bold text-accent">← Modos de jogo</Link>
    <h1 className="font-athletic text-3xl font-black uppercase">Configurar torneio</h1>
    <form action={createTournamentWorkspace} className="glass-card min-w-0 space-y-4 overflow-hidden p-4">
      <label className="block text-sm font-bold">Nome do torneio
        <input name="name" required minLength={3} maxLength={80} className="mt-2 block box-border min-w-0 max-w-full w-full rounded-xl border border-border bg-background p-3" />
      </label>
      <label className="block min-w-0 overflow-hidden text-sm font-bold">Dia do torneio
        <input name="date" type="date" required className="mt-2 block box-border min-w-0 max-w-full w-full appearance-none rounded-xl border border-border bg-background p-3 text-base [color-scheme:dark]" />
      </label>
      <label className="block min-w-0 overflow-hidden text-sm font-bold">Horário do torneio
        <input name="start_time" type="time" required className="mt-2 block box-border min-w-0 max-w-full w-full appearance-none rounded-xl border border-border bg-background p-3 text-base [color-scheme:dark]" />
      </label>
      <label className="block min-w-0 text-sm font-bold">Foto de capa <span className="font-normal text-muted">(opcional)</span>
        <span className="mt-1 block text-xs font-normal text-muted">Aparece no banner do torneio. JPG, PNG ou WebP, até 8 MB.</span>
        <input name="cover" type="file" accept="image/jpeg,image/png,image/webp" className="mt-2 block box-border w-full min-w-0 max-w-full rounded-xl border border-border bg-background p-3 text-sm file:mr-3 file:rounded-lg file:border-0 file:bg-accent file:px-3 file:py-2 file:font-bold file:text-background" />
      </label>
      <label className="block text-sm font-bold">Local
        <input name="location" required minLength={2} maxLength={240} placeholder="Nome do campo ou endereço" className="mt-2 block box-border min-w-0 max-w-full w-full rounded-xl border border-border bg-background p-3 text-base" />
      </label>
      <label className="block text-sm font-bold">Link do mapa <span className="font-normal text-muted">(opcional)</span>
        <input name="map_url" type="url" placeholder="https://maps.google.com/..." className="mt-2 block box-border min-w-0 max-w-full w-full rounded-xl border border-border bg-background p-3 text-base" />
      </label>
      {error && <p role="alert" className="text-sm text-warning">{error === "duplicate" ? "Já existe uma pelada ou torneio com esse nome. Escolha outro." : error === "profile" ? "Complete seu perfil de jogador antes de criar o torneio." : error === "image" ? "Escolha uma imagem JPG, PNG ou WebP de até 8 MB." : error === "invalid" ? "Confira o nome, a data, o horário e o local do torneio." : "Não foi possível criar o torneio. Tente novamente."}</p>}
      <button type="submit" className="w-full rounded-xl bg-accent p-3 text-sm font-black text-background">Criar torneio</button>
    </form>
  </main>;
}
