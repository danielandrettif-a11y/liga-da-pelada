import { TournamentViewInvite } from "@/components/TournamentViewInvite";
import { ResetTournament } from "@/components/ResetTournament";
import { changeTournamentCover } from "@/lib/actions/tournament-cover";
import Link from "next/link";
import { FinishSeasonCard } from "@/components/FinishSeasonCard";
import { getCurrentAccount, getCurrentAccountIdentity } from "@/lib/auth";
import { logout } from "@/app/login/actions";
import { InstallAppEntry } from "@/components/InstallAppPrompt";
import { CallupAdminCard } from "@/components/CallupAdminCard";
import { TournamentRulesForm } from "@/components/TournamentRulesForm";
import { DeleteTournament } from "@/components/DeleteTournament";
import { LeagueInviteCard } from "@/components/LeagueInviteCard";
import { PlayerAvatar } from "@/components/PlayerAvatar";
import { getActiveCallups } from "@/lib/actions/callups";
import { getLeagueConfig } from "@/lib/actions/league";
import { LeagueModeCard } from "@/components/LeagueModeCard";
import {
  UserPlus,
  Shield,
  ChevronRight,
  Sliders,
  UserRound,
  LogIn,
  LogOut,
  Football,
  ArrowLeftRight,
  ClipboardList,
  ShieldCheck,
  Stadium,
  Bell,
  RotateCcw,
  Microphone,
} from "@/components/icons";
import { getLastCallupStadiumId, getStadiums } from "@/lib/actions/stadiums";
import { getSelectedLeague } from "@/lib/league-context";
import { readManagerSourceLeague } from "@/lib/bq-manager/server";

const ADMIN_SECTIONS = [
  {
    title: "Gerenciar",
    items: [
      {
        href: "/admin/jogadores",
        icon: UserPlus,
        label: "Elenco",
        description: "Cadastrar e classificar pessoas",
      },
      {
        href: "/mais/estadios",
        icon: Stadium,
        label: "Campos e Estádios",
        description: "Cadastrar locais e links do Google Maps",
      },
      {
        href: "/admin/transfermarket",
        icon: ArrowLeftRight,
        label: "Histórico do Transfermarket",
        description: "Ver quem marcou cada pagamento",
      },
      {
        href: "/admin/cadastros",
        icon: ClipboardList,
        label: "Histórico de Cadastros",
        description: "Ver quem entrou no elenco",
      },
      {
        href: "/admin/administradores",
        icon: ShieldCheck,
        label: "Administradores",
        description: "Promover e revisar acessos de ADM",
      },
      {
        href: "/mais/pix",
        icon: ArrowLeftRight,
        label: "PIX de recebimento",
        description: "Cadastrar chaves para encerrar a rodada",
      },
      {
        href: "/mais/caixinha",
        icon: ClipboardList,
        label: "Caixinha e despesas",
        description: "Parcelar compras e ratear por rodada",
      },
    ],
  },
  {
    title: "Configurações",
    items: [
      {
        href: "/admin/pontuacao",
        icon: Sliders,
        label: "Pontuação",
        description: "Configurar regras de pontuação",
      },
      {
        href: "/mais/coletivas",
        icon: Microphone,
        label: "Última coletiva",
        description: "Consultar o chat arquivado da rodada anterior",
      },
      {
        href: "/admin/overall",
        icon: Sliders,
        label: "OVR adaptativo",
        description: "Calcular e auditar notas em modo sombra",
      },
      {
        href: "/admin/cartola",
        icon: ClipboardList,
        label: "Cartola",
        description: "Configurar Fantasy, preços e reprocessamentos",
      },
      {
        href: "/admin/reprocessar",
        icon: RotateCcw,
        label: "Reprocessar temporada",
        description: "Auditar e recalcular o Cartola da temporada ativa",
      },
      {
        href: "/admin/liga",
        icon: Shield,
        label: "Liga",
        description: "Configurar ou excluir esta pelada",
      },
    ],
  },
];

type MaisPageProps = {
  searchParams: Promise<{ aba?: string | string[]; upgrade_required?: string; upgraded?: string; cover?: string }>;
};

