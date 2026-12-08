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

/** Distribui os presentes aleatoriamente com diferença máxima de um por time. */
export function drawRandomTournamentTeams(playerIds: string[], teamCount: number, random: () => number = Math.random): string[][] {
  if (!Number.isInteger(teamCount) || teamCount < 2 || teamCount > 6 || playerIds.length < teamCount ||
      new Set(playerIds).size !== playerIds.length || playerIds.some((id) => !id)) {
    throw new Error("Quantidade de times ou jogadores inválida.");
  }
  const shuffled = [...playerIds];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const index = Math.floor(random() * (i + 1));
    if (index < 0 || index > i || !Number.isInteger(index)) throw new Error("Sorteio inválido.");
    [shuffled[i], shuffled[index]] = [shuffled[index], shuffled[i]];
  }
  const teams: string[][] = Array.from({ length: teamCount }, () => []);
  shuffled.forEach((playerId, index) => teams[index % teamCount].push(playerId));
  return teams;
}

/** Valida a escalação manual antes de enviá-la ao servidor. */
export function validateTournamentTeams(playerIds: string[], teams: string[][], teamCount: number, teamSize: number): string | null {
  if (!Number.isInteger(teamCount) || teamCount < 2 || teamCount > 6 || !Number.isInteger(teamSize) || teamSize < 5 || teamSize > 10 || teams.length !== teamCount) return "Formato de times inválido.";
  const selected = new Set(playerIds);
  const assigned = teams.flat();
  if (selected.size !== playerIds.length || new Set(assigned).size !== assigned.length || assigned.length !== playerIds.length || assigned.some((id) => !selected.has(id))) return "Distribua cada jogador presente exatamente uma vez.";
  const sizes = teams.map((team) => team.length);
  if (sizes.some((size) => size < teamSize - 1 || size > teamSize) || Math.max(...sizes) - Math.min(...sizes) > 1) return "Distribua os jogadores entre os times com diferença máxima de um.";
  return null;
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

export type TournamentFixture = { teamA: string; teamB: string };

/** Minimiza jogos consecutivos e prioriza os times que aguardam há mais partidas. */
export function scheduleTournamentFixtures(teamIds: string[], history: TournamentFixture[]): TournamentFixture[] {
  if (teamIds.length > 6) throw new Error("O torneio aceita até seis times.");
  const pair = (a: string, b: string) => [a, b].sort().join(":");
  const played = new Set(history.map((match) => pair(match.teamA, match.teamB)));
  const remaining = tournamentFixtures(teamIds).filter((match) => !played.has(pair(match.teamA, match.teamB)));
  const previous = history.at(-1);
  const overlap = (a: TournamentFixture | undefined, b: TournamentFixture) => a ? Number(a.teamA === b.teamA || a.teamA === b.teamB) + Number(a.teamB === b.teamA || a.teamB === b.teamB) : 0;
  const memo = new Map<string, number>();
  const minimum = (mask: number, last: number): number => {
    if (!mask) return 0;
    const key = `${mask}:${last}`;
    const saved = memo.get(key);
    if (saved !== undefined) return saved;
    const prior = last < 0 ? previous : remaining[last];
    let best = Infinity;
    for (let i = 0; i < remaining.length; i++) {
      if (!(mask & (1 << i))) continue;
      const cost = overlap(prior, remaining[i]) + minimum(mask & ~(1 << i), i);
      if (cost < best) best = cost;
      if (best === 0) break;
    }
    memo.set(key, best);
    return best;
  };
  let mask = (1 << remaining.length) - 1;
  let last = -1;
  const result: TournamentFixture[] = [];
  const lastSeen = new Map(teamIds.map((id) => [id, -history.length - 1]));
  history.forEach((match, index) => { lastSeen.set(match.teamA, index - history.length); lastSeen.set(match.teamB, index - history.length); });
  while (mask) {
    const best = minimum(mask, last);
    const prior = last < 0 ? previous : remaining[last];
    const candidates = remaining.map((match, index) => ({ match, index })).filter(({ index, match }) =>
      (mask & (1 << index)) && overlap(prior, match) + minimum(mask & ~(1 << index), index) === best);
    candidates.sort((a, b) => Math.max(lastSeen.get(a.match.teamA)!, lastSeen.get(a.match.teamB)!) - Math.max(lastSeen.get(b.match.teamA)!, lastSeen.get(b.match.teamB)!)
      || (lastSeen.get(a.match.teamA)! + lastSeen.get(a.match.teamB)!) - (lastSeen.get(b.match.teamA)! + lastSeen.get(b.match.teamB)!) || a.index - b.index);
    const { match, index } = candidates[0];
    result.push(match);
    lastSeen.set(match.teamA, result.length); lastSeen.set(match.teamB, result.length);
    mask &= ~(1 << index); last = index;
  }
  return result;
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
