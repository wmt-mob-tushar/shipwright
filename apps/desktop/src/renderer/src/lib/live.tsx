import { useQueryClient } from '@tanstack/react-query';
import { useSubscription } from '@trpc/tanstack-react-query';
import { useRef } from 'react';
import { useTRPC } from './trpc';

/**
 * One subscription for the whole app: when any session changes (state, tokens, cost), refresh the queries that
 * show sessions, spend, accounts and needs. Throttled so a fast stream doesn't refetch on every line.
 */
export function LiveUpdates() {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);
  useSubscription(
    trpc.sessions.onChange.subscriptionOptions(undefined, {
      onData: () => {
        if (pending.current) return;
        pending.current = setTimeout(() => {
          pending.current = null;
          for (const key of [
            trpc.sessions.pathKey(),
            trpc.spend.pathKey(),
            trpc.accounts.pathKey(),
            trpc.needs.pathKey(),
            trpc.notifications.pathKey(),
            trpc.apps.pathKey(),
            trpc.routing.decisions.pathKey(),
            trpc.routing.usage.pathKey(),
          ])
            void qc.invalidateQueries({ queryKey: key });
        }, 400);
      },
    }),
  );
  return null;
}
