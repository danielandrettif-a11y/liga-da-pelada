DO $$
DECLARE league uuid; admin_user uuid; captains uuid[]; captain_users uuid[]; players uuid[]; draft uuid; actual_round uuid; next_actor uuid; visible integer; i int; n int; source uuid:='b0000000-0000-0000-0000-000000000001'; result uuid;
BEGIN
 SELECT ap.user_id INTO admin_user FROM public.account_profiles ap JOIN public.league_members m ON m.user_id=ap.user_id WHERE m.league_id=source AND m.role='admin' AND m.is_active LIMIT 1;
 SELECT array_agg(q.player_id),array_agg(q.user_id) INTO captains,captain_users FROM (SELECT m.player_id,m.user_id FROM public.league_members m JOIN public.players p ON p.id=m.player_id JOIN public.account_profiles a ON a.player_id=p.id AND a.user_id=m.user_id WHERE m.league_id=source AND m.is_active AND m.member_category='player' AND m.is_selectable AND nullif(trim(p.avatar_url),'') IS NOT NULL AND coalesce(m.player_profile,p.player_profile) IN ('defensive','offensive') AND cardinality(coalesce(m.overall_traits,p.overall_traits,'{}')) BETWEEN 1 AND 2 ORDER BY m.player_id LIMIT 6) q;
 IF cardinality(captains)<>6 THEN RAISE EXCEPTION 'Necessários seis perfis completos'; END IF;
 FOR n IN 2..6 LOOP
 captains:=captains[1:n]; captain_users:=captain_users[1:n];
 SELECT array_agg(q.player_id) INTO players FROM (SELECT m.player_id FROM public.league_members m WHERE m.league_id=source AND m.is_active AND m.is_selectable AND m.member_category IN ('player','guest') AND NOT m.player_id=ANY(captains) ORDER BY m.player_id LIMIT n*3) q;
 players:=captains || players;
 PERFORM set_config('request.jwt.claim.sub',admin_user::text,true);
 league:=public.create_tournament_workspace('Teste draft '||gen_random_uuid(),ARRAY[]::text[],current_date,'Campo teste','','19:00'::time);
 INSERT INTO public.league_members(league_id,player_id,user_id,role,is_active,member_category,is_selectable,player_profile,overall_traits) SELECT league,m.player_id,m.user_id,'player',true,m.member_category,m.is_selectable,m.player_profile,m.overall_traits FROM public.league_members m WHERE m.league_id=source AND m.player_id=ANY(players) ON CONFLICT(league_id,player_id) DO UPDATE SET member_category=EXCLUDED.member_category,is_selectable=EXCLUDED.is_selectable,player_profile=EXCLUDED.player_profile,overall_traits=EXCLUDED.overall_traits;
 draft:=public.start_tournament_draft(league,gen_random_uuid(),current_date,'19:00'::time,5,players,captains,NULL);
 PERFORM set_config('request.jwt.claim.sub',gen_random_uuid()::text,true);
 PERFORM set_config('role','authenticated',true);
 SELECT count(*) INTO visible FROM public.tournament_drafts WHERE id=draft;
 IF visible<>0 THEN RAISE EXCEPTION 'Usuário externo conseguiu ler o draft'; END IF;
 BEGIN
  PERFORM public.pick_tournament_draft_player(draft,players[n+1]); RAISE EXCEPTION 'Usuário externo conseguiu escolher';
 EXCEPTION WHEN OTHERS THEN IF SQLERRM='Usuário externo conseguiu escolher' THEN RAISE; END IF; END;
 PERFORM set_config('role','postgres',true);
 PERFORM set_config('request.jwt.claim.sub',captain_users[2]::text,true);
 BEGIN
  PERFORM public.pick_tournament_draft_player(draft,players[3]); RAISE EXCEPTION 'Escolha fora de turno foi aceita';
 EXCEPTION WHEN OTHERS THEN IF SQLERRM='Escolha fora de turno foi aceita' THEN RAISE; END IF; END;
 FOR i IN 0..(n*3-1) LOOP
  next_actor:=captain_users[CASE WHEN (i/n)%2=0 THEN (i%n)+1 ELSE n-(i%n) END];
  PERFORM set_config('request.jwt.claim.sub',next_actor::text,true);
  PERFORM public.pick_tournament_draft_player(draft,players[i+n+1]);
 END LOOP;
 PERFORM set_config('request.jwt.claim.sub',admin_user::text,true);
 result:=public.finish_tournament_draft(draft);
 IF (SELECT count(*) FROM public.teams WHERE round_id=result)<>n OR (SELECT count(*) FROM public.team_players tp JOIN public.teams t ON t.id=tp.team_id WHERE t.round_id=result)<>n*4 THEN RAISE EXCEPTION 'Times não foram formados corretamente'; END IF;
 IF public.finish_tournament_draft(draft)<>result THEN RAISE EXCEPTION 'Confirmação não é idempotente'; END IF;
 -- Recarrega os seis capitães para o próximo caso.
 SELECT array_agg(q.player_id),array_agg(q.user_id) INTO captains,captain_users FROM (SELECT m.player_id,m.user_id FROM public.league_members m JOIN public.players p ON p.id=m.player_id JOIN public.account_profiles a ON a.player_id=p.id AND a.user_id=m.user_id WHERE m.league_id=source AND m.is_active AND m.member_category='player' AND m.is_selectable AND nullif(trim(p.avatar_url),'') IS NOT NULL AND coalesce(m.player_profile,p.player_profile) IN ('defensive','offensive') AND cardinality(coalesce(m.overall_traits,p.overall_traits,'{}')) BETWEEN 1 AND 2 ORDER BY m.player_id LIMIT 6) q;
 END LOOP;
 RAISE NOTICE 'PASS: draft sem estrelas, alternância, permissão, times e idempotência';
END;$$;
