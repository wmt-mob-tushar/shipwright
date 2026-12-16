import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useSubscription } from '@trpc/tanstack-react-query';
import { AlertTriangle, FileCode2, KeyRound, Link2, Loader2, Search, ShieldAlert, ShieldCheck, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Button, Empty, IconBtn, inputCls, Panel, Tag } from '../../../components/ui';
import { cx } from '../../../lib/format';
import { useTRPC } from '../../../lib/trpc';
import { BackendNudges } from './Connect';
import { ErDiagram, rlsBadge } from './ErDiagram';
import { useFill } from './fill';
import { type BackendOverview, DB_BACKENDS, type DbSchema, type DbTable } from './model';
import { NoBackend } from './Services';

const KIND: Record<string, string> = {
  sql: 'SQL migration',
  prisma: 'Prisma',
  drift: 'Drift',
  floor: 'Floor',
  sequelize: 'Sequelize',
  laravel: 'Laravel migration',
  doc: 'Database design doc',
  firestore: 'Firestore rules',
};

/** Workspace › Database: the app's schema as an ER diagram, live from its migrations, models and design doc. */
export function Database({ appId, overview }: { appId: string; overview: BackendOverview }) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const schema = useQuery(trpc.backend.schema.queryOptions({ appId }));
  const [selected, setSelected] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const fill = useFill(!!schema.data);

  // Live: a new migration or an edited doc redraws the diagram.
  useSubscription(
    trpc.backend.onChange.subscriptionOptions(
      { appId },
      { onData: () => void qc.invalidateQueries({ queryKey: trpc.backend.pathKey() }) },
    ),
  );

  const tables = schema.data?.tables ?? [];
  const table = tables.find((t) => `${t.schema}.${t.name}` === selected) ?? null;
  useEffect(() => {
    if (selected && schema.data && !table) setSelected(null);
  }, [selected, schema.data, table]);

  if (schema.isPending)
    return (
      <Panel>
        <div className="flex h-[420px] items-center justify-center gap-2 text-sm text-ink-3">
          <Loader2 size={14} className="animate-spin" /> Reading the schema…
        </div>
      </Panel>
    );
  if (schema.isError)
    return (
      <Panel>
        <Empty title="Couldn't read the schema" body={schema.error.message} />
      </Panel>
    );
  if (!tables.length) {
    if (!overview.backend || overview.backend === 'existing')
      return <NoBackend appId={appId} backend={overview.backend} />;
    return (
      <Panel>
        <Empty
          title="No schema yet"
          body={
            DB_BACKENDS.includes(overview.backend)
              ? 'The database designer writes the schema at Plan (P3): docs/04-database.md with every table, its keys and access rules. Migrations follow in Build. The diagram draws itself as soon as either appears.'
              : 'No migrations, models or database design doc in the app folder yet.'
          }
          action={
            <Link
              to="/apps/$appId"
              params={{ appId }}
              className="text-sm font-medium text-plan no-underline hover:underline"
            >
              Open the Pipeline
            </Link>
          }
        />
      </Panel>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {overview.backend === 'supabase' && <BackendNudges appId={appId} only={['supabase-account', 'supabase-link']} />}
      <Summary schema={schema.data} query={query} onQuery={setQuery} onPick={setSelected} />
      <div ref={fill.ref} className="flex w-full gap-4" style={{ height: fill.h ?? 640 }}>
        <Panel className="min-w-0 flex-1">
          <ErDiagram
            tables={tables}
            relations={schema.data.relations}
            selected={selected}
            onSelect={setSelected}
            query={query}
          />
        </Panel>
        {table && (
          <TablePanel
            appId={appId}
            table={table}
            schema={schema.data}
            onClose={() => setSelected(null)}
            onPick={setSelected}
          />
        )}
      </div>
    </div>
  );
}

