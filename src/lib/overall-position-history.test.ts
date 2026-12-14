import { describe, expect, it } from "vitest";
import { buildPositionEvidence, type OverallHistorySource } from "./overall-history";
import { calculatePositionModel } from "./overall-position-model";

function history(elapsedSeconds: number, substitution = false): OverallHistorySource {
  return {
    players: [{ id: "a", playerProfile: "offensive" }, { id: "g", playerProfile: "defensive", isGoalkeeper: true }],
    zeroPointOverrides: [],
    rounds: [{
      id: "r", number: 1, date: "2026-01-01", round_type: "official", status: "finished",
      player_round_stats: [{ player_id: "a", player_profile_locked: "offensive" }],
      matches: [{
        id: "m", status: "finished", team_a_id: "one", team_b_id: "two", score_a: 1, score_b: 0,
        duration_seconds: 420, timer_accumulated_seconds: 420,
        match_players: [{ player_id: "a", team_id: "one", left_elapsed_seconds: substitution ? 200 : null }, { player_id: "g", team_id: "two" }],
        match_goalkeepers: [{ player_id: "keeper", team_id: "one" }, { player_id: "g", team_id: "two" }],
        match_events: [{ player_id: "a", team_id: "one", elapsed_seconds: elapsedSeconds }],
      }],
    }],
  };
}

describe("histórico por posição", () => {
  it("mantém as notas se o mesmo gol for lançado mais tarde", () => {
    const early = history(20);
    const late = history(400);
    const a = buildPositionEvidence(early);
    const b = buildPositionEvidence(late);
    expect(a.evidence).toEqual(b.evidence);
    expect(calculatePositionModel(early.players, a.evidence, 0)).toEqual(calculatePositionModel(late.players, b.evidence, 0));
    expect(a.includedMatches).toBe(1);
  });
  it("informa a exclusão quando o lançamento pode estar após uma substituição", () => {
    const result = buildPositionEvidence(history(400, true));
    expect(result.evidence).toEqual([]);
    expect(result.excludedMatches).toBe(1);
  });
});
