import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { MatchController } from '../lib/controller';

/** One controller per (match, user). Loads, subscribes to realtime, and exposes an immutable view. */
export function useMatch(matchId: string | undefined, userId: string | null) {
  const controller = useMemo(() => (matchId ? new MatchController(matchId, userId) : null), [matchId, userId]);
  useEffect(() => {
    if (!controller) return;
    void controller.load().then(() => { controller.startRealtime(); void controller.outbox.flush(); });
    return () => controller.stop();
  }, [controller]);
  const view = useSyncExternalStore(
    controller ? controller.subscribe : (() => () => {}),
    controller ? controller.getSnapshot : () => null,
  );
  return { controller, view };
}
