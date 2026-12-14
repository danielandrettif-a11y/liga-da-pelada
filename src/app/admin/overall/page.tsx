import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowLeft } from "@/components/icons";
import { OverallShadowPanel } from "@/components/OverallShadowPanel";
import { getOverallShadowAdminData, getExperimentalOverallComparison } from "@/lib/actions/overall";
import { getCurrentAccount } from "@/lib/auth";

export default async function OverallAdminPage() {
  const account = await getCurrentAccount();
  if (!account.isAdmin) redirect("/");
  const data = await getOverallShadowAdminData();
  if (!data) redirect("/");
  const experimental = await getExperimentalOverallComparison();

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <Link href="/mais" className="flex h-10 w-10 items-center justify-center rounded-full bg-surface transition-colors hover:bg-surface-hover" aria-label="Voltar para Mais">
          <ArrowLeft className="h-5 w-5 text-muted" />
        </Link>
        <div><h1 className="text-xl font-black text-foreground">OVR adaptativo</h1><p className="mt-0.5 text-xs text-muted">Auditoria segura antes de publicar qualquer nota.</p></div>
      </div>
      <section className="glass-card space-y-3 p-4">
        <h2 className="font-black text-foreground">Comparação experimental do OVR</h2>
        <p className="text-xs text-muted">Simulação com as rodadas oficiais encerradas, usando o histórico de linha e a posição cadastrada. Jogos com passagem pelo gol são excluídos integralmente. As notas públicas não são alteradas.</p>
        <p className="text-xs text-muted">Novo motor · {experimental.coverage.included} partidas analisadas · {experimental.coverage.excluded} excluídas por dados insuficientes ou troca de jogadores. Os gols são contados por partida, sem usar o momento do lançamento.</p>
        {experimental.publishedThroughRoundId !== experimental.throughRoundId && <p className="text-xs font-bold text-warning">O OVR publicado está em uma rodada diferente da simulação. A comparação também reflete essa diferença.</p>}
        {experimental.rows.map(row => (
          <div key={row.playerId} className="border-t border-border pt-2 text-xs text-muted">
            <p className="font-bold text-foreground">{row.name} {row.isGoalkeeper ? "· Goleiro cadastrado" : ""}</p>
            <p>Publicado {row.published?.toFixed(1) ?? "—"} · Experimental de linha {row.overall.toFixed(1)} · ATA {row.attack.toFixed(1)} · DEF {row.defense.toFixed(1)} · GOL publicado {row.goalkeeper?.toFixed(1) ?? "—"} · {row.lineRounds} rodadas de linha</p>
            {row.positionModels[1] && <p>Novo motor · Geral {row.positionModels[1].overall?.toFixed(1) ?? "Sem amostra"} · ATA {row.positionModels[1].attack?.toFixed(1) ?? "—"} {row.positionModels[1].attackRounds > 0 && row.positionModels[1].attackRounds < 3 ? "(provisório)" : ""} · DEF {row.positionModels[1].defense?.toFixed(1) ?? "—"} · GOL {row.positionModels[1].goalkeeper?.toFixed(1) ?? "—"} {row.positionModels[1].goalkeeperRounds > 0 && row.positionModels[1].goalkeeperRounds < 3 ? "(provisório)" : ""} · Rodadas linha {row.positionModels[1].attackRounds} · Gol {row.positionModels[1].goalkeeperRounds}</p>}
            <p>Novo geral com peso extra 0% {row.positionModels[0]?.overall?.toFixed(1) ?? "—"} · 25% {row.positionModels[1]?.overall?.toFixed(1) ?? "—"} · 50% {row.positionModels[2]?.overall?.toFixed(1) ?? "—"}</p>
          </div>
        ))}
      </section>
      <OverallShadowPanel initialData={data} />
    </div>
  );
}
