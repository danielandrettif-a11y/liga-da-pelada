-- Execute within a transaction after migration 390; all fixtures are rolled back.
BEGIN;
DO $$
DECLARE actor uuid; first_id uuid; second_id uuid; previous_category text;
BEGIN
  SELECT ap.user_id, p.member_category INTO actor, previous_category
  FROM public.account_profiles ap JOIN public.players p ON p.id=ap.player_id
  WHERE p.member_category='supporter' AND NOT p.is_selectable LIMIT 1;
  IF actor IS NULL THEN RAISE EXCEPTION 'Test requires an existing supporter account in homologation'; END IF;
  PERFORM set_config('request.jwt.claim.sub', actor::text, true);
  first_id := public.create_tournament_workspace('Teste categoria ' || gen_random_uuid(), ARRAY[]::text[], current_date, 'Campo de teste', '', '19:00'::time);
  second_id := public.create_tournament_workspace('Teste categoria ' || gen_random_uuid(), ARRAY[]::text[], current_date, 'Campo de teste', '', '20:00'::time);
  IF first_id IS NULL OR second_id IS NULL OR first_id=second_id THEN RAISE EXCEPTION 'Expected two independent tournaments'; END IF;
  IF (SELECT count(*) FROM public.league_members WHERE league_id IN (first_id,second_id) AND user_id=actor AND role='admin') <> 2 THEN RAISE EXCEPTION 'Missing admin memberships'; END IF;
  IF (SELECT p.member_category FROM public.players p JOIN public.account_profiles ap ON ap.player_id=p.id WHERE ap.user_id=actor) IS DISTINCT FROM previous_category THEN RAISE EXCEPTION 'Global category was changed'; END IF;
  PERFORM set_config('request.jwt.claim.sub', '', true);
  BEGIN
    PERFORM public.create_league_for_user('Sem login teste');
    RAISE EXCEPTION 'Unauthenticated creation was allowed';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%Entre na sua conta%' THEN RAISE; END IF;
  END;
END;
$$;
ROLLBACK;
