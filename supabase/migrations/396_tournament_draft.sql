BEGIN;
CREATE TABLE public.tournament_drafts (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), league_id uuid NOT NULL UNIQUE REFERENCES public.leagues(id) ON DELETE CASCADE,
 request_id uuid NOT NULL UNIQUE, event_date date NOT NULL, start_time time NOT NULL, team_size integer NOT NULL CHECK(team_size BETWEEN 5 AND 10),
 callup_id uuid REFERENCES public.callups(id), player_ids uuid[] NOT NULL, captain_ids uuid[] NOT NULL, picks uuid[] NOT NULL DEFAULT '{}', status text NOT NULL DEFAULT 'active' CHECK(status IN ('active','completed','confirmed')),
 round_id uuid REFERENCES public.rounds(id), created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.tournament_drafts ENABLE ROW LEVEL SECURITY;
CREATE POLICY tournament_draft_read ON public.tournament_drafts FOR SELECT TO authenticated USING (public.is_league_member(league_id));
GRANT SELECT ON public.tournament_drafts TO authenticated;
CREATE FUNCTION public.start_tournament_draft(p_league uuid,p_request uuid,p_date date,p_start time,p_team_size integer,p_players uuid[],p_captains uuid[],p_callup uuid) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE existing uuid; total integer:=cardinality(p_players); n integer:=cardinality(p_captains); result uuid;
BEGIN
 IF NOT public.is_league_admin(p_league) OR NOT EXISTS (SELECT 1 FROM public.leagues WHERE id=p_league AND is_tournament_mode) THEN RAISE EXCEPTION 'Acesso restrito ao administrador do torneio.'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_league::text,0));
 SELECT id INTO existing FROM public.tournament_drafts WHERE league_id=p_league;
 IF EXISTS(SELECT 1 FROM public.tournaments t JOIN public.rounds r ON r.id=t.round_id WHERE r.league_id=p_league) THEN RAISE EXCEPTION 'Este torneio já possui times.'; END IF;
 IF existing IS NOT NULL THEN
   IF EXISTS(SELECT 1 FROM public.tournament_drafts WHERE id=existing AND request_id=p_request) THEN RETURN existing; END IF;
   RAISE EXCEPTION 'Este torneio já possui um draft em andamento.';
 END IF;
 IF p_date IS NULL OR p_start IS NULL OR p_request IS NULL OR p_team_size IS NULL OR p_players IS NULL OR p_captains IS NULL OR n NOT BETWEEN 2 AND 6 OR p_team_size NOT BETWEEN 5 AND 10 OR total NOT BETWEEN n*(p_team_size-1) AND n*p_team_size
  OR (SELECT count(DISTINCT x) FROM unnest(p_players) x)<>total OR (SELECT count(DISTINCT x) FROM unnest(p_captains) x)<>n OR EXISTS(SELECT 1 FROM unnest(p_captains) x WHERE NOT x=ANY(p_players)) THEN RAISE EXCEPTION 'Formato, jogadores ou capitães inválidos.'; END IF;
 IF p_callup IS NOT NULL AND (NOT EXISTS (SELECT 1 FROM public.callups c WHERE c.id=p_callup AND c.league_id=p_league AND c.status IN ('open','locked','converted')) OR EXISTS (SELECT 1 FROM unnest(p_players) x WHERE NOT EXISTS (SELECT 1 FROM public.callup_entries ce WHERE ce.callup_id=p_callup AND ce.player_id=x AND ce.status='confirmed'))) THEN RAISE EXCEPTION 'A convocação não contém todos os jogadores selecionados.'; END IF;
 IF (SELECT count(*) FROM public.league_members m WHERE m.league_id=p_league AND m.is_active AND m.player_id=ANY(p_players) AND m.is_selectable AND m.member_category IN ('player','guest'))<>total THEN RAISE EXCEPTION 'Há jogadores indisponíveis neste torneio.'; END IF;
 IF (SELECT count(*) FROM public.league_members m JOIN public.players p ON p.id=m.player_id JOIN public.account_profiles a ON a.player_id=p.id AND a.user_id=m.user_id WHERE m.league_id=p_league AND m.is_active AND m.player_id=ANY(p_captains) AND m.member_category='player' AND m.is_selectable AND length(trim(p.name))>0 AND nullif(trim(p.avatar_url),'') IS NOT NULL AND coalesce(m.player_profile,p.player_profile) IN ('defensive','offensive') AND cardinality(coalesce(m.overall_traits,p.overall_traits,'{}')) BETWEEN 1 AND 2)<>n THEN RAISE EXCEPTION 'Cada capitão precisa ter conta e perfil completo.'; END IF;
 INSERT INTO public.tournament_drafts(league_id,request_id,event_date,start_time,team_size,callup_id,player_ids,captain_ids) VALUES(p_league,p_request,p_date,p_start,p_team_size,p_callup,p_players,p_captains) RETURNING id INTO result;
 RETURN result;
