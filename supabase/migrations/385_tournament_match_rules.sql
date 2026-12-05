ALTER TABLE public.leagues DROP CONSTRAINT leagues_goals_to_finish_range;
ALTER TABLE public.leagues ADD CONSTRAINT leagues_goals_to_finish_range
  CHECK (goals_to_finish BETWEEN 1 AND 20 OR (is_tournament_mode AND goals_to_finish = 0));

CREATE FUNCTION public.update_tournament_match_rules(p_league_id uuid, p_duration integer, p_goals integer)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT public.is_league_admin(p_league_id) OR NOT EXISTS (
    SELECT 1 FROM public.leagues WHERE id = p_league_id AND is_tournament_mode
  ) THEN RAISE EXCEPTION 'Acesso restrito ao administrador do torneio.'; END IF;
  IF p_duration IS NULL OR p_duration NOT BETWEEN 1 AND 90 OR p_goals IS NULL OR p_goals NOT BETWEEN 0 AND 20 THEN
    RAISE EXCEPTION 'Escolha duração de 1 a 90 minutos e meta de 0 a 20 gols.';
  END IF;
  UPDATE public.leagues SET match_duration = p_duration, goals_to_finish = p_goals WHERE id = p_league_id;
  UPDATE public.callups SET match_duration = p_duration, goals_to_finish = p_goals
    WHERE league_id = p_league_id AND is_tournament AND status IN ('open','locked','converted');
END;
$$;
REVOKE ALL ON FUNCTION public.update_tournament_match_rules(uuid,integer,integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_tournament_match_rules(uuid,integer,integer) TO authenticated;
NOTIFY pgrst, 'reload schema';
