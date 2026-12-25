CREATE FUNCTION public.calculate_monthly_award_winners(
  p_league_id uuid, p_period_start date DEFAULT NULL
)
RETURNS TABLE (
  award_type text, period_start date, points numeric, rounds_played integer,
  metric_value numeric, is_final boolean, player_id uuid, player_name text,
  avatar_url text, goalkeeper_games integer, goals_conceded integer,
  clean_sheets integer
)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH official_rounds AS (
    SELECT round_item.id, date_trunc('month', round_item.date)::date AS month_start
    FROM public.rounds round_item
    WHERE round_item.league_id = p_league_id
      AND round_item.round_type = 'official'
      AND round_item.status = 'finished'
      AND (
        p_period_start IS NULL
        OR date_trunc('month', round_item.date)::date = p_period_start
      )
  ), eligible_stats AS (
    SELECT round_item.month_start, stats.*
    FROM official_rounds round_item
    JOIN public.player_round_stats stats ON stats.round_id = round_item.id
    JOIN public.players player ON player.id = stats.player_id
    JOIN public.league_members member
      ON member.league_id = p_league_id
     AND member.player_id = stats.player_id
    WHERE player.is_selectable
      AND player.member_category = 'player'
  ), position_totals AS (
    SELECT month_start, player_id, player_profile_locked AS profile,
      sum(points)::numeric AS total_points,
      count(DISTINCT round_id)::integer AS rounds,
      sum(wins)::integer AS wins,
      sum(draws)::integer AS draws,
      sum(goals)::integer AS goals,
      sum(assists)::integer AS assists
    FROM eligible_stats
    WHERE games > 0
      AND player_profile_locked IN ('defensive', 'offensive')
    GROUP BY month_start, player_id, player_profile_locked
  ), position_ranked AS (
    SELECT totals.*, row_number() OVER (
      PARTITION BY month_start, profile
      ORDER BY total_points DESC, wins DESC, draws DESC, goals DESC,
        assists DESC, rounds ASC, player_id
    ) AS position
    FROM position_totals totals
  ), scout_totals AS (
    SELECT month_start, player_id,
      sum(points)::numeric AS total_points,
      sum(COALESCE(ranking_points, points))::numeric AS ranked_points,
      count(DISTINCT round_id)::integer AS rounds,
      sum(goals)::integer AS goals,
      sum(assists)::integer AS assists,
      sum(wins)::integer AS wins,
      sum(draws)::integer AS draws
    FROM eligible_stats
    WHERE games > 0
    GROUP BY month_start, player_id
  ), scorer_ranked AS (
    SELECT totals.*, row_number() OVER (
      PARTITION BY month_start
      ORDER BY goals DESC, wins DESC, draws DESC, assists DESC,
        total_points DESC, player_id
    ) AS position
    FROM scout_totals totals
    WHERE goals > 0
  ), assist_ranked AS (
    SELECT totals.*, row_number() OVER (
      PARTITION BY month_start
      ORDER BY assists DESC, wins DESC, draws DESC, goals DESC,
        total_points DESC, player_id
    ) AS position
    FROM scout_totals totals
    WHERE assists > 0
  ), goalkeeper_totals AS (
    SELECT month_start, player_id,
      sum(COALESCE(ranking_points, points))::numeric AS total_points,
      count(DISTINCT round_id)::integer AS rounds,
      sum(goalkeeper_games)::integer AS keeper_games,
      sum(goals_conceded)::integer AS conceded,
      sum(clean_sheets)::integer AS sheets,
      sum(goalkeeper_wins)::integer AS keeper_wins
    FROM eligible_stats
    WHERE goalkeeper_games > 0
    GROUP BY month_start, player_id
    HAVING sum(goalkeeper_games) >= 4
  ), goalkeeper_ranked AS (
    SELECT totals.*, row_number() OVER (
      PARTITION BY month_start
      ORDER BY conceded::numeric / NULLIF(keeper_games, 0) ASC,
        sheets::numeric / NULLIF(keeper_games, 0) DESC,
        keeper_games DESC, keeper_wins DESC, total_points DESC, player_id
    ) AS position
    FROM goalkeeper_totals totals
  ), manager_totals AS (
    SELECT round_item.month_start, profile.player_id,
      sum(lineup.total_points)::numeric AS total_points,
      count(*)::integer AS rounds,
      max(lineup.total_points)::numeric AS best_round,
      COALESCE(scout.wins, 0)::integer AS wins,
      COALESCE(scout.draws, 0)::integer AS draws
    FROM official_rounds round_item
    JOIN public.fantasy_rounds fantasy_round ON fantasy_round.round_id = round_item.id
    JOIN public.fantasy_seasons fantasy_season
      ON fantasy_season.id = fantasy_round.fantasy_season_id
     AND fantasy_season.league_id = p_league_id
    JOIN public.fantasy_lineups lineup ON lineup.fantasy_round_id = fantasy_round.id
    JOIN public.account_profiles profile ON profile.user_id = lineup.user_id
    JOIN public.league_members member
      ON member.league_id = p_league_id
     AND member.player_id = profile.player_id
     AND member.user_id = lineup.user_id
    JOIN public.players player ON player.id = profile.player_id
    LEFT JOIN scout_totals scout
      ON scout.month_start = round_item.month_start
     AND scout.player_id = profile.player_id
    WHERE lineup.status = 'scored'
      AND player.is_selectable
      AND player.member_category = 'player'
    GROUP BY round_item.month_start, profile.player_id, scout.wins, scout.draws
  ), manager_ranked AS (
    SELECT totals.*, row_number() OVER (
      PARTITION BY month_start
      ORDER BY total_points DESC, wins DESC, draws DESC, rounds DESC,
        best_round DESC, player_id
    ) AS position
    FROM manager_totals totals
  ), ranked_mvp AS (
    SELECT totals.*, row_number() OVER (
      PARTITION BY month_start
      ORDER BY ranked_points DESC, wins DESC, draws DESC, goals DESC,
        assists DESC, rounds ASC, player_id
    ) AS position
    FROM scout_totals totals
  ), winners AS (
    SELECT CASE profile
      WHEN 'defensive' THEN 'bestDefenderMonth'
      ELSE 'bestAttackerMonth'
    END::text AS kind,
      month_start, total_points, rounds, total_points AS metric,
      player_id, NULL::integer AS keeper_games,
      NULL::integer AS conceded, NULL::integer AS sheets
    FROM position_ranked
    WHERE position = 1
    UNION ALL
    SELECT 'goldenBootMonth', month_start, total_points, rounds, goals,
      player_id, NULL, NULL, NULL
    FROM scorer_ranked WHERE position = 1
    UNION ALL
    SELECT 'topAssistMonth', month_start, total_points, rounds, assists,
      player_id, NULL, NULL, NULL
    FROM assist_ranked WHERE position = 1
    UNION ALL
    SELECT 'bestGoalkeeperMonth', month_start, total_points, rounds,
      round(conceded::numeric / NULLIF(keeper_games, 0), 2),
      player_id, keeper_games, conceded, sheets
    FROM goalkeeper_ranked WHERE position = 1
    UNION ALL
    SELECT 'bestManagerMonth', month_start, total_points, rounds, total_points,
      player_id, NULL, NULL, NULL
    FROM manager_ranked WHERE position = 1
    UNION ALL
    SELECT 'rankedMvpMonth', month_start, ranked_points, rounds, ranked_points,
      player_id, NULL, NULL, NULL
    FROM ranked_mvp WHERE position = 1
  )
  SELECT winner.kind, winner.month_start, winner.total_points, winner.rounds,
    winner.metric,
    winner.month_start < date_trunc('month', current_date)::date,
    player.id, player.name, player.avatar_url,
    winner.keeper_games, winner.conceded, winner.sheets
  FROM winners winner
  JOIN public.players player ON player.id = winner.player_id
  ORDER BY winner.month_start DESC, CASE winner.kind
    WHEN 'bestDefenderMonth' THEN 1
    WHEN 'bestAttackerMonth' THEN 2
    WHEN 'bestGoalkeeperMonth' THEN 3
    WHEN 'goldenBootMonth' THEN 4
    WHEN 'topAssistMonth' THEN 5
    WHEN 'rankedMvpMonth' THEN 6
    WHEN 'bestManagerMonth' THEN 7
  END;
