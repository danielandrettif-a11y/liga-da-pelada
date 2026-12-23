-- Administrar um novo grupo exige uma conta vinculada, independentemente da categoria em outros grupos.
CREATE FUNCTION public.create_tournament_league(
  p_name text
)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  creator_player_id uuid;
  clean_name text;
  base_slug text;
  candidate_slug text;
  suffix integer := 1;
  new_league_id uuid;
  p_tier constant text := 'basic';
  p_visibility constant text := 'private';
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Entre na sua conta para criar uma pelada.'; END IF;
  clean_name := btrim(regexp_replace(COALESCE(p_name, ''), '[[:space:]]+', ' ', 'g'));
  IF char_length(clean_name) NOT BETWEEN 3 AND 80 THEN
    RAISE EXCEPTION 'O nome da pelada precisa ter de 3 a 80 caracteres.';
  END IF;
  SELECT profile.player_id INTO creator_player_id
  FROM public.account_profiles profile
  JOIN public.players player ON player.id = profile.player_id
  WHERE profile.user_id = auth.uid();
  IF creator_player_id IS NULL THEN
    RAISE EXCEPTION 'Complete seu perfil de jogador antes de criar uma pelada.';
  END IF;

  LOCK TABLE public.leagues IN SHARE ROW EXCLUSIVE MODE;
  base_slug := btrim(regexp_replace(
    translate(lower(clean_name), 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc'),
    '[^a-z0-9]+', '-', 'g'), '-');
  IF base_slug = '' THEN base_slug := 'pelada'; END IF;
  candidate_slug := left(base_slug, 70);
  WHILE EXISTS (SELECT 1 FROM public.leagues WHERE lower(slug) = lower(candidate_slug)) LOOP
    candidate_slug := left(base_slug, greatest(1, 69 - char_length(suffix::text))) || '-' || suffix;
    suffix := suffix + 1;
  END LOOP;

  INSERT INTO public.leagues(name, slug, feature_tier, visibility, full_enabled_at)
  VALUES(clean_name, candidate_slug, p_tier, p_visibility,
    CASE WHEN p_tier = 'complete' THEN now() ELSE NULL END)
  RETURNING id INTO new_league_id;

  INSERT INTO public.seasons(league_id, number, status) VALUES(new_league_id, 1, 'active');
  INSERT INTO public.league_members(
    league_id, player_id, user_id, role, is_active, is_favorite
  ) VALUES(new_league_id, creator_player_id, auth.uid(), 'admin', true, false);

  -- Sessões rápidas nunca emitem convite, pois somente o criador usa o app.
  IF p_tier <> 'quick' THEN
    INSERT INTO public.league_invites(league_id) VALUES(new_league_id);
  END IF;

  INSERT INTO public.ranking_rules(league_id, event_type, points)
  SELECT new_league_id, rules.event_type, rules.points
  FROM (VALUES
    ('goal', 4::numeric), ('assist', 2.5), ('win', 0), ('draw', 0),
    ('loss', 0), ('own_goal', -3), ('goalkeeper_appearance', 1),
    ('goal_conceded', -0.5), ('best_goalkeeper', 6)
  ) rules(event_type, points);

  RETURN new_league_id;
END;
$$;
REVOKE ALL ON FUNCTION public.create_tournament_league(text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.create_tournament_workspace_before_creator(p_name text, p_guests text[])
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE created uuid;
BEGIN
  created := public.create_tournament_league(p_name);
  UPDATE public.leagues SET is_tournament_mode = true WHERE id = created;
  IF cardinality(p_guests) > 0 THEN
    PERFORM public.import_league_guest_roster(created, p_guests);
  END IF;
  RETURN created;
END;
$$;
NOTIFY pgrst, 'reload schema';
