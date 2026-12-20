-- Row Level Security, permission helpers and transactional scoring RPCs.
-- Functions are SECURITY INVOKER (RLS applies) except the small permission helpers, which must read
-- match_members without recursing through its own policies.

-- ------------------------------------------------------------------ permission helpers
create function is_match_owner(p_match uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from matches m where m.id = p_match and m.owner_id = auth.uid());
$$;

create function can_score_match(p_match uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from matches m where m.id = p_match and m.owner_id = auth.uid())
      or exists (select 1 from match_members mm where mm.match_id = p_match and mm.user_id = auth.uid() and mm.role in ('scorer', 'umpire'));
$$;

create function can_umpire_match(p_match uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from matches m where m.id = p_match and m.owner_id = auth.uid())
      or exists (select 1 from match_members mm where mm.match_id = p_match and mm.user_id = auth.uid() and mm.role = 'umpire');
$$;

create function can_view_match(p_match uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from matches m where m.id = p_match and (m.owner_id = auth.uid() or m.is_public))
      or exists (select 1 from match_members mm where mm.match_id = p_match and mm.user_id = auth.uid());
$$;

revoke all on function is_match_owner(uuid), can_score_match(uuid), can_umpire_match(uuid), can_view_match(uuid) from public;
grant execute on function is_match_owner(uuid), can_score_match(uuid), can_umpire_match(uuid), can_view_match(uuid) to authenticated, anon;

-- ------------------------------------------------------------------ enable RLS
alter table profiles enable row level security;
alter table teams enable row level security;
alter table players enable row level security;
alter table matches enable row level security;
alter table match_players enable row level security;
alter table match_members enable row level security;
alter table innings enable row level security;
alter table ai_detections enable row level security;
alter table match_events enable row level security;
alter table deliveries enable row level security;
alter table umpire_reviews enable row level security;
alter table scorecards enable row level security;

-- ------------------------------------------------------------------ profiles
create policy profiles_select_self on profiles for select using (id = auth.uid());
create policy profiles_update_self on profiles for update using (id = auth.uid()) with check (id = auth.uid());

-- ------------------------------------------------------------------ teams / players (owner only; names of teams in public matches are readable)
create policy teams_owner_all on teams for all using (owner_id = auth.uid()) with check (owner_id = auth.uid());
create policy teams_public_read on teams for select using (
  exists (select 1 from matches m where (m.team_a_id = teams.id or m.team_b_id = teams.id) and can_view_match(m.id))
);

create policy players_owner_all on players for all
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid() and exists (select 1 from teams t where t.id = team_id and t.owner_id = auth.uid()));
create policy players_public_read on players for select using (
  exists (select 1 from match_players mp where mp.player_id = players.id and can_view_match(mp.match_id))
);

-- ------------------------------------------------------------------ matches
create policy matches_select on matches for select using (can_view_match(id));
create policy matches_insert on matches for insert with check (
  owner_id = auth.uid()
  and exists (select 1 from teams t where t.id = team_a_id and t.owner_id = auth.uid())
  and exists (select 1 from teams t where t.id = team_b_id and t.owner_id = auth.uid())
);
create policy matches_update on matches for update using (can_score_match(id)) with check (can_score_match(id));
create policy matches_delete on matches for delete using (owner_id = auth.uid());

create policy match_players_select on match_players for select using (can_view_match(match_id));
create policy match_players_write on match_players for all using (is_match_owner(match_id)) with check (is_match_owner(match_id));

create policy match_members_select on match_members for select using (user_id = auth.uid() or is_match_owner(match_id));
create policy match_members_write on match_members for all using (is_match_owner(match_id)) with check (is_match_owner(match_id));

-- ------------------------------------------------------------------ innings & scoring data
create policy innings_select on innings for select using (can_view_match(match_id));
create policy innings_write on innings for insert with check (can_score_match(match_id));
create policy innings_update on innings for update using (can_score_match(match_id)) with check (can_score_match(match_id));

create policy detections_select on ai_detections for select using (can_view_match(match_id));
create policy detections_insert on ai_detections for insert with check (can_score_match(match_id));
create policy detections_update on ai_detections for update using (can_umpire_match(match_id)) with check (can_umpire_match(match_id));

-- Events are append-only for clients: insert allowed, update/delete go through RPCs (void) or are blocked.
create policy events_select on match_events for select using (can_view_match(match_id));
create policy events_insert on match_events for insert with check (can_score_match(match_id));
create policy events_update on match_events for update using (can_score_match(match_id)) with check (can_score_match(match_id));

