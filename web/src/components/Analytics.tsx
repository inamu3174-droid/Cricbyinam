import { useState } from 'react';
import type { MatchBundle, MatchController } from '../lib/controller';
import { computeResult, currentRunRate, economy, oversText, overByOver, runDistribution, strikeRate, wagonWheelPoints } from '../engine/stats';
import type { InningsState } from '../engine/types';
import { fmtOvers } from '../engine/innings';
import { Card, cx, Empty, fmt } from './ui';

function OverChart({ s }: { s: InningsState }) {
  const data = overByOver(s);
  if (data.length === 0) return <p className="text-sm text-mute">No completed deliveries yet.</p>;
  const max = Math.max(...data.map((d) => d.runs), 1);
  const bw = 26, gap = 8, h = 130, w = data.length * (bw + gap) + gap;
  return (
    <div className="overflow-x-auto">
      <svg width={Math.max(w, 260)} height={h + 30} role="img" aria-label="Runs per over">
        {data.map((d, i) => {
          const bh = (d.runs / max) * h;
          const x = gap + i * (bw + gap);
          return (
            <g key={d.over}>
              <rect x={x} y={h - bh} width={bw} height={bh} rx={3} fill={d.wickets ? '#ef6b6b' : '#3ddc84'} opacity={d.wickets ? 0.85 : 0.9} />
              <text x={x + bw / 2} y={h - bh - 4} textAnchor="middle" fontSize="10" fill="#cbd5e1" className="num">{d.runs}</text>
              <text x={x + bw / 2} y={h + 14} textAnchor="middle" fontSize="10" fill="#8a99ad">{d.over + 1}</text>
              {d.wickets > 0 && <text x={x + bw / 2} y={h + 26} textAnchor="middle" fontSize="9" fill="#ef6b6b">{'W'.repeat(Math.min(d.wickets, 3))}</text>}
            </g>
          );
        })}
      </svg>
      <p className="text-xs text-mute">Over number along the bottom; red bars contain a wicket.</p>
    </div>
  );
}

function Distribution({ s }: { s: InningsState }) {
  const d = runDistribution(s);
  const rows: Array<[string, number]> = [['Dots', d.dots], ['1s', d.ones], ['2s', d.twos], ['3s', d.threes], ['4s', d.fours], ['6s', d.sixes], ['Extras', d.extras]];
  const total = rows.reduce((a, [, n]) => a + n, 0);
  if (total === 0) return <p className="text-sm text-mute">No deliveries yet.</p>;
  return (
    <ul className="space-y-1.5">
      {rows.map(([label, n]) => (
        <li key={label} className="flex items-center gap-3 text-sm"><span className="w-12 text-mute">{label}</span>
          <div className="h-2 flex-1 rounded bg-line"><div className="h-2 rounded bg-live/80" style={{ width: `${(n / total) * 100}%` }} /></div>
          <span className="num w-8 text-right">{n}</span></li>
      ))}
    </ul>
  );
}

function WagonWheel({ s }: { s: InningsState }) {
  const pts = wagonWheelPoints(s);
  if (pts.length === 0) return <Empty title="No shot-direction data" body="A wagon wheel needs a measured direction for each scoring shot. None has been recorded for this innings, so nothing is drawn." />;
  const R = 110, c = 125;
  return (
    <svg viewBox="0 0 250 250" className="mx-auto max-w-[280px]" role="img" aria-label="Wagon wheel">
      <circle cx={c} cy={c} r={R} fill="#0e141b" stroke="#2b3a4d" />
      <circle cx={c} cy={c} r={R / 2} fill="none" stroke="#212c3a" strokeDasharray="3 4" />
      {pts.map((p, i) => {
        const a = (p.angleDeg * Math.PI) / 180;
        const len = p.boundary ? R : Math.min(R - 10, 28 + p.runs * 22);
        return <line key={i} x1={c} y1={c} x2={c + Math.sin(a) * len} y2={c - Math.cos(a) * len} stroke={p.boundary ? '#3ddc84' : '#8a99ad'} strokeWidth={p.boundary ? 2 : 1.2} />;
      })}
      <text x={c} y={14} textAnchor="middle" fontSize="9" fill="#5f7088">straight</text>
    </svg>
  );
}

