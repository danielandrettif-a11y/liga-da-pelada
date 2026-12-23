BEGIN;
CREATE FUNCTION public.tournament_late_join_spectator() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF (TG_OP='INSERT' OR (TG_OP='UPDATE' AND NOT OLD.is_active AND NEW.is_active))
   AND EXISTS (SELECT 1 FROM public.account_profiles a WHERE a.player_id=NEW.player_id)
   AND EXISTS (SELECT 1 FROM public.leagues l JOIN public.rounds r ON r.league_id=l.id JOIN public.tournaments t ON t.round_id=r.id JOIN public.matches m ON m.round_id=r.id WHERE l.id=NEW.league_id AND l.is_tournament_mode AND (m.started_at IS NOT NULL OR m.status IN ('live','finished'))) THEN
   NEW.member_category:='supporter'; NEW.is_selectable:=false;
 END IF;
 RETURN NEW;
END;$$;
CREATE TRIGGER zz_tournament_late_join_spectator BEFORE INSERT OR UPDATE OF is_active ON public.league_members FOR EACH ROW EXECUTE FUNCTION public.tournament_late_join_spectator();
CREATE OR REPLACE FUNCTION public.request_league_membership(p_invite_token uuid) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE target_league uuid; target_player uuid; late_tournament boolean;
BEGIN
 IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Entre na sua conta para pedir acesso.'; END IF;
 SELECT league.id, league.is_tournament_mode AND EXISTS (SELECT 1 FROM public.rounds r JOIN public.tournaments t ON t.round_id=r.id JOIN public.matches m ON m.round_id=r.id WHERE r.league_id=league.id AND (m.started_at IS NOT NULL OR m.status IN ('live','finished'))) INTO target_league,late_tournament FROM public.league_invites invite JOIN public.leagues league ON league.id=invite.league_id WHERE invite.token=p_invite_token AND league.is_active;
 IF target_league IS NULL THEN RAISE EXCEPTION 'Convite invalido ou expirado.'; END IF;
 IF public.is_league_member(target_league) THEN RETURN target_league; END IF;
 IF late_tournament THEN
   SELECT player_id INTO target_player FROM public.account_profiles WHERE user_id=auth.uid();
   IF target_player IS NULL THEN RAISE EXCEPTION 'Complete seu perfil antes de entrar.'; END IF;
   INSERT INTO public.league_members(league_id,player_id,user_id,role,is_active,is_favorite,member_category,is_selectable) VALUES(target_league,target_player,auth.uid(),'player',true,false,'supporter',false)
   ON CONFLICT (league_id,player_id) DO UPDATE SET user_id=EXCLUDED.user_id,role='player',is_active=true,is_favorite=false,member_category='supporter',is_selectable=false;
 ELSE
   INSERT INTO public.league_join_requests (league_id,user_id,status,requested_at,reviewed_at,reviewed_by) VALUES(target_league,auth.uid(),'pending',now(),NULL,NULL) ON CONFLICT (league_id,user_id) DO UPDATE SET status='pending',requested_at=now(),reviewed_at=NULL,reviewed_by=NULL;
 END IF;
 RETURN target_league;
