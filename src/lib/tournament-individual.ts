export type IndividualTournamentMatch = {
  status: string; phase: string; teamA: string; teamB: string; scoreA: number; scoreB: number;
  players: { playerId: string; teamId: string; eligible: boolean }[];
  events: { playerId: string | null; assistPlayerId: string | null; ownGoal: boolean }[];
};
export type IndividualTournamentScore = { playerId: string; goals: number; assists: number; cleanSheets: number; goalsAgainst: number; wins: number; champion: boolean; points: number };
/** Statistics are tied to the match roster, so later transfers never rewrite old results. */
export function individualTournamentRanking(matches: IndividualTournamentMatch[], championTeamPlayers: string[] = []): IndividualTournamentScore[] {
  const scores = new Map<string, IndividualTournamentScore>();
  const get = (id: string) => { let row = scores.get(id); if (!row) { row = { playerId: id, goals: 0, assists: 0, cleanSheets: 0, goalsAgainst: 0, wins: 0, champion: false, points: 0 }; scores.set(id, row); } return row; };
  for (const match of matches) {
    if (match.status !== "finished") continue;
    const winner = match.scoreA === match.scoreB ? null : match.scoreA > match.scoreB ? match.teamA : match.teamB;
    for (const p of match.players) {
      if (!p.eligible || (p.teamId !== match.teamA && p.teamId !== match.teamB)) continue;
      const row = get(p.playerId);
      const goalsAgainst = p.teamId === match.teamA ? match.scoreB : match.scoreA;
      row.goalsAgainst += goalsAgainst;
      if (goalsAgainst === 0) row.cleanSheets++;
      if (p.teamId === winner) row.wins++;
      if (match.phase === "final" && p.teamId === winner) row.champion = true;
    }
    for (const event of match.events) {
      if (event.ownGoal) continue;
      if (event.playerId) get(event.playerId).goals++;
      if (event.assistPlayerId) get(event.assistPlayerId).assists++;
    }
  }
  if (matches.some(m => m.status === "finished" && m.phase === "final" && m.scoreA !== m.scoreB)) {
    for (const playerId of championTeamPlayers) get(playerId).champion = true;
  }
  return [...scores.values()].map(row => ({ ...row, points: row.goals * 5 + row.assists * 3 + row.cleanSheets * 3 + row.wins * 2 - row.goalsAgainst + (row.champion ? 4 : 0) }))
    .sort((a, b) => b.points - a.points || b.goals - a.goals || b.assists - a.assists || a.playerId.localeCompare(b.playerId));
}
