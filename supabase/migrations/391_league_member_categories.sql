BEGIN;
ALTER TABLE public.league_members ADD COLUMN member_category text;
ALTER TABLE public.league_members ADD COLUMN is_selectable boolean;
UPDATE public.league_members m SET member_category=p.member_category, is_selectable=p.is_selectable FROM public.players p WHERE p.id=m.player_id;
ALTER TABLE public.league_members ADD CONSTRAINT league_member_category_valid CHECK (member_category IN ('player','guest','wag','supporter'));
ALTER TABLE public.league_members ALTER COLUMN member_category SET NOT NULL;
ALTER TABLE public.league_members ALTER COLUMN is_selectable SET NOT NULL;
CREATE FUNCTION public.initialize_member_category() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
 IF TG_OP='INSERT' THEN
   SELECT coalesce(NEW.member_category,p.member_category),coalesce(NEW.is_selectable,p.is_selectable) INTO NEW.member_category,NEW.is_selectable FROM public.players p WHERE p.id=NEW.player_id;
 END IF;
 IF NEW.member_category IN ('wag','supporter') THEN NEW.is_selectable:=false;
 ELSIF NEW.member_category='guest' THEN NEW.is_selectable:=true;
 ELSIF TG_OP='UPDATE' AND OLD.member_category IN ('wag','supporter') THEN NEW.is_selectable:=true; END IF;
 RETURN NEW;
END;$$;
CREATE TRIGGER initialize_member_category BEFORE INSERT OR UPDATE OF member_category,is_selectable ON public.league_members FOR EACH ROW EXECUTE FUNCTION public.initialize_member_category();
CREATE FUNCTION public.category_in_group(context_id uuid, target_player uuid) RETURNS text LANGUAGE sql STABLE SET search_path='' AS $$
 SELECT m.member_category FROM public.league_members m WHERE m.player_id=target_player AND m.is_active AND m.league_id=coalesce(
 (SELECT id FROM public.leagues WHERE id=context_id),
 (SELECT league_id FROM public.rounds WHERE id=context_id),
 (SELECT league_id FROM public.callups WHERE id=context_id),
 (SELECT league_id FROM public.fantasy_seasons WHERE id=context_id),
 (SELECT s.league_id FROM public.fantasy_rounds f JOIN public.fantasy_seasons s ON s.id=f.fantasy_season_id WHERE f.id=context_id),
 (SELECT league_id FROM public.team_drafts WHERE id=context_id)) LIMIT 1;
$$;
CREATE FUNCTION public.selectable_in_group(context_id uuid, target_player uuid) RETURNS boolean LANGUAGE sql STABLE SET search_path='' AS $$
 SELECT coalesce((SELECT m.is_selectable FROM public.league_members m WHERE m.player_id=target_player AND m.is_active AND m.league_id=coalesce(
 (SELECT id FROM public.leagues WHERE id=context_id),
 (SELECT league_id FROM public.rounds WHERE id=context_id),
 (SELECT league_id FROM public.callups WHERE id=context_id),
 (SELECT league_id FROM public.fantasy_seasons WHERE id=context_id),
 (SELECT s.league_id FROM public.fantasy_rounds f JOIN public.fantasy_seasons s ON s.id=f.fantasy_season_id WHERE f.id=context_id),
 (SELECT league_id FROM public.team_drafts WHERE id=context_id)) LIMIT 1),false);
$$;

CREATE OR REPLACE FUNCTION public.add_player_to_callup(p_callup_id uuid, p_player_id uuid, p_admin_only boolean DEFAULT false)
 RETURNS callup_entries
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  current_callup public.callups%ROWTYPE;
  created_entry public.callup_entries%ROWTYPE;
  confirmed_count integer;
  next_position integer;
  target_status text;
  has_drawn_teams boolean := false;
  has_team_vacancy boolean := false;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Entre na sua conta para participar.';
  END IF;

  SELECT * INTO current_callup
  FROM public.callups
  WHERE id = p_callup_id
  FOR UPDATE;

  IF NOT FOUND OR current_callup.status NOT IN ('open', 'converted') THEN
    RAISE EXCEPTION 'A convocacao nao esta aberta.';
  END IF;

  IF NOT public.is_league_member(current_callup.league_id) THEN
    RAISE EXCEPTION 'Acesso restrito aos membros desta pelada.';
  END IF;

  IF p_admin_only AND NOT public.is_league_admin(current_callup.league_id) THEN
    RAISE EXCEPTION 'Acesso restrito ao ADM desta pelada.';
  END IF;

  IF NOT public.can_access_callup(p_callup_id) THEN
    RAISE EXCEPTION 'Esta convocacao e privada. Use o convite enviado pelo ADM.';
  END IF;

  IF current_callup.status = 'converted'
    AND current_callup.round_id IS NULL THEN
    RAISE EXCEPTION 'A convocacao nao esta aberta.';
  END IF;

  IF current_callup.round_id IS NOT NULL AND EXISTS (
    SELECT 1
    FROM public.matches match_item
    WHERE match_item.round_id = current_callup.round_id
      AND (
        match_item.started_at IS NOT NULL
        OR match_item.status IN ('in_progress', 'live', 'finished')
      )
  ) THEN
    RAISE EXCEPTION
      'A convocacao foi encerrada porque o primeiro jogo ja comecou.';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.league_members member
    JOIN public.players player
      ON player.id = member.player_id
    WHERE member.league_id = current_callup.league_id
      AND member.player_id = p_player_id
      AND member.is_active
      AND public.selectable_in_group(p_callup_id, player.id) = true
      AND public.category_in_group(p_callup_id, player.id) IN ('player', 'guest')
  ) THEN
    RAISE EXCEPTION
      'Este perfil nao pertence ao elenco ativo desta pelada.';
  END IF;

  IF current_callup.round_id IS NOT NULL THEN
    SELECT EXISTS (
      SELECT 1
      FROM public.teams team
      WHERE team.round_id = current_callup.round_id
    )
    INTO has_drawn_teams;
  END IF;

  SELECT * INTO created_entry
  FROM public.callup_entries
  WHERE callup_id = p_callup_id
    AND player_id = p_player_id;

  IF FOUND THEN
    IF has_drawn_teams THEN
      PERFORM public.sync_converted_callup_teams(p_callup_id);

      SELECT * INTO created_entry
      FROM public.callup_entries
      WHERE callup_id = p_callup_id
        AND player_id = p_player_id;
    END IF;

    RETURN created_entry;
  END IF;

  IF has_drawn_teams THEN
    PERFORM public.sync_converted_callup_teams(p_callup_id);

    SELECT EXISTS (
      SELECT 1
      FROM (
        SELECT team.id
        FROM public.teams team
        JOIN public.rounds round_item
          ON round_item.id = team.round_id
        JOIN public.leagues league
          ON league.id = round_item.league_id
        LEFT JOIN public.team_players team_player
          ON team_player.team_id = team.id
        WHERE team.round_id = current_callup.round_id
        GROUP BY
          team.id,
          round_item.target_players_per_team,
          current_callup.players_per_team,
          league.players_per_team
        HAVING count(team_player.id) < COALESCE(
          round_item.target_players_per_team,
          current_callup.players_per_team,
          league.players_per_team
        )
      ) open_team
    )
    INTO has_team_vacancy;

    target_status := CASE
      WHEN has_team_vacancy THEN 'confirmed'
      ELSE 'waitlist'
    END;
  ELSE
    PERFORM public.normalize_callup_positions(p_callup_id);

    SELECT count(*) INTO confirmed_count
    FROM public.callup_entries
    WHERE callup_id = p_callup_id
      AND status = 'confirmed';

    target_status := CASE
      WHEN confirmed_count < current_callup.capacity
        THEN 'confirmed'
      ELSE 'waitlist'
    END;
  END IF;

  SELECT COALESCE(max(position), 0) + 1
  INTO next_position
  FROM public.callup_entries
  WHERE callup_id = p_callup_id
    AND status = target_status;

  INSERT INTO public.callup_entries (
    callup_id,
    player_id,
    status,
    position,
    joined_by
  )
  VALUES (
    p_callup_id,
    p_player_id,
    target_status,
    next_position,
    auth.uid()
  )
  RETURNING * INTO created_entry;

  IF has_drawn_teams THEN
    PERFORM public.sync_converted_callup_teams(p_callup_id);

    SELECT * INTO created_entry
    FROM public.callup_entries
    WHERE callup_id = p_callup_id
      AND player_id = p_player_id;
  END IF;

  RETURN created_entry;
