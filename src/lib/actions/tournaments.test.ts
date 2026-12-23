import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ account: vi.fn(), league: vi.fn(), rpc: vi.fn(), from: vi.fn(), draw: vi.fn(), revalidate: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidate, revalidateTag: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getCurrentAccount: mocks.account }));
vi.mock("@/lib/league-context", () => ({ getSelectedLeague: mocks.league }));
vi.mock("./tournament-ratings", () => ({ drawTournamentPlayers: mocks.draw }));
import { createTournament, renameTournamentTeam, swapTournamentPlayers } from "./tournaments";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.account.mockResolvedValue({ user: { id: "u" }, isAdmin: true, client: { rpc: mocks.rpc, from: mocks.from } });
  mocks.league.mockResolvedValue({ id: "l", role: "admin", isTournamentMode: true });
  mocks.rpc.mockResolvedValue({ data: "round", error: null });
  mocks.from.mockImplementation(() => {
    const query = { select: vi.fn(), eq: vi.fn(), update: vi.fn(), single: vi.fn().mockResolvedValue({ data: { tournament_start_time: "19:00" }, error: null }), maybeSingle: vi.fn().mockResolvedValue({ data: { id: "id" }, error: null }) };
    query.select.mockReturnValue(query); query.eq.mockReturnValue(query); query.update.mockReturnValue(query); return query;
  });
  mocks.draw.mockResolvedValue({ success: true, teams: [["0", "1", "2", "3"], ["4", "5", "6", "7"]] });
});

describe("gestão do torneio", () => {
  it("salva o tempo e os gols escolhidos antes de montar a rodada", async () => {
    const result = await createTournament({ playerIds: Array.from({ length: 8 }, (_, i) => String(i)), teamCount: 2, teamSize: 5, date: "2026-12-07", callupId: null, requestId: "request", duration: 12, goals: 3 });
    expect(result).toEqual({ roundId: "round" });
    expect(mocks.rpc).toHaveBeenNthCalledWith(1, "update_tournament_match_rules", { p_league_id: "l", p_duration: 12, p_goals: 3 });
    expect(mocks.rpc).toHaveBeenNthCalledWith(2, "create_tournament_round_with_mode", expect.objectContaining({ p_start: "19:00", p_mode: "balanced" }));
  });
  it("permite sorteio aleatório sem consultar avaliações", async () => {
    const result = await createTournament({ playerIds: Array.from({ length: 8 }, (_, i) => String(i)), teamCount: 2, teamSize: 5, date: "2026-12-07", callupId: null, requestId: "request", duration: 12, goals: 3, mode: "random" });
    expect(result).toEqual({ roundId: "round" });
    expect(mocks.draw).not.toHaveBeenCalled();
    expect(mocks.rpc).toHaveBeenCalledWith("create_tournament_round_with_mode", expect.objectContaining({ p_mode: "random", p_teams: expect.any(Array) }));
  });
  it("rejeita escalação manual com jogadores duplicados", async () => {
    const result = await createTournament({ playerIds: Array.from({ length: 8 }, (_, i) => String(i)), teamCount: 2, teamSize: 5, date: "2026-12-07", callupId: null, requestId: "request", duration: 12, goals: 3, mode: "manual", teams: [["0", "1", "2", "3"], ["0", "5", "6", "7"]] });
    expect(result.error).toMatch(/exatamente uma vez/);
    expect(mocks.rpc).not.toHaveBeenCalledWith("create_tournament_round_with_mode", expect.anything());
  });
  it("nega alterações para quem não é administrador do torneio", async () => {
    mocks.league.mockResolvedValue({ id: "l", role: "player", isTournamentMode: true });
    expect((await renameTournamentTeam("r", "t", "Azul")).error).toBeTruthy();
    expect((await swapTournamentPlayers("r", "a", "b")).error).toBeTruthy();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it("propaga o bloqueio da troca durante partida ao vivo", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "Encerre a partida ao vivo" } });
    expect(await swapTournamentPlayers("r", "a", "b")).toEqual({ error: "Encerre a partida ao vivo" });
  });
  it("não aceita nome vazio", async () => {
    expect((await renameTournamentTeam("r", "t", "  ")).error).toBeTruthy();
    expect(mocks.from).not.toHaveBeenCalled();
  });
});
