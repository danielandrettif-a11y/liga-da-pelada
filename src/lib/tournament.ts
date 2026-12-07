export type TournamentPlayer = {
  id: string;
  stars: 1 | 2 | 3 | 4 | 5;
};

export type TournamentMatch = {
  teamA: string;
  teamB: string;
  scoreA: number;
  scoreB: number;
  phase: "classification" | "extra" | "final";
  finished: boolean;
};

export type TournamentStanding = {
  teamId: string;
  games: number;
  wins: number;
  draws: number;
  losses: number;
  goalsFor: number;
  goalsAgainst: number;
  points: number;
};

/** Distribui todos os jogadores, com diferença máxima de um por elenco. */
export function drawTournamentTeams(players: TournamentPlayer[], teamCount: number, random: () => number = Math.random): TournamentPlayer[][] {
  if (!Number.isInteger(teamCount) || teamCount < 2 || teamCount > 6 || players.length < teamCount) {
    throw new Error("Quantidade de times ou jogadores inválida.");
  }
  if (new Set(players.map((player) => player.id)).size !== players.length || players.some((player) => !player.id || !Number.isInteger(player.stars) || player.stars < 1 || player.stars > 5)) {
    throw new Error("Todos os jogadores devem ter uma avaliação válida de 1 a 5 estrelas.");
  }

  const ordered = players.map((player) => ({ player, tie: random() }))
    .sort((a, b) => b.player.stars - a.player.stars || a.tie - b.tie)
    .map(({ player }) => player);
  const teams: TournamentPlayer[][] = Array.from({ length: teamCount }, () => []);
  for (const player of ordered) {
    const minimumSize = Math.min(...teams.map((team) => team.length));
    const candidates = teams.filter((team) => team.length === minimumSize);
    candidates.sort((a, b) => a.reduce((sum, item) => sum + item.stars, 0) - b.reduce((sum, item) => sum + item.stars, 0));
    candidates[0].push(player);
  }

  // Trocas mantêm os tamanhos e aproximam as médias dos elencos.
  const spread = () => {
    const averages = teams.map((team) => team.reduce((sum, player) => sum + player.stars, 0) / team.length);
    return Math.max(...averages) - Math.min(...averages);
  };
  let improved = true;
  while (improved) {
    improved = false;
    let best = spread();
    for (let a = 0; a < teams.length; a += 1) {
      for (let b = a + 1; b < teams.length; b += 1) {
        for (let i = 0; i < teams[a].length; i += 1) {
          for (let j = 0; j < teams[b].length; j += 1) {
            [teams[a][i], teams[b][j]] = [teams[b][j], teams[a][i]];
            const next = spread();
            if (next < best - 0.000001) {
              best = next;
              improved = true;
            } else {
              [teams[a][i], teams[b][j]] = [teams[b][j], teams[a][i]];
            }
          }
        }
      }
    }
  }
  return teams;
}

export function tournamentFixtures(teamIds: string[]): Array<{ teamA: string; teamB: string }> {
  if (teamIds.length < 2 || new Set(teamIds).size !== teamIds.length || teamIds.some((id) => !id)) {
    throw new Error("Times inválidos para o torneio.");
  }
  const fixtures: Array<{ teamA: string; teamB: string }> = [];
  for (let a = 0; a < teamIds.length; a += 1) {
    for (let b = a + 1; b < teamIds.length; b += 1) fixtures.push({ teamA: teamIds[a], teamB: teamIds[b] });
  }
  return fixtures;
}

export function tournamentStandings(teamIds: string[], matches: TournamentMatch[], drawOrder: string[] = []): TournamentStanding[] {
  const standings = new Map(teamIds.map((teamId) => [teamId, { teamId, games: 0, wins: 0, draws: 0, losses: 0, goalsFor: 0, goalsAgainst: 0, points: 0 }]));
  for (const match of matches) {
    if (!match.finished || match.phase !== "classification") continue;
    const a = standings.get(match.teamA);
    const b = standings.get(match.teamB);
    if (!a || !b || a === b || !Number.isInteger(match.scoreA) || !Number.isInteger(match.scoreB) || match.scoreA < 0 || match.scoreB < 0) {
      throw new Error("Resultado de partida inválido.");
    }
    a.games += 1;
    b.games += 1;
    a.goalsFor += match.scoreA;
    a.goalsAgainst += match.scoreB;
    b.goalsFor += match.scoreB;
    b.goalsAgainst += match.scoreA;
    if (match.scoreA === match.scoreB) {
      a.draws += 1;
      b.draws += 1;
      a.points += 1;
      b.points += 1;
    } else {
      const winner = match.scoreA > match.scoreB ? a : b;
      const loser = winner === a ? b : a;
      winner.wins += 1;
      winner.points += 3;
      loser.losses += 1;
    }
  }
  const drawPosition = new Map(drawOrder.map((teamId, index) => [teamId, index]));
  // Confronto direto é uma minitabela de pontos entre os times empatados em pontos e saldo.
  const groups = new Map<string, TournamentStanding[]>();
  for (const row of standings.values()) {
    const key = `${row.points}:${row.goalsFor - row.goalsAgainst}`;
    groups.set(key, [...(groups.get(key) || []), row]);
  }
  const direct = new Map<string, number>();
  for (const group of groups.values()) {
    const ids = new Set(group.map((row) => row.teamId));
    for (const id of ids) direct.set(id, 0);
    for (const m of matches) {
      if (!m.finished || m.phase !== "classification" || !ids.has(m.teamA) || !ids.has(m.teamB)) continue;
      direct.set(m.teamA, (direct.get(m.teamA) || 0) + (m.scoreA > m.scoreB ? 3 : m.scoreA === m.scoreB ? 1 : 0));
      direct.set(m.teamB, (direct.get(m.teamB) || 0) + (m.scoreB > m.scoreA ? 3 : m.scoreA === m.scoreB ? 1 : 0));
    }
  }
  return [...standings.values()].sort((a, b) => b.points - a.points
    || (b.goalsFor - b.goalsAgainst) - (a.goalsFor - a.goalsAgainst)
    || (direct.get(b.teamId) || 0) - (direct.get(a.teamId) || 0)
    || b.wins - a.wins || b.goalsFor - a.goalsFor || a.goalsAgainst - b.goalsAgainst
    || (drawPosition.get(a.teamId) ?? Number.MAX_SAFE_INTEGER) - (drawPosition.get(b.teamId) ?? Number.MAX_SAFE_INTEGER)
    || a.teamId.localeCompare(b.teamId));
}
