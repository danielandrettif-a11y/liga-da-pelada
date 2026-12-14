import { describe, expect, it } from "vitest";
import { calculatePositionModel, type PositionEvidence } from "./overall-position-model";
import type { OverallPlayer } from "./overall";

const players: OverallPlayer[] = [
  { id: "a", playerProfile: "offensive" },
  { id: "b", playerProfile: "defensive" },
];
const evidence = (id: string, goals: number): PositionEvidence => ({
  playerId: id, roundId: "r1", roundIndex: 0, profile: "offensive",
  lineSeconds: 4200, goalkeeperSeconds: 0, goals, assists: 0,
  lineConceded: 0, goalkeeperConceded: 0,
});

describe("modelo por posição", () => {
  it("amplifica o efeito das atuações na função principal", () => {
    const data = [evidence("a", 6), evidence("b", 1)];
    const normal = calculatePositionModel(players, data, 0, 1);
    const weighted = calculatePositionModel(players, data, 0, 1.25);
    expect(weighted[0].attack!).toBeGreaterThan(normal[0].attack!);
    expect(weighted[1].attack!).toBeLessThan(normal[1].attack!);
  });

  it("mantém a ausência de amostra e calcula o geral de goleiro a partir do tempo no gol", () => {
    const keeper: OverallPlayer = { id: "k", playerProfile: "defensive", isGoalkeeper: true };
    const item = { ...evidence("k", 0), lineSeconds: 0, goalkeeperSeconds: 210, goalkeeperConceded: 1 };
    const [result] = calculatePositionModel([keeper], [item], 0);
    expect(result.attack).toBeNull();
    expect(result.defense).toBeNull();
    expect(result.goalkeeper).toBe(70);
    expect(result.overall).toBe(70);
    expect(result.goalkeeperRounds).toBe(1);
  });

});
