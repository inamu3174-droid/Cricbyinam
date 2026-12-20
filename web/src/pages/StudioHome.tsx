import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { recentMatches } from '../lib/db';
import { Card, Empty, ErrorBox, Spinner } from '../components/ui';

export default function StudioHome() {
  const [rows, setRows] = useState<Awaited<ReturnType<typeof recentMatches>> | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { recentMatches(20).then((r) => setRows(r.filter((m) => m.status !== 'completed'))).catch((e) => setErr(e.message)); }, []);
  if (err) return <ErrorBox message={err} />;
  if (!rows) return <Spinner />;
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">AI Camera Studio</h1>
      <p className="text-sm text-mute">Pick a match to attach a phone camera to. The studio streams sampled frames to the AI service; detections go to the umpire for confirmation.</p>
      <Card>
        {rows.length === 0 ? <Empty title="No active matches" body="Create a match first, then open the studio from it." action={<Link to="/matches/new" className="btn btn-primary">Create match</Link>} /> : (
          <ul className="divide-y divide-line">{rows.map((m) => <li key={m.id}><Link to={`/matches/${m.id}/studio`} className="flex items-center justify-between py-3 hover:bg-panel-2/40"><span className="font-medium">{m.team_a?.name} vs {m.team_b?.name}</span><span className="text-xs text-mute">{m.status}</span></Link></li>)}</ul>
        )}
      </Card>
    </div>
  );
}