create policy deliveries_select on deliveries for select using (can_view_match(match_id));
create policy deliveries_insert on deliveries for insert with check (can_score_match(match_id));
create policy deliveries_update on deliveries for update using (can_score_match(match_id)) with check (can_score_match(match_id));

-- The audit trail can be read by anyone who can view the match but never rewritten.
create policy reviews_select on umpire_reviews for select using (can_view_match(match_id));
create policy reviews_insert on umpire_reviews for insert with check (can_score_match(match_id));

create policy scorecards_select on scorecards for select using (can_view_match(match_id));
create policy scorecards_insert on scorecards for insert with check (can_score_match(match_id));
create policy scorecards_update on scorecards for update using (can_score_match(match_id)) with check (can_score_match(match_id));

-- No deletes on the event log / audit trail from the API at all (no delete policies = denied under RLS).

-- ------------------------------------------------------------------ RPC: append (idempotent + transactional)
-- p_delivery carries the engine-computed projection for kind = 'delivery' (null otherwise).
-- Returns { duplicate: bool, seq: bigint, event_row_id: uuid }.
create function append_match_event(
  p_innings uuid,
  p_event_id text,
  p_kind event_kind,
  p_payload jsonb,
  p_delivery jsonb default null,
  p_detection uuid default null,
  p_corrects text default null
) returns jsonb
language plpgsql security invoker set search_path = public as $$
declare
  v_match uuid;
  v_status text;
  v_row match_events;
  v_seq bigint;
  v_id uuid;
begin
  -- Serialise writers per innings. Lock first so concurrent retries see each other.
  select i.match_id, i.status into v_match, v_status from innings i where i.id = p_innings for update;
  if v_match is null then
    raise exception 'innings % not found or not accessible', p_innings using errcode = 'P0002';
  end if;
  if not can_score_match(v_match) then
    raise exception 'not allowed to score this match' using errcode = '42501';
  end if;

  select * into v_row from match_events where innings_id = p_innings and event_id = p_event_id;
  if found then
    return jsonb_build_object('duplicate', true, 'seq', v_row.seq, 'event_row_id', v_row.id);
  end if;

  if v_status = 'completed' and p_kind <> 'endInnings' then
    raise exception 'innings is completed' using errcode = 'P0001';
  end if;

  select coalesce(max(seq), 0) + 1 into v_seq from match_events where innings_id = p_innings;

  insert into match_events (match_id, innings_id, event_id, seq, kind, payload, detection_id, corrects_event_id)
  values (v_match, p_innings, p_event_id, v_seq, p_kind, p_payload, p_detection, p_corrects)
  returning id into v_id;

  if p_kind = 'delivery' and p_delivery is not null then
    insert into deliveries (
      event_row_id, match_id, innings_id, over_no, ball_in_over, is_legal, total_runs, bat_runs,
      extra_type, extra_runs, striker_id, non_striker_id, bowler_id, wicket_type, player_out_id,
      video_ts_ms, shot_angle_deg, source, commentary
    ) values (
      v_id, v_match, p_innings,
      (p_delivery ->> 'over_no')::int, (p_delivery ->> 'ball_in_over')::int, (p_delivery ->> 'is_legal')::boolean,
      (p_delivery ->> 'total_runs')::int, coalesce((p_delivery ->> 'bat_runs')::int, 0),
      p_delivery ->> 'extra_type', coalesce((p_delivery ->> 'extra_runs')::int, 0),
      nullif(p_delivery ->> 'striker_id', '')::uuid, nullif(p_delivery ->> 'non_striker_id', '')::uuid,
      nullif(p_delivery ->> 'bowler_id', '')::uuid,
      p_delivery ->> 'wicket_type', nullif(p_delivery ->> 'player_out_id', '')::uuid,
      (p_delivery ->> 'video_ts_ms')::bigint, (p_delivery ->> 'shot_angle_deg')::real,
      coalesce(p_delivery ->> 'source', 'manual'), coalesce(p_delivery ->> 'commentary', '')
    );
  end if;

  return jsonb_build_object('duplicate', false, 'seq', v_seq, 'event_row_id', v_id);
end $$;

