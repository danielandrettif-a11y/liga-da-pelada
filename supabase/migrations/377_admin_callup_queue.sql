BEGIN;

CREATE FUNCTION public.admin_edit_callup_queue(
  p_league_id uuid, p_callup_id uuid, p_entry_id uuid, p_other_id uuid, p_operation text
)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  callup public.callups%ROWTYPE;
  entry public.callup_entries%ROWTYPE;
  other public.callup_entries%ROWTYPE;
  temporary_position integer;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_league_admin(p_league_id) THEN
    RAISE EXCEPTION 'Apenas administradores da pelada podem organizar a convocação.';
  END IF;

  SELECT * INTO callup FROM public.callups
  WHERE id = p_callup_id AND league_id = p_league_id FOR UPDATE;
  IF NOT FOUND OR callup.status NOT IN ('open', 'converted') THEN
    RAISE EXCEPTION 'Esta convocação já está encerrada.';
  END IF;
  IF callup.round_id IS NOT NULL THEN
    PERFORM 1 FROM public.rounds
    WHERE id = callup.round_id AND league_id = p_league_id AND status <> 'finished'
    FOR UPDATE;
    IF NOT FOUND OR EXISTS (
      SELECT 1 FROM public.matches WHERE round_id = callup.round_id
      AND (started_at IS NOT NULL OR status IN ('in_progress', 'live', 'finished'))
    ) THEN
      RAISE EXCEPTION 'A rodada já começou ou foi encerrada.';
    END IF;
  END IF;

  SELECT * INTO entry FROM public.callup_entries WHERE callup_id = callup.id AND id = p_entry_id;
  SELECT * INTO other FROM public.callup_entries WHERE callup_id = callup.id AND id = p_other_id;
  IF entry.id IS NULL OR other.id IS NULL OR entry.id = other.id OR entry.status <> 'waitlist' THEN
    RAISE EXCEPTION 'A lista mudou. Atualize a página e tente de novo.';
  END IF;

  IF p_operation = 'swap' THEN
    IF other.status <> 'confirmed' THEN
      RAISE EXCEPTION 'Escolha um titular que ainda esteja confirmado.';
    END IF;
    IF callup.status <> 'open'
      OR EXISTS (SELECT 1 FROM public.rounds WHERE id = callup.round_id AND preparation_stage <> 'prelist')
      OR EXISTS (
        SELECT 1 FROM public.teams team
        JOIN public.team_players player ON player.team_id = team.id
        WHERE team.round_id = callup.round_id
      )
      OR EXISTS (SELECT 1 FROM public.team_drafts WHERE callup_id = callup.id AND status <> 'cancelled') THEN
      RAISE EXCEPTION 'A troca está disponível antes da montagem dos times.';
    END IF;
  ELSIF p_operation IN ('up', 'down') THEN
    IF other.status <> 'waitlist'
      OR (p_operation = 'up' AND other.position >= entry.position)
      OR (p_operation = 'down' AND other.position <= entry.position)
      OR EXISTS (
        SELECT 1 FROM public.callup_entries
        WHERE callup_id = callup.id AND status = 'waitlist'
          AND position > least(entry.position, other.position)
          AND position < greatest(entry.position, other.position)
      ) THEN
      RAISE EXCEPTION 'A ordem da fila mudou. Atualize a página e tente de novo.';
    END IF;
  ELSE
    RAISE EXCEPTION 'Operação inválida.';
  END IF;

  -- Libera ambas as posições antes de gravar, sem violar a chave única.
  SELECT MAX(position) + 1 INTO temporary_position
  FROM public.callup_entries WHERE callup_id = callup.id;
  UPDATE public.callup_entries
  SET position = CASE WHEN id = entry.id THEN temporary_position ELSE temporary_position + 1 END
  WHERE id IN (entry.id, other.id);
  IF p_operation = 'swap' THEN
    UPDATE public.callup_entries
    SET status = CASE WHEN id = entry.id THEN other.status ELSE entry.status END,
        position = CASE WHEN id = entry.id THEN other.position ELSE entry.position END
    WHERE id IN (entry.id, other.id);
    PERFORM public.sync_callup_prelist(callup.id);
  ELSE
    UPDATE public.callup_entries
    SET position = CASE WHEN id = entry.id THEN other.position ELSE entry.position END
    WHERE id IN (entry.id, other.id);
  END IF;
  RETURN callup.round_id;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_edit_callup_queue(uuid, uuid, uuid, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_edit_callup_queue(uuid, uuid, uuid, uuid, text) TO authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
