import { Link, useParams } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import { useMatch } from '../hooks/useMatch';
import { Scoreboard } from '../components/Scoreboard';
import { Analytics } from '../components/Analytics';
import { Empty, ErrorBox, Spinner, Tabs } from '../components/ui';
import { useState } from 'react';
import { SyncBar } from './MatchPage';

/** Public, read-only Live Match Centre. Works without sign-in for matches the owner has made public (RLS decides). */
export default function LiveMatch() {
  const { id } = useParams();
  const { user } = useAuth();
  const { controller, view } = useMatch(id, user?.id ?? null);
  const [tab, setTab] = useState<'live' | 'scorecard'>('live');
  if (!controller || !view || (view.loading && !view.bundle)) return <Spinner label="Loading match" />;
  if (view.error && !view.bundle) return <div className="mx-auto max-w-lg p-6"><ErrorBox message="This match is not available. It may be private or may not exist." onRetry={() => void controller.load()} /></div>;
  const b = view.bundle!;
  return (
    <div className="mx-auto max-w-4xl space-y-4 px-4 py-5">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-lg font-semibold">{b.teams[b.match.team_a_id]?.name} <span className="text-mute">vs</span> {b.teams[b.match.team_b_id]?.name}</h1>
        {user && <Link to={`/matches/${b.match.id}`} className="btn">Open console</Link>}
      </div>
      <SyncBar view={view} />
      <Tabs value={tab} onChange={setTab} items={[{ id: 'live', label: 'Live' }, { id: 'scorecard', label: 'Scorecard & analytics' }]} />
      {b.innings.length === 0 ? <Empty title="The match has not started" body="This page updates by itself when scoring begins." /> : tab === 'live' ? <Scoreboard controller={controller} bundle={b} /> : <Analytics controller={controller} bundle={b} />}
    </div>
  );
}
