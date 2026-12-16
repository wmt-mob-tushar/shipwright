/**
 * The top bar's live status: agents running (with the tokens they have used), open Needs-you items, account health,
 * and Pencil while an app is in Design. Each chip opens its page. Data: `statusbar` (main/activityapi).
 */
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Bot, CircleAlert, KeyRound, PenTool } from 'lucide-react';
import type { ReactNode } from 'react';
import { cx, fmtTokens } from '../lib/format';
import { useTRPC } from '../lib/trpc';

const chip =
  'flex h-8 shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium tabular-nums transition-colors';

function Chip({
  to,
  tone,
  title,
  children,
  testId,
}: {
  to: string;
  tone: 'ok' | 'warn' | 'bad' | 'idle';
  title: string;
  children: ReactNode;
  testId: string;
}) {
  return (
    <Link
      to={to as never}
      title={title}
      data-testid={testId}
      className={cx(
        chip,
        tone === 'ok' && 'border-qa/40 bg-qa-soft text-qa hover:border-qa',
        tone === 'warn' && 'border-research/40 bg-research-soft text-research hover:border-research',
        tone === 'bad' && 'border-dev/40 bg-dev-soft text-dev hover:border-dev',
        tone === 'idle' && 'border-border text-ink-3 hover:text-ink',
      )}
    >
      {children}
    </Link>
  );
}

export function StatusBar() {
  const trpc = useTRPC();
  const { data: s } = useQuery({ ...trpc.statusbar.queryOptions(), refetchInterval: 5_000 });
  if (!s) return null;
  const acc = s.accounts;
  return (
    <div className="hidden items-center gap-1.5 lg:flex" data-testid="statusbar">
      <Chip
        to="/agents"
        tone={s.running ? 'ok' : 'idle'}
        testId="status-running"
        title={
          s.running ? `${s.running} agents working · ${fmtTokens(s.liveTokens)} tokens so far` : 'No agent is working'
        }
      >
        {s.running > 0 ? <span className="size-1.5 animate-pulse rounded-full bg-current" /> : <Bot size={13} />}
        {s.running}
        <span className="hidden 2xl:inline">running</span>
        {s.running > 0 && <span className="font-mono font-normal opacity-80">· {fmtTokens(s.liveTokens)}</span>}
      </Chip>
      {s.needs > 0 && (
        <Chip to="/" tone="warn" testId="status-needs" title={`${s.needs} items need you (Home)`}>
          <CircleAlert size={13} /> {s.needs}
          <span className="hidden 2xl:inline">need you</span>
        </Chip>
      )}
      <Chip
        to="/settings/harnesses"
        tone={acc.bad || !acc.total ? 'bad' : acc.cooling ? 'warn' : 'idle'}
        testId="status-accounts"
        title={`${acc.total} accounts · ${acc.cooling} cooling · ${acc.bad} expired or paused`}
      >
        <KeyRound size={13} />
        {!acc.total ? '!' : acc.bad ? acc.bad : acc.cooling ? acc.cooling : acc.total}
        <span className="hidden 2xl:inline">
          {!acc.total ? 'No accounts' : acc.bad ? 'down' : acc.cooling ? 'cooling' : 'accounts ok'}
        </span>
      </Chip>
      {s.pencil && (
        <Chip
          to={`/apps/${s.pencil.appId}/design`}
          tone={s.pencil.status === 'ok' ? 'ok' : 'warn'}
          testId="status-pencil"
          title={
            s.pencil.status === 'ok'
              ? `Pencil is on ${s.pencil.appName}'s design file`
              : `${s.pencil.appName} is waiting for Pencil: open its design file`
          }
        >
          <PenTool size={13} />
          <span className="hidden 2xl:inline">{s.pencil.status === 'ok' ? 'Pencil ready' : 'Open Pencil'}</span>
        </Chip>
      )}
    </div>
  );
}