function Scorecards({ bundle, s }: { bundle: MatchBundle; s: InningsState }) {
  const bpo = s.rules.ballsPerOver;
  const order = [...s.battingOrder, ...Object.keys(s.batters).filter((id) => !s.battingOrder.includes(id))];
  const ex = s.extras;
  const bowlers = Object.values(s.bowlers).filter((b) => b.legalBalls > 0 || b.runs > 0 || b.wides > 0 || b.noBalls > 0);
  const nm = (id: string) => bundle.players[id]?.name ?? id;
  return (
    <div className="space-y-5">
      <Card title={`${s.setup.battingTeamName} batting`}>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[480px] text-sm">
            <thead className="label"><tr><th className="pb-1 text-left font-normal">Batter</th><th className="text-left font-normal">Status</th><th className="text-right font-normal">R</th><th className="text-right font-normal">B</th><th className="text-right font-normal">4s</th><th className="text-right font-normal">6s</th><th className="text-right font-normal">SR</th></tr></thead>
            <tbody className="num">
              {order.map((id) => { const b = s.batters[id]; return (
                <tr key={id} className="border-t border-line"><td className="py-1.5 font-medium">{b.name}</td>
                  <td className="text-xs text-mute">{b.status === 'batting' ? 'not out' : b.status === 'yetToBat' ? 'did not bat' : b.dismissalText}</td>
                  <td className="text-right">{b.runs}</td><td className="text-right">{b.balls}</td><td className="text-right">{b.fours}</td><td className="text-right">{b.sixes}</td><td className="text-right text-mute">{fmt.sr(strikeRate(b.runs, b.balls))}</td></tr>
              ); })}
            </tbody>
          </table>
        </div>
        <p className="num mt-3 text-sm">Extras <b>{ex.wides + ex.noBalls + ex.byes + ex.legByes + ex.penalty}</b> <span className="text-mute">(wd {ex.wides}, nb {ex.noBalls}, b {ex.byes}, lb {ex.legByes}, pen {ex.penalty})</span></p>
        <p className="num mt-1 text-sm font-semibold">Total {s.runs}/{s.wickets} <span className="font-normal text-mute">({oversText(s)} overs, RR {fmt.rate(currentRunRate(s))})</span></p>
      </Card>
      <Card title={`${s.setup.bowlingTeamName} bowling`}>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[440px] text-sm">
            <thead className="label"><tr><th className="pb-1 text-left font-normal">Bowler</th><th className="text-right font-normal">O</th><th className="text-right font-normal">M</th><th className="text-right font-normal">R</th><th className="text-right font-normal">W</th><th className="text-right font-normal">Wd</th><th className="text-right font-normal">Nb</th><th className="text-right font-normal">Econ</th></tr></thead>
            <tbody className="num">
              {bowlers.length === 0 && <tr><td colSpan={8} className="py-3 text-mute">No bowling yet.</td></tr>}
              {bowlers.map((b) => <tr key={b.id} className="border-t border-line"><td className="py-1.5 font-medium">{b.name}</td><td className="text-right">{fmtOvers(b.legalBalls, bpo)}</td><td className="text-right">{b.maidens}</td><td className="text-right">{b.runs}</td><td className="text-right">{b.wickets}</td><td className="text-right">{b.wides}</td><td className="text-right">{b.noBalls}</td><td className="text-right text-mute">{fmt.rate(economy(b.runs, b.legalBalls, bpo))}</td></tr>)}
            </tbody>
          </table>
        </div>
      </Card>
      <div className="grid gap-5 lg:grid-cols-2">
        <Card title="Fall of wickets">
          {s.fallOfWickets.length === 0 ? <p className="text-sm text-mute">No wickets.</p> : <ul className="num space-y-1 text-sm">{s.fallOfWickets.map((f) => <li key={f.wicket}><b>{f.runs}/{f.wicket}</b> <span className="text-mute">{nm(f.playerId)} · {f.overs} ov</span></li>)}</ul>}
        </Card>
        <Card title="Partnerships">
          {(() => { const all = [...s.partnerships, ...(s.partnership ? [s.partnership] : [])]; return all.length === 0 ? <p className="text-sm text-mute">None yet.</p> : (
            <ul className="num space-y-1 text-sm">{all.map((p, i) => <li key={i}><b>{p.runs}</b> <span className="text-mute">({p.balls} balls) {p.batterIds.map(nm).join(' & ')}{p.endedByWicket ? '' : ' · unbroken'}</span></li>)}</ul>
          ); })()}
        </Card>
      </div>
    </div>
  );
}

export function Analytics({ controller, bundle }: { controller: MatchController; bundle: MatchBundle }) {
  const [idx, setIdx] = useState(Math.max(0, bundle.innings.length - 1));
  if (bundle.innings.length === 0) return <Empty title="No data yet" body="Analytics are built from scored deliveries. Start an innings and score some balls." />;
  const inn = bundle.innings[Math.min(idx, bundle.innings.length - 1)];
  const s = controller.session(inn.id)?.state;
  if (!s) return null;
  const sessions = bundle.innings.map((i) => controller.session(i.id)?.state);
  const result = sessions.length === 2 && sessions[0] && sessions[1] ? computeResult(sessions[0], sessions[1], { first: sessions[0].setup.battingTeamName, second: sessions[1].setup.battingTeamName }) : null;
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        {bundle.innings.map((i, k) => <button key={i.id} className={cx('btn', k === idx && 'border-live text-live')} onClick={() => setIdx(k)}>Innings {i.innings_number}: {sessions[k]?.setup.battingTeamName} {sessions[k]?.runs}/{sessions[k]?.wickets}</button>)}
      </div>
      <Card title="Match summary">
        <p className="text-sm">{bundle.match.result_text ?? result?.text ?? 'Match in progress.'}</p>
        <p className="mt-1 text-xs text-mute">{bundle.teams[bundle.match.team_a_id]?.name} vs {bundle.teams[bundle.match.team_b_id]?.name} · {bundle.match.ball === 'tennis' ? 'Tennis' : 'Leather'} ball · {bundle.match.format} · {s.rules.oversPerInnings} overs</p>
      </Card>
      <Scorecards bundle={bundle} s={s} />
      <div className="grid gap-5 lg:grid-cols-2">
        <Card title="Runs per over"><OverChart s={s} /></Card>
        <Card title="Run distribution"><Distribution s={s} /></Card>
      </div>
      <Card title="Wagon wheel"><WagonWheel s={s} /></Card>
    </div>
  );
}
