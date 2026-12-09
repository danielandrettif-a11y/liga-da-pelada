import type { Metadata } from "next";
import Link from "next/link";
import { SharedInvite } from "@/components/SharedInvite";
import { getCurrentAccount } from "@/lib/auth";
import { createServiceClient } from "@/lib/supabase/service";
import { resolveCallupInvite } from "@/lib/callup-invite-server";
import { SITE_URL } from "@/lib/siteUrl";

export const dynamic = "force-dynamic";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ token: string }>;
}): Promise<Metadata> {
  const { token } = await params;
  const callup = await resolveCallupInvite(token);
  const date = callup?.date
    ? new Intl.DateTimeFormat("pt-BR", { weekday: "long", day: "2-digit", month: "2-digit" })
      .format(new Date(`${callup.date}T12:00:00`))
    : null;
  const title = date ? `⚽ Convocação aberta · ${date}` : "⚽ Convocação aberta · Pelada BQ";
  const description = callup
    ? `Confirme sua presença${callup.stadium_name ? ` no ${callup.stadium_name}` : ""} e acompanhe a lista da pelada.`
    : "Confirme sua presença e acompanhe a lista da Pelada BQ.";
  const url = `${SITE_URL}/c/${encodeURIComponent(token)}`;
  const image = `${SITE_URL}/icons/pelada-bq-v2-512.png`;

  return {
    title,
    description,
    alternates: { canonical: url },
    openGraph: {
      title,
      description,
      type: "website",
      url,
      siteName: "Pelada BQ",
      images: [{ url: image, width: 512, height: 512, alt: "Pelada BQ" }],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: [image],
    },
    robots: { index: false, follow: false },
  };
}

export default async function CompactCallupInvitePage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ entrar?: string; error?: string }>;
}) {
  const { token } = await params;
  const callup = await resolveCallupInvite(token);
  if (!callup) return <div className="py-12 text-center"><h1 className="text-2xl font-bold">Convite inválido ou expirado</h1><Link href="/inicio" className="mt-4 inline-block text-accent">Voltar ao início</Link></div>;
  const service = createServiceClient();
  const [{ data: league }, { user }, query] = await Promise.all([
    service!.from("leagues").select("name, is_active, archived_at").eq("id", callup.league_id).maybeSingle(),
    getCurrentAccount(), searchParams,
  ]);
  if (!league?.is_active || league.archived_at) return <div className="py-12 text-center">Convite inválido ou expirado.</div>;
  return <SharedInvite token={token} kind="callup" name={league.name} user={Boolean(user)} autoEnter={query.entrar === "1"} error={query.error} />;
}
