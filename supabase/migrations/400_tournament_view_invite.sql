CREATE TABLE public.tournament_view_invites (
  league_id uuid PRIMARY KEY REFERENCES public.leagues(id) ON DELETE CASCADE,
  token text NOT NULL UNIQUE DEFAULT (replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''))
);
ALTER TABLE public.tournament_view_invites ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.tournament_view_invites FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.get_tournament_view_invite(p_league uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE result text;
BEGIN
  IF NOT public.is_league_admin(p_league) OR NOT EXISTS (SELECT 1 FROM public.leagues WHERE id = p_league AND is_tournament_mode AND is_active) THEN
    RAISE EXCEPTION 'Acesso restrito ao administrador do torneio.';
  END IF;
  INSERT INTO public.tournament_view_invites (league_id) VALUES (p_league)
    ON CONFLICT (league_id) DO UPDATE SET league_id = EXCLUDED.league_id
    RETURNING token INTO result;
  RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION public.get_tournament_view_invite(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_tournament_view_invite(uuid) TO authenticated;

CREATE FUNCTION public.read_tournament_view(p_token text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'name', league.name, 'date', league.tournament_date,
    'location', league.stadium_name, 'roundId', round.id,
    'teams', COALESCE((SELECT jsonb_agg(jsonb_build_object(
      'id', team.id, 'name', team.name, 'color', team.color,
      'players', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'nickname', p.nickname, 'avatar_url', p.avatar_url) ORDER BY p.name)
        FROM public.team_players tp JOIN public.players p ON p.id = tp.player_id WHERE tp.team_id = team.id), '[]'::jsonb)
      ) ORDER BY team.position) FROM public.teams team WHERE team.round_id = round.id), '[]'::jsonb),
    'players', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'nickname', p.nickname, 'avatar_url', p.avatar_url) ORDER BY p.name)
      FROM public.round_players rp JOIN public.players p ON p.id = rp.player_id WHERE rp.round_id = round.id), '[]'::jsonb),
    'matches', COALESCE((SELECT jsonb_agg(jsonb_build_object(
      'id', m.id, 'team_a_id', m.team_a_id, 'team_b_id', m.team_b_id,
      'score_a', m.score_a, 'score_b', m.score_b, 'status', m.status, 'phase', m.tournament_phase,
      'participants', COALESCE((SELECT jsonb_agg(jsonb_build_object('playerId', mp.player_id, 'teamId', mp.team_id))
        FROM public.match_players mp WHERE mp.match_id = m.id AND mp.result_eligible), '[]'::jsonb),
      'events', COALESCE((SELECT jsonb_agg(jsonb_build_object('player_id', e.player_id, 'assist_player_id', e.assist_player_id, 'is_own_goal', e.is_own_goal))
        FROM public.match_events e WHERE e.match_id = m.id AND e.event_type = 'goal'), '[]'::jsonb)
      ) ORDER BY m.match_order, m.created_at) FROM public.matches m WHERE m.round_id = round.id), '[]'::jsonb),
    'drawOrder', tournament.draw_order
  )
  FROM public.tournament_view_invites invite
  JOIN public.leagues league ON league.id = invite.league_id AND league.is_tournament_mode AND league.is_active
  LEFT JOIN public.rounds round ON round.league_id = league.id AND EXISTS (SELECT 1 FROM public.tournaments t WHERE t.round_id = round.id)
  LEFT JOIN public.tournaments tournament ON tournament.round_id = round.id
  WHERE length(p_token) = 64 AND invite.token = p_token
  LIMIT 1;
$$;
REVOKE ALL ON FUNCTION public.read_tournament_view(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.read_tournament_view(text) TO anon, authenticated;
NOTIFY pgrst, 'reload schema';
