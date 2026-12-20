import type { BallRecord } from '../engine/types';

/** Row shape accepted by the append_match_event RPC's p_delivery argument. */
export interface DeliveryProjection {
  over_no: number;
  ball_in_over: number;
  is_legal: boolean;
  total_runs: number;
  bat_runs: number;
  extra_type: string | null;
  extra_runs: number;
  striker_id: string;
  non_striker_id: string | null;
  bowler_id: string;
  wicket_type: string | null;
  player_out_id: string | null;
  video_ts_ms: number | null;
  shot_angle_deg: number | null;
  source: 'manual' | 'ai' | 'test_injection';
  commentary: string;
}

export function projectDelivery(b: BallRecord): DeliveryProjection {
  return {
    over_no: b.over,
    ball_in_over: b.legalBallsInOver,
    is_legal: b.legal,
    total_runs: b.totalRuns,
    bat_runs: b.batRuns,
    extra_type: b.extraType,
    extra_runs: b.extraRuns,
    striker_id: b.strikerId,
    non_striker_id: b.nonStrikerId,
    bowler_id: b.bowlerId,
    wicket_type: b.wicket?.type ?? null,
    player_out_id: b.wicket?.playerOutId ?? null,
    video_ts_ms: b.meta?.videoTimestampMs ?? null,
    shot_angle_deg: b.meta?.shotAngleDeg ?? null,
    source: b.meta?.source ?? 'manual',
    commentary: b.commentary,
  };
}