export default async function MaisPage({ searchParams }: MaisPageProps) {
  const account = await getCurrentAccount();
  const params = await searchParams;
  const selectedLeague = await getSelectedLeague();
  const requestedTab = Array.isArray(params.aba) ? params.aba[0] : params.aba;
  const activeTab = account.isAdmin && requestedTab === "admin" ? "admin" : "geral";
  const [identity, activeCallups, leagueConfig, stadiums, managerSourceLeagueId, lastStadiumId] = await Promise.all([
    getCurrentAccountIdentity(),
    account.isAdmin ? getActiveCallups() : Promise.resolve([]),
    account.isAdmin ? getLeagueConfig() : Promise.resolve(null),
    account.isAdmin ? getStadiums() : Promise.resolve([]),
    account.user && selectedLeague?.featureTier === "complete"
      ? readManagerSourceLeague(account.client).catch(() => null)
      : Promise.resolve(null),
    account.isAdmin ? getLastCallupStadiumId() : Promise.resolve(null),
  ]);
  const accountName = identity.displayName;
  const playerAvatarUrl = identity.avatarUrl;

  if (selectedLeague?.isTournamentMode && account.isAdmin) return <main className="space-y-5">
    <div><p className="text-xs font-bold uppercase tracking-wider text-accent">{selectedLeague.name}</p><h1 className="mt-1 text-xl font-black">Configurações do torneio</h1></div>
    <form id="capa-torneio" action={changeTournamentCover} className="glass-card min-w-0 space-y-3 overflow-hidden p-4">
      <h2 className="text-sm font-black">Foto de capa do torneio</h2>
      <p className="text-xs text-muted">JPG, PNG ou WebP, até 8 MB.</p>
      <input aria-label="Foto de capa do torneio" name="cover" type="file" required accept="image/jpeg,image/png,image/webp" className="block box-border w-full min-w-0 max-w-full text-sm file:mr-3 file:rounded-lg file:border-0 file:bg-accent file:px-3 file:py-2 file:font-bold file:text-background" />
      <button className="rounded-lg border border-accent px-4 py-2 text-sm font-bold text-accent">Salvar foto</button>
      {params.cover && <p role="status" className="text-sm">{params.cover === "ok" ? "Foto atualizada." : "Não foi possível enviar a foto. Confira o formato e o tamanho e tente novamente."}</p>}
    </form>
    <TournamentRulesForm duration={leagueConfig?.match_duration || 7} goals={leagueConfig?.goals_to_finish ?? 2} />
    <Link href="/mais/torneios" className="glass-card flex min-h-14 items-center justify-between p-4 text-sm font-bold">Abrir torneio <ChevronRight className="h-4 w-4 text-accent" /></Link>
    <Link href="/admin/jogadores" className="glass-card flex min-h-14 items-center justify-between p-4 text-sm font-bold">Gerenciar jogadores <ChevronRight className="h-4 w-4 text-accent" /></Link>
    <Link href="/mais/torneio-vincular" className="glass-card flex min-h-14 items-center justify-between p-4 text-sm font-bold">Vincular convidado à conta <ChevronRight className="h-4 w-4 text-accent" /></Link>
    <Link href="/mais/torneio-administradores" className="glass-card flex min-h-14 items-center justify-between p-4 text-sm font-bold">Administradores <ChevronRight className="h-4 w-4 text-accent" /></Link>
    <LeagueInviteCard returnTo="/mais" />
    <TournamentViewInvite />
    <ResetTournament />
    <DeleteTournament name={selectedLeague.name} />
  </main>;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold text-foreground">Mais</h1>
        <p className="mt-1 text-xs text-muted">
          {activeTab === "admin" ? "Ferramentas de organização e configuração da pelada." : "Sua conta, preferências e outros recursos do app."}
        </p>
      </div>
      {params.upgrade_required && <p role="status" className="rounded-xl border border-accent/25 bg-accent/10 p-3 text-sm text-accent">Este recurso está disponível na pelada Completa.</p>}
      {params.upgraded && <p role="status" className="rounded-xl border border-accent/25 bg-accent/10 p-3 text-sm text-accent">Pelada atualizada para Completa. Os recursos extras já estão liberados.</p>}

      {account.isAdmin && (
        <nav className="grid grid-cols-2 gap-1 rounded-2xl border border-border bg-surface/80 p-1.5 shadow-lg shadow-black/10" aria-label="Áreas da aba Mais">
          <Link
            href="/mais"
            aria-current={activeTab === "geral" ? "page" : undefined}
            className={`flex items-center justify-center gap-2 rounded-xl px-3 py-3 text-xs font-black transition-colors ${
              activeTab === "geral" ? "bg-accent text-background shadow-[0_0_18px_rgba(204,255,0,.18)]" : "text-muted hover:bg-surface-hover hover:text-foreground"
            }`}
          >
            <UserRound className="h-4 w-4" /> Minha área
          </Link>
          <Link
            href="/mais?aba=admin"
            aria-current={activeTab === "admin" ? "page" : undefined}
            className={`flex items-center justify-center gap-2 rounded-xl px-3 py-3 text-xs font-black transition-colors ${
              activeTab === "admin" ? "bg-warning text-background shadow-[0_0_18px_rgba(234,179,8,.18)]" : "text-muted hover:bg-surface-hover hover:text-foreground"
            }`}
          >
            <ShieldCheck className="h-4 w-4" /> Administração
          </Link>
        </nav>
      )}

      {activeTab === "geral" ? (
        <>
          {selectedLeague?.featureTier === "basic" && !selectedLeague.isTournamentMode && <LeagueModeCard />}
          {selectedLeague?.isTournamentMode && <Link href="/mais/torneios" className="glass-card flex items-center gap-3 p-4 text-sm font-black">
            <Football className="h-5 w-5 text-accent" /> Abrir torneio <ChevronRight className="ml-auto h-4 w-4" />
          </Link>}
          {selectedLeague?.id === managerSourceLeagueId && <Link href="/bq-manager" className="glass-card flex items-center gap-3 border border-accent/25 p-4 hover:bg-surface-hover">
            <Football className="h-8 w-8 shrink-0 text-accent" />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-black text-foreground">BQ Manager <span className="ml-1 text-[10px] text-accent">PRÉVIA</span></p>
              <p className="mt-1 text-xs text-muted">Seu clube, cartas BQ e uma nova carreira de técnico</p>
            </div>
            <ChevronRight className="h-4 w-4 shrink-0 text-muted" />
          </Link>}

          {account.user && (
            <div className="glass-card flex items-center gap-3 p-4">
              <PlayerAvatar
                name={accountName || "Usuário"}
                avatarUrl={playerAvatarUrl}
                className="h-11 w-11 shrink-0 rounded-full border border-accent/25 bg-accent/15 text-sm font-black text-accent"
              />
              <div className="min-w-0 flex-1">
                <p className="text-[10px] font-bold uppercase tracking-wider text-muted">Conta conectada</p>
                <p className="truncate text-base font-black text-foreground">{accountName}</p>
                <p className="truncate text-xs text-muted">{account.user.email}</p>
              </div>
              <span className="rounded-full bg-accent/10 px-2 py-1 text-[9px] font-black uppercase text-accent">
                {account.isAdmin ? "ADM" : "Jogador"}
              </span>
            </div>
          )}

          {account.user && (
            <div>
              <h2 className="mb-2 px-1 text-xs font-bold uppercase tracking-wider text-muted">Minha conta</h2>
              <div className="glass-card overflow-hidden">
                {account.profile?.player_id && <Link href="/meu-perfil" className="flex items-center gap-3 px-4 py-3.5 hover:bg-surface-hover">
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-surface"><UserRound className="h-5 w-5 text-accent" /></div>
                  <div className="flex-1">
                    <p className="text-sm font-semibold text-foreground">Meu Perfil</p>
                    <p className="text-xs text-muted">Foto, nome e estilo de jogo</p>
                  </div>
                  <ChevronRight className="h-4 w-4 text-muted" />
                </Link>}
                <Link href="/mais/notificacoes" className={`flex items-center gap-3 px-4 py-3.5 hover:bg-surface-hover ${account.profile?.player_id ? "border-t border-border" : ""}`}>
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-surface"><Bell className="h-5 w-5 text-accent" /></div>
                  <div className="flex-1">
                    <p className="text-sm font-semibold text-foreground">Preferências de notificações</p>
                    <p className="text-xs text-muted">Partidas, Cartola e lembretes por e-mail</p>
                  </div>
                  <ChevronRight className="h-4 w-4 text-muted" />
                </Link>
              </div>
            </div>
          )}

          {account.user && <InstallAppEntry userId={account.user.id} />}

          {account.user ? (
            <form action={logout}>
              <button className="flex w-full items-center justify-center gap-2 rounded-xl border border-border bg-surface py-3 text-sm font-bold text-muted hover:text-foreground">
                <LogOut className="h-4 w-4" /> Sair da conta
              </button>
            </form>
          ) : (
            <Link href="/login" className="flex w-full items-center justify-center gap-2 rounded-xl border border-accent/30 bg-accent/10 py-3 text-sm font-bold text-accent">
              <LogIn className="h-4 w-4" /> Entrar ou criar conta
            </Link>
          )}

          <div className="pb-2 pt-4 text-center">
            <p className="text-xs text-muted/50">Pelada de Baixa Qualidade v0.1.0</p>
            <p className="mt-0.5 text-[10px] text-muted/30">
              Feito com <Football className="mx-1 inline h-3.5 w-3.5" /> para peladas entre amigos
            </p>
          </div>
        </>
      ) : (
        <>
          <div className="rounded-2xl border border-warning/25 bg-[linear-gradient(135deg,rgba(234,179,8,.12),rgba(5,25,14,.88))] p-4">
            <div className="flex items-center gap-3">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-warning/30 bg-warning/10">
                <ShieldCheck className="h-5 w-5 text-warning" />
              </div>
              <div>
                <p className="text-sm font-black text-foreground">Central do administrador</p>
                <p className="mt-0.5 text-xs text-muted">Tudo que altera elenco, rodadas, regras e configurações fica concentrado aqui.</p>
              </div>
            </div>
          </div>

          <Link href="/admin/liga#excluir-pelada" className="flex items-center gap-3 rounded-2xl border border-danger/35 bg-danger/5 p-4 hover:bg-danger/10">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-danger/10">
              <Shield className="h-5 w-5 text-danger" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-black text-foreground">Configurar ou excluir pelada</p>
              <p className="mt-1 text-xs text-muted">A exclusão fica no fim das configurações da liga e exige confirmação pelo nome.</p>
            </div>
            <ChevronRight className="h-4 w-4 shrink-0 text-danger" />
          </Link>

          <CallupAdminCard
            callups={activeCallups}
            stadiums={stadiums}
            lastStadiumId={lastStadiumId}
            playersPerTeam={leagueConfig?.players_per_team || 5}
            teamsPerRound={leagueConfig?.teams_per_round || 3}
            defaultGoalsToFinish={leagueConfig?.goals_to_finish ?? 2}
            featureTier={selectedLeague?.featureTier}
            tournamentMode={selectedLeague?.isTournamentMode}
          />

          {!selectedLeague?.isTournamentMode && <LeagueModeCard />}

          {ADMIN_SECTIONS.map((section) => (
            <div key={section.title}>
              <h2 className="mb-2 px-1 text-xs font-bold uppercase tracking-wider text-muted">
                {section.title}
              </h2>
              <div className="glass-card overflow-hidden">
                {section.items.filter((item) => {
                  if (selectedLeague?.featureTier === "quick") {
                    return ["/mais/estadios", "/admin/transfermarket", "/mais/pix", "/mais/caixinha", "/admin/liga"].includes(item.href);
                  }
                  return selectedLeague?.featureTier === "complete" || !["/mais/coletivas", "/admin/cartola", "/admin/reprocessar"].includes(item.href);
                }).map((item, index) => (
                  <Link key={item.href} href={item.href} className={`flex items-center gap-3 px-4 py-3.5 transition-colors hover:bg-surface-hover ${index < section.items.length - 1 ? "border-b border-border" : ""}`}>
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-surface">
                      <item.icon className="h-5 w-5 text-accent" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-semibold text-foreground">{item.label}</p>
                      <p className="text-xs text-muted">{item.description}</p>
                    </div>
                    <ChevronRight className="h-4 w-4 shrink-0 text-muted" />
                  </Link>
                ))}
              </div>
            </div>
          ))}

          {selectedLeague?.featureTier !== "quick" && <FinishSeasonCard />}
        </>
      )}
    </div>
  );
}