END;
$function$;



CREATE OR REPLACE FUNCTION public.add_round_emergency_substitute(p_round_id uuid, p_out_player_id uuid, p_in_player_id uuid, p_team_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  selected_round public.rounds%ROWTYPE;
  next_order integer;
  live_match public.matches%ROWTYPE;
  elapsed_seconds integer;
  linked_callup_id uuid;
BEGIN
  IF p_out_player_id = p_in_player_id THEN RAISE EXCEPTION 'Escolha jogadores diferentes.'; END IF;
  SELECT * INTO selected_round FROM public.rounds WHERE id = p_round_id AND status <> 'finished' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Rodada nao encontrada ou encerrada.'; END IF;
  IF NOT public.is_league_admin(selected_round.league_id) THEN
    RAISE EXCEPTION 'Acesso restrito ao ADM desta pelada.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.teams WHERE id = p_team_id AND round_id = p_round_id) THEN RAISE EXCEPTION 'Time invalido.'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.round_players WHERE round_id = p_round_id AND player_id = p_out_player_id) THEN RAISE EXCEPTION 'O ausente nao pertence a rodada.'; END IF;
  IF EXISTS (SELECT 1 FROM public.match_players entry JOIN public.matches match_item ON match_item.id = entry.match_id WHERE match_item.round_id = p_round_id AND entry.player_id = p_out_player_id) THEN
    RAISE EXCEPTION 'O jogador que vai sair ja participou de uma partida e nao pode ser removido da rodada.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.round_players WHERE round_id = p_round_id AND player_id = p_in_player_id) THEN RAISE EXCEPTION 'O substituto ja esta na rodada.'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.players player
    JOIN public.league_members member ON member.player_id = player.id
    WHERE player.id = p_in_player_id
      AND member.league_id = selected_round.league_id
      AND member.is_active
      AND public.selectable_in_group(p_round_id, player.id)
      AND public.category_in_group(p_round_id, player.id) IN ('player', 'guest')
  ) THEN RAISE EXCEPTION 'Substituto invalido para esta pelada.'; END IF;

  SELECT COALESCE(max(attendance_order), 0) + 1 INTO next_order FROM public.round_players WHERE round_id = p_round_id;
  DELETE FROM public.team_players team_player USING public.teams team WHERE team_player.team_id = team.id AND team.round_id = p_round_id AND team_player.player_id = p_out_player_id;
  DELETE FROM public.round_players WHERE round_id = p_round_id AND player_id = p_out_player_id;
  INSERT INTO public.round_players (round_id, player_id, availability_status, availability_updated_at, attendance_status, attendance_order, attendance_marked_at)
  VALUES (p_round_id, p_in_player_id, 'available', now(), CASE WHEN selected_round.formation_mode = 'manual' THEN 'pending' ELSE 'present' END,
    CASE WHEN selected_round.formation_mode = 'manual' THEN NULL ELSE next_order END,
    CASE WHEN selected_round.formation_mode = 'manual' THEN NULL ELSE now() END);
  INSERT INTO public.team_players (team_id, player_id) VALUES (p_team_id, p_in_player_id);

  DELETE FROM public.round_payments WHERE round_id = p_round_id AND player_id = p_out_player_id;
  INSERT INTO public.round_payments (round_id, player_id, paid) VALUES (p_round_id, p_in_player_id, false) ON CONFLICT (round_id, player_id) DO NOTHING;
  SELECT id INTO linked_callup_id FROM public.callups
  WHERE round_id = p_round_id AND league_id = selected_round.league_id LIMIT 1;
  IF linked_callup_id IS NOT NULL THEN
    DELETE FROM public.callup_entries WHERE callup_id = linked_callup_id AND player_id = p_out_player_id;
    INSERT INTO public.callup_entries (callup_id, player_id, status, position, joined_by)
    VALUES (linked_callup_id, p_in_player_id, 'confirmed', COALESCE((SELECT max(position) + 1 FROM public.callup_entries WHERE callup_id = linked_callup_id), 1), auth.uid())
    ON CONFLICT (callup_id, player_id) DO NOTHING;
  END IF;

  SELECT * INTO live_match FROM public.matches WHERE round_id = p_round_id AND status = 'live' AND p_team_id IN (team_a_id, team_b_id) LIMIT 1;
  IF live_match.id IS NOT NULL THEN
    elapsed_seconds := live_match.timer_accumulated_seconds + CASE WHEN live_match.timer_started_at IS NULL THEN 0 ELSE greatest(0, extract(epoch FROM (now() - live_match.timer_started_at))::integer) END;
    INSERT INTO public.match_players (match_id, player_id, team_id, original_team_id, is_starter, is_active, result_eligible, entered_elapsed_seconds)
    VALUES (live_match.id, p_in_player_id, p_team_id, p_team_id, false, true, elapsed_seconds <= live_match.duration_seconds / 2, elapsed_seconds);
  END IF;

  INSERT INTO public.sports_admin_audit (league_id, round_id, action, changed_by, payload)
  VALUES (selected_round.league_id, selected_round.id, 'emergency_substitute_added', auth.uid(), jsonb_build_object('out_player_id', p_out_player_id, 'in_player_id', p_in_player_id, 'team_id', p_team_id));
  RETURN true;
END;
$function$;



CREATE OR REPLACE FUNCTION public.admin_set_callup_confirmed(p_callup_id uuid, p_player_ids uuid[])
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  current_callup public.callups%ROWTYPE;
  desired_count INTEGER;
  eligible_count INTEGER;
  remaining_waitlist UUID[];
  promote_count INTEGER;
BEGIN
  IF NOT public.is_app_admin() THEN
    RAISE EXCEPTION 'Somente administradores podem alterar a convocacao.';
  END IF;

  SELECT * INTO current_callup
  FROM public.callups
  WHERE id = p_callup_id AND status = 'open'
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Convocacao aberta nao encontrada.'; END IF;

  SELECT count(DISTINCT selected.player_id) INTO desired_count
  FROM unnest(COALESCE(p_player_ids, ARRAY[]::UUID[])) AS selected(player_id);
  IF desired_count <> COALESCE(array_length(p_player_ids, 1), 0) OR desired_count > current_callup.capacity THEN
    RAISE EXCEPTION 'Lista de confirmados invalida.';
  END IF;

  SELECT count(*) INTO eligible_count
  FROM public.players
  WHERE id = ANY(COALESCE(p_player_ids, ARRAY[]::UUID[]))
    AND public.selectable_in_group(p_callup_id, players.id) = true
    AND public.category_in_group(p_callup_id, players.id) IN ('player', 'guest');
  IF eligible_count <> desired_count THEN RAISE EXCEPTION 'A lista contem uma pessoa indisponivel.'; END IF;

  SELECT COALESCE(array_agg(player_id ORDER BY position), ARRAY[]::UUID[])
  INTO remaining_waitlist
  FROM public.callup_entries
  WHERE callup_id = p_callup_id
    AND status = 'waitlist'
    AND NOT (player_id = ANY(COALESCE(p_player_ids, ARRAY[]::UUID[])));

  DELETE FROM public.callup_entries
  WHERE callup_id = p_callup_id
    AND status = 'confirmed'
    AND NOT (player_id = ANY(COALESCE(p_player_ids, ARRAY[]::UUID[])));

  UPDATE public.callup_entries SET position = position + 1000 WHERE callup_id = p_callup_id;

  INSERT INTO public.callup_entries (callup_id, player_id, status, position, joined_by)
  SELECT p_callup_id, selected.player_id, 'confirmed', selected.ordinality::INTEGER, auth.uid()
  FROM unnest(COALESCE(p_player_ids, ARRAY[]::UUID[])) WITH ORDINALITY AS selected(player_id, ordinality)
  ON CONFLICT (callup_id, player_id) DO UPDATE
  SET status = 'confirmed', position = EXCLUDED.position;

  promote_count := LEAST(current_callup.capacity - desired_count, COALESCE(array_length(remaining_waitlist, 1), 0));

  UPDATE public.callup_entries entry
  SET status = 'confirmed', position = desired_count + waiting.ordinality
  FROM unnest(remaining_waitlist[1:promote_count]) WITH ORDINALITY AS waiting(player_id, ordinality)
  WHERE entry.callup_id = p_callup_id AND entry.player_id = waiting.player_id;

  UPDATE public.callup_entries entry
  SET status = 'waitlist', position = waiting.ordinality
  FROM unnest(remaining_waitlist[(promote_count + 1):]) WITH ORDINALITY AS waiting(player_id, ordinality)
  WHERE entry.callup_id = p_callup_id AND entry.player_id = waiting.player_id;

  UPDATE public.callups SET updated_at = now() WHERE id = p_callup_id;
  PERFORM public.sync_callup_prelist(p_callup_id);
  RETURN true;
