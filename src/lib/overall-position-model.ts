import type { OverallPlayer } from "./overall";

/**
 * Usa contagens por participação, sem o segundo em que o lance foi lançado.
 * A camada que constrói estes dados deve atribuir o gol apenas quando houver
 * informação suficiente sobre a participação do jogador.
 */
export type PositionEvidence = {
  playerId: string;
  roundId: string;
  roundIndex: number;
  profile: "offensive" | "defensive" | null;
  lineSeconds: number;
  goalkeeperSeconds: number;
  goals: number;
  assists: number;
  lineConceded: number;
  goalkeeperConceded: number;
};

type Accumulator = { time: number; events: number; rounds: Set<string> };
type PositionTotals = { attack: Accumulator; defense: Accumulator; goalkeeper: Accumulator };

function emptyTotals(): PositionTotals {
  const empty = (): Accumulator => ({ time: 0, events: 0, rounds: new Set() });
  return { attack: empty(), defense: empty(), goalkeeper: empty() };
}

export function calculatePositionModel(
  players: OverallPlayer[],
  evidence: PositionEvidence[],
  lastRoundIndex: number,
  roleWeight = 1.25,
) {
  const league = emptyTotals();
  const totals = new Map(players.map(player => [player.id, emptyTotals()]));
  const allowedWeight = Math.max(1, Math.min(1.5, roleWeight));
  for (const item of evidence) {
    const total = totals.get(item.playerId);
    if (!total || item.roundIndex > lastRoundIndex) continue;
    const decay = Math.pow(0.5, (lastRoundIndex - item.roundIndex) / 6);
    const values = [
      { key: "attack" as const, time: item.lineSeconds, events: item.goals + 0.65 * item.assists, role: item.profile === "offensive" },
      { key: "defense" as const, time: item.lineSeconds, events: item.lineConceded, role: item.profile === "defensive" },
      { key: "goalkeeper" as const, time: item.goalkeeperSeconds, events: item.goalkeeperConceded, role: false },
    ];
    for (const value of values) {
      if (value.time <= 0) continue;
      const time = value.time / 420;
      const playerWeight = decay * (value.role ? allowedWeight : 1);
      league[value.key].time += time * decay;
      league[value.key].events += value.events * decay;
      total[value.key].time += time * playerWeight;
      total[value.key].events += value.events * playerWeight;
      total[value.key].rounds.add(item.roundId);
    }
  }

  function position(total: Accumulator, baseline: Accumulator, scale: number, adjustment: number, direction: number) {
    if (!total.time || !baseline.time) return null;
    const rate = baseline.events / baseline.time;
    return Math.max(40, Math.min(99, 70 + direction * scale * (total.events - total.time * rate) / (total.time + adjustment)));
  }

  return players.map(player => {
    const total = totals.get(player.id)!;
    const attack = position(total.attack, league.attack, 30, 25, 1);
    const defense = position(total.defense, league.defense, 12, 45, -1);
    const goalkeeper = position(total.goalkeeper, league.goalkeeper, 20, 20, -1);
    const overall = player.isGoalkeeper
      ? goalkeeper
      : attack === null || defense === null ? null
        : player.playerProfile === "defensive" ? 0.7 * defense + 0.3 * attack : 0.7 * attack + 0.3 * defense;
    return { playerId: player.id, attack, defense, goalkeeper, overall,
      attackRounds: total.attack.rounds.size, defenseRounds: total.defense.rounds.size,
      goalkeeperRounds: total.goalkeeper.rounds.size };
  });
}
