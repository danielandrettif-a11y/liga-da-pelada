import { describe, expect, it } from "vitest";
import { drawTournamentTeams, drawRandomTournamentTeams, validateTournamentTeams, tournamentFixtures, scheduleTournamentFixtures, tournamentStandings } from "./tournament";

describe("torneio", () => {
  it("distribui todos os jogadores com diferença máxima de um por elenco", () => {
    const players = Array.from({ length: 17 }, (_, index) => ({ id: String(index), stars: (index % 5 + 1) as 1 | 2 | 3 | 4 | 5 }));
    const teams = drawTournamentTeams(players, 3, () => 0.5);
    expect(teams.map((team) => team.length).sort()).toEqual([5, 6, 6]);
    expect(new Set(teams.flat().map((player) => player.id)).size).toBe(17);
  });

  it("distribui aleatoriamente sem avaliações, preservando todos os jogadores e tamanhos", () => {
    const ids = Array.from({ length: 17 }, (_, i) => String(i));
    const teams = drawRandomTournamentTeams(ids, 3, () => 0.5);
    expect(teams.map((team) => team.length).sort()).toEqual([5, 6, 6]);
    expect(new Set(teams.flat())).toEqual(new Set(ids));
    expect(ids).toEqual(Array.from({ length: 17 }, (_, i) => String(i)));
    expect(() => drawRandomTournamentTeams(["a", "a"], 2)).toThrow();
  });

  it("valida a escalação manual sem perder, duplicar ou adicionar jogadores", () => {
    const players = Array.from({ length: 9 }, (_, i) => String(i));
    expect(validateTournamentTeams(players, [players.slice(0, 5), players.slice(5)], 2, 5)).toBeNull();
    expect(validateTournamentTeams(players, [players.slice(0, 5), ["0", "5", "6", "7"]], 2, 5)).toMatch(/exatamente uma vez/);
    expect(validateTournamentTeams(players, [players.slice(0, 6), players.slice(6)], 2, 5)).toMatch(/diferença máxima/);
  });

  it("rejeita jogador sem avaliação e gera cada confronto uma vez", () => {
    expect(() => drawTournamentTeams([{ id: "a", stars: 0 as 1 }, { id: "b", stars: 2 }], 2)).toThrow();
    expect(tournamentFixtures(["a", "b", "c", "d"])).toHaveLength(6);
  });

  it.each([2, 3, 4, 5, 6])("agenda todos os confrontos de %i equipes sem duplicações", (count) => {
    const teams = Array.from({ length: count }, (_, i) => String(i));
    const schedule = scheduleTournamentFixtures(teams, []);
    expect(schedule).toHaveLength(count * (count - 1) / 2);
    expect(new Set(schedule.map((m) => [m.teamA, m.teamB].sort().join(":"))).size).toBe(schedule.length);
    if (count >= 5) {
      for (let i = 1; i < schedule.length; i++) {
        expect([schedule[i - 1].teamA, schedule[i - 1].teamB]).not.toContain(schedule[i].teamA);
        expect([schedule[i - 1].teamA, schedule[i - 1].teamB]).not.toContain(schedule[i].teamB);
      }
    }
    if (count === 4) {
      const repeated = schedule.slice(1).reduce((sum, match, index) => sum + [match.teamA, match.teamB].filter((id) => [schedule[index].teamA, schedule[index].teamB].includes(id)).length, 0);
      expect(repeated).toBe(2); // Para quatro times, duas repetições individuais são inevitáveis.
    }
  });

  it("considera partidas já disputadas para escolher uma próxima com descanso", () => {
    const history = [{ teamA: "a", teamB: "b" }, { teamA: "a", teamB: "c" }];
    const upcoming = scheduleTournamentFixtures(["a", "b", "c", "d", "e"], history);
    expect(upcoming).toHaveLength(8);
    expect([upcoming[0].teamA, upcoming[0].teamB]).not.toContain("a");
    expect([upcoming[0].teamA, upcoming[0].teamB]).not.toContain("c");
    expect(upcoming.some((match) => [match.teamA, match.teamB].sort().join("") === "ab")).toBe(false);
  });

  it("conta somente partidas concluídas da classificação", () => {
    const result = tournamentStandings(["a", "b", "c"], [
      { teamA: "a", teamB: "b", scoreA: 2, scoreB: 1, phase: "classification", finished: true },
      { teamA: "a", teamB: "c", scoreA: 0, scoreB: 3, phase: "extra", finished: true },
      { teamA: "b", teamB: "c", scoreA: 1, scoreB: 0, phase: "classification", finished: false },
    ]);
    expect(result.find((team) => team.teamId === "a")).toMatchObject({ games: 1, wins: 1, points: 3, goalsFor: 2 });
    expect(result.find((team) => team.teamId === "c")).toMatchObject({ games: 0, points: 0 });
  });

  it("prioriza confronto direto antes dos gols pró com pontos e saldo iguais", () => {
    const scores = [["a","b",1,0],["a","c",0,0],["a","d",0,1],["b","c",0,0],["b","d",2,1],["c","d",1,0]] as const;
    const result = tournamentStandings(["a","b","c","d"], scores.map(([teamA,teamB,scoreA,scoreB]) => ({ teamA,teamB,scoreA,scoreB, phase:"classification" as const,finished:true })));
    expect(result.map(row => row.teamId)).toEqual(["c","a","b","d"]);
    expect(result.find(row => row.teamId === "b")!.goalsFor).toBeGreaterThan(result.find(row => row.teamId === "a")!.goalsFor);
  });

  it("usa a ordem sorteada somente depois dos critérios esportivos", () => {
    const standings = tournamentStandings(["a", "b", "c"], [
      { teamA: "a", teamB: "b", scoreA: 2, scoreB: 0, phase: "classification", finished: true },
      { teamA: "a", teamB: "c", scoreA: 2, scoreB: 0, phase: "classification", finished: true },
      { teamA: "b", teamB: "c", scoreA: 0, scoreB: 0, phase: "classification", finished: true },
    ], ["c", "b", "a"]);
    expect(standings.map(({ teamId }) => teamId)).toEqual(["a", "c", "b"]);
  });
});