END;
$function$;



CREATE OR REPLACE FUNCTION public.assert_fantasy_selection_in_league(p_round_id uuid, p_player_ids uuid[], p_extra_player_id uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  target_league_id uuid;
  expected_count integer;
  found_count integer;
BEGIN
  SELECT round_item.league_id
  INTO target_league_id
  FROM public.rounds round_item
  JOIN public.leagues league
    ON league.id = round_item.league_id
    AND league.is_active
    AND league.feature_tier = 'complete'
  WHERE round_item.id = p_round_id AND (
    EXISTS (SELECT 1 FROM public.fantasy_rounds fr JOIN public.fantasy_seasons fs ON fs.id=fr.fantasy_season_id AND fs.league_id=round_item.league_id WHERE fr.round_id=round_item.id)
    OR EXISTS (SELECT 1 FROM public.fantasy_test_sessions ts WHERE ts.round_id=round_item.id AND ts.league_id=round_item.league_id)
  );

  IF target_league_id IS NULL
    OR NOT public.is_league_member(target_league_id)
  THEN
    RAISE EXCEPTION 'Rodada do Cartola indisponivel nesta pelada.';
  END IF;

  expected_count := COALESCE(cardinality(p_player_ids), 0);

  IF expected_count <> (
    SELECT count(DISTINCT item)
    FROM unnest(COALESCE(p_player_ids, ARRAY[]::uuid[])) item
  ) THEN
    RAISE EXCEPTION 'A escalacao contem atletas repetidos.';
  END IF;

  SELECT count(*)
  INTO found_count
  FROM public.league_members member
  JOIN public.players player
    ON player.id = member.player_id
  WHERE member.league_id = target_league_id
    AND member.is_active
    AND player.id = ANY(COALESCE(p_player_ids, ARRAY[]::uuid[]))
    AND public.category_in_group(p_round_id, player.id) = 'player'
    AND public.selectable_in_group(p_round_id, player.id)
    AND NULLIF(btrim(player.name), '') IS NOT NULL
    AND NULLIF(btrim(player.avatar_url), '') IS NOT NULL
    AND member.player_profile IN ('defensive', 'offensive')
    AND COALESCE(cardinality(member.overall_traits), 0) BETWEEN 1 AND 2;

  IF found_count <> expected_count THEN
    RAISE EXCEPTION
      'A escalacao contem atleta sem perfil competitivo completo ou fora desta pelada.';
  END IF;

  IF p_extra_player_id IS NOT NULL
    AND NOT EXISTS (
      SELECT 1
      FROM public.league_members member
      JOIN public.players player
        ON player.id = member.player_id
      WHERE member.league_id = target_league_id
        AND member.is_active
        AND member.player_id = p_extra_player_id
        AND public.category_in_group(p_round_id, player.id) = 'player'
        AND public.selectable_in_group(p_round_id, player.id)
        AND NULLIF(btrim(player.name), '') IS NOT NULL
        AND NULLIF(btrim(player.avatar_url), '') IS NOT NULL
        AND member.player_profile IN ('defensive', 'offensive')
        AND COALESCE(cardinality(member.overall_traits), 0) BETWEEN 1 AND 2
    )
  THEN
    RAISE EXCEPTION
      'O reserva nao possui perfil competitivo completo nesta pelada.';
  END IF;

  RETURN target_league_id;
END;
$function$;



CREATE OR REPLACE FUNCTION public.build_fantasy_challenge_snapshot(p_round_id uuid, p_fantasy_season_id uuid, p_challenge_type text, p_player_id uuid, p_settings jsonb, p_is_test boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  selected_player public.players%ROWTYPE;
  selected_price NUMERIC(10,2);
  eligible_count INTEGER;
  cheaper_count INTEGER;
  price_percentile NUMERIC;
  price_band INTEGER;
  required_rank INTEGER;
  promised_reward NUMERIC(8,2);
BEGIN
  IF p_player_id IS NULL THEN RETURN '{}'::JSONB; END IF;

  SELECT * INTO selected_player FROM public.players player WHERE player.id = p_player_id;
  IF NOT FOUND OR NOT (
    (p_is_test AND EXISTS (
      SELECT 1 FROM public.round_players participant
      WHERE participant.round_id = p_round_id AND participant.player_id = p_player_id
    )) OR
    (NOT p_is_test AND (
      (public.category_in_group(p_round_id, selected_player.id) = 'player' AND public.selectable_in_group(p_round_id, selected_player.id) = true)
      OR (public.category_in_group(p_round_id, selected_player.id) = 'guest' AND EXISTS (
        SELECT 1 FROM public.round_players participant
        WHERE participant.round_id = p_round_id AND participant.player_id = p_player_id
      ))
    ))
  ) THEN
    RAISE EXCEPTION 'O jogador escolhido no desafio não está elegível nesta rodada.';
  END IF;

  IF p_is_test THEN
    selected_price := (p_settings->>'initial_player_price')::NUMERIC;
    SELECT count(*) INTO eligible_count
    FROM public.round_players participant WHERE participant.round_id = p_round_id;
    cheaper_count := 0;
  ELSE
    SELECT COALESCE(price.current_price, (p_settings->>'initial_player_price')::NUMERIC)
    INTO selected_price
    FROM public.players player
    LEFT JOIN public.fantasy_player_prices price
      ON price.fantasy_season_id = p_fantasy_season_id AND price.player_id = player.id
    WHERE player.id = p_player_id;

    WITH eligible AS (
      SELECT player.id,
        COALESCE(price.current_price, (p_settings->>'initial_player_price')::NUMERIC) AS price
      FROM public.players player
      LEFT JOIN public.fantasy_player_prices price
        ON price.fantasy_season_id = p_fantasy_season_id AND price.player_id = player.id
      WHERE (public.category_in_group(p_round_id, player.id) = 'player' AND public.selectable_in_group(p_round_id, player.id) = true)
        OR (public.category_in_group(p_round_id, player.id) = 'guest' AND EXISTS (
          SELECT 1 FROM public.round_players participant
          WHERE participant.round_id = p_round_id AND participant.player_id = player.id
        ))
    )
    SELECT count(*), count(*) FILTER (WHERE eligible.price < selected_price)
    INTO eligible_count, cheaper_count FROM eligible;
  END IF;

  price_percentile := cheaper_count::NUMERIC / greatest(eligible_count - 1, 1);
  price_band := CASE
    WHEN price_percentile < .25 THEN 1
    WHEN price_percentile < .5 THEN 2
    WHEN price_percentile < .75 THEN 3
    ELSE 4
  END;

  required_rank := CASE price_band
    WHEN 1 THEN (p_settings->>'bet_rank_band_1')::INTEGER
    WHEN 2 THEN (p_settings->>'bet_rank_band_2')::INTEGER
    WHEN 3 THEN (p_settings->>'bet_rank_band_3')::INTEGER
    ELSE (p_settings->>'bet_rank_band_4')::INTEGER
  END;
  promised_reward := CASE p_challenge_type
    WHEN 'REI_DAS_VITORIAS' THEN (p_settings->>'king_of_wins_points')::NUMERIC
    WHEN 'MITO_DA_RODADA' THEN (p_settings->>'mvp_prediction_points')::NUMERIC
    WHEN 'APOSTA_DA_RODADA' THEN (p_settings->>'bet_of_round_points')::NUMERIC
    WHEN 'VAI_GUARDAR' THEN CASE price_band
      WHEN 1 THEN (p_settings->>'score_goal_reward_band_1')::NUMERIC
      WHEN 2 THEN (p_settings->>'score_goal_reward_band_2')::NUMERIC
      WHEN 3 THEN (p_settings->>'score_goal_reward_band_3')::NUMERIC
      ELSE (p_settings->>'score_goal_reward_band_4')::NUMERIC
    END
    ELSE 0
  END;

  RETURN jsonb_build_object(
    'type', p_challenge_type,
    'playerId', selected_player.id,
    'playerName', selected_player.name,
    'playerPrice', selected_price,
    'priceBand', price_band,
    'requiredRank', CASE WHEN p_challenge_type = 'APOSTA_DA_RODADA' THEN required_rank ELSE NULL END,
    'reward', promised_reward
  );
END;
$function$;



CREATE OR REPLACE FUNCTION public.can_access_collective_chat(p_callup_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.callups callup
    JOIN public.leagues league ON league.id = callup.league_id
    LEFT JOIN public.rounds round_item ON round_item.id = callup.round_id
    WHERE callup.id = p_callup_id
      AND league.feature_tier = 'complete'
      AND public.is_league_member(callup.league_id)
      AND (
        public.is_league_admin(callup.league_id)
        OR (
          callup.status = 'converted'
          AND EXISTS (
            SELECT 1 FROM public.account_profiles profile
            JOIN public.players player ON player.id = profile.player_id
            JOIN public.league_members member
              ON member.player_id = player.id AND member.league_id = callup.league_id
            WHERE profile.user_id = auth.uid()
              AND member.is_active AND public.category_in_group(p_callup_id, player.id) = 'player'
          )
          AND (
            round_item.id IS NULL OR round_item.status <> 'finished'
            OR callup.date >= CURRENT_DATE - 14
          )
        )
      )
  );
$function$;



CREATE OR REPLACE FUNCTION public.create_team_draft(p_callup_id uuid, p_round_id uuid, p_captain_ids uuid[])
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  created_id uuid;
  selected_round public.rounds%ROWTYPE;
  captain_id uuid;
  captain_index integer := 0;
  captain_stats record;
  source_player_ids uuid[];
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.rounds round_item
    WHERE round_item.id = p_round_id AND public.is_league_admin(round_item.league_id)) THEN
    RAISE EXCEPTION 'Acesso restrito ao ADM desta pelada.';
  END IF;
  IF cardinality(p_captain_ids) <> 3
    OR (SELECT count(DISTINCT value) FROM unnest(p_captain_ids) value) <> 3 THEN
    RAISE EXCEPTION 'Escolha tres capitaes diferentes.';
  END IF;

  SELECT * INTO selected_round FROM public.rounds WHERE id = p_round_id FOR UPDATE;
  IF NOT FOUND OR selected_round.status <> 'draft'
    OR selected_round.preparation_stage <> 'prelist' THEN
    RAISE EXCEPTION 'A pre-rodada precisa estar pronta e ainda sem times.';
  END IF;
  IF NOT public.is_league_admin(selected_round.league_id) THEN
    RAISE EXCEPTION 'Acesso restrito ao ADM desta pelada.';
  END IF;

  IF p_callup_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.callups callup
      WHERE callup.id = p_callup_id AND callup.round_id = p_round_id
        AND callup.league_id = selected_round.league_id
        AND callup.status IN ('open', 'locked')
    ) THEN RAISE EXCEPTION 'Convocacao vinculada nao encontrada.'; END IF;
    SELECT array_agg(player_id) INTO source_player_ids
    FROM public.callup_entries
    WHERE callup_id = p_callup_id AND status = 'confirmed';
  ELSE
    SELECT array_agg(player_id) INTO source_player_ids
    FROM public.round_players WHERE round_id = p_round_id;
  END IF;

  IF COALESCE(cardinality(source_player_ids), 0) < 6 THEN
    RAISE EXCEPTION 'A lista nao possui jogadores suficientes para o Draft.';
  END IF;
  FOREACH captain_id IN ARRAY p_captain_ids LOOP
    IF NOT EXISTS (
      SELECT 1 FROM public.players player
      JOIN public.league_members member ON member.player_id = player.id
        AND member.league_id = selected_round.league_id AND member.is_active
      JOIN public.player_season_stats stats ON stats.player_id = player.id
        AND stats.season_id = selected_round.season_id AND stats.round_type = 'official'
      WHERE player.id = captain_id AND player.id = ANY(source_player_ids)
        AND public.category_in_group(p_round_id, player.id) = 'player' AND public.selectable_in_group(p_round_id, player.id) = true
        AND stats.rounds_count >= 3
    ) THEN RAISE EXCEPTION 'Um dos capitaes nao possui tres rodadas oficiais nesta temporada.'; END IF;
  END LOOP;

  INSERT INTO public.team_drafts (league_id, callup_id, round_id, status)
  VALUES (selected_round.league_id, p_callup_id, p_round_id, 'setup')
  ON CONFLICT (round_id) DO UPDATE SET
    callup_id = EXCLUDED.callup_id, status = 'setup', pause_reason = NULL,
    current_pick = 1, updated_at = now()
  RETURNING id INTO created_id;

  DELETE FROM public.team_draft_picks WHERE draft_id = created_id;
  DELETE FROM public.team_draft_captains WHERE draft_id = created_id;
  DELETE FROM public.team_draft_players WHERE draft_id = created_id;

  INSERT INTO public.team_draft_players
    (draft_id, player_id, overall_snapshot, speed_rating_snapshot, profile_snapshot)
  SELECT created_id, player.id, overall.overall, member.speed_rating, member.player_profile
  FROM public.players player
  JOIN public.league_members member ON member.player_id = player.id
    AND member.league_id = selected_round.league_id AND member.is_active

  LEFT JOIN public.get_latest_draft_overalls_for_league(selected_round.league_id) overall
    ON overall.player_id = player.id
  WHERE player.id = ANY(source_player_ids);

  FOREACH captain_id IN ARRAY p_captain_ids LOOP
    captain_index := captain_index + 1;
    SELECT stats.win_rate, stats.rounds_count INTO captain_stats
    FROM public.player_season_stats stats
    WHERE stats.player_id = captain_id AND stats.season_id = selected_round.season_id
      AND stats.round_type = 'official';
    INSERT INTO public.team_draft_captains
      (draft_id, team_slot, captain_player_id, win_rate_snapshot, official_rounds_snapshot)
    VALUES (created_id, captain_index, captain_id,
      COALESCE(captain_stats.win_rate, 0), COALESCE(captain_stats.rounds_count, 0));
  END LOOP;

  UPDATE public.rounds SET formation_mode = 'draft' WHERE id = p_round_id;
  RETURN created_id;
