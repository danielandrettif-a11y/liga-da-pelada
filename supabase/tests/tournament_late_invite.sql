DO $$
DECLARE lid uuid; invite uuid; actor uuid; pid uuid; inserted_id uuid; cat text; selectable boolean;
BEGIN
 SELECT l.id, i.token INTO lid,invite FROM public.leagues l JOIN public.league_invites i ON i.league_id=l.id JOIN public.rounds r ON r.league_id=l.id JOIN public.tournaments t ON t.round_id=r.id JOIN public.matches m ON m.round_id=r.id WHERE l.is_tournament_mode AND (m.started_at IS NOT NULL OR m.status IN ('live','finished')) LIMIT 1;
 IF lid IS NULL THEN RAISE EXCEPTION 'Teste requer torneio iniciado'; END IF;
 SELECT ap.user_id,ap.player_id INTO actor,pid FROM public.account_profiles ap WHERE ap.player_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.league_members lm WHERE lm.league_id=lid AND lm.player_id=ap.player_id) LIMIT 1;
 IF actor IS NULL THEN RAISE EXCEPTION 'Teste requer conta fora do torneio'; END IF;
 PERFORM set_config('request.jwt.claim.sub',actor::text,true);
 PERFORM set_config('role','authenticated',true);
 inserted_id:=public.request_league_membership(invite);
 SELECT member_category,is_selectable INTO cat,selectable FROM public.league_members WHERE league_id=lid AND player_id=pid AND is_active;
 IF inserted_id<>lid OR cat IS DISTINCT FROM 'supporter' OR selectable IS DISTINCT FROM false THEN RAISE EXCEPTION 'Entrada tardia não criou torcedor'; END IF;
 PERFORM public.request_league_membership(invite);
 IF (SELECT count(*) FROM public.league_members WHERE league_id=lid AND player_id=pid)<>1 THEN RAISE EXCEPTION 'Entrada duplicada'; END IF;
 PERFORM set_config('role','postgres',true);
 RAISE NOTICE 'PASS: convite tardio e reentrada';
END;$$;
