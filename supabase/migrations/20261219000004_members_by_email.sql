-- Let a match owner assign an umpire / scorer by e-mail without exposing the user directory.
-- SECURITY DEFINER because it must look up auth.users; it only ever acts for the calling owner and
-- returns no information about whether an e-mail exists beyond success / 'user_not_found'.

create function add_match_member_by_email(p_match uuid, p_email text, p_role member_role) returns jsonb
language plpgsql security definer set search_path = public, auth as $$
declare
  v_uid uuid;
begin
  if not exists (select 1 from matches m where m.id = p_match and m.owner_id = auth.uid()) then
    raise exception 'only the match owner can assign roles' using errcode = '42501';
  end if;
  select u.id into v_uid from auth.users u where lower(u.email) = lower(trim(p_email)) limit 1;
  if v_uid is null then
    return jsonb_build_object('ok', false, 'reason', 'user_not_found');
  end if;
  if v_uid = auth.uid() then
    return jsonb_build_object('ok', false, 'reason', 'is_owner');
  end if;
  insert into match_members (match_id, user_id, role) values (p_match, v_uid, p_role)
  on conflict (match_id, user_id) do update set role = excluded.role;
  return jsonb_build_object('ok', true);
end $$;

revoke all on function add_match_member_by_email(uuid, text, member_role) from public, anon;
grant execute on function add_match_member_by_email(uuid, text, member_role) to authenticated;

-- Members list for the owner's UI (display names only, no e-mails).
create function list_match_members(p_match uuid) returns table (user_id uuid, role member_role, display_name text)
language sql stable security definer set search_path = public as $$
  select mm.user_id, mm.role, p.display_name
  from match_members mm join profiles p on p.id = mm.user_id
  where mm.match_id = p_match
    and exists (select 1 from matches m where m.id = p_match and m.owner_id = auth.uid());
$$;
revoke all on function list_match_members(uuid) from public, anon;
grant execute on function list_match_members(uuid) to authenticated;