END;
$function$;



CREATE OR REPLACE FUNCTION public.create_tournament_round(p_league uuid, p_date date, p_start time without time zone, p_team_size integer, p_teams jsonb, p_callup uuid, p_request uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  season uuid;
  round_key uuid;
  team_key uuid;
  linked public.callups%ROWTYPE;
  roster jsonb;
  team_idx bigint;
  team_count integer;
  players uuid[];
BEGIN
  IF NOT public.is_league_admin(p_league) THEN RAISE EXCEPTION 'Acesso restrito ao ADM.'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_league::text, 0));
  IF EXISTS (SELECT 1 FROM public.tournaments t JOIN public.rounds r ON r.id = t.round_id
      WHERE r.league_id = p_league AND (r.id = p_request OR (p_callup IS NOT NULL AND r.id =
        (SELECT c.round_id FROM public.callups c WHERE c.id = p_callup AND c.league_id = p_league)))) THEN
    RETURN coalesce((SELECT c.round_id FROM public.callups c WHERE c.id = p_callup), p_request);
  END IF;
  team_count := jsonb_array_length(p_teams);
  IF p_request IS NULL OR p_team_size IS NULL OR p_team_size NOT BETWEEN 5 AND 10
    OR team_count IS NULL OR team_count NOT BETWEEN 2 AND 6
    OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_teams) t WHERE jsonb_array_length(t) NOT BETWEEN greatest(1, p_team_size - 1) AND p_team_size)
    OR (SELECT max(jsonb_array_length(t)) - min(jsonb_array_length(t)) FROM jsonb_array_elements(p_teams) t) > 1 THEN
    RAISE EXCEPTION 'Elencos incompatíveis com o formato escolhido.';
  END IF;
  SELECT array_agg(p.value::uuid) INTO players
    FROM jsonb_array_elements(p_teams) t CROSS JOIN LATERAL jsonb_array_elements_text(t) p;
  IF cardinality(players) <> (
    SELECT count(DISTINCT rating.player_id) FROM public.tournament_player_ratings rating
    JOIN public.league_members lm USING (league_id, player_id)
    JOIN public.players p ON p.id = rating.player_id
    WHERE rating.league_id = p_league AND rating.player_id = ANY(players) AND lm.is_active
      AND public.selectable_in_group(p_league, p.id) AND public.category_in_group(p_league, p.id) IN ('player','guest')
  ) THEN RAISE EXCEPTION 'Confira as avaliações e os jogadores selecionados.'; END IF;

  IF p_callup IS NOT NULL THEN
    SELECT * INTO linked FROM public.callups WHERE id = p_callup AND league_id = p_league FOR UPDATE;
    IF NOT FOUND OR linked.round_type <> 'friendly' OR linked.status NOT IN ('open','locked','converted')
      OR linked.date <> p_date OR EXISTS (
        SELECT 1 FROM unnest(players) p WHERE NOT EXISTS (
          SELECT 1 FROM public.callup_entries e WHERE e.callup_id = p_callup AND e.status = 'confirmed' AND e.player_id = p
        )
      ) THEN RAISE EXCEPTION 'Use uma convocação amistosa desta pelada e selecione os confirmados presentes.'; END IF;
    round_key := linked.round_id;
  END IF;

  IF round_key IS NOT NULL THEN
    UPDATE public.rounds SET preparation_stage = 'teams_ready', target_players_per_team = p_team_size,
      target_teams_per_round = team_count, formation_mode = 'manual', arrival_order_enabled = false
    WHERE id = round_key AND league_id = p_league AND round_type = 'friendly'
      AND status = 'draft' AND preparation_stage = 'prelist' AND NOT EXISTS (
        SELECT 1 FROM public.teams WHERE round_id = round_key
      );
    IF NOT FOUND THEN RAISE EXCEPTION 'A convocação já possui uma rodada montada.'; END IF;
    DELETE FROM public.round_players WHERE round_id = round_key AND NOT (player_id = ANY(players));
  ELSE
    SELECT id INTO season FROM public.seasons WHERE league_id = p_league AND status = 'active';
    IF season IS NULL THEN RAISE EXCEPTION 'Temporada ativa não encontrada.'; END IF;
    INSERT INTO public.rounds (id, league_id, season_id, number, date, start_time, round_type,
      formation_mode, preparation_stage, target_players_per_team, target_teams_per_round)
    SELECT p_request, p_league, season, coalesce(max(number), 0) + 1, p_date,
      coalesce(linked.start_time, p_start), 'friendly', 'manual', 'teams_ready', p_team_size, team_count
    FROM public.rounds WHERE league_id = p_league AND season_id = season AND round_type = 'friendly'
    RETURNING id INTO round_key;
  END IF;

  INSERT INTO public.tournaments (round_id) VALUES (round_key);
  INSERT INTO public.round_players (round_id, player_id, attendance_status, attendance_order, attendance_marked_at)
  SELECT round_key, p.id, 'present', p.position, now() FROM unnest(players) WITH ORDINALITY p(id, position)
  ON CONFLICT (round_id, player_id) DO UPDATE SET attendance_status = 'present',
    attendance_order = EXCLUDED.attendance_order, attendance_marked_at = EXCLUDED.attendance_marked_at;

  FOR roster, team_idx IN SELECT value, ordinality FROM jsonb_array_elements(p_teams) WITH ORDINALITY LOOP
    INSERT INTO public.teams (round_id, name, color, position)
    VALUES (round_key, 'Time ' || team_idx,
      (ARRAY['#22c55e','#3b82f6','#ef4444','#eab308','#a855f7','#f97316'])[team_idx], team_idx)
    RETURNING id INTO team_key;
    INSERT INTO public.team_players (team_id, player_id, goalkeeper_order, loan_order)
    SELECT team_key, p.id::uuid, p.position, p.position
    FROM jsonb_array_elements_text(roster) WITH ORDINALITY p(id, position);
  END LOOP;

  UPDATE public.callups SET round_id = round_key, status = 'converted', is_tournament = true WHERE id = p_callup;
  RETURN round_key;
