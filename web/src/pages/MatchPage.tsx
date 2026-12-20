import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import { useMatch } from '../hooks/useMatch';
import { useToast } from '../hooks/useToast';
import type { MatchBundle, MatchController, ControllerView } from '../lib/controller';
import { supabase } from '../lib/supabase';
import { unwrap } from '../lib/db';
import { DEFAULT_THRESHOLDS, pendingItems } from '../engine/umpire';
import type { InningsSetup } from '../engine/types';
import { Analytics } from '../components/Analytics';
import { ScoringPad } from '../components/ScoringPad';
import { Scoreboard } from '../components/Scoreboard';
import { UmpireDesk } from '../components/UmpireDesk';
import { Badge, Card, ErrorBox, Field, LiveDot, Spinner, Tabs } from '../components/ui';

type Tab = 'score' | 'umpire' | 'analytics' | 'settings';

export function SyncBar({ view }: { view: ControllerView }) {
  const o = view.outbox;
  let tone: 'live' | 'warn' | 'bad' | 'neutral' = 'live';
  let text = 'All changes saved';
  if (o.status === 'offline') { tone = 'warn'; text = `Offline: ${o.pending} change${o.pending === 1 ? '' : 's'} waiting. Scoring continues and will sync automatically.`; }
  else if (o.status === 'syncing' || o.pending > 0) { tone = 'neutral'; text = `Saving ${o.pending}…`; }
  else if (o.status === 'error') { tone = 'bad'; text = `A change was rejected by the server: ${o.lastError}. Reload to see the saved state.`; }
  else if (view.connection === 'reconnecting') { tone = 'warn'; text = 'Live updates reconnecting…'; }
  else if (view.connection === 'error') { tone = 'bad'; text = 'Cannot reach the database.'; }
  return <div className="flex items-center gap-2 text-xs" role="status"><Badge tone={tone}>{tone === 'live' ? <LiveDot /> : null}{text}</Badge></div>;
}

function StartInnings({ controller, bundle }: { controller: MatchController; bundle: MatchBundle }) {
  const toast = useToast();
  const { match } = bundle;
  const n = bundle.innings.length + 1;
  const tossWinner = match.toss_winner_id ?? match.team_a_id;
  const tossBats = match.toss_decision === 'bat' ? tossWinner : tossWinner === match.team_a_id ? match.team_b_id : match.team_a_id;
  const other = tossBats === match.team_a_id ? match.team_b_id : match.team_a_id;
  const battingTeamId = n === 1 ? tossBats : other;
  const bowlingTeamId = n === 1 ? other : tossBats;
  const squad = (teamId: string) => bundle.xi.filter((x) => x.team_id === teamId).sort((a, b) => (a.batting_position ?? 99) - (b.batting_position ?? 99)).map((x) => ({ id: x.player_id, name: bundle.players[x.player_id]?.name ?? '?' }));
  const batting = useMemo(() => squad(battingTeamId), [bundle, battingTeamId]); // eslint-disable-line react-hooks/exhaustive-deps
  const bowling = useMemo(() => squad(bowlingTeamId), [bundle, bowlingTeamId]); // eslint-disable-line react-hooks/exhaustive-deps
  const [o1, setO1] = useState(batting[0]?.id ?? ''); const [o2, setO2] = useState(batting[1]?.id ?? ''); const [bw, setBw] = useState(bowling[0]?.id ?? '');
  const first = n === 2 ? controller.session(bundle.innings[0].id)?.state : undefined;
  const target = first ? first.runs + 1 + first.penaltyAwardedToFielding : null;
  const [busy, setBusy] = useState(false);
  const valid = o1 && o2 && o1 !== o2 && bw;

  async function start() {
    const setup: InningsSetup = {
      inningsNumber: n, battingTeamId, bowlingTeamId, battingTeamName: bundle.teams[battingTeamId].name, bowlingTeamName: bundle.teams[bowlingTeamId].name,
      battingPlayers: batting, bowlingPlayers: bowling, openers: [o1, o2], openingBowlerId: bw, target,
    };
    setBusy(true);
    try { await controller.startInnings(setup); } catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(false); }
  }
  const sel = (v: string, set: (s: string) => void, list: Array<{ id: string; name: string }>) => <select className="input" value={v} onChange={(e) => set(e.target.value)}>{list.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>;
  return (
    <Card title={`Start innings ${n}`}>
      <p className="mb-4 text-sm text-slate-300"><b>{bundle.teams[battingTeamId].name}</b> bat{target !== null ? <> — chasing <b className="num">{target}</b></> : ''}; <b>{bundle.teams[bowlingTeamId].name}</b> bowl. {n === 1 && `Toss: ${bundle.teams[tossWinner].name} elected to ${match.toss_decision ?? 'bat'}.`}</p>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Opener 1 (on strike)">{sel(o1, setO1, batting)}</Field>
        <Field label="Opener 2">{sel(o2, setO2, batting.filter((p) => p.id !== o1))}</Field>
        <Field label="Opening bowler">{sel(bw, setBw, bowling)}</Field>
      </div>
      {!bundle.xi.length && <p className="mt-3 text-sm text-warn">This match has no playing XI recorded.</p>}
      <button className="btn btn-primary mt-4" disabled={!valid || busy || !controller.canScoreNow} onClick={() => void start()}>{busy ? 'Starting…' : `Start innings ${n}`}</button>
      {!controller.canScoreNow && <p className="mt-2 text-xs text-mute">Only the owner, a scorer or an umpire can start an innings.</p>}
    </Card>
  );
}

