import { useState } from 'react';
import type { MatchBundle, MatchController } from '../lib/controller';
import type { DeliveryInput, DismissalType, ExtraType, InningsState } from '../engine/types';
import { useToast } from '../hooks/useToast';
import { Card, cx, Field } from './ui';

type NbKind = 'bat' | 'bye' | 'legBye';

export function useGuard() {
  const toast = useToast();
  return (fn: () => void) => { try { fn(); } catch (e) { toast((e as Error).message, 'error'); } };
}

function IncomingBatter({ s, controller, bundle }: { s: InningsState; controller: MatchController; bundle: MatchBundle }) {
  const guard = useGuard();
  const options = Object.values(s.batters).filter((b) => (b.status === 'yetToBat' || b.status === 'retiredHurt') && b.id !== s.striker && b.id !== s.nonStriker);
  return (
    <Card title="Select the incoming batter">
      <div className="grid gap-2 sm:grid-cols-2">
        {options.map((b) => (
          <button key={b.id} className="btn justify-between" onClick={() => guard(() => controller.addEvent({ id: crypto.randomUUID(), kind: 'selectBatter', playerId: b.id }))}>
            <span>{b.name}</span><span className="text-xs text-mute">{b.status === 'retiredHurt' ? 'retired hurt' : bundle.players[b.id]?.role}</span>
          </button>
        ))}
      </div>
    </Card>
  );
}

function IncomingBowler({ s, controller }: { s: InningsState; controller: MatchController }) {
  const guard = useGuard();
  const max = s.rules.maxOversPerBowler;
  return (
    <Card title={`Over ${s.currentOver.index + 1}: select the bowler`}>
      <div className="grid gap-2 sm:grid-cols-2">
        {Object.values(s.bowlers).map((b) => {
          const consecutive = !s.rules.allowConsecutiveOvers && s.lastOverBowler === b.id;
          const quota = max !== null && b.legalBalls >= max * s.rules.ballsPerOver;
          return (
            <button key={b.id} disabled={consecutive || quota} className="btn justify-between"
              onClick={() => guard(() => controller.addEvent({ id: crypto.randomUUID(), kind: 'selectBowler', playerId: b.id }))}>
              <span>{b.name}</span>
              <span className="num text-xs text-mute">{consecutive ? 'bowled last over' : quota ? 'quota used' : `${Math.floor(b.legalBalls / s.rules.ballsPerOver)}.${b.legalBalls % s.rules.ballsPerOver}-${b.maidens}-${b.runs}-${b.wickets}`}</span>
            </button>
          );
        })}
      </div>
    </Card>
  );
}

const DISMISSALS: Array<{ id: DismissalType; label: string; needsFielder?: boolean; anyBatter?: boolean }> = [
  { id: 'bowled', label: 'Bowled' }, { id: 'caught', label: 'Caught', needsFielder: true }, { id: 'lbw', label: 'LBW' },
  { id: 'stumped', label: 'Stumped', needsFielder: true }, { id: 'runOut', label: 'Run out', needsFielder: true, anyBatter: true },
  { id: 'hitWicket', label: 'Hit wicket' }, { id: 'obstructingField', label: 'Obstructing field', anyBatter: true },
  { id: 'handledBall', label: 'Handled ball' }, { id: 'hitBallTwice', label: 'Hit ball twice' },
];