END;
$function$;



CREATE OR REPLACE FUNCTION public.ensure_fantasy_round(p_round_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  target_round public.rounds%ROWTYPE;
  target_settings public.fantasy_settings%ROWTYPE;
  target_fantasy_season_id uuid;
  target_fantasy_round_id uuid;
BEGIN
  SELECT round_item.*
  INTO target_round
  FROM public.rounds round_item
  JOIN public.leagues league ON league.id = round_item.league_id
  WHERE round_item.id = p_round_id
    AND league.feature_tier = 'complete';

  IF NOT FOUND
    OR target_round.round_type <> 'official'
    OR target_round.status = 'finished' THEN
    RETURN NULL;
  END IF;

  INSERT INTO public.fantasy_settings (league_id)
  VALUES (target_round.league_id)
  ON CONFLICT (league_id) DO NOTHING;

  SELECT settings.*
  INTO target_settings
  FROM public.fantasy_settings settings
  WHERE settings.league_id = target_round.league_id;

  INSERT INTO public.fantasy_seasons (
    league_id,
    season_id,
    initial_budget,
    initial_player_price
  )
  VALUES (
    target_round.league_id,
    target_round.season_id,
    target_settings.initial_budget,
    target_settings.initial_player_price
  )
  ON CONFLICT (season_id) DO UPDATE
  SET league_id = EXCLUDED.league_id
  RETURNING id INTO target_fantasy_season_id;

  INSERT INTO public.fantasy_player_prices (
    fantasy_season_id,
    player_id,
    current_price
  )
  SELECT
    target_fantasy_season_id,
    player.id,
    target_settings.initial_player_price
  FROM public.league_members member
  JOIN public.players player ON player.id = member.player_id
  WHERE member.league_id = target_round.league_id
    AND member.is_active
    AND public.selectable_in_group(p_round_id, player.id)
    AND public.category_in_group(p_round_id, player.id) IN ('player', 'guest')
  ON CONFLICT (fantasy_season_id, player_id) DO NOTHING;

  INSERT INTO public.fantasy_rounds (
    fantasy_season_id,
    round_id,
    settings_snapshot
  )
  VALUES (
    target_fantasy_season_id,
    target_round.id,
    to_jsonb(target_settings) - 'league_id' - 'updated_at'
  )
  ON CONFLICT (round_id) DO UPDATE
  SET round_id = EXCLUDED.round_id
  RETURNING id INTO target_fantasy_round_id;

  RETURN target_fantasy_round_id;
END;
$function$;



CREATE OR REPLACE FUNCTION public.get_fantasy_market_cache_source(p_fantasy_season_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH target AS (
    SELECT fs.id, fs.season_id, fs.league_id
    FROM public.fantasy_seasons fs
    WHERE fs.id = p_fantasy_season_id
  )
  SELECT jsonb_build_object(
    'prices', coalesce((
      SELECT jsonb_agg(to_jsonb(price))
      FROM public.fantasy_player_prices price
      JOIN target ON target.id = price.fantasy_season_id
    ), '[]'::jsonb),
    'stats', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'round_id', stats.round_id, 'player_id', stats.player_id,
        'goals', stats.goals, 'assists', stats.assists,
        'wins', stats.wins, 'draws', stats.draws, 'losses', stats.losses,
        'own_goals', stats.own_goals, 'games', stats.games,
        'goalkeeper_games', stats.goalkeeper_games,
        'goalkeeper_goals', stats.goalkeeper_goals,
        'goalkeeper_assists', stats.goalkeeper_assists,
        'goalkeeper_own_goals', stats.goalkeeper_own_goals,
        'goalkeeper_wins', stats.goalkeeper_wins,
        'goalkeeper_draws', stats.goalkeeper_draws,
        'goalkeeper_losses', stats.goalkeeper_losses,
        'goals_conceded', stats.goals_conceded,
        'clean_sheets', stats.clean_sheets,
        'defensive_clean_games', stats.defensive_clean_games,
        'defensive_one_goal_games', stats.defensive_one_goal_games,
        'team_goals_conceded', stats.team_goals_conceded,
        'ranking_points', stats.ranking_points
      ))
      FROM public.player_round_stats stats
      JOIN public.rounds round_item ON round_item.id = stats.round_id AND round_item.round_type = 'official'
      JOIN target ON target.season_id = round_item.season_id AND target.league_id = round_item.league_id
    ), '[]'::jsonb),
    'players', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id', player.id, 'name', player.name,
        'avatar_url', player.avatar_url,
        'player_profile', member.player_profile,
        'overall_traits', member.overall_traits,
        'is_goalkeeper', player.is_goalkeeper,
        'member_category', public.category_in_group(p_fantasy_season_id, player.id),
        'is_selectable', public.selectable_in_group(p_fantasy_season_id, player.id),
        'is_competitive_profile_complete', true
      ) ORDER BY player.name)
      FROM target
      JOIN public.league_members member ON member.league_id = target.league_id AND member.is_active
      JOIN public.players player ON player.id = member.player_id
      WHERE public.category_in_group(p_fantasy_season_id, player.id) = 'player' AND public.selectable_in_group(p_fantasy_season_id, player.id)
        AND nullif(btrim(player.name), '') IS NOT NULL
        AND nullif(btrim(player.avatar_url), '') IS NOT NULL
        AND member.player_profile IN ('defensive', 'offensive')
        AND coalesce(cardinality(member.overall_traits), 0) BETWEEN 1 AND 2
    ), '[]'::jsonb),
    'history', coalesce((
      SELECT jsonb_agg(to_jsonb(history) ORDER BY history.created_at DESC)
      FROM public.fantasy_player_price_history history
      JOIN target ON target.id = history.fantasy_season_id
    ), '[]'::jsonb)
  );
