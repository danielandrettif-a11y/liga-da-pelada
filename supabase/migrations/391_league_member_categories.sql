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



CREATE OR REPLACE FUNCTION public.transfer_round_player_identity(p_round_id uuid, p_source_player_id uuid, p_target_player_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE selected_round public.rounds%ROWTYPE;
BEGIN
  IF p_source_player_id = p_target_player_id THEN RAISE EXCEPTION 'Escolha dois perfis diferentes.'; END IF;
  SELECT * INTO selected_round FROM public.rounds WHERE id = p_round_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Rodada nao encontrada.'; END IF;
  IF NOT public.is_league_admin(selected_round.league_id) THEN
    RAISE EXCEPTION 'Acesso restrito ao ADM desta pelada.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.matches WHERE round_id = p_round_id AND status = 'live') THEN
    RAISE EXCEPTION 'Encerre a partida ao vivo antes de corrigir a identidade.';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.players player
    JOIN public.league_members member ON member.player_id = player.id
    WHERE player.id = p_target_player_id
      AND member.league_id = selected_round.league_id
      AND member.is_active
      AND public.selectable_in_group(p_round_id, player.id)
      AND public.category_in_group(p_round_id, player.id) IN ('player', 'guest')
  ) THEN
    RAISE EXCEPTION 'O perfil de destino nao e um atleta ativo desta pelada.';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.match_players source_entry
    JOIN public.match_players target_entry ON target_entry.match_id = source_entry.match_id
    WHERE source_entry.player_id = p_source_player_id AND target_entry.player_id = p_target_player_id
      AND source_entry.match_id IN (SELECT id FROM public.matches WHERE round_id = p_round_id)
  ) THEN RAISE EXCEPTION 'Os dois perfis aparecem na mesma partida e precisam de revisao manual.'; END IF;

  DELETE FROM public.round_players WHERE round_id = p_round_id AND player_id = p_target_player_id;
  UPDATE public.round_players SET player_id = p_target_player_id WHERE round_id = p_round_id AND player_id = p_source_player_id;

  DELETE FROM public.team_players target_entry
  USING public.teams target_team
  WHERE target_entry.team_id = target_team.id AND target_team.round_id = p_round_id
    AND target_entry.player_id = p_target_player_id;
  UPDATE public.team_players team_player SET player_id = p_target_player_id
  FROM public.teams team WHERE team.id = team_player.team_id AND team.round_id = p_round_id AND team_player.player_id = p_source_player_id;

  UPDATE public.match_players entry SET player_id = p_target_player_id
  FROM public.matches match_item WHERE entry.match_id = match_item.id AND match_item.round_id = p_round_id AND entry.player_id = p_source_player_id;
  UPDATE public.match_events event SET player_id = p_target_player_id
  FROM public.matches match_item WHERE event.match_id = match_item.id AND match_item.round_id = p_round_id AND event.player_id = p_source_player_id;
  UPDATE public.match_events event SET assist_player_id = p_target_player_id
  FROM public.matches match_item WHERE event.match_id = match_item.id AND match_item.round_id = p_round_id AND event.assist_player_id = p_source_player_id;
  UPDATE public.match_substitutions substitution SET player_out_id = p_target_player_id
  FROM public.matches match_item WHERE substitution.match_id = match_item.id AND match_item.round_id = p_round_id AND substitution.player_out_id = p_source_player_id;
  UPDATE public.match_substitutions substitution SET player_in_id = p_target_player_id
  FROM public.matches match_item WHERE substitution.match_id = match_item.id AND match_item.round_id = p_round_id AND substitution.player_in_id = p_source_player_id;

  DELETE FROM public.round_payments WHERE round_id = p_round_id AND player_id = p_target_player_id;
  UPDATE public.round_payments SET player_id = p_target_player_id WHERE round_id = p_round_id AND player_id = p_source_player_id;
  DELETE FROM public.player_round_fitness WHERE round_id = p_round_id AND player_id = p_target_player_id;
  UPDATE public.player_round_fitness SET player_id = p_target_player_id WHERE round_id = p_round_id AND player_id = p_source_player_id;
  UPDATE public.rounds SET best_goalkeeper_player_id = p_target_player_id WHERE id = p_round_id AND best_goalkeeper_player_id = p_source_player_id;
  UPDATE public.teams SET captain_player_id = p_target_player_id WHERE round_id = p_round_id AND captain_player_id = p_source_player_id;
  DELETE FROM public.player_round_stats WHERE round_id = p_round_id AND player_id IN (p_source_player_id, p_target_player_id);

  INSERT INTO public.sports_admin_audit (league_id, round_id, action, changed_by, payload)
  VALUES (selected_round.league_id, selected_round.id, 'round_identity_transferred', auth.uid(), jsonb_build_object('source_player_id', p_source_player_id, 'target_player_id', p_target_player_id));
  RETURN true;
END;
$function$;



CREATE OR REPLACE FUNCTION public.add_account_to_league(p_league_id uuid, p_user_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE target_player_id uuid;
BEGIN
  IF NOT public.is_league_admin(p_league_id) THEN
    RAISE EXCEPTION 'Acesso restrito ao ADM desta pelada.';
  END IF;
  SELECT profile.player_id INTO target_player_id
  FROM public.account_profiles profile
  JOIN public.players player ON player.id = profile.player_id
  WHERE profile.user_id = p_user_id
    ;
  IF target_player_id IS NULL THEN
    RAISE EXCEPTION 'Conta sem perfil de jogador disponivel.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.league_members member
    WHERE member.league_id = p_league_id AND member.player_id = target_player_id
      AND member.is_active) THEN
    RETURN false;
  END IF;
  INSERT INTO public.league_members(
    league_id, player_id, user_id, role, is_active, is_favorite
  ) VALUES (
    p_league_id, target_player_id, p_user_id, 'player', true, false
  )
  ON CONFLICT (league_id, player_id) DO UPDATE SET
    user_id = EXCLUDED.user_id, role = 'player', is_active = true,
    is_favorite = false;
  UPDATE public.league_join_requests SET
    status = 'approved', reviewed_at = now(), reviewed_by = auth.uid()
  WHERE league_id = p_league_id AND user_id = p_user_id AND status = 'pending';
  RETURN true;
