import type { getCurrentAccount } from "@/lib/auth";

type Client = Awaited<ReturnType<typeof getCurrentAccount>>["client"];
const extensions: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
/** Translate addresses returned by the server-only Supabase client for browsers. */
export function publicTournamentCoverUrl(url: string, publicUrl = process.env.NEXT_PUBLIC_SUPABASE_URL, internalUrl = process.env.SUPABASE_INTERNAL_URL) {
  if (!publicUrl || !internalUrl) return url;
  try {
    const source = new URL(url);
    const internal = new URL(internalUrl);
    if (source.origin !== internal.origin || !source.pathname.startsWith("/storage/v1/object/public/league-branding/")) return url;
    return `${publicUrl.replace(/\/$/, "")}${source.pathname}${source.search}`;
  } catch { return url; }
}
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
    const url = publicTournamentCoverUrl(bucket.getPublicUrl(path).data.publicUrl);
    const { data, error } = await client.from("leagues").update({ cover_url: url }).eq("id", leagueId).select("id").maybeSingle();
    if (error || !data) { await bucket.remove([path]); return false; }
    return true;
  } catch { return false; }
}
