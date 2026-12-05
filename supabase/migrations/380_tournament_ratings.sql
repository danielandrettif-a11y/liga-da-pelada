BEGIN;

CREATE TABLE public.tournament_player_ratings (
  league_id uuid NOT NULL REFERENCES public.leagues(id) ON DELETE CASCADE,
  player_id uuid NOT NULL REFERENCES public.players(id) ON DELETE CASCADE,
  stars smallint NOT NULL CHECK (stars BETWEEN 1 AND 5),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (league_id, player_id)
);

ALTER TABLE public.tournament_player_ratings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.tournament_player_ratings FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.get_tournament_player_ratings(p_league_id uuid)
RETURNS TABLE(player_id uuid, stars smallint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT public.is_league_admin(p_league_id) THEN
    RAISE EXCEPTION 'Acesso restrito ao ADM desta pelada.';
  END IF;
  RETURN QUERY SELECT rating.player_id, rating.stars
    FROM public.tournament_player_ratings rating
    JOIN public.league_members member ON member.league_id = rating.league_id
      AND member.player_id = rating.player_id AND member.is_active
    WHERE rating.league_id = p_league_id;
END;
$$;

CREATE FUNCTION public.set_tournament_player_rating(p_league_id uuid, p_player_id uuid, p_stars smallint)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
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
      AND member.is_active AND player.is_selectable
      AND player.member_category IN ('player', 'guest')
  ) THEN
    RAISE EXCEPTION 'Jogador indisponível nesta pelada.';
  END IF;
  INSERT INTO public.tournament_player_ratings (league_id, player_id, stars)
  VALUES (p_league_id, p_player_id, p_stars)
  ON CONFLICT (league_id, player_id) DO UPDATE SET stars = EXCLUDED.stars, updated_at = now();
END;
$$;

REVOKE ALL ON FUNCTION public.get_tournament_player_ratings(uuid),
  public.set_tournament_player_rating(uuid, uuid, smallint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_tournament_player_ratings(uuid),
  public.set_tournament_player_rating(uuid, uuid, smallint) TO authenticated;

COMMIT;
NOTIFY pgrst, 'reload schema';
