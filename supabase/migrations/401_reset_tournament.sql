CREATE FUNCTION public.reset_tournament(p_league uuid, p_teams jsonb DEFAULT NULL) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE target uuid; old_players uuid[]; new_players uuid[]; team_ids uuid[]; team_roster jsonb; idx bigint;
BEGIN
  IF NOT public.is_league_admin(p_league) OR NOT EXISTS (SELECT 1 FROM public.leagues WHERE id = p_league AND is_tournament_mode) THEN
    RAISE EXCEPTION 'Acesso restrito ao administrador do torneio.';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_league::text, 0));
  SELECT r.id INTO target FROM public.rounds r JOIN public.tournaments t ON t.round_id = r.id
    WHERE r.league_id = p_league FOR UPDATE OF r, t;
  IF target IS NULL THEN RAISE EXCEPTION 'Este torneio ainda não possui jogos ou times.'; END IF;
  IF EXISTS (SELECT 1 FROM public.rounds WHERE id = target AND status = 'finished') THEN
    RAISE EXCEPTION 'A rodada encerrada precisa ser reaberta antes do reset.';
  END IF;
  IF p_teams IS NOT NULL THEN
    SELECT array_agg(id ORDER BY position, id) INTO team_ids FROM public.teams WHERE round_id = target;
    IF jsonb_typeof(p_teams) <> 'array' OR jsonb_array_length(p_teams) <> cardinality(team_ids)
      OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_teams) value WHERE jsonb_typeof(value) <> 'array' OR jsonb_array_length(value) = 0) THEN
      RAISE EXCEPTION 'Sorteio de times inválido.';
    END IF;
    SELECT array_agg(tp.player_id ORDER BY tp.player_id) INTO old_players FROM public.team_players tp
      JOIN public.teams team ON team.id = tp.team_id WHERE team.round_id = target;
    SELECT array_agg(p.value::uuid ORDER BY p.value::uuid) INTO new_players
      FROM jsonb_array_elements(p_teams) AS rosters(roster)
      CROSS JOIN LATERAL jsonb_array_elements_text(rosters.roster) AS p(value);
    IF old_players IS DISTINCT FROM new_players THEN RAISE EXCEPTION 'Os jogadores mudaram. Atualize a página e tente novamente.'; END IF;
  END IF;
  DELETE FROM public.matches WHERE round_id = target;
  DELETE FROM public.player_round_stats WHERE round_id = target;
  UPDATE public.tournaments SET finalists = NULL, draw_order = NULL, final_opened_at = NULL WHERE round_id = target;
  IF p_teams IS NOT NULL THEN
    UPDATE public.teams SET captain_player_id = NULL, fixed_goalkeeper_player_id = NULL WHERE id = ANY(team_ids);
    DELETE FROM public.team_players WHERE team_id = ANY(team_ids);
    FOR team_roster, idx IN SELECT value, ordinality FROM jsonb_array_elements(p_teams) WITH ORDINALITY LOOP
      INSERT INTO public.team_players (team_id, player_id, goalkeeper_order, loan_order)
      SELECT team_ids[idx], player.value::uuid, player.ordinality, player.ordinality
      FROM jsonb_array_elements_text(team_roster) WITH ORDINALITY player(value, ordinality);
    END LOOP;
  END IF;
  RETURN target;
END;
$$;
REVOKE ALL ON FUNCTION public.reset_tournament(uuid,jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reset_tournament(uuid,jsonb) TO authenticated;
NOTIFY pgrst, 'reload schema';
