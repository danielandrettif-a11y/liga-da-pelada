import { describe, expect, it, vi } from "vitest";
import { saveTournamentCover, validTournamentCover, publicTournamentCoverUrl } from "./tournament-cover";

describe("capa do torneio", () => {
  it("corrige capas já salvas com endereço interno sem alterar outras imagens", () => {
    const internal = "http://supabase:8000";
    const publicUrl = "https://api.example.com";
    expect(publicTournamentCoverUrl(`${internal}/storage/v1/object/public/league-branding/team/cover.jpg`, publicUrl, internal))
      .toBe(`${publicUrl}/storage/v1/object/public/league-branding/team/cover.jpg`);
    expect(publicTournamentCoverUrl("https://other.example.com/cover.jpg", publicUrl, internal)).toBe("https://other.example.com/cover.jpg");
  });
  it("aceita apenas imagens suportadas dentro do limite", () => {
    expect(validTournamentCover(new File(["x"], "capa.png", { type: "image/png" }))).toBe(true);
    expect(validTournamentCover(new File(["x"], "capa.svg", { type: "image/svg+xml" }))).toBe(false);
    expect(validTournamentCover(new File([new Uint8Array(8 * 1024 * 1024 + 1)], "x.jpg", { type: "image/jpeg" }))).toBe(false);
  });
  it("remove a imagem enviada se não conseguir associá-la ao torneio", async () => {
    const remove = vi.fn().mockResolvedValue({ error: null });
    const bucket = { upload: vi.fn().mockResolvedValue({ error: null }), getPublicUrl: () => ({ data: { publicUrl: "https://example.com/capa" } }), remove };
    const client = { storage: { from: () => bucket }, from: () => ({ update: () => ({ eq: () => ({ select: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }) }) };
    expect(await saveTournamentCover(client as never, "league-id", new File(["x"], "x.png", { type: "image/png" }))).toBe(false);
    expect(remove).toHaveBeenCalledOnce();
  });
});
