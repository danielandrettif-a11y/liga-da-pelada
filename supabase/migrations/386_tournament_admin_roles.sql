ALTER TABLE public.leagues ADD COLUMN tournament_creator_user_id uuid REFERENCES auth.users(id) ON DELETE RESTRICT;

UPDATE public.leagues league SET tournament_creator_user_id = owner.user_id
FROM (
  SELECT league_id, min(user_id::text)::uuid AS user_id
  FROM public.league_members WHERE is_active AND role = 'admin' AND user_id IS NOT NULL
  GROUP BY league_id HAVING count(*) = 1
) owner
WHERE league.id = owner.league_id AND league.is_tournament_mode;

ALTER FUNCTION public.create_tournament_workspace(text, text[]) RENAME TO create_tournament_workspace_before_creator;
REVOKE ALL ON FUNCTION public.create_tournament_workspace_before_creator(text,text[]) FROM PUBLIC, anon, authenticated;
CREATE FUNCTION public.create_tournament_workspace(p_name text, p_guests text[])
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE created uuid;
BEGIN
  created := public.create_tournament_workspace_before_creator(p_name, p_guests);
  UPDATE public.leagues SET tournament_creator_user_id = auth.uid() WHERE id = created;
  RETURN created;
END;
$$;
REVOKE ALL ON FUNCTION public.create_tournament_workspace(text,text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_tournament_workspace(text,text[]) TO authenticated;

CREATE FUNCTION public.manage_tournament_admin(p_league_id uuid, p_user_id uuid, p_make_admin boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE active_admins integer; creator_id uuid;
BEGIN
  IF NOT public.is_league_admin(p_league_id) OR NOT EXISTS (
    SELECT 1 FROM public.leagues WHERE id = p_league_id AND is_tournament_mode
  ) THEN RAISE EXCEPTION 'Acesso restrito ao administrador do torneio.'; END IF;
  SELECT tournament_creator_user_id INTO creator_id FROM public.leagues WHERE id = p_league_id FOR UPDATE;
  IF NOT EXISTS (SELECT 1 FROM public.league_members WHERE league_id = p_league_id AND user_id = p_user_id AND is_active) THEN
    RAISE EXCEPTION 'Esta conta ainda não participa do torneio.';
  END IF;
  IF NOT p_make_admin THEN
    IF creator_id IS NULL THEN RAISE EXCEPTION 'Não foi possível identificar o criador deste torneio para remover administradores.'; END IF;
    IF creator_id = p_user_id THEN RAISE EXCEPTION 'O acesso do criador do torneio não pode ser removido.'; END IF;
    SELECT count(*) INTO active_admins FROM public.league_members WHERE league_id = p_league_id AND is_active AND role = 'admin';
    IF active_admins <= 1 AND EXISTS (SELECT 1 FROM public.league_members WHERE league_id = p_league_id AND user_id = p_user_id AND is_active AND role = 'admin') THEN
      RAISE EXCEPTION 'O torneio precisa manter pelo menos um administrador.';
    END IF;
  END IF;
  UPDATE public.league_members SET role = CASE WHEN p_make_admin THEN 'admin' ELSE 'player' END
    WHERE league_id = p_league_id AND user_id = p_user_id AND is_active;
END;
$$;
REVOKE ALL ON FUNCTION public.manage_tournament_admin(uuid,uuid,boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.manage_tournament_admin(uuid,uuid,boolean) TO authenticated;
NOTIFY pgrst, 'reload schema';