$function$;



CREATE OR REPLACE FUNCTION public.get_fantasy_market_read_model(p_fantasy_season_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH target AS (
    SELECT fs.id, fs.season_id, fs.league_id FROM public.fantasy_seasons fs
    WHERE fs.id = p_fantasy_season_id AND public.is_league_member(fs.league_id)
  )
  SELECT jsonb_build_object(
    'prices', COALESCE((
      SELECT jsonb_agg(to_jsonb(price)) FROM public.fantasy_player_prices price
      JOIN target ON target.id = price.fantasy_season_id
    ), '[]'::jsonb),
    'stats', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'round_id', stats.round_id, 'player_id', stats.player_id,
        'goals', stats.goals, 'assists', stats.assists,
        'wins', stats.wins, 'draws', stats.draws, 'losses', stats.losses,
        'own_goals', stats.own_goals, 'games', stats.games,
        'goalkeeper_games', stats.goalkeeper_games,
        'goalkeeper_goals', stats.goalkeeper_goals,
        'goalkeeper_assists', stats.goalkeeper_assists,
        'goalkeeper_own_goals', stats.goalkeeper_own_goals,
        'goalkeeper_wins', stats.goalkeeper_wins,
        'goalkeeper_draws', stats.goalkeeper_draws,
        'goalkeeper_losses', stats.goalkeeper_losses,
        'goals_conceded', stats.goals_conceded,
        'clean_sheets', stats.clean_sheets,
        'defensive_clean_games', stats.defensive_clean_games,
        'defensive_one_goal_games', stats.defensive_one_goal_games,
        'team_goals_conceded', stats.team_goals_conceded,
        'ranking_points', stats.ranking_points
      ))
      FROM public.player_round_stats stats
      JOIN public.rounds round_item ON round_item.id = stats.round_id
        AND round_item.round_type = 'official'
      JOIN target ON target.season_id = round_item.season_id
        AND target.league_id = round_item.league_id
    ), '[]'::jsonb),
    'players', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', player.id, 'name', player.name,
        'avatar_url', player.avatar_url,
        'player_profile', member.player_profile,
        'overall_traits', member.overall_traits,
        'is_goalkeeper', player.is_goalkeeper,
        'member_category', public.category_in_group(p_fantasy_season_id, player.id),
        'is_selectable', public.selectable_in_group(p_fantasy_season_id, player.id),
        'is_competitive_profile_complete', true
      ) ORDER BY player.name)
      FROM target
      JOIN public.league_members member ON member.league_id = target.league_id
        AND member.is_active
      JOIN public.players player ON player.id = member.player_id
      WHERE public.category_in_group(p_fantasy_season_id, player.id) = 'player' AND public.selectable_in_group(p_fantasy_season_id, player.id)
        AND NULLIF(btrim(player.name), '') IS NOT NULL
        AND NULLIF(btrim(player.avatar_url), '') IS NOT NULL
        AND member.player_profile IN ('defensive','offensive')
        AND COALESCE(cardinality(member.overall_traits),0) BETWEEN 1 AND 2
    ), '[]'::jsonb),
    'history', COALESCE((
      SELECT jsonb_agg(to_jsonb(history) ORDER BY history.created_at DESC)
      FROM public.fantasy_player_price_history history
      JOIN target ON target.id = history.fantasy_season_id
    ), '[]'::jsonb)
  );
$function$;



CREATE OR REPLACE FUNCTION public.get_fantasy_minimum_viable_lineup_cost(p_fantasy_season_id uuid, p_team_size integer)
 RETURNS numeric
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH target AS (
    SELECT
      season.id,
      season.league_id,
      season.initial_player_price
    FROM public.fantasy_seasons season
    WHERE season.id = p_fantasy_season_id
  ), formations(team_size, defenders, attackers) AS (
    SELECT *
    FROM (
      VALUES
        (5, 2, 2),
        (6, 2, 3),
        (6, 3, 2),
        (7, 3, 3)
    ) AS item(team_size, defenders, attackers)
    WHERE item.team_size = p_team_size
  ), eligible AS (
    SELECT
      player.id AS player_id,
      member.player_profile,
      round(
        COALESCE(price.current_price, target.initial_player_price),
        2
      ) AS price
    FROM target
    JOIN public.league_members member
      ON member.league_id = target.league_id
      AND member.is_active
    JOIN public.players player
      ON player.id = member.player_id
    LEFT JOIN public.fantasy_player_prices price
      ON price.fantasy_season_id = target.id
      AND price.player_id = player.id
    WHERE public.category_in_group(p_fantasy_season_id, player.id) = 'player'
      AND public.selectable_in_group(p_fantasy_season_id, player.id)
      AND NULLIF(btrim(player.name), '') IS NOT NULL
      AND NULLIF(btrim(player.avatar_url), '') IS NOT NULL
      AND member.player_profile IN ('defensive', 'offensive')
      AND COALESCE(cardinality(member.overall_traits), 0) BETWEEN 1 AND 2
  ), candidate_costs AS (
    SELECT
      goalkeeper.price + defense.cost + attack.cost AS lineup_cost
    FROM eligible goalkeeper
    CROSS JOIN formations formation
    CROSS JOIN LATERAL (
      SELECT
        count(*) AS chosen_count,
        COALESCE(sum(chosen.price), 0) AS cost
      FROM (
        SELECT player.price
        FROM eligible player
        WHERE player.player_id <> goalkeeper.player_id
          AND player.player_profile = 'defensive'
        ORDER BY player.price, player.player_id
        LIMIT formation.defenders
      ) chosen
    ) defense
    CROSS JOIN LATERAL (
      SELECT
        count(*) AS chosen_count,
        COALESCE(sum(chosen.price), 0) AS cost
      FROM (
        SELECT player.price
        FROM eligible player
        WHERE player.player_id <> goalkeeper.player_id
          AND player.player_profile = 'offensive'
        ORDER BY player.price, player.player_id
        LIMIT formation.attackers
      ) chosen
    ) attack
    WHERE defense.chosen_count = formation.defenders
      AND attack.chosen_count = formation.attackers
  )
  SELECT round(min(lineup_cost), 2)
  FROM candidate_costs;