function WicketDialog({ s, bundle, extra, onClose, onSubmit }: {
  s: InningsState; bundle: MatchBundle; extra: ExtraType | null; onClose: () => void;
  onSubmit: (d: { type: DismissalType; playerOutId: string; fielderId?: string; crossed: boolean; runs: number }) => void;
}) {
  const [type, setType] = useState<DismissalType>('bowled');
  const def = DISMISSALS.find((d) => d.id === type)!;
  const [out, setOut] = useState(s.striker!);
  const [fielder, setFielder] = useState('');
  const [runs, setRuns] = useState(0);
  const [crossed, setCrossed] = useState(false);
  const fielders = s.setup.bowlingPlayers;
  const allowRuns = def.anyBatter || type === 'handledBall' || type === 'hitBallTwice';
  const nm = (id: string | null) => (id ? s.batters[id]?.name : '');
  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center bg-black/60 p-3 sm:items-center" role="dialog" aria-modal="true" aria-label="Record wicket">
      <div className="card w-full max-w-md space-y-4 p-4">
        <h3 className="font-semibold">Record wicket{extra ? ` (on a ${extra === 'noBall' ? 'no-ball' : extra})` : ''}</h3>
        <div className="grid grid-cols-3 gap-1.5">
          {DISMISSALS.map((d) => <button key={d.id} className={cx('btn px-2 text-xs', type === d.id && 'border-live text-live')} onClick={() => { setType(d.id); if (!d.anyBatter) setOut(s.striker!); }}>{d.label}</button>)}
        </div>
        {def.anyBatter && s.nonStriker && (
          <Field label="Batter out">
            <select className="input" value={out} onChange={(e) => setOut(e.target.value)}>
              <option value={s.striker!}>{nm(s.striker)} (striker)</option><option value={s.nonStriker}>{nm(s.nonStriker)} (non-striker)</option>
            </select>
          </Field>
        )}
        {def.needsFielder && (
          <Field label={type === 'stumped' ? 'Wicket-keeper' : 'Fielder'}>
            <select className="input" value={fielder} onChange={(e) => setFielder(e.target.value)}>
              <option value="">Not recorded</option>
              {fielders.map((f) => <option key={f.id} value={f.id}>{f.name}{type === 'caught' && f.id === s.bowler ? ' (bowler: c & b)' : ''}</option>)}
            </select>
          </Field>
        )}
        {allowRuns && (
          <>
            <Field label="Runs completed before the wicket"><input className="input num" type="number" min={0} max={6} value={runs} onChange={(e) => setRuns(Math.max(0, Number(e.target.value)))} /></Field>
            <label className="flex items-center gap-2 text-sm text-mute"><input type="checkbox" className="accent-[#3ddc84]" checked={crossed} onChange={(e) => setCrossed(e.target.checked)} />Batters had crossed for the run in progress</label>
          </>
        )}
        <p className="text-xs text-mute">{bundle.players[out]?.name} will be recorded as out. The bowler is credited only for bowled, caught, LBW, stumped and hit wicket.</p>
        <div className="flex justify-end gap-2"><button className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" onClick={() => onSubmit({ type, playerOutId: out, fielderId: fielder || undefined, crossed, runs: allowRuns ? runs : 0 })}>Confirm wicket</button></div>
      </div>
    </div>
  );
}

