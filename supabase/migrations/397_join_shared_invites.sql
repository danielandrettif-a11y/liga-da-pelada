-- Um link compartilhado autoriza entrada direta apenas no torneio correspondente.
CREATE OR REPLACE FUNCTION public.join_shared_invite(p_token uuid, p_kind text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE target_league uuid; target_player uuid; late_tournament boolean;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Entre na sua conta primeiro.'; END IF;
  IF p_kind = 'league' THEN
    SELECT i.league_id INTO target_league FROM public.league_invites i
      JOIN public.leagues l ON l.id = i.league_id
      WHERE i.token = p_token AND l.is_tournament_mode AND l.is_active AND l.archived_at IS NULL;
  ELSIF p_kind = 'callup' THEN
    SELECT c.league_id INTO target_league FROM public.callups c
      JOIN public.leagues l ON l.id = c.league_id
      WHERE c.invite_token = p_token AND c.status IN ('open', 'locked', 'converted')
        AND l.is_tournament_mode AND l.is_active AND l.archived_at IS NULL;
  ELSE RAISE EXCEPTION 'Tipo de convite invalido.';
  END IF;
  IF target_league IS NULL THEN RAISE EXCEPTION 'Convite invalido ou expirado.'; END IF;
  IF public.is_league_member(target_league) THEN RETURN target_league; END IF;
  PERFORM public.ensure_my_player_account();
  SELECT player_id INTO target_player FROM public.account_profiles WHERE user_id = auth.uid();
  IF target_player IS NULL THEN RAISE EXCEPTION 'Complete seu perfil antes de entrar.'; END IF;
  SELECT l.is_tournament_mode AND EXISTS (
    SELECT 1 FROM public.rounds r JOIN public.tournaments t ON t.round_id = r.id
    JOIN public.matches m ON m.round_id = r.id
    WHERE r.league_id = l.id AND (m.started_at IS NOT NULL OR m.status IN ('live', 'finished'))
  ) INTO late_tournament FROM public.leagues l WHERE l.id = target_league;
  INSERT INTO public.league_members (league_id, player_id, user_id, role, is_active, is_favorite, member_category, is_selectable)
  VALUES (target_league, target_player, auth.uid(), 'player', true, false,
    CASE WHEN late_tournament THEN 'supporter' ELSE 'player' END, NOT late_tournament)
  ON CONFLICT (league_id, player_id) DO UPDATE SET user_id = EXCLUDED.user_id, role = 'player',
    is_active = true, is_favorite = false, member_category = EXCLUDED.member_category, is_selectable = EXCLUDED.is_selectable;
  UPDATE public.league_join_requests SET status = 'approved', reviewed_at = now(), reviewed_by = auth.uid()
    WHERE league_id = target_league AND user_id = auth.uid() AND status = 'pending';
  RETURN target_league;
END; $$;
REVOKE ALL ON FUNCTION public.join_shared_invite(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.join_shared_invite(uuid, text) TO authenticated;
CREATE FUNCTION public.is_tournament_invite(p_token uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.league_invites invite
    JOIN public.leagues league ON league.id = invite.league_id
    WHERE invite.token = p_token AND league.is_tournament_mode AND league.is_active AND league.archived_at IS NULL
  );
$$;
REVOKE ALL ON FUNCTION public.is_tournament_invite(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_tournament_invite(uuid) TO anon, authenticated;

NOTIFY pgrst, 'reload schema';
