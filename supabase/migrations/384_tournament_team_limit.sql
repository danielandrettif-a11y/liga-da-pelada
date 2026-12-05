CREATE OR REPLACE FUNCTION public.enforce_round_team_limit()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  configured_limit integer;
  current_size integer;
BEGIN
  PERFORM 1 FROM public.rounds WHERE id = NEW.round_id FOR UPDATE;

  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM public.tournaments tournament WHERE tournament.round_id = round_item.id
  ) THEN COALESCE(round_item.target_teams_per_round, league.teams_per_round)
  ELSE league.teams_per_round END
  INTO configured_limit
  FROM public.rounds round_item
  JOIN public.leagues league ON league.id = round_item.league_id
  WHERE round_item.id = NEW.round_id;

  IF configured_limit IS NULL THEN
    RAISE EXCEPTION 'Nao foi possivel identificar o limite de times desta rodada.';
  END IF;

  SELECT count(*) INTO current_size
  FROM public.teams team
  WHERE team.round_id = NEW.round_id
    AND (TG_OP = 'INSERT' OR team.id <> NEW.id);

  IF current_size >= configured_limit THEN
    RAISE EXCEPTION 'Esta rodada ja atingiu o limite de % times.', configured_limit;
  END IF;

  RETURN NEW;
END;
$$;
