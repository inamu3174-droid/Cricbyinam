import type { InningsEvent } from '../engine/types';

export interface EventRow {
  event_id: string;
  seq: number;
  payload: InningsEvent;
  voided: boolean;
  corrects_event_id: string | null;
}

/**
 * Rebuild the engine's event order from database rows.
 *
 * The database assigns `seq` in arrival order, so a correction (which arrives last) would replay
 * AFTER later deliveries. The engine's correct() semantics are "replace in place", so a row with
 * `corrects_event_id` is moved to sit directly after the event it corrects.
 */
export function orderEvents(rows: EventRow[]): { log: InningsEvent[]; voided: string[] } {
  const sorted = [...rows].sort((a, b) => a.seq - b.seq);
  const byTarget = new Map<string, EventRow[]>();
  const main: EventRow[] = [];
  const ids = new Set(sorted.map((r) => r.event_id));
  for (const r of sorted) {
    if (r.corrects_event_id && ids.has(r.corrects_event_id)) {
      const list = byTarget.get(r.corrects_event_id) ?? [];
      list.push(r);
      byTarget.set(r.corrects_event_id, list);
    } else main.push(r);
  }
  const out: EventRow[] = [];
  const place = (r: EventRow) => {
    out.push(r);
    for (const c of byTarget.get(r.event_id) ?? []) place(c);
  };
  main.forEach(place);
  return { log: out.map((r) => r.payload), voided: out.filter((r) => r.voided).map((r) => r.event_id) };
}
