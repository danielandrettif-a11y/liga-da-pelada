ALTER TABLE public.leagues ADD COLUMN is_tournament_mode boolean NOT NULL DEFAULT false;

CREATE FUNCTION public.create_tournament_workspace(p_name text, p_guests text[])
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE created uuid;
BEGIN
  created := public.create_league_for_user(p_name, 'basic', 'private');
  UPDATE public.leagues SET is_tournament_mode = true WHERE id = created;
  IF cardinality(p_guests) > 0 THEN
    PERFORM public.import_league_guest_roster(created, p_guests);
  END IF;
  RETURN created;
END;
$$;
REVOKE ALL ON FUNCTION public.create_tournament_workspace(text,text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_tournament_workspace(text,text[]) TO authenticated;

CREATE FUNCTION public.require_tournament_workspace()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE target_league uuid;
BEGIN
  SELECT league.id INTO target_league FROM public.leagues league
  JOIN public.rounds round ON round.league_id = league.id
  WHERE round.id = NEW.round_id AND league.is_tournament_mode
  FOR UPDATE OF league;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Crie um torneio a partir dos modos de jogo no lobby.';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.tournaments tournament
    JOIN public.rounds round ON round.id = tournament.round_id
    WHERE round.league_id = target_league
  ) THEN
    RAISE EXCEPTION 'Este torneio já tem uma rodada.';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.require_tournament_workspace() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER require_tournament_workspace BEFORE INSERT ON public.tournaments
FOR EACH ROW EXECUTE FUNCTION public.require_tournament_workspace();

CREATE FUNCTION public.require_tournament_callup_workspace()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NEW.is_tournament AND NOT EXISTS (
    SELECT 1 FROM public.leagues WHERE id = NEW.league_id AND is_tournament_mode
  ) THEN
    RAISE EXCEPTION 'Crie a convocação dentro do modo Torneio.';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.require_tournament_callup_workspace() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER require_tournament_callup_workspace BEFORE INSERT OR UPDATE OF is_tournament ON public.callups
FOR EACH ROW EXECUTE FUNCTION public.require_tournament_callup_workspace();

NOTIFY pgrst, 'reload schema';
