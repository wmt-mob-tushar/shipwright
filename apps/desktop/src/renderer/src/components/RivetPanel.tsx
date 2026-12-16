import { useMutation, useQuery } from '@tanstack/react-query';
import { useNavigate, useRouterState } from '@tanstack/react-router';
import { Maximize2, Plus, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { cx } from '../lib/format';
import { closeRivet, pageContext, useRivetPanel } from '../lib/rivet';
import { useTRPC } from '../lib/trpc';
import { useChatRefresh } from '../screens/chat/parts';
import { Composer, Messages, type Scope, useChat } from '../screens/chat/Thread';
import { Avatar } from './ui';

const KEY = 'rivet.panel.chats';
const load = (): Record<string, string> => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, string>;
  } catch {
    return {};
  }
};

/**
 * Ask Rivet on every screen: a slide-over (Ctrl/Cmd+J or the top-bar button) with the current page as context.
 * On an app's screens it talks about that app; elsewhere about all apps. One chat per scope is kept, so reopening
 * goes on where you left off; "Open full chat" opens it at /chat/$id.
 */
export function RivetPanel() {
  const st = useRivetPanel();
  const trpc = useTRPC();
  const navigate = useNavigate();
  const refresh = useChatRefresh();
  const loc = useRouterState({ select: (s) => s.location });
  const ctx = pageContext(loc.pathname, (loc.search ?? {}) as Record<string, unknown>);
  const pageScope: Scope = st.appId ? `app:${st.appId}` : ctx.appId ? `app:${ctx.appId}` : 'all';
  const [override, setOverride] = useState<Scope | null>(null);
  const scope = override ?? pageScope;
  const [ids, setIds] = useState<Record<string, string>>(load);
  const stored = ids[scope] ?? null;
  const q = useChat(stored);
  const chatId = q.isError ? null : stored;
  const { data: apps = [] } = useQuery(trpc.apps.list.queryOptions());
  const create = useMutation(trpc.chat.create.mutationOptions());
  const setScope = useMutation(trpc.chat.setScope.mutationOptions({ onSuccess: refresh }));
  // A new open (another page or app) starts from the page's scope again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset on every open
  useEffect(() => setOverride(null), [st.nonce]);
  useEffect(() => {
    if (!st.open) return;
    const h = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeRivet();
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [st.open]);
  if (!st.open) return null;
  const remember = (s: string, id: string | null) => {
    const next = { ...load(), ...ids };
    if (id) next[s] = id;
    else delete next[s];
    localStorage.setItem(KEY, JSON.stringify(next));
    setIds(next);
  };
  const ensureChat = async () => {
    if (chatId) return chatId;
    const c = await create.mutateAsync({ scope });
    remember(scope, c.id);
    return c.id;
  };
  const appName = scope.startsWith('app:') ? apps.find((a) => `app:${a.id}` === scope)?.name : null;
  return (
    <aside
      role="dialog"
      aria-label="Ask Rivet"
      data-testid="rivet-panel"
      className="fixed inset-y-0 right-0 z-40 flex w-[min(460px,100vw)] flex-col border-l border-border-strong bg-bg shadow-modal"
    >
      <header className="flex h-14 shrink-0 items-center gap-2.5 border-b border-border bg-surface px-4">
        <Avatar team="rivet" size={28} />
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="text-base font-semibold text-ink">Ask Rivet</span>
          <span className="truncate text-xs text-ink-3">
            {appName ? `This app · ${appName}` : scope === 'new' ? 'A new app' : 'All apps'}
            {ctx.route && ` · ${ctx.route.split('?')[0]}`}
          </span>
        </div>
        <button
          type="button"
          title="New chat"
          aria-label="New chat"
          onClick={() => remember(scope, null)}
          className="flex size-8 items-center justify-center rounded-lg text-ink-2 hover:bg-sunken hover:text-ink"
        >
          <Plus size={15} />
        </button>
        <button
          type="button"
          disabled={!chatId}
          onClick={() => {
            if (!chatId) return;
            closeRivet();
            void navigate({ to: '/chat/{-$chatId}', params: { chatId } });
          }}
          className={cx(
            'inline-flex items-center gap-1.5 rounded-lg border border-border px-2 py-1 text-sm text-ink hover:bg-sunken',
            !chatId && 'opacity-40',
          )}
        >
          <Maximize2 size={12} /> Open full chat
        </button>
        <button
          type="button"
          aria-label="Close Ask Rivet"
          onClick={closeRivet}
          className="flex size-8 items-center justify-center rounded-lg text-ink-2 hover:bg-sunken hover:text-ink"
        >
          <X size={15} />
        </button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        <Messages
          data={chatId ? q.data : undefined}
          compact
          empty={
            <div className="flex flex-col items-center gap-2.5 py-10 text-center">
              <Avatar team="rivet" size={48} />
              <div className="text-base font-semibold text-ink">
                {appName ? `Ask about ${appName}` : 'Ask about any app, or all of them'}
              </div>
              <div className="max-w-xs text-sm text-ink-2">
                Rivet sees this page and reads live data. It offers buttons for actions; nothing changes until you
                click.
              </div>
            </div>
          }
        />
      </div>
      <div className="shrink-0 bg-bg px-3 pt-1 pb-3">
        <Composer
          chatId={chatId}
          scope={scope}
          onScope={(s) => {
            setOverride(s);
            if (chatId && s !== scope) {
              setScope.mutate({ id: chatId, scope: s });
              remember(s, chatId);
            }
          }}
          ensureChat={ensureChat}
          context={ctx}
          draft={st.draft || undefined}
          autoSend={st.send}
          focusKey={st.nonce}
        />
      </div>
    </aside>
  );
}
