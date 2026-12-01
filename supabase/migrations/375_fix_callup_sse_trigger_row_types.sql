BEGIN;

CREATE OR REPLACE FUNCTION public.notify_callup_sse_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  target_callup_id uuid;
  target_league_id uuid;
BEGIN
  IF TG_TABLE_NAME = 'callups' THEN
    target_callup_id := NEW.id;
    target_league_id := NEW.league_id;
  ELSE
    -- Keep row-type-specific fields out of the same SQL expression.
    IF TG_OP = 'DELETE' THEN
      target_callup_id := OLD.callup_id;
    ELSE
      target_callup_id := NEW.callup_id;
    END IF;

    SELECT callup.league_id INTO target_league_id
    FROM public.callups callup
    WHERE callup.id = target_callup_id;
  END IF;

  IF target_league_id IS NOT NULL THEN
    PERFORM pg_notify('callup_changes', jsonb_build_object(
      'leagueId', target_league_id,
      'callupId', target_callup_id,
      'table', TG_TABLE_NAME,
      'operation', TG_OP,
      'occurredAt', clock_timestamp()
    )::text);
  END IF;

  RETURN NULL; -- Both triggers are AFTER triggers.
END;
$$;

COMMIT;
