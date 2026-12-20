import { useState } from 'react';
import type { ControllerView, MatchController } from '../lib/controller';
import type { DeliveryInput, DismissalType, ExtraType } from '../engine/types';
import { pendingItems, type ReviewItem } from '../engine/umpire';
import { useToast } from '../hooks/useToast';
import { Badge, Card, cx, Empty, Field } from './ui';

export const clock = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;

export function describe(i: DeliveryInput | null): string {
  if (!i) return 'No score change suggested: the umpire must enter the outcome.';
  const parts: string[] = [];
  if (i.extra) parts.push(({ wide: 'Wide', noBall: 'No-ball', bye: 'Byes', legBye: 'Leg byes' } as const)[i.extra]);
  if (i.boundary) parts.push(i.boundary === 'four' ? 'FOUR' : 'SIX'); else parts.push(`${i.runs} run${i.runs === 1 ? '' : 's'}`);
  if (i.dismissal) parts.push(`WICKET (${i.dismissal.type}${i.dismissal.playerOutId === '__striker__' ? ', striker' : ''})`);
  return parts.join(' · ');
}

const confTone = (c: number) => (c >= 0.85 ? 'bg-live' : c >= 0.6 ? 'bg-warn' : 'bg-bad');

function CorrectForm({ onSubmit, onCancel }: { onSubmit: (i: DeliveryInput) => void; onCancel: () => void }) {
  const [runs, setRuns] = useState(0);
  const [boundary, setBoundary] = useState<'' | 'four' | 'six'>('');
  const [extra, setExtra] = useState<'' | ExtraType>('');
  const [wicket, setWicket] = useState<'' | DismissalType>('');
  return (
    <div className="mt-3 space-y-3 rounded-md border border-line-2 bg-ink-2 p-3">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Field label="Runs run"><input className="input num" type="number" min={0} max={8} value={runs} disabled={!!boundary} onChange={(e) => setRuns(Math.max(0, Number(e.target.value)))} /></Field>
        <Field label="Boundary"><select className="input" value={boundary} onChange={(e) => setBoundary(e.target.value as '' | 'four' | 'six')}><option value="">None</option><option value="four">Four</option><option value="six">Six</option></select></Field>
        <Field label="Extra"><select className="input" value={extra} onChange={(e) => setExtra(e.target.value as '' | ExtraType)}><option value="">None</option><option value="wide">Wide</option><option value="noBall">No-ball</option><option value="bye">Bye</option><option value="legBye">Leg bye</option></select></Field>
        <Field label="Wicket (striker)"><select className="input" value={wicket} onChange={(e) => setWicket(e.target.value as '' | DismissalType)}><option value="">No wicket</option><option value="bowled">Bowled</option><option value="caught">Caught</option><option value="lbw">LBW</option><option value="stumped">Stumped</option><option value="hitWicket">Hit wicket</option><option value="runOut">Run out</option></select></Field>
      </div>
      <div className="flex justify-end gap-2"><button className="btn" onClick={onCancel}>Cancel</button>
        <button className="btn btn-primary" onClick={() => onSubmit({ extra: extra || null, runs: boundary ? 0 : runs, boundary: boundary || null, dismissal: wicket ? { type: wicket, playerOutId: '__striker__' } : null })}>Score this instead</button></div>
    </div>
  );
}

