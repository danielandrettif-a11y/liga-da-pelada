import { getFinishedMatchAudit, getMatch } from "@/lib/actions/matches";
import { getLeagueConfig } from "@/lib/actions/league";
import { notFound } from "next/navigation";
import { MatchLiveBoard } from "@/components/MatchLiveBoard";
import { getCurrentAccount } from "@/lib/auth";
import { readTournament } from "@/lib/actions/tournaments";

export const revalidate = 0;

export default async function PartidaAoVivoPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const [match, league, account] = await Promise.all([
    getMatch(id),
    getLeagueConfig(),
    getCurrentAccount(),
  ]);

  if (!match) {
    notFound();
  }

  // O histórico de correções só aparece para ADM após o encerramento.
  // Evita consultar auditoria em toda atualização do placar ao vivo.
  const auditLog = match.status === "finished" && account.isAdmin
    ? await getFinishedMatchAudit(id)
    : [];

  const duration = league?.match_duration || 7;
  const goalsToFinish = Number(match.goals_to_finish ?? league?.goals_to_finish ?? 2);
  const tournament = await readTournament(match.round_id);

  return (
    <MatchLiveBoard match={match} matchDuration={duration} goalsToFinish={goalsToFinish} canManage={account.isAdmin} auditLog={auditLog} isTournament={Boolean(tournament)} />
  );
}
