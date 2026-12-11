import { describe, expect, it } from "vitest";
import { lineupSignature } from "./fantasy-experience-model";

describe("identidade da escalação", () => {
  it("detecta trocas de vagas mesmo com os mesmos jogadores", () => {
    const common = { captain: "a", scorer: null, assist: null, challenge: null, slotRoles: ["GOL", "DEF"] };
    expect(lineupSignature({ ...common, ids: ["a", "b"] }))
      .not.toBe(lineupSignature({ ...common, ids: ["b", "a"] }));
    expect(lineupSignature({ ...common, ids: ["a", ""] }))
      .not.toBe(lineupSignature({ ...common, ids: ["", "a"] }));
  });
});
