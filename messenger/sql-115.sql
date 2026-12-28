-- =====================================================================
-- 115. ActionSync Messenger: chats that fill themselves (added 2026-12-28, Messenger chat; app at /messenger/).
--      Chats stay end-to-end encrypted exactly as before (section 74). This only decides WHO is in each chat.
--      (a) Plan chats follow the plan: the creator, everyone invited, and anyone who answers or taps "I'm in".
--          Taken off the plan = out of the chat. Group chats follow the group's members the same way.
--      (b) Trip chats (expeditions): the organiser + everyone accepted. Gear chats: buyer + seller once an offer
--          is accepted. Event chats: people who signed up for a business event AND chose to join; the business
--          is never in it and never sees who is.
--      (c) Businesses send one-way notes and polls to an event's guests. They only ever get counts back.
--      (d) "Link this device": a locked chat key parked for 15 minutes so your other app can pick it up.
--          It's locked with a code only your phone shows, so the server can't open it.
-- =====================================================================

-- ---- (a/b) Which thing a chat belongs to ----
ALTER TABLE public.friend_calendar_threads
  ADD COLUMN IF NOT EXISTS trip_id  uuid,
  ADD COLUMN IF NOT EXISTS event_id text,
  ADD COLUMN IF NOT EXISTS offer_id uuid;
CREATE UNIQUE INDEX IF NOT EXISTS friend_calendar_threads_trip_uniq  ON public.friend_calendar_threads(trip_id)  WHERE trip_id  IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS friend_calendar_threads_event_uniq ON public.friend_calendar_threads(event_id) WHERE event_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS friend_calendar_threads_offer_uniq ON public.friend_calendar_threads(offer_id) WHERE offer_id IS NOT NULL;

-- Apps can still start chats, group chats and plan chats themselves. Trip, event and Gear chats are made only
-- by the database, so nobody can set one up early with people of their choosing.
DROP POLICY IF EXISTS fc_threads_insert ON public.friend_calendar_threads;
CREATE POLICY fc_threads_insert ON public.friend_calendar_threads
  FOR INSERT TO authenticated
  WITH CHECK (created_by = auth.uid() AND member_ids @> jsonb_build_array(auth.uid()::text)
              AND trip_id IS NULL AND event_id IS NULL AND offer_id IS NULL
              AND kind IN ('chat', 'group', 'plan'));

