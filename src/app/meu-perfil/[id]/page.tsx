import { notFound, redirect } from "next/navigation";
import { CareerContent, CareerHeader, CareerNavigation } from "@/components/GlobalCareer";
import { getCurrentAccount } from "@/lib/auth";
import { parseCareerYear, readGlobalProfile } from "@/lib/global-profile";

export const revalidate = 0;

export default async function PerfilDeJogador({ params, searchParams }: PageProps<"/meu-perfil/[id]">) {
  const [{ id }, query, account] = await Promise.all([params, searchParams, getCurrentAccount()]);
  const path = `/meu-perfil/${id}`;
  if (!account.user) redirect(`/login?next=${encodeURIComponent(path)}`);
  if (id === account.profile?.player_id) redirect("/meu-perfil");

  const tab = query.aba === "estatisticas" || query.aba === "conquistas" ? query.aba : "resumo";
  const year = tab === "resumo" ? null : parseCareerYear(query.ano);
  const data = await readGlobalProfile(id, year, tab !== "estatisticas");
  if (!data) notFound();
  return <div className="space-y-5">
    <CareerHeader data={data.identity} fallback="Jogador" back="/jogadores" />
    <CareerNavigation path={path} tab={tab} year={year} owner={false} />
    <CareerContent data={data} tab={tab} year={year} path={path} />
  </div>;
}
