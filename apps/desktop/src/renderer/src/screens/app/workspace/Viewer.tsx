import { useMutation, useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import {
  ArrowRight,
  CircleCheck,
  Copy,
  ExternalLink,
  FileCode2,
  FileWarning,
  GitCommitHorizontal,
  Loader2,
  X,
} from 'lucide-react';
import { type CSSProperties, type MouseEvent, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Avatar, Button, Tag } from '../../../components/ui';
import { cx } from '../../../lib/format';
import { useTRPC } from '../../../lib/trpc';
import { parseUnified, UnifiedDiff } from './diff';
import { useTokens } from './highlight';
import {
  ago,
  baseName,
  CHANGE_LABEL,
  CHANGE_TONE,
  fmtSize,
  type Tab,
  tabKey,
  type WsChange,
  type WsRoot,
} from './model';

/** Center: open files and commits as tabs, a sticky path bar and a read-only, highlighted view or diff. */
export function Viewer({
  appId,
  tabs,
  active,
  roots,
  hasCode,
  onActivate,
  onClose,
  onOpenFile,
}: {
  appId: string;
  tabs: Tab[];
  active: Tab | null;
  roots: WsRoot[];
  hasCode: boolean;
  onActivate: (key: string) => void;
  onClose: (key: string) => void;
  onOpenFile: (root: string, path: string) => void;
}) {
  const stripRef = useRef<HTMLDivElement>(null);
  const activeKey = active ? tabKey(active) : null;
  useEffect(() => {
    if (!activeKey) return;
    stripRef.current?.querySelector(`[data-tab="${CSS.escape(activeKey)}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [activeKey]);

  return (
    <section
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-surface"
      data-testid="ws-viewer"
    >
      {tabs.length > 0 && (
        <div
          ref={stripRef}
          role="tablist"
          aria-label="Open files"
          className="flex shrink-0 items-end gap-px overflow-x-auto overflow-y-hidden border-b border-border bg-bg px-1.5 pt-1.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {tabs.map((t) => {
            const k = tabKey(t);
            const on = k === activeKey;
            const label = t.kind === 'file' ? baseName(t.path) : t.hash.slice(0, 7);
            const close = (e: MouseEvent) => {
              e.stopPropagation();
              onClose(k);
            };
            return (
              <div
                key={k}
                data-tab={k}
                className={cx(
                  'group -mb-px flex max-w-[220px] shrink-0 items-center gap-1.5 rounded-t-lg border border-b-0 py-1.5 pl-2.5 pr-1',
                  on ? 'border-border bg-surface' : 'border-transparent hover:bg-sunken/70',
                )}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={on}
                  data-testid="ws-tab"
                  onClick={() => onActivate(k)}
                  onAuxClick={(e) => e.button === 1 && close(e)}
                  title={t.kind === 'file' ? `${t.root === 'main' ? '' : `${t.root}: `}${t.path}` : t.subject}
                  className="flex min-w-0 items-center gap-1.5"
                >
                  {t.kind === 'file' ? (
                    <FileCode2 size={12} className={cx('shrink-0', on ? 'text-plan' : 'text-ink-3')} />
                  ) : (
                    <GitCommitHorizontal size={12} className={cx('shrink-0', on ? 'text-plan' : 'text-ink-3')} />
                  )}
                  <span className={cx('truncate font-mono text-xs', on ? 'font-semibold text-ink' : 'text-ink-2')}>
                    {label}
                  </span>
                  {t.root !== 'main' && (
                    <span className="shrink-0 rounded-xs bg-plan-soft px-1 font-mono text-2xs text-plan">{t.root}</span>
                  )}
                </button>
                <button
                  type="button"
                  aria-label={`Close ${label}`}
                  onClick={close}
                  className={cx(
                    'flex size-4 shrink-0 items-center justify-center rounded-xs text-ink-3 hover:bg-sunken hover:text-ink',
                    on ? 'opacity-100' : 'opacity-0 group-hover:opacity-100',
                  )}
                >
                  <X size={11} />
                </button>
              </div>
            );
          })}
        </div>
      )}
      {!active ? (
        <NothingOpen appId={appId} hasCode={hasCode} />
      ) : active.kind === 'file' ? (
        <FilePane
          key={tabKey(active)}
          appId={appId}
          root={active.root}
          path={active.path}
          rootInfo={roots.find((r) => r.id === active.root) ?? null}
        />
      ) : (
        <CommitPane
          key={tabKey(active)}
          appId={appId}
          root={active.root}
          hash={active.hash}
          onOpenFile={(p) => onOpenFile(active.root, p)}
        />
      )}
    </section>
  );
}

function NothingOpen({ appId, hasCode }: { appId: string; hasCode: boolean }) {
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center px-6 py-14" data-testid="ws-empty">
      <div className="flex max-w-[420px] flex-col items-center gap-3 text-center">
        <Avatar team={hasCode ? 'mobile' : 'rivet'} size={52} />
        <div className="flex flex-col gap-1">
          <h2 className="m-0 text-[17px] font-semibold tracking-[-0.2px] text-ink">
            {hasCode ? 'Open a file from the explorer' : 'Code appears here when the Build phase starts'}
          </h2>
          <p className="m-0 text-md leading-5 text-ink-2">
            {hasCode
              ? 'Every module is built in its own worktree. Switch to it at the top of the explorer to watch its developer write code; files refresh as they change.'
              : 'Each module is developed in its own git worktree. You can already browse the app folder (docs, crew, context) on the left.'}
          </p>
        </div>
        {!hasCode && (
          <Link
            to="/apps/$appId"
            params={{ appId }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-border-strong bg-surface px-[14px] py-[7px] text-md font-medium text-ink hover:bg-sunken"
          >
            Open the Pipeline <ArrowRight size={14} />
          </Link>
        )}
      </div>
    </div>
  );
}

// ---------- one file ----------

function FilePane({
  appId,
  root,
  path,
  rootInfo,
}: {
  appId: string;
  root: string;
  path: string;
  rootInfo: WsRoot | null;
}) {
  const trpc = useTRPC();
  const file = useQuery({ ...trpc.workspace.read.queryOptions({ appId, root, path }), retry: false });
  const status = useQuery(trpc.workspace.status.queryOptions({ appId, root }));
  const change: WsChange | undefined = status.data?.find((c) => c.path === path);
  const missing = file.data?.kind === 'missing';
  const [mode, setMode] = useState<'code' | 'diff'>('code');
  const showDiff = mode === 'diff' || missing;
  const diff = useQuery({
    ...trpc.workspace.diff.queryOptions({ appId, root, path }),
    enabled: showDiff || !!change || root !== 'main',
    retry: false,
  });
  const parsed = useMemo(() => parseUnified(diff.data?.text ?? '')[0] ?? null, [diff.data?.text]);
  const open = useMutation(
    trpc.workspace.open.mutationOptions({
      onError: (e) => toast.error("Couldn't open the file", { description: e.message }),
    }),
  );
  const abs = rootInfo ? `${rootInfo.path.replace(/\/$/, '')}/${path}` : path;
  const copy = () => {
    void navigator.clipboard.writeText(abs).then(
      () => toast.success('Path copied', { description: abs }),
      () => toast.error("Couldn't copy the path"),
    );
  };
  const meta =
    file.data?.kind === 'text'
      ? `${file.data.truncated ? `first ${file.data.lines.toLocaleString()}` : file.data.lines.toLocaleString()} lines · ${fmtSize(file.data.size)}`
      : file.data && 'size' in file.data
        ? fmtSize(file.data.size)
        : '';
  const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header
        className="@container flex min-h-[44px] shrink-0 flex-wrap items-center gap-x-2.5 gap-y-1.5 border-b border-border px-3.5 py-2"
        data-testid="ws-pathbar"
      >
        <nav aria-label="File path" className="flex min-w-[160px] flex-1 items-center gap-1.5 font-mono text-xs">
          <span
            className={cx(
              'shrink-0 rounded-xs px-1 py-px text-2xs',
              root === 'main' ? 'bg-sunken text-ink-2' : 'bg-plan-soft text-plan',
            )}
            title={rootInfo?.branch ?? undefined}
          >
            {root === 'main' ? (rootInfo?.branch ?? 'main') : root}
          </span>
          <span className="flex min-w-0 items-baseline" title={path}>
            {dir && <span className="min-w-0 truncate text-ink-3">{dir}/</span>}
            <span className="shrink-0 font-semibold text-ink">{baseName(path)}</span>
          </span>
          <button
            type="button"
            onClick={copy}
            aria-label="Copy path"
            title={`Copy ${abs}`}
            className="ml-0.5 flex size-6 shrink-0 items-center justify-center rounded-md text-ink-3 hover:bg-sunken hover:text-ink"
          >
            <Copy size={12} />
          </button>
          {change && (
            <Tag tone={change.status === 'D' ? 'dev' : change.status === 'M' ? 'research' : 'qa'} className="text-2xs!">
              {CHANGE_LABEL[change.status]}
            </Tag>
          )}
        </nav>
        {meta && <span className="hidden shrink-0 text-xs text-ink-3 @[760px]:inline">{meta}</span>}
        <div className="flex shrink-0 gap-0.5 rounded-lg bg-sunken p-0.5" role="tablist" aria-label="View">
          {(['code', 'diff'] as const).map((m) => (
            <button
              key={m}
              type="button"
              role="tab"
              aria-selected={showDiff ? m === 'diff' : m === 'code'}
              disabled={m === 'code' && missing}
              onClick={() => setMode(m)}
              className={cx(
                'flex items-center gap-1.5 rounded-sm px-2.5 py-1 text-sm font-medium disabled:opacity-40',
                (showDiff ? m === 'diff' : m === 'code') ? 'bg-surface text-ink' : 'text-ink-2 hover:text-ink',
              )}
            >
              {m === 'code' ? 'Code' : 'Diff'}
              {m === 'diff' && parsed && (parsed.added > 0 || parsed.removed > 0) && (
                <span className="font-mono text-2xs">
                  <span className="text-qa">+{parsed.added}</span> <span className="text-dev">−{parsed.removed}</span>
                </span>
              )}
            </button>
          ))}
        </div>
        <Button
          onClick={() => open.mutate({ appId, root, path })}
          disabled={open.isPending || missing || file.data?.kind === 'outside'}
          title={`Open in editor (the system's default app for this file)${meta ? ` · ${meta}` : ''}`}
          aria-label="Open in editor"
        >
          <ExternalLink size={13} />
          <span className="hidden @[560px]:inline">Open in editor</span>
        </Button>
      </header>

      <div className="code-surface min-h-0 flex-1 overflow-auto">
        {file.isLoading ? (
          <Loading />
        ) : file.isError ? (
          <Notice icon tone="dev" title="Couldn't read this file" body={file.error.message} />
        ) : !file.data ? null : showDiff ? (
          <DiffPane
            loading={diff.isLoading}
            error={diff.error?.message}
            base={diff.data?.base ?? (root === 'main' ? 'HEAD' : 'main')}
            refShort={diff.data?.ref ?? null}
            root={root}
            truncated={!!diff.data?.truncated}
            file={parsed}
            deleted={missing}
          />
        ) : file.data.kind === 'text' ? (
          <>
            {file.data.truncated && (
              <div className="sticky left-0 top-0 z-10 flex items-center gap-2 border-b border-border bg-research-soft px-3.5 py-1.5 text-xs text-research">
                <FileWarning size={13} />
                Showing the first {file.data.lines.toLocaleString()} lines of a {fmtSize(file.data.size)} file. Open it
                in your editor to see all of it.
              </div>
            )}
            <CodeView text={file.data.text} path={path} />
          </>
        ) : file.data.kind === 'image' ? (
          <div
            className="flex min-h-full items-center justify-center p-8"
            style={{
              backgroundImage:
                'linear-gradient(45deg,var(--color-sunken) 25%,transparent 25%),linear-gradient(-45deg,var(--color-sunken) 25%,transparent 25%),linear-gradient(45deg,transparent 75%,var(--color-sunken) 75%),linear-gradient(-45deg,transparent 75%,var(--color-sunken) 75%)',
              backgroundSize: '16px 16px',
              backgroundPosition: '0 0,0 8px,8px -8px,-8px 0',
            }}
          >
            {file.data.dataUrl ? (
              <img
                src={file.data.dataUrl}
                alt={baseName(path)}
                data-testid="ws-image"
                className="max-h-full max-w-full rounded-sm border border-border bg-surface object-contain shadow-sm"
              />
            ) : (
              <Notice title="Image too large to preview" body={`${fmtSize(file.data.size)} · open it in your editor`} />
            )}
          </div>
        ) : file.data.kind === 'binary' ? (
          <Notice title="Binary file" body={`${fmtSize(file.data.size)} · binary, not shown`} />
        ) : file.data.kind === 'outside' ? (
          <Notice icon tone="dev" title="This path can't be shown" body={file.data.reason} />
        ) : null}
      </div>
    </div>
  );
}

const Loading = () => (
  <div className="flex items-center gap-2 px-4 py-4 text-sm text-ink-3">
    <Loader2 size={14} className="animate-spin" /> Loading…
  </div>
);

function Notice({ title, body, icon, tone }: { title: string; body?: string; icon?: boolean; tone?: 'dev' }) {
  return (
    <div className="flex flex-col items-center gap-1.5 px-6 py-14 text-center">
      {icon && <FileWarning size={22} className={tone === 'dev' ? 'text-dev' : 'text-ink-3'} />}
      <div className="text-md font-semibold text-ink">{title}</div>
      {body && <div className="max-w-md font-mono text-xs text-ink-2">{body}</div>}
    </div>
  );
}

/** Read-only code: line numbers in a sticky gutter, shiki colours once the grammar has loaded. */
function CodeView({ text, path }: { text: string; path: string }) {
  const tokens = useTokens(text, path);
  const lines = useMemo(() => text.split('\n'), [text]);
  // A file ending in a newline has no last line to number.
  const count = lines.length > 1 && lines.at(-1) === '' ? lines.length - 1 : lines.length;
  const gutter = `calc(${Math.max(2, String(count).length)}ch + 28px)`;
  return (
    <div className="code-surface min-w-max py-2 text-[12.5px] leading-5" data-testid="ws-code">
      {lines.slice(0, count).map((line, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: lines are positional
        <div key={i} className="flex hover:bg-[var(--code-line-hover)]">
          <span
            className="sticky left-0 shrink-0 select-none bg-[var(--code-gutter-bg)] pl-3 pr-4 text-right tabular-nums text-[var(--code-gutter)]"
            style={{ width: gutter, minWidth: gutter }}
          >
            {i + 1}
          </span>
          <span className="whitespace-pre pl-1 pr-8">
            {tokens?.[i]
              ? tokens[i].map((t, j) => (
                  <span
                    // biome-ignore lint/suspicious/noArrayIndexKey: tokens are positional
                    key={j}
                    className="code-tok"
                    style={{
                      ...(t.htmlStyle as CSSProperties),
                      fontStyle: t.fontStyle && t.fontStyle & 1 ? 'italic' : undefined,
                      fontWeight: t.fontStyle && t.fontStyle & 2 ? 600 : undefined,
                    }}
                  >
                    {t.content}
                  </span>
                ))
              : line || ' '}
          </span>
        </div>
      ))}
    </div>
  );
}

function DiffPane({
  loading,
  error,
  base,
  refShort,
  root,
  truncated,
  file,
  deleted,
}: {
  loading: boolean;
  error?: string;
  base: string;
  refShort: string | null;
  root: string;
  truncated: boolean;
  file: ReturnType<typeof parseUnified>[number] | null;
  deleted: boolean;
}) {
  if (loading) return <Loading />;
  if (error) return <Notice icon tone="dev" title="Couldn't diff this file" body={error} />;
  const against =
    root === 'main'
      ? 'the last commit (HEAD)'
      : `${base}${refShort ? ` (where this branch started, ${refShort})` : ''}`;
  return (
    <div className="flex min-w-max flex-col" data-testid="ws-diff">
      <div className="sticky left-0 top-0 z-10 flex items-center gap-2 border-b border-border bg-bg px-3.5 py-1.5 text-xs text-ink-3">
        {deleted && <Tag tone="dev">deleted</Tag>}
        <span>Compared with {against}</span>
        {file && (file.added > 0 || file.removed > 0) && (
          <span className="font-mono">
            <span className="text-qa">+{file.added}</span> <span className="text-dev">−{file.removed}</span>
          </span>
        )}
        {truncated && <span className="text-research">· diff truncated</span>}
      </div>
      {!file ? (
        <div className="flex items-center gap-2 px-4 py-4 text-sm text-ink-3">
          <CircleCheck size={14} className="text-qa" />
          No changes against {root === 'main' ? 'HEAD' : base}
        </div>
      ) : (
        <div className="py-1">
          <UnifiedDiff file={file} />
        </div>
      )}
    </div>
  );
}

// ---------- one commit ----------

function CommitPane({
  appId,
  root,
  hash,
  onOpenFile,
}: {
  appId: string;
  root: string;
  hash: string;
  onOpenFile: (path: string) => void;
}) {
  const trpc = useTRPC();
  const c = useQuery({
    ...trpc.workspace.commit.queryOptions({ appId, root, hash }),
    retry: false,
    staleTime: Infinity,
  });
  const files = useMemo(() => parseUnified(c.data?.text ?? ''), [c.data?.text]);
  const scroller = useRef<HTMLDivElement>(null);
  const jump = (path: string) =>
    scroller.current
      ?.querySelector(`[data-diff-file="${CSS.escape(path)}"]`)
      ?.scrollIntoView({ block: 'start', behavior: 'smooth' });

  if (c.isLoading) return <Loading />;
  if (c.isError || !c.data) return <Notice icon tone="dev" title="Couldn't show this commit" body={c.error?.message} />;
  const d = c.data;
  const added = files.reduce((n, f) => n + f.added, 0);
  const removed = files.reduce((n, f) => n + f.removed, 0);
  return (
    <div ref={scroller} className="min-h-0 flex-1 overflow-auto" data-testid="ws-commit">
      <header className="flex flex-col gap-2 border-b border-border px-5 py-4">
        <div className="flex items-start gap-2">
          <GitCommitHorizontal size={16} className="mt-0.5 shrink-0 text-ink-3" />
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <h2 className="m-0 text-[16px] font-semibold tracking-[-0.2px] text-ink">{d.subject}</h2>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-3">
              <span className="font-mono text-ink-2">{d.short}</span>
              <span>{d.author}</span>
              <span title={new Date(d.at).toLocaleString()}>{ago(d.at)}</span>
              {d.parents.length > 1 && <Tag className="text-2xs!">merge · vs first parent</Tag>}
              <span className="font-mono">
                {d.files.length} file{d.files.length === 1 ? '' : 's'} · <span className="text-qa">+{added}</span>{' '}
                <span className="text-dev">−{removed}</span>
              </span>
            </div>
          </div>
        </div>
        {d.body && (
          <pre className="m-0 whitespace-pre-wrap rounded-lg bg-bg px-3 py-2 font-sans text-sm leading-5 text-ink-2">
            {d.body}
          </pre>
        )}
        <ul className="m-0 flex list-none flex-col p-0">
          {d.files.map((f) => (
            <li key={f.path}>
              <button
                type="button"
                onClick={() => jump(f.path)}
                className="flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left hover:bg-bg"
              >
                <span
                  className={cx('w-3 shrink-0 font-mono text-2xs font-semibold', CHANGE_TONE[f.status] ?? 'text-ink-3')}
                >
                  {f.status}
                </span>
                <span className="min-w-0 flex-1 truncate font-mono text-xs text-ink">
                  {f.from ? `${f.from} → ${f.path}` : f.path}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </header>
      {d.truncated && (
        <div className="border-b border-border bg-research-soft px-5 py-1.5 text-xs text-research">
          This commit's diff is large; only the first part is shown.
        </div>
      )}
      <div className="flex min-w-max flex-col">
        {files.map((f) => (
          <section key={f.path} data-diff-file={f.path} className="border-b border-border">
            <div className="sticky top-0 z-10 flex items-center gap-2 border-b border-border bg-surface/95 px-3.5 py-1.5 backdrop-blur">
              <span className={cx('w-3 shrink-0 font-mono text-2xs font-semibold', CHANGE_TONE[f.status])}>
                {f.status}
              </span>
              <span className="font-mono text-xs font-semibold text-ink">{f.path}</span>
              <span className="font-mono text-2xs">
                <span className="text-qa">+{f.added}</span> <span className="text-dev">−{f.removed}</span>
              </span>
              {f.status !== 'D' && (
                <button
                  type="button"
                  onClick={() => onOpenFile(f.path)}
                  className="ml-2 text-xs font-medium text-plan hover:underline"
                >
                  Open file
                </button>
              )}
            </div>
            <div className="py-1">
              <UnifiedDiff file={f} />
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
