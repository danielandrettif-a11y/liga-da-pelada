BEGIN;
CREATE OR REPLACE FUNCTION public.transfer_round_player_identity(p_round_id uuid, p_source_player_id uuid, p_target_player_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE selected_round public.rounds%ROWTYPE;
BEGIN
  IF p_source_player_id = p_target_player_id THEN RAISE EXCEPTION 'Escolha dois perfis diferentes.'; END IF;
  SELECT * INTO selected_round FROM public.rounds WHERE id = p_round_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Rodada nao encontrada.'; END IF;
  IF NOT public.is_league_admin(selected_round.league_id) THEN
    RAISE EXCEPTION 'Acesso restrito ao ADM desta pelada.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.matches WHERE round_id = p_round_id AND status = 'live') THEN
    RAISE EXCEPTION 'Encerre a partida ao vivo antes de corrigir a identidade.';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.players player
    JOIN public.league_members member ON member.player_id = player.id
    WHERE player.id = p_target_player_id
      AND member.league_id = selected_round.league_id
      AND member.is_active
      AND public.selectable_in_group(p_round_id, player.id)
      AND public.category_in_group(p_round_id, player.id) IN ('player', 'guest')
  ) THEN
    RAISE EXCEPTION 'O perfil de destino nao e um atleta ativo desta pelada.';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.match_players source_entry
    JOIN public.match_players target_entry ON target_entry.match_id = source_entry.match_id
    WHERE source_entry.player_id = p_source_player_id AND target_entry.player_id = p_target_player_id
      AND source_entry.match_id IN (SELECT id FROM public.matches WHERE round_id = p_round_id)
  ) THEN RAISE EXCEPTION 'Os dois perfis aparecem na mesma partida e precisam de revisao manual.'; END IF;

  DELETE FROM public.round_players WHERE round_id = p_round_id AND player_id = p_target_player_id;
  UPDATE public.round_players SET player_id = p_target_player_id WHERE round_id = p_round_id AND player_id = p_source_player_id;

  DELETE FROM public.team_players target_entry
  USING public.teams target_team
  WHERE target_entry.team_id = target_team.id AND target_team.round_id = p_round_id
    AND target_entry.player_id = p_target_player_id;
  UPDATE public.team_players team_player SET player_id = p_target_player_id
  FROM public.teams team WHERE team.id = team_player.team_id AND team.round_id = p_round_id AND team_player.player_id = p_source_player_id;

  UPDATE public.match_players entry SET player_id = p_target_player_id
  FROM public.matches match_item WHERE entry.match_id = match_item.id AND match_item.round_id = p_round_id AND entry.player_id = p_source_player_id;
  UPDATE public.match_events event SET player_id = p_target_player_id
  FROM public.matches match_item WHERE event.match_id = match_item.id AND match_item.round_id = p_round_id AND event.player_id = p_source_player_id;
  UPDATE public.match_events event SET assist_player_id = p_target_player_id
  FROM public.matches match_item WHERE event.match_id = match_item.id AND match_item.round_id = p_round_id AND event.assist_player_id = p_source_player_id;
  UPDATE public.match_substitutions substitution SET player_out_id = p_target_player_id
  FROM public.matches match_item WHERE substitution.match_id = match_item.id AND match_item.round_id = p_round_id AND substitution.player_out_id = p_source_player_id;
  UPDATE public.match_substitutions substitution SET player_in_id = p_target_player_id
  FROM public.matches match_item WHERE substitution.match_id = match_item.id AND match_item.round_id = p_round_id AND substitution.player_in_id = p_source_player_id;

  DELETE FROM public.round_payments WHERE round_id = p_round_id AND player_id = p_target_player_id;
  UPDATE public.round_payments SET player_id = p_target_player_id WHERE round_id = p_round_id AND player_id = p_source_player_id;
  DELETE FROM public.player_round_fitness WHERE round_id = p_round_id AND player_id = p_target_player_id;
  UPDATE public.player_round_fitness SET player_id = p_target_player_id WHERE round_id = p_round_id AND player_id = p_source_player_id;
  UPDATE public.rounds SET best_goalkeeper_player_id = p_target_player_id WHERE id = p_round_id AND best_goalkeeper_player_id = p_source_player_id;
  UPDATE public.teams SET captain_player_id = p_target_player_id WHERE round_id = p_round_id AND captain_player_id = p_source_player_id;
  DELETE FROM public.player_round_stats WHERE round_id = p_round_id AND player_id IN (p_source_player_id, p_target_player_id);

  INSERT INTO public.sports_admin_audit (league_id, round_id, action, changed_by, payload)
  VALUES (selected_round.league_id, selected_round.id, 'round_identity_transferred', auth.uid(), jsonb_build_object('source_player_id', p_source_player_id, 'target_player_id', p_target_player_id));
  RETURN true;
END;
$function$;



CREATE OR REPLACE FUNCTION public.add_account_to_league(p_league_id uuid, p_user_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE target_player_id uuid;
BEGIN
  IF NOT public.is_league_admin(p_league_id) THEN
    RAISE EXCEPTION 'Acesso restrito ao ADM desta pelada.';
  END IF;
  SELECT profile.player_id INTO target_player_id
  FROM public.account_profiles profile
  JOIN public.players player ON player.id = profile.player_id
  WHERE profile.user_id = p_user_id
    ;
  IF target_player_id IS NULL THEN
    RAISE EXCEPTION 'Conta sem perfil de jogador disponivel.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.league_members member
    WHERE member.league_id = p_league_id AND member.player_id = target_player_id
      AND member.is_active) THEN
    RETURN false;
  END IF;
  INSERT INTO public.league_members(
    league_id, player_id, user_id, role, is_active, is_favorite
  ) VALUES (
    p_league_id, target_player_id, p_user_id, 'player', true, false
  )
  ON CONFLICT (league_id, player_id) DO UPDATE SET
    user_id = EXCLUDED.user_id, role = 'player', is_active = true,
    is_favorite = false;
  UPDATE public.league_join_requests SET
    status = 'approved', reviewed_at = now(), reviewed_by = auth.uid()
  WHERE league_id = p_league_id AND user_id = p_user_id AND status = 'pending';
  RETURN true;