END;
$function$;


CREATE OR REPLACE FUNCTION public.ensure_player_account_for_user(p_user_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  auth_user auth.users%ROWTYPE;
  existing_player_id uuid;
  created_player_id uuid;
  player_name text;
  player_profile text;
  player_is_goalkeeper boolean;
BEGIN
  SELECT * INTO auth_user
  FROM auth.users
  WHERE id = p_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Conta de usuario nao encontrada.';
  END IF;

  SELECT profile.player_id INTO existing_player_id
  FROM public.account_profiles profile
  WHERE profile.user_id = p_user_id
  FOR UPDATE;

  IF existing_player_id IS NOT NULL AND EXISTS (
    SELECT 1
    FROM public.players player
    WHERE player.id = existing_player_id

  ) THEN
    RETURN existing_player_id;
  END IF;

  player_profile := COALESCE(
    NULLIF(auth_user.raw_user_meta_data ->> 'player_profile', ''),
    'offensive'
  );
  IF player_profile NOT IN ('offensive', 'defensive') THEN
    player_profile := 'offensive';
  END IF;

  player_is_goalkeeper := lower(COALESCE(
    auth_user.raw_user_meta_data ->> 'is_goalkeeper', 'false'
  )) IN ('true', '1', 'yes', 'on');

  player_name := COALESCE(
    NULLIF(btrim(auth_user.raw_user_meta_data ->> 'name'), ''),
    NULLIF(btrim(auth_user.raw_user_meta_data ->> 'full_name'), ''),
    NULLIF(btrim(auth_user.raw_user_meta_data ->> 'display_name'), ''),
    split_part(COALESCE(auth_user.email, 'Jogador'), '@', 1)
  );

  INSERT INTO public.players (
    name,
    nickname,
    player_profile,
    initial_player_profile,
    overall_traits,
    overall_seed_mode,
    is_goalkeeper,
    avatar_url,
    member_category,
    is_selectable,
    registration_source,
    created_by_user_id
  ) VALUES (
    left(player_name, 120),
    NULLIF(left(btrim(auth_user.raw_user_meta_data ->> 'nickname'), 60), ''),
    player_profile,
    player_profile,
    ARRAY[player_profile]::text[],
    'observed',
    player_is_goalkeeper,
    NULL,
    'player',
    true,
    'site_signup',
    p_user_id
  )
  RETURNING id INTO created_player_id;

  INSERT INTO public.account_profiles (user_id, role, player_id)
  VALUES (p_user_id, 'player', created_player_id)
  ON CONFLICT (user_id) DO UPDATE
  SET player_id = EXCLUDED.player_id,
      updated_at = now();

  RETURN created_player_id;
END;
$function$;


CREATE OR REPLACE FUNCTION public.join_open_league(p_league_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE target_player_id uuid;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Entre na sua conta primeiro.'; END IF;
  PERFORM 1 FROM public.leagues
  WHERE id = p_league_id AND is_active AND visibility = 'open' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Esta pelada nao esta aberta para entrada.'; END IF;
  SELECT profile.player_id INTO target_player_id
  FROM public.account_profiles profile
  JOIN public.players player ON player.id = profile.player_id
  WHERE profile.user_id = auth.uid()
    ;
  IF target_player_id IS NULL THEN
    RAISE EXCEPTION 'Complete seu perfil de jogador antes de entrar.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.league_members member
    WHERE member.league_id = p_league_id AND member.player_id = target_player_id
      AND member.is_active) THEN
    RETURN false;
  END IF;
  INSERT INTO public.league_members(
    league_id, player_id, user_id, role, is_active, is_favorite
  ) VALUES (
    p_league_id, target_player_id, auth.uid(), 'player', true, false
  )
  ON CONFLICT (league_id, player_id) DO UPDATE SET
    user_id = EXCLUDED.user_id, role = 'player', is_active = true,
    is_favorite = false;
  RETURN true;
END;
$function$;


CREATE OR REPLACE FUNCTION public.merge_player_profiles(p_guest_id uuid, p_registered_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  guest players%ROWTYPE;
  registered players%ROWTYPE;
  registered_user_id UUID;
BEGIN
  IF NOT is_app_admin() THEN
    RAISE EXCEPTION 'Somente administradores podem unir perfis.';
  END IF;
  IF p_guest_id = p_registered_id THEN
    RAISE EXCEPTION 'Escolha dois perfis diferentes.';
  END IF;

  SELECT * INTO guest FROM players WHERE id = p_guest_id FOR UPDATE;
  SELECT * INTO registered FROM players WHERE id = p_registered_id FOR UPDATE;
  IF guest.id IS NULL OR registered.id IS NULL THEN
    RAISE EXCEPTION 'Um dos perfis nao foi encontrado.';
  END IF;
  IF guest.member_category <> 'guest' THEN
    RAISE EXCEPTION 'O perfil sobrevivente precisa ser um convidado.';
  END IF;
  IF registered.member_category <> 'player' THEN
    RAISE EXCEPTION 'A conta cadastrada precisa estar vinculada a um jogador oficial.';
  END IF;
  IF EXISTS (SELECT 1 FROM account_profiles WHERE player_id = p_guest_id) THEN
    RAISE EXCEPTION 'O convidado ja esta vinculado a uma conta.';
  END IF;
  SELECT user_id INTO registered_user_id FROM account_profiles WHERE player_id = p_registered_id;
  IF registered_user_id IS NULL THEN
    RAISE EXCEPTION 'O jogador oficial escolhido nao possui uma conta vinculada.';
  END IF;
  IF EXISTS (
    SELECT 1 FROM match_players
    WHERE player_id IN (p_guest_id, p_registered_id) AND is_active = true
  ) THEN
    RAISE EXCEPTION 'Nao e possivel unir perfis durante uma partida ativa.';
  END IF;

  INSERT INTO league_members (league_id, player_id, role, is_active, joined_at, member_category, is_selectable)
  SELECT league_id, p_guest_id, role, is_active, joined_at, member_category, is_selectable
  FROM league_members WHERE player_id = p_registered_id
  ON CONFLICT (league_id, player_id) DO UPDATE SET
    role = CASE WHEN league_members.role = 'admin' OR EXCLUDED.role = 'admin' THEN 'admin' ELSE 'player' END,
    is_active = league_members.is_active OR EXCLUDED.is_active,
    joined_at = LEAST(league_members.joined_at, EXCLUDED.joined_at);
  DELETE FROM league_members WHERE player_id = p_registered_id;

  INSERT INTO round_players (round_id, player_id, availability_status, availability_updated_at)
  SELECT round_id, p_guest_id, availability_status, availability_updated_at
  FROM round_players WHERE player_id = p_registered_id
  ON CONFLICT (round_id, player_id) DO UPDATE SET
    availability_status = CASE WHEN round_players.availability_status = 'injured' OR EXCLUDED.availability_status = 'injured' THEN 'injured' ELSE 'available' END,
    availability_updated_at = GREATEST(round_players.availability_updated_at, EXCLUDED.availability_updated_at);

  INSERT INTO round_payments (round_id, player_id, paid, paid_at, created_at)
  SELECT round_id, p_guest_id, paid, paid_at, created_at
  FROM round_payments WHERE player_id = p_registered_id
  ON CONFLICT (round_id, player_id) DO UPDATE SET
    paid = round_payments.paid OR EXCLUDED.paid,
    paid_at = CASE
      WHEN round_payments.paid_at IS NULL THEN EXCLUDED.paid_at
      WHEN EXCLUDED.paid_at IS NULL THEN round_payments.paid_at
      ELSE LEAST(round_payments.paid_at, EXCLUDED.paid_at)
    END;

  INSERT INTO team_players (team_id, player_id)
  SELECT team_id, p_guest_id FROM team_players WHERE player_id = p_registered_id
  ON CONFLICT (team_id, player_id) DO NOTHING;
  DELETE FROM team_players WHERE player_id = p_registered_id;

  UPDATE match_events SET player_id = p_guest_id WHERE player_id = p_registered_id;
  UPDATE match_events SET assist_player_id = p_guest_id WHERE assist_player_id = p_registered_id;

  INSERT INTO player_round_stats (
    player_id, round_id, league_id, games, goals, assists, wins, draws, losses, points
  )
  SELECT p_guest_id, round_id, league_id, games, goals, assists, wins, draws, losses, points
  FROM player_round_stats WHERE player_id = p_registered_id
  ON CONFLICT (player_id, round_id) DO UPDATE SET
    games = player_round_stats.games + EXCLUDED.games,
    goals = player_round_stats.goals + EXCLUDED.goals,
    assists = player_round_stats.assists + EXCLUDED.assists,
    wins = player_round_stats.wins + EXCLUDED.wins,
    draws = player_round_stats.draws + EXCLUDED.draws,
    losses = player_round_stats.losses + EXCLUDED.losses,
    points = player_round_stats.points + EXCLUDED.points;
  DELETE FROM player_round_stats WHERE player_id = p_registered_id;

  INSERT INTO player_round_fitness (
    player_id, round_id, distance_km, average_speed_kmh, created_at, updated_at
  )
  SELECT p_guest_id, round_id, distance_km, average_speed_kmh, created_at, updated_at
  FROM player_round_fitness WHERE player_id = p_registered_id
  ON CONFLICT (player_id, round_id) DO UPDATE SET
    distance_km = CASE WHEN EXCLUDED.updated_at >= player_round_fitness.updated_at THEN EXCLUDED.distance_km ELSE player_round_fitness.distance_km END,
    average_speed_kmh = CASE WHEN EXCLUDED.updated_at >= player_round_fitness.updated_at THEN EXCLUDED.average_speed_kmh ELSE player_round_fitness.average_speed_kmh END,
    updated_at = GREATEST(player_round_fitness.updated_at, EXCLUDED.updated_at);
  DELETE FROM player_round_fitness WHERE player_id = p_registered_id;

  DELETE FROM callup_entries AS source
  WHERE source.player_id = p_registered_id
    AND EXISTS (
      SELECT 1 FROM callup_entries AS target
      WHERE target.callup_id = source.callup_id AND target.player_id = p_guest_id
    );
  UPDATE callup_entries SET player_id = p_guest_id WHERE player_id = p_registered_id;

  DELETE FROM match_players AS source
  WHERE source.player_id = p_registered_id
    AND EXISTS (
      SELECT 1 FROM match_players AS target
      WHERE target.match_id = source.match_id AND target.player_id = p_guest_id
    );
  UPDATE match_players SET player_id = p_guest_id WHERE player_id = p_registered_id;

  UPDATE match_substitutions SET player_out_id = p_guest_id WHERE player_out_id = p_registered_id;
  UPDATE match_substitutions SET player_in_id = p_guest_id WHERE player_in_id = p_registered_id;
  UPDATE rounds SET best_goalkeeper_player_id = p_guest_id WHERE best_goalkeeper_player_id = p_registered_id;
  UPDATE round_payment_audit SET target_player_id = p_guest_id WHERE target_player_id = p_registered_id;
  UPDATE round_payment_audit SET changed_by_player_id = p_guest_id WHERE changed_by_player_id = p_registered_id;

  UPDATE account_profiles
  SET player_id = p_guest_id, updated_at = now()
  WHERE user_id = registered_user_id;

  DELETE FROM round_players WHERE player_id = p_registered_id;
  DELETE FROM round_payments WHERE player_id = p_registered_id;

  UPDATE players SET
    name = registered.name,
    nickname = COALESCE(registered.nickname, guest.nickname),
    avatar_url = COALESCE(registered.avatar_url, guest.avatar_url),
    player_profile = COALESCE(registered.player_profile, guest.player_profile, 'midfield'),
    is_goalkeeper = registered.is_goalkeeper OR guest.is_goalkeeper,
    member_category = 'player',
    is_selectable = true,
    profile_bio = COALESCE(registered.profile_bio, guest.profile_bio),
    show_fitness_stats = registered.show_fitness_stats OR guest.show_fitness_stats
  WHERE id = p_guest_id;

  DELETE FROM players WHERE id = p_registered_id;
  RETURN p_guest_id;
END;
$function$;


CREATE OR REPLACE FUNCTION public.merge_selectable_player_profiles(p_target_id uuid, p_source_id uuid)
 RETURNS uuid[]
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  target_player public.players%ROWTYPE;
  source_player public.players%ROWTYPE;
  target_user uuid;
  source_user uuid;
  merge_league_id uuid;
  affected_rounds uuid[];
BEGIN
  IF p_target_id IS NULL OR p_source_id IS NULL OR p_target_id = p_source_id THEN
    RAISE EXCEPTION 'Escolha dois perfis diferentes.';
  END IF;
  SELECT * INTO target_player FROM public.players WHERE id = p_target_id FOR UPDATE;
  SELECT * INTO source_player FROM public.players WHERE id = p_source_id FOR UPDATE;
  IF target_player.id IS NULL OR source_player.id IS NULL THEN RAISE EXCEPTION 'Perfil nao encontrado.'; END IF;

  SELECT league_id INTO merge_league_id FROM public.league_members
  WHERE player_id = p_target_id AND is_active LIMIT 1;
  IF merge_league_id IS NULL
    OR NOT public.is_league_admin(merge_league_id)
    -- A acao de recalculo posterior ainda usa o cliente de ADM global.
    -- Nao liberar um ADM apenas local para chamar a RPC diretamente antes
    -- de migrar essa etapa do fluxo.
    OR NOT public.is_app_admin()
    OR NOT EXISTS (SELECT 1 FROM public.league_members
                   WHERE league_id = merge_league_id AND player_id = p_source_id AND is_active)
    OR EXISTS (SELECT 1 FROM public.league_members
               WHERE player_id IN (p_target_id, p_source_id) AND league_id <> merge_league_id)
  THEN
    RAISE EXCEPTION 'A uniao exige ADM e dois perfis exclusivos da mesma pelada.';
  END IF;

  IF NOT target_player.is_selectable OR NOT source_player.is_selectable
    OR target_player.member_category NOT IN ('player', 'guest')
    OR source_player.member_category NOT IN ('player', 'guest') THEN
    RAISE EXCEPTION 'Somente jogadores e convidados selecionaveis podem ser unidos.';
  END IF;
  SELECT user_id INTO target_user FROM public.account_profiles WHERE player_id = p_target_id;
  SELECT user_id INTO source_user FROM public.account_profiles WHERE player_id = p_source_id;
  IF target_user IS NOT NULL AND source_user IS NOT NULL THEN
    RAISE EXCEPTION 'Os dois perfis possuem contas diferentes vinculadas.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.match_players WHERE player_id IN (p_target_id, p_source_id) AND is_active) THEN
    RAISE EXCEPTION 'Encerre a partida ativa antes de unir os perfis.';
  END IF;

  SELECT array_agg(DISTINCT round_id) INTO affected_rounds FROM (
    SELECT round_id FROM public.round_players WHERE player_id IN (p_target_id,p_source_id)
    UNION SELECT round_id FROM public.player_round_stats WHERE player_id IN (p_target_id,p_source_id)
    UNION SELECT match_item.round_id FROM public.match_events event
      JOIN public.matches match_item ON match_item.id=event.match_id
      WHERE event.player_id IN (p_target_id,p_source_id) OR event.assist_player_id IN (p_target_id,p_source_id)
    UNION SELECT match_item.round_id FROM public.match_goalkeepers gk
      JOIN public.matches match_item ON match_item.id=gk.match_id
      WHERE gk.player_id IN (p_target_id,p_source_id)
    UNION SELECT match_item.round_id FROM public.match_goalkeeper_stints stint
      JOIN public.matches match_item ON match_item.id=stint.match_id
      WHERE stint.player_id IN (p_target_id,p_source_id)
    UNION SELECT match_item.round_id FROM public.match_events event
      JOIN public.matches match_item ON match_item.id=event.match_id
      WHERE event.goalkeeper_a_player_id IN (p_target_id,p_source_id)
         OR event.goalkeeper_b_player_id IN (p_target_id,p_source_id)
  ) affected;
  IF EXISTS (SELECT 1 FROM public.rounds
             WHERE id = ANY(COALESCE(affected_rounds, ARRAY[]::uuid[]))
               AND league_id <> merge_league_id)
    OR EXISTS (SELECT 1 FROM public.callup_entries entry
               JOIN public.callups callup ON callup.id=entry.callup_id
               WHERE entry.player_id IN (p_target_id,p_source_id)
                 AND callup.league_id <> merge_league_id)
    OR EXISTS (SELECT 1 FROM public.callup_withdrawals withdrawal
               WHERE withdrawal.player_id IN (p_target_id,p_source_id)
                 AND withdrawal.league_id <> merge_league_id)
    OR EXISTS (SELECT 1 FROM public.team_players item
               JOIN public.teams team ON team.id=item.team_id
               JOIN public.rounds round_item ON round_item.id=team.round_id
               WHERE item.player_id IN (p_target_id,p_source_id)
                 AND round_item.league_id <> merge_league_id)
    OR EXISTS (SELECT 1 FROM public.round_payments payment
               JOIN public.rounds round_item ON round_item.id=payment.round_id
               WHERE payment.player_id IN (p_target_id,p_source_id)
                 AND round_item.league_id <> merge_league_id)
    OR EXISTS (SELECT 1 FROM public.round_payment_obligations item
               JOIN public.rounds round_item ON round_item.id=item.round_id
               WHERE item.player_id IN (p_target_id,p_source_id)
                 AND round_item.league_id <> merge_league_id)
    OR EXISTS (SELECT 1 FROM public.round_payment_charge_lines item
               JOIN public.rounds round_item ON round_item.id=item.round_id
               WHERE item.player_id IN (p_target_id,p_source_id)
                 AND round_item.league_id <> merge_league_id)
    OR EXISTS (SELECT 1 FROM public.round_payment_events item
               WHERE item.player_id IN (p_target_id,p_source_id)
                 AND item.league_id <> merge_league_id)
    OR EXISTS (SELECT 1 FROM public.player_round_fitness item
               JOIN public.rounds round_item ON round_item.id=item.round_id
               WHERE item.player_id IN (p_target_id,p_source_id)
                 AND round_item.league_id <> merge_league_id)
    OR EXISTS (SELECT 1 FROM public.player_round_stat_overrides item
               JOIN public.rounds round_item ON round_item.id=item.round_id
               WHERE item.player_id IN (p_target_id,p_source_id)
                 AND round_item.league_id <> merge_league_id)
    OR EXISTS (SELECT 1 FROM public.round_payment_audit item
               JOIN public.rounds round_item ON round_item.id=item.round_id
               WHERE (item.target_player_id IN (p_target_id,p_source_id)
                      OR item.changed_by_player_id IN (p_target_id,p_source_id))
                 AND round_item.league_id <> merge_league_id)
    OR EXISTS (SELECT 1 FROM public.match_players item
               JOIN public.matches match_item ON match_item.id=item.match_id
               JOIN public.rounds round_item ON round_item.id=match_item.round_id
               WHERE item.player_id IN (p_target_id,p_source_id)
                 AND round_item.league_id <> merge_league_id)
    OR EXISTS (SELECT 1 FROM public.match_substitutions item
               JOIN public.matches match_item ON match_item.id=item.match_id
               JOIN public.rounds round_item ON round_item.id=match_item.round_id
               WHERE (item.player_out_id IN (p_target_id,p_source_id)
                      OR item.player_in_id IN (p_target_id,p_source_id))
                 AND round_item.league_id <> merge_league_id)
    OR EXISTS (SELECT 1 FROM public.rounds round_item
               WHERE round_item.best_goalkeeper_player_id IN (p_target_id,p_source_id)
                 AND round_item.league_id <> merge_league_id)
    OR EXISTS (SELECT 1 FROM public.teams team
               JOIN public.rounds round_item ON round_item.id=team.round_id
               WHERE team.captain_player_id IN (p_target_id,p_source_id)
                 AND round_item.league_id <> merge_league_id)
    OR EXISTS (SELECT 1 FROM public.fantasy_player_prices price
               JOIN public.fantasy_seasons season ON season.id=price.fantasy_season_id
               WHERE price.player_id IN (p_target_id,p_source_id)
                 AND season.league_id <> merge_league_id)
    OR EXISTS (SELECT 1 FROM public.fantasy_player_price_history price
               JOIN public.fantasy_seasons season ON season.id=price.fantasy_season_id
               WHERE price.player_id IN (p_target_id,p_source_id)
                 AND season.league_id <> merge_league_id)
    OR EXISTS (SELECT 1 FROM public.fantasy_lineup_players item
               JOIN public.fantasy_lineups lineup ON lineup.id=item.lineup_id
               JOIN public.fantasy_rounds fantasy_round ON fantasy_round.id=lineup.fantasy_round_id
               JOIN public.fantasy_seasons season ON season.id=fantasy_round.fantasy_season_id
               WHERE item.player_id IN (p_target_id,p_source_id)
                 AND season.league_id <> merge_league_id)
    OR EXISTS (SELECT 1 FROM public.fantasy_lineups lineup
               JOIN public.fantasy_rounds fantasy_round ON fantasy_round.id=lineup.fantasy_round_id
               JOIN public.fantasy_seasons season ON season.id=fantasy_round.fantasy_season_id
               WHERE (lineup.captain_player_id IN (p_target_id,p_source_id)
                      OR lineup.top_scorer_player_id IN (p_target_id,p_source_id)
                      OR lineup.top_assist_player_id IN (p_target_id,p_source_id)
                      OR lineup.challenge_player_id IN (p_target_id,p_source_id))
                 AND season.league_id <> merge_league_id)
    OR EXISTS (SELECT 1 FROM public.fantasy_lineup_reserves item
               JOIN public.fantasy_lineups lineup ON lineup.id=item.lineup_id
               JOIN public.fantasy_rounds fantasy_round ON fantasy_round.id=lineup.fantasy_round_id
               JOIN public.fantasy_seasons season ON season.id=fantasy_round.fantasy_season_id
               WHERE (item.player_id IN (p_target_id,p_source_id)
                      OR item.replaced_player_id IN (p_target_id,p_source_id))
                 AND season.league_id <> merge_league_id)
    OR EXISTS (SELECT 1 FROM public.fantasy_test_lineup_players item
               JOIN public.fantasy_test_lineups lineup ON lineup.id=item.lineup_id
               JOIN public.fantasy_test_sessions session_item ON session_item.id=lineup.test_session_id
               WHERE item.player_id IN (p_target_id,p_source_id)
                 AND session_item.league_id <> merge_league_id)
    OR EXISTS (SELECT 1 FROM public.fantasy_test_lineups lineup
               JOIN public.fantasy_test_sessions session_item ON session_item.id=lineup.test_session_id
               WHERE (lineup.captain_player_id IN (p_target_id,p_source_id)
                      OR lineup.top_scorer_player_id IN (p_target_id,p_source_id)
                      OR lineup.top_assist_player_id IN (p_target_id,p_source_id)
                      OR lineup.challenge_player_id IN (p_target_id,p_source_id))
                 AND session_item.league_id <> merge_league_id)
    OR EXISTS (SELECT 1 FROM public.fantasy_portfolio_players item
               JOIN public.fantasy_portfolios portfolio ON portfolio.id=item.portfolio_id
               JOIN public.fantasy_seasons season ON season.id=portfolio.fantasy_season_id
               WHERE item.player_id IN (p_target_id,p_source_id)
                 AND season.league_id <> merge_league_id)
    OR EXISTS (SELECT 1 FROM public.fantasy_portfolios portfolio
               JOIN public.fantasy_seasons season ON season.id=portfolio.fantasy_season_id
               WHERE portfolio.captain_player_id IN (p_target_id,p_source_id)
                 AND season.league_id <> merge_league_id)
    OR EXISTS (SELECT 1 FROM public.team_draft_captains item
               JOIN public.team_drafts draft ON draft.id=item.draft_id
               WHERE item.captain_player_id IN (p_target_id,p_source_id)
                 AND draft.league_id <> merge_league_id)
    OR EXISTS (SELECT 1 FROM public.team_draft_picks item
               JOIN public.team_drafts draft ON draft.id=item.draft_id
               WHERE item.player_id IN (p_target_id,p_source_id)
                 AND draft.league_id <> merge_league_id)
    OR EXISTS (SELECT 1 FROM public.team_draft_players item
               JOIN public.team_drafts draft ON draft.id=item.draft_id
               WHERE item.player_id IN (p_target_id,p_source_id)
                 AND draft.league_id <> merge_league_id)
    OR EXISTS (SELECT 1 FROM public.collective_messages item
               JOIN public.callups callup ON callup.id=item.callup_id
               WHERE item.sender_player_id IN (p_target_id,p_source_id)
                 AND callup.league_id <> merge_league_id)
    OR EXISTS (SELECT 1 FROM public.callup_replacement_slots item
               JOIN public.callups callup ON callup.id=item.callup_id
               WHERE (item.vacated_player_id IN (p_target_id,p_source_id)
                      OR item.replacement_player_id IN (p_target_id,p_source_id))
                 AND callup.league_id <> merge_league_id)
  THEN
    RAISE EXCEPTION 'Um dos perfis possui historico em outra pelada; a uniao global foi bloqueada.';
  END IF;

  IF target_user IS NULL AND source_user IS NOT NULL THEN
    UPDATE public.account_profiles SET player_id=p_target_id, updated_at=now() WHERE user_id=source_user;
  END IF;
  INSERT INTO public.league_members (league_id, player_id, role, is_active, joined_at, member_category, is_selectable)
  SELECT league_id, p_target_id, role, is_active, joined_at, member_category, is_selectable
  FROM public.league_members WHERE player_id=p_source_id
  ON CONFLICT (league_id,player_id) DO UPDATE SET
    role=CASE WHEN public.league_members.role='admin' OR EXCLUDED.role='admin' THEN 'admin' ELSE 'player' END,
    is_active=public.league_members.is_active OR EXCLUDED.is_active,
    joined_at=least(public.league_members.joined_at,EXCLUDED.joined_at);
  DELETE FROM public.league_members WHERE player_id=p_source_id;

  DELETE FROM public.round_players source_entry WHERE source_entry.player_id=p_source_id
    AND EXISTS (SELECT 1 FROM public.round_players target_entry
                WHERE target_entry.round_id=source_entry.round_id AND target_entry.player_id=p_target_id);
  UPDATE public.round_players SET player_id=p_target_id WHERE player_id=p_source_id;

  DELETE FROM public.team_players source_entry USING public.teams source_team
    WHERE source_entry.team_id=source_team.id AND source_entry.player_id=p_source_id
      AND EXISTS (SELECT 1 FROM public.team_players target_entry
        JOIN public.teams target_team ON target_team.id=target_entry.team_id
        WHERE target_team.round_id=source_team.round_id AND target_entry.player_id=p_target_id);
  UPDATE public.team_players SET player_id=p_target_id WHERE player_id=p_source_id;

  IF EXISTS (
    SELECT 1 FROM public.match_goalkeeper_stints stint
    JOIN public.match_players target_entry
      ON target_entry.match_id=stint.match_id AND target_entry.player_id=p_target_id
    WHERE stint.player_id=p_source_id AND target_entry.team_id<>stint.team_id
  ) THEN
    RAISE EXCEPTION 'Os perfis têm registros de goleiro em times diferentes na mesma partida.';
  END IF;

  DELETE FROM public.match_players source_entry WHERE source_entry.player_id=p_source_id
    AND EXISTS (SELECT 1 FROM public.match_players target_entry
                WHERE target_entry.match_id=source_entry.match_id AND target_entry.player_id=p_target_id);
  UPDATE public.match_players SET player_id=p_target_id WHERE player_id=p_source_id;
  UPDATE public.match_goalkeeper_stints SET player_id=p_target_id WHERE player_id=p_source_id;

  DELETE FROM public.match_goalkeepers source_entry WHERE source_entry.player_id=p_source_id
    AND EXISTS (SELECT 1 FROM public.match_goalkeepers target_entry
                WHERE target_entry.match_id=source_entry.match_id
                  AND target_entry.player_id=p_target_id);
  UPDATE public.match_goalkeepers SET player_id=p_target_id WHERE player_id=p_source_id;

  UPDATE public.match_events SET player_id=p_target_id WHERE player_id=p_source_id;
  UPDATE public.match_events SET assist_player_id=p_target_id WHERE assist_player_id=p_source_id;
  UPDATE public.match_events SET goalkeeper_a_player_id=p_target_id WHERE goalkeeper_a_player_id=p_source_id;
  UPDATE public.match_events SET goalkeeper_b_player_id=p_target_id WHERE goalkeeper_b_player_id=p_source_id;
  UPDATE public.match_substitutions SET player_out_id=p_target_id WHERE player_out_id=p_source_id;
  UPDATE public.match_substitutions SET player_in_id=p_target_id WHERE player_in_id=p_source_id;
  UPDATE public.rounds SET best_goalkeeper_player_id=p_target_id WHERE best_goalkeeper_player_id=p_source_id;
  UPDATE public.teams SET captain_player_id=p_target_id WHERE captain_player_id=p_source_id;

  DELETE FROM public.round_payments source_entry WHERE source_entry.player_id=p_source_id
    AND EXISTS (SELECT 1 FROM public.round_payments target_entry
                WHERE target_entry.round_id=source_entry.round_id AND target_entry.player_id=p_target_id);
  UPDATE public.round_payments SET player_id=p_target_id WHERE player_id=p_source_id;

  IF EXISTS (
    SELECT 1 FROM public.round_payment_obligations source_item
    JOIN public.round_payment_obligations target_item
      ON target_item.round_id=source_item.round_id AND target_item.recipient_key=source_item.recipient_key
    WHERE source_item.player_id=p_source_id AND target_item.player_id=p_target_id
  ) THEN
    RAISE EXCEPTION 'Os dois perfis têm cobranças para o mesmo destinatário na mesma rodada.';
  END IF;
  UPDATE public.round_payment_charge_lines SET player_id=p_target_id WHERE player_id=p_source_id;
  UPDATE public.round_payment_obligations SET player_id=p_target_id WHERE player_id=p_source_id;
  UPDATE public.round_payment_events SET player_id=p_target_id WHERE player_id=p_source_id;
  DELETE FROM public.player_round_fitness source_entry WHERE source_entry.player_id=p_source_id
    AND EXISTS (SELECT 1 FROM public.player_round_fitness target_entry
                WHERE target_entry.round_id=source_entry.round_id AND target_entry.player_id=p_target_id);
  UPDATE public.player_round_fitness SET player_id=p_target_id WHERE player_id=p_source_id;
  DELETE FROM public.callup_entries source_entry WHERE source_entry.player_id=p_source_id
    AND EXISTS (SELECT 1 FROM public.callup_entries target_entry
                WHERE target_entry.callup_id=source_entry.callup_id AND target_entry.player_id=p_target_id);
  UPDATE public.callup_entries SET player_id=p_target_id WHERE player_id=p_source_id;
  DELETE FROM public.callup_withdrawals source_entry WHERE source_entry.player_id=p_source_id
    AND EXISTS (SELECT 1 FROM public.callup_withdrawals target_entry
                WHERE target_entry.callup_id=source_entry.callup_id AND target_entry.player_id=p_target_id);
  UPDATE public.callup_withdrawals SET player_id=p_target_id WHERE player_id=p_source_id;

  UPDATE public.round_payment_audit SET target_player_id=p_target_id WHERE target_player_id=p_source_id;
  UPDATE public.round_payment_audit SET changed_by_player_id=p_target_id WHERE changed_by_player_id=p_source_id;

  DELETE FROM public.fantasy_lineup_players source_entry WHERE source_entry.player_id=p_source_id
    AND EXISTS (SELECT 1 FROM public.fantasy_lineup_players target_entry
                WHERE target_entry.lineup_id=source_entry.lineup_id AND target_entry.player_id=p_target_id);
  UPDATE public.fantasy_lineup_players SET player_id=p_target_id WHERE player_id=p_source_id;
  DELETE FROM public.fantasy_test_lineup_players source_entry WHERE source_entry.player_id=p_source_id
    AND EXISTS (SELECT 1 FROM public.fantasy_test_lineup_players target_entry
                WHERE target_entry.lineup_id=source_entry.lineup_id AND target_entry.player_id=p_target_id);
  UPDATE public.fantasy_test_lineup_players SET player_id=p_target_id WHERE player_id=p_source_id;
  DELETE FROM public.fantasy_portfolio_players source_entry WHERE source_entry.player_id=p_source_id
    AND EXISTS (SELECT 1 FROM public.fantasy_portfolio_players target_entry
                WHERE target_entry.portfolio_id=source_entry.portfolio_id AND target_entry.player_id=p_target_id);
  UPDATE public.fantasy_portfolio_players SET player_id=p_target_id WHERE player_id=p_source_id;
  UPDATE public.fantasy_lineups SET captain_player_id=p_target_id WHERE captain_player_id=p_source_id;
  UPDATE public.fantasy_lineups SET top_scorer_player_id=p_target_id WHERE top_scorer_player_id=p_source_id;
  UPDATE public.fantasy_lineups SET top_assist_player_id=p_target_id WHERE top_assist_player_id=p_source_id;
  UPDATE public.fantasy_lineups SET challenge_player_id=p_target_id WHERE challenge_player_id=p_source_id;
  UPDATE public.fantasy_test_lineups SET captain_player_id=p_target_id WHERE captain_player_id=p_source_id;
  UPDATE public.fantasy_test_lineups SET top_scorer_player_id=p_target_id WHERE top_scorer_player_id=p_source_id;
  UPDATE public.fantasy_test_lineups SET top_assist_player_id=p_target_id WHERE top_assist_player_id=p_source_id;
  UPDATE public.fantasy_test_lineups SET challenge_player_id=p_target_id WHERE challenge_player_id=p_source_id;
  UPDATE public.fantasy_portfolios SET captain_player_id=p_target_id WHERE captain_player_id=p_source_id;
  UPDATE public.fantasy_lineup_reserves SET player_id=p_target_id WHERE player_id=p_source_id;
  UPDATE public.fantasy_lineup_reserves SET replaced_player_id=p_target_id WHERE replaced_player_id=p_source_id;
  DELETE FROM public.fantasy_player_price_history source_entry WHERE source_entry.player_id=p_source_id
    AND EXISTS (SELECT 1 FROM public.fantasy_player_price_history target_entry
                WHERE target_entry.fantasy_round_id=source_entry.fantasy_round_id AND target_entry.player_id=p_target_id);
  UPDATE public.fantasy_player_price_history SET player_id=p_target_id WHERE player_id=p_source_id;
  DELETE FROM public.fantasy_player_prices source_entry WHERE source_entry.player_id=p_source_id
    AND EXISTS (SELECT 1 FROM public.fantasy_player_prices target_entry
                WHERE target_entry.fantasy_season_id=source_entry.fantasy_season_id AND target_entry.player_id=p_target_id);
  UPDATE public.fantasy_player_prices SET player_id=p_target_id WHERE player_id=p_source_id;

  DELETE FROM public.team_draft_captains source_entry WHERE source_entry.captain_player_id=p_source_id
    AND EXISTS (SELECT 1 FROM public.team_draft_captains target_entry
                WHERE target_entry.draft_id=source_entry.draft_id AND target_entry.captain_player_id=p_target_id);
  UPDATE public.team_draft_captains SET captain_player_id=p_target_id WHERE captain_player_id=p_source_id;
  DELETE FROM public.team_draft_picks source_entry WHERE source_entry.player_id=p_source_id
    AND EXISTS (SELECT 1 FROM public.team_draft_picks target_entry
                WHERE target_entry.draft_id=source_entry.draft_id AND target_entry.player_id=p_target_id);
  UPDATE public.team_draft_picks SET player_id=p_target_id WHERE player_id=p_source_id;
  DELETE FROM public.team_draft_players source_entry WHERE source_entry.player_id=p_source_id
    AND EXISTS (SELECT 1 FROM public.team_draft_players target_entry
                WHERE target_entry.draft_id=source_entry.draft_id AND target_entry.player_id=p_target_id);
  UPDATE public.team_draft_players SET player_id=p_target_id WHERE player_id=p_source_id;
  UPDATE public.collective_messages SET sender_player_id=p_target_id WHERE sender_player_id=p_source_id;
  UPDATE public.callup_replacement_slots SET vacated_player_id=p_target_id WHERE vacated_player_id=p_source_id;
  UPDATE public.callup_replacement_slots SET replacement_player_id=p_target_id WHERE replacement_player_id=p_source_id;
  DELETE FROM public.player_round_stat_overrides source_entry WHERE source_entry.player_id=p_source_id
    AND EXISTS (SELECT 1 FROM public.player_round_stat_overrides target_entry
                WHERE target_entry.round_id=source_entry.round_id AND target_entry.player_id=p_target_id
                  AND target_entry.override_type=source_entry.override_type);
  UPDATE public.player_round_stat_overrides SET player_id=p_target_id WHERE player_id=p_source_id;

  DELETE FROM public.player_round_stats WHERE player_id IN (p_target_id,p_source_id)
    AND round_id=ANY(COALESCE(affected_rounds,ARRAY[]::uuid[]));
  UPDATE public.players SET
    name=COALESCE(NULLIF(target_player.name,''),source_player.name),
    nickname=COALESCE(target_player.nickname,source_player.nickname),
    avatar_url=COALESCE(target_player.avatar_url,source_player.avatar_url),
    profile_bio=COALESCE(target_player.profile_bio,source_player.profile_bio),
    player_profile=COALESCE(target_player.player_profile,source_player.player_profile,'midfield'),
    is_goalkeeper=target_player.is_goalkeeper OR source_player.is_goalkeeper,
    member_category=CASE WHEN target_player.member_category='player' OR source_player.member_category='player' THEN 'player' ELSE 'guest' END,
    is_selectable=true
  WHERE id=p_target_id;
  DELETE FROM public.players WHERE id=p_source_id;

  INSERT INTO public.sports_admin_audit (league_id, action, changed_by, payload)
  VALUES (merge_league_id, 'profiles_merged', auth.uid(),
    jsonb_build_object('target_player_id',p_target_id,'source_player_id',p_source_id,
      'affected_round_ids',COALESCE(affected_rounds,ARRAY[]::uuid[])));
  RETURN COALESCE(affected_rounds,ARRAY[]::uuid[]);
END;
$function$;


CREATE OR REPLACE FUNCTION public.review_league_membership(p_request_id uuid, p_approve boolean)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE request_item public.league_join_requests%ROWTYPE; target_player_id uuid;
BEGIN
  SELECT * INTO request_item FROM public.league_join_requests
  WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND OR request_item.status <> 'pending' THEN
    RAISE EXCEPTION 'Pedido pendente nao encontrado.';
  END IF;
  IF NOT public.is_league_admin(request_item.league_id) THEN
    RAISE EXCEPTION 'Acesso restrito ao ADM desta pelada.';
  END IF;
  IF p_approve THEN
    SELECT profile.player_id INTO target_player_id
    FROM public.account_profiles profile
    JOIN public.players player ON player.id = profile.player_id
    WHERE profile.user_id = request_item.user_id
      ;
    IF target_player_id IS NULL THEN
      RAISE EXCEPTION 'A conta ainda nao possui perfil de jogador disponivel.';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.league_members member
      WHERE member.league_id = request_item.league_id
        AND member.player_id = target_player_id AND member.is_active) THEN
      INSERT INTO public.league_members(
        league_id, player_id, user_id, role, is_active, is_favorite
      ) VALUES (
        request_item.league_id, target_player_id, request_item.user_id,
        'player', true, false
      )
      ON CONFLICT (league_id, player_id) DO UPDATE SET
        user_id = EXCLUDED.user_id, role = 'player', is_active = true,
        is_favorite = false;
    END IF;
  END IF;
  UPDATE public.league_join_requests SET
    status = CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END,
    reviewed_at = now(), reviewed_by = auth.uid()
  WHERE id = p_request_id;
  RETURN true;
END;
$function$;



CREATE OR REPLACE VIEW public.player_season_stats AS
 SELECT prs.player_id,
    r.season_id,
    r.round_type,
    p.name AS player_name,
    p.nickname AS player_nickname,
    p.avatar_url AS player_avatar_url,
    p.player_profile,
    p.is_goalkeeper AS player_is_goalkeeper,
    m.member_category AS player_member_category,
    m.is_selectable AS player_is_selectable,
    count(DISTINCT prs.round_id)::integer AS rounds_count,
    COALESCE(sum(prs.games), 0::bigint)::integer AS games,
    COALESCE(sum(prs.wins), 0::bigint)::integer AS wins,
    COALESCE(sum(prs.draws), 0::bigint)::integer AS draws,
    COALESCE(sum(prs.losses), 0::bigint)::integer AS losses,
    COALESCE(sum(prs.goals), 0::bigint)::integer AS goals,
    COALESCE(sum(prs.assists), 0::bigint)::integer AS assists,
    COALESCE(sum(prs.points), 0::numeric)::numeric(12,2) AS points,
        CASE
            WHEN COALESCE(sum(prs.games), 0::bigint) = 0 THEN 0
            ELSE round((COALESCE(sum(prs.wins), 0::bigint) * 3 + COALESCE(sum(prs.draws), 0::bigint))::numeric / (COALESCE(sum(prs.games), 0::bigint) * 3)::numeric * 100::numeric)::integer
        END AS win_rate,
    COALESCE(sum(prs.goalkeeper_games), 0::bigint)::integer AS goalkeeper_games,
    COALESCE(sum(prs.clean_sheets), 0::bigint)::integer AS clean_sheets,
    COALESCE(sum(prs.goals_conceded), 0::bigint)::integer AS goals_conceded,
    COALESCE(sum(prs.ranking_position_bonus), 0::numeric)::numeric(12,2) AS ranking_position_bonus,
    COALESCE(sum(prs.ranking_points), 0::numeric)::numeric(12,2) AS ranking_points
   FROM player_round_stats prs
     JOIN rounds r ON r.id = prs.round_id
     JOIN players p ON p.id = prs.player_id
     JOIN public.league_members m ON m.player_id=p.id AND m.league_id=r.league_id
  WHERE r.status = 'finished'::text
  GROUP BY prs.player_id, r.season_id, r.round_type, p.name, p.nickname, p.avatar_url, p.player_profile, p.is_goalkeeper, m.member_category, m.is_selectable;

NOTIFY pgrst, 'reload schema';
COMMIT;
