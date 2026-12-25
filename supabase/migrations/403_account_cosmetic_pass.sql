-- The catalog and each choice belong to the account trail, independently of seasons.
CREATE TABLE public.account_pass_rewards (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reward_key text NOT NULL UNIQUE,
  house integer NOT NULL CHECK (house BETWEEN 1 AND 40),
  bonus_cosmetic_id uuid REFERENCES public.fantasy_cosmetics(id) ON DELETE SET NULL
);
CREATE TABLE public.account_pass_options (
  reward_id uuid NOT NULL REFERENCES public.account_pass_rewards(id) ON DELETE CASCADE,
  cosmetic_id uuid NOT NULL REFERENCES public.fantasy_cosmetics(id) ON DELETE CASCADE,
  PRIMARY KEY (reward_id, cosmetic_id)
);
CREATE TABLE public.account_pass_choices (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  reward_id uuid NOT NULL,
  cosmetic_id uuid NOT NULL,
  PRIMARY KEY (user_id, reward_id),
  FOREIGN KEY (reward_id, cosmetic_id) REFERENCES public.account_pass_options(reward_id, cosmetic_id)
);
CREATE TABLE public.account_pass_purchases (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  cosmetic_id uuid NOT NULL REFERENCES public.fantasy_cosmetics(id) ON DELETE CASCADE,
  price_points integer NOT NULL CHECK (price_points >= 0),
  PRIMARY KEY (user_id, cosmetic_id)
);
ALTER TABLE public.account_pass_rewards ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.account_pass_options ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.account_pass_choices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.account_pass_purchases ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.account_pass_rewards, public.account_pass_options,
  public.account_pass_choices, public.account_pass_purchases FROM PUBLIC, anon, authenticated;

WITH definitions AS MATERIALIZED (
  SELECT DISTINCT ON (r.reward_key) r.id, r.reward_key, r.house, r.bonus_cosmetic_id
  FROM public.fantasy_season_pass_rewards r
  WHERE r.reward_type = 'cosmetic_choice'
    AND EXISTS (SELECT 1 FROM public.fantasy_season_pass_reward_options o WHERE o.reward_id = r.id)
  ORDER BY r.reward_key, r.created_at DESC, r.id
), inserted AS (
  INSERT INTO public.account_pass_rewards (reward_key, house, bonus_cosmetic_id)
  SELECT reward_key, house, bonus_cosmetic_id FROM definitions
  RETURNING id, reward_key
)
INSERT INTO public.account_pass_options (reward_id, cosmetic_id)
SELECT i.id, o.cosmetic_id FROM inserted i
JOIN definitions d USING (reward_key)
JOIN public.fantasy_season_pass_reward_options o ON o.reward_id = d.id;

-- Carry forward earlier choices, including legacy options missing from the latest catalog.
INSERT INTO public.account_pass_options (reward_id, cosmetic_id)
SELECT DISTINCT target.id, choice.cosmetic_id
FROM public.fantasy_user_cosmetic_reward_choices choice
JOIN public.fantasy_season_pass_rewards old ON old.id = choice.reward_id
JOIN public.account_pass_rewards target USING (reward_key)
ON CONFLICT DO NOTHING;

WITH previous_choices AS (
  SELECT choice.user_id, target.id AS reward_id, choice.cosmetic_id, choice.selected_at, 0 AS priority
  FROM public.fantasy_user_cosmetic_reward_choices choice
  JOIN public.fantasy_season_pass_rewards old ON old.id = choice.reward_id
  JOIN public.account_pass_rewards target USING (reward_key)
  UNION ALL
  SELECT owned.user_id, target.id, owned.cosmetic_id, owned.acquired_at, 1
  FROM public.fantasy_user_cosmetics owned
  JOIN public.fantasy_season_pass_rewards old ON old.id = owned.source_reward_id
  JOIN public.account_pass_rewards target USING (reward_key)
  JOIN public.account_pass_options option ON option.reward_id = target.id AND option.cosmetic_id = owned.cosmetic_id
)
INSERT INTO public.account_pass_choices (user_id, reward_id, cosmetic_id)
SELECT DISTINCT ON (user_id, reward_id) user_id, reward_id, cosmetic_id
FROM previous_choices ORDER BY user_id, reward_id, priority, selected_at, cosmetic_id;

INSERT INTO public.account_pass_purchases (user_id, cosmetic_id, price_points)
SELECT user_id, cosmetic_id, min(price_points)
FROM public.fantasy_season_pass_shop_items
WHERE purchased_at IS NOT NULL
GROUP BY user_id, cosmetic_id;

REVOKE EXECUTE ON FUNCTION public.reset_my_test_pass_cosmetic_claims(uuid) FROM authenticated;

