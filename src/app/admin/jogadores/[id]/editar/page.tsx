import { getSelectedLeague } from "@/lib/league-context";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "@/components/icons";
import { PlayerForm } from "@/components/PlayerForm";
import { getPlayer } from "@/lib/actions/players";
import { getPlayerSpeedRatings } from "@/lib/actions/speed-draw";
import { getRegisteredMergeCandidates } from "@/lib/actions/registrations";
import { getPlayerPrivateBalanceTag } from "@/lib/actions/private-balance-tags";
import { GuestProfileMerge } from "@/components/GuestProfileMerge";

export const revalidate = 0;

export default async function EditarJogadorPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const [{ id }, league] = await Promise.all([params, getSelectedLeague()]);
  const player = await getPlayer(id);

  if (!player) {
    notFound();
  }
  const [speedRatings, privateBalance, mergeCandidates] = await Promise.all([
    league?.isTournamentMode ? Promise.resolve({} as Record<string, 1 | 2 | 3 | null>) : getPlayerSpeedRatings(),
    league?.isTournamentMode ? Promise.resolve({ allowed: false, tag: null }) : getPlayerPrivateBalanceTag(player.id),
    !league?.isTournamentMode && player.is_selectable && (player.member_category === "player" || player.member_category === "guest")
      ? getRegisteredMergeCandidates(player.id)
      : Promise.resolve([]),
  ]);
  const speedRating = speedRatings[player.id] ?? null;

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <Link
          href="/admin/jogadores"
          className="w-10 h-10 rounded-full bg-surface hover:bg-surface-hover flex items-center justify-center transition-colors"
        >
          <ArrowLeft className="w-5 h-5 text-muted" />
        </Link>
        <div>
          <h1 className="text-xl font-bold text-foreground">Editar Jogador</h1>
          <p className="text-xs text-muted mt-0.5">
            Atualizar dados de {player.name}
          </p>
        </div>
      </div>

      <PlayerForm
        player={player}
        tournamentEdit={Boolean(league?.isTournamentMode)}
        initialSpeedRating={speedRating}
        canManagePrivateBalanceTag={privateBalance.allowed && !league?.isTournamentMode}
        initialPrivateBalanceTag={privateBalance.tag}
      />
      {!league?.isTournamentMode && player.is_selectable && (player.member_category === "player" || player.member_category === "guest") && <GuestProfileMerge guest={player} candidates={mergeCandidates} />}
    </div>
  );
}