export function ScoringPad({ controller, bundle, s }: { controller: MatchController; bundle: MatchBundle; s: InningsState }) {
  const guard = useGuard();
  const [extra, setExtra] = useState<ExtraType | null>(null);
  const [nbKind, setNbKind] = useState<NbKind>('bat');
  const [overthrows, setOverthrows] = useState(0);
  const [overBoundary, setOverBoundary] = useState(false);
  const [wicketOpen, setWicketOpen] = useState(false);
  const [more, setMore] = useState(false);
  const [penalty, setPenalty] = useState(5);

  if (s.status === 'completed') return null;
  if (s.pending.batter) return <IncomingBatter s={s} controller={controller} bundle={bundle} />;
  if (s.pending.bowler) return <IncomingBowler s={s} controller={controller} />;

  const reset = () => { setExtra(null); setNbKind('bat'); setOverthrows(0); setOverBoundary(false); };
  const submit = (runs: number, boundary?: 'four' | 'six', dismissal?: DeliveryInput['dismissal']) => {
    guard(() => {
      controller.score({ extra, noBallRunsType: extra === 'noBall' ? nbKind : undefined, runs: boundary ? 0 : runs, boundary: boundary ?? null, overthrows: overthrows || undefined, overthrowBoundary: overBoundary || undefined, dismissal: dismissal ?? null });
      reset();
    });
  };
  const ExtraBtn = ({ id, label }: { id: ExtraType; label: string }) => <button className={cx('btn flex-1', extra === id && 'border-warn text-warn')} aria-pressed={extra === id} onClick={() => setExtra(extra === id ? null : id)}>{label}</button>;

  return (
    <Card title={s.freeHit ? 'Score the ball — FREE HIT' : 'Score the ball'} action={<button className="btn btn-ghost min-h-0 px-2 py-1 text-xs" onClick={() => guard(() => controller.undo())}>Undo last</button>}>
      <div className="space-y-3">
        <div className="flex gap-2"><ExtraBtn id="wide" label="Wide" /><ExtraBtn id="noBall" label="No ball" /><ExtraBtn id="bye" label="Bye" /><ExtraBtn id="legBye" label="Leg bye" /></div>
        {extra === 'noBall' && (
          <div className="flex gap-2 text-xs" role="radiogroup" aria-label="Runs off the no-ball are">
            {(['bat', 'bye', 'legBye'] as const).map((k) => <button key={k} role="radio" aria-checked={nbKind === k} className={cx('btn flex-1 min-h-9 text-xs', nbKind === k && 'border-live text-live')} onClick={() => setNbKind(k)}>{k === 'bat' ? 'Off the bat' : k === 'bye' ? 'Byes' : 'Leg byes'}</button>)}
          </div>
        )}
        <div className="grid grid-cols-6 gap-2">
          {[0, 1, 2, 3].map((n) => <button key={n} className="btn num h-14 text-lg" onClick={() => submit(n)}>{n === 0 && !extra ? '•' : n}</button>)}
          <button className="btn num h-14 border-live-dim text-lg text-live" onClick={() => submit(0, 'four')}>4</button>
          <button className="btn num h-14 border-live bg-live text-lg text-ink" onClick={() => submit(0, 'six')}>6</button>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <label className="flex items-center gap-2 text-mute">Overthrows <input className="input num w-16 py-1" type="number" min={0} max={8} value={overthrows} onChange={(e) => setOverthrows(Math.max(0, Number(e.target.value)))} /></label>
          {overthrows > 0 && <label className="flex items-center gap-2 text-mute"><input type="checkbox" className="accent-[#3ddc84]" checked={overBoundary} onChange={(e) => setOverBoundary(e.target.checked)} />went to the boundary</label>}
          <button className="btn btn-danger ml-auto" onClick={() => setWicketOpen(true)}>Wicket</button>
          <button className="btn btn-ghost" onClick={() => setMore((m) => !m)}>{more ? 'Less' : 'More'}</button>
        </div>
        {extra && <p className="text-xs text-warn">The next run button will be recorded as {extra === 'wide' ? 'a wide' : extra === 'noBall' ? 'a no-ball' : extra === 'bye' ? 'byes' : 'leg byes'}. {extra === 'wide' ? 'Runs are those run beyond the penalty.' : ''}</p>}
        {more && (
          <div className="space-y-3 border-t border-line pt-3 text-sm">
            <div className="flex flex-wrap gap-2">
              {[s.striker, s.nonStriker].filter(Boolean).map((id) => (
                <span key={id} className="flex gap-1">
                  <button className="btn min-h-9 text-xs" onClick={() => guard(() => controller.addEvent({ id: crypto.randomUUID(), kind: 'retire', playerId: id!, retireType: 'retiredHurt' }))}>{s.batters[id!].name}: retire hurt</button>
                  <button className="btn min-h-9 text-xs" onClick={() => guard(() => controller.addEvent({ id: crypto.randomUUID(), kind: 'retire', playerId: id!, retireType: 'retiredOut' }))}>retire out</button>
                </span>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-mute">Penalty runs</span><input className="input num w-16 py-1" type="number" min={1} value={penalty} onChange={(e) => setPenalty(Math.max(1, Number(e.target.value)))} />
              <button className="btn min-h-9 text-xs" onClick={() => guard(() => controller.addEvent({ id: crypto.randomUUID(), kind: 'penalty', runs: penalty, awardedTo: 'batting' }))}>to batting side</button>
              <button className="btn min-h-9 text-xs" onClick={() => guard(() => controller.addEvent({ id: crypto.randomUUID(), kind: 'penalty', runs: penalty, awardedTo: 'fielding' }))}>to fielding side</button>
            </div>
            <button className="btn btn-danger min-h-9 text-xs" onClick={() => { if (confirm('Declare / end this innings now?')) guard(() => controller.addEvent({ id: crypto.randomUUID(), kind: 'endInnings', reason: 'declared' })); }}>End innings (declare)</button>
          </div>
        )}
      </div>
      {wicketOpen && (
        <WicketDialog s={s} bundle={bundle} extra={extra} onClose={() => setWicketOpen(false)}
          onSubmit={(d) => { setWicketOpen(false); submit(d.runs, undefined, { type: d.type, playerOutId: d.playerOutId, fielderId: d.fielderId, crossed: d.crossed }); }} />
      )}
    </Card>
  );
}
