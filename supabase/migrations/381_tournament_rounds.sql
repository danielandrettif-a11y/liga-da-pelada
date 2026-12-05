BEGIN;

ALTER TABLE public.callups ADD COLUMN is_tournament boolean NOT NULL DEFAULT false;
ALTER TABLE public.callups ADD CONSTRAINT tournament_callup_friendly CHECK (NOT is_tournament OR round_type = 'friendly');

CREATE FUNCTION public.create_tournament_callup(
  p_league_id uuid, p_date date, p_start_time time, p_stadium_id uuid,
  p_stadium_name text, p_stadium_map_url text, p_round_type text,
  p_capacity integer, p_players_per_team integer, p_teams_per_round integer,
  p_goals_to_finish integer, p_referee_enabled boolean
) RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE created uuid;
BEGIN
  created := public.create_league_callup_with_rules(p_league_id, p_date, p_start_time, p_stadium_id,
    p_stadium_name, p_stadium_map_url, 'friendly', p_capacity, p_players_per_team, p_teams_per_round,
    p_goals_to_finish, p_referee_enabled);
  UPDATE public.callups SET is_tournament = true WHERE id = created AND league_id = p_league_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Não foi possível preparar a convocação do torneio.'; END IF;
  RETURN created;
END;
$$;
REVOKE ALL ON FUNCTION public.create_tournament_callup(uuid,date,time,uuid,text,text,text,integer,integer,integer,integer,boolean)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_tournament_callup(uuid,date,time,uuid,text,text,text,integer,integer,integer,integer,boolean)
  TO authenticated;

CREATE TABLE public.tournaments (
  round_id uuid PRIMARY KEY REFERENCES public.rounds(id) ON DELETE CASCADE,
  finalists uuid[],
  draw_order uuid[],
  final_opened_at timestamptz
);
ALTER TABLE public.tournaments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.tournaments FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.tournaments TO authenticated;
CREATE POLICY tournament_members_read ON public.tournaments FOR SELECT TO authenticated USING (
  EXISTS (SELECT 1 FROM public.rounds r WHERE r.id = round_id AND public.is_league_member(r.league_id))
);

ALTER TABLE public.matches ADD COLUMN tournament_phase text
  CHECK (tournament_phase IN ('classification', 'extra', 'final'));
CREATE UNIQUE INDEX tournament_classification_fixture ON public.matches
  (round_id, least(team_a_id, team_b_id), greatest(team_a_id, team_b_id))
  WHERE tournament_phase = 'classification';
CREATE UNIQUE INDEX tournament_single_final ON public.matches (round_id) WHERE tournament_phase = 'final';

