import { describe, expect, it } from "vitest";
import { normalizeTournamentMinutes } from "./TournamentMinutesInput";

describe("edição do tempo do torneio", () => {
  it("permite apagar e digitar números com dois algarismos sem zero à esquerda", () => {
    expect(normalizeTournamentMinutes("")).toBe("");
    expect(normalizeTournamentMinutes("0")).toBe("");
    expect(normalizeTournamentMinutes("010")).toBe("10");
    expect(normalizeTournamentMinutes("007")).toBe("7");
    expect(normalizeTournamentMinutes("90")).toBe("90");
  });
});
