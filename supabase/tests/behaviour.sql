-- Behaviour tests. Each assertion raises an exception on failure (ON_ERROR_STOP aborts the run).
\set ON_ERROR_STOP on

create function pg_temp.act_as(u uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce(u::text, ''), false);
end $$;

create function pg_temp.assert(cond boolean, msg text) returns void language plpgsql as $$
begin if not coalesce(cond, false) then raise exception 'ASSERTION FAILED: %', msg; end if; end $$;

-- fixtures as superuser (bypasses RLS)
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-00000000000a', 'owner@x.io'),
  ('00000000-0000-0000-0000-00000000000b', 'umpire@x.io'),
  ('00000000-0000-0000-0000-00000000000c', 'stranger@x.io');
select pg_temp.assert((select count(*) from profiles) = 3, 'profile trigger creates a profile per user');

set role authenticated;
select pg_temp.act_as('00000000-0000-0000-0000-00000000000a');

insert into teams (id, name) values ('10000000-0000-0000-0000-000000000001', 'Lions'), ('10000000-0000-0000-0000-000000000002', 'Tigers');
insert into players (id, team_id, name) values
  ('20000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', 'L1'),
  ('20000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000002', 'T1');
insert into matches (id, team_a_id, team_b_id, ball, rules, status)
values ('30000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000002', 'tennis', '{"oversPerInnings":5}', 'live');
insert into innings (id, match_id, innings_number, batting_team_id, bowling_team_id, setup)
values ('40000000-0000-0000-0000-000000000001', '30000000-0000-0000-0000-000000000001', 1, '10000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000002', '{}');
insert into match_members (match_id, user_id, role) values ('30000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000b', 'umpire');

-- ---- idempotent append
select pg_temp.assert((append_match_event('40000000-0000-0000-0000-000000000001', 'evt-1', 'delivery',
  '{"runs":1}', '{"over_no":0,"ball_in_over":1,"is_legal":true,"total_runs":1,"bat_runs":1,"source":"manual"}') ->> 'duplicate')::boolean = false, 'first append is not a duplicate');
select pg_temp.assert((append_match_event('40000000-0000-0000-0000-000000000001', 'evt-1', 'delivery',
  '{"runs":1}', '{"over_no":0,"ball_in_over":1,"is_legal":true,"total_runs":1,"bat_runs":1}') ->> 'duplicate')::boolean = true, 'retry is reported as duplicate');
select pg_temp.assert((select count(*) from match_events) = 1, 'retry did not insert a second event');
select pg_temp.assert((select count(*) from deliveries) = 1, 'retry did not insert a second delivery');

select append_match_event('40000000-0000-0000-0000-000000000001', 'evt-2', 'delivery', '{"runs":4}',
  '{"over_no":0,"ball_in_over":2,"is_legal":true,"total_runs":4,"bat_runs":4}');
select pg_temp.assert((select array_agg(seq order by seq) from match_events) = array[1, 2]::bigint[], 'sequence numbers are gapless and ordered');

-- ---- void + correct (atomic)
select void_match_event('40000000-0000-0000-0000-000000000001', 'evt-2', 'mis-tap');
select pg_temp.assert((select voided from match_events where event_id = 'evt-2'), 'event is voided');
select pg_temp.assert((select d.voided from deliveries d join match_events e on e.id = d.event_row_id where e.event_id = 'evt-2'), 'delivery projection voided too');
select pg_temp.assert((select count(*) from match_events) = 2, 'void keeps the row (audit)');

select correct_match_event('40000000-0000-0000-0000-000000000001', 'evt-1', 'evt-1b', 'delivery', '{"runs":2}',
  '{"over_no":0,"ball_in_over":1,"is_legal":true,"total_runs":2,"bat_runs":2}', 'was a two');
select pg_temp.assert((select voided from match_events where event_id = 'evt-1'), 'corrected event voided');
select pg_temp.assert((select corrects_event_id from match_events where event_id = 'evt-1b') = 'evt-1', 'replacement links to original');
select pg_temp.assert((select count(*) from deliveries where not voided and innings_id = '40000000-0000-0000-0000-000000000001') = 1, 'one live delivery after correction');

-- ---- completed innings rejects new deliveries
update innings set status = 'completed' where id = '40000000-0000-0000-0000-000000000001';
do $$ begin
  begin
    perform append_match_event('40000000-0000-0000-0000-000000000001', 'evt-late', 'delivery', '{}', null);
    raise exception 'ASSERTION FAILED: append on completed innings should fail';
  exception when sqlstate 'P0001' then null; end;
end $$;
update innings set status = 'inProgress' where id = '40000000-0000-0000-0000-000000000001';

-- ---- detections + umpire decisions
insert into ai_detections (id, match_id, innings_id, ai_event_id, event_type, confidence, video_ts_ms, suggested)
values ('50000000-0000-0000-0000-000000000001', '30000000-0000-0000-0000-000000000001', '40000000-0000-0000-0000-000000000001', 'ai-1', 'dotBall', 0.6, 1200, '{"runs":0}');
do $$ begin
  begin
    insert into ai_detections (match_id, ai_event_id, event_type, confidence, video_ts_ms)
    values ('30000000-0000-0000-0000-000000000001', 'ai-1', 'dotBall', 0.6, 1200);
    raise exception 'ASSERTION FAILED: duplicate ai_event_id accepted';
  exception when unique_violation then null; end;
