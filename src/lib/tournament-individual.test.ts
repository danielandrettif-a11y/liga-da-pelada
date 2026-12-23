import { describe, expect, it } from "vitest";
import { individualTournamentRanking } from "./tournament-individual";
describe("pontuação individual do torneio", () => {
 it("pontua gols, assistências, vitórias, jogos sem sofrer gol e título pela escalação histórica", () => {
   const rows = individualTournamentRanking([{ status:"finished", phase:"final", teamA:"a", teamB:"b", scoreA:1, scoreB:0,
     players:[{playerId:"x",teamId:"a",eligible:true},{playerId:"y",teamId:"a",eligible:true},{playerId:"z",teamId:"b",eligible:true},{playerId:"n",teamId:"a",eligible:false}],
     events:[{playerId:"x",assistPlayerId:"y",ownGoal:false},{playerId:"z",assistPlayerId:null,ownGoal:true}] }], ["x","y","bench"]);
   expect(rows.find(p => p.playerId === "x")?.points).toBe(14);
   expect(rows.find(p => p.playerId === "y")?.points).toBe(12);
   expect(rows.find(p => p.playerId === "z")?.points).toBe(-1);
   expect(rows.find(p => p.playerId === "z")?.goalsAgainst).toBe(1);
   expect(rows.some(p => p.playerId === "n")).toBe(false);
   expect(rows.find(p => p.playerId === "bench")?.points).toBe(4);
 });
});
