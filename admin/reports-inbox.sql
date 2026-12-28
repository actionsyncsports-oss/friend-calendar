-- =====================================================================
-- 118. Admin: one reports inbox (added 2026-12-28, Admin chat; app at /admin/).
--      Every report about a member's post, from every app, in one list for admins: map photos/GIFs (SQL 91),
--      Hometown notes (107), Gear and Makers listings (101/117) and Spots (111). For each item, admins either
--      keep it (it shows again and its reports so far are cleared) or take it down. Taking it down makes a photo
--      or spot private (the poster keeps their own copy), marks a listing removed, and deletes a Hometown note.
--      Every decision goes in admin_actions. This only reads other apps' tables and changes rows through
--      admin-only functions; their tables, policies and functions are untouched.
-- =====================================================================

-- Gear and Makers listings have no reviewed_at column of their own, so "kept" is recorded here.
CREATE TABLE IF NOT EXISTS public.as_report_reviews (
  kind        text NOT NULL CHECK (kind IN ('gear')),
  target_id   uuid NOT NULL,
  reviewed_at timestamptz NOT NULL DEFAULT now(),
  reviewed_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  PRIMARY KEY (kind, target_id)
);
ALTER TABLE public.as_report_reviews ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS as_report_reviews_admin ON public.as_report_reviews;
CREATE POLICY as_report_reviews_admin ON public.as_report_reviews FOR SELECT TO authenticated USING (public.as_is_admin());

