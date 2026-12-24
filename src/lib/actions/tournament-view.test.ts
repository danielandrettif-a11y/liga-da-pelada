import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ account: vi.fn(), league: vi.fn(), rpc: vi.fn(), from: vi.fn(), draw: vi.fn(), revalidate: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getCurrentAccount: mocks.account }));
vi.mock("@/lib/league-context", () => ({ getSelectedLeague: mocks.league }));
vi.mock("./tournament-ratings", () => ({ drawTournamentPlayers: mocks.draw }));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidate, revalidateTag: mocks.revalidate }));
import { resetTournament } from "./tournaments";
import { getTournamentViewInvite } from "./tournament-view";

beforeEach(() => {
  vi.resetAllMocks();
  mocks.account.mockResolvedValue({ isAdmin: true, client: { rpc: mocks.rpc, from: mocks.from } });
  mocks.league.mockResolvedValue({ id: "league", role: "admin", isTournamentMode: true });
  mocks.rpc.mockResolvedValue({ data: "round", error: null });
});

describe("acesso ao torneio", () => {
  it("impede que alguém sem administração obtenha o convite ou resete o torneio", async () => {
    mocks.account.mockResolvedValue({ isAdmin: false, client: { rpc: mocks.rpc } });
    expect(await getTournamentViewInvite()).toHaveProperty("error");
    expect(await resetTournament(false)).toHaveProperty("error");
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it("emite o convite para a liga selecionada", async () => {
    mocks.rpc.mockResolvedValue({ data: "secret", error: null });
    expect(await getTournamentViewInvite()).toEqual({ token: "secret" });
    expect(mocks.rpc).toHaveBeenCalledWith("get_tournament_view_invite", { p_league: "league" });
  });
  it("mantém times ao resetar sem sorteio", async () => {
    expect(await resetTournament(false)).toEqual({ roundId: "round" });
    expect(mocks.rpc).toHaveBeenCalledWith("reset_tournament", { p_league: "league", p_teams: null });
    expect(mocks.draw).not.toHaveBeenCalled();
  });
  it("sorteia os jogadores atuais antes de chamar o reset", async () => {
    const current = [{ team_players: [{ player_id: "a" }] }, { team_players: [{ player_id: "b" }] }];
    mocks.from.mockReturnValue({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { rounds: { teams: current } }, error: null }) }) }) });
    mocks.draw.mockResolvedValue({ success: true, teams: [["b"], ["a"]] });
    expect(await resetTournament(true)).toEqual({ roundId: "round" });
    expect(mocks.draw).toHaveBeenCalledWith(["a", "b"], 2);
    expect(mocks.rpc).toHaveBeenCalledWith("reset_tournament", { p_league: "league", p_teams: [["b"], ["a"]] });
  });
  it("não apaga partidas se o sorteio falhar", async () => {
    mocks.from.mockReturnValue({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { rounds: { teams: [] } }, error: null }) }) }) });
    mocks.draw.mockResolvedValue({ success: false, error: "Avalie os jogadores" });
    expect(await resetTournament(true)).toEqual({ error: "Avalie os jogadores" });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});