CREATE FUNCTION public.create_tournament_round(
  p_league uuid, p_date date, p_start time, p_team_size integer,
  p_teams jsonb, p_callup uuid, p_request uuid
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  season uuid;
  round_key uuid;
  team_key uuid;
  linked public.callups%ROWTYPE;
  roster jsonb;
  team_idx bigint;
  team_count integer;
  players uuid[];
BEGIN
  IF NOT public.is_league_admin(p_league) THEN RAISE EXCEPTION 'Acesso restrito ao ADM.'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_league::text, 0));
  IF EXISTS (SELECT 1 FROM public.tournaments t JOIN public.rounds r ON r.id = t.round_id
      WHERE r.league_id = p_league AND (r.id = p_request OR (p_callup IS NOT NULL AND r.id =
        (SELECT c.round_id FROM public.callups c WHERE c.id = p_callup AND c.league_id = p_league)))) THEN
    RETURN coalesce((SELECT c.round_id FROM public.callups c WHERE c.id = p_callup), p_request);
  END IF;
  team_count := jsonb_array_length(p_teams);
  IF p_request IS NULL OR p_team_size IS NULL OR p_team_size NOT BETWEEN 5 AND 10
    OR team_count IS NULL OR team_count NOT BETWEEN 2 AND 6
    OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_teams) t WHERE jsonb_array_length(t) NOT BETWEEN greatest(1, p_team_size - 1) AND p_team_size)
    OR (SELECT max(jsonb_array_length(t)) - min(jsonb_array_length(t)) FROM jsonb_array_elements(p_teams) t) > 1 THEN
    RAISE EXCEPTION 'Elencos incompatíveis com o formato escolhido.';
  END IF;
  SELECT array_agg(p.value::uuid) INTO players
    FROM jsonb_array_elements(p_teams) t CROSS JOIN LATERAL jsonb_array_elements_text(t) p;
  IF cardinality(players) <> (
    SELECT count(DISTINCT rating.player_id) FROM public.tournament_player_ratings rating
    JOIN public.league_members lm USING (league_id, player_id)
    JOIN public.players p ON p.id = rating.player_id
    WHERE rating.league_id = p_league AND rating.player_id = ANY(players) AND lm.is_active
      AND p.is_selectable AND p.member_category IN ('player','guest')
  ) THEN RAISE EXCEPTION 'Confira as avaliações e os jogadores selecionados.'; END IF;

  IF p_callup IS NOT NULL THEN
    SELECT * INTO linked FROM public.callups WHERE id = p_callup AND league_id = p_league FOR UPDATE;
    IF NOT FOUND OR linked.round_type <> 'friendly' OR linked.status NOT IN ('open','locked','converted')
      OR linked.date <> p_date OR EXISTS (
        SELECT 1 FROM unnest(players) p WHERE NOT EXISTS (
          SELECT 1 FROM public.callup_entries e WHERE e.callup_id = p_callup AND e.status = 'confirmed' AND e.player_id = p
        )
      ) THEN RAISE EXCEPTION 'Use uma convocação amistosa desta pelada e selecione os confirmados presentes.'; END IF;
    round_key := linked.round_id;
  END IF;

  IF round_key IS NOT NULL THEN
    UPDATE public.rounds SET preparation_stage = 'teams_ready', target_players_per_team = p_team_size,
      target_teams_per_round = team_count, formation_mode = 'manual', arrival_order_enabled = false
    WHERE id = round_key AND league_id = p_league AND round_type = 'friendly'
      AND status = 'draft' AND preparation_stage = 'prelist' AND NOT EXISTS (
        SELECT 1 FROM public.teams WHERE round_id = round_key
      );
    IF NOT FOUND THEN RAISE EXCEPTION 'A convocação já possui uma rodada montada.'; END IF;
    DELETE FROM public.round_players WHERE round_id = round_key AND NOT (player_id = ANY(players));
  ELSE
    SELECT id INTO season FROM public.seasons WHERE league_id = p_league AND status = 'active';
    IF season IS NULL THEN RAISE EXCEPTION 'Temporada ativa não encontrada.'; END IF;
    INSERT INTO public.rounds (id, league_id, season_id, number, date, start_time, round_type,
      formation_mode, preparation_stage, target_players_per_team, target_teams_per_round)
    SELECT p_request, p_league, season, coalesce(max(number), 0) + 1, p_date,
      coalesce(linked.start_time, p_start), 'friendly', 'manual', 'teams_ready', p_team_size, team_count
    FROM public.rounds WHERE league_id = p_league AND season_id = season AND round_type = 'friendly'
    RETURNING id INTO round_key;
  END IF;

  INSERT INTO public.tournaments (round_id) VALUES (round_key);
  INSERT INTO public.round_players (round_id, player_id, attendance_status, attendance_order, attendance_marked_at)
  SELECT round_key, p.id, 'present', p.position, now() FROM unnest(players) WITH ORDINALITY p(id, position)
  ON CONFLICT (round_id, player_id) DO UPDATE SET attendance_status = 'present',
    attendance_order = EXCLUDED.attendance_order, attendance_marked_at = EXCLUDED.attendance_marked_at;

  FOR roster, team_idx IN SELECT value, ordinality FROM jsonb_array_elements(p_teams) WITH ORDINALITY LOOP
    INSERT INTO public.teams (round_id, name, color, position)
    VALUES (round_key, 'Time ' || team_idx,
      (ARRAY['#22c55e','#3b82f6','#ef4444','#eab308','#a855f7','#f97316'])[team_idx], team_idx)
    RETURNING id INTO team_key;
    INSERT INTO public.team_players (team_id, player_id, goalkeeper_order, loan_order)
    SELECT team_key, p.id::uuid, p.position, p.position
    FROM jsonb_array_elements_text(roster) WITH ORDINALITY p(id, position);
  END LOOP;

  UPDATE public.callups SET round_id = round_key, status = 'converted', is_tournament = true WHERE id = p_callup;
  RETURN round_key;
END;
$$;

