BEGIN;

-- Serializa a alteração de perfil com o início da primeira partida.
CREATE OR REPLACE FUNCTION public.refresh_pre_match_positions(p_round_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_round_id::text, 0));
  IF EXISTS (
    SELECT 1 FROM public.rounds r
    WHERE r.id = p_round_id AND r.status <> 'finished'
      AND NOT EXISTS (
        SELECT 1 FROM public.matches m WHERE m.round_id = r.id
          AND (m.started_at IS NOT NULL OR m.status IN ('live', 'finished', 'in_progress', 'completed'))
      )
  ) THEN
    UPDATE public.round_players rp SET player_profile_locked = lm.player_profile
    FROM public.rounds r JOIN public.league_members lm ON lm.league_id = r.league_id AND lm.is_active
    WHERE r.id = p_round_id AND rp.round_id = r.id AND rp.player_id = lm.player_id
      AND lm.player_profile IS NOT NULL AND rp.player_profile_locked IS DISTINCT FROM lm.player_profile;

    UPDATE public.fantasy_lineup_players item
    SET player_profile_locked = lm.player_profile,
        is_position_correct = CASE item.slot_role
          WHEN 'GOL' THEN true
          WHEN 'DEF' THEN lm.player_profile = 'defensive'
          WHEN 'ATA' THEN lm.player_profile IN ('offensive', 'midfield')
          ELSE false END
    FROM public.fantasy_lineups lineup
    JOIN public.fantasy_rounds fr ON fr.id = lineup.fantasy_round_id
    JOIN public.rounds r ON r.id = fr.round_id
    JOIN public.league_members lm ON lm.league_id = r.league_id AND lm.is_active
    WHERE r.id = p_round_id AND item.lineup_id = lineup.id AND item.player_id = lm.player_id
      AND lm.player_profile IS NOT NULL;
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.refresh_pre_match_positions(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.sync_positions_on_member_update()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE target record;
BEGIN
  IF NEW.player_profile IS DISTINCT FROM OLD.player_profile THEN
    FOR target IN
      SELECT r.id FROM public.rounds r
      WHERE r.league_id = NEW.league_id AND r.status <> 'finished'
        AND (EXISTS (SELECT 1 FROM public.round_players rp WHERE rp.round_id = r.id AND rp.player_id = NEW.player_id)
          OR EXISTS (SELECT 1 FROM public.fantasy_rounds fr
            JOIN public.fantasy_lineups lineup ON lineup.fantasy_round_id = fr.id
            JOIN public.fantasy_lineup_players item ON item.lineup_id = lineup.id
            WHERE fr.round_id = r.id AND item.player_id = NEW.player_id))
      ORDER BY r.id
    LOOP
      PERFORM public.refresh_pre_match_positions(target.id);
    END LOOP;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER sync_positions_on_member_update
AFTER UPDATE OF player_profile ON public.league_members
FOR EACH ROW EXECUTE FUNCTION public.sync_positions_on_member_update();

CREATE OR REPLACE FUNCTION public.snapshot_positions_on_first_match()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.started_at IS NOT NULL OR NEW.status IN ('live', 'finished', 'in_progress', 'completed') THEN
    PERFORM public.refresh_pre_match_positions(NEW.round_id);
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER aa_snapshot_positions_on_first_match
BEFORE INSERT OR UPDATE OF status, started_at ON public.matches
FOR EACH ROW EXECUTE FUNCTION public.snapshot_positions_on_first_match();

-- Recupera rodadas existentes que ainda não tiveram partida iniciada.
DO $$
DECLARE target record;
BEGIN
  FOR target IN SELECT id FROM public.rounds WHERE status <> 'finished' ORDER BY id LOOP
    PERFORM public.refresh_pre_match_positions(target.id);
  END LOOP;
END;
$$;
COMMIT;
