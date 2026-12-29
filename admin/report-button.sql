-- =====================================================================
-- 135. One Report button for every app (added 2026-12-29, Admin chat; plan in boardroom/report-plan.md).
--      as_report(kind, id, reason, detail, quote, msg_key) is the one call every app makes (through
--      ASReport.open in actionsync-auth.js, added later by Map). It writes into the report tables that
--      already exist, so their auto-hide keeps working:
--        photo -> map_media_reports, note -> as_update_reports, gear/maker -> gear_reports, spot -> as_spot_reports.
--      The new kinds go into the older general table, flags:
--        profile (a member's profile), message (a chat message), event, special, bounty (business pages).
--      Rules: signed in only; you can't report your own thing; one report per person per item (reporting
--      again updates it); at most 20 new reports per person per day; reporters never see anyone's reports.
--      Chat messages are end-to-end encrypted, so the reporter's phone attaches that one message's words
--      (quote) and, once Chat supports it, that one message's key (msg_key) so Admin can check the words.
--      Admin's inbox (SQL 118) now also lists profiles, messages, events, specials and bounties, and
--      as_report_resolve handles them. Every decision tells each reporter "thanks, handled"
--      (as_report_outcomes, read with as_my_report_updates()), never who decided.
--      Replaces as_report_inbox, as_report_inbox_named and as_report_resolve (p_id is text now: event,
--      bounty and message ids aren't uuids). Nothing in the apps changes until they call as_report.
--      Chat messages: the reporter's phone sends that one message's own unlock key (msg_key). Admin's page opens
--      the stored locked message with it, so the words are checked, and only that one message can be opened.
--      Suspend (user's pick, Q49): as_admin_suspend / as_admin_unsuspend set Supabase Auth's banned_until on the
--      account and sign out its sessions, so a suspended person can't sign in to any app. Admins can't be
--      suspended. Every suspension is kept in as_suspensions and the admin log.
--      Safe to run again.
-- =====================================================================

-- Chat-message reports carry the words (and later the message key) the reporter's phone attached.
ALTER TABLE public.flags ADD COLUMN IF NOT EXISTS quote   text;
ALTER TABLE public.flags ADD COLUMN IF NOT EXISTS msg_key text;

-- "Thanks, handled": one row per reporter per decision. Only the reporter reads it, through as_my_report_updates.
CREATE TABLE IF NOT EXISTS public.as_report_outcomes (
  id          bigserial PRIMARY KEY,
  reporter_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  kind        text NOT NULL,
  target_id   text NOT NULL,
  label       text,
  outcome     text NOT NULL CHECK (outcome IN ('removed', 'kept')),
  handled_at  timestamptz NOT NULL DEFAULT now(),
  seen_at     timestamptz
);
CREATE INDEX IF NOT EXISTS as_report_outcomes_reporter_idx ON public.as_report_outcomes (reporter_id, handled_at DESC);
ALTER TABLE public.as_report_outcomes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.as_report_outcomes FROM anon, authenticated;

-- ---- The one call every app makes ----
CREATE OR REPLACE FUNCTION public.as_report(p_kind text, p_id text, p_reason text, p_detail text DEFAULT NULL,
  p_quote text DEFAULT NULL, p_msg_key text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := auth.uid(); owner uuid; found boolean := false; today int; why text; detail text; label text; mr text;
BEGIN
  IF uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'error', 'Sign in to report something.'); END IF;
  IF p_reason NOT IN ('spam', 'scam', 'harassment', 'dangerous', 'private_info', 'sexual', 'impersonation', 'illegal', 'wrong', 'other') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Pick a reason.');
  END IF;
  detail := NULLIF(left(trim(COALESCE(p_detail, '')), 300), '');
  IF p_reason = 'other' AND detail IS NULL THEN RETURN jsonb_build_object('ok', false, 'error', 'Say a few words about what’s wrong.'); END IF;
  IF p_kind NOT IN ('photo', 'note', 'gear', 'maker', 'spot', 'profile', 'message', 'event', 'special', 'bounty') OR p_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'That can’t be reported.');
  END IF;

  -- Whose is it (and does it exist)? Chat messages: only people in that chat can report them.
  BEGIN
    IF p_kind = 'photo' THEN SELECT user_id, true INTO owner, found FROM public.map_media WHERE id = p_id::uuid;
    ELSIF p_kind = 'note' THEN SELECT user_id, true INTO owner, found FROM public.as_updates WHERE id = p_id::uuid;
    ELSIF p_kind IN ('gear', 'maker') THEN SELECT seller_id, true INTO owner, found FROM public.gear_listings WHERE id = p_id::uuid;
    ELSIF p_kind = 'spot' THEN SELECT user_id, true INTO owner, found FROM public.as_spots WHERE id = p_id::uuid;
    ELSIF p_kind = 'profile' THEN SELECT id, true INTO owner, found FROM public.profiles WHERE id = p_id::uuid;
    ELSIF p_kind = 'message' THEN
      SELECT m.from_user_id, true INTO owner, found FROM public.friend_calendar_messages m JOIN public.friend_calendar_threads t ON t.id = m.thread_id
       WHERE m.id = p_id AND NOT COALESCE(m.sys, false) AND t.member_ids @> jsonb_build_array(uid::text);
    ELSIF p_kind IN ('event', 'special') THEN SELECT by_user_id, true INTO owner, found FROM public.friend_calendar_events WHERE id = p_id AND COALESCE(public, false);
    ELSIF p_kind = 'bounty' THEN SELECT by_user_id, true INTO owner, found FROM public.friend_calendar_bounties WHERE id = p_id;
    END IF;
  EXCEPTION WHEN invalid_text_representation THEN found := false;
  END;
  IF NOT COALESCE(found, false) THEN RETURN jsonb_build_object('ok', false, 'error', 'We couldn’t find that. It may have been deleted already.'); END IF;
  IF owner = uid THEN RETURN jsonb_build_object('ok', false, 'error', 'That’s yours, so you can edit or delete it instead.'); END IF;

  -- At most 20 new reports a day (reporting the same thing again doesn't count).
  SELECT (SELECT count(*) FROM public.map_media_reports WHERE user_id = uid AND created_at > now() - interval '1 day')
       + (SELECT count(*) FROM public.as_update_reports WHERE reporter_id = uid AND created_at > now() - interval '1 day')
       + (SELECT count(*) FROM public.gear_reports      WHERE reporter_id = uid AND created_at > now() - interval '1 day')
       + (SELECT count(*) FROM public.as_spot_reports   WHERE reporter_id = uid AND created_at > now() - interval '1 day')
       + (SELECT count(*) FROM public.flags             WHERE reporter_id = uid AND created_at > now() - interval '1 day')
    INTO today;
  IF today >= 20 THEN RETURN jsonb_build_object('ok', false, 'error', 'That’s a lot of reports today. We’ll look at what you’ve sent.'); END IF;

  label := CASE p_reason WHEN 'spam' THEN 'Spam' WHEN 'scam' THEN 'Scam or fraud' WHEN 'harassment' THEN 'Harassment or hate'
    WHEN 'dangerous' THEN 'Dangerous or wrong safety info' WHEN 'private_info' THEN 'Private info about someone' WHEN 'sexual' THEN 'Sexual content'
    WHEN 'impersonation' THEN 'Pretending to be someone' WHEN 'illegal' THEN 'Stolen or illegal' WHEN 'wrong' THEN 'Out of date or wrong' ELSE 'Something else' END;
  why := left(label || COALESCE(': ' || detail, ''), 200);

  IF p_kind = 'photo' THEN
    mr := CASE p_reason WHEN 'spam' THEN 'spam' WHEN 'scam' THEN 'spam' WHEN 'harassment' THEN 'harassment' WHEN 'private_info' THEN 'privacy'
                        WHEN 'sexual' THEN 'inappropriate' WHEN 'wrong' THEN 'not_here' ELSE 'other' END;
    INSERT INTO public.map_media_reports (media_id, user_id, reason, note) VALUES (p_id::uuid, uid, mr, left(CASE WHEN mr = 'other' AND p_reason <> 'other' THEN why ELSE detail END, 300))
      ON CONFLICT (media_id, user_id) DO UPDATE SET reason = EXCLUDED.reason, note = EXCLUDED.note, created_at = now();
  ELSIF p_kind = 'note' THEN
    INSERT INTO public.as_update_reports (update_id, reporter_id, reason) VALUES (p_id::uuid, uid, why)
      ON CONFLICT (update_id, reporter_id) DO UPDATE SET reason = EXCLUDED.reason, created_at = now();
  ELSIF p_kind IN ('gear', 'maker') THEN
    INSERT INTO public.gear_reports (listing_id, reporter_id, reason) VALUES (p_id::uuid, uid, why)
      ON CONFLICT (listing_id, reporter_id) DO UPDATE SET reason = EXCLUDED.reason, created_at = now();
  ELSIF p_kind = 'spot' THEN
    INSERT INTO public.as_spot_reports (spot_id, reporter_id, reason) VALUES (p_id::uuid, uid, why)
      ON CONFLICT (spot_id, reporter_id) DO UPDATE SET reason = EXCLUDED.reason, created_at = now();
  ELSE
    INSERT INTO public.flags (reporter_id, target_type, target_id, target_owner, reason, detail, severity, status, quote, msg_key)
    VALUES (uid, p_kind, p_id, owner, p_reason, detail, CASE WHEN p_reason = 'dangerous' THEN 'dangerous' ELSE 'normal' END, 'open',
            CASE WHEN p_kind = 'message' THEN left(p_quote, 4000) END, CASE WHEN p_kind = 'message' THEN left(p_msg_key, 200) END)
    ON CONFLICT (reporter_id, target_type, target_id) DO UPDATE
      SET reason = EXCLUDED.reason, detail = EXCLUDED.detail, severity = EXCLUDED.severity, status = 'open',
          quote = EXCLUDED.quote, msg_key = EXCLUDED.msg_key, created_at = now(), resolved_at = NULL;
  END IF;
  RETURN jsonb_build_object('ok', true);
END $$;
REVOKE ALL ON FUNCTION public.as_report(text, text, text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.as_report(text, text, text, text, text, text) TO authenticated;

-- ---- Admin's inbox: SQL 118's four sources plus the new kinds in flags ----
DROP FUNCTION IF EXISTS public.as_report_inbox_named();
DROP FUNCTION IF EXISTS public.as_report_inbox();
CREATE FUNCTION public.as_report_inbox()
RETURNS TABLE (kind text, target_id text, owner_id uuid, owner_name text, title text, body text, place_name text,
               lat float8, lng float8, thumb text, status text, held boolean, reports int, reasons text[],
               first_report timestamptz, last_report timestamptz, posted_at timestamptz, quote text, verified boolean, extra text,
               msg_key text, cipher text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT * FROM (
    SELECT 'photo'::text, m.id::text, m.user_id, NULL::text,
           COALESCE(NULLIF(m.caption, ''), CASE WHEN m.kind = 'gif' THEN 'GIF' ELSE 'Photo' END),
           m.sport, m.place_name, m.lat, m.lng, COALESCE(m.thumb_path, m.path), m.privacy,
           count(*) >= 2, count(*)::int,
           array_agg(r.reason || COALESCE(': ' || NULLIF(r.note, ''), '') ORDER BY r.created_at DESC),
           min(r.created_at), max(r.created_at), m.created_at, NULL::text, NULL::boolean, NULL::text, NULL::text, NULL::text
      FROM public.map_media m
      JOIN public.map_media_reports r ON r.media_id = m.id AND r.created_at > COALESCE(m.reviewed_at, '-infinity'::timestamptz)
     GROUP BY m.id
    UNION ALL
    SELECT 'note', u.id::text, u.user_id, NULL,
           CASE u.kind WHEN 'going' THEN 'Heading out' WHEN 'doing' THEN 'Out now' WHEN 'did' THEN 'Just did' ELSE 'Note' END,
           u.body, u.place_name, u.lat, u.lng, NULL, u.privacy,
           count(*) >= 2, count(*)::int,
           array_remove(array_agg(NULLIF(r.reason, '') ORDER BY r.created_at DESC), NULL),
           min(r.created_at), max(r.created_at), u.created_at, NULL, NULL, NULL, NULL, NULL
      FROM public.as_updates u
      JOIN public.as_update_reports r ON r.update_id = u.id AND r.created_at > COALESCE(u.reviewed_at, '-infinity'::timestamptz)
     GROUP BY u.id
    UNION ALL
    SELECT CASE WHEN to_jsonb(g) ->> 'kind' = 'maker' THEN 'maker' ELSE 'gear' END, g.id::text, g.seller_id, NULL,
           g.title, left(g.description, 400), g.town, g.lat, g.lng, g.photos -> 0 ->> 't', g.status,
           false, count(*)::int,
           array_agg(r.reason ORDER BY r.created_at DESC),
           min(r.created_at), max(r.created_at), g.created_at, NULL, NULL, NULL, NULL, NULL
      FROM public.gear_listings g
      LEFT JOIN public.as_report_reviews v ON v.kind = 'gear' AND v.target_id = g.id
      JOIN public.gear_reports r ON r.listing_id = g.id AND r.created_at > COALESCE(v.reviewed_at, '-infinity'::timestamptz)
     GROUP BY g.id, v.reviewed_at
    UNION ALL
    SELECT 'spot', s.id::text, s.user_id, NULL,
           s.name, left(s.notes, 400), NULL, (s.s + s.n) / 2, (s.w + s.e) / 2, NULL, s.privacy,
           count(*) >= 2, count(*)::int,
           array_remove(array_agg(NULLIF(r.reason, '') ORDER BY r.created_at DESC), NULL),
           min(r.created_at), max(r.created_at), s.created_at, NULL, NULL, NULL, NULL, NULL
      FROM public.as_spots s
      JOIN public.as_spot_reports r ON r.spot_id = s.id AND r.created_at > COALESCE(s.reviewed_at, '-infinity'::timestamptz)
     GROUP BY s.id
    UNION ALL
    -- Profiles, chat messages, business events/specials and bounties (open reports in flags)
    SELECT f.target_type, f.target_id, max(f.target_owner::text)::uuid, NULL,
           max(CASE f.target_type
                 WHEN 'profile' THEN (SELECT public.as_person_name(p) FROM public.profiles p WHERE p.id::text = f.target_id)
                 WHEN 'message' THEN (SELECT COALESCE(NULLIF(t.title, ''), CASE t.kind WHEN 'group' THEN 'Group chat' ELSE 'Chat' END)
                                        FROM public.friend_calendar_messages m JOIN public.friend_calendar_threads t ON t.id = m.thread_id WHERE m.id = f.target_id)
                 WHEN 'bounty'  THEN (SELECT b.title FROM public.friend_calendar_bounties b WHERE b.id = f.target_id)
                 ELSE (SELECT e.title FROM public.friend_calendar_events e WHERE e.id = f.target_id) END),
           max(CASE f.target_type
                 WHEN 'profile' THEN (SELECT left(p.bio, 400) FROM public.profiles p WHERE p.id::text = f.target_id)
                 WHEN 'bounty'  THEN (SELECT left(b.task, 400) FROM public.friend_calendar_bounties b WHERE b.id = f.target_id)
                 WHEN 'message' THEN NULL
                 ELSE (SELECT left(e.note, 400) FROM public.friend_calendar_events e WHERE e.id = f.target_id) END),
           max(CASE WHEN f.target_type = 'bounty' THEN (SELECT b.place_name FROM public.friend_calendar_bounties b WHERE b.id = f.target_id)
                    WHEN f.target_type IN ('event', 'special') THEN (SELECT e.place_name FROM public.friend_calendar_events e WHERE e.id = f.target_id) END),
           max(CASE WHEN f.target_type = 'bounty' THEN (SELECT b.lat FROM public.friend_calendar_bounties b WHERE b.id = f.target_id)
                    WHEN f.target_type IN ('event', 'special') THEN (SELECT e.lat FROM public.friend_calendar_events e WHERE e.id = f.target_id) END),
           max(CASE WHEN f.target_type = 'bounty' THEN (SELECT b.lng FROM public.friend_calendar_bounties b WHERE b.id = f.target_id)
                    WHEN f.target_type IN ('event', 'special') THEN (SELECT e.lng FROM public.friend_calendar_events e WHERE e.id = f.target_id) END),
           NULL,
           max(CASE f.target_type
                 WHEN 'profile' THEN (SELECT CASE WHEN COALESCE(p.public_profile, true) THEN 'public' ELSE 'hidden' END FROM public.profiles p WHERE p.id::text = f.target_id)
                 WHEN 'message' THEN CASE WHEN EXISTS (SELECT 1 FROM public.friend_calendar_messages m WHERE m.id = f.target_id) THEN 'sent' ELSE 'deleted' END
                 WHEN 'bounty'  THEN (SELECT CASE WHEN b.active THEN 'open' ELSE 'closed' END FROM public.friend_calendar_bounties b WHERE b.id = f.target_id)
                 ELSE (SELECT CASE WHEN COALESCE(e.public, false) THEN 'public' ELSE 'hidden' END FROM public.friend_calendar_events e WHERE e.id = f.target_id) END),
           false, count(*)::int,
           array_agg(f.reason || COALESCE(': ' || NULLIF(f.detail, ''), '') ORDER BY f.created_at DESC),
           min(f.created_at), max(f.created_at),
           max(CASE f.target_type
                 WHEN 'message' THEN (SELECT m.created_at FROM public.friend_calendar_messages m WHERE m.id = f.target_id)
                 WHEN 'bounty'  THEN (SELECT b.created_at FROM public.friend_calendar_bounties b WHERE b.id = f.target_id)
                 WHEN 'profile' THEN NULL
                 ELSE (SELECT e.created_at FROM public.friend_calendar_events e WHERE e.id = f.target_id) END),
           (array_agg(f.quote ORDER BY f.created_at DESC) FILTER (WHERE f.quote IS NOT NULL))[1],
           false,   -- Admin's page sets this itself once msg_key opens the stored message
           max(CASE f.target_type
                 WHEN 'bounty' THEN (SELECT b.reward FROM public.friend_calendar_bounties b WHERE b.id = f.target_id)
                 WHEN 'event'  THEN (SELECT e.date FROM public.friend_calendar_events e WHERE e.id = f.target_id)
                 WHEN 'special' THEN (SELECT e.date FROM public.friend_calendar_events e WHERE e.id = f.target_id) END),
           (array_agg(f.msg_key ORDER BY f.created_at DESC) FILTER (WHERE f.msg_key IS NOT NULL))[1],
           max(CASE WHEN f.target_type = 'message' THEN (SELECT m.cipher FROM public.friend_calendar_messages m WHERE m.id = f.target_id) END)
      FROM public.flags f
     WHERE f.target_type IN ('profile', 'message', 'event', 'special', 'bounty') AND COALESCE(f.status, 'open') = 'open'
     GROUP BY f.target_type, f.target_id
  ) x (kind, target_id, owner_id, owner_name, title, body, place_name, lat, lng, thumb, status, held, reports, reasons,
       first_report, last_report, posted_at, quote, verified, extra, msg_key, cipher)
  WHERE COALESCE(public.as_is_admin(), false)
  ORDER BY x.reports DESC, x.last_report DESC
  LIMIT 300;
$$;
CREATE FUNCTION public.as_report_inbox_named()
RETURNS TABLE (kind text, target_id text, owner_id uuid, owner_name text, title text, body text, place_name text,
               lat float8, lng float8, thumb text, status text, held boolean, reports int, reasons text[],
               first_report timestamptz, last_report timestamptz, posted_at timestamptz, quote text, verified boolean, extra text,
               msg_key text, cipher text, owner_suspended boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT i.kind, i.target_id, i.owner_id,
         COALESCE((SELECT public.as_person_name(p) FROM public.profiles p WHERE p.id = i.owner_id), 'An ActionSync member'),
         i.title, i.body, i.place_name, i.lat, i.lng, i.thumb, i.status, i.held, i.reports, i.reasons,
         i.first_report, i.last_report, i.posted_at, i.quote, i.verified, i.extra, i.msg_key, i.cipher,
         COALESCE((SELECT u.banned_until > now() FROM auth.users u WHERE u.id = i.owner_id), false)
    FROM public.as_report_inbox() i;
$$;
REVOKE ALL ON FUNCTION public.as_report_inbox() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.as_report_inbox_named() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.as_report_inbox_named() TO authenticated;

-- ---- Keep it or take it down (every kind), and tell the reporters ----
DROP FUNCTION IF EXISTS public.as_report_resolve(text, uuid, text, text);
CREATE OR REPLACE FUNCTION public.as_report_resolve(p_kind text, p_id text, p_action text, p_note text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE n int := 0; since timestamptz; who uuid[]; lbl text; out text;
BEGIN
  IF NOT COALESCE(public.as_is_admin(), false) THEN RETURN jsonb_build_object('ok', false, 'error', 'Admins only.'); END IF;
  IF p_action NOT IN ('keep', 'remove') THEN RETURN jsonb_build_object('ok', false, 'error', 'Unknown action.'); END IF;
  out := CASE WHEN p_action = 'remove' THEN 'removed' ELSE 'kept' END;
  BEGIN
    -- Who reported it since the last review (they get "thanks, handled"), and a short label for them.
    IF p_kind = 'photo' THEN
      SELECT reviewed_at, COALESCE(NULLIF(caption, ''), 'A photo') INTO since, lbl FROM public.map_media WHERE id = p_id::uuid;
      SELECT array_agg(user_id) INTO who FROM public.map_media_reports WHERE media_id = p_id::uuid AND created_at > COALESCE(since, '-infinity');
      UPDATE public.map_media SET reviewed_at = now(), privacy = CASE WHEN p_action = 'remove' THEN 'private' ELSE privacy END WHERE id = p_id::uuid;
      GET DIAGNOSTICS n = ROW_COUNT;
    ELSIF p_kind = 'note' THEN
      SELECT reviewed_at, 'A Hometown note' INTO since, lbl FROM public.as_updates WHERE id = p_id::uuid;
      SELECT array_agg(reporter_id) INTO who FROM public.as_update_reports WHERE update_id = p_id::uuid AND created_at > COALESCE(since, '-infinity');
      IF p_action = 'remove' THEN DELETE FROM public.as_updates WHERE id = p_id::uuid;
      ELSE UPDATE public.as_updates SET reviewed_at = now() WHERE id = p_id::uuid; END IF;
      GET DIAGNOSTICS n = ROW_COUNT;
    ELSIF p_kind IN ('gear', 'maker') THEN
      SELECT v.reviewed_at, g.title INTO since, lbl FROM public.gear_listings g
        LEFT JOIN public.as_report_reviews v ON v.kind = 'gear' AND v.target_id = g.id WHERE g.id = p_id::uuid;
      SELECT array_agg(reporter_id) INTO who FROM public.gear_reports WHERE listing_id = p_id::uuid AND created_at > COALESCE(since, '-infinity');
      IF p_action = 'remove' THEN UPDATE public.gear_listings SET status = 'removed' WHERE id = p_id::uuid;
      ELSE PERFORM 1 FROM public.gear_listings WHERE id = p_id::uuid; END IF;
      GET DIAGNOSTICS n = ROW_COUNT;
      IF n > 0 THEN
        INSERT INTO public.as_report_reviews (kind, target_id, reviewed_at, reviewed_by) VALUES ('gear', p_id::uuid, now(), auth.uid())
          ON CONFLICT (kind, target_id) DO UPDATE SET reviewed_at = now(), reviewed_by = auth.uid();
      END IF;
    ELSIF p_kind = 'spot' THEN
      SELECT reviewed_at, name INTO since, lbl FROM public.as_spots WHERE id = p_id::uuid;
      SELECT array_agg(reporter_id) INTO who FROM public.as_spot_reports WHERE spot_id = p_id::uuid AND created_at > COALESCE(since, '-infinity');
      UPDATE public.as_spots SET reviewed_at = now(), privacy = CASE WHEN p_action = 'remove' THEN 'private' ELSE privacy END WHERE id = p_id::uuid;
      GET DIAGNOSTICS n = ROW_COUNT;
    ELSIF p_kind IN ('profile', 'message', 'event', 'special', 'bounty') THEN
      SELECT array_agg(reporter_id) INTO who FROM public.flags
       WHERE target_type = p_kind AND target_id = p_id AND COALESCE(status, 'open') = 'open';
      IF p_kind = 'profile' THEN
        SELECT 'A profile' INTO lbl;
        IF p_action = 'remove' THEN UPDATE public.profiles SET public_profile = false WHERE id = p_id::uuid;
        ELSE PERFORM 1 FROM public.profiles WHERE id = p_id::uuid; END IF;
        GET DIAGNOSTICS n = ROW_COUNT;
      ELSIF p_kind = 'message' THEN
        lbl := 'A chat message';
        IF p_action = 'remove' THEN DELETE FROM public.friend_calendar_messages WHERE id = p_id; GET DIAGNOSTICS n = ROW_COUNT;
        ELSE n := 1; END IF;   -- kept: fine even if the sender has since deleted it
      ELSIF p_kind = 'bounty' THEN
        SELECT title INTO lbl FROM public.friend_calendar_bounties WHERE id = p_id;
        IF p_action = 'remove' THEN UPDATE public.friend_calendar_bounties SET active = false WHERE id = p_id;
        ELSE PERFORM 1 FROM public.friend_calendar_bounties WHERE id = p_id; END IF;
        GET DIAGNOSTICS n = ROW_COUNT;
      ELSE
        SELECT title INTO lbl FROM public.friend_calendar_events WHERE id = p_id;
        IF p_action = 'remove' THEN UPDATE public.friend_calendar_events SET public = false WHERE id = p_id;
        ELSE PERFORM 1 FROM public.friend_calendar_events WHERE id = p_id; END IF;
        GET DIAGNOSTICS n = ROW_COUNT;
      END IF;
      -- The reports are settled either way (even if the thing is already gone).
      UPDATE public.flags SET status = CASE WHEN p_action = 'remove' THEN 'actioned' ELSE 'dismissed' END,
             resolver_id = auth.uid(), resolver_note = left(p_note, 400), resolved_at = now()
       WHERE target_type = p_kind AND target_id = p_id AND COALESCE(status, 'open') = 'open';
      IF n = 0 THEN n := 1; out := 'removed'; END IF;   -- already deleted by its owner: counts as handled
    ELSE
      RETURN jsonb_build_object('ok', false, 'error', 'Unknown kind.');
    END IF;
  EXCEPTION WHEN invalid_text_representation THEN RETURN jsonb_build_object('ok', false, 'error', 'Unknown item.');
  END;
  IF n = 0 THEN RETURN jsonb_build_object('ok', false, 'error', 'It’s gone already: the poster may have deleted it.'); END IF;
  INSERT INTO public.admin_actions (admin_id, action, target_type, target_id, reason)
  VALUES (auth.uid(), CASE WHEN p_action = 'keep' THEN 'report_keep' ELSE 'report_remove' END, p_kind, p_id, left(p_note, 400));
  INSERT INTO public.as_report_outcomes (reporter_id, kind, target_id, label, outcome)
  SELECT DISTINCT r, p_kind, p_id, left(lbl, 80), out FROM unnest(COALESCE(who, '{}')) r WHERE r IS NOT NULL;
  RETURN jsonb_build_object('ok', true, 'told', COALESCE(cardinality(who), 0));
END $$;
REVOKE ALL ON FUNCTION public.as_report_resolve(text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.as_report_resolve(text, text, text, text) TO authenticated;

-- ---- "Thanks, handled": the reporter's own outcomes (marked seen once read) ----
CREATE OR REPLACE FUNCTION public.as_my_report_updates(p_mark_seen boolean DEFAULT true)
RETURNS TABLE (kind text, label text, outcome text, handled_at timestamptz, is_new boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NULL THEN RETURN; END IF;
  RETURN QUERY SELECT o.kind, o.label, o.outcome, o.handled_at, o.seen_at IS NULL
    FROM public.as_report_outcomes o WHERE o.reporter_id = auth.uid() AND o.handled_at > now() - interval '60 days'
   ORDER BY o.handled_at DESC LIMIT 50;
  IF p_mark_seen THEN UPDATE public.as_report_outcomes SET seen_at = now() WHERE reporter_id = auth.uid() AND seen_at IS NULL; END IF;
END $$;
REVOKE ALL ON FUNCTION public.as_my_report_updates(boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.as_my_report_updates(boolean) TO authenticated;

-- ---- Suspend an account (Q49) ----
CREATE TABLE IF NOT EXISTS public.as_suspensions (
  id         bigserial PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  until      timestamptz,                          -- null = until an admin lifts it
  reason     text NOT NULL,
  by_admin   uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  lifted_at  timestamptz,
  lifted_by  uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  lift_note  text
);
CREATE INDEX IF NOT EXISTS as_suspensions_user_idx ON public.as_suspensions (user_id, created_at DESC);
ALTER TABLE public.as_suspensions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.as_suspensions FROM anon, authenticated;

-- p_days null = until lifted. Signs the account out everywhere; it can't sign back in while suspended.
CREATE OR REPLACE FUNCTION public.as_admin_suspend(p_user uuid, p_days int, p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE til timestamptz;
BEGIN
  IF NOT COALESCE(public.as_is_admin(), false) THEN RETURN jsonb_build_object('ok', false, 'error', 'Admins only.'); END IF;
  IF p_user IS NULL OR p_user = auth.uid() THEN RETURN jsonb_build_object('ok', false, 'error', 'You can’t suspend yourself.'); END IF;
  IF COALESCE((SELECT is_admin FROM public.profiles WHERE id = p_user), false) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'That’s an admin. Remove their admin first.');
  END IF;
  IF NULLIF(trim(COALESCE(p_reason, '')), '') IS NULL THEN RETURN jsonb_build_object('ok', false, 'error', 'Give a reason. It goes in the admin log.'); END IF;
  IF p_days IS NOT NULL AND (p_days < 1 OR p_days > 3650) THEN RETURN jsonb_build_object('ok', false, 'error', 'Pick 1 to 3650 days, or until lifted.'); END IF;
  til := CASE WHEN p_days IS NULL THEN NULL ELSE now() + make_interval(days => p_days) END;
  UPDATE auth.users SET banned_until = COALESCE(til, 'infinity'::timestamptz) WHERE id = p_user;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'No such account.'); END IF;
  BEGIN DELETE FROM auth.sessions WHERE user_id = p_user; EXCEPTION WHEN OTHERS THEN NULL; END;
  BEGIN DELETE FROM auth.refresh_tokens WHERE user_id = p_user::text; EXCEPTION WHEN OTHERS THEN NULL; END;
  UPDATE public.as_suspensions SET lifted_at = now(), lifted_by = auth.uid(), lift_note = 'Replaced by a new suspension'
   WHERE user_id = p_user AND lifted_at IS NULL;
  INSERT INTO public.as_suspensions (user_id, until, reason, by_admin) VALUES (p_user, til, left(p_reason, 400), auth.uid());
  INSERT INTO public.admin_actions (admin_id, action, target_type, target_id, reason)
  VALUES (auth.uid(), 'suspend', 'user', p_user::text, left(COALESCE(p_days::text || ' days: ', 'Until lifted: ') || p_reason, 400));
  RETURN jsonb_build_object('ok', true, 'until', til);
END $$;
REVOKE ALL ON FUNCTION public.as_admin_suspend(uuid, int, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.as_admin_suspend(uuid, int, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.as_admin_unsuspend(p_user uuid, p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT COALESCE(public.as_is_admin(), false) THEN RETURN jsonb_build_object('ok', false, 'error', 'Admins only.'); END IF;
  IF NULLIF(trim(COALESCE(p_reason, '')), '') IS NULL THEN RETURN jsonb_build_object('ok', false, 'error', 'Give a reason. It goes in the admin log.'); END IF;
  UPDATE auth.users SET banned_until = NULL WHERE id = p_user;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'No such account.'); END IF;
  UPDATE public.as_suspensions SET lifted_at = now(), lifted_by = auth.uid(), lift_note = left(p_reason, 400)
   WHERE user_id = p_user AND lifted_at IS NULL;
  INSERT INTO public.admin_actions (admin_id, action, target_type, target_id, reason)
  VALUES (auth.uid(), 'unsuspend', 'user', p_user::text, left(p_reason, 400));
  RETURN jsonb_build_object('ok', true);
END $$;
REVOKE ALL ON FUNCTION public.as_admin_unsuspend(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.as_admin_unsuspend(uuid, text) TO authenticated;

-- Who's suspended right now (Admin's Users tab and report cards).
CREATE OR REPLACE FUNCTION public.as_admin_suspended()
RETURNS TABLE (user_id uuid, name text, until timestamptz, reason text, since timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT s.user_id, COALESCE((SELECT public.as_person_name(p) FROM public.profiles p WHERE p.id = s.user_id), 'A member'), s.until, s.reason, s.created_at
    FROM public.as_suspensions s JOIN auth.users u ON u.id = s.user_id
   WHERE COALESCE(public.as_is_admin(), false) AND s.lifted_at IS NULL AND u.banned_until > now()
   ORDER BY s.created_at DESC;
$$;
REVOKE ALL ON FUNCTION public.as_admin_suspended() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.as_admin_suspended() TO authenticated;
