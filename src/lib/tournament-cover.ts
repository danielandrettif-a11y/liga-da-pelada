import type { getCurrentAccount } from "@/lib/auth";

type Client = Awaited<ReturnType<typeof getCurrentAccount>>["client"];
const extensions: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
export function validTournamentCover(file: File) {
  return !!extensions[file.type] && file.size > 0 && file.size <= 8 * 1024 * 1024;
}
export async function saveTournamentCover(client: Client, leagueId: string, file: File): Promise<boolean> {
  if (!validTournamentCover(file)) return false;
  const bucket = client.storage.from("league-branding");
  const path = `${leagueId}/cover-${crypto.randomUUID()}.${extensions[file.type]}`;
  try {
    const { error: uploadError } = await bucket.upload(path, new Uint8Array(await file.arrayBuffer()), { contentType: file.type, cacheControl: "31536000", upsert: false });
    if (uploadError) return false;
    const url = bucket.getPublicUrl(path).data.publicUrl;
    const { data, error } = await client.from("leagues").update({ cover_url: url }).eq("id", leagueId).select("id").maybeSingle();
    if (error || !data) { await bucket.remove([path]); return false; }
    return true;
  } catch { return false; }
}