CREATE FUNCTION public.account_pass_totals(p_user uuid)
RETURNS TABLE (total integer, bonus integer, participations integer, spent integer)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH RECURSIVE lineups AS (
    SELECT e.source_round_id, max(e.houses) AS houses, bool_or(p.progression_mode = 'community') AS community
    FROM public.fantasy_season_pass_events e
    LEFT JOIN public.fantasy_season_passes p ON p.fantasy_season_id = e.fantasy_season_id AND p.user_id = e.user_id
    WHERE e.user_id = p_user AND e.event_type = 'valid_lineup' AND e.source_round_id IS NOT NULL
    GROUP BY e.source_round_id
  ), credits AS (
    SELECT coalesce(sum(houses), 0)::integer AS total, count(*) FILTER (WHERE community)::integer AS bonus
    FROM lineups
  ), athlete_rounds AS (
    SELECT row_number() OVER (ORDER BY r.date, r.number, r.id) AS position, greatest(stats.games, 0)::integer AS games
    FROM public.account_profiles a
    JOIN public.player_round_stats stats ON stats.player_id = a.player_id AND stats.games > 0
    JOIN public.rounds r ON r.id = stats.round_id AND r.round_type = 'official' AND r.status = 'finished'
    WHERE a.user_id = p_user AND EXISTS (
      SELECT 1 FROM public.fantasy_rounds fr
      JOIN public.fantasy_season_passes p ON p.fantasy_season_id = fr.fantasy_season_id
      WHERE fr.round_id = r.id AND p.user_id = p_user AND p.progression_mode = 'athlete'
    )
  ), cycle(position, remainder, bonus, participations) AS (
    SELECT 0::bigint, 0, 0, 0
    UNION ALL
    SELECT r.position, CASE WHEN c.remainder + r.games >= 5 THEN least(c.remainder + r.games - 5, 4)
             ELSE c.remainder + r.games END,
           c.bonus + CASE WHEN c.remainder + r.games >= 5 THEN 1 ELSE 0 END, c.participations + r.games
    FROM cycle c JOIN athlete_rounds r ON r.position = c.position + 1
  )
  SELECT credits.total, credits.bonus + cycle.bonus + CASE WHEN credits.total >= 40 THEN 5 ELSE 0 END, cycle.participations,
    coalesce((SELECT sum(p.price_points)::integer FROM public.account_pass_purchases p WHERE p.user_id = p_user), 0)
  FROM credits CROSS JOIN (SELECT * FROM cycle ORDER BY position DESC LIMIT 1) cycle;

$$;

CREATE FUNCTION public.account_pass_shop_options(p_user uuid, p_progress integer)
RETURNS TABLE (cosmetic_id uuid, house integer, price integer)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT item.id, min(r.house), public.fantasy_pass_shop_price(item.rarity)
  FROM public.account_pass_rewards r
  JOIN public.account_pass_options o ON o.reward_id = r.id
  JOIN public.fantasy_cosmetics item ON item.id = o.cosmetic_id
  LEFT JOIN public.account_pass_choices choice ON choice.reward_id = r.id AND choice.user_id = p_user
  WHERE ((choice.cosmetic_id IS NOT NULL AND choice.cosmetic_id <> item.id)
      OR (r.reward_key = 'pass-shop-pitch-40' AND p_progress >= 40))
    AND NOT EXISTS (SELECT 1 FROM public.fantasy_user_cosmetics owned
      WHERE owned.user_id = p_user AND owned.cosmetic_id = item.id)
  GROUP BY item.id, item.rarity;
$$;

CREATE FUNCTION public.read_account_pass(p_details boolean DEFAULT true) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE viewer uuid := auth.uid(); tally record; result jsonb;
BEGIN
  IF viewer IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO tally FROM public.account_pass_totals(viewer);
  result := to_jsonb(tally);
  IF NOT p_details THEN RETURN result; END IF;
  RETURN result || jsonb_build_object(
    'rewards', coalesce((SELECT jsonb_agg(jsonb_build_object(
      'id', r.id, 'house', r.house, 'reward_key', r.reward_key, 'reward_type', 'cosmetic_choice',
      'card_tier', NULL, 'bonus', to_jsonb(bonus), 'selected', choice.cosmetic_id,
      'options', (SELECT jsonb_agg(jsonb_build_object('cosmetic', to_jsonb(item)) ORDER BY item.name)
        FROM public.account_pass_options o JOIN public.fantasy_cosmetics item ON item.id = o.cosmetic_id
        WHERE o.reward_id = r.id)
    ) ORDER BY r.house, r.reward_key)
    FROM public.account_pass_rewards r
    LEFT JOIN public.fantasy_cosmetics bonus ON bonus.id = r.bonus_cosmetic_id
    LEFT JOIN public.account_pass_choices choice ON choice.reward_id = r.id AND choice.user_id = viewer
    WHERE r.reward_key <> 'pass-shop-pitch-40'), '[]'::jsonb),
    'shop', coalesce((SELECT jsonb_agg(jsonb_build_object(
      'id', o.cosmetic_id, 'house', o.house, 'price', o.price, 'cosmetic', to_jsonb(item)
    ) ORDER BY o.house, item.name)
    FROM public.account_pass_shop_options(viewer, tally.total) o
    JOIN public.fantasy_cosmetics item ON item.id = o.cosmetic_id), '[]'::jsonb),
    'started', EXISTS (SELECT 1 FROM public.account_pass_choices WHERE user_id = viewer),
    'events', coalesce((SELECT jsonb_agg(to_jsonb(recent) ORDER BY recent."roundDate" DESC, recent.id)
      FROM (
        SELECT DISTINCT ON (r.id) r.id, 'valid_lineup' AS "eventType", e.houses, r.id AS "roundId",
          r.number AS "roundNumber", r.date AS "roundDate", e.created_at AS "createdAt", l.name AS "leagueName"
        FROM (SELECT * FROM public.fantasy_season_pass_events
          WHERE user_id = viewer AND event_type = 'valid_lineup' AND source_round_id IS NOT NULL
          ORDER BY (metadata->>'roundDate') DESC NULLS LAST, created_at DESC LIMIT 16) e
        JOIN public.rounds r ON r.id = e.source_round_id JOIN public.leagues l ON l.id = r.league_id
        ORDER BY r.id, e.houses DESC
      ) recent), '[]'::jsonb)
  );
