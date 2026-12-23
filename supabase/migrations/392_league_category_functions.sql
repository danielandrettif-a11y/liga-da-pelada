BEGIN;
CREATE OR REPLACE FUNCTION public.link_tournament_guest(p_league_id uuid, p_guest_id uuid, p_player_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
      AND public.category_in_group(p_league_id, p.id)='guest' AND public.selectable_in_group(p_league_id, p.id) AND m.user_id IS NULL)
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
  UPDATE public.league_members SET is_active=false WHERE league_id=p_league_id AND player_id=p_guest_id;
  INSERT INTO public.sports_admin_audit (league_id,action,changed_by,payload)
    VALUES (p_league_id,'tournament_guest_linked',auth.uid(),jsonb_build_object('guest_player_id',p_guest_id,'official_player_id',p_player_id,'round_id',tournament_round));
END;
$function$;

CREATE OR REPLACE FUNCTION public.set_tournament_player_rating(p_league_id uuid, p_player_id uuid, p_stars smallint)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  IF NOT public.is_league_admin(p_league_id) THEN
    RAISE EXCEPTION 'Acesso restrito ao ADM desta pelada.';
  END IF;
  IF p_stars IS NULL OR p_stars < 1 OR p_stars > 5 THEN
    RAISE EXCEPTION 'A avaliação deve ter entre 1 e 5 estrelas.';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.league_members member
    JOIN public.players player ON player.id = member.player_id
    WHERE member.league_id = p_league_id AND member.player_id = p_player_id
      AND member.is_active AND public.selectable_in_group(p_league_id, player.id)
      AND public.category_in_group(p_league_id, player.id) IN ('player', 'guest')
  ) THEN
    RAISE EXCEPTION 'Jogador indisponível nesta pelada.';
  END IF;
  INSERT INTO public.tournament_player_ratings (league_id, player_id, stars)
  VALUES (p_league_id, p_player_id, p_stars)
  ON CONFLICT (league_id, player_id) DO UPDATE SET stars = EXCLUDED.stars, updated_at = now();
END;
$function$;
COMMIT;
