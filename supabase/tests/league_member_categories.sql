-- Run in a transaction; no fixtures are retained.
SELECT set_config('request.jwt.claim.sub',(SELECT user_id::text FROM public.league_members WHERE role='admin' AND user_id IS NOT NULL LIMIT 1),true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE actor uuid:=auth.uid(); person uuid; a uuid; b uuid; before_category text; ca uuid; cb uuid; changed integer;
BEGIN
 SELECT player_id INTO person FROM public.account_profiles WHERE user_id=actor;
 SELECT member_category INTO before_category FROM public.players WHERE id=person;
 a:=public.create_tournament_workspace('Categoria A '||gen_random_uuid(),ARRAY[]::text[],current_date,'Teste','','19:00'::time);
 b:=public.create_tournament_workspace('Categoria B '||gen_random_uuid(),ARRAY[]::text[],current_date,'Teste','','20:00'::time);
 UPDATE public.league_members SET member_category='player',is_selectable=true WHERE league_id=a AND player_id=person;
 UPDATE public.league_members SET member_category='supporter' WHERE league_id=b AND player_id=person;
 IF public.category_in_group(a,person) IS DISTINCT FROM 'player' OR NOT public.selectable_in_group(a,person) THEN RAISE EXCEPTION 'A must remain playable'; END IF;
 IF public.category_in_group(b,person) IS DISTINCT FROM 'supporter' OR public.selectable_in_group(b,person) THEN RAISE EXCEPTION 'B must remain community'; END IF;
 IF (SELECT member_category FROM public.players WHERE id=person) IS DISTINCT FROM before_category THEN RAISE EXCEPTION 'Shared profile was changed'; END IF;
 ca:=public.create_league_callup(a,current_date,'19:00'::time);
 cb:=public.create_league_callup(b,current_date,'20:00'::time);
 PERFORM public.add_player_to_callup(ca,person,true);
 BEGIN
  PERFORM public.add_player_to_callup(cb,person,true);
  RAISE EXCEPTION 'Community callup accepted';
 EXCEPTION WHEN OTHERS THEN
  IF SQLERRM NOT LIKE '%elenco ativo%' THEN RAISE; END IF;
 END;
 PERFORM public.set_tournament_player_rating(a,person,3::smallint);
 BEGIN
   PERFORM public.set_tournament_player_rating(b,person,3::smallint);
   RAISE EXCEPTION 'Community rating accepted';
 EXCEPTION WHEN OTHERS THEN
   IF SQLERRM='Community rating accepted' THEN RAISE; END IF;
 END;
 UPDATE public.league_members SET member_category='player' WHERE league_id=b AND player_id=person;
 IF NOT public.selectable_in_group(b,person) OR public.category_in_group(b,person)<>'player' OR public.category_in_group(a,person)<>'player' THEN RAISE EXCEPTION 'Restore failed'; END IF;
 PERFORM set_config('request.jwt.claim.sub',gen_random_uuid()::text,true);
 UPDATE public.league_members SET member_category='supporter' WHERE league_id=a AND player_id=person;
 GET DIAGNOSTICS changed=ROW_COUNT;
 IF changed<>0 THEN RAISE EXCEPTION 'Unauthorized category update'; END IF;
 PERFORM set_config('request.jwt.claim.sub',actor::text,true);
 RAISE NOTICE 'PASS: categories, availability, restoration, rating guard and global identity isolation';
END;$$;
RESET ROLE;
