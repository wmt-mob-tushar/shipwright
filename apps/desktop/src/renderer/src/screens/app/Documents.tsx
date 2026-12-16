import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useBlocker, useNavigate, useParams, useSearch } from '@tanstack/react-router';
import type { inferRouterOutputs } from '@trpc/server';
import { CircleCheck, ExternalLink, Pause, Square, SquarePen } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { AppHeader, useApp } from '../../components/AppHeader';
import { PauseStopDialog } from '../../components/PauseStopDialog';
import { stickyRail } from '../../components/StickyHeader';
import { Button, Empty, Panel, Tag } from '../../components/ui';
import { cx, fmtTokens } from '../../lib/format';
import { type AppRouter, useTRPC } from '../../lib/trpc';
import { DiffView, MarkdownView, parseDiff, resolveDoc } from './documents/markdown';
import { type Decision, day, G3Card, QaCard, ReadBy, type RoleInfo } from './documents/rail';
import { FileTree, statusTone, type TreeFile } from './documents/tree';

type Doc = NonNullable<inferRouterOutputs<AppRouter>['docs']['read']>;

const STACK_LABEL: Record<string, string> = {
  flutter: 'Flutter',
  'react-native': 'React Native',
  native: 'Native',
  node: 'Node',
  supabase: 'Supabase',
  firebase: 'Firebase',
  laravel: 'Laravel',
  python: 'Python',
  existing: 'Existing backend',
  nextjs: 'Next.js',
  react: 'React',
};

const EDITABLE = /\.(md|json|txt)$/i;
const baseName = (p: string) => p.split('/').pop() ?? p;

/** The first of 03-prd.md, 00-intake.md, else the first file in the tree. */
const defaultFile = (files: TreeFile[]) =>
  ['docs/03-prd.md', 'docs/00-intake.md'].find((p) => files.some((f) => f.path === p)) ??
  files.find((f) => !f.dir)?.path ??
  null;

