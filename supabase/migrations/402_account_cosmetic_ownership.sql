-- A posse de cosméticos pertence à conta, mesmo quando a pelada de origem é excluída.
ALTER TABLE public.fantasy_user_cosmetics
  DROP CONSTRAINT IF EXISTS fantasy_user_cosmetics_league_id_fkey;
ALTER TABLE public.fantasy_user_cosmetics ALTER COLUMN league_id DROP NOT NULL;
ALTER TABLE public.fantasy_user_cosmetics
  ADD CONSTRAINT fantasy_user_cosmetics_league_id_fkey
  FOREIGN KEY (league_id) REFERENCES public.leagues(id) ON DELETE SET NULL;
DROP POLICY IF EXISTS fantasy_user_cosmetics_shared_account_read ON public.fantasy_user_cosmetics;
CREATE POLICY fantasy_user_cosmetics_owner_read ON public.fantasy_user_cosmetics
  FOR SELECT TO authenticated USING (user_id = auth.uid());
NOTIFY pgrst, 'reload schema';
