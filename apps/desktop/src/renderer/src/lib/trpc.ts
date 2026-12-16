import { type Mutation, MutationCache, QueryClient } from '@tanstack/react-query';
import { createTRPCClient } from '@trpc/client';
import { createTRPCContext } from '@trpc/tanstack-react-query';
import { ipcLink } from 'electron-trpc/renderer';
import { toast } from 'sonner';
import superjson from 'superjson';
import type { AppRouter } from '../../../main/api';

/**
 * Feedback for every button, in one place. An action that takes longer than a moment shows "Working…" (it keeps going
 * in the background; you can move on), then turns into Done or the error. One that fails with no message of its
 * own shows the error. Quick actions stay quiet: their screen changes or their own toast is the feedback.
 */
const SLOW_MS = 700;
const slow = new Map<number, { timer: ReturnType<typeof setTimeout>; toast?: string | number }>();
const labelOf = (m: Mutation<unknown, unknown, unknown, unknown>): string => {
  const key = m.options.mutationKey;
  const path = Array.isArray(key) && Array.isArray(key[0]) ? (key[0] as string[]) : [];
  const last = path.at(-1) ?? 'Action';
  const words = last.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
};
const finish = (m: Mutation<unknown, unknown, unknown, unknown>) => {
  const e = slow.get(m.mutationId);
  if (e) clearTimeout(e.timer);
  slow.delete(m.mutationId);
  return e?.toast;
};
const mutationCache = new MutationCache({
  onMutate: (_v, m) => {
    const entry: { timer: ReturnType<typeof setTimeout>; toast?: string | number } = {
      timer: setTimeout(() => {
        entry.toast = toast.loading(`${labelOf(m)}…`, {
          description: 'Working on it in the background. You can keep going; this updates when it is done.',
        });
      }, SLOW_MS),
    };
    slow.set(m.mutationId, entry);
  },
  onSuccess: (_d, _v, _c, m) => {
    const id = finish(m);
    if (id === undefined) return;
    // Its own success message (if any) follows; otherwise say it is done.
    if (m.options.onSuccess) toast.dismiss(id);
    else toast.success(`${labelOf(m)}: done`, { id, description: undefined });
  },
  onError: (err, _v, _c, m) => {
    const id = finish(m);
    const message = err instanceof Error ? err.message : String(err);
    if (id !== undefined) toast.error(`${labelOf(m)} failed`, { id, description: message });
    else if (!m.options.onError) toast.error(`${labelOf(m)} failed`, { description: message });
  },
});

export const queryClient = new QueryClient({
  mutationCache,
  defaultOptions: { queries: { staleTime: 2_000, refetchOnWindowFocus: false, retry: 1 } },
});

export const trpcClient = createTRPCClient<AppRouter>({ links: [ipcLink({ transformer: superjson })] });

export const { TRPCProvider, useTRPC } = createTRPCContext<AppRouter>();

export type { AppRouter };