function Summary({
  schema,
  query,
  onQuery,
  onPick,
}: {
  schema: DbSchema;
  query: string;
  onQuery: (q: string) => void;
  onPick: (key: string) => void;
}) {
  const noRls = schema.tables.filter((t) => t.rls === 'off');
  const noPol = schema.tables.filter((t) => t.rls === 'no-policies');
  const planned = schema.tables.filter((t) => t.planned);
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="db-summary">
      <div className="relative">
        <Search size={13} className="-translate-y-1/2 absolute top-1/2 left-2.5 text-ink-3" />
        <input
          className={cx(inputCls, 'w-56 pl-8')}
          placeholder="Find a table or column"
          value={query}
          onChange={(e) => onQuery(e.target.value)}
        />
      </div>
      <Tag>
        {schema.tables.length} table{schema.tables.length === 1 ? '' : 's'}
      </Tag>
      <Tag>
        {schema.relations.length} relation{schema.relations.length === 1 ? '' : 's'}
      </Tag>
      {noRls.length > 0 && (
        <button
          type="button"
          onClick={() => onPick(`${noRls[0]!.schema}.${noRls[0]!.name}`)}
          title={noRls.map((t) => t.name).join(', ')}
        >
          <Tag tone="dev">
            <ShieldAlert size={11} className="mr-1" />
            {noRls.length} without RLS
          </Tag>
        </button>
      )}
      {noPol.length > 0 && (
        <button
          type="button"
          onClick={() => onPick(`${noPol[0]!.schema}.${noPol[0]!.name}`)}
          title={noPol.map((t) => t.name).join(', ')}
        >
          <Tag tone="research">{noPol.length} RLS without policies</Tag>
        </button>
      )}
      {planned.length > 0 && <Tag tone="outline">{planned.length} planned in the doc, not migrated yet</Tag>}
      <span className="ml-auto truncate text-xs text-ink-3" title={schema.sources.map((s) => s.file).join('\n')}>
        From {sourceLine(schema.sources)}
      </span>
      {schema.warnings.length > 0 && (
        <span className="flex items-center gap-1 text-xs text-research" title={schema.warnings.join('\n')}>
          <AlertTriangle size={12} /> {schema.warnings.length} warning{schema.warnings.length === 1 ? '' : 's'}
        </span>
      )}
    </div>
  );
}

function sourceLine(sources: DbSchema['sources']) {
  const by = new Map<string, number>();
  for (const s of sources) by.set(s.kind, (by.get(s.kind) ?? 0) + 1);
  return [...by]
    .map(([k, n]) =>
      k === 'sql' ? `${n} migration${n === 1 ? '' : 's'}` : n > 1 ? `${n} ${KIND[k] ?? k} files` : (KIND[k] ?? k),
    )
    .join(' · ');
}

