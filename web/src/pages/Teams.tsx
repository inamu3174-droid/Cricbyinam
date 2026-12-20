import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { listPlayers, listTeams, logoUrl, unwrap, uploadTeamLogo, type PlayerRow, type TeamRow } from '../lib/db';
import { supabase } from '../lib/supabase';
import { useAuth } from '../hooks/useAuth';
import { useToast } from '../hooks/useToast';
import { Card, cx, Empty, ErrorBox, Field, Spinner } from '../components/ui';

export function TeamLogo({ team, size = 32 }: { team: Pick<TeamRow, 'name' | 'logo_path'>; size?: number }) {
  const url = logoUrl(team.logo_path);
  return url
    ? <img src={url} alt="" width={size} height={size} className="rounded object-cover" style={{ width: size, height: size }} />
    : <span className="flex items-center justify-center rounded bg-navy-2 text-xs font-semibold text-mute" style={{ width: size, height: size }}>{team.name.slice(0, 2).toUpperCase()}</span>;
}

export default function Teams() {
  const { user } = useAuth();
  const toast = useToast();
  const [teams, setTeams] = useState<TeamRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [short, setShort] = useState('');
  const [logo, setLogo] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try { const t = await listTeams(); setTeams(t); setSelected((s) => s ?? t[0]?.id ?? null); setError(null); }
    catch (e) { setError((e as Error).message); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function addTeam(e: FormEvent) {
    e.preventDefault();
    if (!user) return;
    setBusy(true);
    try {
      const logo_path = logo ? await uploadTeamLogo(user.id, logo) : null;
      const row = unwrap(await supabase.from('teams').insert({ name: name.trim(), short_name: short.trim() || null, logo_path }).select('*').single()) as TeamRow;
      setName(''); setShort(''); setLogo(null); setSelected(row.id);
      await load();
      toast('Team created', 'success');
    } catch (err) { toast((err as Error).message.includes('duplicate') ? 'You already have a team with that name.' : (err as Error).message, 'error'); }
    finally { setBusy(false); }
  }

  async function removeTeam(t: TeamRow) {
    if (!confirm(`Delete ${t.name} and all its players? Teams used in a match cannot be deleted.`)) return;
    try { unwrap(await supabase.from('teams').delete().eq('id', t.id).select('id')); setSelected(null); await load(); }
    catch (err) { toast((err as Error).message.includes('violates foreign key') ? 'This team is used in a match and cannot be deleted.' : (err as Error).message, 'error'); }
  }

  if (error) return <ErrorBox message={error} onRetry={load} />;
  if (!teams) return <Spinner />;
  const team = teams.find((t) => t.id === selected) ?? null;

  return (
    <div className="grid gap-5 lg:grid-cols-[320px_1fr]">
      <div className="space-y-4">
        <Card title="Teams">
          {teams.length === 0 ? <p className="text-sm text-mute">No teams yet.</p> : (
            <ul className="-mx-2 space-y-0.5">
              {teams.map((t) => (
                <li key={t.id}>
                  <button onClick={() => setSelected(t.id)} className={cx('flex w-full items-center gap-3 rounded-md px-2 py-2 text-left', selected === t.id ? 'bg-panel-2' : 'hover:bg-panel-2/50')}>
                    <TeamLogo team={t} /><span className="truncate text-sm font-medium">{t.name}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card title="Add team">
          <form onSubmit={addTeam} className="space-y-3">
            <Field label="Team name"><input className="input" required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} /></Field>
            <Field label="Short name" hint="Up to 6 characters, shown on the scoreboard."><input className="input" maxLength={6} value={short} onChange={(e) => setShort(e.target.value.toUpperCase())} /></Field>
            <Field label="Logo (optional)" hint="PNG, JPG, WebP or SVG, max 2 MB."><input className="input" type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" onChange={(e) => setLogo(e.target.files?.[0] ?? null)} /></Field>
            <button className="btn btn-primary w-full" disabled={busy || !name.trim()}>{busy ? 'Saving…' : 'Add team'}</button>
          </form>
        </Card>
      </div>
      {team ? <Players team={team} onDelete={() => void removeTeam(team)} /> : <Empty title="Select or create a team" body="Players are managed per team." />}
    </div>
  );
}

function Players({ team, onDelete }: { team: TeamRow; onDelete: () => void }) {
  const toast = useToast();
  const [players, setPlayers] = useState<PlayerRow[] | null>(null);
  const [name, setName] = useState('');
  const [role, setRole] = useState<PlayerRow['role']>('batter');
  const [jersey, setJersey] = useState('');

  const load = useCallback(async () => { try { setPlayers(await listPlayers(team.id)); } catch (e) { toast((e as Error).message, 'error'); } }, [team.id, toast]);
  useEffect(() => { setPlayers(null); void load(); }, [load]);

  async function add(e: FormEvent) {
    e.preventDefault();
    try {
      unwrap(await supabase.from('players').insert({ team_id: team.id, name: name.trim(), role, jersey_no: jersey ? Number(jersey) : null }).select('id'));
      setName(''); setJersey(''); await load();
    } catch (err) { toast((err as Error).message, 'error'); }
  }
  async function remove(p: PlayerRow) {
    try { unwrap(await supabase.from('players').delete().eq('id', p.id).select('id')); await load(); }
    catch (err) { toast((err as Error).message.includes('violates foreign key') ? `${p.name} has played in a match and cannot be deleted.` : (err as Error).message, 'error'); }
  }

  return (
    <Card title={`${team.name} — players`} action={<button className="btn btn-danger min-h-0 px-2.5 py-1 text-xs" onClick={onDelete}>Delete team</button>}>
      <form onSubmit={add} className="mb-4 grid gap-3 sm:grid-cols-[1fr_140px_90px_auto] sm:items-end">
        <Field label="Player name"><input className="input" required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="Role">
          <select className="input" value={role} onChange={(e) => setRole(e.target.value as PlayerRow['role'])}>
            <option value="batter">Batter</option><option value="bowler">Bowler</option><option value="allrounder">All-rounder</option><option value="keeper">Keeper</option>
          </select>
        </Field>
        <Field label="No."><input className="input" inputMode="numeric" pattern="[0-9]*" maxLength={3} value={jersey} onChange={(e) => setJersey(e.target.value.replace(/\D/g, ''))} /></Field>
        <button className="btn btn-primary" disabled={!name.trim()}>Add</button>
      </form>
      {!players ? <Spinner /> : players.length === 0 ? <Empty title="No players yet" body="Add at least the players who will be in your playing XI." /> : (
        <ul className="divide-y divide-line">
          {players.map((p) => (
            <li key={p.id} className="flex items-center gap-3 py-2.5 text-sm">
              <span className="num w-8 text-mute">{p.jersey_no ?? '–'}</span>
              <span className="flex-1 font-medium">{p.name}</span>
              <span className="text-xs capitalize text-mute">{p.role}</span>
              <button className="btn-ghost rounded px-2 py-1 text-xs text-mute hover:text-bad" onClick={() => void remove(p)} aria-label={`Delete ${p.name}`}>Remove</button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
