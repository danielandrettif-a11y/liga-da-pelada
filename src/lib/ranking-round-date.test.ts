import { describe, expect, it } from "vitest";
import { formatRankingRoundDate } from "./ranking";

describe("data no detalhamento da rodada", () => {
  it("mostra a data com ou sem horário enviado pela API", () => {
    expect(formatRankingRoundDate("2026-12-10", 9)).toBe("10/12/2026");
    expect(formatRankingRoundDate("2026-12-10T03:00:00.000Z", 9)).toBe("10/12/2026");
  });

  it("mantém o detalhamento acessível se a data for inválida ou ausente", () => {
    for (const date of [undefined, null, "", "2026-02-30", "inválida"]) {
      expect(formatRankingRoundDate(date, 9)).toBe("Rodada 9");
    }
  });
});
