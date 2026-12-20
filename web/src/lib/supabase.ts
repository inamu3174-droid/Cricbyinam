import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const url = import.meta.env.VITE_SUPABASE_URL;
const anon = import.meta.env.VITE_SUPABASE_ANON_KEY;

/** True when the two public env vars are present. The UI shows a setup screen otherwise: no fake data. */
export const supabaseConfigured = Boolean(url && anon);

// Only the public anon key is ever used in the browser. The service-role key must never be bundled.
export const supabase: SupabaseClient = createClient(url ?? 'http://localhost', anon ?? 'missing', {
  auth: { persistSession: true, autoRefreshToken: true },
  realtime: { params: { eventsPerSecond: 10 } },
});