END;$$;
CREATE OR REPLACE FUNCTION public.open_tournament_final(p_round uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE target public.tournaments%ROWTYPE; finalist_ids uuid[]; lottery uuid[];
BEGIN
 IF NOT EXISTS (SELECT 1 FROM public.rounds r WHERE r.id=p_round AND public.is_league_admin(r.league_id)) THEN RAISE EXCEPTION 'Acesso restrito ao ADM.'; END IF;
 SELECT * INTO STRICT target FROM public.tournaments WHERE round_id=p_round FOR UPDATE;
 IF target.finalists IS NOT NULL THEN RETURN; END IF;
 IF NOT public.tournament_classification_complete(p_round) OR EXISTS (SELECT 1 FROM public.matches WHERE round_id=p_round AND status<>'finished') THEN RAISE EXCEPTION 'Conclua as partidas abertas e o turno obrigatório.'; END IF;
 WITH results AS (
 SELECT team_a_id team_id,team_b_id opponent,score_a goals,score_b conceded FROM public.matches WHERE round_id=p_round AND tournament_phase='classification' AND status='finished'
 UNION ALL SELECT team_b_id,team_a_id,score_b,score_a FROM public.matches WHERE round_id=p_round AND tournament_phase='classification' AND status='finished'
 ), totals AS (
 SELECT team_id,sum(CASE WHEN goals>conceded THEN 3 WHEN goals=conceded THEN 1 ELSE 0 END) points,count(*) FILTER (WHERE goals>conceded) wins,sum(goals-conceded) balance,sum(goals) scored,sum(conceded) conceded,random() lot FROM results GROUP BY team_id
 ), scored AS (
 SELECT a.*,coalesce((SELECT sum(CASE WHEN x.goals>x.conceded THEN 3 WHEN x.goals=x.conceded THEN 1 ELSE 0 END) FROM results x JOIN totals b ON b.team_id=x.opponent WHERE x.team_id=a.team_id AND b.points=a.points AND b.balance=a.balance),0) direct FROM totals a
 ) SELECT (array_agg(team_id ORDER BY points DESC,balance DESC,direct DESC,wins DESC,scored DESC,conceded ASC,lot))[1:2],array_agg(team_id ORDER BY lot) INTO finalist_ids,lottery FROM scored;
 UPDATE public.tournaments SET finalists=finalist_ids,draw_order=lottery,final_opened_at=now() WHERE round_id=p_round;
END;$$;

CREATE OR REPLACE FUNCTION public.link_tournament_guest(p_league_id uuid, p_guest_id uuid, p_player_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE tournament_round uuid;
BEGIN
  IF NOT public.is_league_admin(p_league_id) OR NOT EXISTS (
    SELECT 1 FROM public.leagues WHERE id = p_league_id AND is_tournament_mode
  ) THEN RAISE EXCEPTION 'Acesso restrito ao administrador do torneio.'; END IF;
  IF p_guest_id IS NULL OR p_player_id IS NULL OR p_guest_id = p_player_id THEN
    RAISE EXCEPTION 'Escolha dois perfis diferentes.';
  END IF;
  PERFORM 1 FROM public.leagues WHERE id = p_league_id FOR UPDATE;
  PERFORM 1 FROM public.players WHERE id IN (p_guest_id,p_player_id) ORDER BY id FOR UPDATE;
  IF NOT EXISTS (SELECT 1 FROM public.league_members m JOIN public.players p ON p.id=m.player_id
    WHERE m.league_id=p_league_id AND m.player_id=p_guest_id AND m.is_active
      AND m.member_category='guest' AND m.is_selectable AND m.user_id IS NULL)
    OR EXISTS (SELECT 1 FROM public.account_profiles WHERE player_id=p_guest_id)
    OR NOT EXISTS (SELECT 1 FROM public.league_members m JOIN public.account_profiles a ON a.user_id=m.user_id AND a.player_id=m.player_id
      WHERE m.league_id=p_league_id AND m.player_id=p_player_id AND m.is_active)
  THEN RAISE EXCEPTION 'Escolha um convidado sem conta e uma conta participante do torneio.'; END IF;

  SELECT t.round_id INTO tournament_round FROM public.tournaments t
    JOIN public.rounds r ON r.id=t.round_id WHERE r.league_id=p_league_id FOR UPDATE OF r;
  IF tournament_round IS NOT NULL THEN
    PERFORM 1 FROM public.matches WHERE round_id=tournament_round ORDER BY id FOR UPDATE;
    IF EXISTS (SELECT 1 FROM public.team_players tp JOIN public.teams t ON t.id=tp.team_id
      WHERE t.round_id=tournament_round AND tp.player_id=p_player_id)
    OR EXISTS (SELECT 1 FROM public.match_players mp JOIN public.matches m ON m.id=mp.match_id
      WHERE m.round_id=tournament_round AND mp.player_id=p_player_id)
    THEN RAISE EXCEPTION 'A conta oficial já participou de um time ou partida deste torneio.'; END IF;
    IF EXISTS (SELECT 1 FROM public.match_players WHERE player_id=p_player_id AND is_active)
      AND EXISTS (SELECT 1 FROM public.match_players mp JOIN public.matches m ON m.id=mp.match_id
        WHERE m.round_id=tournament_round AND mp.player_id=p_guest_id AND mp.is_active)
    THEN RAISE EXCEPTION 'A conta oficial já está em uma partida ativa.'; END IF;

    DELETE FROM public.round_players WHERE round_id=tournament_round AND player_id=p_player_id
      AND EXISTS (SELECT 1 FROM public.round_players WHERE round_id=tournament_round AND player_id=p_guest_id);
    UPDATE public.round_players SET player_id=p_player_id WHERE round_id=tournament_round AND player_id=p_guest_id;
    UPDATE public.team_players tp SET player_id=p_player_id FROM public.teams t
      WHERE tp.team_id=t.id AND t.round_id=tournament_round AND tp.player_id=p_guest_id;
    UPDATE public.match_players mp SET player_id=p_player_id FROM public.matches m
      WHERE mp.match_id=m.id AND m.round_id=tournament_round AND mp.player_id=p_guest_id;
    UPDATE public.match_goalkeepers g SET player_id=p_player_id FROM public.matches m
      WHERE g.match_id=m.id AND m.round_id=tournament_round AND g.player_id=p_guest_id;
    UPDATE public.match_goalkeeper_stints g SET player_id=p_player_id FROM public.matches m
      WHERE g.match_id=m.id AND m.round_id=tournament_round AND g.player_id=p_guest_id;
    UPDATE public.match_events e SET player_id=CASE WHEN e.player_id=p_guest_id THEN p_player_id ELSE e.player_id END,
      assist_player_id=CASE WHEN e.assist_player_id=p_guest_id THEN p_player_id ELSE e.assist_player_id END,
      goalkeeper_a_player_id=CASE WHEN e.goalkeeper_a_player_id=p_guest_id THEN p_player_id ELSE e.goalkeeper_a_player_id END,
      goalkeeper_b_player_id=CASE WHEN e.goalkeeper_b_player_id=p_guest_id THEN p_player_id ELSE e.goalkeeper_b_player_id END
      FROM public.matches m WHERE e.match_id=m.id AND m.round_id=tournament_round
        AND p_guest_id IN (e.player_id,e.assist_player_id,e.goalkeeper_a_player_id,e.goalkeeper_b_player_id);
    UPDATE public.match_substitutions s SET
      player_out_id=CASE WHEN s.player_out_id=p_guest_id THEN p_player_id ELSE s.player_out_id END,
      player_in_id=CASE WHEN s.player_in_id=p_guest_id THEN p_player_id ELSE s.player_in_id END
      FROM public.matches m WHERE s.match_id=m.id AND m.round_id=tournament_round
        AND p_guest_id IN (s.player_out_id,s.player_in_id);
    UPDATE public.matches SET referee_player_id=p_player_id WHERE round_id=tournament_round AND referee_player_id=p_guest_id;
    UPDATE public.teams SET captain_player_id=p_player_id WHERE round_id=tournament_round AND captain_player_id=p_guest_id;
    UPDATE public.teams SET fixed_goalkeeper_player_id=p_player_id WHERE round_id=tournament_round AND fixed_goalkeeper_player_id=p_guest_id;
    UPDATE public.rounds SET best_goalkeeper_player_id=p_player_id WHERE id=tournament_round AND best_goalkeeper_player_id=p_guest_id;
    IF EXISTS (SELECT 1 FROM public.player_round_stats WHERE round_id=tournament_round AND player_id=p_player_id)
      AND EXISTS (SELECT 1 FROM public.player_round_stats WHERE round_id=tournament_round AND player_id=p_guest_id)
    THEN RAISE EXCEPTION 'Os dois perfis já possuem estatísticas nesta rodada.'; END IF;
    UPDATE public.player_round_stats SET player_id=p_player_id WHERE round_id=tournament_round AND player_id=p_guest_id;
    IF EXISTS (SELECT 1 FROM public.player_round_fitness WHERE round_id=tournament_round AND player_id=p_player_id)
      AND EXISTS (SELECT 1 FROM public.player_round_fitness WHERE round_id=tournament_round AND player_id=p_guest_id)
    THEN RAISE EXCEPTION 'Os dois perfis já possuem dados físicos nesta rodada.'; END IF;
    UPDATE public.player_round_fitness SET player_id=p_player_id WHERE round_id=tournament_round AND player_id=p_guest_id;
    IF EXISTS (SELECT 1 FROM public.player_round_stat_overrides target
      JOIN public.player_round_stat_overrides guest ON guest.round_id=target.round_id AND guest.override_type=target.override_type
      WHERE target.round_id=tournament_round AND target.player_id=p_player_id AND guest.player_id=p_guest_id)
    THEN RAISE EXCEPTION 'Os dois perfis já possuem ajustes de estatísticas nesta rodada.'; END IF;
    UPDATE public.player_round_stat_overrides SET player_id=p_player_id WHERE round_id=tournament_round AND player_id=p_guest_id;
    IF EXISTS (SELECT 1 FROM public.round_payments WHERE round_id=tournament_round AND player_id=p_player_id)
      AND EXISTS (SELECT 1 FROM public.round_payments WHERE round_id=tournament_round AND player_id=p_guest_id)
    THEN RAISE EXCEPTION 'Os dois perfis já possuem pagamentos nesta rodada.'; END IF;
    UPDATE public.round_payments SET player_id=p_player_id WHERE round_id=tournament_round AND player_id=p_guest_id;
    UPDATE public.round_payment_charge_lines SET player_id=p_player_id WHERE round_id=tournament_round AND player_id=p_guest_id;
    UPDATE public.round_payment_obligations SET player_id=p_player_id WHERE round_id=tournament_round AND player_id=p_guest_id;
    UPDATE public.round_payment_events SET player_id=p_player_id WHERE round_id=tournament_round AND player_id=p_guest_id;
    UPDATE public.round_payment_audit SET target_player_id=p_player_id WHERE round_id=tournament_round AND target_player_id=p_guest_id;
    UPDATE public.round_payment_audit SET changed_by_player_id=p_player_id WHERE round_id=tournament_round AND changed_by_player_id=p_guest_id;
  END IF;

  DELETE FROM public.callup_entries source USING public.callups callup
    WHERE source.callup_id=callup.id AND callup.league_id=p_league_id AND source.player_id=p_player_id
      AND EXISTS (SELECT 1 FROM public.callup_entries guest WHERE guest.callup_id=source.callup_id AND guest.player_id=p_guest_id);
  UPDATE public.callup_entries e SET player_id=p_player_id FROM public.callups c WHERE e.callup_id=c.id AND c.league_id=p_league_id AND e.player_id=p_guest_id;
  DELETE FROM public.callup_withdrawals source WHERE source.league_id=p_league_id AND source.player_id=p_player_id
    AND EXISTS (SELECT 1 FROM public.callup_withdrawals guest WHERE guest.callup_id=source.callup_id AND guest.player_id=p_guest_id);
  UPDATE public.callup_withdrawals SET player_id=p_player_id WHERE league_id=p_league_id AND player_id=p_guest_id;
  UPDATE public.callup_replacement_slots s SET
    vacated_player_id=CASE WHEN s.vacated_player_id=p_guest_id THEN p_player_id ELSE s.vacated_player_id END,
    replacement_player_id=CASE WHEN s.replacement_player_id=p_guest_id THEN p_player_id ELSE s.replacement_player_id END
    FROM public.callups c WHERE s.callup_id=c.id AND c.league_id=p_league_id
      AND p_guest_id IN (s.vacated_player_id,s.replacement_player_id);
  INSERT INTO public.tournament_player_ratings(league_id,player_id,stars,updated_at)
    SELECT league_id,p_player_id,stars,updated_at FROM public.tournament_player_ratings WHERE league_id=p_league_id AND player_id=p_guest_id
    ON CONFLICT (league_id,player_id) DO UPDATE SET stars=EXCLUDED.stars,updated_at=EXCLUDED.updated_at;
  DELETE FROM public.tournament_player_ratings WHERE league_id=p_league_id AND player_id=p_guest_id;
  UPDATE public.league_members SET member_category='player',is_selectable=true WHERE league_id=p_league_id AND player_id=p_player_id;
  UPDATE public.league_members SET is_active=false WHERE league_id=p_league_id AND player_id=p_guest_id;
  INSERT INTO public.sports_admin_audit (league_id,action,changed_by,payload)
    VALUES (p_league_id,'tournament_guest_linked',auth.uid(),jsonb_build_object('guest_player_id',p_guest_id,'official_player_id',p_player_id,'round_id',tournament_round));
END;
$$;
NOTIFY pgrst, 'reload schema';
COMMIT;
