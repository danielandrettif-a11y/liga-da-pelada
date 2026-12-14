import { describe, expect, it } from "vitest";
import { calculateExperimentalLineOveralls } from "./overall-v21-experiment";
import type { OverallAppearance, OverallPlayer, OverallRoundInput } from "./overall";

const players: OverallPlayer[] = [
  { id: "a", playerProfile: "offensive" },
  { id: "b", playerProfile: "defensive" },
];
const appearance = (playerId: string, goals: number, isGoalkeeper = false): OverallAppearance => ({
  playerId, matchId: "m", teamId: "t", secondsPlayed: 420, matchSeconds: 420,
  goalsConceded: 1, teamGoalsConceded: 1, goalTimingQuality: "exact",
  goals, assists: 0, result: "win", playerProfileLocked: "offensive", isGoalkeeper,
});
const round = (appearances: OverallAppearance[]): OverallRoundInput => ({
  id: "r", sequence: 1, date: "2026-01-01", roundType: "official", status: "finished", appearances,
});

describe("OVR experimental", () => {
  it("compara a produção com a média e favorece a posição cadastrada", () => {
    const [attacker, defender] = calculateExperimentalLineOveralls(players, [round([appearance("a", 2), appearance("b", 0)])]);
    expect(attacker.attack).toBeGreaterThan(70);
    expect(attacker.overall).toBeGreaterThan(70);
    expect(defender.attack).toBeLessThan(70);
    expect(defender.overall).toBeGreaterThan(defender.attack);
  });

  it("ignora amistosos, rodadas abertas e atuações marcadas como goleiro", () => {
    const r = round([appearance("a", 8, true)]);
    const results = calculateExperimentalLineOveralls(players, [r, { ...r, id: "friendly", roundType: "friendly" }, { ...r, id: "active", status: "active" }]);
    expect(results[0]).toMatchObject({ attack: 70, defense: 70, overall: 70, lineRounds: 0, throughRoundId: "r" });
  });
});
