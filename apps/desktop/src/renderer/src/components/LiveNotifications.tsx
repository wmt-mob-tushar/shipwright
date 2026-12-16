import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useSubscription } from '@trpc/tanstack-react-query';
import { useCallback, useEffect } from 'react';
import { toast } from 'sonner';
import { useTRPC } from '../lib/trpc';
import { agentSummary } from './AgentText';

type Bridge = { onNavigate?: (fn: (path: string) => void) => () => void };

const tone = (text: string) =>
  /fail|error|blocked|can't|could not|stopped/i.test(text)
    ? 'error'
    : /ready for your review|waiting for you|finished|done|approved|signed|resum|available again|handed off|continued/i.test(
          text,
        )
      ? 'success'
      : 'info';

/**
 * Shows every new notification as a toast the moment it happens (gate ready, step failed, retry, handoff,
 * resumed, finished) and refreshes the bell. Clicking a desktop notification opens the app it is about.
 */
export function useLiveNotifications(): void {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const openLink = useOpenLink();
  useSubscription(
    trpc.notifications.onNew.subscriptionOptions(undefined, {
      onData: (n) => {
        void qc.invalidateQueries({ queryKey: trpc.notifications.pathKey() });
        void qc.invalidateQueries({ queryKey: trpc.pipeline.pathKey() });
        const link = noteLink(n);
        const open = link ? { label: 'Open', onClick: () => openLink(link) } : undefined;
        const kind = tone(n.text);
        // Agents' replies can be a page of markdown: the toast shows the short line, the bell has the rest.
        const text = agentSummary(n.text) || n.text;
        const opts = { description: n.source, action: open, duration: kind === 'error' ? 12_000 : 6_000 };
        if (kind === 'error') toast.error(text, opts);
        else if (kind === 'success') toast.success(text, opts);
        else toast(text, opts);
      },
    }),
  );
  useEffect(() => {
    const bridge = (window as unknown as { shipwright?: Bridge }).shipwright;
    return bridge?.onNavigate?.((path) => openLink(path));
  }, [openLink]);
}

/**
 * Where a notification leads. The engine links G5 ("Build finished. G5 is waiting for you.") to the app's Pipeline;
 * add ?gate=g5 so the page scrolls to the sign-off card.
 */
export function noteLink(n: { link?: string | null; text: string }): string | null {
  if (!n.link) return null;
  if (/^\/apps\/[^/?#]+$/.test(n.link) && /\bG5 is waiting\b/.test(n.text)) return `${n.link}?gate=g5`;
  return n.link;
}

/**
 * Where a Needs-you item is answered: its own link, else (items opened before needs had links) the Design tab for
 * logo and Pencil items, the session for one that blocks a session, else the app.
 */
export function needLink(n: {
  link?: string | null;
  appId: string | null;
  title: string;
  type: string;
  blocksSession: string | null;
}): string | null {
  if (n.link) return n.link;
  if (n.appId && /logo|pencil/i.test(n.title)) return `/apps/${n.appId}/design`;
  if (n.appId && /^G2\b/.test(n.title)) return `/apps/${n.appId}/gate/g2`;
  if (n.appId && /^G3\b/.test(n.title)) return `/apps/${n.appId}/docs`;
  if (n.appId && /^G4\b/.test(n.title)) return `/apps/${n.appId}/design`;
  if (n.appId && /^G5\b/.test(n.title)) return `/apps/${n.appId}?gate=g5`;
  if (n.appId && /^Store · /.test(n.title)) return `/apps/${n.appId}/store`;
  if (/^Device QA asks/.test(n.title)) return '/devices';
  if (n.blocksSession) return `/agents/sessions?id=${n.blocksSession}`;
  return n.appId ? `/apps/${n.appId}` : null;
}

/** Opens an in-app link such as `/apps/app_1/gate/g2` or `/agents/sessions?id=ses_1` (path plus query). */
export function useOpenLink(): (link: string) => void {
  const navigate = useNavigate();
  return useCallback(
    (link: string) => {
      const [path = '/', query = ''] = link.split('?');
      const search = Object.fromEntries(new URLSearchParams(query));
      void navigate({ to: path, search: Object.keys(search).length ? search : undefined } as never);
    },
    [navigate],
  );
}