end $$;

-- umpire (non-owner member) can decide
select pg_temp.act_as('00000000-0000-0000-0000-00000000000b');
select pg_temp.assert((record_umpire_decision('50000000-0000-0000-0000-000000000001', 'confirmed', '{"runs":0}', '{"runs":0}', 'ai:ai-1') ->> 'noop')::boolean = false, 'umpire decision recorded');
select pg_temp.assert((record_umpire_decision('50000000-0000-0000-0000-000000000001', 'confirmed') ->> 'noop')::boolean = true, 'repeat decision is a no-op');
select pg_temp.assert((select count(*) from umpire_reviews) = 1, 'exactly one audit row');
select pg_temp.assert((select status from ai_detections) = 'confirmed', 'detection status updated');

-- ---- owner can add a member by e-mail; non-owners cannot
select pg_temp.act_as('00000000-0000-0000-0000-00000000000a');
select pg_temp.assert((add_match_member_by_email('30000000-0000-0000-0000-000000000001', 'STRANGER@x.io', 'scorer') ->> 'ok')::boolean, 'owner adds member by e-mail (case-insensitive)');
select pg_temp.assert((add_match_member_by_email('30000000-0000-0000-0000-000000000001', 'nobody@x.io', 'scorer') ->> 'reason') = 'user_not_found', 'unknown e-mail reported');
select pg_temp.assert((select count(*) from list_match_members('30000000-0000-0000-0000-000000000001')) = 2, 'owner lists members');
delete from match_members where user_id = '00000000-0000-0000-0000-00000000000c';
select pg_temp.act_as('00000000-0000-0000-0000-00000000000b');
do $$ begin
  begin
    perform add_match_member_by_email('30000000-0000-0000-0000-000000000001', 'stranger@x.io', 'umpire');
    raise exception 'ASSERTION FAILED: umpire assigned a role';
  exception when sqlstate '42501' then null; end;
end $$;
select pg_temp.assert((select count(*) from list_match_members('30000000-0000-0000-0000-000000000001')) = 0, 'non-owner sees no member list');

-- ---- RLS: stranger sees nothing, can write nothing
select pg_temp.act_as('00000000-0000-0000-0000-00000000000c');
select pg_temp.assert((select count(*) from matches) = 0, 'stranger cannot read private matches');
select pg_temp.assert((select count(*) from teams) = 0, 'stranger cannot read teams');
select pg_temp.assert((select count(*) from match_events) = 0, 'stranger cannot read events');
do $$ begin
  begin
    perform append_match_event('40000000-0000-0000-0000-000000000001', 'evil', 'delivery', '{}', null);
    raise exception 'ASSERTION FAILED: stranger could append';
  exception when sqlstate 'P0002' or sqlstate '42501' then null; end;
end $$;
do $$ begin
  begin
    insert into umpire_reviews (match_id, detection_id, decision) values ('30000000-0000-0000-0000-000000000001', '50000000-0000-0000-0000-000000000001', 'confirmed');
    raise exception 'ASSERTION FAILED: stranger inserted a review';
  exception when insufficient_privilege then null; end;
end $$;
do $$ begin
  begin
    insert into matches (team_a_id, team_b_id, ball, rules) values ('10000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000002', 'tennis', '{}');
    raise exception 'ASSERTION FAILED: stranger created a match with someone else''s teams';
  exception when insufficient_privilege then null; end;
end $$;

-- ---- public matches are viewable (read-only) once the owner shares them
select pg_temp.act_as('00000000-0000-0000-0000-00000000000a');
update matches set is_public = true where id = '30000000-0000-0000-0000-000000000001';
select pg_temp.act_as('00000000-0000-0000-0000-00000000000c');
select pg_temp.assert((select count(*) from matches) = 1, 'public match is readable');
select pg_temp.assert((select count(*) from match_events) = 3, 'public match events are readable');
select pg_temp.assert((select count(*) from umpire_reviews) = 1, 'audit trail is readable on public match');
do $$ begin
  begin
    perform append_match_event('40000000-0000-0000-0000-000000000001', 'evil2', 'delivery', '{}', null);
    raise exception 'ASSERTION FAILED: viewer could append to public match';
  exception when sqlstate '42501' or sqlstate 'P0002' then null; end;
end $$;

-- ---- no deletes of the audit trail by anyone
select pg_temp.act_as('00000000-0000-0000-0000-00000000000a');
delete from umpire_reviews;
select pg_temp.assert((select count(*) from umpire_reviews) = 1, 'audit trail cannot be deleted through RLS');
delete from match_events;
select pg_temp.assert((select count(*) from match_events) = 3, 'event log cannot be deleted through RLS');

reset role;
\echo 'behaviour tests ok'