END;
$$;

CREATE FUNCTION public.claim_account_pass_cosmetic(p_reward uuid, p_cosmetic uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE viewer uuid := auth.uid(); reward public.account_pass_rewards; chosen uuid;
BEGIN
  IF viewer IS NULL THEN RAISE EXCEPTION 'Entre para resgatar sua recompensa.'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(viewer::text, 87633));
  SELECT * INTO reward FROM public.account_pass_rewards WHERE id = p_reward AND reward_key <> 'pass-shop-pitch-40';
  IF NOT FOUND OR NOT EXISTS (SELECT 1 FROM public.account_pass_options
    WHERE reward_id = p_reward AND cosmetic_id = p_cosmetic) THEN
    RAISE EXCEPTION 'Recompensa inválida.';
  END IF;
  SELECT cosmetic_id INTO chosen FROM public.account_pass_choices WHERE user_id = viewer AND reward_id = p_reward;
  IF FOUND THEN
    IF chosen = p_cosmetic THEN RETURN true; END IF;
    RAISE EXCEPTION 'Essa recompensa já foi escolhida.';
  END IF;
  IF (SELECT total FROM public.account_pass_totals(viewer)) < reward.house THEN
    RAISE EXCEPTION 'Essa casa ainda não foi desbloqueada.';
  END IF;
  INSERT INTO public.account_pass_choices (user_id, reward_id, cosmetic_id) VALUES (viewer, p_reward, p_cosmetic);
  INSERT INTO public.fantasy_user_cosmetics (user_id, cosmetic_id)
  SELECT viewer, item FROM unnest(ARRAY[p_cosmetic, reward.bonus_cosmetic_id]) AS item WHERE item IS NOT NULL
  ON CONFLICT (user_id, cosmetic_id) DO NOTHING;
  RETURN true;
END;
$$;

CREATE FUNCTION public.buy_account_pass_cosmetic(p_cosmetic uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE viewer uuid := auth.uid(); tally record; cost integer;
BEGIN
  IF viewer IS NULL THEN RAISE EXCEPTION 'Entre para usar a loja.'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(viewer::text, 87633));
  IF EXISTS (SELECT 1 FROM public.fantasy_user_cosmetics WHERE user_id = viewer AND cosmetic_id = p_cosmetic) THEN RETURN true; END IF;
  SELECT * INTO tally FROM public.account_pass_totals(viewer);
  SELECT price INTO cost FROM public.account_pass_shop_options(viewer, tally.total) WHERE cosmetic_id = p_cosmetic;
  IF NOT FOUND THEN RAISE EXCEPTION 'Item indisponível na loja.'; END IF;
  IF greatest(tally.total - 40, 0) + tally.bonus - tally.spent < cost THEN
    RAISE EXCEPTION 'Pontos extras insuficientes.';
  END IF;
  INSERT INTO public.account_pass_purchases VALUES (viewer, p_cosmetic, cost);
  INSERT INTO public.fantasy_user_cosmetics (user_id, cosmetic_id) VALUES (viewer, p_cosmetic)
    ON CONFLICT (user_id, cosmetic_id) DO NOTHING;
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.account_pass_totals(uuid), public.account_pass_shop_options(uuid, integer),
  public.read_account_pass(boolean), public.claim_account_pass_cosmetic(uuid, uuid),
  public.buy_account_pass_cosmetic(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.read_account_pass(boolean), public.claim_account_pass_cosmetic(uuid, uuid),
  public.buy_account_pass_cosmetic(uuid) TO authenticated;
REVOKE EXECUTE ON FUNCTION public.claim_fantasy_pass_cosmetic(uuid, uuid),
  public.purchase_fantasy_pass_shop_item(uuid) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.claim_fantasy_pass_cosmetic(uuid, uuid),
  public.purchase_fantasy_pass_shop_item(uuid) TO service_role;
NOTIFY pgrst, 'reload schema';
