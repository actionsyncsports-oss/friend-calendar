-- =====================================================================
-- 111. Spot setup (added 2026-12-27, Spot setup chat; app at /spots/).
--   Your own spots: an area, lines (trails / runs / routes), bail-out routes,
--   picking (mushrooms, berries) and fishing spots, pins.
--   A spot is a folder; everything drawn is an item in as_spot_items.
--   Privacy: private (just me) | crew (friends) | groups (picked crews) | public.
--   An item can only be the same as its spot or tighter (both must let you in).
--   Picking and fishing start private (the app sets it). "fuzz" = others only
--   ever get a ~1 km blurred dot, never the real shape (not even through the table).
--   Shapes are point lists pts = [[lat,lng],...] (no PostGIS); bbox kept by triggers.
--   Never farmed or sold: no analytics on these tables.
-- =====================================================================
CREATE TABLE IF NOT EXISTS public.as_spots (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  name         text NOT NULL CHECK (char_length(trim(name)) BETWEEN 1 AND 80),
  sports       text[] NOT NULL DEFAULT '{}' CHECK (cardinality(sports) <= 12),
  notes        text CHECK (char_length(notes) <= 2000),
  privacy      text NOT NULL DEFAULT 'private' CHECK (privacy IN ('private', 'crew', 'groups', 'public')),
  share_groups uuid[] NOT NULL DEFAULT '{}' CHECK (cardinality(share_groups) <= 10),
  official     boolean NOT NULL DEFAULT false,   -- set by the server: public + approved business/club account
  s float8, w float8, n float8, e float8,         -- extent of the items others may see exactly
  reviewed_at  timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS as_spots_user_idx ON public.as_spots (user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS as_spots_box_idx  ON public.as_spots (s, n, w, e) WHERE privacy <> 'private';

CREATE TABLE IF NOT EXISTS public.as_spot_items (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  spot_id    uuid NOT NULL REFERENCES public.as_spots(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  kind       text NOT NULL CHECK (kind IN ('area', 'line', 'bailout', 'picking', 'fishing', 'pin')),
  shape      text NOT NULL CHECK (shape IN ('point', 'line', 'polygon')),
  name       text CHECK (char_length(name) <= 80),
  pts        jsonb NOT NULL CHECK (jsonb_typeof(pts) = 'array' AND jsonb_array_length(pts) BETWEEN 1 AND 3000),
  props      jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(props) = 'object' AND octet_length(props::text) <= 8000),
  privacy    text NOT NULL DEFAULT 'same' CHECK (privacy IN ('same', 'private', 'crew', 'groups')),
  fuzz       boolean NOT NULL DEFAULT false,
  length_m   float8,
  s float8, w float8, n float8, e float8,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS as_spot_items_spot_idx ON public.as_spot_items (spot_id);
CREATE INDEX IF NOT EXISTS as_spot_items_box_idx  ON public.as_spot_items (s, n, w, e);

CREATE TABLE IF NOT EXISTS public.as_spot_reports (
  spot_id     uuid NOT NULL REFERENCES public.as_spots(id) ON DELETE CASCADE,
  reporter_id uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  reason      text CHECK (char_length(reason) <= 200),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (spot_id, reporter_id)
);
ALTER TABLE public.as_spots        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.as_spot_items   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.as_spot_reports ENABLE ROW LEVEL SECURITY;

-- Can the signed-in person see something owned by p_owner at this level?
CREATE OR REPLACE FUNCTION public.as_spot_vis_ok(p_owner uuid, p_privacy text, p_groups uuid[])
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT p_owner = auth.uid()
      OR p_privacy = 'public'
      OR (auth.uid() IS NOT NULL AND p_privacy = 'crew' AND public.fc_are_friends(auth.uid(), p_owner))
      OR (auth.uid() IS NOT NULL AND p_privacy = 'groups' AND (
            EXISTS (SELECT 1 FROM public.crew_group_members m WHERE m.member_id = auth.uid() AND m.group_id = ANY(p_groups))
         OR EXISTS (SELECT 1 FROM public.crew_groups g WHERE g.owner_id = auth.uid() AND g.id = ANY(p_groups))));
$$;
REVOKE ALL ON FUNCTION public.as_spot_vis_ok(uuid, text, uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.as_spot_vis_ok(uuid, text, uuid[]) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.as_spot_report_count(p_id uuid)
RETURNS int LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT count(*)::int FROM public.as_spot_reports r JOIN public.as_spots s ON s.id = r.spot_id
   WHERE r.spot_id = p_id AND r.created_at > COALESCE(s.reviewed_at, '-infinity'::timestamptz);
$$;
REVOKE ALL ON FUNCTION public.as_spot_report_count(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.as_spot_report_count(uuid) TO anon, authenticated;

-- Can the signed-in person see this spot (not counting items)?
CREATE OR REPLACE FUNCTION public.as_spot_can_see(p_spot uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.as_spots s WHERE s.id = p_spot
     AND (s.user_id = auth.uid() OR public.as_is_admin()
          OR (public.as_spot_vis_ok(s.user_id, s.privacy, s.share_groups) AND public.as_spot_report_count(s.id) < 2)));
$$;
REVOKE ALL ON FUNCTION public.as_spot_can_see(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.as_spot_can_see(uuid) TO anon, authenticated;

-- Is an item (in a spot you can see) open to you exactly? 'same' follows the spot.
CREATE OR REPLACE FUNCTION public.as_spot_item_ok(p_spot uuid, p_owner uuid, p_privacy text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT p_owner = auth.uid() OR (public.as_spot_can_see(p_spot) AND (p_privacy = 'same'
      OR public.as_spot_vis_ok(p_owner, p_privacy, (SELECT share_groups FROM public.as_spots WHERE id = p_spot))));
$$;
REVOKE ALL ON FUNCTION public.as_spot_item_ok(uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.as_spot_item_ok(uuid, uuid, text) TO anon, authenticated;

-- Spot rules on save: owner fixed, crews must be yours or ones you're in, official is the server's call, limits.
CREATE OR REPLACE FUNCTION public.as_spots_before()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.user_id := auth.uid();
    IF (SELECT count(*) FROM public.as_spots WHERE user_id = NEW.user_id) >= 300 THEN
      RAISE EXCEPTION 'You have 300 spots already. Delete a few first.';
    END IF;
  ELSE
    NEW.user_id := OLD.user_id; NEW.created_at := OLD.created_at;
    IF NOT public.as_is_admin() THEN NEW.reviewed_at := OLD.reviewed_at; END IF;
  END IF;
  IF NEW.privacy <> 'groups' THEN NEW.share_groups := '{}'; END IF;
  IF EXISTS (SELECT 1 FROM unnest(NEW.share_groups) gid
              WHERE NOT EXISTS (SELECT 1 FROM public.crew_groups g WHERE g.id = gid AND g.owner_id = NEW.user_id)
                AND NOT EXISTS (SELECT 1 FROM public.crew_group_members m WHERE m.group_id = gid AND m.member_id = NEW.user_id)) THEN
    RAISE EXCEPTION 'You can only share with crews you are in.';
  END IF;
  NEW.official := NEW.privacy = 'public' AND EXISTS (SELECT 1 FROM public.profiles p
                   WHERE p.id = NEW.user_id AND p.kind = 'business' AND COALESCE(p.verified, false));
  NEW.updated_at := now();
  RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS as_spots_before ON public.as_spots;
CREATE TRIGGER as_spots_before BEFORE INSERT OR UPDATE ON public.as_spots FOR EACH ROW EXECUTE FUNCTION public.as_spots_before();

-- Item rules on save: same owner as the spot, box from the points, limits.
CREATE OR REPLACE FUNCTION public.as_spot_items_before()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE bad int;
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.user_id := auth.uid();
    IF NOT EXISTS (SELECT 1 FROM public.as_spots WHERE id = NEW.spot_id AND user_id = NEW.user_id) THEN
      RAISE EXCEPTION 'Not your spot.';
    END IF;
    IF (SELECT count(*) FROM public.as_spot_items WHERE spot_id = NEW.spot_id) >= 400 THEN
      RAISE EXCEPTION 'A spot holds 400 things at most.';
    END IF;
  ELSE
    NEW.user_id := OLD.user_id; NEW.spot_id := OLD.spot_id; NEW.created_at := OLD.created_at;
  END IF;
  SELECT count(*) INTO bad FROM jsonb_array_elements(NEW.pts) p
   WHERE jsonb_typeof(p) <> 'array' OR jsonb_array_length(p) <> 2
      OR jsonb_typeof(p->0) <> 'number' OR jsonb_typeof(p->1) <> 'number'
      OR (p->>0)::float8 NOT BETWEEN -90 AND 90 OR (p->>1)::float8 NOT BETWEEN -180 AND 180;
  IF bad > 0 THEN RAISE EXCEPTION 'Points must be [lat, lng].'; END IF;
  IF (NEW.shape = 'point' AND jsonb_array_length(NEW.pts) <> 1) OR (NEW.shape = 'line' AND jsonb_array_length(NEW.pts) < 2)
     OR (NEW.shape = 'polygon' AND jsonb_array_length(NEW.pts) < 3) THEN
    RAISE EXCEPTION 'Not enough points for that shape.';
  END IF;
  SELECT min((p->>0)::float8), min((p->>1)::float8), max((p->>0)::float8), max((p->>1)::float8)
    INTO NEW.s, NEW.w, NEW.n, NEW.e FROM jsonb_array_elements(NEW.pts) p;
  NEW.updated_at := now();
  RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS as_spot_items_before ON public.as_spot_items;
CREATE TRIGGER as_spot_items_before BEFORE INSERT OR UPDATE ON public.as_spot_items FOR EACH ROW EXECUTE FUNCTION public.as_spot_items_before();

-- The spot's box = items that follow the spot and aren't blurred (so a box never gives away a hidden stash).
CREATE OR REPLACE FUNCTION public.as_spot_items_after()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE sid uuid := COALESCE(NEW.spot_id, OLD.spot_id);
BEGIN
  UPDATE public.as_spots sp SET s = b.s, w = b.w, n = b.n, e = b.e, updated_at = now()
    FROM (SELECT min(i.s) s, min(i.w) w, max(i.n) n, max(i.e) e FROM public.as_spot_items i
           WHERE i.spot_id = sid AND i.privacy = 'same' AND NOT i.fuzz) b
   WHERE sp.id = sid;
  RETURN NULL;
END; $$;
DROP TRIGGER IF EXISTS as_spot_items_after ON public.as_spot_items;
CREATE TRIGGER as_spot_items_after AFTER INSERT OR UPDATE OR DELETE ON public.as_spot_items FOR EACH ROW EXECUTE FUNCTION public.as_spot_items_after();

DROP POLICY IF EXISTS as_spots_read ON public.as_spots;
CREATE POLICY as_spots_read ON public.as_spots FOR SELECT TO anon, authenticated USING (user_id = auth.uid() OR public.as_spot_can_see(id));
DROP POLICY IF EXISTS as_spots_insert ON public.as_spots;
CREATE POLICY as_spots_insert ON public.as_spots FOR INSERT TO authenticated WITH CHECK (user_id = auth.uid());
DROP POLICY IF EXISTS as_spots_update ON public.as_spots;
CREATE POLICY as_spots_update ON public.as_spots FOR UPDATE TO authenticated
  USING (user_id = auth.uid() OR public.as_is_admin()) WITH CHECK (user_id = auth.uid() OR public.as_is_admin());
DROP POLICY IF EXISTS as_spots_delete ON public.as_spots;
CREATE POLICY as_spots_delete ON public.as_spots FOR DELETE TO authenticated USING (user_id = auth.uid() OR public.as_is_admin());
REVOKE ALL ON public.as_spots FROM anon;
GRANT SELECT ON public.as_spots TO anon;
GRANT SELECT, INSERT, DELETE ON public.as_spots TO authenticated;
GRANT UPDATE (name, sports, notes, privacy, share_groups, reviewed_at) ON public.as_spots TO authenticated;

-- Blurred items never come back from the table to anyone but the owner (the RPCs hand out the blurred dot).
DROP POLICY IF EXISTS as_spot_items_read ON public.as_spot_items;
CREATE POLICY as_spot_items_read ON public.as_spot_items FOR SELECT TO anon, authenticated
  USING (user_id = auth.uid() OR (NOT fuzz AND public.as_spot_item_ok(spot_id, user_id, privacy)));
DROP POLICY IF EXISTS as_spot_items_insert ON public.as_spot_items;
CREATE POLICY as_spot_items_insert ON public.as_spot_items FOR INSERT TO authenticated WITH CHECK (user_id = auth.uid());
DROP POLICY IF EXISTS as_spot_items_update ON public.as_spot_items;
CREATE POLICY as_spot_items_update ON public.as_spot_items FOR UPDATE TO authenticated USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
DROP POLICY IF EXISTS as_spot_items_delete ON public.as_spot_items;
CREATE POLICY as_spot_items_delete ON public.as_spot_items FOR DELETE TO authenticated USING (user_id = auth.uid() OR public.as_is_admin());
REVOKE ALL ON public.as_spot_items FROM anon;
GRANT SELECT ON public.as_spot_items TO anon;
GRANT SELECT, INSERT, DELETE ON public.as_spot_items TO authenticated;
GRANT UPDATE (kind, shape, name, pts, props, privacy, fuzz, length_m) ON public.as_spot_items TO authenticated;

DROP POLICY IF EXISTS as_spot_reports_insert ON public.as_spot_reports;
CREATE POLICY as_spot_reports_insert ON public.as_spot_reports FOR INSERT TO authenticated
  WITH CHECK (reporter_id = auth.uid() AND public.as_spot_can_see(spot_id)
              AND EXISTS (SELECT 1 FROM public.as_spots s WHERE s.id = spot_id AND s.user_id <> auth.uid()));
DROP POLICY IF EXISTS as_spot_reports_read ON public.as_spot_reports;
CREATE POLICY as_spot_reports_read ON public.as_spot_reports FOR SELECT TO authenticated USING (reporter_id = auth.uid() OR public.as_is_admin());
REVOKE ALL ON public.as_spot_reports FROM anon;
GRANT SELECT, INSERT ON public.as_spot_reports TO authenticated;

-- One item as others see it: blurred items become one dot snapped to a ~1 km grid, no notes.
CREATE OR REPLACE FUNCTION public.as_spot_item_out(i public.as_spot_items)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE WHEN i.fuzz AND i.user_id IS DISTINCT FROM auth.uid() THEN
    jsonb_build_object('id', i.id, 'spot_id', i.spot_id, 'kind', i.kind, 'shape', 'point', 'name', i.name, 'fuzz', true,
      'pts', jsonb_build_array(jsonb_build_array(round(((i.s + i.n) / 2)::numeric, 2), round(((i.w + i.e) / 2)::numeric, 2))),
      'props', (i.props - 'notes' - 'access'), 'privacy', i.privacy, 'length_m', NULL)
  ELSE
    jsonb_build_object('id', i.id, 'spot_id', i.spot_id, 'kind', i.kind, 'shape', i.shape, 'name', i.name, 'fuzz', i.fuzz,
      'pts', i.pts, 'props', i.props, 'privacy', i.privacy, 'length_m', i.length_m)
  END;
$$;
REVOKE ALL ON FUNCTION public.as_spot_item_out(public.as_spot_items) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.as_spot_item_out(public.as_spot_items) TO anon, authenticated;

-- One spot with what you may see of it (spot page /spots/?s=<id>; public ones work signed out).
DROP FUNCTION IF EXISTS public.as_spot_get(uuid);
CREATE FUNCTION public.as_spot_get(p_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE WHEN NOT public.as_spot_can_see(p_id) THEN NULL ELSE
    jsonb_build_object(
      'spot', (SELECT jsonb_build_object('id', s.id, 'user_id', s.user_id, 'who', public.as_person_name(p), 'name', s.name,
                 'sports', s.sports, 'notes', s.notes, 'privacy', s.privacy, 'official', s.official,
                 'mine', s.user_id = auth.uid(), 'friend', auth.uid() IS NOT NULL AND public.fc_are_friends(auth.uid(), s.user_id),
                 'updated_at', s.updated_at, 's', s.s, 'w', s.w, 'n', s.n, 'e', s.e)
                 FROM public.as_spots s LEFT JOIN public.profiles p ON p.id = s.user_id WHERE s.id = p_id),
      'items', COALESCE((SELECT jsonb_agg(public.as_spot_item_out(i) ORDER BY i.created_at)
                 FROM public.as_spot_items i WHERE i.spot_id = p_id AND public.as_spot_item_ok(i.spot_id, i.user_id, i.privacy)), '[]'::jsonb))
  END;
$$;
REVOKE ALL ON FUNCTION public.as_spot_get(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.as_spot_get(uuid) TO anon, authenticated;

-- What's in a map box: spots plus their items you may see (for /spots/ and, later, the Outdoors map).
-- p_mine = false leaves out your own (the map can ask for everyone's but yours, or all).
DROP FUNCTION IF EXISTS public.as_spots_in_view(float8, float8, float8, float8, boolean);
CREATE FUNCTION public.as_spots_in_view(s float8, w float8, n float8, e float8, p_mine boolean DEFAULT true)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH it AS (
    SELECT i AS r, i.spot_id FROM public.as_spot_items i
     WHERE (CASE WHEN i.fuzz AND i.user_id IS DISTINCT FROM auth.uid()
                 -- blurred: match on the blurred dot only, so tiny boxes can't trace the real shape
                 THEN round(((i.s + i.n) / 2)::numeric, 2) BETWEEN as_spots_in_view.s AND as_spots_in_view.n
                  AND round(((i.w + i.e) / 2)::numeric, 2) BETWEEN as_spots_in_view.w AND as_spots_in_view.e
                 ELSE i.n >= as_spots_in_view.s AND i.s <= as_spots_in_view.n AND i.e >= as_spots_in_view.w AND i.w <= as_spots_in_view.e END)
       AND (p_mine OR i.user_id IS DISTINCT FROM auth.uid())
       AND public.as_spot_item_ok(i.spot_id, i.user_id, i.privacy)
     LIMIT 2000
  ), sp AS (
    SELECT DISTINCT spot_id FROM it
  )
  SELECT jsonb_build_object(
    'spots', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name, 'sports', x.sports, 'privacy', x.privacy,
               'official', x.official, 'who', public.as_person_name(p), 'mine', x.user_id = auth.uid(),
               'friend', auth.uid() IS NOT NULL AND public.fc_are_friends(auth.uid(), x.user_id)))
               FROM public.as_spots x JOIN sp ON sp.spot_id = x.id LEFT JOIN public.profiles p ON p.id = x.user_id), '[]'::jsonb),
    'items', COALESCE((SELECT jsonb_agg(public.as_spot_item_out(it.r)) FROM it), '[]'::jsonb));
$$;
REVOKE ALL ON FUNCTION public.as_spots_in_view(float8, float8, float8, float8, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.as_spots_in_view(float8, float8, float8, float8, boolean) TO anon, authenticated;
