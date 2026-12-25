"use server";

import { revalidatePath } from "next/cache";
import { getCurrentAccount } from "@/lib/auth";

export async function claimAccountPassCosmetic(rewardId: string, cosmeticId: string) {
  const { client, user } = await getCurrentAccount();
  if (!user) return { success: false, error: "Entre para resgatar a recompensa." };
  const { error } = await client.rpc("claim_account_pass_cosmetic", { p_reward: rewardId, p_cosmetic: cosmeticId });
  if (error) return { success: false, error: error.message };
  revalidatePath("/meu-perfil");
  return { success: true };
}

export async function buyAccountPassCosmetic(cosmeticId: string) {
  const { client, user } = await getCurrentAccount();
  if (!user) return { success: false, error: "Entre para usar a loja." };
  const { error } = await client.rpc("buy_account_pass_cosmetic", { p_cosmetic: cosmeticId });
  if (error) return { success: false, error: error.message };
  revalidatePath("/meu-perfil");
  return { success: true };
}
