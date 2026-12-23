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
CREATE TRIGGER initialize_member_category
BEFORE INSERT OR UPDATE OF member_category, is_selectable ON public.league_members
FOR EACH ROW EXECUTE FUNCTION public.initialize_member_category();

-- The official app still treats category on ordinary leagues as shared profile data.
-- Keep its writers and rollback build compatible, while tournament memberships stay independent.
CREATE FUNCTION public.sync_ordinary_league_player_category() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE public.league_members membership
  SET member_category = NEW.member_category, is_selectable = NEW.is_selectable
  FROM public.leagues league
  WHERE league.id = membership.league_id AND NOT league.is_tournament_mode
    AND membership.player_id = NEW.id;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.sync_ordinary_league_player_category() FROM PUBLIC;
CREATE TRIGGER sync_ordinary_league_player_category
AFTER UPDATE OF member_category, is_selectable ON public.players
FOR EACH ROW WHEN (OLD.member_category IS DISTINCT FROM NEW.member_category OR OLD.is_selectable IS DISTINCT FROM NEW.is_selectable)
EXECUTE FUNCTION public.sync_ordinary_league_player_category();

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
COMMIT;
