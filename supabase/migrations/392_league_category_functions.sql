BEGIN;
CREATE OR REPLACE FUNCTION public.get_monthly_award_winners_for_league(p_league_id uuid, p_period_start date DEFAULT NULL::date)
 RETURNS TABLE(award_type text, period_start date, points numeric, rounds_played integer, metric_value numeric, is_final boolean, player_id uuid, player_name text, avatar_url text, goalkeeper_games integer, goals_conceded integer, clean_sheets integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  WITH official_rounds AS (
    SELECT round_item.id, date_trunc('month', round_item.date)::date AS month_start
    FROM public.rounds round_item
    JOIN public.leagues league ON league.id = round_item.league_id AND league.is_active
    WHERE round_item.league_id = p_league_id
      AND public.is_league_member(p_league_id)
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
    WHERE public.selectable_in_group(p_league_id, player.id)
      AND public.category_in_group(p_league_id, player.id) = 'player'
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
      AND public.selectable_in_group(p_league_id, player.id)
      AND public.category_in_group(p_league_id, player.id) = 'player'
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
$function$;



CREATE OR REPLACE FUNCTION public.get_player_achievement_belts(p_player_id uuid, p_league_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH official_holder AS (
    SELECT member.player_id
    FROM public.league_members member
    JOIN public.players player ON player.id = member.player_id
    WHERE member.league_id = p_league_id
      AND member.player_id = p_player_id
      AND member.is_active = true
      AND public.selectable_in_group(p_league_id, player.id) = true
      AND public.category_in_group(p_league_id, player.id) = 'player'
  ),
  official_rounds AS (
    SELECT round_item.id, round_item.number, round_item.date
    FROM public.rounds round_item
    WHERE round_item.league_id = p_league_id
      AND round_item.round_type = 'official'
      AND round_item.status = 'finished'
  ),
  round_metrics AS (
    SELECT 'top_scorer'::TEXT AS slug, stats.player_id,
      stats.goals::INTEGER AS record_value, round_item.id AS round_id,
      round_item.number AS round_number, round_item.date AS round_date
    FROM public.player_round_stats stats
    JOIN official_rounds round_item ON round_item.id = stats.round_id
    JOIN public.players player ON player.id = stats.player_id
    JOIN public.league_members member ON member.player_id = stats.player_id
      AND member.league_id = p_league_id AND member.is_active = true
    WHERE stats.goals > 0 AND public.selectable_in_group(p_league_id, player.id) = true
      AND public.category_in_group(p_league_id, player.id) = 'player'

    UNION ALL

    SELECT 'top_assister'::TEXT, stats.player_id,
      stats.assists::INTEGER, round_item.id, round_item.number, round_item.date
    FROM public.player_round_stats stats
    JOIN official_rounds round_item ON round_item.id = stats.round_id
    JOIN public.players player ON player.id = stats.player_id
    JOIN public.league_members member ON member.player_id = stats.player_id
      AND member.league_id = p_league_id AND member.is_active = true
    WHERE stats.assists > 0 AND public.selectable_in_group(p_league_id, player.id) = true
      AND public.category_in_group(p_league_id, player.id) = 'player'
  ),
  ranked_round_metrics AS (
    SELECT metric.*,
      row_number() OVER (
        PARTITION BY metric.slug
        ORDER BY metric.record_value DESC, metric.round_date ASC,
          metric.round_number ASC, metric.player_id
      ) AS belt_position
    FROM round_metrics metric
  ),
  personal_belts AS (
    SELECT jsonb_build_object(
      'slug', metric.slug,
      'name', CASE metric.slug WHEN 'top_scorer' THEN 'Cinturão do Artilheiro' ELSE 'Cinturão do Garçom' END,
      'description', CASE metric.slug
        WHEN 'top_scorer' THEN 'Recorde de gols marcados por um jogador em uma única rodada oficial.'
        ELSE 'Recorde de assistências feitas por um jogador em uma única rodada oficial.' END,
      'recordValue', metric.record_value,
      'unit', CASE metric.slug WHEN 'top_scorer' THEN 'gols na rodada' ELSE 'assistências na rodada' END,
      'scope', 'player', 'roundId', metric.round_id,
      'roundNumber', metric.round_number, 'roundDate', metric.round_date, 'team', NULL
    ) AS belt
    FROM ranked_round_metrics metric
    WHERE metric.belt_position = 1 AND metric.player_id = p_player_id
  ),
  legacy_team_belts AS (
    SELECT legacy.belt
    FROM jsonb_array_elements(COALESCE(
      public.get_player_achievement_belts_v1(p_player_id, p_league_id), '[]'::jsonb
    )) AS legacy(belt)
    WHERE legacy.belt->>'scope' = 'team'
  ),
  all_belts AS (
    SELECT belt FROM personal_belts
    UNION ALL
    SELECT belt FROM legacy_team_belts
  )
  SELECT CASE WHEN EXISTS (SELECT 1 FROM official_holder)
    THEN COALESCE(jsonb_agg(all_belts.belt ORDER BY all_belts.belt->>'slug'), '[]'::jsonb)
    ELSE '[]'::jsonb END
  FROM all_belts;
$function$;



CREATE OR REPLACE FUNCTION public.get_player_achievement_belts_v1(p_player_id uuid, p_league_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH official_rounds AS (
    SELECT round_item.id, round_item.number, round_item.date
    FROM public.rounds round_item
    WHERE round_item.league_id = p_league_id
      AND round_item.round_type = 'official'
      AND round_item.status = 'finished'
  ),
  player_metrics AS (
    SELECT
      'top_scorer'::TEXT AS slug,
      stats.player_id,
      sum(stats.goals)::INTEGER AS record_value,
      max(round_item.date) FILTER (WHERE stats.goals > 0) AS achieved_at
    FROM public.player_round_stats stats
    JOIN official_rounds round_item ON round_item.id = stats.round_id
    JOIN public.players player ON player.id = stats.player_id
    WHERE public.selectable_in_group(p_league_id, player.id) = true
      AND public.category_in_group(p_league_id, player.id) IN ('player', 'guest')
    GROUP BY stats.player_id
    HAVING sum(stats.goals) > 0

    UNION ALL

    SELECT
      'top_assister'::TEXT AS slug,
      stats.player_id,
      sum(stats.assists)::INTEGER AS record_value,
      max(round_item.date) FILTER (WHERE stats.assists > 0) AS achieved_at
    FROM public.player_round_stats stats
    JOIN official_rounds round_item ON round_item.id = stats.round_id
    JOIN public.players player ON player.id = stats.player_id
    WHERE public.selectable_in_group(p_league_id, player.id) = true
      AND public.category_in_group(p_league_id, player.id) IN ('player', 'guest')
    GROUP BY stats.player_id
    HAVING sum(stats.assists) > 0
  ),
  ranked_player_metrics AS (
    SELECT metric.*,
      row_number() OVER (
        PARTITION BY metric.slug
        ORDER BY metric.record_value DESC, metric.achieved_at ASC, metric.player_id
      ) AS belt_position
    FROM player_metrics metric
  ),
  personal_belts AS (
    SELECT jsonb_build_object(
      'slug', metric.slug,
      'name', CASE metric.slug
        WHEN 'top_scorer' THEN 'Cinturão do Artilheiro'
        ELSE 'Cinturão do Garçom'
      END,
      'description', CASE metric.slug
        WHEN 'top_scorer' THEN 'Maior marca de gols da história oficial desta liga.'
        ELSE 'Maior marca de assistências da história oficial desta liga.'
      END,
      'recordValue', metric.record_value,
      'unit', CASE metric.slug
        WHEN 'top_scorer' THEN 'gols'
        ELSE 'assistências'
      END,
      'scope', 'player',
      'roundId', NULL,
      'roundNumber', NULL,
      'roundDate', metric.achieved_at,
      'team', NULL
    ) AS belt
    FROM ranked_player_metrics metric
    WHERE metric.belt_position = 1
      AND metric.player_id = p_player_id
  ),
  team_results AS (
    SELECT
      match_item.round_id,
      round_item.number AS round_number,
      round_item.date AS round_date,
      match_item.id AS match_id,
      match_item.match_order,
      match_item.created_at,
      match_item.team_a_id AS team_id,
      match_item.score_a > match_item.score_b AS won
    FROM public.matches match_item
    JOIN official_rounds round_item
      ON round_item.id = match_item.round_id
    WHERE match_item.status = 'finished'

    UNION ALL

    SELECT
      match_item.round_id,
      round_item.number,
      round_item.date,
      match_item.id,
      match_item.match_order,
      match_item.created_at,
      match_item.team_b_id,
      match_item.score_b > match_item.score_a
    FROM public.matches match_item
    JOIN official_rounds round_item
      ON round_item.id = match_item.round_id
    WHERE match_item.status = 'finished'
  ),
  marked_results AS (
    SELECT result_item.*,
      sum(
        CASE WHEN result_item.won THEN 0 ELSE 1 END
      ) OVER (
        PARTITION BY result_item.round_id, result_item.team_id
        ORDER BY
          COALESCE(result_item.match_order, 2147483647),
          result_item.created_at,
          result_item.match_id
      ) AS streak_group
    FROM team_results result_item
  ),
  streaks AS (
    SELECT
      result_item.round_id,
      result_item.round_number,
      result_item.round_date,
      result_item.team_id,
      count(*)::INTEGER AS record_value,
      (
        array_agg(
          result_item.match_id
          ORDER BY
            COALESCE(result_item.match_order, 2147483647) DESC,
            result_item.created_at DESC,
            result_item.match_id DESC
        )
      )[1] AS achieved_match_id,
      max(
        COALESCE(result_item.match_order, 2147483647)
      ) AS achieved_order
    FROM marked_results result_item
    WHERE result_item.won = true
    GROUP BY
      result_item.round_id,
      result_item.round_number,
      result_item.round_date,
      result_item.team_id,
      result_item.streak_group
  ),
  ranked_streaks AS (
    SELECT streak.*,
      row_number() OVER (
        ORDER BY
          streak.record_value DESC,
          streak.round_date ASC,
          streak.achieved_order ASC,
          streak.team_id
      ) AS belt_position
    FROM streaks streak
  ),
  team_holder AS (
    SELECT
      streak.*,
      team.name,
      team.color,
      team.crest_url
    FROM ranked_streaks streak
    JOIN public.teams team
      ON team.id = streak.team_id
    WHERE streak.belt_position = 1
  ),
  team_holder_roster AS (
    SELECT DISTINCT match_player.player_id
    FROM team_holder holder
    JOIN public.match_players match_player
      ON match_player.match_id = holder.achieved_match_id
     AND match_player.team_id = holder.team_id

    UNION

    SELECT team_player.player_id
    FROM team_holder holder
    JOIN public.team_players team_player
      ON team_player.team_id = holder.team_id
    WHERE NOT EXISTS (
      SELECT 1
      FROM public.match_players match_player
      WHERE match_player.match_id = holder.achieved_match_id
        AND match_player.team_id = holder.team_id
    )
  ),
  team_belt AS (
    SELECT jsonb_build_object(
      'slug', 'team_win_streak',
      'name', 'Cinturão da Sequência',
      'description',
        'Escalação com a maior sequência de vitórias em uma rodada oficial.',
      'recordValue', holder.record_value,
      'unit', 'vitórias seguidas',
      'scope', 'team',
      'roundId', holder.round_id,
      'roundNumber', holder.round_number,
      'roundDate', holder.round_date,
      'team', jsonb_build_object(
        'id', holder.team_id,
        'name', holder.name,
        'color', holder.color,
        'crestUrl', holder.crest_url,
        'members', COALESCE(
          (
            SELECT jsonb_agg(
              jsonb_build_object(
                'id', player.id,
                'name', player.name,
                'avatarUrl', player.avatar_url
              )
              ORDER BY player.name
            )
            FROM team_holder_roster roster
            JOIN public.players player
              ON player.id = roster.player_id
          ),
          '[]'::jsonb
        )
      )
    ) AS belt
    FROM team_holder holder
    WHERE EXISTS (
      SELECT 1
      FROM team_holder_roster roster
      WHERE roster.player_id = p_player_id
    )
  ),
  all_belts AS (
    SELECT belt FROM personal_belts

    UNION ALL

    SELECT belt FROM team_belt
  )
  SELECT COALESCE(
    jsonb_agg(
      all_belts.belt
      ORDER BY all_belts.belt->>'slug'
    ),
    '[]'::jsonb
  )
  FROM all_belts;
$function$;



CREATE OR REPLACE FUNCTION public.get_public_player_speed_ratings_for_league(p_league_id uuid)
 RETURNS TABLE(player_id uuid, speed_rating smallint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT member.player_id, member.speed_rating
  FROM public.league_members member
  JOIN public.players player ON player.id = member.player_id
  WHERE member.league_id = p_league_id AND member.is_active
    AND public.is_league_member(p_league_id)
    AND public.category_in_group(p_league_id, player.id) = 'player' AND public.selectable_in_group(p_league_id, player.id)
    AND member.player_profile IN ('defensive','offensive')
    AND COALESCE(cardinality(member.overall_traits), 0) BETWEEN 1 AND 2
    AND member.speed_rating BETWEEN 1 AND 3;
$function$;



CREATE OR REPLACE FUNCTION public.link_tournament_guest(p_league_id uuid, p_guest_id uuid, p_player_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE tournament_round uuid;
BEGIN
  IF NOT public.is_league_admin(p_league_id) OR NOT EXISTS (
    SELECT 1 FROM public.leagues WHERE id = p_league_id AND is_tournament_mode
  ) THEN RAISE EXCEPTION 'Acesso restrito ao administrador do torneio.'; END IF;
  IF p_guest_id IS NULL OR p_player_id IS NULL OR p_guest_id = p_player_id THEN
    RAISE EXCEPTION 'Escolha dois perfis diferentes.';
  END IF;
  PERFORM 1 FROM public.leagues WHERE id = p_league_id FOR UPDATE;
  PERFORM 1 FROM public.players WHERE id IN (p_guest_id,p_player_id) ORDER BY id FOR UPDATE;
  IF NOT EXISTS (SELECT 1 FROM public.league_members m JOIN public.players p ON p.id=m.player_id
    WHERE m.league_id=p_league_id AND m.player_id=p_guest_id AND m.is_active
      AND public.category_in_group(p_league_id, p.id)='guest' AND public.selectable_in_group(p_league_id, p.id) AND m.user_id IS NULL)
    OR EXISTS (SELECT 1 FROM public.account_profiles WHERE player_id=p_guest_id)
    OR NOT EXISTS (SELECT 1 FROM public.league_members m JOIN public.account_profiles a ON a.user_id=m.user_id AND a.player_id=m.player_id
      WHERE m.league_id=p_league_id AND m.player_id=p_player_id AND m.is_active)
  THEN RAISE EXCEPTION 'Escolha um convidado sem conta e uma conta participante do torneio.'; END IF;

  SELECT t.round_id INTO tournament_round FROM public.tournaments t
    JOIN public.rounds r ON r.id=t.round_id WHERE r.league_id=p_league_id FOR UPDATE OF r;
  IF tournament_round IS NOT NULL THEN
    PERFORM 1 FROM public.matches WHERE round_id=tournament_round ORDER BY id FOR UPDATE;
    IF EXISTS (SELECT 1 FROM public.team_players tp JOIN public.teams t ON t.id=tp.team_id
      WHERE t.round_id=tournament_round AND tp.player_id=p_player_id)
    OR EXISTS (SELECT 1 FROM public.match_players mp JOIN public.matches m ON m.id=mp.match_id
      WHERE m.round_id=tournament_round AND mp.player_id=p_player_id)
    THEN RAISE EXCEPTION 'A conta oficial já participou de um time ou partida deste torneio.'; END IF;
    IF EXISTS (SELECT 1 FROM public.match_players WHERE player_id=p_player_id AND is_active)
      AND EXISTS (SELECT 1 FROM public.match_players mp JOIN public.matches m ON m.id=mp.match_id
        WHERE m.round_id=tournament_round AND mp.player_id=p_guest_id AND mp.is_active)
    THEN RAISE EXCEPTION 'A conta oficial já está em uma partida ativa.'; END IF;

    DELETE FROM public.round_players WHERE round_id=tournament_round AND player_id=p_player_id
      AND EXISTS (SELECT 1 FROM public.round_players WHERE round_id=tournament_round AND player_id=p_guest_id);
    UPDATE public.round_players SET player_id=p_player_id WHERE round_id=tournament_round AND player_id=p_guest_id;
    UPDATE public.team_players tp SET player_id=p_player_id FROM public.teams t
      WHERE tp.team_id=t.id AND t.round_id=tournament_round AND tp.player_id=p_guest_id;
    UPDATE public.match_players mp SET player_id=p_player_id FROM public.matches m
      WHERE mp.match_id=m.id AND m.round_id=tournament_round AND mp.player_id=p_guest_id;
    UPDATE public.match_goalkeepers g SET player_id=p_player_id FROM public.matches m
      WHERE g.match_id=m.id AND m.round_id=tournament_round AND g.player_id=p_guest_id;
    UPDATE public.match_goalkeeper_stints g SET player_id=p_player_id FROM public.matches m
      WHERE g.match_id=m.id AND m.round_id=tournament_round AND g.player_id=p_guest_id;
    UPDATE public.match_events e SET player_id=CASE WHEN e.player_id=p_guest_id THEN p_player_id ELSE e.player_id END,
      assist_player_id=CASE WHEN e.assist_player_id=p_guest_id THEN p_player_id ELSE e.assist_player_id END,
      goalkeeper_a_player_id=CASE WHEN e.goalkeeper_a_player_id=p_guest_id THEN p_player_id ELSE e.goalkeeper_a_player_id END,
      goalkeeper_b_player_id=CASE WHEN e.goalkeeper_b_player_id=p_guest_id THEN p_player_id ELSE e.goalkeeper_b_player_id END
      FROM public.matches m WHERE e.match_id=m.id AND m.round_id=tournament_round
        AND p_guest_id IN (e.player_id,e.assist_player_id,e.goalkeeper_a_player_id,e.goalkeeper_b_player_id);
    UPDATE public.match_substitutions s SET
      player_out_id=CASE WHEN s.player_out_id=p_guest_id THEN p_player_id ELSE s.player_out_id END,
      player_in_id=CASE WHEN s.player_in_id=p_guest_id THEN p_player_id ELSE s.player_in_id END
      FROM public.matches m WHERE s.match_id=m.id AND m.round_id=tournament_round
        AND p_guest_id IN (s.player_out_id,s.player_in_id);
    UPDATE public.matches SET referee_player_id=p_player_id WHERE round_id=tournament_round AND referee_player_id=p_guest_id;
    UPDATE public.teams SET captain_player_id=p_player_id WHERE round_id=tournament_round AND captain_player_id=p_guest_id;
    UPDATE public.teams SET fixed_goalkeeper_player_id=p_player_id WHERE round_id=tournament_round AND fixed_goalkeeper_player_id=p_guest_id;
    UPDATE public.rounds SET best_goalkeeper_player_id=p_player_id WHERE id=tournament_round AND best_goalkeeper_player_id=p_guest_id;
    IF EXISTS (SELECT 1 FROM public.player_round_stats WHERE round_id=tournament_round AND player_id=p_player_id)
      AND EXISTS (SELECT 1 FROM public.player_round_stats WHERE round_id=tournament_round AND player_id=p_guest_id)
    THEN RAISE EXCEPTION 'Os dois perfis já possuem estatísticas nesta rodada.'; END IF;
    UPDATE public.player_round_stats SET player_id=p_player_id WHERE round_id=tournament_round AND player_id=p_guest_id;
    IF EXISTS (SELECT 1 FROM public.player_round_fitness WHERE round_id=tournament_round AND player_id=p_player_id)
      AND EXISTS (SELECT 1 FROM public.player_round_fitness WHERE round_id=tournament_round AND player_id=p_guest_id)
    THEN RAISE EXCEPTION 'Os dois perfis já possuem dados físicos nesta rodada.'; END IF;
    UPDATE public.player_round_fitness SET player_id=p_player_id WHERE round_id=tournament_round AND player_id=p_guest_id;
    IF EXISTS (SELECT 1 FROM public.player_round_stat_overrides target
      JOIN public.player_round_stat_overrides guest ON guest.round_id=target.round_id AND guest.override_type=target.override_type
      WHERE target.round_id=tournament_round AND target.player_id=p_player_id AND guest.player_id=p_guest_id)
    THEN RAISE EXCEPTION 'Os dois perfis já possuem ajustes de estatísticas nesta rodada.'; END IF;
    UPDATE public.player_round_stat_overrides SET player_id=p_player_id WHERE round_id=tournament_round AND player_id=p_guest_id;
    IF EXISTS (SELECT 1 FROM public.round_payments WHERE round_id=tournament_round AND player_id=p_player_id)
      AND EXISTS (SELECT 1 FROM public.round_payments WHERE round_id=tournament_round AND player_id=p_guest_id)
    THEN RAISE EXCEPTION 'Os dois perfis já possuem pagamentos nesta rodada.'; END IF;
    UPDATE public.round_payments SET player_id=p_player_id WHERE round_id=tournament_round AND player_id=p_guest_id;
    UPDATE public.round_payment_charge_lines SET player_id=p_player_id WHERE round_id=tournament_round AND player_id=p_guest_id;
    UPDATE public.round_payment_obligations SET player_id=p_player_id WHERE round_id=tournament_round AND player_id=p_guest_id;
    UPDATE public.round_payment_events SET player_id=p_player_id WHERE round_id=tournament_round AND player_id=p_guest_id;
    UPDATE public.round_payment_audit SET target_player_id=p_player_id WHERE round_id=tournament_round AND target_player_id=p_guest_id;
    UPDATE public.round_payment_audit SET changed_by_player_id=p_player_id WHERE round_id=tournament_round AND changed_by_player_id=p_guest_id;
  END IF;

  DELETE FROM public.callup_entries source USING public.callups callup
    WHERE source.callup_id=callup.id AND callup.league_id=p_league_id AND source.player_id=p_player_id
      AND EXISTS (SELECT 1 FROM public.callup_entries guest WHERE guest.callup_id=source.callup_id AND guest.player_id=p_guest_id);
  UPDATE public.callup_entries e SET player_id=p_player_id FROM public.callups c WHERE e.callup_id=c.id AND c.league_id=p_league_id AND e.player_id=p_guest_id;
  DELETE FROM public.callup_withdrawals source WHERE source.league_id=p_league_id AND source.player_id=p_player_id
    AND EXISTS (SELECT 1 FROM public.callup_withdrawals guest WHERE guest.callup_id=source.callup_id AND guest.player_id=p_guest_id);
  UPDATE public.callup_withdrawals SET player_id=p_player_id WHERE league_id=p_league_id AND player_id=p_guest_id;
  UPDATE public.callup_replacement_slots s SET
    vacated_player_id=CASE WHEN s.vacated_player_id=p_guest_id THEN p_player_id ELSE s.vacated_player_id END,
    replacement_player_id=CASE WHEN s.replacement_player_id=p_guest_id THEN p_player_id ELSE s.replacement_player_id END
    FROM public.callups c WHERE s.callup_id=c.id AND c.league_id=p_league_id
      AND p_guest_id IN (s.vacated_player_id,s.replacement_player_id);
  INSERT INTO public.tournament_player_ratings(league_id,player_id,stars,updated_at)
    SELECT league_id,p_player_id,stars,updated_at FROM public.tournament_player_ratings WHERE league_id=p_league_id AND player_id=p_guest_id
    ON CONFLICT (league_id,player_id) DO UPDATE SET stars=EXCLUDED.stars,updated_at=EXCLUDED.updated_at;
  DELETE FROM public.tournament_player_ratings WHERE league_id=p_league_id AND player_id=p_guest_id;
  UPDATE public.league_members SET is_active=false WHERE league_id=p_league_id AND player_id=p_guest_id;
  INSERT INTO public.sports_admin_audit (league_id,action,changed_by,payload)
    VALUES (p_league_id,'tournament_guest_linked',auth.uid(),jsonb_build_object('guest_player_id',p_guest_id,'official_player_id',p_player_id,'round_id',tournament_round));
END;
$function$;



CREATE OR REPLACE FUNCTION public.recalculate_fantasy_season_pass(p_fantasy_season_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  recalculated BOOLEAN;
  profile_row RECORD;
  round_row RECORD;
  participation_total INTEGER;
  participation_remainder INTEGER;
  shop_bonus_total INTEGER;
  cycle_total INTEGER;
  lineup_total INTEGER;
  total_progress_total INTEGER;
BEGIN
  recalculated := public.recalculate_fantasy_season_pass_pre_participation_cycle_112(p_fantasy_season_id);
  IF NOT COALESCE(recalculated, false) THEN
    RETURN false;
  END IF;

  FOR profile_row IN
    SELECT account.user_id, account.player_id, public.category_in_group(p_fantasy_season_id, player.id)
    FROM public.account_profiles account
    JOIN public.players player ON player.id = account.player_id
  LOOP
    IF profile_row.member_category IN ('wag', 'supporter') THEN
      SELECT valid_lineups, total_progress_points
      INTO lineup_total, total_progress_total
      FROM public.fantasy_season_passes
      WHERE fantasy_season_id = p_fantasy_season_id
        AND user_id = profile_row.user_id;

      UPDATE public.fantasy_season_passes
      -- WAG e Torcida: toda escalação válida vale +1 ponto de loja.
      -- Ao completar a trilha, entram também os +5 pontos de conclusão.
      SET shop_bonus_points = COALESCE(lineup_total, 0)
            + CASE WHEN COALESCE(total_progress_total, 0) >= 40 THEN 5 ELSE 0 END,
          goals_assists_remainder = 0,
          updated_at = now()
      WHERE fantasy_season_id = p_fantasy_season_id
        AND user_id = profile_row.user_id;
      CONTINUE;
    END IF;

    participation_total := 0;
    participation_remainder := 0;
    shop_bonus_total := 0;

    FOR round_row IN
      SELECT COALESCE(stat.games, 0)::INTEGER AS games
      FROM public.fantasy_rounds fantasy_round
      JOIN public.rounds round_item ON round_item.id = fantasy_round.round_id
      LEFT JOIN public.player_round_stats stat
        ON stat.round_id = round_item.id AND stat.player_id = profile_row.player_id
      WHERE fantasy_round.fantasy_season_id = p_fantasy_season_id
        AND round_item.status = 'finished'
        AND round_item.round_type = 'official'
      ORDER BY round_item.date, round_item.number
    LOOP
      participation_total := participation_total + round_row.games;
      IF round_row.games <= 0 THEN
        CONTINUE;
      END IF;

      cycle_total := participation_remainder + round_row.games;
      IF cycle_total >= 5 THEN
        -- Nunca dois pontos na mesma rodada; o excedente fica pronto para a próxima.
        shop_bonus_total := shop_bonus_total + 1;
        participation_remainder := LEAST(cycle_total - 5, 4);
      ELSE
        participation_remainder := cycle_total;
      END IF;
    END LOOP;

    SELECT total_progress_points INTO total_progress_total
    FROM public.fantasy_season_passes
    WHERE fantasy_season_id = p_fantasy_season_id
      AND user_id = profile_row.user_id;

    UPDATE public.fantasy_season_passes
    SET participations = participation_total,
        shop_bonus_points = shop_bonus_total
          + CASE WHEN COALESCE(total_progress_total, 0) >= 40 THEN 5 ELSE 0 END,
        goals_assists_remainder = participation_remainder,
        updated_at = now()
    WHERE fantasy_season_id = p_fantasy_season_id
      AND user_id = profile_row.user_id;
  END LOOP;

  RETURN true;
END;
$function$;



CREATE OR REPLACE FUNCTION public.reconcile_fantasy_official_predictions(p_round_id uuid, p_is_test boolean DEFAULT false)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE container_id UUID; top_goals INTEGER; top_assists INTEGER;
BEGIN
  SELECT max(stat.goals), max(stat.assists) INTO top_goals, top_assists
  FROM public.player_round_stats stat JOIN public.players player ON player.id = stat.player_id
  WHERE stat.round_id = p_round_id AND public.category_in_group(p_round_id, player.id) = 'player' AND public.selectable_in_group(p_round_id, player.id) = true;
  top_goals := COALESCE(top_goals, 0); top_assists := COALESCE(top_assists, 0);

  IF p_is_test THEN
    SELECT id INTO container_id FROM public.fantasy_test_sessions WHERE round_id = p_round_id;
    WITH calculated AS (
      SELECT l.id,
        CASE WHEN top_goals > 0 AND EXISTS (SELECT 1 FROM public.player_round_stats stat JOIN public.players player ON player.id=stat.player_id WHERE stat.round_id=p_round_id AND stat.player_id=l.top_scorer_player_id AND stat.goals=top_goals AND public.category_in_group(p_round_id, player.id)='player' AND public.selectable_in_group(p_round_id, player.id)) THEN COALESCE((l.predictions_snapshot->'topScorer'->>'reward')::NUMERIC,0) ELSE 0 END scorer,
        CASE WHEN top_assists > 0 AND EXISTS (SELECT 1 FROM public.player_round_stats stat JOIN public.players player ON player.id=stat.player_id WHERE stat.round_id=p_round_id AND stat.player_id=l.top_assist_player_id AND stat.assists=top_assists AND public.category_in_group(p_round_id, player.id)='player' AND public.selectable_in_group(p_round_id, player.id)) THEN COALESCE((l.predictions_snapshot->'topAssist'->>'reward')::NUMERIC,0) ELSE 0 END assist,
        COALESCE((l.score_breakdown->>'challenge')::NUMERIC,0) challenge
      FROM public.fantasy_test_lineups l WHERE l.test_session_id=container_id AND l.status='scored'
    ) UPDATE public.fantasy_test_lineups target_l SET prediction_points=calculated.scorer+calculated.assist+calculated.challenge,
      total_points=target_l.player_points+calculated.scorer+calculated.assist+calculated.challenge,
      score_breakdown=COALESCE(target_l.score_breakdown,'{}'::JSONB)||jsonb_build_object('topScorer',calculated.scorer,'topAssist',calculated.assist)
    FROM calculated WHERE target_l.id=calculated.id;
    WITH ranked AS (
      SELECT l.id, rank() OVER (ORDER BY l.total_points DESC) AS position
      FROM public.fantasy_test_lineups l WHERE l.test_session_id=container_id AND l.status='scored'
    ) UPDATE public.fantasy_test_lineups target_l SET round_position=ranked.position
      FROM ranked WHERE target_l.id=ranked.id;
  ELSE
    SELECT id INTO container_id FROM public.fantasy_rounds WHERE round_id = p_round_id;
    WITH calculated AS (
      SELECT l.id,
        CASE WHEN top_goals > 0 AND EXISTS (SELECT 1 FROM public.player_round_stats stat JOIN public.players player ON player.id=stat.player_id WHERE stat.round_id=p_round_id AND stat.player_id=l.top_scorer_player_id AND stat.goals=top_goals AND public.category_in_group(p_round_id, player.id)='player' AND public.selectable_in_group(p_round_id, player.id)) THEN COALESCE((l.predictions_snapshot->'topScorer'->>'reward')::NUMERIC,0) ELSE 0 END scorer,
        CASE WHEN top_assists > 0 AND EXISTS (SELECT 1 FROM public.player_round_stats stat JOIN public.players player ON player.id=stat.player_id WHERE stat.round_id=p_round_id AND stat.player_id=l.top_assist_player_id AND stat.assists=top_assists AND public.category_in_group(p_round_id, player.id)='player' AND public.selectable_in_group(p_round_id, player.id)) THEN COALESCE((l.predictions_snapshot->'topAssist'->>'reward')::NUMERIC,0) ELSE 0 END assist,
        COALESCE((l.score_breakdown->>'challenge')::NUMERIC,0) challenge
      FROM public.fantasy_lineups l WHERE l.fantasy_round_id=container_id AND l.status='scored'
    ) UPDATE public.fantasy_lineups target_l SET prediction_points=calculated.scorer+calculated.assist+calculated.challenge,
      total_points=target_l.player_points+calculated.scorer+calculated.assist+calculated.challenge+COALESCE((target_l.score_breakdown->>'cardBonus')::NUMERIC,0),
      score_breakdown=COALESCE(target_l.score_breakdown,'{}'::JSONB)||jsonb_build_object('topScorer',calculated.scorer,'topAssist',calculated.assist)
    FROM calculated WHERE target_l.id=calculated.id;
  END IF;
  RETURN true;
END;
$function$;



CREATE OR REPLACE FUNCTION public.replace_team_draft_captain(p_draft_id uuid, p_team_slot integer, p_player_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  selected_draft public.team_drafts%ROWTYPE;
  selected_round public.rounds%ROWTYPE;
  stats record;
  previous_order integer;
  player_is_in_pool boolean;
BEGIN
  PERFORM public.assert_team_draft_admin(p_draft_id);
  SELECT * INTO selected_draft FROM public.team_drafts WHERE id = p_draft_id FOR UPDATE;
  IF NOT FOUND OR selected_draft.status NOT IN ('setup', 'paused') THEN
    RAISE EXCEPTION 'Pause ou reinicie o Draft antes de trocar capitães.';
  END IF;
  SELECT * INTO selected_round FROM public.rounds WHERE id = selected_draft.round_id;
  SELECT win_rate, rounds_count INTO stats FROM public.player_season_stats
  WHERE player_id = p_player_id AND season_id = selected_round.season_id
    AND round_type = 'official' AND rounds_count >= 3;
  IF selected_draft.callup_id IS NOT NULL THEN
    SELECT EXISTS (
      SELECT 1 FROM public.callup_entries entry
      JOIN public.players player ON player.id = entry.player_id
      WHERE entry.callup_id = selected_draft.callup_id AND entry.status = 'confirmed'
        AND entry.player_id = p_player_id
        AND public.category_in_group(p_draft_id, player.id) = 'player' AND public.selectable_in_group(p_draft_id, player.id) = true
    ) INTO player_is_in_pool;
  ELSE
    SELECT EXISTS (
      SELECT 1 FROM public.round_players participant
      JOIN public.players player ON player.id = participant.player_id
      WHERE participant.round_id = selected_draft.round_id
        AND participant.player_id = p_player_id
        AND public.category_in_group(p_draft_id, player.id) = 'player' AND public.selectable_in_group(p_draft_id, player.id) = true
    ) INTO player_is_in_pool;
  END IF;
  IF NOT COALESCE(player_is_in_pool, false) OR stats.rounds_count IS NULL THEN
    RAISE EXCEPTION 'Novo capitão não elegível.';
  END IF;

  SELECT selection_order INTO previous_order FROM public.team_draft_captains
  WHERE draft_id = p_draft_id AND team_slot = p_team_slot;
  DELETE FROM public.team_draft_picks WHERE draft_id = p_draft_id AND player_id = p_player_id;
  UPDATE public.team_draft_captains SET captain_player_id = p_player_id,
    win_rate_snapshot = COALESCE(stats.win_rate, 0),
    official_rounds_snapshot = COALESCE(stats.rounds_count, 0),
    selection_order = previous_order
  WHERE draft_id = p_draft_id AND team_slot = p_team_slot;
  UPDATE public.team_draft_picks SET pick_number = pick_number + 1000
  WHERE draft_id = p_draft_id;
  WITH ordered AS (
    SELECT id, row_number() OVER (ORDER BY pick_number, created_at, id) AS next_number
    FROM public.team_draft_picks WHERE draft_id = p_draft_id
  )
  UPDATE public.team_draft_picks pick SET pick_number = ordered.next_number
  FROM ordered WHERE pick.id = ordered.id;
  UPDATE public.team_drafts SET status = CASE WHEN status = 'paused' THEN CASE
      WHEN previous_order IS NULL THEN 'setup'
      WHEN (SELECT count(*) FROM public.team_draft_picks WHERE draft_id = p_draft_id) >=
        (SELECT count(*) - 3 FROM public.team_draft_players WHERE draft_id = p_draft_id)
      THEN 'completed' ELSE 'active' END ELSE status END,
    current_pick = (SELECT count(*) + 1 FROM public.team_draft_picks WHERE draft_id = p_draft_id),
    pause_reason = NULL, updated_at = now()
  WHERE id = p_draft_id;
  RETURN true;
END;
$function$;



CREATE OR REPLACE FUNCTION public.save_fantasy_lineup(p_round_id uuid, p_player_ids uuid[], p_captain_player_id uuid DEFAULT NULL::uuid, p_top_scorer_player_id uuid DEFAULT NULL::uuid, p_top_assist_player_id uuid DEFAULT NULL::uuid, p_challenge_player_id uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  target_fantasy_season_id UUID;
  max_lineup_players INTEGER := 5;
  available_budget NUMERIC(10,2);
  calculated_lineup_cost NUMERIC(10,2);
  official_count INTEGER;
  saved_lineup_id UUID;
  bargain_target UUID;
  bargain_discount_percent NUMERIC := 0;
BEGIN
  SELECT fantasy_round.fantasy_season_id, public.fantasy_lineup_size(p_round_id)
  INTO target_fantasy_season_id, max_lineup_players
  FROM public.fantasy_rounds fantasy_round
  JOIN public.rounds round_item ON round_item.id = fantasy_round.round_id
  JOIN public.seasons season ON season.id = round_item.season_id
  JOIN public.leagues league ON league.id = season.league_id
  WHERE fantasy_round.round_id = p_round_id;

  IF COALESCE(cardinality(p_player_ids), 0) <> max_lineup_players THEN
    RAISE EXCEPTION 'A escalação precisa ter exatamente % jogadores.', max_lineup_players;
  END IF;

  IF p_captain_player_id IS NULL OR NOT (p_captain_player_id = ANY(p_player_ids)) THEN
    RAISE EXCEPTION 'Escolha um capitão entre os jogadores escalados.';
  END IF;

  SELECT count(*) INTO official_count
  FROM public.players player
  WHERE player.id = ANY(COALESCE(p_player_ids, ARRAY[]::UUID[]))
    AND public.category_in_group(p_round_id, player.id) = 'player'
    AND public.selectable_in_group(p_round_id, player.id) = true;

  IF official_count <> COALESCE(cardinality(p_player_ids), 0) THEN
    RAISE EXCEPTION 'O mercado do Cartola aceita somente jogadores com perfil oficial ativo.';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM unnest(
      ARRAY[
        p_top_scorer_player_id,
        p_top_assist_player_id,
        p_challenge_player_id
      ]
    ) chosen(player_id)
    LEFT JOIN public.players player ON player.id = chosen.player_id
    WHERE chosen.player_id IS NOT NULL
      AND (
        player.id IS NULL
        OR public.category_in_group(p_round_id, player.id) <> 'player'
        OR NOT public.selectable_in_group(p_round_id, player.id)
      )
  ) THEN
    RAISE EXCEPTION 'Os palpites do Cartola aceitam somente jogadores com perfil oficial ativo.';
  END IF;

  SELECT
    NULLIF(activation.target_snapshot->>'targetPlayerId', '')::UUID,
    COALESCE(
      (activation.effect_snapshot->'effectConfig'->>'discountPercent')::NUMERIC,
      (card.effect_config->>'discountPercent')::NUMERIC,
      20
    )
  INTO bargain_target, bargain_discount_percent
  FROM public.fantasy_card_activations activation
  JOIN public.fantasy_cards card ON card.id = activation.card_id
  WHERE activation.round_id = p_round_id
    AND activation.user_id = auth.uid()
    AND activation.status = 'RESERVED'
    AND card.slug = 'bargain'
  LIMIT 1;

  SELECT GREATEST(
    COALESCE(account.current_budget, 0),
    max_lineup_players * 11.00
  )
  INTO available_budget
  FROM public.fantasy_accounts account
  WHERE account.fantasy_season_id = target_fantasy_season_id
    AND account.user_id = auth.uid();

  available_budget := COALESCE(
    available_budget,
    max_lineup_players * 11.00
  );

  SELECT COALESCE(
    sum(
      CASE
        WHEN selected.player_id = bargain_target THEN
          round(
            COALESCE(
              price.current_price,
              season_item.initial_player_price
            ) * (1 - bargain_discount_percent / 100),
            2
          )
        ELSE
          COALESCE(
            price.current_price,
            season_item.initial_player_price
          )
      END
    ),
    0
  )
  INTO calculated_lineup_cost
  FROM unnest(
    COALESCE(p_player_ids, ARRAY[]::UUID[])
  ) selected(player_id)
  JOIN public.fantasy_seasons season_item
    ON season_item.id = target_fantasy_season_id
  LEFT JOIN public.fantasy_player_prices price
    ON price.fantasy_season_id = season_item.id
    AND price.player_id = selected.player_id;

  IF calculated_lineup_cost > available_budget THEN
    RAISE EXCEPTION 'A escalação ultrapassa o patrimônio disponível.';
  END IF;

  saved_lineup_id := public.save_fantasy_lineup_pre_official_market_072(
    p_round_id,
    p_player_ids,
    p_captain_player_id,
    p_top_scorer_player_id,
    p_top_assist_player_id,
    p_challenge_player_id
  );

  UPDATE public.fantasy_lineups lineup
  SET
    budget_before = available_budget,
    cash_remaining = available_budget - calculated_lineup_cost
  WHERE lineup.id = saved_lineup_id;

  RETURN saved_lineup_id;
END;
$function$;



CREATE OR REPLACE FUNCTION public.save_fantasy_portfolio(p_fantasy_season_id uuid, p_player_ids uuid[], p_captain_player_id uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE official_count INTEGER;
BEGIN
  SELECT count(*) INTO official_count
  FROM public.players player
  WHERE player.id = ANY(COALESCE(p_player_ids, ARRAY[]::UUID[]))
    AND public.category_in_group(p_fantasy_season_id, player.id) = 'player'
    AND public.selectable_in_group(p_fantasy_season_id, player.id) = true;
  IF official_count <> COALESCE(cardinality(p_player_ids), 0) THEN
    RAISE EXCEPTION 'O mercado do Cartola aceita somente jogadores com perfil oficial ativo.';
  END IF;
  RETURN public.save_fantasy_portfolio_pre_official_market_072(
    p_fantasy_season_id, p_player_ids, p_captain_player_id
  );
END;
$function$;



CREATE OR REPLACE FUNCTION public.save_fantasy_portfolio(p_fantasy_season_id uuid, p_player_ids uuid[], p_captain_player_id uuid, p_lineup_slots jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE target_league_id uuid; team_size integer; selected_count integer;
  eligible_count integer; saved uuid;
BEGIN
  SELECT season_item.league_id, league.players_per_team
    INTO target_league_id, team_size
  FROM public.fantasy_seasons season_item
  JOIN public.seasons season ON season.id = season_item.season_id
    AND season.league_id = season_item.league_id
  JOIN public.leagues league ON league.id = season_item.league_id
    AND league.is_active AND league.feature_tier = 'complete'
  WHERE season_item.id = p_fantasy_season_id;
  IF target_league_id IS NULL OR NOT public.is_league_member(target_league_id) THEN
    RAISE EXCEPTION 'Portfolio indisponivel nesta pelada.';
  END IF;
  selected_count := COALESCE(cardinality(p_player_ids), 0);
  IF selected_count <> (SELECT count(DISTINCT selected.player_id)
    FROM unnest(COALESCE(p_player_ids, ARRAY[]::uuid[])) selected(player_id)) THEN
    RAISE EXCEPTION 'O portfolio contem atletas repetidos.';
  END IF;
  SELECT count(*) INTO eligible_count
  FROM public.league_members member
  JOIN public.players player ON player.id = member.player_id
  WHERE member.league_id = target_league_id AND member.is_active
    AND member.player_id = ANY(COALESCE(p_player_ids, ARRAY[]::uuid[]))
    AND public.category_in_group(p_fantasy_season_id, player.id) = 'player' AND public.selectable_in_group(p_fantasy_season_id, player.id);
  IF eligible_count <> selected_count THEN
    RAISE EXCEPTION 'O portfolio contem atleta de outra pelada ou indisponivel.';
  END IF;
  IF p_captain_player_id IS NOT NULL
    AND NOT (p_captain_player_id = ANY(COALESCE(p_player_ids, ARRAY[]::uuid[]))) THEN
    RAISE EXCEPTION 'O capitao precisa estar no portfolio.';
  END IF;
  IF jsonb_typeof(COALESCE(p_lineup_slots, '[]'::jsonb)) <> 'array' THEN
    RAISE EXCEPTION 'Vagas invalidas no portfolio.';
  END IF;
  IF jsonb_array_length(COALESCE(p_lineup_slots, '[]'::jsonb)) > 0
    AND NOT public.is_valid_fantasy_formation_v11(p_lineup_slots, team_size) THEN
    RAISE EXCEPTION 'Use 1 GOL e 3 DEF + 2 ATA ou 2 DEF + 3 ATA.';
  END IF;

  saved := public.save_fantasy_portfolio_pre_three_positions_220(
    p_fantasy_season_id, p_player_ids, p_captain_player_id, p_lineup_slots);
  UPDATE public.fantasy_portfolio_players item SET
    player_profile_locked = member.player_profile,
    is_position_correct = CASE item.slot_role
      WHEN 'GOL' THEN true
      WHEN 'DEF' THEN member.player_profile = 'defensive'
      WHEN 'ATA' THEN member.player_profile = 'offensive'
      ELSE false END
  FROM public.league_members member
  WHERE item.portfolio_id = saved AND item.player_id = member.player_id
    AND member.league_id = target_league_id AND member.is_active;
  RETURN saved;
END;
$function$;



CREATE OR REPLACE FUNCTION public.save_fantasy_test_lineup(p_round_id uuid, p_player_ids uuid[], p_captain_player_id uuid DEFAULT NULL::uuid, p_top_scorer_player_id uuid DEFAULT NULL::uuid, p_top_assist_player_id uuid DEFAULT NULL::uuid, p_challenge_player_id uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE official_count INTEGER;
BEGIN
  SELECT count(*) INTO official_count FROM public.players player
  WHERE player.id = ANY(COALESCE(p_player_ids, ARRAY[]::UUID[]))
    AND public.category_in_group(p_round_id, player.id)='player' AND public.selectable_in_group(p_round_id, player.id)=true;
  IF official_count <> COALESCE(cardinality(p_player_ids),0) THEN
    RAISE EXCEPTION 'O mercado do Cartola aceita somente jogadores com perfil oficial ativo.';
  END IF;
  IF p_captain_player_id IS NOT NULL AND NOT (p_captain_player_id = ANY(COALESCE(p_player_ids,ARRAY[]::UUID[]))) THEN
    RAISE EXCEPTION 'O capitão precisa estar na escalação.';
  END IF;
  IF EXISTS (
    SELECT 1 FROM unnest(ARRAY[p_top_scorer_player_id,p_top_assist_player_id,p_challenge_player_id]) chosen(player_id)
    LEFT JOIN public.players player ON player.id=chosen.player_id
    WHERE chosen.player_id IS NOT NULL AND (player.id IS NULL OR public.category_in_group(p_round_id, player.id)<>'player' OR NOT public.selectable_in_group(p_round_id, player.id))
  ) THEN RAISE EXCEPTION 'Os palpites do Cartola aceitam somente jogadores com perfil oficial ativo.'; END IF;
  RETURN public.save_fantasy_test_lineup_pre_official_market_072(
    p_round_id,p_player_ids,p_captain_player_id,p_top_scorer_player_id,p_top_assist_player_id,p_challenge_player_id
  );
END;
$function$;



CREATE OR REPLACE FUNCTION public.save_round_prelist(p_league_id uuid, p_round_id uuid, p_date date, p_start_time time without time zone, p_round_type text, p_player_ids uuid[], p_callup_id uuid DEFAULT NULL::uuid, p_stadium_id uuid DEFAULT NULL::uuid, p_stadium_name text DEFAULT NULL::text, p_stadium_map_url text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  target_season_id uuid;
  saved_round_id uuid;
  next_round_number integer;
  expected_players integer;
  eligible_players integer;
  target_callup public.callups%ROWTYPE;
  target_stadium_name text := p_stadium_name;
  target_stadium_map_url text := p_stadium_map_url;
BEGIN
  IF p_league_id IS NULL OR NOT public.is_league_admin(p_league_id) THEN
    RAISE EXCEPTION 'Somente ADM da pelada selecionada pode salvar uma pre-lista.';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM public.leagues league
    WHERE league.id = p_league_id AND league.is_active
  ) THEN
    RAISE EXCEPTION 'Pelada selecionada nao encontrada ou inativa.';
  END IF;
  IF p_date IS NULL OR p_start_time IS NULL THEN
    RAISE EXCEPTION 'Informe data e horario da pelada.';
  END IF;
  IF p_round_type NOT IN ('official', 'friendly') THEN
    RAISE EXCEPTION 'Tipo de rodada invalido.';
  END IF;

  SELECT season.id
  INTO target_season_id
  FROM public.seasons season
  WHERE season.league_id = p_league_id
    AND season.status = 'active'
  ORDER BY season.started_at DESC, season.created_at DESC
  LIMIT 1;
  IF target_season_id IS NULL THEN
    RAISE EXCEPTION 'Temporada ativa da pelada selecionada nao encontrada.';
  END IF;

  SELECT count(DISTINCT selected.player_id)
  INTO expected_players
  FROM unnest(COALESCE(p_player_ids, ARRAY[]::uuid[])) AS selected(player_id);
  IF expected_players <> COALESCE(array_length(p_player_ids, 1), 0) THEN
    RAISE EXCEPTION 'A pre-lista contem jogadores duplicados.';
  END IF;

  SELECT count(*)
  INTO eligible_players
  FROM public.league_members member
  JOIN public.players player ON player.id = member.player_id
  WHERE member.league_id = p_league_id
    AND member.is_active
    AND player.id = ANY(COALESCE(p_player_ids, ARRAY[]::uuid[]))
    AND public.selectable_in_group(p_league_id, player.id)
    AND public.category_in_group(p_league_id, player.id) IN ('player', 'guest');
  IF eligible_players <> expected_players THEN
    RAISE EXCEPTION 'A pre-lista contem jogador fora da pelada selecionada.';
  END IF;

  IF p_stadium_id IS NOT NULL THEN
    SELECT stadium.name, stadium.google_maps_url
    INTO target_stadium_name, target_stadium_map_url
    FROM public.stadiums stadium
    WHERE stadium.id = p_stadium_id
      AND stadium.league_id = p_league_id
      AND stadium.is_active;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Estadio fora da pelada selecionada.';
    END IF;
  END IF;

  IF p_callup_id IS NOT NULL THEN
    SELECT callup.*
    INTO target_callup
    FROM public.callups callup
    WHERE callup.id = p_callup_id
      AND callup.league_id = p_league_id
      AND callup.status = 'open'
    FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Convocacao aberta da pelada selecionada nao encontrada.';
    END IF;
    IF target_callup.date <> p_date OR target_callup.round_type <> p_round_type THEN
      RAISE EXCEPTION 'Use a data e o tipo definidos pela convocacao.';
    END IF;
    IF p_stadium_id IS NULL AND target_stadium_name IS NULL
      AND target_callup.stadium_name IS NOT NULL THEN
      target_stadium_name := target_callup.stadium_name;
      target_stadium_map_url := target_callup.stadium_map_url;
    END IF;
  END IF;

  IF p_round_id IS NULL THEN
    PERFORM pg_advisory_xact_lock(
      hashtext(p_league_id::text || target_season_id::text || p_round_type)
    );
    SELECT COALESCE(max(round_item.number), 0) + 1
    INTO next_round_number
    FROM public.rounds round_item
    WHERE round_item.league_id = p_league_id
      AND round_item.season_id = target_season_id
      AND round_item.round_type = p_round_type;

    INSERT INTO public.rounds (
      league_id,
      season_id,
      number,
      date,
      start_time,
      status,
      round_type,
      formation_mode,
      preparation_stage,
      stadium_id,
      stadium_name,
      stadium_map_url
    )
    VALUES (
      p_league_id,
      target_season_id,
      next_round_number,
      p_date,
      p_start_time,
      'draft',
      p_round_type,
      'manual',
      'prelist',
      p_stadium_id,
      target_stadium_name,
      target_stadium_map_url
    )
    RETURNING id INTO saved_round_id;
  ELSE
    SELECT round_item.id
    INTO saved_round_id
    FROM public.rounds round_item
    WHERE round_item.id = p_round_id
      AND round_item.league_id = p_league_id
      AND round_item.season_id = target_season_id
      AND round_item.preparation_stage = 'prelist'
      AND round_item.status = 'draft'
    FOR UPDATE;
    IF saved_round_id IS NULL THEN
      RAISE EXCEPTION 'Pre-lista editavel da pelada selecionada nao encontrada.';
    END IF;

    UPDATE public.rounds round_item
    SET date = p_date,
        start_time = p_start_time,
        round_type = p_round_type,
        stadium_id = COALESCE(p_stadium_id, round_item.stadium_id),
        stadium_name = COALESCE(target_stadium_name, round_item.stadium_name),
        stadium_map_url = COALESCE(target_stadium_map_url, round_item.stadium_map_url)
    WHERE round_item.id = saved_round_id;
  END IF;

  IF p_callup_id IS NULL THEN
    DELETE FROM public.round_players entry
    WHERE entry.round_id = saved_round_id;

    INSERT INTO public.round_players (round_id, player_id)
    SELECT saved_round_id, selected.player_id
    FROM unnest(COALESCE(p_player_ids, ARRAY[]::uuid[])) AS selected(player_id);
  ELSE
    UPDATE public.callups callup
    SET round_id = saved_round_id,
        updated_at = now()
    WHERE callup.id = p_callup_id
      AND callup.league_id = p_league_id;
    PERFORM public.sync_callup_prelist(p_callup_id);
  END IF;

  RETURN saved_round_id;
END;
$function$;



CREATE OR REPLACE FUNCTION public.save_round_prelist(p_round_id uuid, p_date date, p_start_time time without time zone, p_round_type text, p_player_ids uuid[], p_callup_id uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  active_league_id UUID;
  active_season_id UUID;
  saved_round_id UUID;
  next_number INTEGER;
  expected_players INTEGER;
  eligible_players INTEGER;
  current_callup public.callups%ROWTYPE;
BEGIN
  IF NOT public.is_app_admin() THEN
    RAISE EXCEPTION 'Somente administradores podem salvar uma pre-lista.';
  END IF;
  IF p_date IS NULL OR p_start_time IS NULL THEN
    RAISE EXCEPTION 'Informe data e horario da pelada.';
  END IF;
  IF p_round_type NOT IN ('official', 'friendly') THEN
    RAISE EXCEPTION 'Tipo de rodada invalido.';
  END IF;

  SELECT id INTO active_league_id
  FROM public.leagues WHERE is_active = true ORDER BY created_at LIMIT 1;
  IF active_league_id IS NULL THEN
    SELECT id INTO active_league_id FROM public.leagues ORDER BY created_at LIMIT 1;
  END IF;
  SELECT id INTO active_season_id
  FROM public.seasons
  WHERE league_id = active_league_id AND status = 'active'
  ORDER BY started_at DESC LIMIT 1;
  IF active_league_id IS NULL OR active_season_id IS NULL THEN
    RAISE EXCEPTION 'Liga ou temporada ativa nao encontrada.';
  END IF;

  SELECT count(DISTINCT selected.player_id) INTO expected_players
  FROM unnest(COALESCE(p_player_ids, ARRAY[]::UUID[])) AS selected(player_id);
  IF expected_players <> COALESCE(array_length(p_player_ids, 1), 0) THEN
    RAISE EXCEPTION 'A pre-lista contem jogadores duplicados.';
  END IF;

  SELECT count(*) INTO eligible_players
  FROM public.players
  WHERE id = ANY(COALESCE(p_player_ids, ARRAY[]::UUID[]))
    AND public.selectable_in_group(active_league_id, players.id) = true
    AND public.category_in_group(active_league_id, players.id) IN ('player', 'guest');
  IF eligible_players <> expected_players THEN
    RAISE EXCEPTION 'A pre-lista contem uma pessoa que nao pode jogar.';
  END IF;

  IF p_callup_id IS NOT NULL THEN
    SELECT * INTO current_callup
    FROM public.callups
    WHERE id = p_callup_id AND league_id = active_league_id AND status = 'open'
    FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Convocacao aberta nao encontrada.'; END IF;
    IF current_callup.date <> p_date OR current_callup.round_type <> p_round_type THEN
      RAISE EXCEPTION 'Use a data e o tipo definidos pela convocacao.';
    END IF;
  END IF;

  IF p_round_id IS NULL THEN
    PERFORM pg_advisory_xact_lock(hashtext(active_league_id::TEXT || active_season_id::TEXT || p_round_type));
    SELECT COALESCE(max(number), 0) + 1 INTO next_number
    FROM public.rounds
    WHERE league_id = active_league_id
      AND season_id = active_season_id
      AND round_type = p_round_type;

    INSERT INTO public.rounds (
      league_id, season_id, number, date, start_time, status,
      round_type, formation_mode, preparation_stage
    ) VALUES (
      active_league_id, active_season_id, next_number, p_date, p_start_time,
      'draft', p_round_type, 'manual', 'prelist'
    ) RETURNING id INTO saved_round_id;
  ELSE
    SELECT id INTO saved_round_id
    FROM public.rounds
    WHERE id = p_round_id
      AND league_id = active_league_id
      AND season_id = active_season_id
      AND preparation_stage = 'prelist'
      AND status = 'draft'
    FOR UPDATE;
    IF saved_round_id IS NULL THEN RAISE EXCEPTION 'Pre-lista editavel nao encontrada.'; END IF;

    UPDATE public.rounds
    SET date = p_date, start_time = p_start_time, round_type = p_round_type
    WHERE id = saved_round_id;
  END IF;

  IF p_callup_id IS NULL THEN
    DELETE FROM public.round_players WHERE round_id = saved_round_id;
    INSERT INTO public.round_players (round_id, player_id)
    SELECT saved_round_id, selected.player_id
    FROM unnest(COALESCE(p_player_ids, ARRAY[]::UUID[])) AS selected(player_id);
  ELSE
    UPDATE public.callups SET round_id = saved_round_id, updated_at = now()
    WHERE id = p_callup_id;
    PERFORM public.sync_callup_prelist(p_callup_id);
  END IF;

  RETURN saved_round_id;
END;
$function$;



CREATE OR REPLACE FUNCTION public.seed_fantasy_round_from_portfolios(p_fantasy_round_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  target_round public.fantasy_rounds%ROWTYPE;
BEGIN
  SELECT * INTO target_round
  FROM public.fantasy_rounds
  WHERE id = p_fantasy_round_id;
  IF NOT FOUND OR target_round.market_status <> 'open' THEN RETURN true; END IF;

  INSERT INTO public.fantasy_lineups (
    fantasy_round_id, user_id, status, captain_player_id,
    budget_before, lineup_cost, cash_remaining, updated_at
  )
  SELECT
    target_round.id,
    portfolio.user_id,
    'draft',
    CASE WHEN bool_or(item.player_id = portfolio.captain_player_id)
      THEN portfolio.captain_player_id ELSE NULL END,
    account.current_budget,
    COALESCE(sum(price.current_price), 0),
    account.current_budget - COALESCE(sum(price.current_price), 0),
    now()
  FROM public.fantasy_portfolios portfolio
  JOIN public.fantasy_accounts account
    ON account.fantasy_season_id = portfolio.fantasy_season_id
    AND account.user_id = portfolio.user_id
  JOIN public.fantasy_portfolio_players item ON item.portfolio_id = portfolio.id
  JOIN public.players player ON player.id = item.player_id
    AND public.selectable_in_group(p_fantasy_round_id, player.id) = true
    AND public.category_in_group(p_fantasy_round_id, player.id) IN ('player', 'guest')
  JOIN public.fantasy_player_prices price
    ON price.fantasy_season_id = portfolio.fantasy_season_id
    AND price.player_id = item.player_id
  WHERE portfolio.fantasy_season_id = target_round.fantasy_season_id
  GROUP BY portfolio.id, portfolio.user_id, portfolio.captain_player_id, account.current_budget
  HAVING count(*) <= 5 AND COALESCE(sum(price.current_price), 0) <= account.current_budget
  ON CONFLICT (fantasy_round_id, user_id) DO NOTHING;

  INSERT INTO public.fantasy_lineup_players (
    lineup_id, player_id, price_locked
  )
  SELECT lineup.id, item.player_id, price.current_price
  FROM public.fantasy_lineups lineup
  JOIN public.fantasy_portfolios portfolio
    ON portfolio.fantasy_season_id = target_round.fantasy_season_id
    AND portfolio.user_id = lineup.user_id
  JOIN public.fantasy_portfolio_players item ON item.portfolio_id = portfolio.id
  JOIN public.players player ON player.id = item.player_id
    AND public.selectable_in_group(p_fantasy_round_id, player.id) = true
    AND public.category_in_group(p_fantasy_round_id, player.id) IN ('player', 'guest')
  JOIN public.fantasy_player_prices price
    ON price.fantasy_season_id = target_round.fantasy_season_id
    AND price.player_id = item.player_id
  WHERE lineup.fantasy_round_id = target_round.id
    AND lineup.status = 'draft'
  ON CONFLICT (lineup_id, player_id) DO NOTHING;

  RETURN true;
END;
$function$;



CREATE OR REPLACE FUNCTION public.set_tournament_player_rating(p_league_id uuid, p_player_id uuid, p_stars smallint)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  IF NOT public.is_league_admin(p_league_id) THEN
    RAISE EXCEPTION 'Acesso restrito ao ADM desta pelada.';
  END IF;
  IF p_stars IS NULL OR p_stars < 1 OR p_stars > 5 THEN
    RAISE EXCEPTION 'A avaliação deve ter entre 1 e 5 estrelas.';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.league_members member
    JOIN public.players player ON player.id = member.player_id
    WHERE member.league_id = p_league_id AND member.player_id = p_player_id
      AND member.is_active AND public.selectable_in_group(p_league_id, player.id)
      AND public.category_in_group(p_league_id, player.id) IN ('player', 'guest')
  ) THEN
    RAISE EXCEPTION 'Jogador indisponível nesta pelada.';
  END IF;
  INSERT INTO public.tournament_player_ratings (league_id, player_id, stars)
  VALUES (p_league_id, p_player_id, p_stars)
  ON CONFLICT (league_id, player_id) DO UPDATE SET stars = EXCLUDED.stars, updated_at = now();
END;
$function$;




NOTIFY pgrst, 'reload schema';
COMMIT;
