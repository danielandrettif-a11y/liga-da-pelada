import { RosterDirectory } from "@/components/RosterDirectory";
import { getRosterGroups } from "@/lib/actions/players";
import { getUnreadRosterPlayers } from "@/lib/actions/registrations";
import { getSeasonPassDashboard } from "@/lib/actions/fantasy";
import { getAllPlayersEquippedCosmeticsMap, getMyCosmeticsDashboard, type EquippedCosmeticsSummary } from "@/lib/actions/cosmetics";
import { SeasonPassExperience } from "@/components/fantasy/SeasonPassExperience";
import { CollectiveRoom } from "@/components/CollectiveRoom";
import { getCollectiveRoom } from "@/lib/actions/collective";
import { getSelectedLeague } from "@/lib/league-context";

export const revalidate = 0;

export default async function JogadoresPage({ searchParams }: PageProps<"/jogadores">) {
  const { tab, view, filter, stats, reward } = await searchParams;
  const selectedLeague = await getSelectedLeague();
  const tournamentMode = Boolean(selectedLeague?.isTournamentMode);
  const shouldLoadCollective = !tournamentMode && ( view === "collective" || tab === "coletiva");
  const shouldLoadPass = !tournamentMode && (view === "pass" || tab === "passe" || typeof reward === "string");
  const initialFilter = filter === "players" || filter === "wags" || filter === "supporters" ? filter : "all";
  const initialStatsMode = stats === "friendly" ? "friendly" : "ranked";
  const passDataRequest = shouldLoadPass
    ? Promise.all([getSeasonPassDashboard(), getMyCosmeticsDashboard()]).then(([pass, cosmetics]) => ({ pass, cosmetics }))
    : Promise.resolve(null);
  const [rankedRoster, friendlyRoster, unreadRoster, passData, cosmeticsMap, collectiveRoom] = await Promise.all([
    getRosterGroups("official"),
    tournamentMode ? Promise.resolve(null) : getRosterGroups("friendly"),
    getUnreadRosterPlayers(),
    passDataRequest,
    getAllPlayersEquippedCosmeticsMap(),
    shouldLoadCollective ? getCollectiveRoom() : Promise.resolve(null),
  ]);
  const isCompleteLeague = !tournamentMode && selectedLeague?.featureTier === "complete";

  const playerCosmetics: Record<string, EquippedCosmeticsSummary> = Object.fromEntries(cosmeticsMap.entries());

  return (
    <div className="min-w-0 space-y-5">
      <div>
        <h1 className="text-xl font-bold text-foreground">Elenco</h1>
        <p className="mt-0.5 text-xs text-muted">{tournamentMode ? "Jogadores e torcida do torneio" : "Jogadores, convidados e a comunidade da pelada"}</p>
      </div>

      <RosterDirectory
        tournamentMode={tournamentMode}
        officialPlayers={{ ranked: rankedRoster.officialPlayers, friendly: friendlyRoster?.officialPlayers ?? rankedRoster.officialPlayers }}
        activeGuests={{ ranked: rankedRoster.activeGuests, friendly: friendlyRoster?.activeGuests ?? rankedRoster.activeGuests }}
        wags={rankedRoster.wags}
        supporters={rankedRoster.supporters}
        playerCosmetics={playerCosmetics}
        unreadPlayerIds={unreadRoster.playerIds}
        unreadSeenThrough={unreadRoster.seenThrough}
        initialView={shouldLoadCollective && isCompleteLeague ? "collective" : shouldLoadPass && isCompleteLeague ? "pass" : "roster"}
        initialFilter={initialFilter}
        initialStatsMode={initialStatsMode}
        seasonPassProgress={passData?.pass.progress}
        seasonPassMaxProgress={passData?.pass.maxProgress}
        seasonPass={passData ? <SeasonPassExperience pass={passData.pass} cosmetics={passData.cosmetics} rewardId={typeof reward === "string" ? reward : undefined} /> : undefined}
        collective={collectiveRoom ? <CollectiveRoom room={collectiveRoom} /> : undefined}
        collectiveLoaded={shouldLoadCollective}
        showCollective={isCompleteLeague}
        showPass={isCompleteLeague}
      />
    </div>
  );
}
