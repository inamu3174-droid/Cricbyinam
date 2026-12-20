import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { listPlayers, listTeams, unwrap, type MatchRow, type PlayerRow, type TeamRow } from '../lib/db';
import { supabase } from '../lib/supabase';
import { defaultRules, FORMAT_OVERS, validateRules } from '../engine/rules';
import type { BallType, MatchFormat, MatchRules } from '../engine/types';
import { useToast } from '../hooks/useToast';
import { Card, cx, Empty, Field, Spinner } from '../components/ui';

export default function CreateMatch() {
  const nav = useNavigate();
  const toast = useToast();
  const [teams, setTeams] = useState<TeamRow[] | null>(null);
  const [a, setA] = useState(''); const [b, setB] = useState('');
  const [playersA, setPlayersA] = useState<PlayerRow[]>([]); const [playersB, setPlayersB] = useState<PlayerRow[]>([]);
  const [xiA, setXiA] = useState<Set<string>>(new Set()); const [xiB, setXiB] = useState<Set<string>>(new Set());
  const [ball, setBall] = useState<BallType>('tennis');
  const [format, setFormat] = useState<MatchFormat>('T10');
  const [customOvers, setCustomOvers] = useState(6);
  const [rules, setRules] = useState<MatchRules>(defaultRules('tennis', 10));
  const [ground, setGround] = useState('');
  const [tossWinner, setTossWinner] = useState(''); const [tossDecision, setTossDecision] = useState<'bat' | 'bowl'>('bat');
  const [umpireEmail, setUmpireEmail] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => { listTeams().then(setTeams).catch((e) => toast(e.message, 'error')); }, [toast]);
  useEffect(() => { if (a) listPlayers(a).then((p) => { setPlayersA(p); setXiA(new Set(p.slice(0, 11).map((x) => x.id))); }); else { setPlayersA([]); setXiA(new Set()); } }, [a]);
  useEffect(() => { if (b) listPlayers(b).then((p) => { setPlayersB(p); setXiB(new Set(p.slice(0, 11).map((x) => x.id))); }); else { setPlayersB([]); setXiB(new Set()); } }, [b]);

  // Changing ball type / format resets rules to that combination's defaults; individual rules can then be edited.
  const overs = format === 'custom' ? customOvers : FORMAT_OVERS[format];
  useEffect(() => { setRules((r) => ({ ...defaultRules(ball, overs), ballsPerOver: r.ballsPerOver, playersPerSide: r.playersPerSide })); }, [ball, overs]);
  useEffect(() => { setTossWinner((t) => (t === a || t === b ? t : '')); }, [a, b]);

  const ruleErrors = useMemo(() => validateRules(rules), [rules]);
  const problems: string[] = [];
  if (!a || !b) problems.push('Choose both teams.');
  if (a && a === b) problems.push('Teams must be different.');
  if (xiA.size < 2 || xiB.size < 2) problems.push('Each playing XI needs at least 2 players.');
  if (xiA.size > rules.playersPerSide || xiB.size > rules.playersPerSide) problems.push(`A side cannot have more than ${rules.playersPerSide} players (change “players per side” to allow more).`);
  if (!tossWinner) problems.push('Select the toss winner.');
  problems.push(...ruleErrors);

  const set = <K extends keyof MatchRules>(k: K, v: MatchRules[K]) => setRules((r) => ({ ...r, [k]: v }));
  const toggle = (s: Set<string>, id: string, setS: (n: Set<string>) => void) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); setS(n); };

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (problems.length) return;
    setBusy(true);
    let createdId: string | null = null;
    try {
      const m = unwrap(await supabase.from('matches').insert({
        team_a_id: a, team_b_id: b, ground: ground.trim(), ball, format, rules, toss_winner_id: tossWinner, toss_decision: tossDecision,
      }).select('id').single()) as Pick<MatchRow, 'id'>;
      createdId = m.id;
      const xi = [
        ...[...xiA].map((id, i) => ({ match_id: m.id, team_id: a, player_id: id, batting_position: i + 1 })),
        ...[...xiB].map((id, i) => ({ match_id: m.id, team_id: b, player_id: id, batting_position: i + 1 })),
      ];
      unwrap(await supabase.from('match_players').insert(xi).select('player_id'));
      if (umpireEmail.trim()) {
        const r = unwrap(await supabase.rpc('add_match_member_by_email', { p_match: m.id, p_email: umpireEmail.trim(), p_role: 'umpire' })) as { ok: boolean; reason?: string };
        if (!r.ok) toast(r.reason === 'user_not_found' ? 'Match created, but no account exists for that umpire email yet. Assign them later in Settings.' : 'Match created. You are the owner and already have umpire rights.', 'info');
      }
      nav(`/matches/${m.id}`);
    } catch (err) {
      if (createdId) await supabase.from('matches').delete().eq('id', createdId); // never leave a half-created match behind
      toast(`Could not create the match: ${(err as Error).message}`, 'error');
    } finally { setBusy(false); }
  }

  if (!teams) return <Spinner />;
  if (teams.length < 2) return <Empty title="You need two teams first" body="Create at least two teams (with players) before setting up a match." action={<Link to="/teams" className="btn btn-primary">Go to teams</Link>} />;

  const teamName = (id: string) => teams.find((t) => t.id === id)?.name ?? '';
  const Num = ({ k, min, max, label, hint }: { k: 'oversPerInnings' | 'ballsPerOver' | 'playersPerSide' | 'wideRuns' | 'noBallRuns'; min: number; max: number; label: string; hint?: string }) => (
    <Field label={label} hint={hint}><input className="input num" type="number" min={min} max={max} value={rules[k]} onChange={(e) => set(k, Number(e.target.value))} /></Field>
  );
  const Check = ({ k, label, hint }: { k: 'freeHitOnNoBall' | 'wideIsLegalDelivery' | 'noBallIsLegalDelivery' | 'lbwAllowed' | 'lastManStands' | 'allowConsecutiveOvers'; label: string; hint?: string }) => (
    <label className="flex items-start gap-3 rounded-md border border-line p-3 text-sm">
      <input type="checkbox" className="mt-0.5 h-4 w-4 accent-[#3ddc84]" checked={rules[k]} onChange={(e) => set(k, e.target.checked)} />
      <span><span className="font-medium">{label}</span>{hint && <span className="block text-xs text-mute">{hint}</span>}</span>
    </label>
  );

  return (
    <form onSubmit={submit} className="mx-auto max-w-4xl space-y-5">
      <h1 className="text-xl font-semibold">Create match</h1>

      <Card title="Teams & playing XI">
        <div className="grid gap-5 md:grid-cols-2">
          {([['Team A', a, setA, b, playersA, xiA, setXiA], ['Team B', b, setB, a, playersB, xiB, setXiB]] as const).map(([label, val, setVal, other, plist, xi, setXi]) => (
            <div key={label} className="space-y-3">
              <Field label={label}>
                <select className="input" value={val} onChange={(e) => setVal(e.target.value)} required>
                  <option value="">Select team…</option>
                  {teams.filter((t) => t.id !== other).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
              </Field>
              {val && (
                <div>
                  <div className="label mb-1.5">Playing XI <span className="num text-slate-300">({xi.size} selected)</span></div>
                  {plist.length === 0 ? <p className="text-sm text-warn">This team has no players. <Link className="underline" to="/teams">Add players</Link>.</p> : (
                    <ul className="max-h-60 space-y-1 overflow-y-auto pr-1">
                      {plist.map((p) => (
                        <li key={p.id}>
                          <label className={cx('flex cursor-pointer items-center gap-3 rounded-md border px-3 py-2 text-sm', xi.has(p.id) ? 'border-live-dim bg-[#10261b]' : 'border-line')}>
                            <input type="checkbox" className="h-4 w-4 accent-[#3ddc84]" checked={xi.has(p.id)} onChange={() => toggle(xi, p.id, setXi)} />
                            <span className="flex-1">{p.name}</span><span className="text-xs capitalize text-mute">{p.role}</span>
                          </label>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      </Card>

      <Card title="Format & ball">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Ball type">
            <select className="input" value={ball} onChange={(e) => setBall(e.target.value as BallType)}><option value="tennis">Tennis ball</option><option value="leather">Leather ball</option></select>
          </Field>
          <Field label="Format">
            <select className="input" value={format} onChange={(e) => setFormat(e.target.value as MatchFormat)}><option value="T10">T10</option><option value="T20">T20</option><option value="ODI">ODI (50 overs)</option><option value="custom">Custom</option></select>
          </Field>
          {format === 'custom' && <Field label="Overs per innings"><input className="input num" type="number" min={1} max={100} value={customOvers} onChange={(e) => setCustomOvers(Number(e.target.value))} /></Field>}
          <Field label="Ground"><input className="input" value={ground} onChange={(e) => setGround(e.target.value)} placeholder="e.g. Community Ground" /></Field>
        </div>
      </Card>

      <Card title="Match rules">
        <p className="mb-3 text-xs text-mute">Starting values come from the ball type, but every rule is yours to set. Local tennis-ball rules vary widely.</p>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
          <Num k="ballsPerOver" min={1} max={10} label="Balls per over" />
          <Num k="playersPerSide" min={2} max={15} label="Players per side" />
          <Num k="wideRuns" min={0} max={5} label="Wide penalty" />
          <Num k="noBallRuns" min={0} max={5} label="No-ball penalty" />
          <Field label="Max overs / bowler" hint="Blank = unlimited">
            <input className="input num" type="number" min={1} value={rules.maxOversPerBowler ?? ''} onChange={(e) => set('maxOversPerBowler', e.target.value === '' ? null : Number(e.target.value))} />
          </Field>
        </div>
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <Check k="freeHitOnNoBall" label="Free hit after a no-ball" />
          <Check k="lbwAllowed" label="LBW allowed" hint="Usually off in tennis-ball matches." />
          <Check k="wideIsLegalDelivery" label="Wide counts as a legal ball" hint="Non-standard; some local formats." />
          <Check k="noBallIsLegalDelivery" label="No-ball counts as a legal ball" hint="Non-standard; some local formats." />
          <Check k="allowConsecutiveOvers" label="Same bowler may bowl consecutive overs" />
          <Check k="lastManStands" label="Last man stands" hint="The last batter continues alone." />
        </div>
      </Card>

      <Card title="Toss & officials">
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Toss won by">
            <select className="input" value={tossWinner} onChange={(e) => setTossWinner(e.target.value)}>
              <option value="">Select…</option>
              {[a, b].filter(Boolean).map((id) => <option key={id} value={id}>{teamName(id)}</option>)}
            </select>
          </Field>
          <Field label="Elected to"><select className="input" value={tossDecision} onChange={(e) => setTossDecision(e.target.value as 'bat' | 'bowl')}><option value="bat">Bat first</option><option value="bowl">Bowl first</option></select></Field>
          <Field label="Umpire (optional)" hint="Email of an existing account. You, as owner, can always umpire."><input className="input" type="email" value={umpireEmail} onChange={(e) => setUmpireEmail(e.target.value)} /></Field>
        </div>
      </Card>

      {problems.length > 0 && (a || b) && <ul className="space-y-1 text-sm text-warn" role="alert">{problems.map((p) => <li key={p}>• {p}</li>)}</ul>}
      <div className="flex justify-end gap-2"><Link to="/" className="btn">Cancel</Link><button className="btn btn-primary" disabled={busy || problems.length > 0}>{busy ? 'Creating…' : 'Create match'}</button></div>
    </form>
  );
}
