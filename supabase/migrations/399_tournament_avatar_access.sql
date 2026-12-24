-- Administradores do torneio podem gerenciar fotos dos jogadores vinculados.
CREATE POLICY tournament_admin_avatar_insert ON storage.objects FOR INSERT TO authenticated
WITH CHECK (bucket_id = 'player-avatars' AND EXISTS (
  SELECT 1 FROM public.league_members member JOIN public.leagues league ON league.id = member.league_id
  WHERE member.player_id::text = (storage.foldername(objects.name))[1]
    AND member.is_active AND league.is_tournament_mode AND public.is_league_admin(league.id)
));
CREATE POLICY tournament_admin_avatar_update ON storage.objects FOR UPDATE TO authenticated
USING (bucket_id = 'player-avatars' AND EXISTS (
  SELECT 1 FROM public.league_members member JOIN public.leagues league ON league.id = member.league_id
  WHERE member.player_id::text = (storage.foldername(objects.name))[1]
    AND member.is_active AND league.is_tournament_mode AND public.is_league_admin(league.id)
)) WITH CHECK (bucket_id = 'player-avatars' AND EXISTS (
  SELECT 1 FROM public.league_members member JOIN public.leagues league ON league.id = member.league_id
  WHERE member.player_id::text = (storage.foldername(objects.name))[1]
    AND member.is_active AND league.is_tournament_mode AND public.is_league_admin(league.id)
));
CREATE POLICY tournament_admin_avatar_delete ON storage.objects FOR DELETE TO authenticated
USING (bucket_id = 'player-avatars' AND EXISTS (
  SELECT 1 FROM public.league_members member JOIN public.leagues league ON league.id = member.league_id
  WHERE member.player_id::text = (storage.foldername(objects.name))[1]
    AND member.is_active AND league.is_tournament_mode AND public.is_league_admin(league.id)
));
NOTIFY pgrst, 'reload schema';