-- ------------------------------------------------------------------ RPC: void (rollback)
create function void_match_event(p_innings uuid, p_event_id text, p_reason text default '') returns jsonb
language plpgsql security invoker set search_path = public as $$
declare
  v_match uuid;
  v_row match_events;
begin
  select i.match_id into v_match from innings i where i.id = p_innings for update;
  if v_match is null then raise exception 'innings not found or not accessible' using errcode = 'P0002'; end if;
  if not can_score_match(v_match) then raise exception 'not allowed to score this match' using errcode = '42501'; end if;

  select * into v_row from match_events where innings_id = p_innings and event_id = p_event_id;
  if not found then raise exception 'event % not found', p_event_id using errcode = 'P0002'; end if;
  if v_row.voided then return jsonb_build_object('already_voided', true, 'seq', v_row.seq); end if;

  update match_events set voided = true, voided_at = now(), voided_by = auth.uid(), void_reason = p_reason where id = v_row.id;
  update deliveries set voided = true where event_row_id = v_row.id;
  -- A voided scoring event reopens a completed innings; the client recomputes and re-completes if still valid.
  update innings set status = 'inProgress', completion = null where id = p_innings and status = 'completed';
  return jsonb_build_object('already_voided', false, 'seq', v_row.seq);
end $$;

-- ------------------------------------------------------------------ RPC: correct = void + append in ONE transaction
create function correct_match_event(
  p_innings uuid,
  p_old_event_id text,
  p_new_event_id text,
  p_kind event_kind,
  p_payload jsonb,
  p_delivery jsonb default null,
  p_reason text default ''
) returns jsonb
language plpgsql security invoker set search_path = public as $$
declare
  v_void jsonb;
  v_new jsonb;
begin
  v_void := void_match_event(p_innings, p_old_event_id, coalesce(nullif(p_reason, ''), 'corrected'));
  v_new := append_match_event(p_innings, p_new_event_id, p_kind, p_payload, p_delivery, null, p_old_event_id);
  return jsonb_build_object('void', v_void, 'append', v_new);
end $$;

-- ------------------------------------------------------------------ RPC: record an umpire decision (audit row + detection status, atomic)
create function record_umpire_decision(
  p_detection uuid,
  p_decision review_decision,
  p_before jsonb default null,
  p_after jsonb default null,
  p_scoring_event_id text default null,
  p_reason text default ''
) returns jsonb
language plpgsql security invoker set search_path = public as $$
declare
  v_det ai_detections;
  v_new_status detection_status;
  v_system boolean := p_decision in ('auto_accepted', 'discarded');
begin
  select * into v_det from ai_detections where id = p_detection for update;
  if not found then raise exception 'detection not found or not accessible' using errcode = 'P0002'; end if;
  if v_system then
    if not can_score_match(v_det.match_id) then raise exception 'not allowed' using errcode = '42501'; end if;
  elsif not can_umpire_match(v_det.match_id) then
    raise exception 'only an umpire or the match owner can decide' using errcode = '42501';
  end if;

  -- Idempotent: deciding a non-pending detection again (except revert) is a no-op.
  if v_det.status <> 'pending' and p_decision not in ('reverted') and not v_system then
    return jsonb_build_object('noop', true, 'status', v_det.status);
  end if;

  v_new_status := case p_decision
    when 'auto_accepted' then 'auto_accepted'
    when 'confirmed' then 'confirmed'
    when 'corrected' then 'corrected'
    when 'discarded' then 'discarded'
    else 'rejected' end;  -- rejected + reverted

  update ai_detections set status = v_new_status where id = p_detection;
  insert into umpire_reviews (match_id, detection_id, decision, decided_by, before_value, after_value, scoring_event_id, reason)
  values (v_det.match_id, p_detection, p_decision, case when v_system then null else auth.uid() end, p_before, p_after, p_scoring_event_id, p_reason);
  return jsonb_build_object('noop', false, 'status', v_new_status);
end $$;

grant execute on function append_match_event(uuid, text, event_kind, jsonb, jsonb, uuid, text) to authenticated;
grant execute on function void_match_event(uuid, text, text) to authenticated;
grant execute on function correct_match_event(uuid, text, text, event_kind, jsonb, jsonb, text) to authenticated;
grant execute on function record_umpire_decision(uuid, review_decision, jsonb, jsonb, text, text) to authenticated;

-- ------------------------------------------------------------------ realtime
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table match_events, deliveries, scorecards, ai_detections, umpire_reviews, matches, innings;
  end if;
end $$;