$$;
REVOKE ALL ON FUNCTION public.calculate_monthly_award_winners(uuid, date) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.get_monthly_award_winners_for_league(
  p_league_id uuid, p_period_start date DEFAULT NULL
)
RETURNS TABLE (
  award_type text, period_start date, points numeric, rounds_played integer,
  metric_value numeric, is_final boolean, player_id uuid, player_name text,
  avatar_url text, goalkeeper_games integer, goals_conceded integer,
  clean_sheets integer
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT winner.* FROM public.calculate_monthly_award_winners(p_league_id, p_period_start) winner
  WHERE public.is_league_member(p_league_id)
    AND EXISTS (SELECT 1 FROM public.leagues league WHERE league.id = p_league_id AND league.is_active);
$$;

CREATE FUNCTION public.read_player_global_profile(
  p_player_id uuid DEFAULT NULL, p_year integer DEFAULT NULL, p_achievements boolean DEFAULT false
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE viewer uuid := auth.uid(); profile_owner_user_id uuid; subject_id uuid; identity jsonb;
BEGIN
  IF viewer IS NULL THEN RETURN NULL; END IF;
  SELECT a.user_id, a.player_id INTO profile_owner_user_id, subject_id
  FROM public.account_profiles a
  WHERE (p_player_id IS NULL AND a.user_id = viewer)
     OR (p_player_id IS NOT NULL AND a.player_id = p_player_id);
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF profile_owner_user_id <> viewer AND NOT EXISTS (
    SELECT 1 FROM public.league_members me
    JOIN public.league_members colleague ON colleague.league_id = me.league_id AND colleague.is_active
    JOIN public.leagues league ON league.id = me.league_id AND league.is_active
    WHERE me.user_id = viewer AND me.is_active AND colleague.user_id = profile_owner_user_id
  ) THEN RETURN NULL; END IF;

  SELECT jsonb_build_object('name', p.name, 'nickname', p.nickname, 'avatar', p.avatar_url,
     'frame', frame.asset_key, 'aura', aura.asset_key, 'banner', banner.asset_key, 'title', title.name, 'nameplate', nameplate.asset_key)
  INTO identity
  FROM public.account_profiles a
  LEFT JOIN public.players p ON p.id = a.player_id
  LEFT JOIN public.account_cosmetic_loadouts look ON look.user_id = a.user_id
  LEFT JOIN public.fantasy_cosmetics frame ON frame.id = look.frame_cosmetic_id
  LEFT JOIN public.fantasy_cosmetics aura ON aura.id = look.aura_cosmetic_id
  LEFT JOIN public.fantasy_cosmetics banner ON banner.id = look.banner_cosmetic_id
  LEFT JOIN public.fantasy_cosmetics title ON title.id = look.title_cosmetic_id
  LEFT JOIN public.fantasy_cosmetics nameplate ON nameplate.id = look.nameplate_cosmetic_id
  WHERE a.user_id = profile_owner_user_id;

  RETURN (
    WITH own_rounds AS MATERIALIZED (
      SELECT r.id, r.league_id, r.date, r.season_id, r.round_type,
        league.name AS league_name, season.number AS season_number,
        stats.games, stats.goals, stats.assists, stats.wins, stats.draws, stats.losses, stats.points
      FROM public.player_round_stats stats
      JOIN public.rounds r ON r.id = stats.round_id AND r.status = 'finished'
      JOIN public.leagues league ON league.id = r.league_id AND NOT league.is_tournament_mode
      LEFT JOIN public.seasons season ON season.id = r.season_id
      WHERE stats.player_id = subject_id AND stats.games > 0
    ), own_tournaments AS MATERIALIZED (
      SELECT r.id, r.date, l.name
      FROM public.tournaments t JOIN public.rounds r ON r.id = t.round_id
      JOIN public.leagues l ON l.id = r.league_id AND l.is_tournament_mode
      WHERE EXISTS (SELECT 1 FROM public.round_players rp WHERE rp.round_id = r.id
          AND rp.player_id = subject_id AND rp.attendance_status = 'present')
        OR EXISTS (SELECT 1 FROM public.matches m JOIN public.match_players p ON p.match_id = m.id
          WHERE m.round_id = r.id AND m.status = 'finished' AND p.player_id = subject_id AND p.result_eligible)
        OR EXISTS (SELECT 1 FROM public.teams team JOIN public.team_players p ON p.team_id = team.id
          WHERE team.round_id = r.id AND p.player_id = subject_id)
    ), leagues AS (
      SELECT DISTINCT league_id, league_name FROM own_rounds
    ), league_rows AS (
      SELECT league_id AS "leagueId", league_name AS "leagueName", season_id AS "seasonId",
        season_number AS "seasonNumber", round_type AS "roundType", max(date) AS date,
        sum(games) AS games, sum(goals) AS goals, sum(assists) AS assists, sum(wins) AS wins,
        sum(draws) AS draws, sum(losses) AS losses, sum(points) AS points
      FROM own_rounds
      WHERE p_year IS NULL OR extract(year FROM date) = p_year
      GROUP BY league_id, league_name, season_id, season_number, round_type
    ), tournament_rows AS (
      SELECT tour.id, tour.name, tour.date,
        EXISTS (
          SELECT 1 FROM public.matches final JOIN public.team_players roster
            ON roster.team_id = CASE WHEN final.score_a > final.score_b THEN final.team_a_id ELSE final.team_b_id END
          WHERE final.round_id = tour.id AND final.tournament_phase = 'final' AND final.status = 'finished'
            AND final.score_a <> final.score_b AND roster.player_id = subject_id
        ) AS champion,
        coalesce((
          SELECT jsonb_agg(jsonb_build_object(
            'status', m.status, 'phase', m.tournament_phase, 'teamA', m.team_a_id, 'teamB', m.team_b_id,
            'scoreA', m.score_a, 'scoreB', m.score_b,
            'players', coalesce((SELECT jsonb_agg(jsonb_build_object('playerId', p.player_id, 'teamId', p.team_id, 'eligible', p.result_eligible))
              FROM public.match_players p WHERE p.match_id = m.id AND p.player_id = subject_id), '[]'::jsonb),
            'events', coalesce((SELECT jsonb_agg(jsonb_build_object(
                'playerId', CASE WHEN e.player_id = subject_id THEN subject_id END,
                'assistPlayerId', CASE WHEN e.assist_player_id = subject_id THEN subject_id END, 'ownGoal', e.is_own_goal))
              FROM public.match_events e WHERE e.match_id = m.id AND e.event_type = 'goal'
                AND subject_id IN (e.player_id, e.assist_player_id)), '[]'::jsonb)
          ) ORDER BY m.created_at, m.id)
          FROM public.matches m WHERE m.round_id = tour.id AND m.status = 'finished'
        ), '[]'::jsonb) AS matches
      FROM own_tournaments tour
      WHERE p_year IS NULL OR extract(year FROM tour.date) = p_year
    ), honors AS (
      SELECT 'monthly:' || a.award_type AS kind, l.league_name AS name, a.period_start AS date,
        l.league_id::text AS origin, NULL::text AS label
      FROM leagues l CROSS JOIN LATERAL public.calculate_monthly_award_winners(l.league_id, NULL) a
      WHERE p_achievements AND a.player_id = subject_id AND a.is_final
      UNION ALL
      SELECT 'belt:' || (belt->>'slug'), l.league_name, (belt->>'roundDate')::date, l.league_id::text, belt->>'name'
      FROM leagues l CROSS JOIN LATERAL jsonb_array_elements(public.get_player_achievement_belts(subject_id, l.league_id)) belt
      WHERE p_achievements
      UNION ALL
      SELECT 'season-podium', l.league_name, season.ended_at::date, season.id::text,
        'Temporada ' || season.number || ' · ' || ranking.position || 'º lugar'
      FROM leagues l JOIN public.seasons season ON season.league_id = l.league_id AND season.status = 'finished'
      CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(season.stats_snapshot->'ranking') = 'array' THEN season.stats_snapshot->'ranking' ELSE '[]'::jsonb END
      ) WITH ORDINALITY ranking(entry, position)
      WHERE p_achievements AND ranking.position <= 3 AND ranking.entry->>'id' = subject_id::text
    )
    SELECT jsonb_build_object(
      'identity', identity, 'playerId', subject_id,
      'years', coalesce((SELECT jsonb_agg(year ORDER BY year DESC) FROM (
        SELECT extract(year FROM date)::integer AS year FROM own_rounds
        UNION SELECT extract(year FROM date)::integer FROM own_tournaments
        UNION SELECT extract(year FROM date)::integer FROM honors WHERE date IS NOT NULL
      ) years), '[]'::jsonb),
      'leagues', coalesce((SELECT jsonb_agg(to_jsonb(lr) ORDER BY lr.date DESC, lr."leagueName") FROM league_rows lr), '[]'::jsonb),
      'tournaments', coalesce((SELECT jsonb_agg(to_jsonb(tr) ORDER BY tr.date DESC, tr.name) FROM tournament_rows tr), '[]'::jsonb),
      'achievements', coalesce((SELECT jsonb_agg(to_jsonb(h) ORDER BY h.date DESC) FROM honors h
        WHERE h.date IS NOT NULL AND (p_year IS NULL OR extract(year FROM h.date) = p_year)), '[]'::jsonb)
    )
  );
END;
$$;
REVOKE ALL ON FUNCTION public.read_player_global_profile(uuid, integer, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.read_player_global_profile(uuid, integer, boolean) TO authenticated;
NOTIFY pgrst, 'reload schema';
