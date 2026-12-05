import { beforeEach, describe, expect, it, vi } from "vitest";
import { StatisticsApiError } from "@/modules/statistics/infrastructure/http-statistics-gateway";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

const getStatisticsApiSessionMock = vi.fn();
const getSelectedLeagueMock = vi.fn();
const getAdminClientMock = vi.fn();
const getCurrentAccountMock = vi.fn();

vi.mock("@/modules/statistics/infrastructure/statistics-api-session", () => ({
  getStatisticsApiSession: () => getStatisticsApiSessionMock(),
}));

vi.mock("../league-context", () => ({
  getSelectedLeague: () => getSelectedLeagueMock(),
}));

vi.mock("../auth", () => ({
  getAdminClient: () => getAdminClientMock(),
  getCurrentAccount: () => getCurrentAccountMock(),
}));

import {
  getOverallShadowAdminData,
  recalculateOverallShadow,
  publishOverallShadow,
  recalculateAndPublishFluidOverall,
  refreshFluidOverallSafely,
} from "./overall";

describe("Server Actions: overall", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("delegates getOverallShadowAdminData to gateway when api session is enabled", async () => {
    const mockGateway = {
      getOverallShadowAdminData: vi.fn().mockResolvedValue({
        latestRun: { id: "run-1" },
        snapshots: [],
        pendingPlayers: [],
      }),
    };
    getStatisticsApiSessionMock.mockResolvedValue({
      enabled: true,
      gateway: mockGateway,
    });
    getSelectedLeagueMock.mockResolvedValue({ id: "league-1", role: "admin" });

    const result = await getOverallShadowAdminData();
    expect(result?.latestRun?.id).toBe("run-1");
    expect(mockGateway.getOverallShadowAdminData).toHaveBeenCalledWith("league-1");
  });

  it("delegates recalculateOverallShadow to gateway when api session is enabled", async () => {
    const mockGateway = {
      recalculateOverallShadow: vi.fn().mockResolvedValue({
        success: true,
        runId: "run-2",
      }),
    };
    getStatisticsApiSessionMock.mockResolvedValue({
      enabled: true,
      gateway: mockGateway,
    });
    getSelectedLeagueMock.mockResolvedValue({ id: "league-1", role: "admin" });

    const result = await recalculateOverallShadow();
    expect(result).toEqual({ success: true, runId: "run-2" });
    expect(mockGateway.recalculateOverallShadow).toHaveBeenCalledWith("league-1");
  });

  it("delegates publishOverallShadow to gateway when api session is enabled", async () => {
    const mockGateway = {
      publishOverallShadow: vi.fn().mockResolvedValue({ success: true }),
    };
    getStatisticsApiSessionMock.mockResolvedValue({
      enabled: true,
      gateway: mockGateway,
    });
    getSelectedLeagueMock.mockResolvedValue({ id: "league-1", role: "admin" });

    const result = await publishOverallShadow("run-2");
    expect(result).toEqual({ success: true });
    expect(mockGateway.publishOverallShadow).toHaveBeenCalledWith("league-1", "run-2");
  });

  it("delegates recalculateAndPublishFluidOverall to gateway when api session is enabled", async () => {
    const mockGateway = {
      recalculateAndPublishFluidOverall: vi.fn().mockResolvedValue({ success: true, published: true }),
    };
    getStatisticsApiSessionMock.mockResolvedValue({
      enabled: true,
      gateway: mockGateway,
    });
    getSelectedLeagueMock.mockResolvedValue({ id: "league-1", role: "admin" });

    const result = await recalculateAndPublishFluidOverall();
    expect(result).toEqual({ success: true, published: true });
    expect(mockGateway.recalculateAndPublishFluidOverall).toHaveBeenCalledWith("league-1");
  });

  it("delegates refreshFluidOverallSafely to gateway when api session is enabled", async () => {
    const mockGateway = {
      refreshFluidOverallSafely: vi.fn().mockResolvedValue({ success: true }),
    };
    getStatisticsApiSessionMock.mockResolvedValue({
      enabled: true,
      gateway: mockGateway,
    });
    getSelectedLeagueMock.mockResolvedValue({ id: "league-1", role: "admin" });

    const result = await refreshFluidOverallSafely("rodada-finalizada");
    expect(result).toEqual({ success: true });
    expect(mockGateway.refreshFluidOverallSafely).toHaveBeenCalledWith("league-1", "rodada-finalizada");
  });

  it("uses the database implementation when the Overall refresh route is missing", async () => {
    const mockGateway = {
      refreshFluidOverallSafely: vi.fn().mockRejectedValue(new StatisticsApiError("Route not found", 404)),
    };
    const single = vi.fn().mockResolvedValue({ data: null, error: { message: "Missing formula" } });
    const from = vi.fn().mockReturnValue({
      select: vi.fn().mockReturnValue({ eq: vi.fn().mockReturnValue({ single }) }),
    });
    getStatisticsApiSessionMock.mockResolvedValue({ gateway: mockGateway });
    getSelectedLeagueMock.mockResolvedValue({ id: "league-1", role: "admin" });
    getAdminClientMock.mockResolvedValue({ from });
    getCurrentAccountMock.mockResolvedValue({ user: { id: "admin-1" } });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(refreshFluidOverallSafely("fechamento")).resolves.toEqual({
        success: false,
        error: "A fórmula v20 não foi encontrada. Confirme a migration 242.",
      });
      expect(from).toHaveBeenCalledWith("overall_formula_versions");
    } finally {
      log.mockRestore();
    }
  });

  it("reports a refresh failure without retrying a possibly committed API request", async () => {
    const mockGateway = {
      refreshFluidOverallSafely: vi.fn().mockRejectedValue(new StatisticsApiError("Unavailable", 503)),
    };
    getStatisticsApiSessionMock.mockResolvedValue({ gateway: mockGateway });
    getSelectedLeagueMock.mockResolvedValue({ id: "league-1", role: "admin" });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(refreshFluidOverallSafely("fechamento")).resolves.toEqual({
        success: false,
        error: "Não foi possível atualizar o OVR.",
      });
      expect(getAdminClientMock).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });

  it("returns null for getOverallShadowAdminData when session disabled and user is not admin", async () => {
    getStatisticsApiSessionMock.mockResolvedValue(null);
    getAdminClientMock.mockResolvedValue(null);
    getSelectedLeagueMock.mockResolvedValue({ id: "league-1", role: "player" });

    const result = await getOverallShadowAdminData();
    expect(result).toBeNull();
  });
});

