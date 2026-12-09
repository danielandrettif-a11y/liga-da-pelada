import Link from "next/link";
import { getCurrentAccount } from "@/lib/auth";
import { SharedInvite } from "@/components/SharedInvite";

export const dynamic = "force-dynamic";

export default async function InvitePage({ params, searchParams }: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ entrar?: string; error?: string }>;
}) {
  const { token } = await params;
  const { entrar, error } = await searchParams;
  const { client, user } = await getCurrentAccount();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(token)) return <InvalidInvite />;
  const { data } = await client.rpc("lookup_league_invite", { p_token: token });
  const league = data?.[0];
  if (!league) return <InvalidInvite />;
  return <SharedInvite token={token} kind="league" name={league.league_name} user={Boolean(user)} autoEnter={entrar === "1"} error={error} />;
}

function InvalidInvite() {
  return <div className="py-12 text-center"><h1 className="text-2xl font-bold">Convite inválido ou expirado</h1><Link href="/inicio" className="mt-4 inline-block text-accent">Voltar ao início</Link></div>;
}
