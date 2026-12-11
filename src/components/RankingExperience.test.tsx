import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { RankingExperience } from "./RankingExperience";
import type { RankingExperienceData } from "@/lib/ranking";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/actions/stats", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const entry = {
  player: { id: "player-1", name: "Atleta", player_profile: "offensive" },
  games: 1, wins: 1, draws: 0, losses: 0, goals: 1, assists: 0, points: 7, legacyPoints: 7, positionBonus: 0,
  winRate: 100, awards: { roundMvp: 0, topScorer: 0, topAssister: 0, kingOfWins: 0 },
  awardSeasons: [], seasonPosition: 1, positionChange: null,
} as unknown as RankingExperienceData["general"][number];
const data: RankingExperienceData = { seasonLabel: "Temporada 1", general: [entry], monthly: null, latestRound: null };

describe("aba da rodada atual", () => {
  it("aparece com os dados da rodada ativa", () => {
    const html = renderToStaticMarkup(<RankingExperience data={{ ...data, currentRound: { id: "r", number: 9, date: "2026-12-10", entries: [entry] } }} currentPlayerId={null} initialView="current" />);
    expect(html).toContain("Rodada atual");
    expect(html).toContain("prévia das partidas encerradas");
    expect(html).toContain("Atleta");
  });
  it("mantém só os três períodos quando não há rodada ativa", () => {
    const html = renderToStaticMarkup(<RankingExperience data={data} currentPlayerId={null} />);
    expect(html).not.toContain("Rodada atual");
    expect(html).toContain("Temporada");
    expect(html).toContain("Última rodada");
  });
});
