import { getSelectedLeague } from "@/lib/league-context";
import { notFound, redirect } from "next/navigation";
import { MatchCreator } from "@/components/MatchCreator";
import { getCurrentAccount } from "@/lib/auth";
import { getRoundMatchSetup } from "@/lib/actions/rounds";
import { readTournament } from "@/lib/actions/tournaments";

export const revalidate = 0;

export default async function FinalPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const account = await getCurrentAccount();
  if (!account.isAdmin) notFound();
  const [round, tournament] = await Promise.all([getRoundMatchSetup(id), readTournament(id)]);
  if (!round || !tournament?.finalists || tournament.finalists.length !== 2) notFound();
  const existingFinal = Object.entries(tournament.phases).find(([, phase]) => phase === "final");
  if (existingFinal) redirect(`/partidas/${existingFinal[0]}`);
  const [first, second] = tournament.finalists;
  if (first === second || ![first, second].every((teamId) => round.teams.some((team: { id: string }) => team.id === teamId))) notFound();
  return <MatchCreator tournamentMode={Boolean((await getSelectedLeague())?.isTournamentMode)} round={round} initialTeamIds={[first, second]} finalPresentation />;
}
