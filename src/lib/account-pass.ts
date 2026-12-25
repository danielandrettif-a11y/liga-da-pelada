import "server-only";

import { getCurrentAccount, getCurrentAccountIdentity } from "@/lib/auth";
import type { SeasonPassDashboard } from "@/lib/actions/fantasy";
import { buildCosmeticsDashboard } from "@/modules/cosmetics/application/build-dashboard";
import type { CosmeticRow, CosmeticsDashboardRows } from "@/modules/cosmetics/domain/dashboard-types";

type AccountPassData = {
  total: number;
  bonus: number;
  participations: number;
  spent: number;
  started?: boolean;
  events?: Array<SeasonPassDashboard["events"][number] & { leagueName: string }>;
  rewards?: Array<CosmeticsDashboardRows["rewards"][number] & { selected: string | null }>;
  shop?: { id: string; house: number; price: number; cosmetic: CosmeticRow }[];
};

export async function readAccountPass(details: boolean) {
  const account = await getCurrentAccount();
  if (!account.user) return null;
  const [{ data, error }, identity] = await Promise.all([
    account.client.rpc("read_account_pass", { p_details: details }),
    details ? getCurrentAccountIdentity() : Promise.resolve(null),
  ]);
  if (error) throw new Error("Não foi possível carregar a Trilha BQ.");
  if (!data) return null;

  const row = data as AccountPassData;
  const progress = Math.min(40, row.total);
  const rewards = row.rewards || [];
  const pass: SeasonPassDashboard = {
    authenticated: true, available: true, progress, maxProgress: 40,
    mode: "athlete", participations: row.participations, activeWeeks: row.total / 4,
    validLineups: row.total / 4, shopCycleRemainder: 0, shopBonusPoints: row.bonus,
    nextMilestone: rewards.find((reward) => reward.house > progress)?.house ?? null,
    playerName: identity?.displayName ?? null, playerAvatarUrl: identity?.avatarUrl ?? null,
    events: row.events || [],
  };
  const cosmetics = buildCosmeticsDashboard({
    fantasySeasonId: null, isAdmin: false, owned: [], catalog: [], rewards,
    choices: rewards.flatMap((reward) => reward.selected ? [{ reward_id: reward.id, cosmetic_id: reward.selected }] : []),
    loadout: null, pass: { progress, total_progress_points: row.total, shop_bonus_points: row.bonus },
    shop: (row.shop || []).map((item) => ({
      id: item.id, price_points: item.price, cosmetic: item.cosmetic, purchased_at: null, source_reward_id: "",
    })),
  });
  const houseById = new Map((row.shop || []).map((item) => [item.id, item.house]));
  cosmetics.shop.hasStarted = Boolean(row.started) || cosmetics.shop.items.length > 0;
  cosmetics.shop.spentPoints = row.spent;
  cosmetics.shop.balancePoints = Math.max(0, cosmetics.shop.extraPointsEarned - row.spent);
  for (const item of cosmetics.shop.items) item.sourceHouse = houseById.get(item.id) ?? 0;
  return { pass, cosmetics };
}
