import type { MatchController, MatchBundle } from '../lib/controller';
import { currentRunRate, lastLegalBalls, oversText, requiredRunRate, runsRequired, ballsRemaining, strikeRate, wicketsInHand } from '../engine/stats';
import type { BallRecord, InningsState } from '../engine/types';
import { Badge, Card, cx, fmt, LiveDot } from './ui';

export function BallChip({ b }: { b: BallRecord }) {
  const tone = b.wicket ? 'bg-bad/20 text-bad border-bad/50' : b.input.boundary === 'six' ? 'bg-live text-ink border-live' : b.input.boundary === 'four' ? 'bg-live-dim/60 text-live border-live-dim' : b.extraType ? 'bg-warn/15 text-warn border-warn/40' : 'bg-panel-2 text-slate-200 border-line-2';
  return <span className={cx('num inline-flex h-8 min-w-8 items-center justify-center rounded-full border px-1.5 text-xs font-semibold', tone)} title={b.commentary}>{b.label}</span>;
}

export function nameOf(bundle: MatchBundle, id: string | null | undefined) {
  return id ? bundle.players[id]?.name ?? '—' : '—';
}

export function ScoreHeader({ bundle, s }: { bundle: MatchBundle; s: InningsState }) {
  const crr = currentRunRate(s);
  const need = runsRequired(s);
  const rrr = requiredRunRate(s);
  const left = ballsRemaining(s);
  const total = s.rules.oversPerInnings;
  return (
    <div className="card overflow-hidden">
      <div className="bg-navy px-4 py-3">
        <div className="flex items-center justify-between gap-2 text-xs text-mute">
          <span>{s.setup.bowlingTeamName} bowling · {bundle.match.ground || 'Ground not set'} · {bundle.match.ball === 'tennis' ? 'Tennis ball' : 'Leather ball'}</span>
          {bundle.match.status === 'live' && s.status === 'inProgress' ? <Badge tone="live"><LiveDot /> LIVE</Badge> : <Badge>{s.status === 'completed' ? 'Innings complete' : bundle.match.status}</Badge>}
        </div>
        <div className="mt-1 flex flex-wrap items-baseline gap-x-4 gap-y-1">
          <h2 className="text-base font-semibold sm:text-lg">{s.setup.battingTeamName}</h2>
          <div className="num text-4xl font-bold leading-none sm:text-5xl">{s.runs}<span className="text-mute">/</span>{s.wickets}</div>
          <div className="num text-lg text-slate-300">({oversText(s)}<span className="text-mute"> / {total}</span>)</div>
        </div>
        <div className="num mt-2 flex flex-wrap gap-x-5 gap-y-1 text-sm text-slate-300">
          <span>CRR <b className="text-white">{fmt.rate(crr)}</b></span>
          {s.target !== null && <>
            <span>Target <b className="text-white">{s.target}</b></span>
            <span>Need <b className="text-white">{need}</b> from <b className="text-white">{left}</b> balls</span>
            <span>RRR <b className="text-white">{fmt.rate(rrr)}</b></span>
          </>}
          <span>Wkts in hand <b className="text-white">{wicketsInHand(s)}</b></span>
        </div>
        {bundle.match.result_text && <p className="mt-2 text-sm font-medium text-live">{bundle.match.result_text}</p>}
      </div>
    </div>
  );
}

export function Scoreboard({ controller, bundle }: { controller: MatchController; bundle: MatchBundle }) {
  const inn = bundle.innings[bundle.innings.length - 1];
  const s = inn ? controller.session(inn.id)?.state : undefined;
  if (!inn || !s) return null;
  const first = bundle.innings.length > 1 ? controller.session(bundle.innings[0].id)?.state : undefined;
  const striker = s.striker ? s.batters[s.striker] : null;
  const non = s.nonStriker ? s.batters[s.nonStriker] : null;
  const bowler = s.bowler ? s.bowlers[s.bowler] : null;
  const six = lastLegalBalls(s, 6);
  const ex = s.extras;
  const exTotal = ex.wides + ex.noBalls + ex.byes + ex.legByes + ex.penalty;
  const p = s.partnership;

  return (
    <div className="space-y-4">
      <ScoreHeader bundle={bundle} s={s} />
      {first && <p className="num text-xs text-mute">{first.setup.battingTeamName} {first.runs}/{first.wickets} ({oversText(first)})</p>}
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="At the crease">
          <table className="w-full text-sm">
            <thead className="label"><tr><th className="pb-1 text-left font-normal">Batter</th><th className="pb-1 text-right font-normal">R</th><th className="pb-1 text-right font-normal">B</th><th className="pb-1 text-right font-normal">4s</th><th className="pb-1 text-right font-normal">6s</th><th className="pb-1 text-right font-normal">SR</th></tr></thead>
            <tbody className="num">
              {[striker, non].map((b, i) => b ? (
                <tr key={b.id} className="border-t border-line"><td className="py-1.5 font-medium">{b.name}{i === 0 && <span className="ml-1 text-live">*</span>}</td><td className="text-right">{b.runs}</td><td className="text-right">{b.balls}</td><td className="text-right">{b.fours}</td><td className="text-right">{b.sixes}</td><td className="text-right text-mute">{fmt.sr(strikeRate(b.runs, b.balls))}</td></tr>
              ) : null)}
            </tbody>
          </table>
          {p && <p className="num mt-3 text-xs text-mute">Partnership <b className="text-slate-200">{p.runs}</b> runs · {p.balls} balls</p>}
          {bowler && (
            <div className="num mt-3 flex flex-wrap items-center justify-between border-t border-line pt-3 text-sm">
              <span className="font-medium">{bowler.name}</span>
              <span className="text-slate-300">{Math.floor(bowler.legalBalls / s.rules.ballsPerOver)}.{bowler.legalBalls % s.rules.ballsPerOver}-{bowler.maidens}-{bowler.runs}-{bowler.wickets}</span>
            </div>
          )}
        </Card>
        <Card title="This over & extras">
          <div className="flex flex-wrap gap-1.5" aria-label="Last six deliveries">{six.length ? six.map((b) => <BallChip key={b.eventId} b={b} />) : <span className="text-sm text-mute">No deliveries yet.</span>}</div>
          <p className="num mt-4 text-sm text-slate-300">Extras <b className="text-white">{exTotal}</b> <span className="text-mute">(wd {ex.wides}, nb {ex.noBalls}, b {ex.byes}, lb {ex.legByes}, pen {ex.penalty})</span></p>
          {s.freeHit && <p className="mt-2"><Badge tone="warn">FREE HIT</Badge></p>}
          {s.fallOfWickets.length > 0 && <p className="num mt-4 text-xs text-mute">FoW: {s.fallOfWickets.map((f) => `${f.runs}/${f.wicket} (${nameOf(bundle, f.playerId)}, ${f.overs})`).join(' · ')}</p>}
        </Card>
      </div>
      <Card title="Ball-by-ball">
        {s.balls.length === 0 ? <p className="text-sm text-mute">Waiting for the first ball.</p> : (
          <ul className="max-h-80 divide-y divide-line overflow-y-auto">
            {[...s.balls].reverse().slice(0, 40).map((b) => (
              <li key={b.eventId} className="flex items-start gap-3 py-2 text-sm"><BallChip b={b} /><span className="pt-1 text-slate-300">{b.commentary}{b.meta?.source === 'ai' && <span className="ml-2 text-[11px] text-mute">AI-assisted</span>}</span></li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
