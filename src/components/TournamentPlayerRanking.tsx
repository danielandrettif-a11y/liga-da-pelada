export function TournamentPlayerRanking({ players }: {
  players: { id: string; name: string; points: number }[];
}) {
  const ranking = [...players].sort((a, b) => b.points - a.points || a.name.localeCompare(b.name, "pt-BR"));
  return <section className="rounded-2xl border border-border bg-surface p-4">
    <h2 className="font-black">Pontuação dos jogadores</h2>
    <p className="mt-2 text-xs leading-5 text-muted">Gol +5 · Assistência +3 · Jogo sem sofrer gol +3 · Vitória +2 · Título +4 · Cada gol sofrido −1</p>
    <ul className="mt-3 divide-y divide-border">
      {ranking.map((player) => <li className="flex justify-between gap-3 py-2 text-sm" key={player.id}>
        <span>{player.name}</span><strong className="shrink-0 text-accent">{player.points} pts</strong>
      </li>)}
    </ul>
  </section>;
}
