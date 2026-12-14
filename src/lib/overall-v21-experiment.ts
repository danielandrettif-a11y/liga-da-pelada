import type { OverallPlayer, OverallRoundInput } from "./overall";

type Totals = { time: number; attack: number; conceded: number; rounds: Set<string> };
const empty = (): Totals => ({ time: 0, attack: 0, conceded: 0, rounds: new Set() });
const rounded = (value: number) => Math.round(value * 10) / 10;

/**
 * Experimento para comparação administrativa. As atuações indicadas como
 * goleiro são excluídas integralmente, pois o histórico ainda não separa
 * com precisão os minutos em cada função.
 */
export function calculateExperimentalLineOveralls(players: OverallPlayer[], input: OverallRoundInput[]) {
  const rounds = input.filter(r => r.roundType === "official" && r.status === "finished")
    .slice().sort((a, b) => a.date.localeCompare(b.date) || String(a.createdAt || "").localeCompare(String(b.createdAt || "")) || a.sequence - b.sequence || a.id.localeCompare(b.id));
  const totals = new Map(players.map(player => [player.id, empty()]));
  const league = empty();
  rounds.forEach((round, index) => {
    const weight = Math.pow(0.5, (rounds.length - 1 - index) / 6);
    for (const appearance of round.appearances) {
      const player = totals.get(appearance.playerId);
      if (!player || appearance.isGoalkeeper || appearance.secondsPlayed <= 0) continue;
      const time = Math.min(420, appearance.secondsPlayed) / 420 * weight;
      const attack = (Number(appearance.goals || 0) + 0.65 * Number(appearance.assists || 0)) * weight;
      const conceded = Number(appearance.goalsConceded || 0) * weight;
      for (const total of [player, league]) {
        total.time += time;
        total.attack += attack;
        total.conceded += conceded;
        total.rounds.add(round.id);
      }
    }
  });
  const attackRate = league.time ? league.attack / league.time : 0;
  const concededRate = league.time ? league.conceded / league.time : 0;
  return players.map(player => {
    const total = totals.get(player.id)!;
    const attack = 70 + 30 * (total.attack - total.time * attackRate) / (total.time + 25);
    const defense = 70 + 12 * (total.time * concededRate - total.conceded) / (total.time + 45);
    const defensive = player.playerProfile === "defensive";
    return {
      playerId: player.id,
      attack: rounded(attack),
      defense: rounded(defense),
      overall: rounded(defensive ? defense * 0.7 + attack * 0.3 : attack * 0.7 + defense * 0.3),
      lineRounds: total.rounds.size,
      throughRoundId: rounds.at(-1)?.id ?? null,
    };
  });
}