function Settings({ controller, bundle }: { controller: MatchController; bundle: MatchBundle }) {
  const toast = useToast();
  const m = bundle.match;
  const th = m.thresholds ?? DEFAULT_THRESHOLDS;
  const [auto, setAuto] = useState(th.autoAccept); const [disc, setDisc] = useState(th.discard);
  const [email, setEmail] = useState(''); const [role, setRole] = useState<'umpire' | 'scorer' | 'viewer'>('umpire');
  const [members, setMembers] = useState<Array<{ user_id: string; role: string; display_name: string }>>([]);
  const isOwner = m.owner_id === controller.userId;
  const share = `${window.location.origin}/live/${m.id}`;
  const loadMembers = async () => { if (!isOwner) return; try { setMembers(unwrap(await supabase.rpc('list_match_members', { p_match: m.id })) as typeof members); } catch { /* non-fatal */ } };
  useEffect(() => { void loadMembers(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const save = (fn: () => Promise<void>) => fn().catch((e) => toast((e as Error).message, 'error'));
  return (
    <div className="space-y-5">
      <Card title="Sharing">
        <label className="flex items-center gap-3 text-sm"><input type="checkbox" className="h-4 w-4 accent-[#3ddc84]" checked={m.is_public} disabled={!isOwner} onChange={(e) => void save(() => controller.patchMatch({ is_public: e.target.checked }))} />Make the live scoreboard public (read-only, no sign-in)</label>
        {m.is_public && <p className="mt-2 break-all text-xs text-mute">Link: <span className="select-all text-slate-300">{share}</span></p>}
      </Card>
      <Card title="Automatic mode">
        <label className="flex items-center gap-3 text-sm"><input type="checkbox" className="h-4 w-4 accent-[#3ddc84]" checked={m.auto_mode} disabled={!isOwner} onChange={(e) => void save(() => controller.patchMatch({ auto_mode: e.target.checked }))} />Auto-accept high-confidence AI events</label>
        <p className="mt-2 text-xs text-warn">Every AI component is currently experimental, and experimental events always go to the umpire — so this setting will not score anything automatically until a component has been validated on real footage. Wickets, wides and no-balls always need an umpire regardless.</p>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <Field label="Auto-accept at or above"><input className="input num" type="number" min={0.5} max={1} step={0.01} value={auto} onChange={(e) => setAuto(Number(e.target.value))} /></Field>
          <Field label="Discard below"><input className="input num" type="number" min={0} max={0.9} step={0.01} value={disc} onChange={(e) => setDisc(Number(e.target.value))} /></Field>
        </div>
        <button className="btn mt-3" disabled={!isOwner || disc >= auto} onClick={() => void save(() => controller.patchMatch({ thresholds: { ...th, autoAccept: auto, discard: disc } }))}>Save thresholds</button>
      </Card>
      {isOwner && (
        <Card title="Officials">
          <ul className="mb-4 divide-y divide-line text-sm">{members.length === 0 ? <li className="py-2 text-mute">No other officials.</li> : members.map((x) => <li key={x.user_id} className="flex justify-between py-2"><span>{x.display_name || 'User'}</span><span className="text-mute">{x.role}</span></li>)}</ul>
          <div className="grid gap-3 sm:grid-cols-[1fr_130px_auto] sm:items-end">
            <Field label="Account email"><input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
            <Field label="Role"><select className="input" value={role} onChange={(e) => setRole(e.target.value as typeof role)}><option value="umpire">Umpire</option><option value="scorer">Scorer</option><option value="viewer">Viewer</option></select></Field>
            <button className="btn" disabled={!email.trim()} onClick={() => void save(async () => {
              const r = unwrap(await supabase.rpc('add_match_member_by_email', { p_match: m.id, p_email: email.trim(), p_role: role })) as { ok: boolean; reason?: string };
              toast(r.ok ? 'Added' : r.reason === 'user_not_found' ? 'No account with that email.' : 'You already own this match.', r.ok ? 'success' : 'error');
              if (r.ok) { setEmail(''); await loadMembers(); }
            })}>Add</button>
          </div>
        </Card>
      )}
    </div>
  );
}

export default function MatchPage() {
  const { id } = useParams();
  const { user } = useAuth();
  const { controller, view } = useMatch(id, user?.id ?? null);
  const [tab, setTab] = useState<Tab>('score');
  if (!controller || !view) return <Spinner />;
  if (view.loading && !view.bundle) return <Spinner label="Loading match" />;
  if (view.error && !view.bundle) return <ErrorBox message={view.error} onRetry={() => void controller.load()} />;
  const bundle = view.bundle!;
  const inn = bundle.innings[bundle.innings.length - 1];
  const s = inn ? controller.session(inn.id)?.state : undefined;
  const pending = pendingItems(view.desk).length;
  const needsInnings = bundle.match.status !== 'completed' && (!inn || (s?.status === 'completed' && bundle.innings.length < 2));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-lg font-semibold">{bundle.teams[bundle.match.team_a_id]?.name} <span className="text-mute">vs</span> {bundle.teams[bundle.match.team_b_id]?.name}</h1>
          <SyncBar view={view} />
        </div>
        <Link to={`/matches/${bundle.match.id}/studio`} className="btn">AI Camera Studio</Link>
        {bundle.match.is_public && <a className="btn" href={`/live/${bundle.match.id}`} target="_blank" rel="noreferrer">Public view</a>}
      </div>
      {!view.canScore && <p className="rounded-md border border-line-2 bg-panel px-3 py-2 text-sm text-mute">You have read-only access to this match.</p>}
      <Tabs<Tab> value={tab} onChange={setTab} items={[{ id: 'score', label: 'Scoring' }, { id: 'umpire', label: 'Umpire', badge: pending }, { id: 'analytics', label: 'Analytics' }, { id: 'settings', label: 'Settings' }]} />
      {tab === 'score' && (
        <div className="space-y-4">
          {needsInnings && view.canScore && <StartInnings controller={controller} bundle={bundle} />}
          {s && view.canScore && s.status === 'inProgress' && <ScoringPad controller={controller} bundle={bundle} s={s} />}
          {inn ? <Scoreboard controller={controller} bundle={bundle} /> : !view.canScore && <p className="text-sm text-mute">The match has not started.</p>}
        </div>
      )}
      {tab === 'umpire' && <UmpireDesk controller={controller} view={view} />}
      {tab === 'analytics' && <Analytics controller={controller} bundle={bundle} />}
      {tab === 'settings' && <Settings controller={controller} bundle={bundle} />}
    </div>
  );
}
