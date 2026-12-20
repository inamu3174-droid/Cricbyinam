-- AI Cricket — core schema
-- Every table is owned by a user; every score-affecting write is an append to match_events.

create extension if not exists pgcrypto;

-- ------------------------------------------------------------------ enums
create type ball_type as enum ('tennis', 'leather');
create type match_status as enum ('setup', 'live', 'completed', 'abandoned');
create type member_role as enum ('scorer', 'umpire', 'viewer');
create type event_kind as enum ('delivery', 'penalty', 'selectBatter', 'selectBowler', 'retire', 'endInnings');
create type review_decision as enum ('auto_accepted', 'confirmed', 'rejected', 'corrected', 'reverted', 'discarded');
create type detection_status as enum ('pending', 'auto_accepted', 'confirmed', 'rejected', 'corrected', 'discarded');

-- ------------------------------------------------------------------ profiles
create table profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text not null default '',
  created_at timestamptz not null default now()
);

create function handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into profiles (id, display_name)
  values (new.id, coalesce(new.raw_user_meta_data ->> 'display_name', split_part(coalesce(new.email, ''), '@', 1)))
  on conflict (id) do nothing;
  return new;
end $$;

create trigger on_auth_user_created after insert on auth.users
  for each row execute function handle_new_user();

-- ------------------------------------------------------------------ teams & players
create table teams (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references profiles (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  short_name text check (short_name is null or char_length(short_name) between 1 and 6),
  logo_path text,
  created_at timestamptz not null default now(),
  unique (owner_id, name)
);
create index teams_owner_idx on teams (owner_id);

create table players (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references teams (id) on delete cascade,
  owner_id uuid not null default auth.uid() references profiles (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  role text not null default 'batter' check (role in ('batter', 'bowler', 'allrounder', 'keeper')),
  jersey_no int check (jersey_no is null or jersey_no between 0 and 999),
  created_at timestamptz not null default now()
);
create index players_team_idx on players (team_id);
create index players_owner_idx on players (owner_id);

-- ------------------------------------------------------------------ matches
create table matches (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references profiles (id) on delete cascade,
  team_a_id uuid not null references teams (id),
  team_b_id uuid not null references teams (id),
  ground text not null default '',
  ball ball_type not null,
  format text not null default 'custom',
  -- Full rule set (see web/src/engine/types.ts MatchRules). Kept as jsonb so organisers can change local rules.
  rules jsonb not null,
  toss_winner_id uuid references teams (id),
  toss_decision text check (toss_decision in ('bat', 'bowl')),
  status match_status not null default 'setup',
  is_public boolean not null default false,
  auto_mode boolean not null default false,
  thresholds jsonb,
  result_text text,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  completed_at timestamptz,
  check (team_a_id <> team_b_id),
  check (toss_winner_id is null or toss_winner_id in (team_a_id, team_b_id))
);
create index matches_owner_idx on matches (owner_id, created_at desc);
create index matches_status_idx on matches (status);
create index matches_public_idx on matches (is_public) where is_public;

-- Playing XI per match
create table match_players (
  match_id uuid not null references matches (id) on delete cascade,
  team_id uuid not null references teams (id),
  player_id uuid not null references players (id),
  batting_position int,
  primary key (match_id, player_id)
);
create index match_players_team_idx on match_players (match_id, team_id);

-- Permissions: scorers / umpires / viewers beyond the owner
create table match_members (
  match_id uuid not null references matches (id) on delete cascade,
  user_id uuid not null references profiles (id) on delete cascade,
  role member_role not null,
  created_at timestamptz not null default now(),
  primary key (match_id, user_id)
);
create index match_members_user_idx on match_members (user_id);

-- ------------------------------------------------------------------ innings
create table innings (
  id uuid primary key default gen_random_uuid(),
  match_id uuid not null references matches (id) on delete cascade,
  innings_number int not null check (innings_number >= 1),
  batting_team_id uuid not null references teams (id),
  bowling_team_id uuid not null references teams (id),
  -- Engine setup (openers, opening bowler, squads, target) so state can be rebuilt from the event log.
  setup jsonb not null,
  target int,
  status text not null default 'inProgress' check (status in ('inProgress', 'completed')),
  completion text,
  created_at timestamptz not null default now(),
  unique (match_id, innings_number),
  check (batting_team_id <> bowling_team_id)
);
create index innings_match_idx on innings (match_id);

-- ------------------------------------------------------------------ AI detections (created before events so events can reference them)
create table ai_detections (
  id uuid primary key default gen_random_uuid(),
  match_id uuid not null references matches (id) on delete cascade,
  innings_id uuid references innings (id) on delete cascade,
  -- Id produced by the AI service. (match_id, ai_event_id) is unique: re-delivery is a no-op.
  ai_event_id text not null,
  event_type text not null,
  confidence real not null check (confidence between 0 and 1),
  video_ts_ms bigint not null check (video_ts_ms >= 0),
  explanation text not null default '',
  suggested jsonb,
  maturity text not null default 'experimental' check (maturity in ('validated', 'experimental')),
  replay_clip_path text,
  status detection_status not null default 'pending',
  route_reason text not null default '',
  created_at timestamptz not null default now(),
  unique (match_id, ai_event_id)
);
create index ai_detections_match_status_idx on ai_detections (match_id, status, created_at);
create index ai_detections_innings_idx on ai_detections (innings_id);

-- ------------------------------------------------------------------ append-only event log (source of truth for scoring)
create table match_events (
  id uuid primary key default gen_random_uuid(),
  match_id uuid not null references matches (id) on delete cascade,
  innings_id uuid not null references innings (id) on delete cascade,
  -- Client/AI generated idempotency key. (innings_id, event_id) is unique so retries never double-score.
  event_id text not null,
  seq bigint not null,
  kind event_kind not null,
  payload jsonb not null,
  detection_id uuid references ai_detections (id) on delete set null,
  created_by uuid default auth.uid() references profiles (id),
  created_at timestamptz not null default now(),
  voided boolean not null default false,
  voided_at timestamptz,
  voided_by uuid references profiles (id),
  void_reason text,
  corrects_event_id text,
  unique (innings_id, event_id),
  unique (innings_id, seq)
);
create index match_events_match_idx on match_events (match_id, created_at);
create index match_events_innings_seq_idx on match_events (innings_id, seq);
create index match_events_detection_idx on match_events (detection_id) where detection_id is not null;

-- One row per delivery (projection written in the same transaction as its event).
create table deliveries (
  id uuid primary key default gen_random_uuid(),
  event_row_id uuid not null unique references match_events (id) on delete cascade,
  match_id uuid not null references matches (id) on delete cascade,
  innings_id uuid not null references innings (id) on delete cascade,
  over_no int not null check (over_no >= 0),
  ball_in_over int not null check (ball_in_over >= 0),
  is_legal boolean not null,
  total_runs int not null check (total_runs >= 0),
  bat_runs int not null default 0 check (bat_runs >= 0),
  extra_type text check (extra_type in ('wide', 'noBall', 'bye', 'legBye')),
  extra_runs int not null default 0 check (extra_runs >= 0),
  striker_id uuid references players (id),
  non_striker_id uuid references players (id),
  bowler_id uuid references players (id),
  wicket_type text,
  player_out_id uuid references players (id),
  video_ts_ms bigint,
  shot_angle_deg real,
  source text not null default 'manual' check (source in ('manual', 'ai', 'test_injection')),
  commentary text not null default '',
  voided boolean not null default false,
  created_at timestamptz not null default now()
);
create index deliveries_innings_idx on deliveries (innings_id, over_no, ball_in_over) where not voided;
create index deliveries_match_idx on deliveries (match_id) where not voided;
create index deliveries_striker_idx on deliveries (striker_id);
create index deliveries_bowler_idx on deliveries (bowler_id);

-- ------------------------------------------------------------------ umpire reviews (audit trail of every decision)
create table umpire_reviews (
  id uuid primary key default gen_random_uuid(),
  match_id uuid not null references matches (id) on delete cascade,
  detection_id uuid not null references ai_detections (id) on delete cascade,
  decision review_decision not null,
  decided_by uuid references profiles (id), -- null = system (auto-accept / discard)
  before_value jsonb,
  after_value jsonb,
  scoring_event_id text,
  reason text not null default '',
  decided_at timestamptz not null default now()
);
create index umpire_reviews_detection_idx on umpire_reviews (detection_id, decided_at);
create index umpire_reviews_match_idx on umpire_reviews (match_id, decided_at desc);

-- ------------------------------------------------------------------ scorecards (cached engine snapshot for fast live reads)
create table scorecards (
  innings_id uuid primary key references innings (id) on delete cascade,
  match_id uuid not null references matches (id) on delete cascade,
  runs int not null default 0,
  wickets int not null default 0,
  legal_balls int not null default 0,
  summary jsonb not null,
  last_seq bigint not null default 0,
  updated_at timestamptz not null default now()
);
create index scorecards_match_idx on scorecards (match_id);