function Item({ it, controller, canUmpire }: { it: ReviewItem; controller: MatchController; canUmpire: boolean }) {
  const toast = useToast();
  const [correcting, setCorrecting] = useState(false);
  const e = it.event;
  const run = (fn: () => void) => { try { fn(); } catch (err) { toast((err as Error).message, 'error'); } };
  return (
    <li className="rounded-lg border border-line bg-panel p-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold">{e.type}</span>
        <Badge tone={e.maturity === 'validated' ? 'live' : 'warn'}>{e.maturity === 'validated' ? 'validated' : 'experimental'}</Badge>
        <span className="num ml-auto text-xs text-mute">video {clock(e.videoTimestampMs)}</span>
      </div>
      <div className="mt-2 flex items-center gap-2" title="Heuristic score, not a calibrated probability">
        <div className="h-1.5 w-28 rounded bg-line"><div className={cx('h-1.5 rounded', confTone(e.confidence))} style={{ width: `${Math.round(e.confidence * 100)}%` }} /></div>
        <span className="num text-xs text-slate-300">{Math.round(e.confidence * 100)}% confidence</span>
      </div>
      <p className="mt-2 text-sm text-slate-300">{e.explanation}</p>
      <p className="mt-2 text-sm"><span className="label mr-2">Suggested</span><b>{describe(e.suggested)}</b></p>
      <p className="mt-1 text-xs text-mute-2">Why it is here: {it.routeReason}. {e.replayClipUrl ? '' : e.replayWindowMs ? `Replay clip unavailable; source window ${clock(e.replayWindowMs[0])}–${clock(e.replayWindowMs[1])}.` : 'No replay clip available.'}</p>
      {canUmpire ? (
        <div className="mt-3 flex flex-wrap gap-2">
          <button className="btn btn-primary" disabled={!e.suggested} onClick={() => run(() => controller.confirmAi(e.id))}>Confirm</button>
          <button className="btn" onClick={() => run(() => controller.rejectAi(e.id))}>Reject</button>
          <button className="btn" onClick={() => setCorrecting((c) => !c)}>Correct manually</button>
        </div>
      ) : <p className="mt-3 text-xs text-mute">Only an umpire or the match owner can decide.</p>}
      {correcting && <CorrectForm onCancel={() => setCorrecting(false)} onSubmit={(i) => { run(() => { controller.correctAi(e.id, i); setCorrecting(false); }); }} />}
    </li>
  );
}

export function UmpireDesk({ controller, view }: { controller: MatchController; view: ControllerView }) {
  const toast = useToast();
  const pending = pendingItems(view.desk);
  const decided = view.desk.order.map((id) => view.desk.items[id]).filter((i) => i.status !== 'pending').reverse();
  const reviews = view.bundle?.reviews ?? [];
  const nameFor = (aiId: string) => view.desk.items[aiId]?.event.type ?? aiId;
  const detById = new Map((view.bundle?.detections ?? []).map((d) => [d.id, d]));
  return (
    <div className="space-y-5">
      <Card title={`Review queue (${pending.length})`}>
        {pending.length === 0 ? <Empty title="Nothing to review" body="Low-confidence and always-review events (wickets, wides, no-balls, boundaries) from the AI appear here. Manual scoring never needs this queue." /> :
          <ul className="space-y-3">{pending.map((it) => <Item key={it.event.id} it={it} controller={controller} canUmpire={view.canUmpire} />)}</ul>}
      </Card>
      <Card title="Decisions">
        {decided.length === 0 ? <p className="text-sm text-mute">No AI decisions yet.</p> : (
          <ul className="divide-y divide-line text-sm">
            {decided.slice(0, 30).map((it) => (
              <li key={it.event.id} className="flex flex-wrap items-center gap-2 py-2.5">
                <span className="font-medium">{it.event.type}</span><Badge tone={it.status === 'rejected' || it.status === 'discarded' ? 'bad' : 'live'}>{it.status}</Badge>
                <span className="num text-xs text-mute">{Math.round(it.event.confidence * 100)}% · video {clock(it.event.videoTimestampMs)}</span>
                {view.canUmpire && it.scoringEventId && ['autoAccepted', 'confirmed', 'corrected'].includes(it.status) &&
                  <button className="btn btn-ghost ml-auto min-h-8 px-2 py-1 text-xs" onClick={() => { try { controller.revertAi(it.event.id); } catch (e) { toast((e as Error).message, 'error'); } }}>Revert</button>}
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card title="Audit trail">
        {reviews.length === 0 && view.desk.audit.length === 0 ? <p className="text-sm text-mute">No decisions recorded.</p> : (
          <div className="max-h-72 overflow-auto">
            <table className="w-full text-xs">
              <thead className="label sticky top-0 bg-panel"><tr><th className="py-1 text-left font-normal">Time</th><th className="text-left font-normal">Event</th><th className="text-left font-normal">Decision</th><th className="text-left font-normal">By</th><th className="text-left font-normal">Note</th></tr></thead>
              <tbody>
                {[...reviews].reverse().map((r) => (
                  <tr key={r.id} className="border-t border-line align-top"><td className="num py-1.5 text-mute">{new Date(r.decided_at).toLocaleTimeString()}</td><td>{detById.get(r.detection_id)?.event_type ?? nameFor(r.detection_id)}</td><td>{r.decision}</td><td className="text-mute">{r.decided_by ? 'umpire' : 'system'}</td><td className="text-mute">{r.reason}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
