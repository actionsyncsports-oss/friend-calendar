-- =====================================================================
-- 131. Chat: deleting your account leaves everyone else's chats alone (added 2026-12-29, Chat chat).
--      Runs the moment an account deletion starts (the row in account_deletions, before section 95's sweep):
--      1. Chats you started that have other people in them get a new owner (the next member) instead of
--         being swept away with everyone's messages. Chats with only you in them still go.
--      2. Your ID comes out of every chat's member list (they're JSON lists, which the sweep doesn't reach).
--      3. The locked key copies made for your devices come off other people's messages (useless without
--         your phone, but they shouldn't stay).
--      Your own messages, mute/read marks, device keys and phone alerts are still removed by the sweep.
-- =====================================================================
CREATE OR REPLACE FUNCTION public.as_chat_on_account_deletion()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE me text := NEW.user_id::text;
BEGIN
  -- 1. Hand chats over to the next person in them.
  UPDATE public.friend_calendar_threads t
     SET created_by = (SELECT x::uuid FROM jsonb_array_elements_text(t.member_ids) WITH ORDINALITY e(x, i)
                        WHERE x <> me ORDER BY i LIMIT 1)
   WHERE t.created_by = NEW.user_id
     AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(t.member_ids) x WHERE x <> me);
  -- 2. Out of every member list.
  UPDATE public.friend_calendar_threads
     SET member_ids = COALESCE((SELECT jsonb_agg(x) FROM jsonb_array_elements(member_ids) x WHERE x <> to_jsonb(me)), '[]'::jsonb)
   WHERE member_ids @> jsonb_build_array(me);
  -- 3. Key copies for this person's devices ("<uid>:<device>") off everyone's messages.
  UPDATE public.friend_calendar_messages m
     SET keys = COALESCE((SELECT jsonb_object_agg(k, v) FROM jsonb_each(m.keys) e(k, v) WHERE k NOT LIKE me || ':%'), '{}'::jsonb)
   WHERE m.keys IS NOT NULL AND jsonb_typeof(m.keys) = 'object'
     AND EXISTS (SELECT 1 FROM jsonb_object_keys(m.keys) k WHERE k LIKE me || ':%');
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN RETURN NEW;   -- never block someone deleting their account
END; $$;
REVOKE ALL ON FUNCTION public.as_chat_on_account_deletion() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS as_chat_account_deletion ON public.account_deletions;
CREATE TRIGGER as_chat_account_deletion BEFORE INSERT ON public.account_deletions
  FOR EACH ROW EXECUTE FUNCTION public.as_chat_on_account_deletion();

-- Accounts already deleted: take them out of member lists and messages now.
UPDATE public.friend_calendar_threads t
   SET member_ids = COALESCE((SELECT jsonb_agg(x) FROM jsonb_array_elements(t.member_ids) x
                               WHERE EXISTS (SELECT 1 FROM auth.users u WHERE u.id::text = x #>> '{}')), '[]'::jsonb)
 WHERE EXISTS (SELECT 1 FROM jsonb_array_elements_text(t.member_ids) x WHERE NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id::text = x));
UPDATE public.friend_calendar_messages m
   SET keys = COALESCE((SELECT jsonb_object_agg(k, v) FROM jsonb_each(m.keys) e(k, v)
                         WHERE EXISTS (SELECT 1 FROM auth.users u WHERE u.id::text = split_part(k, ':', 1))), '{}'::jsonb)
 WHERE m.keys IS NOT NULL AND jsonb_typeof(m.keys) = 'object'
   AND EXISTS (SELECT 1 FROM jsonb_object_keys(m.keys) k WHERE NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id::text = split_part(k, ':', 1)));

-- Check: the trigger is there, and no chat lists a deleted account.
SELECT 'trigger' AS piece, EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'as_chat_account_deletion') AS ok
UNION ALL SELECT 'no deleted accounts in chats', NOT EXISTS (
  SELECT 1 FROM public.friend_calendar_threads t, jsonb_array_elements_text(t.member_ids) x
   WHERE NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id::text = x));