END;
$function$;


CREATE OR REPLACE FUNCTION public.ensure_player_account_for_user(p_user_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  auth_user auth.users%ROWTYPE;
  existing_player_id uuid;
  created_player_id uuid;
  player_name text;
  player_profile text;
  player_is_goalkeeper boolean;
BEGIN
  SELECT * INTO auth_user
  FROM auth.users
  WHERE id = p_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Conta de usuario nao encontrada.';
  END IF;

  SELECT profile.player_id INTO existing_player_id
  FROM public.account_profiles profile
  WHERE profile.user_id = p_user_id
  FOR UPDATE;

  IF existing_player_id IS NOT NULL AND EXISTS (
    SELECT 1
    FROM public.players player
    WHERE player.id = existing_player_id

  ) THEN
    RETURN existing_player_id;
  END IF;

  player_profile := COALESCE(
    NULLIF(auth_user.raw_user_meta_data ->> 'player_profile', ''),
    'offensive'
  );
  IF player_profile NOT IN ('offensive', 'defensive') THEN
    player_profile := 'offensive';
  END IF;

  player_is_goalkeeper := lower(COALESCE(
    auth_user.raw_user_meta_data ->> 'is_goalkeeper', 'false'
  )) IN ('true', '1', 'yes', 'on');

  player_name := COALESCE(
    NULLIF(btrim(auth_user.raw_user_meta_data ->> 'name'), ''),
    NULLIF(btrim(auth_user.raw_user_meta_data ->> 'full_name'), ''),
    NULLIF(btrim(auth_user.raw_user_meta_data ->> 'display_name'), ''),
    split_part(COALESCE(auth_user.email, 'Jogador'), '@', 1)
  );

  INSERT INTO public.players (
    name,
    nickname,
    player_profile,
    initial_player_profile,
    overall_traits,
    overall_seed_mode,
    is_goalkeeper,
    avatar_url,
    member_category,
    is_selectable,
    registration_source,
    created_by_user_id
  ) VALUES (
    left(player_name, 120),
    NULLIF(left(btrim(auth_user.raw_user_meta_data ->> 'nickname'), 60), ''),
    player_profile,
    player_profile,
    ARRAY[player_profile]::text[],
    'observed',
    player_is_goalkeeper,
    NULL,
    'player',
    true,
    'site_signup',
    p_user_id
  )
  RETURNING id INTO created_player_id;

  INSERT INTO public.account_profiles (user_id, role, player_id)
  VALUES (p_user_id, 'player', created_player_id)
  ON CONFLICT (user_id) DO UPDATE
  SET player_id = EXCLUDED.player_id,
      updated_at = now();

  RETURN created_player_id;
END;
$function$;


CREATE OR REPLACE FUNCTION public.join_open_league(p_league_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE target_player_id uuid;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Entre na sua conta primeiro.'; END IF;
  PERFORM 1 FROM public.leagues
  WHERE id = p_league_id AND is_active AND visibility = 'open' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Esta pelada nao esta aberta para entrada.'; END IF;
  SELECT profile.player_id INTO target_player_id
  FROM public.account_profiles profile
  JOIN public.players player ON player.id = profile.player_id
  WHERE profile.user_id = auth.uid()
    ;
  IF target_player_id IS NULL THEN
    RAISE EXCEPTION 'Complete seu perfil de jogador antes de entrar.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.league_members member
    WHERE member.league_id = p_league_id AND member.player_id = target_player_id
      AND member.is_active) THEN
    RETURN false;
  END IF;
  INSERT INTO public.league_members(
    league_id, player_id, user_id, role, is_active, is_favorite
  ) VALUES (
    p_league_id, target_player_id, auth.uid(), 'player', true, false
  )
  ON CONFLICT (league_id, player_id) DO UPDATE SET
    user_id = EXCLUDED.user_id, role = 'player', is_active = true,
    is_favorite = false;
  RETURN true;
END;
$function$;


CREATE OR REPLACE FUNCTION public.merge_player_profiles(p_guest_id uuid, p_registered_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  guest players%ROWTYPE;
  registered players%ROWTYPE;
  registered_user_id UUID;
BEGIN
  IF NOT is_app_admin() THEN
    RAISE EXCEPTION 'Somente administradores podem unir perfis.';
  END IF;
  IF p_guest_id = p_registered_id THEN
    RAISE EXCEPTION 'Escolha dois perfis diferentes.';
  END IF;

  SELECT * INTO guest FROM players WHERE id = p_guest_id FOR UPDATE;
  SELECT * INTO registered FROM players WHERE id = p_registered_id FOR UPDATE;
  IF guest.id IS NULL OR registered.id IS NULL THEN
    RAISE EXCEPTION 'Um dos perfis nao foi encontrado.';
  END IF;
  IF guest.member_category <> 'guest' THEN
    RAISE EXCEPTION 'O perfil sobrevivente precisa ser um convidado.';
  END IF;
  IF registered.member_category <> 'player' THEN
    RAISE EXCEPTION 'A conta cadastrada precisa estar vinculada a um jogador oficial.';
  END IF;
  IF EXISTS (SELECT 1 FROM account_profiles WHERE player_id = p_guest_id) THEN
    RAISE EXCEPTION 'O convidado ja esta vinculado a uma conta.';
  END IF;
  SELECT user_id INTO registered_user_id FROM account_profiles WHERE player_id = p_registered_id;
  IF registered_user_id IS NULL THEN
    RAISE EXCEPTION 'O jogador oficial escolhido nao possui uma conta vinculada.';
  END IF;
  IF EXISTS (
    SELECT 1 FROM match_players
    WHERE player_id IN (p_guest_id, p_registered_id) AND is_active = true
  ) THEN
    RAISE EXCEPTION 'Nao e possivel unir perfis durante uma partida ativa.';
  END IF;

  INSERT INTO league_members (league_id, player_id, role, is_active, joined_at, member_category, is_selectable)
  SELECT league_id, p_guest_id, role, is_active, joined_at, member_category, is_selectable
  FROM league_members WHERE player_id = p_registered_id
  ON CONFLICT (league_id, player_id) DO UPDATE SET
    role = CASE WHEN league_members.role = 'admin' OR EXCLUDED.role = 'admin' THEN 'admin' ELSE 'player' END,
    is_active = league_members.is_active OR EXCLUDED.is_active,
    joined_at = LEAST(league_members.joined_at, EXCLUDED.joined_at);
  DELETE FROM league_members WHERE player_id = p_registered_id;

  INSERT INTO round_players (round_id, player_id, availability_status, availability_updated_at)
  SELECT round_id, p_guest_id, availability_status, availability_updated_at
  FROM round_players WHERE player_id = p_registered_id
  ON CONFLICT (round_id, player_id) DO UPDATE SET
    availability_status = CASE WHEN round_players.availability_status = 'injured' OR EXCLUDED.availability_status = 'injured' THEN 'injured' ELSE 'available' END,
    availability_updated_at = GREATEST(round_players.availability_updated_at, EXCLUDED.availability_updated_at);

  INSERT INTO round_payments (round_id, player_id, paid, paid_at, created_at)
  SELECT round_id, p_guest_id, paid, paid_at, created_at
  FROM round_payments WHERE player_id = p_registered_id
  ON CONFLICT (round_id, player_id) DO UPDATE SET
    paid = round_payments.paid OR EXCLUDED.paid,
    paid_at = CASE
      WHEN round_payments.paid_at IS NULL THEN EXCLUDED.paid_at
      WHEN EXCLUDED.paid_at IS NULL THEN round_payments.paid_at
      ELSE LEAST(round_payments.paid_at, EXCLUDED.paid_at)
    END;

  INSERT INTO team_players (team_id, player_id)
  SELECT team_id, p_guest_id FROM team_players WHERE player_id = p_registered_id
  ON CONFLICT (team_id, player_id) DO NOTHING;
  DELETE FROM team_players WHERE player_id = p_registered_id;

  UPDATE match_events SET player_id = p_guest_id WHERE player_id = p_registered_id;
  UPDATE match_events SET assist_player_id = p_guest_id WHERE assist_player_id = p_registered_id;

  INSERT INTO player_round_stats (
    player_id, round_id, league_id, games, goals, assists, wins, draws, losses, points
  )
  SELECT p_guest_id, round_id, league_id, games, goals, assists, wins, draws, losses, points
  FROM player_round_stats WHERE player_id = p_registered_id
  ON CONFLICT (player_id, round_id) DO UPDATE SET
    games = player_round_stats.games + EXCLUDED.games,
    goals = player_round_stats.goals + EXCLUDED.goals,
    assists = player_round_stats.assists + EXCLUDED.assists,
    wins = player_round_stats.wins + EXCLUDED.wins,
    draws = player_round_stats.draws + EXCLUDED.draws,
    losses = player_round_stats.losses + EXCLUDED.losses,
    points = player_round_stats.points + EXCLUDED.points;
  DELETE FROM player_round_stats WHERE player_id = p_registered_id;

  INSERT INTO player_round_fitness (
    player_id, round_id, distance_km, average_speed_kmh, created_at, updated_at
  )
  SELECT p_guest_id, round_id, distance_km, average_speed_kmh, created_at, updated_at
  FROM player_round_fitness WHERE player_id = p_registered_id
  ON CONFLICT (player_id, round_id) DO UPDATE SET
    distance_km = CASE WHEN EXCLUDED.updated_at >= player_round_fitness.updated_at THEN EXCLUDED.distance_km ELSE player_round_fitness.distance_km END,
    average_speed_kmh = CASE WHEN EXCLUDED.updated_at >= player_round_fitness.updated_at THEN EXCLUDED.average_speed_kmh ELSE player_round_fitness.average_speed_kmh END,
    updated_at = GREATEST(player_round_fitness.updated_at, EXCLUDED.updated_at);
  DELETE FROM player_round_fitness WHERE player_id = p_registered_id;

  DELETE FROM callup_entries AS source
  WHERE source.player_id = p_registered_id
    AND EXISTS (
      SELECT 1 FROM callup_entries AS target
      WHERE target.callup_id = source.callup_id AND target.player_id = p_guest_id
    );
  UPDATE callup_entries SET player_id = p_guest_id WHERE player_id = p_registered_id;

  DELETE FROM match_players AS source
  WHERE source.player_id = p_registered_id
    AND EXISTS (
      SELECT 1 FROM match_players AS target
      WHERE target.match_id = source.match_id AND target.player_id = p_guest_id
    );
  UPDATE match_players SET player_id = p_guest_id WHERE player_id = p_registered_id;

  UPDATE match_substitutions SET player_out_id = p_guest_id WHERE player_out_id = p_registered_id;
  UPDATE match_substitutions SET player_in_id = p_guest_id WHERE player_in_id = p_registered_id;
  UPDATE rounds SET best_goalkeeper_player_id = p_guest_id WHERE best_goalkeeper_player_id = p_registered_id;
  UPDATE round_payment_audit SET target_player_id = p_guest_id WHERE target_player_id = p_registered_id;
  UPDATE round_payment_audit SET changed_by_player_id = p_guest_id WHERE changed_by_player_id = p_registered_id;

  UPDATE account_profiles
  SET player_id = p_guest_id, updated_at = now()
  WHERE user_id = registered_user_id;

  DELETE FROM round_players WHERE player_id = p_registered_id;
  DELETE FROM round_payments WHERE player_id = p_registered_id;

  UPDATE players SET
    name = registered.name,
    nickname = COALESCE(registered.nickname, guest.nickname),
    avatar_url = COALESCE(registered.avatar_url, guest.avatar_url),
    player_profile = COALESCE(registered.player_profile, guest.player_profile, 'midfield'),
    is_goalkeeper = registered.is_goalkeeper OR guest.is_goalkeeper,
    member_category = 'player',
    is_selectable = true,
    profile_bio = COALESCE(registered.profile_bio, guest.profile_bio),
    show_fitness_stats = registered.show_fitness_stats OR guest.show_fitness_stats
  WHERE id = p_guest_id;

  DELETE FROM players WHERE id = p_registered_id;
  RETURN p_guest_id;
END;
$function$;


CREATE OR REPLACE FUNCTION public.merge_selectable_player_profiles(p_target_id uuid, p_source_id uuid)
 RETURNS uuid[]
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  target_player public.players%ROWTYPE;
  source_player public.players%ROWTYPE;
  target_user uuid;
  source_user uuid;
  merge_league_id uuid;
  affected_rounds uuid[];
BEGIN
  IF p_target_id IS NULL OR p_source_id IS NULL OR p_target_id = p_source_id THEN
    RAISE EXCEPTION 'Escolha dois perfis diferentes.';
  END IF;
  SELECT * INTO target_player FROM public.players WHERE id = p_target_id FOR UPDATE;
  SELECT * INTO source_player FROM public.players WHERE id = p_source_id FOR UPDATE;
  IF target_player.id IS NULL OR source_player.id IS NULL THEN RAISE EXCEPTION 'Perfil nao encontrado.'; END IF;

  SELECT league_id INTO merge_league_id FROM public.league_members
  WHERE player_id = p_target_id AND is_active LIMIT 1;
  IF merge_league_id IS NULL
    OR NOT public.is_league_admin(merge_league_id)
    -- A acao de recalculo posterior ainda usa o cliente de ADM global.
    -- Nao liberar um ADM apenas local para chamar a RPC diretamente antes
    -- de migrar essa etapa do fluxo.
    OR NOT public.is_app_admin()
    OR NOT EXISTS (SELECT 1 FROM public.league_members
                   WHERE league_id = merge_league_id AND player_id = p_source_id AND is_active)
    OR EXISTS (SELECT 1 FROM public.league_members
               WHERE player_id IN (p_target_id, p_source_id) AND league_id <> merge_league_id)
  THEN
    RAISE EXCEPTION 'A uniao exige ADM e dois perfis exclusivos da mesma pelada.';
  END IF;

  IF NOT target_player.is_selectable OR NOT source_player.is_selectable
    OR target_player.member_category NOT IN ('player', 'guest')
    OR source_player.member_category NOT IN ('player', 'guest') THEN
    RAISE EXCEPTION 'Somente jogadores e convidados selecionaveis podem ser unidos.';
  END IF;
  SELECT user_id INTO target_user FROM public.account_profiles WHERE player_id = p_target_id;
  SELECT user_id INTO source_user FROM public.account_profiles WHERE player_id = p_source_id;
  IF target_user IS NOT NULL AND source_user IS NOT NULL THEN
    RAISE EXCEPTION 'Os dois perfis possuem contas diferentes vinculadas.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.match_players WHERE player_id IN (p_target_id, p_source_id) AND is_active) THEN
    RAISE EXCEPTION 'Encerre a partida ativa antes de unir os perfis.';
  END IF;

  SELECT array_agg(DISTINCT round_id) INTO affected_rounds FROM (
    SELECT round_id FROM public.round_players WHERE player_id IN (p_target_id,p_source_id)
    UNION SELECT round_id FROM public.player_round_stats WHERE player_id IN (p_target_id,p_source_id)
    UNION SELECT match_item.round_id FROM public.match_events event
      JOIN public.matches match_item ON match_item.id=event.match_id
      WHERE event.player_id IN (p_target_id,p_source_id) OR event.assist_player_id IN (p_target_id,p_source_id)
    UNION SELECT match_item.round_id FROM public.match_goalkeepers gk
      JOIN public.matches match_item ON match_item.id=gk.match_id
      WHERE gk.player_id IN (p_target_id,p_source_id)
    UNION SELECT match_item.round_id FROM public.match_goalkeeper_stints stint
      JOIN public.matches match_item ON match_item.id=stint.match_id
      WHERE stint.player_id IN (p_target_id,p_source_id)
    UNION SELECT match_item.round_id FROM public.match_events event
      JOIN public.matches match_item ON match_item.id=event.match_id
      WHERE event.goalkeeper_a_player_id IN (p_target_id,p_source_id)
         OR event.goalkeeper_b_player_id IN (p_target_id,p_source_id)
  ) affected;
  IF EXISTS (SELECT 1 FROM public.rounds
             WHERE id = ANY(COALESCE(affected_rounds, ARRAY[]::uuid[]))
               AND league_id <> merge_league_id)
    OR EXISTS (SELECT 1 FROM public.callup_entries entry
               JOIN public.callups callup ON callup.id=entry.callup_id
               WHERE entry.player_id IN (p_target_id,p_source_id)
                 AND callup.league_id <> merge_league_id)
    OR EXISTS (SELECT 1 FROM public.callup_withdrawals withdrawal
               WHERE withdrawal.player_id IN (p_target_id,p_source_id)
                 AND withdrawal.league_id <> merge_league_id)
    OR EXISTS (SELECT 1 FROM public.team_players item
               JOIN public.teams team ON team.id=item.team_id
               JOIN public.rounds round_item ON round_item.id=team.round_id
               WHERE item.player_id IN (p_target_id,p_source_id)
                 AND round_item.league_id <> merge_league_id)
    OR EXISTS (SELECT 1 FROM public.round_payments payment
               JOIN public.rounds round_item ON round_item.id=payment.round_id
               WHERE payment.player_id IN (p_target_id,p_source_id)
                 AND round_item.league_id <> merge_league_id)
    OR EXISTS (SELECT 1 FROM public.round_payment_obligations item
               JOIN public.rounds round_item ON round_item.id=item.round_id
               WHERE item.player_id IN (p_target_id,p_source_id)
                 AND round_item.league_id <> merge_league_id)
    OR EXISTS (SELECT 1 FROM public.round_payment_charge_lines item
               JOIN public.rounds round_item ON round_item.id=item.round_id
               WHERE item.player_id IN (p_target_id,p_source_id)
                 AND round_item.league_id <> merge_league_id)
    OR EXISTS (SELECT 1 FROM public.round_payment_events item
               WHERE item.player_id IN (p_target_id,p_source_id)
                 AND item.league_id <> merge_league_id)
    OR EXISTS (SELECT 1 FROM public.player_round_fitness item
               JOIN public.rounds round_item ON round_item.id=item.round_id
               WHERE item.player_id IN (p_target_id,p_source_id)
                 AND round_item.league_id <> merge_league_id)
    OR EXISTS (SELECT 1 FROM public.player_round_stat_overrides item
               JOIN public.rounds round_item ON round_item.id=item.round_id
               WHERE item.player_id IN (p_target_id,p_source_id)
                 AND round_item.league_id <> merge_league_id)
    OR EXISTS (SELECT 1 FROM public.round_payment_audit item
               JOIN public.rounds round_item ON round_item.id=item.round_id
               WHERE (item.target_player_id IN (p_target_id,p_source_id)
                      OR item.changed_by_player_id IN (p_target_id,p_source_id))
                 AND round_item.league_id <> merge_league_id)
    OR EXISTS (SELECT 1 FROM public.match_players item
               JOIN public.matches match_item ON match_item.id=item.match_id
               JOIN public.rounds round_item ON round_item.id=match_item.round_id
               WHERE item.player_id IN (p_target_id,p_source_id)
                 AND round_item.league_id <> merge_league_id)
    OR EXISTS (SELECT 1 FROM public.match_substitutions item
               JOIN public.matches match_item ON match_item.id=item.match_id
               JOIN public.rounds round_item ON round_item.id=match_item.round_id
               WHERE (item.player_out_id IN (p_target_id,p_source_id)
                      OR item.player_in_id IN (p_target_id,p_source_id))
                 AND round_item.league_id <> merge_league_id)
    OR EXISTS (SELECT 1 FROM public.rounds round_item
               WHERE round_item.best_goalkeeper_player_id IN (p_target_id,p_source_id)
                 AND round_item.league_id <> merge_league_id)
    OR EXISTS (SELECT 1 FROM public.teams team
               JOIN public.rounds round_item ON round_item.id=team.round_id
               WHERE team.captain_player_id IN (p_target_id,p_source_id)
                 AND round_item.league_id <> merge_league_id)
    OR EXISTS (SELECT 1 FROM public.fantasy_player_prices price
               JOIN public.fantasy_seasons season ON season.id=price.fantasy_season_id
               WHERE price.player_id IN (p_target_id,p_source_id)
                 AND season.league_id <> merge_league_id)
    OR EXISTS (SELECT 1 FROM public.fantasy_player_price_history price
               JOIN public.fantasy_seasons season ON season.id=price.fantasy_season_id
               WHERE price.player_id IN (p_target_id,p_source_id)
                 AND season.league_id <> merge_league_id)
    OR EXISTS (SELECT 1 FROM public.fantasy_lineup_players item
               JOIN public.fantasy_lineups lineup ON lineup.id=item.lineup_id
               JOIN public.fantasy_rounds fantasy_round ON fantasy_round.id=lineup.fantasy_round_id
               JOIN public.fantasy_seasons season ON season.id=fantasy_round.fantasy_season_id
               WHERE item.player_id IN (p_target_id,p_source_id)
                 AND season.league_id <> merge_league_id)
    OR EXISTS (SELECT 1 FROM public.fantasy_lineups lineup
               JOIN public.fantasy_rounds fantasy_round ON fantasy_round.id=lineup.fantasy_round_id
               JOIN public.fantasy_seasons season ON season.id=fantasy_round.fantasy_season_id
               WHERE (lineup.captain_player_id IN (p_target_id,p_source_id)
                      OR lineup.top_scorer_player_id IN (p_target_id,p_source_id)
                      OR lineup.top_assist_player_id IN (p_target_id,p_source_id)
                      OR lineup.challenge_player_id IN (p_target_id,p_source_id))
                 AND season.league_id <> merge_league_id)
    OR EXISTS (SELECT 1 FROM public.fantasy_lineup_reserves item
               JOIN public.fantasy_lineups lineup ON lineup.id=item.lineup_id
               JOIN public.fantasy_rounds fantasy_round ON fantasy_round.id=lineup.fantasy_round_id
               JOIN public.fantasy_seasons season ON season.id=fantasy_round.fantasy_season_id
               WHERE (item.player_id IN (p_target_id,p_source_id)
                      OR item.replaced_player_id IN (p_target_id,p_source_id))
                 AND season.league_id <> merge_league_id)
    OR EXISTS (SELECT 1 FROM public.fantasy_test_lineup_players item
               JOIN public.fantasy_test_lineups lineup ON lineup.id=item.lineup_id
               JOIN public.fantasy_test_sessions session_item ON session_item.id=lineup.test_session_id
               WHERE item.player_id IN (p_target_id,p_source_id)
                 AND session_item.league_id <> merge_league_id)
    OR EXISTS (SELECT 1 FROM public.fantasy_test_lineups lineup
               JOIN public.fantasy_test_sessions session_item ON session_item.id=lineup.test_session_id
               WHERE (lineup.captain_player_id IN (p_target_id,p_source_id)
                      OR lineup.top_scorer_player_id IN (p_target_id,p_source_id)
                      OR lineup.top_assist_player_id IN (p_target_id,p_source_id)
                      OR lineup.challenge_player_id IN (p_target_id,p_source_id))
                 AND session_item.league_id <> merge_league_id)
    OR EXISTS (SELECT 1 FROM public.fantasy_portfolio_players item
               JOIN public.fantasy_portfolios portfolio ON portfolio.id=item.portfolio_id
               JOIN public.fantasy_seasons season ON season.id=portfolio.fantasy_season_id
               WHERE item.player_id IN (p_target_id,p_source_id)
                 AND season.league_id <> merge_league_id)
    OR EXISTS (SELECT 1 FROM public.fantasy_portfolios portfolio
               JOIN public.fantasy_seasons season ON season.id=portfolio.fantasy_season_id
               WHERE portfolio.captain_player_id IN (p_target_id,p_source_id)
                 AND season.league_id <> merge_league_id)
    OR EXISTS (SELECT 1 FROM public.team_draft_captains item
               JOIN public.team_drafts draft ON draft.id=item.draft_id
               WHERE item.captain_player_id IN (p_target_id,p_source_id)
                 AND draft.league_id <> merge_league_id)
    OR EXISTS (SELECT 1 FROM public.team_draft_picks item
               JOIN public.team_drafts draft ON draft.id=item.draft_id
               WHERE item.player_id IN (p_target_id,p_source_id)
                 AND draft.league_id <> merge_league_id)
    OR EXISTS (SELECT 1 FROM public.team_draft_players item
               JOIN public.team_drafts draft ON draft.id=item.draft_id
               WHERE item.player_id IN (p_target_id,p_source_id)
                 AND draft.league_id <> merge_league_id)
    OR EXISTS (SELECT 1 FROM public.collective_messages item
               JOIN public.callups callup ON callup.id=item.callup_id
               WHERE item.sender_player_id IN (p_target_id,p_source_id)
                 AND callup.league_id <> merge_league_id)
    OR EXISTS (SELECT 1 FROM public.callup_replacement_slots item
               JOIN public.callups callup ON callup.id=item.callup_id
               WHERE (item.vacated_player_id IN (p_target_id,p_source_id)
                      OR item.replacement_player_id IN (p_target_id,p_source_id))
                 AND callup.league_id <> merge_league_id)
  THEN
    RAISE EXCEPTION 'Um dos perfis possui historico em outra pelada; a uniao global foi bloqueada.';
  END IF;

  IF target_user IS NULL AND source_user IS NOT NULL THEN
    UPDATE public.account_profiles SET player_id=p_target_id, updated_at=now() WHERE user_id=source_user;
  END IF;
  INSERT INTO public.league_members (league_id, player_id, role, is_active, joined_at, member_category, is_selectable)
  SELECT league_id, p_target_id, role, is_active, joined_at, member_category, is_selectable
  FROM public.league_members WHERE player_id=p_source_id
  ON CONFLICT (league_id,player_id) DO UPDATE SET
    role=CASE WHEN public.league_members.role='admin' OR EXCLUDED.role='admin' THEN 'admin' ELSE 'player' END,
    is_active=public.league_members.is_active OR EXCLUDED.is_active,
    joined_at=least(public.league_members.joined_at,EXCLUDED.joined_at);
  DELETE FROM public.league_members WHERE player_id=p_source_id;

  DELETE FROM public.round_players source_entry WHERE source_entry.player_id=p_source_id
    AND EXISTS (SELECT 1 FROM public.round_players target_entry
                WHERE target_entry.round_id=source_entry.round_id AND target_entry.player_id=p_target_id);
  UPDATE public.round_players SET player_id=p_target_id WHERE player_id=p_source_id;

  DELETE FROM public.team_players source_entry USING public.teams source_team
    WHERE source_entry.team_id=source_team.id AND source_entry.player_id=p_source_id
      AND EXISTS (SELECT 1 FROM public.team_players target_entry
        JOIN public.teams target_team ON target_team.id=target_entry.team_id
        WHERE target_team.round_id=source_team.round_id AND target_entry.player_id=p_target_id);
  UPDATE public.team_players SET player_id=p_target_id WHERE player_id=p_source_id;

  IF EXISTS (
    SELECT 1 FROM public.match_goalkeeper_stints stint
    JOIN public.match_players target_entry
      ON target_entry.match_id=stint.match_id AND target_entry.player_id=p_target_id
    WHERE stint.player_id=p_source_id AND target_entry.team_id<>stint.team_id
  ) THEN
    RAISE EXCEPTION 'Os perfis têm registros de goleiro em times diferentes na mesma partida.';
  END IF;

  DELETE FROM public.match_players source_entry WHERE source_entry.player_id=p_source_id
    AND EXISTS (SELECT 1 FROM public.match_players target_entry
                WHERE target_entry.match_id=source_entry.match_id AND target_entry.player_id=p_target_id);
  UPDATE public.match_players SET player_id=p_target_id WHERE player_id=p_source_id;
  UPDATE public.match_goalkeeper_stints SET player_id=p_target_id WHERE player_id=p_source_id;

  DELETE FROM public.match_goalkeepers source_entry WHERE source_entry.player_id=p_source_id
    AND EXISTS (SELECT 1 FROM public.match_goalkeepers target_entry
                WHERE target_entry.match_id=source_entry.match_id
                  AND target_entry.player_id=p_target_id);
  UPDATE public.match_goalkeepers SET player_id=p_target_id WHERE player_id=p_source_id;

  UPDATE public.match_events SET player_id=p_target_id WHERE player_id=p_source_id;
  UPDATE public.match_events SET assist_player_id=p_target_id WHERE assist_player_id=p_source_id;
  UPDATE public.match_events SET goalkeeper_a_player_id=p_target_id WHERE goalkeeper_a_player_id=p_source_id;
  UPDATE public.match_events SET goalkeeper_b_player_id=p_target_id WHERE goalkeeper_b_player_id=p_source_id;
  UPDATE public.match_substitutions SET player_out_id=p_target_id WHERE player_out_id=p_source_id;
  UPDATE public.match_substitutions SET player_in_id=p_target_id WHERE player_in_id=p_source_id;
  UPDATE public.rounds SET best_goalkeeper_player_id=p_target_id WHERE best_goalkeeper_player_id=p_source_id;
  UPDATE public.teams SET captain_player_id=p_target_id WHERE captain_player_id=p_source_id;

  DELETE FROM public.round_payments source_entry WHERE source_entry.player_id=p_source_id
    AND EXISTS (SELECT 1 FROM public.round_payments target_entry
                WHERE target_entry.round_id=source_entry.round_id AND target_entry.player_id=p_target_id);
  UPDATE public.round_payments SET player_id=p_target_id WHERE player_id=p_source_id;

  IF EXISTS (
    SELECT 1 FROM public.round_payment_obligations source_item
    JOIN public.round_payment_obligations target_item
      ON target_item.round_id=source_item.round_id AND target_item.recipient_key=source_item.recipient_key
    WHERE source_item.player_id=p_source_id AND target_item.player_id=p_target_id
  ) THEN
    RAISE EXCEPTION 'Os dois perfis têm cobranças para o mesmo destinatário na mesma rodada.';
  END IF;
  UPDATE public.round_payment_charge_lines SET player_id=p_target_id WHERE player_id=p_source_id;
  UPDATE public.round_payment_obligations SET player_id=p_target_id WHERE player_id=p_source_id;
  UPDATE public.round_payment_events SET player_id=p_target_id WHERE player_id=p_source_id;
  DELETE FROM public.player_round_fitness source_entry WHERE source_entry.player_id=p_source_id
    AND EXISTS (SELECT 1 FROM public.player_round_fitness target_entry
                WHERE target_entry.round_id=source_entry.round_id AND target_entry.player_id=p_target_id);
  UPDATE public.player_round_fitness SET player_id=p_target_id WHERE player_id=p_source_id;
  DELETE FROM public.callup_entries source_entry WHERE source_entry.player_id=p_source_id
    AND EXISTS (SELECT 1 FROM public.callup_entries target_entry
                WHERE target_entry.callup_id=source_entry.callup_id AND target_entry.player_id=p_target_id);
  UPDATE public.callup_entries SET player_id=p_target_id WHERE player_id=p_source_id;
  DELETE FROM public.callup_withdrawals source_entry WHERE source_entry.player_id=p_source_id
    AND EXISTS (SELECT 1 FROM public.callup_withdrawals target_entry
                WHERE target_entry.callup_id=source_entry.callup_id AND target_entry.player_id=p_target_id);
  UPDATE public.callup_withdrawals SET player_id=p_target_id WHERE player_id=p_source_id;

  UPDATE public.round_payment_audit SET target_player_id=p_target_id WHERE target_player_id=p_source_id;
  UPDATE public.round_payment_audit SET changed_by_player_id=p_target_id WHERE changed_by_player_id=p_source_id;

  DELETE FROM public.fantasy_lineup_players source_entry WHERE source_entry.player_id=p_source_id
    AND EXISTS (SELECT 1 FROM public.fantasy_lineup_players target_entry
                WHERE target_entry.lineup_id=source_entry.lineup_id AND target_entry.player_id=p_target_id);
  UPDATE public.fantasy_lineup_players SET player_id=p_target_id WHERE player_id=p_source_id;
  DELETE FROM public.fantasy_test_lineup_players source_entry WHERE source_entry.player_id=p_source_id
    AND EXISTS (SELECT 1 FROM public.fantasy_test_lineup_players target_entry
                WHERE target_entry.lineup_id=source_entry.lineup_id AND target_entry.player_id=p_target_id);
  UPDATE public.fantasy_test_lineup_players SET player_id=p_target_id WHERE player_id=p_source_id;
  DELETE FROM public.fantasy_portfolio_players source_entry WHERE source_entry.player_id=p_source_id
    AND EXISTS (SELECT 1 FROM public.fantasy_portfolio_players target_entry
                WHERE target_entry.portfolio_id=source_entry.portfolio_id AND target_entry.player_id=p_target_id);
  UPDATE public.fantasy_portfolio_players SET player_id=p_target_id WHERE player_id=p_source_id;
  UPDATE public.fantasy_lineups SET captain_player_id=p_target_id WHERE captain_player_id=p_source_id;
  UPDATE public.fantasy_lineups SET top_scorer_player_id=p_target_id WHERE top_scorer_player_id=p_source_id;
  UPDATE public.fantasy_lineups SET top_assist_player_id=p_target_id WHERE top_assist_player_id=p_source_id;
  UPDATE public.fantasy_lineups SET challenge_player_id=p_target_id WHERE challenge_player_id=p_source_id;
  UPDATE public.fantasy_test_lineups SET captain_player_id=p_target_id WHERE captain_player_id=p_source_id;
  UPDATE public.fantasy_test_lineups SET top_scorer_player_id=p_target_id WHERE top_scorer_player_id=p_source_id;
  UPDATE public.fantasy_test_lineups SET top_assist_player_id=p_target_id WHERE top_assist_player_id=p_source_id;
  UPDATE public.fantasy_test_lineups SET challenge_player_id=p_target_id WHERE challenge_player_id=p_source_id;
  UPDATE public.fantasy_portfolios SET captain_player_id=p_target_id WHERE captain_player_id=p_source_id;
  UPDATE public.fantasy_lineup_reserves SET player_id=p_target_id WHERE player_id=p_source_id;
  UPDATE public.fantasy_lineup_reserves SET replaced_player_id=p_target_id WHERE replaced_player_id=p_source_id;
  DELETE FROM public.fantasy_player_price_history source_entry WHERE source_entry.player_id=p_source_id
    AND EXISTS (SELECT 1 FROM public.fantasy_player_price_history target_entry
                WHERE target_entry.fantasy_round_id=source_entry.fantasy_round_id AND target_entry.player_id=p_target_id);
  UPDATE public.fantasy_player_price_history SET player_id=p_target_id WHERE player_id=p_source_id;
  DELETE FROM public.fantasy_player_prices source_entry WHERE source_entry.player_id=p_source_id
    AND EXISTS (SELECT 1 FROM public.fantasy_player_prices target_entry
                WHERE target_entry.fantasy_season_id=source_entry.fantasy_season_id AND target_entry.player_id=p_target_id);
  UPDATE public.fantasy_player_prices SET player_id=p_target_id WHERE player_id=p_source_id;

  DELETE FROM public.team_draft_captains source_entry WHERE source_entry.captain_player_id=p_source_id
    AND EXISTS (SELECT 1 FROM public.team_draft_captains target_entry
                WHERE target_entry.draft_id=source_entry.draft_id AND target_entry.captain_player_id=p_target_id);
  UPDATE public.team_draft_captains SET captain_player_id=p_target_id WHERE captain_player_id=p_source_id;
  DELETE FROM public.team_draft_picks source_entry WHERE source_entry.player_id=p_source_id
    AND EXISTS (SELECT 1 FROM public.team_draft_picks target_entry
                WHERE target_entry.draft_id=source_entry.draft_id AND target_entry.player_id=p_target_id);
  UPDATE public.team_draft_picks SET player_id=p_target_id WHERE player_id=p_source_id;
  DELETE FROM public.team_draft_players source_entry WHERE source_entry.player_id=p_source_id
    AND EXISTS (SELECT 1 FROM public.team_draft_players target_entry
                WHERE target_entry.draft_id=source_entry.draft_id AND target_entry.player_id=p_target_id);
  UPDATE public.team_draft_players SET player_id=p_target_id WHERE player_id=p_source_id;
  UPDATE public.collective_messages SET sender_player_id=p_target_id WHERE sender_player_id=p_source_id;
  UPDATE public.callup_replacement_slots SET vacated_player_id=p_target_id WHERE vacated_player_id=p_source_id;
  UPDATE public.callup_replacement_slots SET replacement_player_id=p_target_id WHERE replacement_player_id=p_source_id;
  DELETE FROM public.player_round_stat_overrides source_entry WHERE source_entry.player_id=p_source_id
    AND EXISTS (SELECT 1 FROM public.player_round_stat_overrides target_entry
                WHERE target_entry.round_id=source_entry.round_id AND target_entry.player_id=p_target_id
                  AND target_entry.override_type=source_entry.override_type);
  UPDATE public.player_round_stat_overrides SET player_id=p_target_id WHERE player_id=p_source_id;

  DELETE FROM public.player_round_stats WHERE player_id IN (p_target_id,p_source_id)
    AND round_id=ANY(COALESCE(affected_rounds,ARRAY[]::uuid[]));
  UPDATE public.players SET
    name=COALESCE(NULLIF(target_player.name,''),source_player.name),
    nickname=COALESCE(target_player.nickname,source_player.nickname),
    avatar_url=COALESCE(target_player.avatar_url,source_player.avatar_url),
    profile_bio=COALESCE(target_player.profile_bio,source_player.profile_bio),
    player_profile=COALESCE(target_player.player_profile,source_player.player_profile,'midfield'),
    is_goalkeeper=target_player.is_goalkeeper OR source_player.is_goalkeeper,
    member_category=CASE WHEN target_player.member_category='player' OR source_player.member_category='player' THEN 'player' ELSE 'guest' END,
    is_selectable=true
  WHERE id=p_target_id;
  DELETE FROM public.players WHERE id=p_source_id;

  INSERT INTO public.sports_admin_audit (league_id, action, changed_by, payload)
  VALUES (merge_league_id, 'profiles_merged', auth.uid(),
    jsonb_build_object('target_player_id',p_target_id,'source_player_id',p_source_id,
      'affected_round_ids',COALESCE(affected_rounds,ARRAY[]::uuid[])));
  RETURN COALESCE(affected_rounds,ARRAY[]::uuid[]);
END;
$function$;


CREATE OR REPLACE FUNCTION public.review_league_membership(p_request_id uuid, p_approve boolean)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE request_item public.league_join_requests%ROWTYPE; target_player_id uuid;
BEGIN
  SELECT * INTO request_item FROM public.league_join_requests
  WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND OR request_item.status <> 'pending' THEN
    RAISE EXCEPTION 'Pedido pendente nao encontrado.';
  END IF;
  IF NOT public.is_league_admin(request_item.league_id) THEN
    RAISE EXCEPTION 'Acesso restrito ao ADM desta pelada.';
  END IF;
  IF p_approve THEN
    SELECT profile.player_id INTO target_player_id
    FROM public.account_profiles profile
    JOIN public.players player ON player.id = profile.player_id
    WHERE profile.user_id = request_item.user_id
      ;
    IF target_player_id IS NULL THEN
      RAISE EXCEPTION 'A conta ainda nao possui perfil de jogador disponivel.';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.league_members member
      WHERE member.league_id = request_item.league_id
        AND member.player_id = target_player_id AND member.is_active) THEN
      INSERT INTO public.league_members(
        league_id, player_id, user_id, role, is_active, is_favorite
      ) VALUES (
        request_item.league_id, target_player_id, request_item.user_id,
        'player', true, false
      )
      ON CONFLICT (league_id, player_id) DO UPDATE SET
        user_id = EXCLUDED.user_id, role = 'player', is_active = true,
        is_favorite = false;
    END IF;
  END IF;
  UPDATE public.league_join_requests SET
    status = CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END,
    reviewed_at = now(), reviewed_by = auth.uid()
  WHERE id = p_request_id;
  RETURN true;
END;
$function$;



CREATE OR REPLACE VIEW public.player_season_stats AS
 SELECT prs.player_id,
    r.season_id,
    r.round_type,
    p.name AS player_name,
    p.nickname AS player_nickname,
    p.avatar_url AS player_avatar_url,
    p.player_profile,
    p.is_goalkeeper AS player_is_goalkeeper,
    m.member_category AS player_member_category,
    m.is_selectable AS player_is_selectable,
    count(DISTINCT prs.round_id)::integer AS rounds_count,
    COALESCE(sum(prs.games), 0::bigint)::integer AS games,
    COALESCE(sum(prs.wins), 0::bigint)::integer AS wins,
    COALESCE(sum(prs.draws), 0::bigint)::integer AS draws,
    COALESCE(sum(prs.losses), 0::bigint)::integer AS losses,
    COALESCE(sum(prs.goals), 0::bigint)::integer AS goals,
    COALESCE(sum(prs.assists), 0::bigint)::integer AS assists,
    COALESCE(sum(prs.points), 0::numeric)::numeric(12,2) AS points,
        CASE
            WHEN COALESCE(sum(prs.games), 0::bigint) = 0 THEN 0
            ELSE round((COALESCE(sum(prs.wins), 0::bigint) * 3 + COALESCE(sum(prs.draws), 0::bigint))::numeric / (COALESCE(sum(prs.games), 0::bigint) * 3)::numeric * 100::numeric)::integer
        END AS win_rate,
    COALESCE(sum(prs.goalkeeper_games), 0::bigint)::integer AS goalkeeper_games,
    COALESCE(sum(prs.clean_sheets), 0::bigint)::integer AS clean_sheets,
    COALESCE(sum(prs.goals_conceded), 0::bigint)::integer AS goals_conceded,
    COALESCE(sum(prs.ranking_position_bonus), 0::numeric)::numeric(12,2) AS ranking_position_bonus,
    COALESCE(sum(prs.ranking_points), 0::numeric)::numeric(12,2) AS ranking_points
   FROM player_round_stats prs
     JOIN rounds r ON r.id = prs.round_id
     JOIN players p ON p.id = prs.player_id
     JOIN public.league_members m ON m.player_id=p.id AND m.league_id=r.league_id
  WHERE r.status = 'finished'::text
  GROUP BY prs.player_id, r.season_id, r.round_type, p.name, p.nickname, p.avatar_url, p.player_profile, p.is_goalkeeper, m.member_category, m.is_selectable;


NOTIFY pgrst, 'reload schema';
COMMIT;
