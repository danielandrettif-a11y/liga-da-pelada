import "server-only";

import { getCurrentAccount } from "@/lib/auth";
import { individualTournamentRanking, type IndividualTournamentMatch } from "@/lib/tournament-individual";
import { MONTHLY_AWARD_LABELS, type MonthlyAwardType } from "@/lib/monthly-awards";

type CareerLeague = {
  leagueId: string; leagueName: string; seasonId: string | null; seasonNumber: number | null;
  roundType: string; date: string; games: number; goals: number; assists: number; wins: number;
  draws: number; losses: number; points: number;
};
type RawTournament = {
  id: string; name: string; date: string; champion: boolean; matches: IndividualTournamentMatch[];
};
type GlobalProfileData = {
  identity: {
    name: string | null; nickname: string | null; avatar: string | null; frame: string | null;
    aura: string | null; banner: string | null; title: string | null; nameplate: string | null;
  };
  playerId: string | null;
  years: number[];
  leagues: CareerLeague[];
  tournaments: RawTournament[];
  achievements: { kind: string; name: string; date: string; origin: string; label: string | null }[];
};

export function parseCareerYear(value: unknown): number | null {
  return typeof value === "string" && /^\d{4}$/.test(value) ? Number(value) : null;
}

export async function readGlobalProfile(playerId: string | null, year: number | null, achievements: boolean) {
  const { client, user } = await getCurrentAccount();
  if (!user) return null;
  if (playerId && !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(playerId)) return null;
  const { data, error } = await client.rpc("read_player_global_profile", {
    p_player_id: playerId, p_year: year, p_achievements: achievements,
  });
  if (error) throw new Error("Não foi possível carregar o perfil.");
  if (!data) return null;

  const profile = data as GlobalProfileData;
  const tournaments = profile.tournaments.map(({ matches, champion, ...tournament }) => {
    const player = profile.playerId!;
    const score = individualTournamentRanking(matches, champion ? [player] : []).find((entry) => entry.playerId === player);
    return {
      ...tournament,
      games: matches.filter((match) => match.players.some((entry) => entry.eligible)).length,
      goals: score?.goals ?? 0, assists: score?.assists ?? 0, wins: score?.wins ?? 0,
      points: score?.points ?? 0, champion: score?.champion ?? false,
    };
  });
  const honors = profile.achievements.map((achievement) => ({
    ...achievement,
    label: achievement.label ?? MONTHLY_AWARD_LABELS[achievement.kind.slice(8) as MonthlyAwardType] ?? "Prêmio da pelada",
  }));
  for (const tournament of tournaments) {
    if (tournament.champion) honors.push({
      kind: "champion", origin: tournament.id, date: tournament.date, name: tournament.name, label: "Campeão de torneio",
    });
  }
  honors.sort((a, b) => b.date.localeCompare(a.date));
  return { ...profile, tournaments, achievements: honors };
}

export type GlobalCareer = NonNullable<Awaited<ReturnType<typeof readGlobalProfile>>>;
