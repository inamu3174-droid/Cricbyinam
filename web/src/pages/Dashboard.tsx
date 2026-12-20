import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { dashboardCounts, recentMatches } from '../lib/db';
import { Badge, Card, Empty, ErrorBox, LiveDot, Spinner, Stat } from '../components/ui';

type Counts = Awaited<ReturnType<typeof dashboardCounts>>;
type Recent = Awaited<ReturnType<typeof recentMatches>>;

export default function Dashboard() {
  const [counts, setCounts] = useState<Counts | null>(null);
  const [recent, setRecent] = useState<Recent | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try { const [c, r] = await Promise.all([dashboardCounts(), recentMatches()]); setCounts(c); setRecent(r); }
    catch (e) { setError((e as Error).message); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  if (error) return <ErrorBox message={`Could not load the dashboard: ${error}`} onRetry={load} />;
  if (!counts || !recent) return <Spinner />;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div><h1 className="text-xl font-semibold">Dashboard</h1><p className="text-sm text-mute">Your matches and teams.</p></div>
        <div className="flex gap-2">
          <Link to="/studio" className="btn">AI Camera Studio</Link>
          <Link to="/matches/new" className="btn btn-primary">Create match</Link>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Total matches" value={counts.total} />
        <Stat label="Live now" value={<span className="flex items-center gap-2">{counts.live}{counts.live > 0 && <LiveDot />}</span>} />
        <Stat label="Completed" value={counts.completed} />
        <Stat label="Teams" value={counts.teams} />
      </div>
      <Card title="Recent matches" action={<Link to="/teams" className="text-xs text-mute hover:text-slate-200">Manage teams</Link>}>
        {recent.length === 0 ? (
          <Empty title="No matches yet" body="Add two teams with players, then create your first match." action={<Link to="/matches/new" className="btn btn-primary">Create match</Link>} />
        ) : (
          <ul className="divide-y divide-line">
            {recent.map((m) => (
              <li key={m.id}>
                <Link to={`/matches/${m.id}`} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-3 hover:bg-panel-2/40">
                  <span className="min-w-0 flex-1 truncate font-medium">{m.team_a?.name} <span className="text-mute">vs</span> {m.team_b?.name}</span>
                  <Badge>{m.ball === 'tennis' ? 'Tennis ball' : 'Leather ball'}</Badge>
                  <Badge>{m.format}</Badge>
                  {m.status === 'live' ? <Badge tone="live"><LiveDot /> Live</Badge> : <Badge tone={m.status === 'completed' ? 'neutral' : 'warn'}>{m.status}</Badge>}
                  <span className="basis-full text-xs text-mute sm:basis-auto">{m.result_text ?? new Date(m.created_at).toLocaleDateString()}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
