ALTER TABLE public.leagues ADD COLUMN tournament_date date;

CREATE FUNCTION public.create_tournament_workspace(p_name text, p_guests text[], p_date date, p_location text, p_map_url text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE created uuid;
BEGIN
  IF p_date IS NULL OR length(trim(coalesce(p_location,''))) NOT BETWEEN 2 AND 240
    OR length(coalesce(p_map_url,'')) > 1000 OR (coalesce(p_map_url,'') <> '' AND p_map_url !~* '^https?://')
  THEN RAISE EXCEPTION 'Informe a data e o local do torneio.'; END IF;
  created := public.create_tournament_workspace(p_name, p_guests);
  UPDATE public.leagues SET tournament_date=p_date, stadium_name=trim(p_location), stadium_map_url=nullif(trim(p_map_url),'')
    WHERE id=created;
  RETURN created;
END;
$$;
REVOKE ALL ON FUNCTION public.create_tournament_workspace(text,text[],date,text,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_tournament_workspace(text,text[],date,text,text) TO authenticated;
NOTIFY pgrst, 'reload schema';
