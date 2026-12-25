import Link from "next/link";
import { redirect } from "next/navigation";
import { PlayerForm } from "@/components/PlayerForm";
import { FitnessPanel } from "@/components/FitnessPanel";
import { CareerContent, CareerHeader, CareerNavigation } from "@/components/GlobalCareer";
import { CosmeticsCollection } from "@/components/fantasy/CosmeticsExperience";
import { SeasonPassExperience } from "@/components/fantasy/SeasonPassExperience";
import { getCurrentAccount, getCurrentAccountIdentity } from "@/lib/auth";
import { getSelectedLeague } from "@/lib/league-context";
import { getPlayer, getPlayerPlaytime } from "@/lib/actions/players";
import { getMyFitnessRounds, getPlayerFitnessSummaries } from "@/lib/actions/fitness";
import { getMyAccountCosmetics, getMyCosmeticsDashboard, getMyEquippedCosmetics } from "@/lib/actions/cosmetics";
import { readAccountPass } from "@/lib/account-pass";
import { parseCareerYear, readGlobalProfile } from "@/lib/global-profile";
import { formatDuration } from "@/lib/utils";

export const revalidate = 0;

export default async function MeuPerfilPage({ searchParams }: PageProps<"/meu-perfil">) {
  const [query, account] = await Promise.all([searchParams, getCurrentAccount()]);
  if (!account.user) redirect("/login?next=%2Fmeu-perfil");
  const preview = query.mode === "preview";
  const requested = query.aba;
  const tab = preview ? "cosmeticos" : requested === "perfil" || requested === "estatisticas"
    || requested === "conquistas" || requested === "cosmeticos" || requested === "trilha" ? requested : "resumo";
  const year = parseCareerYear(query.ano);
  const [data, identity] = await Promise.all([
    readGlobalProfile(null, tab === "estatisticas" || tab === "conquistas" ? year : null, tab === "resumo" || tab === "conquistas"),
    getCurrentAccountIdentity(),
  ]);
  const name = data?.identity.name || identity.displayName || "Meu perfil";
  const playerId = account.profile?.player_id ?? null;

  return <div className="space-y-5">
    <CareerHeader data={data?.identity || null} fallback={name} back="/lobby" />
    <CareerNavigation path="/meu-perfil" tab={tab} year={year} owner />
    {tab === "resumo" && playerId && <Link href="/meu-perfil?aba=perfil" className="inline-block text-sm font-bold text-accent">Editar perfil</Link>}
    {tab === "resumo" || tab === "estatisticas" || tab === "conquistas"
      ? <CareerContent data={data} path="/meu-perfil" tab={tab} year={year} /> : null}
    {tab === "perfil" && <ProfileTab playerId={playerId} />}
    {tab === "cosmeticos" && <CosmeticsTab playerId={playerId} name={name} avatar={data?.identity.avatar ?? identity.avatarUrl} preview={preview} query={query} />}
    {tab === "trilha" && <TrailTab reward={typeof query.reward === "string" ? query.reward : undefined} />}
  </div>;
}

async function ProfileTab({ playerId }: { playerId: string | null }) {
  const league = await getSelectedLeague();
  const player = playerId && league ? await getPlayer(playerId) : null;
  if (!player) return <p className="glass-card p-4 text-sm text-muted">Entre na pelada em que seu jogador está vinculado para editar a ficha.</p>;

  const [fitnessRounds, fitnessSummaries, playtime, equipped] = await Promise.all([
    getMyFitnessRounds(player.id), getPlayerFitnessSummaries(player.id), getPlayerPlaytime(player.id), getMyEquippedCosmetics(),
  ]);
  return <>
    <PlayerForm player={player} mode="self" frameKey={equipped?.frameKey} auraKey={equipped?.auraKey} titleName={equipped?.titleName}
      nameplateKey={equipped?.nameplateKey} bannerAssetKey={equipped?.bannerAssetKey} backgroundAssetKey={equipped?.backgroundAssetKey} />
    <section className="glass-card p-4">
      <p className="text-xs font-bold text-muted">Tempo nesta pelada</p>
      <p className="mt-1 text-2xl font-black text-accent">{formatDuration(playtime.totalSeconds)}</p>
    </section>
    <FitnessPanel rounds={fitnessRounds} visible={player.show_fitness_stats} summaries={fitnessSummaries} />
  </>;
}

async function CosmeticsTab({ playerId, name, avatar, preview, query }: {
  playerId: string | null; name: string; avatar: string | null; preview: boolean;
  query: Record<string, string | string[] | undefined>;
}) {
  const cosmetics = preview && playerId ? await getMyCosmeticsDashboard() : await getMyAccountCosmetics();
  const previewLoadout = preview ? Object.fromEntries(["banner", "frame", "title", "aura", "nameplate", "background", "showcase", "pitch"]
    .map((slot) => [slot, typeof query[slot] === "string" ? query[slot] : null])) : undefined;

  return <section id="colecao">
    <CosmeticsCollection cosmetics={cosmetics} playerId={playerId || ""} playerName={name} avatarUrl={avatar}
      initialPreviewMode={preview && cosmetics.canPreviewAll} initialPreviewLoadout={previewLoadout} />
  </section>;
}

async function TrailTab({ reward }: { reward?: string }) {
  const result = await readAccountPass(true);
  if (!result) return null;
  return <section aria-label="Trilha BQ">
    <SeasonPassExperience pass={result.pass} cosmetics={result.cosmetics} rewardId={reward} />
  </section>;
}
