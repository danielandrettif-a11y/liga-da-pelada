BEGIN;

-- An external market price for the target does not change during a merge.
-- A source price can be removed by the existing duplicate-resolution logic
-- only when the target already has a price in that same fantasy season.
DO $migration$
DECLARE
  definition text;
  old_guard text := $old$
    OR EXISTS (SELECT 1 FROM public.fantasy_player_prices price
               JOIN public.fantasy_seasons season ON season.id=price.fantasy_season_id
               WHERE price.player_id IN (p_target_id,p_source_id)
                 AND season.league_id <> merge_league_id)
$old$;
  new_guard text := $new$
    OR EXISTS (SELECT 1 FROM public.fantasy_player_prices price
               JOIN public.fantasy_seasons season ON season.id=price.fantasy_season_id
               WHERE price.player_id = p_source_id
                 AND season.league_id <> merge_league_id
                 AND NOT EXISTS (
                   SELECT 1 FROM public.fantasy_player_prices target_price
                   WHERE target_price.fantasy_season_id = price.fantasy_season_id
                     AND target_price.player_id = p_target_id
                 ))
$new$;
BEGIN
  old_guard := replace(old_guard, chr(13), '');
  new_guard := replace(new_guard, chr(13), '');
  SELECT pg_get_functiondef('public.merge_selectable_player_profiles(uuid,uuid)'::regprocedure)
  INTO definition;
  IF position(old_guard IN definition) = 0 THEN
    RAISE EXCEPTION 'Definicao inesperada da validacao de precos; migracao cancelada.';
  END IF;
  EXECUTE replace(definition, old_guard, new_guard);
END;
$migration$;

COMMIT;
