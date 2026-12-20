import { Navigate, NavLink, Route, Routes, Link } from 'react-router-dom';
import { useAuth } from './hooks/useAuth';
import { supabaseConfigured } from './lib/supabase';
import { Spinner } from './components/ui';
import Login from './pages/Login';
import Dashboard from './pages/Dashboard';
import Teams from './pages/Teams';
import CreateMatch from './pages/CreateMatch';
import MatchPage from './pages/MatchPage';
import CameraStudio from './pages/CameraStudio';
import LiveMatch from './pages/LiveMatch';
import StudioHome from './pages/StudioHome';

function SetupRequired() {
  return (
    <div className="mx-auto max-w-xl px-4 py-16">
      <h1 className="text-xl font-semibold">Supabase is not configured</h1>
      <p className="mt-2 text-sm text-mute">Copy <code className="font-mono text-slate-200">.env.example</code> to <code className="font-mono text-slate-200">.env.local</code> and set <code className="font-mono text-slate-200">VITE_SUPABASE_URL</code> and <code className="font-mono text-slate-200">VITE_SUPABASE_ANON_KEY</code>, then apply the migrations in <code className="font-mono text-slate-200">supabase/migrations</code>. Restart the dev server afterwards. See the Quick start in <code className="font-mono text-slate-200">README.md</code>.</p>
    </div>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  const { user, signOut } = useAuth();
  const link = ({ isActive }: { isActive: boolean }) => `rounded-md px-3 py-1.5 text-sm font-medium ${isActive ? 'bg-panel-2 text-white' : 'text-mute hover:text-slate-200'}`;
  return (
    <div className="flex min-h-full flex-col">
      <header className="sticky top-0 z-30 border-b border-line bg-ink/95 backdrop-blur-sm">
        <div className="mx-auto flex max-w-6xl items-center gap-3 px-4 py-2.5">
          <Link to="/" className="flex items-center gap-2 font-semibold tracking-tight"><img src="/favicon.svg" alt="" className="h-6 w-6" />AI Cricket</Link>
          <nav className="ml-3 hidden items-center gap-1 sm:flex" aria-label="Main">
            <NavLink to="/" end className={link}>Dashboard</NavLink>
            <NavLink to="/teams" className={link}>Teams</NavLink>
            <NavLink to="/studio" className={link}>Camera Studio</NavLink>
          </nav>
          <div className="ml-auto flex items-center gap-2">
            <Link to="/matches/new" className="btn btn-primary">New match</Link>
            {user && <button className="btn btn-ghost hidden sm:inline-flex" onClick={() => void signOut()} title={user.email ?? ''}>Sign out</button>}
          </div>
        </div>
        <nav className="flex gap-1 overflow-x-auto border-t border-line px-3 py-1.5 sm:hidden" aria-label="Main mobile">
          <NavLink to="/" end className={link}>Dashboard</NavLink>
          <NavLink to="/teams" className={link}>Teams</NavLink>
          <NavLink to="/studio" className={link}>Studio</NavLink>
          <button className="btn-ghost ml-auto px-3 text-sm text-mute" onClick={() => void signOut()}>Sign out</button>
        </nav>
      </header>
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-5">{children}</main>
    </div>
  );
}

export default function App() {
  const { user, loading } = useAuth();
  if (!supabaseConfigured) return <SetupRequired />;
  return (
    <Routes>
      {/* Public scoreboard: readable by anyone for matches the owner has made public (enforced by RLS). */}
      <Route path="/live/:id" element={<LiveMatch />} />
      <Route path="*" element={
        loading ? <Spinner /> : !user ? <Login /> : (
          <Shell>
            <Routes>
              <Route path="/" element={<Dashboard />} />
              <Route path="/teams" element={<Teams />} />
              <Route path="/matches/new" element={<CreateMatch />} />
              <Route path="/matches/:id" element={<MatchPage />} />
              <Route path="/matches/:id/studio" element={<CameraStudio />} />
              <Route path="/studio" element={<StudioHome />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </Shell>
        )
      } />
    </Routes>
  );
}
