DO $$
DECLARE source uuid:='b0000000-0000-0000-0000-000000000001'; actor uuid; league uuid; ids uuid[]; teams jsonb; result uuid; mode text;
BEGIN
 SELECT user_id INTO actor FROM public.league_members WHERE league_id=source AND role='admin' AND user_id IS NOT NULL AND is_active LIMIT 1;
 SELECT array_agg(q.player_id) INTO ids FROM (SELECT player_id FROM public.league_members WHERE league_id=source AND is_active AND is_selectable AND member_category IN ('player','guest') LIMIT 8) q;
 IF actor IS NULL OR cardinality(ids)<>8 THEN RAISE EXCEPTION 'Fixtures insuficientes'; END IF;
 PERFORM set_config('request.jwt.claim.sub',actor::text,true);
 FOREACH mode IN ARRAY ARRAY['random','manual','balanced'] LOOP
  league:=public.create_tournament_workspace('Teste modo '||gen_random_uuid(),ARRAY[]::text[],current_date,'Campo','','19:00'::time);
  INSERT INTO public.league_members(league_id,player_id,user_id,role,is_active,member_category,is_selectable,player_profile,overall_traits) SELECT league,m.player_id,m.user_id,'player',true,m.member_category,m.is_selectable,m.player_profile,m.overall_traits FROM public.league_members m WHERE m.league_id=source AND m.player_id=ANY(ids) ON CONFLICT(league_id,player_id) DO UPDATE SET member_category=EXCLUDED.member_category,is_selectable=EXCLUDED.is_selectable;
  teams:=jsonb_build_array(to_jsonb(ids[1:4]),to_jsonb(ids[5:8]));
  IF mode='balanced' THEN
   BEGIN
    PERFORM public.create_tournament_round_with_mode(league,current_date,'19:00'::time,5,teams,NULL,gen_random_uuid(),mode);
    RAISE EXCEPTION 'Equilibrado sem estrelas foi aceito';
   EXCEPTION WHEN OTHERS THEN IF SQLERRM NOT LIKE '%Avalie todos%' THEN RAISE; END IF; END;
  ELSE
   result:=public.create_tournament_round_with_mode(league,current_date,'19:00'::time,5,teams,NULL,gen_random_uuid(),mode);
   IF (SELECT count(*) FROM public.team_players tp JOIN public.teams t ON t.id=tp.team_id WHERE t.round_id=result)<>8 THEN RAISE EXCEPTION 'Distribuição incompleta'; END IF;
  END IF;
 END LOOP;
 RAISE NOTICE 'PASS: aleatório e manual sem estrelas; equilibrado exige estrelas';
END;$$;
