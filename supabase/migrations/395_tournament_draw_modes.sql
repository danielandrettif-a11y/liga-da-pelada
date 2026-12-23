BEGIN;
CREATE FUNCTION public.create_tournament_round_with_mode(p_league uuid, p_date date, p_start time without time zone, p_team_size integer, p_teams jsonb, p_callup uuid, p_request uuid, p_mode text)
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
    SELECT count(DISTINCT lm.player_id) FROM public.league_members lm
    WHERE lm.league_id = p_league AND lm.player_id = ANY(players) AND lm.is_active
      AND lm.is_selectable AND lm.member_category IN ('player','guest')
  ) THEN RAISE EXCEPTION 'Confira os jogadores selecionados.'; END IF;

  IF p_mode IS NULL OR p_mode NOT IN ('balanced','random','manual','draft') THEN RAISE EXCEPTION 'Modo de sorteio inválido.'; END IF;
  IF p_mode='balanced' AND EXISTS (SELECT 1 FROM unnest(players) p WHERE NOT EXISTS (SELECT 1 FROM public.tournament_player_ratings rating WHERE rating.league_id=p_league AND rating.player_id=p)) THEN RAISE EXCEPTION 'Avalie todos os jogadores para o sorteio equilibrado.'; END IF;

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
REVOKE ALL ON FUNCTION public.create_tournament_round_with_mode(uuid,date,time,integer,jsonb,uuid,uuid,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_tournament_round_with_mode(uuid,date,time,integer,jsonb,uuid,uuid,text) TO authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