export function Documents() {
  const { appId } = useParams({ strict: false }) as { appId: string };
  const { file } = useSearch({ strict: false }) as { file?: string };
  const navigate = useNavigate();
  const trpc = useTRPC();
  const qc = useQueryClient();
  const { app } = useApp(appId);

  const tree = useQuery({ ...trpc.docs.tree.queryOptions({ appId }), refetchInterval: 15_000 });
  const view = useQuery({ ...trpc.pipeline.view.queryOptions({ appId }), refetchInterval: 15_000 });
  const { data: stack } = useQuery(trpc.library.stack.queryOptions({ appId }));
  const { data: roles = [] } = useQuery(trpc.routing.roles.queryOptions());
  const roleOf = (id: string | null): RoleInfo => {
    const r = roles.find((x) => x.role === id);
    return { role: id ?? '', label: r?.label ?? id ?? 'Session', team: r?.team ?? 'rivet' };
  };

  const files = tree.data?.files ?? [];
  const paths = useMemo(() => files.filter((f) => !f.dir).map((f) => f.path), [files]);
  const pathSet = useMemo(() => new Set(paths), [paths]);
  const fallback = defaultFile(files);
  const selected = file ?? fallback;
  const treeFile = files.find((f) => f.path === selected);

  const doc = useQuery({
    ...trpc.docs.read.queryOptions({ appId, path: selected ?? '' }),
    enabled: !!selected,
    refetchOnWindowFocus: true,
    retry: false,
  });

  const open = (path: string) => void navigate({ to: '/apps/$appId/docs', params: { appId }, search: { file: path } });

  // ---------- editor ----------
  const [mode, setMode] = useState<'rendered' | 'diff'>('rendered');
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [base, setBase] = useState('');
  const dirty = editing && draft !== base;
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;

  useBlocker({
    shouldBlockFn: () =>
      dirtyRef.current && !window.confirm('You have unsaved changes in this document. Leave without saving?'),
    disabled: !dirty,
    // Electron cancels the window close on beforeunload without asking, so only in-app navigation is guarded.
    enableBeforeUnload: false,
  });

  // A new file closes the editor (the blocker already asked about unsaved text) and scrolls to the top.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the selected file changes
  useEffect(() => {
    setEditing(false);
    document.querySelector('main')?.scrollTo({ top: 0 });
  }, [selected]);

  const startEdit = () => {
    if (!doc.data) return;
    setDraft(doc.data.text);
    setBase(doc.data.text);
    setEditing(true);
  };
  const cancelEdit = () => {
    if (dirty && !window.confirm('Discard your changes to this document?')) return;
    setEditing(false);
  };

  const write = useMutation(
    trpc.docs.write.mutationOptions({
      onSuccess: () => {
        toast.success(`Saved ${baseName(selected ?? '')}`, {
          description: 'Agents read the new text from their next session.',
        });
        setEditing(false);
        void qc.invalidateQueries({ queryKey: trpc.docs.pathKey() });
        void qc.invalidateQueries({ queryKey: trpc.vault.pathKey() });
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const save = () => {
    if (!selected || !editing || write.isPending) return;
    if (!dirty) {
      setEditing(false);
      return;
    }
    write.mutate({ appId, path: selected, text: draft });
  };
  const saveRef = useRef(save);
  saveRef.current = save;
  useEffect(() => {
    if (!editing) return;
    const key = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        saveRef.current();
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [editing]);

  const openSystem = useMutation(
    trpc.docs.open.mutationOptions({
      onSuccess: (ok) => {
        if (!ok) toast.error('No app on this machine opens this file type.');
      },
      onError: (e) => toast.error(e.message),
    }),
  );

  // ---------- header ----------
  const [pauseOpen, setPauseOpen] = useState(false);
  const phases = view.data?.phases ?? [];
  const p3 = phases.find((p) => p.id === 'P3');
  const current = phases.find((p) => p.id === view.data?.current);
  const stackLine = stack
    ? [stack.mobile, stack.backend, stack.web]
        .filter((x): x is NonNullable<typeof x> => !!x)
        .map((x) => STACK_LABEL[x] ?? x)
        .join(' · ')
    : '';
  const folder = app?.path ? `${app.path.split(/[\\/]/).filter(Boolean).pop()}/` : '';
  const editable = !!selected && EDITABLE.test(selected) && !!doc.data;

  return (
    <div className="flex w-full flex-col gap-6">
      <AppHeader
        appId={appId}
        tab="documents"
        sub={`${stackLine ? `${stackLine} · ` : ''}contracts are the memory: agents read only these files`}
        tag={
          current && (
            <Tag tone={current.status === 'gate' ? 'research' : current.status === 'blocked' ? 'dev' : 'plan'}>
              {current.id} {current.name}
              {current.status === 'gate' ? ` · ${current.gate}` : ''}
            </Tag>
          )
        }
        actions={
          <>
            <Button
              onClick={startEdit}
              disabled={!editable || editing}
              title={
                !editable && selected && doc.data ? 'Only .md, .json and .txt files can be edited here' : undefined
              }
            >
              <SquarePen size={14} />
              Open in editor
            </Button>
            <Button onClick={() => setPauseOpen(true)}>
              <Pause size={14} />
              Pause app
            </Button>
            <Button kind="danger" className="text-dev!" onClick={() => setPauseOpen(true)}>
              <Square size={13} />
              Stop app
            </Button>
          </>
        }
      />

      {tree.isLoading ? (
        <div className="text-sm text-ink-3">Loading documents…</div>
      ) : tree.isError ? (
        <Panel>
          <Empty title="Could not read the docs folder" body={tree.error.message} />
        </Panel>
      ) : paths.length === 0 ? (
        <Panel>
          <Empty
            title="No documents yet"
            body={
              <>
                This app has no files under <span className="font-mono">docs/</span>. Intake writes{' '}
                <span className="font-mono">00-intake.md</span>, Research and Plan add the PRD, architecture and test
                plan. Agents read only these files.
              </>
            }
            action={
              <Link to="/apps/$appId" params={{ appId }} className="mt-1 text-sm font-medium text-plan hover:underline">
                Open the Pipeline
              </Link>
            }
          />
        </Panel>
      ) : (
        <div className="flex w-full flex-col gap-5 xl:flex-row xl:items-start">
          <div className="flex min-w-0 flex-1 flex-col gap-5 lg:flex-row lg:items-start">
            <FileTree label={`${folder}${tree.data?.root ?? 'docs'}`} files={files} selected={selected} onPick={open} />
            <DocCard
              path={selected}
              doc={doc.data}
              loading={doc.isLoading}
              missing={!!selected && (doc.isError || (doc.isSuccess && !doc.data))}
              edited={!!treeFile?.edited || !!doc.data?.diff}
              signed={tree.data?.signed ?? null}
              mode={mode}
              setMode={setMode}
              editing={editing}
              draft={draft}
              setDraft={setDraft}
              changedOnDisk={editing && !!doc.data && doc.data.text !== base}
              dirty={dirty}
              saving={write.isPending}
              onSave={save}
              onCancel={cancelEdit}
              onOpenSystem={() => selected && openSystem.mutate({ appId, path: selected })}
              resolve={(t) => (selected ? resolveDoc(t, selected, paths) : null)}
              onOpen={open}
              fallback={fallback}
            />
          </div>
          <div className={cx('grid w-full shrink-0 gap-4 md:grid-cols-2 xl:flex xl:w-[300px] xl:flex-col', stickyRail)}>
            <G3Card
              appId={appId}
              phase={p3}
              signed={tree.data?.signed ?? null}
              history={doc.data?.history ?? []}
              fileEdited={!!treeFile?.edited}
              editedCount={files.filter((f) => !f.dir && f.edited).length}
              dirty={dirty}
            />
            <QaCard
              testability={view.data?.testability ?? null}
              reportPath={
                ['docs/07-tests/testability.md', 'docs/07-tests/testability.json'].find((p) => pathSet.has(p)) ?? null
              }
              onOpen={open}
            />
            {selected && pathSet.has(selected) && (
              <ReadBy appId={appId} path={selected} roleOf={roleOf} files={pathSet} onOpen={open} />
            )}
          </div>
        </div>
      )}

      <PauseStopDialog open={pauseOpen} onClose={() => setPauseOpen(false)} appId={appId} appName={app?.name} />
    </div>
  );
}

// ---------- the document card ----------

function DocCard({
  path,
  doc,
  loading,
  missing,
  edited,
  signed,
  mode,
  setMode,
  editing,
  draft,
  setDraft,
  changedOnDisk,
  dirty,
  saving,
  onSave,
  onCancel,
  onOpenSystem,
  resolve,
  onOpen,
  fallback,
}: {
  path: string | null;
  doc: Doc | null | undefined;
  loading: boolean;
  missing: boolean;
  edited: boolean;
  signed: Decision | null;
  mode: 'rendered' | 'diff';
  setMode: (m: 'rendered' | 'diff') => void;
  editing: boolean;
  draft: string;
  setDraft: (s: string) => void;
  changedOnDisk: boolean;
  dirty: boolean;
  saving: boolean;
  onSave: () => void;
  onCancel: () => void;
  onOpenSystem: () => void;
  resolve: (target: string) => string | null;
  onOpen: (path: string) => void;
  fallback: string | null;
}) {
  const diff = useMemo(() => parseDiff(doc?.diff ?? ''), [doc?.diff]);

  if (missing || !path)
    return (
      <Panel className="min-w-0 flex-1">
        <Empty
          title="File not found"
          body={
            <>
              <span className="font-mono">{path ?? 'This file'}</span> is not in this app's docs folder. It may have
              been renamed or deleted.
            </>
          }
          action={
            fallback && fallback !== path ? (
              <Button className="mt-1" onClick={() => onOpen(fallback)}>
                Open {baseName(fallback)}
              </Button>
            ) : undefined
          }
        />
      </Panel>
    );

  // Sub line: version count, the G3 sign-off if this file was in it, else the last commit, and the size.
  const sub: string[] = [];
  if (doc) {
    if (!doc.tracked) sub.push('not committed yet');
    else if (doc.history.length) sub.push(`v${doc.history.length}`);
    const inSigned = signed && doc.history.some((h) => h.hash === signed.commit);
    if (inSigned && signed) sub.push(`signed at G3 on ${day(signed.at)}`);
    else if (doc.history[0]) sub.push(`committed ${day(doc.history[0].at)}`);
    sub.push(`${fmtTokens(doc.tokens)} tokens`);
  }
  const isMd = /\.md$/i.test(path);
  const isJson = /\.json$/i.test(path);
  const props = doc ? Object.entries(doc.props) : [];

  return (
    <Panel className="flex min-w-0 flex-1 flex-col">
      <header className="flex min-h-[52px] flex-wrap items-center gap-x-3 gap-y-2 border-b border-border px-[18px] py-3">
        <span className="min-w-0 truncate font-mono text-md font-semibold text-ink" title={path}>
          {baseName(path)}
        </span>
        {edited && <Tag tone="plan">edited by you</Tag>}
        {sub.length > 0 && (
          <span className="truncate text-xs text-ink-3" title={doc?.history[0]?.subject}>
            {sub.join(' · ')}
          </span>
        )}
        <span className="flex-1" />
        {editing ? (
          <div className="flex items-center gap-2">
            {changedOnDisk && (
              <Tag tone="research" className="max-w-[200px] truncate">
                changed on disk since you opened it
              </Tag>
            )}
            <Button kind="ghost" onClick={onCancel} disabled={saving}>
              Cancel
            </Button>
            <Button kind="primary" onClick={onSave} disabled={saving || !dirty}>
              {saving ? 'Saving…' : 'Save'}
            </Button>
          </div>
        ) : (
          <div className="flex shrink-0 gap-0.5 rounded-lg bg-sunken p-0.5" role="tablist" aria-label="View">
            {(['rendered', 'diff'] as const).map((m) => (
              <button
                key={m}
                type="button"
                role="tab"
                aria-selected={mode === m}
                onClick={() => setMode(m)}
                className={cx(
                  'flex items-center gap-1.5 rounded-sm px-2.5 py-1 text-sm font-medium',
                  mode === m ? 'bg-surface text-ink' : 'text-ink-2 hover:text-ink',
                )}
              >
                {m === 'rendered' ? 'Rendered' : 'Diff'}
                {m === 'diff' && (diff.added > 0 || diff.removed > 0) && (
                  <span className="font-mono text-2xs">
                    <span className="text-qa">+{diff.added}</span> <span className="text-dev">−{diff.removed}</span>
                  </span>
                )}
              </button>
            ))}
          </div>
        )}
      </header>

      {loading || !doc ? (
        <div className="px-7 py-5 text-sm text-ink-3">Loading…</div>
      ) : editing ? (
        <div className="flex flex-col">
          <textarea
            // biome-ignore lint/a11y/noAutofocus: the editor opens on the user's click
            autoFocus
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            spellCheck={false}
            aria-label={`Edit ${baseName(path)}`}
            className="code-surface block min-h-[calc(100vh-300px)] w-full resize-y border-0 px-7 py-5 text-[13px] leading-[1.65] caret-[var(--code-add-mark)] outline-none"
          />
          <footer className="flex flex-wrap items-center gap-3 border-t border-border bg-bg px-[18px] py-2 text-xs text-ink-3">
            <span>
              {dirty ? 'Unsaved changes' : 'No changes'} · ⌘S / Ctrl+S saves · agents read the new text from their next
              session
            </span>
            <span className="flex-1" />
            <Button kind="ghost" onClick={onOpenSystem}>
              <ExternalLink size={13} />
              Open in system editor
            </Button>
          </footer>
        </div>
      ) : mode === 'diff' ? (
        <div className="flex w-full flex-col gap-2.5 px-7 py-5">
          {!doc.tracked ? (
            <div className="text-sm leading-[17px] text-ink-3">
              This file is not committed yet, so there is nothing to compare. The G3 sign-off commits docs/.
            </div>
          ) : diff.rows.length === 0 ? (
            <div className="flex items-center gap-2 text-sm text-ink-3">
              <CircleCheck size={14} className="text-qa" />
              No changes since the last commit
            </div>
          ) : (
            <DiffView rows={diff.rows} />
          )}
        </div>
      ) : (
        <div className="flex w-full min-w-0 flex-col gap-2.5 px-7 py-5">
          {isMd && props.length > 0 && (
            <dl className="m-0 grid w-full grid-cols-[max-content_1fr] gap-x-4 gap-y-1 rounded-lg border border-border bg-bg px-3 py-2.5">
              {props.map(([k, v]) => {
                const value = Array.isArray(v) ? v.join(', ') : v;
                return (
                  <div key={k} className="contents">
                    <dt className="font-mono text-xs leading-[17px] text-ink-3">{k}</dt>
                    <dd
                      className={cx(
                        'm-0 min-w-0 break-words text-sm leading-[17px]',
                        k === 'status' ? cx('font-medium', statusTone(value)) : 'text-ink',
                      )}
                    >
                      {value || '—'}
                    </dd>
                  </div>
                );
              })}
            </dl>
          )}
          {isMd ? (
            doc.body.trim() ? (
              <MarkdownView body={doc.body} resolve={resolve} onOpen={onOpen} />
            ) : (
              <div className="text-sm text-ink-3">This document is empty.</div>
            )
          ) : (
            <pre
              className={cx(
                'm-0 w-full overflow-x-auto whitespace-pre-wrap break-words rounded-lg px-3.5 py-3 font-mono text-sm leading-[1.65]',
                isJson ? 'bg-bg text-ink' : 'bg-bg text-ink',
              )}
            >
              {isJson ? prettyJson(doc.text) : doc.text || ' '}
            </pre>
          )}
        </div>
      )}
    </Panel>
  );
}

const prettyJson = (text: string) => {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
};
