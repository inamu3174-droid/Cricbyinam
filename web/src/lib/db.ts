import type { InningsSetup, MatchRules } from '../engine/types';
import type { Thresholds } from '../engine/umpire';
import { supabase } from './supabase';

export interface TeamRow { id: string; owner_id: string; name: string; short_name: string | null; logo_path: string | null; created_at: string }
export interface PlayerRow { id: string; team_id: string; name: string; role: 'batter' | 'bowler' | 'allrounder' | 'keeper'; jersey_no: number | null }
export interface MatchRow {
  id: string; owner_id: string; team_a_id: string; team_b_id: string; ground: string; ball: 'tennis' | 'leather'; format: string;
  rules: MatchRules; toss_winner_id: string | null; toss_decision: 'bat' | 'bowl' | null;
  status: 'setup' | 'live' | 'completed' | 'abandoned'; is_public: boolean; auto_mode: boolean; thresholds: Thresholds | null;
  result_text: string | null; created_at: string; started_at: string | null; completed_at: string | null;
}
export interface InningsRow {
  id: string; match_id: string; innings_number: number; batting_team_id: string; bowling_team_id: string;
  setup: InningsSetup; target: number | null; status: 'inProgress' | 'completed'; completion: string | null;
}
export interface MatchPlayerRow { match_id: string; team_id: string; player_id: string; batting_position: number | null }
export interface DetectionRow {
  id: string; match_id: string; innings_id: string | null; ai_event_id: string; event_type: string; confidence: number;
  video_ts_ms: number; explanation: string; suggested: unknown; maturity: 'validated' | 'experimental';
  replay_clip_path: string | null; status: string; route_reason: string; created_at: string;
}
export interface ReviewRow {
  id: string; detection_id: string; decision: string; decided_by: string | null; before_value: unknown; after_value: unknown;
  scoring_event_id: string | null; reason: string; decided_at: string;
}

/** Throw a readable Error from a Supabase response. */
export function unwrap<T>(res: { data: T | null; error: { message: string; code?: string } | null }): T {
  if (res.error) {
    const e = new Error(res.error.message) as Error & { code?: string };
    e.code = res.error.code;
    throw e;
  }
  return res.data as T;
}

export const listTeams = async (): Promise<TeamRow[]> =>
  unwrap(await supabase.from('teams').select('*').order('name'));

export const listPlayers = async (teamId: string): Promise<PlayerRow[]> =>
  unwrap(await supabase.from('players').select('id,team_id,name,role,jersey_no').eq('team_id', teamId).order('name'));

export async function dashboardCounts() {
  const q = (status?: string) => {
    let b = supabase.from('matches').select('id', { count: 'exact', head: true });
    if (status) b = b.eq('status', status);
    return b;
  };
  const [all, live, done, teams] = await Promise.all([
    q(), q('live'), q('completed'), supabase.from('teams').select('id', { count: 'exact', head: true }),
  ]);
  for (const r of [all, live, done, teams]) if (r.error) throw new Error(r.error.message);
  return { total: all.count ?? 0, live: live.count ?? 0, completed: done.count ?? 0, teams: teams.count ?? 0 };
}

export const recentMatches = async (limit = 8) =>
  unwrap(
    await supabase
      .from('matches')
      .select('id,status,ball,format,ground,result_text,created_at,team_a:teams!matches_team_a_id_fkey(name),team_b:teams!matches_team_b_id_fkey(name)')
      .order('created_at', { ascending: false })
      .limit(limit),
  ) as unknown as Array<{
    id: string; status: MatchRow['status']; ball: MatchRow['ball']; format: string; ground: string; result_text: string | null; created_at: string;
    team_a: { name: string }; team_b: { name: string };
  }>;

export async function uploadTeamLogo(userId: string, file: File): Promise<string> {
  if (file.size > 2 * 1024 * 1024) throw new Error('Logo must be 2 MB or smaller.');
  const ext = (file.name.split('.').pop() ?? 'png').toLowerCase().replace(/[^a-z0-9]/g, '');
  const path = `${userId}/${crypto.randomUUID()}.${ext}`;
  const { error } = await supabase.storage.from('team-logos').upload(path, file, { contentType: file.type, upsert: false });
  if (error) throw new Error(error.message);
  return path;
}

export const logoUrl = (path: string | null): string | null =>
  path ? supabase.storage.from('team-logos').getPublicUrl(path).data.publicUrl : null;