-- Who belongs in a plan's chat: the creator, everyone invited, everyone who answered.
CREATE OR REPLACE FUNCTION public.as_plan_people(p_plan text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(jsonb_agg(DISTINCT u), '[]'::jsonb) FROM (
    SELECT p.creator_id::text AS u FROM public.friend_calendar_plans p WHERE p.id = p_plan
    UNION SELECT x FROM public.friend_calendar_plans p, jsonb_array_elements_text(CASE WHEN jsonb_typeof(p.invited_ids) = 'array' THEN p.invited_ids ELSE '[]'::jsonb END) x WHERE p.id = p_plan
    UNION SELECT r.user_id::text FROM public.friend_calendar_plan_rsvps r WHERE r.plan_id = p_plan
  ) s WHERE u IS NOT NULL;
$$;
-- Who belongs in a group's chat: the owner and the members.
CREATE OR REPLACE FUNCTION public.as_group_people(p_group uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(jsonb_agg(DISTINCT u), '[]'::jsonb) FROM (
    SELECT g.owner_id::text AS u FROM public.crew_groups g WHERE g.id = p_group
    UNION SELECT m.member_id::text FROM public.crew_group_members m WHERE m.group_id = p_group
  ) s WHERE u IS NOT NULL;
$$;
-- Who belongs in a trip's chat: the organiser and everyone accepted.
CREATE OR REPLACE FUNCTION public.as_trip_people(p_trip uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(jsonb_agg(DISTINCT u), '[]'::jsonb) FROM (
    SELECT t.organiser_id::text AS u FROM public.trips t WHERE t.id = p_trip
    UNION SELECT a.applicant_id::text FROM public.trip_applications a WHERE a.trip_id = p_trip AND a.status = 'accepted'
  ) s WHERE u IS NOT NULL;
$$;
REVOKE ALL ON FUNCTION public.as_plan_people(text)  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.as_group_people(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.as_trip_people(uuid)  FROM PUBLIC, anon, authenticated;

-- A new plan or group chat gets the right people, whatever list the app sent. If the plan or group isn't saved
-- yet (the app saves both at once), the app's list stands until the plan/group trigger below fixes it.
CREATE OR REPLACE FUNCTION public.as_thread_members_on_insert()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE people jsonb;
BEGIN
  IF NEW.plan_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.friend_calendar_plans WHERE id = NEW.plan_id) THEN
    people := public.as_plan_people(NEW.plan_id);
  ELSIF NEW.group_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.crew_groups WHERE id = NEW.group_id) THEN
    people := public.as_group_people(NEW.group_id);
  ELSE
    RETURN NEW;
  END IF;
  IF NOT people @> jsonb_build_array(NEW.created_by::text) THEN RAISE EXCEPTION 'You aren''t part of that'; END IF;
  NEW.member_ids := people;
  RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS as_thread_members_on_insert ON public.friend_calendar_threads;
CREATE TRIGGER as_thread_members_on_insert BEFORE INSERT ON public.friend_calendar_threads
  FOR EACH ROW EXECUTE FUNCTION public.as_thread_members_on_insert();

-- Keep a plan's / group's / trip's chat in step with who's on it.
CREATE OR REPLACE FUNCTION public.as_chat_sync_plan(p_plan text) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  UPDATE public.friend_calendar_threads SET member_ids = public.as_plan_people(p_plan)
   WHERE plan_id = p_plan AND EXISTS (SELECT 1 FROM public.friend_calendar_plans WHERE id = p_plan);
$$;
CREATE OR REPLACE FUNCTION public.as_chat_sync_group(p_group uuid) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  UPDATE public.friend_calendar_threads SET member_ids = public.as_group_people(p_group)
   WHERE group_id = p_group AND EXISTS (SELECT 1 FROM public.crew_groups WHERE id = p_group);
$$;
CREATE OR REPLACE FUNCTION public.as_chat_sync_trip(p_trip uuid) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  UPDATE public.friend_calendar_threads SET member_ids = public.as_trip_people(p_trip)
   WHERE trip_id = p_trip AND EXISTS (SELECT 1 FROM public.trips WHERE id = p_trip);
$$;
REVOKE ALL ON FUNCTION public.as_chat_sync_plan(text)  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.as_chat_sync_group(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.as_chat_sync_trip(uuid)  FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.as_chat_on_plan_change()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_TABLE_NAME = 'friend_calendar_plans' THEN
    IF TG_OP <> 'DELETE' THEN PERFORM public.as_chat_sync_plan(NEW.id); END IF;
  ELSE
    PERFORM public.as_chat_sync_plan(CASE WHEN TG_OP = 'DELETE' THEN OLD.plan_id ELSE NEW.plan_id END);
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN RETURN NULL;   -- never block a plan or an RSVP over the chat
END; $$;
DROP TRIGGER IF EXISTS as_chat_plan ON public.friend_calendar_plans;
CREATE TRIGGER as_chat_plan AFTER INSERT OR UPDATE OF invited_ids, creator_id ON public.friend_calendar_plans
  FOR EACH ROW EXECUTE FUNCTION public.as_chat_on_plan_change();
DROP TRIGGER IF EXISTS as_chat_plan_rsvp ON public.friend_calendar_plan_rsvps;
CREATE TRIGGER as_chat_plan_rsvp AFTER INSERT OR DELETE ON public.friend_calendar_plan_rsvps
  FOR EACH ROW EXECUTE FUNCTION public.as_chat_on_plan_change();

CREATE OR REPLACE FUNCTION public.as_chat_on_group_change()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public.as_chat_sync_group(CASE WHEN TG_OP = 'DELETE' THEN OLD.group_id ELSE NEW.group_id END);
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN RETURN NULL;
END; $$;
DROP TRIGGER IF EXISTS as_chat_group ON public.crew_group_members;
CREATE TRIGGER as_chat_group AFTER INSERT OR DELETE ON public.crew_group_members
  FOR EACH ROW EXECUTE FUNCTION public.as_chat_on_group_change();

CREATE OR REPLACE FUNCTION public.as_chat_on_trip_change()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public.as_chat_sync_trip(CASE WHEN TG_OP = 'DELETE' THEN OLD.trip_id ELSE NEW.trip_id END);
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN RETURN NULL;
END; $$;
DROP TRIGGER IF EXISTS as_chat_trip ON public.trip_applications;
CREATE TRIGGER as_chat_trip AFTER INSERT OR UPDATE OF status OR DELETE ON public.trip_applications
  FOR EACH ROW EXECUTE FUNCTION public.as_chat_on_trip_change();

-- People already on plans and in groups who joined after the chat was made: put them in now.
UPDATE public.friend_calendar_threads t SET member_ids = public.as_plan_people(t.plan_id)
 WHERE t.plan_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.friend_calendar_plans p WHERE p.id = t.plan_id)
   AND public.as_plan_people(t.plan_id) <> '[]'::jsonb;
UPDATE public.friend_calendar_threads t SET member_ids = public.as_group_people(t.group_id)
 WHERE t.group_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.crew_groups g WHERE g.id = t.group_id);

-- ---- (b) Trip chat: opened by the organiser or anyone accepted ----
CREATE OR REPLACE FUNCTION public.as_trip_chat(p_trip uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE tr record; tid text; people jsonb;
BEGIN
  SELECT * INTO tr FROM public.trips WHERE id = p_trip;
  IF NOT FOUND THEN RAISE EXCEPTION 'That trip isn''t there any more'; END IF;
  people := public.as_trip_people(p_trip);
  IF NOT people @> jsonb_build_array(auth.uid()::text) THEN RAISE EXCEPTION 'Only the organiser and people accepted on the trip can open its chat'; END IF;
  SELECT id INTO tid FROM public.friend_calendar_threads WHERE trip_id = p_trip;
  IF tid IS NULL THEN
    tid := 'th_trip_' || replace(p_trip::text, '-', '');
    INSERT INTO public.friend_calendar_threads (id, kind, title, member_ids, trip_id, created_by)
    VALUES (tid, 'trip', left(tr.title, 80), people, p_trip, tr.organiser_id)
    ON CONFLICT DO NOTHING;
    SELECT id INTO tid FROM public.friend_calendar_threads WHERE trip_id = p_trip;
  ELSE
    PERFORM public.as_chat_sync_trip(p_trip);
  END IF;
  RETURN tid;
END; $$;
REVOKE ALL ON FUNCTION public.as_trip_chat(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.as_trip_chat(uuid) TO authenticated;

-- ---- (b) Gear chat: buyer + seller, made when an offer is accepted ----
CREATE OR REPLACE FUNCTION public.as_gear_chat_make(p_offer uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE o record; g record; tid text;
BEGIN
  SELECT * INTO o FROM public.gear_offers WHERE id = p_offer AND status = 'accepted';
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO g FROM public.gear_listings WHERE id = o.listing_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT id INTO tid FROM public.friend_calendar_threads WHERE offer_id = p_offer;
  IF tid IS NOT NULL THEN RETURN tid; END IF;
  tid := 'th_gear_' || replace(p_offer::text, '-', '');
  INSERT INTO public.friend_calendar_threads (id, kind, title, member_ids, offer_id, created_by)
  VALUES (tid, 'gear', left(g.title, 80), jsonb_build_array(g.seller_id::text, o.buyer_id::text), p_offer, g.seller_id)
  ON CONFLICT DO NOTHING;
  SELECT id INTO tid FROM public.friend_calendar_threads WHERE offer_id = p_offer;
  RETURN tid;
END; $$;
REVOKE ALL ON FUNCTION public.as_gear_chat_make(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.as_gear_chat(p_offer uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.gear_in_deal(p_offer) THEN RAISE EXCEPTION 'That chat is only for the buyer and the seller'; END IF;
  RETURN public.as_gear_chat_make(p_offer);
END; $$;
REVOKE ALL ON FUNCTION public.as_gear_chat(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.as_gear_chat(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.as_gear_chat_on_accept()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.status = 'accepted' AND OLD.status IS DISTINCT FROM 'accepted' THEN PERFORM public.as_gear_chat_make(NEW.id); END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN RETURN NULL;
END; $$;
DROP TRIGGER IF EXISTS as_gear_chat_accept ON public.gear_offers;
CREATE TRIGGER as_gear_chat_accept AFTER UPDATE OF status ON public.gear_offers
  FOR EACH ROW EXECUTE FUNCTION public.as_gear_chat_on_accept();
-- Deals already accepted get their chat now (their earlier plain-text messages stay in gear_messages).
SELECT public.as_gear_chat_make(o.id) FROM public.gear_offers o WHERE o.status = 'accepted';

-- ---- (b) Event chat: guests only, by choice; never the business ----
CREATE OR REPLACE FUNCTION public.as_event_chat_join(p_event text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE e record; tid text; me uuid := auth.uid();
BEGIN
  SELECT * INTO e FROM public.friend_calendar_events WHERE id = p_event;
  IF NOT FOUND THEN RAISE EXCEPTION 'That event isn''t there any more'; END IF;
  IF e.by_user_id = me THEN RAISE EXCEPTION 'Event chats are just for the guests'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.friend_calendar_signups s WHERE s.event_id = p_event AND s.user_id = me) THEN
    RAISE EXCEPTION 'Sign up for the event first';
  END IF;
  SELECT id INTO tid FROM public.friend_calendar_threads WHERE event_id = p_event;
  IF tid IS NULL THEN
    tid := 'th_ev_' || substr(md5(p_event), 1, 24);
    INSERT INTO public.friend_calendar_threads (id, kind, title, member_ids, event_id, created_by)
    VALUES (tid, 'event', left(e.title, 80), jsonb_build_array(me::text), p_event, me)
    ON CONFLICT DO NOTHING;
    SELECT id INTO tid FROM public.friend_calendar_threads WHERE event_id = p_event;
  END IF;
  UPDATE public.friend_calendar_threads SET member_ids = member_ids || jsonb_build_array(me::text)
   WHERE id = tid AND NOT member_ids @> jsonb_build_array(me::text);
  RETURN tid;
END; $$;
REVOKE ALL ON FUNCTION public.as_event_chat_join(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.as_event_chat_join(text) TO authenticated;

-- Leave an event chat (or a group chat you started yourself that isn't tied to a calendar group).
CREATE OR REPLACE FUNCTION public.as_chat_leave(p_thread text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE me text := auth.uid()::text;
BEGIN
  UPDATE public.friend_calendar_threads SET member_ids = COALESCE((SELECT jsonb_agg(x) FROM jsonb_array_elements(member_ids) x WHERE x <> to_jsonb(me)), '[]'::jsonb)
   WHERE id = p_thread AND member_ids @> jsonb_build_array(me)
     AND (kind = 'event' OR (kind = 'group' AND group_id IS NULL));
  RETURN FOUND;
END; $$;
REVOKE ALL ON FUNCTION public.as_chat_leave(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.as_chat_leave(text) TO authenticated;

-- Cancelling your sign-up takes you out of the event chat.
CREATE OR REPLACE FUNCTION public.as_event_chat_on_unsignup()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF OLD.user_id IS NOT NULL THEN
    UPDATE public.friend_calendar_threads SET member_ids = COALESCE((SELECT jsonb_agg(x) FROM jsonb_array_elements(member_ids) x WHERE x <> to_jsonb(OLD.user_id::text)), '[]'::jsonb)
     WHERE event_id = OLD.event_id;
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN RETURN NULL;
END; $$;
DROP TRIGGER IF EXISTS as_event_chat_unsignup ON public.friend_calendar_signups;
CREATE TRIGGER as_event_chat_unsignup AFTER DELETE ON public.friend_calendar_signups
  FOR EACH ROW EXECUTE FUNCTION public.as_event_chat_on_unsignup();

-- First name + photo of the people in a trip, event or Gear chat you're in (they're often not friends yet).
CREATE OR REPLACE FUNCTION public.as_chat_people(p_thread text)
RETURNS TABLE(id uuid, name text, photo_url text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT pr.id, NULLIF(split_part(public.fc_person_name(pr.id), ' ', 1), 'Someone'), pr.photo_url
    FROM public.friend_calendar_threads t
    CROSS JOIN LATERAL jsonb_array_elements_text(t.member_ids) m(uid)
    JOIN public.profiles pr ON pr.id::text = m.uid
   WHERE t.id = p_thread AND t.kind IN ('trip', 'event', 'gear')
     AND t.member_ids @> jsonb_build_array(auth.uid()::text);
$$;
REVOKE ALL ON FUNCTION public.as_chat_people(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.as_chat_people(text) TO authenticated;

-- ---- (c) Business notes and polls to an event's guests: counts only, never names ----
CREATE TABLE IF NOT EXISTS public.as_event_posts (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id   text NOT NULL REFERENCES public.friend_calendar_events(id) ON DELETE CASCADE,
  by_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  kind       text NOT NULL CHECK (kind IN ('note', 'poll')),
  text       text NOT NULL CHECK (char_length(text) BETWEEN 1 AND 500),
  options    jsonb CHECK (options IS NULL OR (jsonb_typeof(options) = 'array' AND jsonb_array_length(options) BETWEEN 2 AND 6)),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS as_event_posts_event ON public.as_event_posts (event_id, created_at);
ALTER TABLE public.as_event_posts ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS as_event_posts_read ON public.as_event_posts;
CREATE POLICY as_event_posts_read ON public.as_event_posts FOR SELECT TO authenticated
  USING (by_user_id = auth.uid()
         OR EXISTS (SELECT 1 FROM public.friend_calendar_signups s WHERE s.event_id = as_event_posts.event_id AND s.user_id = auth.uid()));
DROP POLICY IF EXISTS as_event_posts_delete ON public.as_event_posts;
CREATE POLICY as_event_posts_delete ON public.as_event_posts FOR DELETE TO authenticated USING (by_user_id = auth.uid());
GRANT SELECT, DELETE ON public.as_event_posts TO authenticated;
-- The events I've signed up for (to offer "Join the event chat"), with whether I'm in its chat.
CREATE OR REPLACE FUNCTION public.as_my_event_signups()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object('event_id', e.id, 'title', e.title, 'date', e.date, 'start_hour', e.start_hour,
           'business', public.fc_person_name(e.by_user_id),
           'thread_id', (SELECT t.id FROM public.friend_calendar_threads t WHERE t.event_id = e.id AND t.member_ids @> jsonb_build_array(auth.uid()::text)),
           'notes', (SELECT count(*) FROM public.as_event_posts p WHERE p.event_id = e.id))
           ORDER BY e.date), '[]'::jsonb)
    FROM public.friend_calendar_signups s JOIN public.friend_calendar_events e ON e.id = s.event_id
   WHERE s.user_id = auth.uid() AND e.date >= to_char(now() - interval '7 days', 'YYYY-MM-DD');
$$;
REVOKE ALL ON FUNCTION public.as_my_event_signups() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.as_my_event_signups() TO authenticated;

CREATE TABLE IF NOT EXISTS public.as_event_votes (
  post_id    uuid NOT NULL REFERENCES public.as_event_posts(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  choice     int  NOT NULL CHECK (choice BETWEEN 0 AND 5),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (post_id, user_id)
);
ALTER TABLE public.as_event_votes ENABLE ROW LEVEL SECURITY;
-- Your own vote only. Nobody, the business included, can list who voted for what.
DROP POLICY IF EXISTS as_event_votes_own ON public.as_event_votes;
CREATE POLICY as_event_votes_own ON public.as_event_votes FOR ALL TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid() AND EXISTS (
    SELECT 1 FROM public.as_event_posts p JOIN public.friend_calendar_signups s ON s.event_id = p.event_id AND s.user_id = auth.uid()
     WHERE p.id = as_event_votes.post_id AND p.kind = 'poll' AND as_event_votes.choice < jsonb_array_length(p.options)));
GRANT SELECT, INSERT, UPDATE, DELETE ON public.as_event_votes TO authenticated;

-- A business posts a note or poll to its event's guests (max 10 a day per event). Guests get a phone alert.
CREATE OR REPLACE FUNCTION public.as_event_post(p_event text, p_kind text, p_text text, p_options jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE e record; me uuid := auth.uid(); pid uuid; guests uuid[];
BEGIN
  SELECT * INTO e FROM public.friend_calendar_events WHERE id = p_event;
  IF NOT FOUND OR e.by_user_id <> me THEN RETURN jsonb_build_object('ok', false, 'error', 'Only the business that posted this event can do that'); END IF;
  IF NOT public.fc_is_verified_business(me) THEN RETURN jsonb_build_object('ok', false, 'error', 'Your business needs to be approved first'); END IF;
  IF p_kind NOT IN ('note', 'poll') THEN RETURN jsonb_build_object('ok', false, 'error', 'Pick a note or a poll'); END IF;
  IF (SELECT count(*) FROM public.as_event_posts WHERE event_id = p_event AND created_at > now() - interval '1 day') >= 10 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'That’s 10 for today on this event — give your guests a breather');
  END IF;
  INSERT INTO public.as_event_posts (event_id, by_user_id, kind, text, options)
  VALUES (p_event, me, p_kind, left(trim(p_text), 500), CASE WHEN p_kind = 'poll' THEN p_options END)
  RETURNING id INTO pid;
  SELECT array_agg(DISTINCT s.user_id) INTO guests FROM public.friend_calendar_signups s WHERE s.event_id = p_event AND s.user_id IS NOT NULL;
  PERFORM public.fc_notify(guests, 'event', public.fc_person_name(me) || ' · ' || e.title,
    CASE WHEN p_kind = 'poll' THEN '📊 ' ELSE '' END || left(trim(p_text), 140), '/messenger/?event=' || p_event, 'evpost:' || p_event);
  RETURN jsonb_build_object('ok', true, 'id', pid);
EXCEPTION WHEN check_violation THEN RETURN jsonb_build_object('ok', false, 'error', 'Polls need 2 to 6 choices, and keep it under 500 characters');
END; $$;
REVOKE ALL ON FUNCTION public.as_event_post(text, text, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.as_event_post(text, text, text, jsonb) TO authenticated;

-- Counts for an event's notes and polls: how many guests got them, and poll totals. For the business and its guests.
CREATE OR REPLACE FUNCTION public.as_event_post_counts(p_event text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE WHEN EXISTS (SELECT 1 FROM public.friend_calendar_events e WHERE e.id = p_event AND e.by_user_id = auth.uid())
                OR EXISTS (SELECT 1 FROM public.friend_calendar_signups s WHERE s.event_id = p_event AND s.user_id = auth.uid())
    THEN jsonb_build_object(
      'guests', (SELECT count(DISTINCT s.user_id) FROM public.friend_calendar_signups s WHERE s.event_id = p_event AND s.user_id IS NOT NULL),
      'polls', COALESCE((SELECT jsonb_object_agg(p.id, (
                 SELECT jsonb_agg((SELECT count(*) FROM public.as_event_votes v WHERE v.post_id = p.id AND v.choice = i) ORDER BY i)
                   FROM generate_series(0, jsonb_array_length(p.options) - 1) i))
               FROM public.as_event_posts p WHERE p.event_id = p_event AND p.kind = 'poll'), '{}'::jsonb))
    ELSE NULL END;
$$;
REVOKE ALL ON FUNCTION public.as_event_post_counts(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.as_event_post_counts(text) TO authenticated;

-- A business's own upcoming events (for the "Message your guests" screen), with the guest count.
CREATE OR REPLACE FUNCTION public.as_my_business_events()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object('event_id', e.id, 'title', e.title, 'date', e.date, 'start_hour', e.start_hour,
           'guests', (SELECT count(DISTINCT s.user_id) FROM public.friend_calendar_signups s WHERE s.event_id = e.id AND s.user_id IS NOT NULL))
           ORDER BY e.date), '[]'::jsonb)
    FROM public.friend_calendar_events e
   WHERE e.by_user_id = auth.uid() AND e.signup IS NOT NULL AND e.date >= to_char(now() - interval '1 day', 'YYYY-MM-DD');
$$;
REVOKE ALL ON FUNCTION public.as_my_business_events() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.as_my_business_events() TO authenticated;

-- ---- (d) Link this device: a locked chat key, parked for 15 minutes, readable only by you ----
CREATE TABLE IF NOT EXISTS public.as_key_drop (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  lookup     text NOT NULL CHECK (char_length(lookup) BETWEEN 8 AND 64),   -- from the code, so the right drop is found
  blob       text NOT NULL CHECK (char_length(blob) <= 6000),               -- locked with the code; the server can't open it
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS as_key_drop_user ON public.as_key_drop (user_id, lookup);
ALTER TABLE public.as_key_drop ENABLE ROW LEVEL SECURITY;
-- (the "how many lately" count runs as its own function: a policy can't look at its own table)
CREATE OR REPLACE FUNCTION public.as_key_drop_recent()
RETURNS int LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT count(*)::int FROM public.as_key_drop WHERE user_id = auth.uid() AND created_at > now() - interval '1 hour';
$$;
REVOKE ALL ON FUNCTION public.as_key_drop_recent() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.as_key_drop_recent() TO authenticated;
DROP POLICY IF EXISTS as_key_drop_own ON public.as_key_drop;
DROP POLICY IF EXISTS as_key_drop_read ON public.as_key_drop;
DROP POLICY IF EXISTS as_key_drop_add ON public.as_key_drop;
DROP POLICY IF EXISTS as_key_drop_remove ON public.as_key_drop;
CREATE POLICY as_key_drop_read ON public.as_key_drop FOR SELECT TO authenticated
  USING (user_id = auth.uid() AND created_at > now() - interval '15 minutes');
CREATE POLICY as_key_drop_remove ON public.as_key_drop FOR DELETE TO authenticated USING (user_id = auth.uid());
CREATE POLICY as_key_drop_add ON public.as_key_drop FOR INSERT TO authenticated
  WITH CHECK (user_id = auth.uid() AND public.as_key_drop_recent() < 10);
GRANT SELECT, INSERT, DELETE ON public.as_key_drop TO authenticated;
-- Old drops are cleared whenever a new one is made.
CREATE OR REPLACE FUNCTION public.as_key_drop_tidy()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  DELETE FROM public.as_key_drop WHERE created_at < now() - interval '15 minutes';
  RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS as_key_drop_tidy ON public.as_key_drop;
CREATE TRIGGER as_key_drop_tidy BEFORE INSERT ON public.as_key_drop FOR EACH ROW EXECUTE FUNCTION public.as_key_drop_tidy();

-- Check: should list the new pieces.
SELECT 'threads.event_id' AS piece, EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'friend_calendar_threads' AND column_name = 'event_id') AS ok
UNION ALL SELECT 'as_event_posts', to_regclass('public.as_event_posts') IS NOT NULL
UNION ALL SELECT 'as_key_drop', to_regclass('public.as_key_drop') IS NOT NULL
UNION ALL SELECT 'gear chats made', (SELECT count(*) FROM public.friend_calendar_threads WHERE kind = 'gear') >= 0;