function TablePanel({
  appId,
  table,
  schema,
  onClose,
  onPick,
}: {
  appId: string;
  table: DbTable;
  schema: DbSchema;
  onClose: () => void;
  onPick: (key: string) => void;
}) {
  const trpc = useTRPC();
  const navigate = useNavigate();
  const usage = useQuery(trpc.backend.usage.queryOptions({ appId, table: table.name }));
  const open = (file: string) =>
    void navigate({ to: '/apps/$appId/workspace', params: { appId }, search: { file, root: 'main' } });
  const badge = rlsBadge(table.rls);
  const refsIn = schema.relations.filter((r) => r.to === table.name && r.from !== table.name);
  const pick = (name: string) => {
    const t = schema.tables.find((x) => x.name === name);
    if (t) onPick(`${t.schema}.${t.name}`);
  };
  const modules = useMemo(() => {
    const m = new Map<string, number>();
    for (const u of usage.data ?? []) m.set(u.module ?? 'other', (m.get(u.module ?? 'other') ?? 0) + 1);
    return [...m];
  }, [usage.data]);

  return (
    <Panel className="flex w-[380px] shrink-0 flex-col">
      <div className="flex items-start gap-2 border-b border-border px-4 py-3" data-testid="db-table-panel">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h2 className="m-0 truncate font-mono text-[15px] font-semibold">{table.name}</h2>
            {table.planned && <Tag tone="outline">planned</Tag>}
          </div>
          <div className="mt-0.5 text-xs text-ink-3">
            {table.schema === 'main'
              ? 'On-device database'
              : table.schema === 'firestore'
                ? 'Firestore collection'
                : `${table.schema} schema`}{' '}
            · {table.columns.length} column{table.columns.length === 1 ? '' : 's'}
          </div>
        </div>
        <IconBtn label="Close" outlined={false} onClick={onClose}>
          <X size={14} />
        </IconBtn>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-3 text-sm">
        {badge && (
          <div
            className={cx(
              'flex items-start gap-2 rounded-lg px-3 py-2 text-xs',
              table.rls === 'on'
                ? 'bg-qa-soft text-qa-ink'
                : table.rls === 'off'
                  ? 'bg-dev-soft text-dev-ink'
                  : 'bg-research-soft text-research-ink',
            )}
            data-testid="db-rls"
          >
            {table.rls === 'on' ? (
              <ShieldCheck size={14} className="mt-px shrink-0" />
            ) : (
              <ShieldAlert size={14} className="mt-px shrink-0" />
            )}
            <span>
              <b>{badge.label}.</b> {badge.title}.
            </span>
          </div>
        )}

        <Section title="Columns">
          <div className="flex flex-col divide-y divide-border rounded-lg border border-border">
            {table.columns.map((c) => (
              <div key={c.name} className="flex items-center gap-2 px-2.5 py-1.5">
                <span className="w-5 shrink-0 text-2xs font-bold">
                  {c.pk ? (
                    <KeyRound size={12} className="text-research" />
                  ) : c.references ? (
                    <Link2 size={12} className="text-plan" />
                  ) : null}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="truncate font-mono text-xs text-ink">
                    {c.name}
                    {!c.nullable && <span className="text-ink-3"> *</span>}
                    {c.unique && !c.pk && <span className="ml-1.5 text-2xs text-ink-3">unique</span>}
                  </div>
                  {(c.references || c.default) && (
                    <div className="truncate text-2xs text-ink-3">
                      {c.references && (
                        <button
                          type="button"
                          className="text-plan hover:underline"
                          onClick={() => pick(c.references!.table)}
                        >
                          → {c.references.table || '?'}.{c.references.column}
                        </button>
                      )}
                      {c.references && c.default && ' · '}
                      {c.default && <span title={c.default}>default {c.default}</span>}
                    </div>
                  )}
                </div>
                <span className="shrink-0 font-mono text-2xs text-ink-3">{c.type}</span>
              </div>
            ))}
          </div>
        </Section>

        {refsIn.length > 0 && (
          <Section title="Referenced by">
            <div className="flex flex-wrap gap-1.5">
              {refsIn.map((r) => (
                <button key={`${r.from}.${r.fromColumn}`} type="button" onClick={() => pick(r.from)}>
                  <Tag tone="plan">
                    {r.from}
                    {r.fromColumn ? `.${r.fromColumn}` : ''}
                  </Tag>
                </button>
              ))}
            </div>
          </Section>
        )}

        {table.indexes.length > 0 && (
          <Section title="Indexes">
            {table.indexes.map((i) => (
              <div key={i.name} className="flex items-center gap-2 font-mono text-xs">
                <span className="truncate">{i.name}</span>
                <span className="text-ink-3">({i.columns.join(', ')})</span>
                {i.unique && <Tag>unique</Tag>}
              </div>
            ))}
          </Section>
        )}

        {(table.policies.length > 0 || table.rls) && (
          <Section title={table.schema === 'firestore' ? 'Rules' : 'Policies'}>
            {table.policies.length === 0 ? (
              <div className="text-xs text-ink-3">
                None.{table.rls === 'off' ? ' Enable RLS and add one policy per operation.' : ''}
              </div>
            ) : (
              table.policies.map((p) => (
                <div
                  key={p.name}
                  className="flex flex-col gap-1 rounded-lg border border-border px-2.5 py-2"
                  data-testid="db-policy"
                >
                  <div className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate text-xs font-medium">{p.name}</span>
                    <Tag tone="backend">{p.command}</Tag>
                    {p.roles.length > 0 && <span className="text-2xs text-ink-3">{p.roles.join(', ')}</span>}
                  </div>
                  {p.using && <code className="break-all text-2xs text-ink-2">using ({p.using})</code>}
                  {p.check && <code className="break-all text-2xs text-ink-2">with check ({p.check})</code>}
                </div>
              ))
            )}
          </Section>
        )}

        <Section title="Defined in">
          {table.sources.map((s, i) => (
            <button
              key={`${s.file}:${s.line}`}
              type="button"
              onClick={() => open(s.file)}
              className="flex items-center gap-2 text-left text-xs hover:text-plan"
              title="Open in the Workspace"
            >
              <FileCode2 size={12} className="shrink-0 text-ink-3" />
              <span className="truncate font-mono">
                {s.file}:{s.line}
              </span>
              <span className="shrink-0 text-ink-3">
                {i === 0 ? (s.kind === 'sql' ? 'created here' : KIND[s.kind]) : KIND[s.kind]}
              </span>
            </button>
          ))}
        </Section>

        <Section title="Used by">
          {usage.isPending ? (
            <div className="flex items-center gap-2 text-xs text-ink-3">
              <Loader2 size={12} className="animate-spin" /> Searching the code…
            </div>
          ) : !usage.data?.length ? (
            <div className="text-xs text-ink-3">No code refers to "{table.name}" yet.</div>
          ) : (
            <>
              <div className="flex flex-wrap gap-1.5">
                {modules.map(([m, n]) => (
                  <Tag key={m} tone={m === 'other' ? 'neutral' : 'qa'}>
                    {m} · {n}
                  </Tag>
                ))}
              </div>
              <div className="flex flex-col gap-1" data-testid="db-usage">
                {usage.data.slice(0, 30).map((u) => (
                  <button
                    key={`${u.path}:${u.line}`}
                    type="button"
                    onClick={() => open(u.path)}
                    className="flex flex-col items-start rounded-md px-1.5 py-1 text-left hover:bg-sunken"
                  >
                    <span className="font-mono text-2xs text-ink-2">
                      {u.path}:{u.line}
                    </span>
                    <span className="w-full truncate font-mono text-2xs text-ink-3">{u.text}</span>
                  </button>
                ))}
              </div>
            </>
          )}
        </Section>
      </div>
      <div className="border-t border-border px-4 py-2.5">
        <Button onClick={() => open(table.sources[0]!.file)}>
          <FileCode2 size={13} /> Open {table.sources[0]!.file.split('/').pop()}
        </Button>
      </div>
    </Panel>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-1.5">
      <h3 className="m-0 text-2xs font-semibold uppercase tracking-wide text-ink-3">{title}</h3>
      {children}
    </section>
  );
}
