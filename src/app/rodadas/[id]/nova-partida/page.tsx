import { getSelectedLeague } from "@/lib/league-context";
import { getRoundMatchSetup } from "@/lib/actions/rounds";
import { notFound } from "next/navigation";
import { MatchCreator } from "@/components/MatchCreator";
import { getCurrentAccount } from "@/lib/auth";

export const revalidate = 0;

export default async function NovaPartidaPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ a?: string; b?: string }>;
}) {
  const { id } = await params;
  const account = await getCurrentAccount();
  if (!account.isAdmin) notFound();

  const round = await getRoundMatchSetup(id);

  if (!round) {
    notFound();
  }
  const { a, b } = await searchParams;
  const initialTeamIds = a && b && a !== b && [a, b].every((id) => round.teams.some((team: { id: string }) => team.id === id))
    ? [a, b] as [string, string] : undefined;

  return (
    <MatchCreator tournamentMode={Boolean((await getSelectedLeague())?.isTournamentMode)}
      round={round}
      initialTeamIds={initialTeamIds}
      draftStorageKey={account.user && !initialTeamIds ? `match-draft:${account.user.id}:${round.league_id}:${round.id}:${round.matches?.length || 0}` : undefined}
    />
  );
}