-- The inbox: everything reported since its last review, most reports first.
-- held = hidden from everyone but its poster (photos, Hometown notes and Spots after 2 reports; Gear doesn't hide).
DROP FUNCTION IF EXISTS public.as_report_inbox();
CREATE FUNCTION public.as_report_inbox()
RETURNS TABLE (kind text, target_id uuid, owner_id uuid, owner_name text, title text, body text, place_name text,
               lat float8, lng float8, thumb text, status text, held boolean, reports int, reasons text[],
               first_report timestamptz, last_report timestamptz, posted_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT * FROM (
    -- Map photos and GIFs
    SELECT 'photo'::text, m.id, m.user_id, NULL::text,
           COALESCE(NULLIF(m.caption, ''), CASE WHEN m.kind = 'gif' THEN 'GIF' ELSE 'Photo' END),
           m.sport, m.place_name, m.lat, m.lng, COALESCE(m.thumb_path, m.path), m.privacy,
           count(*) >= 2, count(*)::int,
           array_agg(r.reason || COALESCE(': ' || NULLIF(r.note, ''), '') ORDER BY r.created_at DESC),
           min(r.created_at), max(r.created_at), m.created_at
      FROM public.map_media m
      JOIN public.map_media_reports r ON r.media_id = m.id AND r.created_at > COALESCE(m.reviewed_at, '-infinity'::timestamptz)
     GROUP BY m.id
    UNION ALL
    -- Hometown notes
    SELECT 'note', u.id, u.user_id, NULL,
           CASE u.kind WHEN 'going' THEN 'Heading out' WHEN 'doing' THEN 'Out now' WHEN 'did' THEN 'Just did' ELSE 'Note' END,
           u.body, u.place_name, u.lat, u.lng, NULL, u.privacy,
           count(*) >= 2, count(*)::int,
           array_remove(array_agg(NULLIF(r.reason, '') ORDER BY r.created_at DESC), NULL),
           min(r.created_at), max(r.created_at), u.created_at
      FROM public.as_updates u
      JOIN public.as_update_reports r ON r.update_id = u.id AND r.created_at > COALESCE(u.reviewed_at, '-infinity'::timestamptz)
     GROUP BY u.id
    UNION ALL
    -- Gear and Makers listings
    SELECT CASE WHEN to_jsonb(g) ->> 'kind' = 'maker' THEN 'maker' ELSE 'gear' END, g.id, g.seller_id, NULL,
           g.title, left(g.description, 400), g.town, g.lat, g.lng, g.photos -> 0 ->> 't', g.status,
           false, count(*)::int,
           array_agg(r.reason ORDER BY r.created_at DESC),
           min(r.created_at), max(r.created_at), g.created_at
      FROM public.gear_listings g
      LEFT JOIN public.as_report_reviews v ON v.kind = 'gear' AND v.target_id = g.id
      JOIN public.gear_reports r ON r.listing_id = g.id AND r.created_at > COALESCE(v.reviewed_at, '-infinity'::timestamptz)
     GROUP BY g.id, v.reviewed_at
    UNION ALL
    -- Spots
    SELECT 'spot', s.id, s.user_id, NULL,
           s.name, left(s.notes, 400), NULL, (s.s + s.n) / 2, (s.w + s.e) / 2, NULL, s.privacy,
           count(*) >= 2, count(*)::int,
           array_remove(array_agg(NULLIF(r.reason, '') ORDER BY r.created_at DESC), NULL),
           min(r.created_at), max(r.created_at), s.created_at
      FROM public.as_spots s
      JOIN public.as_spot_reports r ON r.spot_id = s.id AND r.created_at > COALESCE(s.reviewed_at, '-infinity'::timestamptz)
     GROUP BY s.id
  ) x (kind, target_id, owner_id, owner_name, title, body, place_name, lat, lng, thumb, status, held, reports, reasons, first_report, last_report, posted_at)
  WHERE COALESCE(public.as_is_admin(), false)
  ORDER BY x.reports DESC, x.last_report DESC
  LIMIT 300;
$$;
-- Fill in the poster's name (kept out of the UNION so each part stays simple).
CREATE OR REPLACE FUNCTION public.as_report_inbox_named()
RETURNS TABLE (kind text, target_id uuid, owner_id uuid, owner_name text, title text, body text, place_name text,
               lat float8, lng float8, thumb text, status text, held boolean, reports int, reasons text[],
               first_report timestamptz, last_report timestamptz, posted_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT i.kind, i.target_id, i.owner_id,
         COALESCE((SELECT public.as_person_name(p) FROM public.profiles p WHERE p.id = i.owner_id), 'An ActionSync member'),
         i.title, i.body, i.place_name, i.lat, i.lng, i.thumb, i.status, i.held, i.reports, i.reasons,
         i.first_report, i.last_report, i.posted_at
    FROM public.as_report_inbox() i;
$$;
REVOKE ALL ON FUNCTION public.as_report_inbox() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.as_report_inbox_named() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.as_report_inbox_named() TO authenticated;

-- Keep it or take it down. p_kind: photo | note | gear | maker | spot. p_action: keep | remove.
CREATE OR REPLACE FUNCTION public.as_report_resolve(p_kind text, p_id uuid, p_action text, p_note text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE n int := 0;
BEGIN
  IF NOT COALESCE(public.as_is_admin(), false) THEN RETURN jsonb_build_object('ok', false, 'error', 'Admins only.'); END IF;
  IF p_action NOT IN ('keep', 'remove') THEN RETURN jsonb_build_object('ok', false, 'error', 'Unknown action.'); END IF;
  IF p_kind = 'photo' THEN
    UPDATE public.map_media SET reviewed_at = now(), privacy = CASE WHEN p_action = 'remove' THEN 'private' ELSE privacy END WHERE id = p_id;
    GET DIAGNOSTICS n = ROW_COUNT;
  ELSIF p_kind = 'note' THEN
    IF p_action = 'remove' THEN DELETE FROM public.as_updates WHERE id = p_id;
    ELSE UPDATE public.as_updates SET reviewed_at = now() WHERE id = p_id; END IF;
    GET DIAGNOSTICS n = ROW_COUNT;
  ELSIF p_kind IN ('gear', 'maker') THEN
    IF p_action = 'remove' THEN UPDATE public.gear_listings SET status = 'removed' WHERE id = p_id;
    ELSE PERFORM 1 FROM public.gear_listings WHERE id = p_id; END IF;
    GET DIAGNOSTICS n = ROW_COUNT;
    IF n > 0 THEN
      INSERT INTO public.as_report_reviews (kind, target_id, reviewed_at, reviewed_by) VALUES ('gear', p_id, now(), auth.uid())
        ON CONFLICT (kind, target_id) DO UPDATE SET reviewed_at = now(), reviewed_by = auth.uid();
    END IF;
  ELSIF p_kind = 'spot' THEN
    UPDATE public.as_spots SET reviewed_at = now(), privacy = CASE WHEN p_action = 'remove' THEN 'private' ELSE privacy END WHERE id = p_id;
    GET DIAGNOSTICS n = ROW_COUNT;
  ELSE
    RETURN jsonb_build_object('ok', false, 'error', 'Unknown kind.');
  END IF;
  IF n = 0 THEN RETURN jsonb_build_object('ok', false, 'error', 'It’s gone already: the poster may have deleted it.'); END IF;
  INSERT INTO public.admin_actions (admin_id, action, target_type, target_id, reason)
  VALUES (auth.uid(), CASE WHEN p_action = 'keep' THEN 'report_keep' ELSE 'report_remove' END, p_kind, p_id::text, left(p_note, 400));
  RETURN jsonb_build_object('ok', true);
END $$;
REVOKE ALL ON FUNCTION public.as_report_resolve(text, uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.as_report_resolve(text, uuid, text, text) TO authenticated;