$function$;



CREATE OR REPLACE FUNCTION public.get_latest_draft_overalls_for_league(p_league_id uuid)
 RETURNS TABLE(player_id uuid, overall numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT DISTINCT ON (snapshot.player_id) snapshot.player_id, snapshot.overall
  FROM public.player_overall_snapshots snapshot
  JOIN public.overall_calculation_runs run ON run.id = snapshot.calculation_run_id
  JOIN public.overall_formula_versions formula ON formula.id = run.formula_version_id
  JOIN public.players player ON player.id = snapshot.player_id
  JOIN public.league_members member
    ON member.league_id = p_league_id AND member.player_id = snapshot.player_id
  WHERE run.league_id = p_league_id AND run.status = 'published'
    AND member.is_active
    AND public.category_in_group(p_league_id, player.id) = 'player' AND public.selectable_in_group(p_league_id, player.id)
    AND NULLIF(btrim(player.name), '') IS NOT NULL
    AND NULLIF(btrim(player.avatar_url), '') IS NOT NULL
    AND member.player_profile IN ('defensive','offensive')
    AND COALESCE(cardinality(member.overall_traits),0) BETWEEN 1 AND 2
  ORDER BY snapshot.player_id,
    CASE formula.key
      WHEN 'adaptive-v20-statistical-confidence' THEN 0
      WHEN 'adaptive-v19-admin-fixed-profile' THEN 1
      WHEN 'adaptive-v18-fluid-profile' THEN 2
      WHEN 'adaptive-v17-three-positions-column-c' THEN 3
      ELSE 4
    END,
    run.published_at DESC NULLS LAST, run.created_at DESC;
$function$;



CREATE OR REPLACE FUNCTION public.get_latest_player_card_overalls_for_league(p_league_id uuid)
 RETURNS TABLE(player_id uuid, overall numeric, trend text, def_overall numeric, ala_mei_overall numeric, ata_overall numeric, gol_overall numeric, goalkeeper_rounds integer, goalkeeper_games integer, rounds_played integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT DISTINCT ON (snapshot.player_id)
    snapshot.player_id, snapshot.overall,
    COALESCE(snapshot.data_quality->>'overall_trend','steady'),
    snapshot.def_overall, snapshot.ata_overall, snapshot.ata_overall,
    snapshot.gol_overall, snapshot.goalkeeper_rounds,
    snapshot.goalkeeper_games, snapshot.rounds_played
  FROM public.player_overall_snapshots snapshot
  JOIN public.overall_calculation_runs run ON run.id = snapshot.calculation_run_id
  JOIN public.overall_formula_versions formula ON formula.id = run.formula_version_id
  JOIN public.players player ON player.id = snapshot.player_id
  JOIN public.league_members member
    ON member.league_id = p_league_id AND member.player_id = snapshot.player_id
  WHERE public.is_league_member(p_league_id)
    AND run.league_id = p_league_id AND run.status = 'published'
    AND member.is_active
    AND public.category_in_group(p_league_id, player.id) = 'player' AND public.selectable_in_group(p_league_id, player.id)
    AND NULLIF(btrim(player.name), '') IS NOT NULL
    AND NULLIF(btrim(player.avatar_url), '') IS NOT NULL
    AND member.player_profile IN ('defensive','offensive')
    AND COALESCE(cardinality(member.overall_traits),0) BETWEEN 1 AND 2
  ORDER BY snapshot.player_id,
    CASE formula.key
      WHEN 'adaptive-v20-statistical-confidence' THEN 0
      WHEN 'adaptive-v19-admin-fixed-profile' THEN 1
      WHEN 'adaptive-v18-fluid-profile' THEN 2
      WHEN 'adaptive-v17-three-positions-column-c' THEN 3
      ELSE 4
    END,
    run.published_at DESC NULLS LAST, run.created_at DESC;
$function$;



CREATE OR REPLACE FUNCTION public.get_league_achievement_belt_holders(p_league_id uuid)
 RETURNS TABLE(player_id uuid, belts jsonb)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH official_members AS MATERIALIZED (
    SELECT member.player_id
    FROM public.league_members member
    JOIN public.players player ON player.id = member.player_id
    WHERE member.league_id = p_league_id
      AND member.is_active = true
      AND public.selectable_in_group(p_league_id, player.id) = true
      AND public.category_in_group(p_league_id, player.id) = 'player'
  ),
  official_rounds AS MATERIALIZED (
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
    JOIN official_members member ON member.player_id = stats.player_id
    WHERE stats.goals > 0

    UNION ALL

    SELECT 'top_assister'::TEXT, stats.player_id,
      stats.assists::INTEGER, round_item.id, round_item.number, round_item.date
    FROM public.player_round_stats stats
    JOIN official_rounds round_item ON round_item.id = stats.round_id
    JOIN official_members member ON member.player_id = stats.player_id
    WHERE stats.assists > 0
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
    SELECT metric.player_id, jsonb_build_object(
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
    WHERE metric.belt_position = 1
  ),
  team_results AS (
    SELECT match_item.round_id, round_item.number AS round_number,
      round_item.date AS round_date, match_item.id AS match_id,
      match_item.match_order, match_item.created_at,
      match_item.team_a_id AS team_id,
      match_item.score_a > match_item.score_b AS won
    FROM public.matches match_item
    JOIN official_rounds round_item ON round_item.id = match_item.round_id
    WHERE match_item.status = 'finished'

    UNION ALL

    SELECT match_item.round_id, round_item.number, round_item.date,
      match_item.id, match_item.match_order, match_item.created_at,
      match_item.team_b_id, match_item.score_b > match_item.score_a
    FROM public.matches match_item
    JOIN official_rounds round_item ON round_item.id = match_item.round_id
    WHERE match_item.status = 'finished'
  ),
  marked_results AS (
    SELECT result_item.*,
      sum(CASE WHEN result_item.won THEN 0 ELSE 1 END) OVER (
        PARTITION BY result_item.round_id, result_item.team_id
        ORDER BY COALESCE(result_item.match_order, 2147483647),
          result_item.created_at, result_item.match_id
      ) AS streak_group
    FROM team_results result_item
  ),
  streaks AS (
    SELECT result_item.round_id, result_item.round_number,
      result_item.round_date, result_item.team_id,
      count(*)::INTEGER AS record_value,
      (array_agg(result_item.match_id ORDER BY
        COALESCE(result_item.match_order, 2147483647) DESC,
        result_item.created_at DESC, result_item.match_id DESC))[1] AS achieved_match_id,
      max(COALESCE(result_item.match_order, 2147483647)) AS achieved_order
    FROM marked_results result_item
    WHERE result_item.won = true
    GROUP BY result_item.round_id, result_item.round_number,
      result_item.round_date, result_item.team_id, result_item.streak_group
  ),
  ranked_streaks AS (
    SELECT streak.*,
      row_number() OVER (
        ORDER BY streak.record_value DESC, streak.round_date ASC,
          streak.achieved_order ASC, streak.team_id
      ) AS belt_position
    FROM streaks streak
  ),
  team_holder AS (
    SELECT streak.*, team.name, team.color, team.crest_url
    FROM ranked_streaks streak
    JOIN public.teams team ON team.id = streak.team_id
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
    JOIN public.team_players team_player ON team_player.team_id = holder.team_id
    WHERE NOT EXISTS (
      SELECT 1 FROM public.match_players match_player
      WHERE match_player.match_id = holder.achieved_match_id
        AND match_player.team_id = holder.team_id
    )
  ),
  team_belts AS (
    SELECT member.player_id, jsonb_build_object(
      'slug', 'team_win_streak',
      'name', 'Cinturão da Sequência',
      'description', 'Escalação com a maior sequência de vitórias em uma rodada oficial.',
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
        'members', COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
            'id', player.id, 'name', player.name, 'avatarUrl', player.avatar_url
          ) ORDER BY player.name)
          FROM team_holder_roster roster
          JOIN public.players player ON player.id = roster.player_id
        ), '[]'::jsonb)
      )
    ) AS belt
    FROM team_holder holder
    JOIN team_holder_roster roster ON true
    JOIN official_members member ON member.player_id = roster.player_id
  ),
  all_belts AS (
    SELECT personal.player_id, personal.belt FROM personal_belts personal
    UNION ALL
    SELECT team.player_id, team.belt FROM team_belts team
  )
  SELECT item.player_id, jsonb_agg(item.belt ORDER BY item.belt->>'slug') AS belts
  FROM all_belts item
  GROUP BY item.player_id
  ORDER BY item.player_id;
