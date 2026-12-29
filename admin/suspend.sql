-- =====================================================================
-- 137. Suspend an account (added 2026-12-29, Admin chat; user's pick Q49, with the Report button work).
--      An admin suspends someone for 1–3650 days or until lifted, with a required note. Two things happen:
--      1. Supabase Auth's banned_until is set and the account's sessions and refresh tokens are deleted, so it's
--         signed out everywhere and can't sign in, post, chat or make plans in ANY app. No app has to change.
--         (A page that's already open keeps its sign-in for up to an hour, until its access token runs out.)
--      2. profiles.suspended_until is set (infinity = until lifted), so apps can say "this account is suspended"
--         and other people see it greyed if an app wants to. Lifting clears both.
--      Admins can't be suspended, and you can't suspend yourself. Every suspension is kept in as_suspensions
--      and in admin_actions. Needs as_is_admin. Safe to run again.
-- =====================================================================
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS suspended_until timestamptz;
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
  UPDATE public.profiles SET suspended_until = COALESCE(til, 'infinity'::timestamptz) WHERE id = p_user;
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
  UPDATE public.profiles SET suspended_until = NULL WHERE id = p_user;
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