END;$$;
CREATE FUNCTION public.guard_tournament_draft_round() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM public.rounds r JOIN public.tournament_drafts d ON d.league_id=r.league_id WHERE r.id=NEW.round_id AND d.status IN ('active','completed') AND (d.status<>'completed' OR (d.request_id<>NEW.round_id AND NOT EXISTS (SELECT 1 FROM public.callups c WHERE c.id=d.callup_id AND c.round_id=NEW.round_id)))) THEN RAISE EXCEPTION 'Conclua o draft antes de criar os times.'; END IF;
 RETURN NEW;
END;$$;
CREATE TRIGGER guard_tournament_draft_round BEFORE INSERT ON public.tournaments FOR EACH ROW EXECUTE FUNCTION public.guard_tournament_draft_round();
CREATE FUNCTION public.pick_tournament_draft_player(p_draft uuid,p_player uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE d public.tournament_drafts%ROWTYPE; actor uuid; n integer; pos integer; cycle integer; slot integer;
BEGIN
 SELECT * INTO STRICT d FROM public.tournament_drafts WHERE id=p_draft FOR UPDATE;
 IF d.status<>'active' THEN RAISE EXCEPTION 'O draft não está em andamento.'; END IF;
 SELECT player_id INTO actor FROM public.account_profiles WHERE user_id=auth.uid();
 n:=cardinality(d.captain_ids); pos:=cardinality(d.picks); cycle:=pos / n;
 slot:=CASE WHEN cycle % 2=0 THEN (pos % n)+1 ELSE n-(pos % n) END;
 IF actor IS NULL OR actor<>d.captain_ids[slot] OR NOT public.is_league_member(d.league_id) THEN RAISE EXCEPTION 'Aguarde sua vez de escolher.'; END IF;
 IF p_player IS NULL OR NOT p_player=ANY(d.player_ids) OR p_player=ANY(d.captain_ids) OR p_player=ANY(d.picks) THEN RAISE EXCEPTION 'Jogador indisponível para escolha.'; END IF;
 UPDATE public.tournament_drafts SET picks=array_append(picks,p_player),status=CASE WHEN cardinality(picks)+1=cardinality(player_ids)-n THEN 'completed' ELSE 'active' END WHERE id=p_draft;
END;$$;
CREATE FUNCTION public.cancel_tournament_draft(p_draft uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE d public.tournament_drafts%ROWTYPE;
BEGIN
 SELECT * INTO STRICT d FROM public.tournament_drafts WHERE id=p_draft FOR UPDATE;
 IF NOT public.is_league_admin(d.league_id) THEN RAISE EXCEPTION 'Somente o ADM pode cancelar o draft.'; END IF;
 IF d.status='confirmed' THEN RAISE EXCEPTION 'Os times já foram confirmados.'; END IF;
 DELETE FROM public.tournament_drafts WHERE id=p_draft;
END;$$;
CREATE FUNCTION public.finish_tournament_draft(p_draft uuid) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE d public.tournament_drafts%ROWTYPE; n integer; i integer; slot integer; teams jsonb:='[]'; team jsonb; result uuid;
BEGIN
 SELECT * INTO STRICT d FROM public.tournament_drafts WHERE id=p_draft FOR UPDATE;
 IF NOT public.is_league_admin(d.league_id) THEN RAISE EXCEPTION 'Somente o ADM pode confirmar o draft.'; END IF;
 IF d.status='confirmed' THEN RETURN d.round_id; END IF;
 IF d.status<>'completed' OR cardinality(d.picks)<>cardinality(d.player_ids)-cardinality(d.captain_ids) THEN RAISE EXCEPTION 'Conclua todas as escolhas.'; END IF;
 n:=cardinality(d.captain_ids);
 FOR slot IN 1..n LOOP
  team:=jsonb_build_array(d.captain_ids[slot]);
  FOR i IN 1..cardinality(d.picks) LOOP
   IF (CASE WHEN ((i-1)/n)%2=0 THEN ((i-1)%n)+1 ELSE n-((i-1)%n) END)=slot THEN team:=team || jsonb_build_array(d.picks[i]); END IF;
  END LOOP;
  teams:=teams || jsonb_build_array(team);
 END LOOP;
 result:=public.create_tournament_round_with_mode(d.league_id,d.event_date,d.start_time,d.team_size,teams,d.callup_id,d.request_id,'draft');
 UPDATE public.teams SET captain_player_id=d.captain_ids[position] WHERE round_id=result AND position BETWEEN 1 AND n;
 UPDATE public.tournament_drafts SET status='confirmed',round_id=result WHERE id=p_draft;
 RETURN result;
END;$$;
REVOKE ALL ON FUNCTION public.start_tournament_draft(uuid,uuid,date,time,integer,uuid[],uuid[],uuid), public.pick_tournament_draft_player(uuid,uuid), public.finish_tournament_draft(uuid), public.cancel_tournament_draft(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.start_tournament_draft(uuid,uuid,date,time,integer,uuid[],uuid[],uuid), public.pick_tournament_draft_player(uuid,uuid), public.finish_tournament_draft(uuid), public.cancel_tournament_draft(uuid) TO authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
