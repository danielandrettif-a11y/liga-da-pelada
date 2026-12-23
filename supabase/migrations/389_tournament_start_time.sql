ALTER TABLE public.leagues ADD COLUMN tournament_start_time time;

CREATE FUNCTION public.create_tournament_workspace(p_name text, p_guests text[], p_date date, p_location text, p_map_url text, p_start_time time)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE created uuid;
BEGIN
  IF p_start_time IS NULL THEN RAISE EXCEPTION 'Informe o horário do torneio'; END IF;
  created := public.create_tournament_workspace(p_name, p_guests, p_date, p_location, p_map_url);
  UPDATE public.leagues SET tournament_start_time = p_start_time WHERE id = created;
  RETURN created;
END;
$$;
REVOKE ALL ON FUNCTION public.create_tournament_workspace(text,text[],date,text,text,time) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_tournament_workspace(text,text[],date,text,text,time) TO authenticated;