CREATE FUNCTION public.tournament_classification_complete(p_round uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NOT EXISTS (
    SELECT 1 FROM public.teams a JOIN public.teams b ON a.round_id = b.round_id AND a.id < b.id
    WHERE a.round_id = p_round AND NOT EXISTS (
      SELECT 1 FROM public.matches m WHERE m.round_id = p_round AND m.status = 'finished'
        AND m.tournament_phase = 'classification'
        AND least(m.team_a_id, m.team_b_id) = a.id AND greatest(m.team_a_id, m.team_b_id) = b.id
    )
  );
$$;

CREATE FUNCTION public.open_tournament_final(p_round uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  target public.tournaments%ROWTYPE;
  finalist_ids uuid[];
  lottery uuid[];
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.rounds r WHERE r.id = p_round AND public.is_league_admin(r.league_id)) THEN
    RAISE EXCEPTION 'Acesso restrito ao ADM.';
  END IF;
  SELECT * INTO STRICT target FROM public.tournaments WHERE round_id = p_round FOR UPDATE;
  IF target.finalists IS NOT NULL THEN RETURN; END IF;
  IF NOT public.tournament_classification_complete(p_round)
    OR EXISTS (SELECT 1 FROM public.matches WHERE round_id = p_round AND status <> 'finished') THEN
    RAISE EXCEPTION 'Conclua as partidas abertas e o turno obrigatório.';
  END IF;
  WITH club_results AS (
    SELECT team_a_id AS team_id, score_a AS goals, score_b AS conceded FROM public.matches
    WHERE round_id = p_round AND tournament_phase = 'classification'
    UNION ALL
    SELECT team_b_id, score_b, score_a FROM public.matches
    WHERE round_id = p_round AND tournament_phase = 'classification'
  ), totals AS (
    SELECT team_id, sum(CASE WHEN goals > conceded THEN 3 WHEN goals = conceded THEN 1 ELSE 0 END) AS points,
      count(*) FILTER (WHERE goals > conceded) AS wins, sum(goals - conceded) AS balance, sum(goals) AS scored,
      random() AS lot
    FROM club_results GROUP BY team_id
  )
  SELECT (array_agg(team_id ORDER BY points DESC, wins DESC, balance DESC, scored DESC, lot))[1:2],
    array_agg(team_id ORDER BY lot)
  INTO finalist_ids, lottery FROM totals;
  UPDATE public.tournaments SET finalists = finalist_ids, draw_order = lottery, final_opened_at = now()
  WHERE round_id = p_round;
END;
$$;

CREATE FUNCTION public.assign_tournament_match_phase()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE target public.tournaments%ROWTYPE;
BEGIN
  SELECT * INTO target FROM public.tournaments WHERE round_id = NEW.round_id FOR UPDATE;
  IF NOT FOUND THEN
    NEW.tournament_phase := NULL;
    RETURN NEW;
  END IF;
  IF NEW.team_a_id = NEW.team_b_id OR (SELECT count(*) FROM public.teams
      WHERE round_id = NEW.round_id AND id IN (NEW.team_a_id, NEW.team_b_id)) <> 2 THEN
    RAISE EXCEPTION 'Escolha dois times do torneio.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.matches WHERE round_id = NEW.round_id AND status <> 'finished') THEN
    RAISE EXCEPTION 'Encerre a partida atual antes de começar outra.';
  END IF;
  IF target.finalists IS NOT NULL THEN
    IF NOT (NEW.team_a_id = ANY(target.finalists) AND NEW.team_b_id = ANY(target.finalists))
      OR EXISTS (SELECT 1 FROM public.matches WHERE round_id = NEW.round_id AND tournament_phase = 'final') THEN
      RAISE EXCEPTION 'Apenas a final entre os classificados está disponível.';
    END IF;
    NEW.tournament_phase := 'final';
  ELSIF public.tournament_classification_complete(NEW.round_id) THEN
    NEW.tournament_phase := 'extra';
  ELSE
    NEW.tournament_phase := 'classification';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER assign_tournament_match_phase BEFORE INSERT ON public.matches
FOR EACH ROW EXECUTE FUNCTION public.assign_tournament_match_phase();

REVOKE ALL ON FUNCTION public.create_tournament_round(uuid,date,time,integer,jsonb,uuid,uuid),
  public.open_tournament_final(uuid), public.tournament_classification_complete(uuid),
  public.assign_tournament_match_phase() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_tournament_round(uuid,date,time,integer,jsonb,uuid,uuid),
  public.open_tournament_final(uuid) TO authenticated;
COMMIT;
NOTIFY pgrst, 'reload schema';