$function$;



CREATE OR REPLACE FUNCTION public.get_league_registration_history(p_league_id uuid)
 RETURNS TABLE(id bigint, player_id uuid, player_name text, avatar_url text, member_category text, source text, created_by_user_id uuid, created_by_name text, created_by_avatar_url text, origin_type text, signup_email text, signup_provider text, created_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'auth'
AS $function$
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_league_admin(p_league_id) THEN
    RAISE EXCEPTION 'Acesso restrito a administradores da pelada';
  END IF;

  RETURN QUERY
  SELECT
    event.id::bigint,
    event.player_id,
    COALESCE(player.name, event.player_name)::text AS player_name,
    COALESCE(NULLIF(player.avatar_url, ''), event.avatar_url)::text AS avatar_url,
    COALESCE(public.category_in_group(p_league_id, player.id), event.member_category)::text AS member_category,
    event.source::text AS source,
    event.created_by_user_id,
    COALESCE(creator_player.name, NULLIF(split_part(creator_auth.email, '@', 1), ''))::text AS created_by_name,
    NULLIF(creator_player.avatar_url, '')::text AS created_by_avatar_url,
    CASE
      WHEN event.source = 'legacy' OR (event.created_by_user_id IS NULL AND target_profile.user_id IS NULL)
        THEN 'legacy'
      WHEN event.created_by_user_id IS NOT NULL
        AND target_profile.user_id IS NOT NULL
        AND event.created_by_user_id = target_profile.user_id
        THEN 'self_email'
      WHEN event.created_by_user_id IS NOT NULL
        AND (
          event.source = 'admin'
          OR creator_member.role = 'admin'
          OR creator_profile.role = 'admin'
        )
        THEN 'registered_by_admin'
      ELSE 'registered_by_user'
    END::text AS origin_type,
    CASE
      WHEN event.created_by_user_id IS NOT NULL
        AND target_profile.user_id IS NOT NULL
        AND event.created_by_user_id = target_profile.user_id
        THEN NULLIF(target_auth.email, '')::text
      ELSE NULL::text
    END AS signup_email,
    CASE
      WHEN event.created_by_user_id IS NOT NULL
        AND target_profile.user_id IS NOT NULL
        AND event.created_by_user_id = target_profile.user_id
        THEN NULLIF(target_auth.raw_app_meta_data->>'provider', '')::text
      ELSE NULL::text
    END AS signup_provider,
    event.created_at
  FROM public.player_registration_events event
  JOIN public.league_members member
    ON member.player_id = event.player_id
   AND member.league_id = p_league_id
   AND member.is_active
  LEFT JOIN public.players player
    ON player.id = event.player_id
  LEFT JOIN public.account_profiles target_profile
    ON target_profile.player_id = event.player_id
  LEFT JOIN auth.users target_auth
    ON target_auth.id = target_profile.user_id
  LEFT JOIN public.account_profiles creator_profile
    ON creator_profile.user_id = event.created_by_user_id
  LEFT JOIN public.players creator_player
    ON creator_player.id = creator_profile.player_id
  LEFT JOIN public.league_members creator_member
    ON creator_member.league_id = p_league_id
   AND creator_member.user_id = event.created_by_user_id
   AND creator_member.is_active
  LEFT JOIN auth.users creator_auth
    ON creator_auth.id = event.created_by_user_id
  ORDER BY event.created_at DESC, event.id DESC
  LIMIT 1000;
END;
$function$;



CREATE OR REPLACE FUNCTION public.get_manager_player_catalog_for_league(p_league_id uuid)
 RETURNS TABLE(player_id uuid, name text, avatar_url text, snapshot_id uuid, formula text, captured_at timestamp with time zone, overall numeric, def_overall numeric, ala_mei_overall numeric, ata_overall numeric, gol_overall numeric, traits text[], goalkeeper_eligible boolean, trend text, rounds integer, goals integer, assists integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT DISTINCT ON (player.id)
    player.id, COALESCE(NULLIF(player.nickname,''),player.name)::text,
    player.avatar_url::text, snapshot.id, formula.key, run.created_at,
    snapshot.overall, snapshot.def_overall,
    CASE WHEN formula.key IN (
      'adaptive-v20-statistical-confidence','adaptive-v19-admin-fixed-profile',
      'adaptive-v18-fluid-profile','adaptive-v17-three-positions-column-c'
    ) THEN snapshot.ata_overall ELSE snapshot.ala_mei_overall END,
    snapshot.ata_overall, snapshot.gol_overall, member.overall_traits::text[],
    (snapshot.goalkeeper_games >= COALESCE(
      (formula.config->>'goalkeeperEligibilityGames')::integer,8)
      AND snapshot.goalkeeper_rounds >= COALESCE(
        (formula.config->>'goalkeeperEligibilityRounds')::integer,3)),
    COALESCE(snapshot.data_quality->>'overall_trend','steady'),
    snapshot.rounds_played,
    COALESCE((snapshot.data_quality->'scout_totals'->>'goals')::integer,0),
    COALESCE((snapshot.data_quality->'scout_totals'->>'assists')::integer,0)
  FROM public.players player
  JOIN public.player_overall_snapshots snapshot ON snapshot.player_id = player.id
  JOIN public.overall_calculation_runs run ON run.id = snapshot.calculation_run_id
  JOIN public.overall_formula_versions formula ON formula.id = run.formula_version_id
  JOIN public.league_members member
    ON member.league_id = p_league_id AND member.player_id = player.id
  WHERE p_league_id = public.get_bq_manager_source_league()
    AND run.league_id = p_league_id AND run.status = 'published'
    AND member.is_active
    AND public.category_in_group(p_league_id, player.id) = 'player' AND public.selectable_in_group(p_league_id, player.id)
    AND NULLIF(btrim(player.name), '') IS NOT NULL
    AND NULLIF(btrim(player.avatar_url), '') IS NOT NULL
    AND member.player_profile IN ('defensive','offensive')
    AND COALESCE(cardinality(member.overall_traits),0) BETWEEN 1 AND 2
    AND formula.key IN (
      'adaptive-v20-statistical-confidence','adaptive-v19-admin-fixed-profile',
      'adaptive-v18-fluid-profile','adaptive-v17-three-positions-column-c',
      'adaptive-v16-distributed-trait-bonus','adaptive-v15-goalkeeper-outcomes',
      'adaptive-v14-role-adjusted-rates','adaptive-v13-admin-style-evidence',
      'adaptive-v12-top-three-progression','adaptive-v11-balanced-characteristics'
    )
  ORDER BY player.id, CASE formula.key
    WHEN 'adaptive-v20-statistical-confidence' THEN 0
    WHEN 'adaptive-v19-admin-fixed-profile' THEN 1
    WHEN 'adaptive-v18-fluid-profile' THEN 2
    WHEN 'adaptive-v17-three-positions-column-c' THEN 3
    WHEN 'adaptive-v16-distributed-trait-bonus' THEN 4
    WHEN 'adaptive-v15-goalkeeper-outcomes' THEN 5
    WHEN 'adaptive-v14-role-adjusted-rates' THEN 6
    WHEN 'adaptive-v13-admin-style-evidence' THEN 7
    WHEN 'adaptive-v12-top-three-progression' THEN 8 ELSE 9 END,
    run.created_at DESC, run.id DESC;
$function$;




NOTIFY pgrst, 'reload schema';
COMMIT;
