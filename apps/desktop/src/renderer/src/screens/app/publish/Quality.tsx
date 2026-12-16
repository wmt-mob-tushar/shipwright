import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { FileText } from 'lucide-react';
import { useState } from 'react';
import { AppHeader } from '../../../components/AppHeader';
import { Empty, Panel, PanelHeader, Tag } from '../../../components/ui';
import { cx } from '../../../lib/format';
import { useTRPC } from '../../../lib/trpc';
import { bytes, shortDay, useAppId, usePhaseTag } from './shared';

const SEVERITY: Record<string, 'dev' | 'research' | 'neutral'> = { high: 'dev', medium: 'research', low: 'neutral' };

/** Bugs tab: docs/08-bugs/*.md from device QA, the security review and the store pre-check. */
export function Bugs() {
  const appId = useAppId();
  const trpc = useTRPC();
  const { tag } = usePhaseTag(appId);
  const { data: bugs } = useQuery({ ...trpc.publish.bugs.queryOptions({ appId }), refetchInterval: 20_000 });
  const [all, setAll] = useState(false);
  const open = bugs?.filter((b) => b.open) ?? [];
  const shown = all ? (bugs ?? []) : open;
  return (
    <div className="flex w-full flex-col gap-6">
      <AppHeader
        appId={appId}
        tab="bugs"
        tag={tag}
        sub={bugs ? `${open.length} open · ${bugs.length - open.length} fixed or closed · docs/08-bugs/` : 'Loading…'}
      />
      <Panel>
        <PanelHeader
          title={all ? 'All bugs' : 'Open bugs'}
          count={shown.length}
          actions={
            <button
              type="button"
              onClick={() => setAll(!all)}
              className="text-xs font-medium text-ink-2 hover:text-ink"
            >
              {all ? 'Show open only' : 'Show fixed too'}
            </button>
          }
          divider
        />
        {bugs && !shown.length && (
          <Empty
            title={bugs.length ? 'No open bugs' : 'No bugs filed'}
            body="Device QA, the security review and the reviewers file bugs in docs/08-bugs/ during Build; each goes back to its module's developer."
          />
        )}
        {shown.map((b) => (
          <Link
            key={b.path}
            to="/apps/$appId/docs"
            params={{ appId }}
            search={{ file: b.path }}
            className="flex items-center gap-3 border-b border-border px-[18px] py-2.5 no-underline last:border-b-0 hover:bg-hover"
            data-testid="bug-row"
          >
            <FileText size={14} className="shrink-0 text-ink-3" />
            <div className="flex min-w-0 flex-1 flex-col">
              <span className={cx('truncate text-sm', b.open ? 'text-ink' : 'text-ink-3 line-through')}>{b.title}</span>
              <span className="truncate font-mono text-xs text-ink-3">
                {[b.path.replace('docs/08-bugs/', ''), b.module, b.ac].filter(Boolean).join(' · ')}
              </span>
            </div>
            {b.severity && <Tag tone={SEVERITY[b.severity] ?? 'neutral'}>{b.severity}</Tag>}
            <Tag tone={b.open ? 'research' : 'qa'}>{b.status}</Tag>
            <span className="w-14 text-right font-mono text-xs text-ink-3">{shortDay(b.at)}</span>
          </Link>
        ))}
      </Panel>
    </div>
  );
}

/** Assets tab: app icons, assets/, the design exports and store graphics found in the app folder. */
export function Assets() {
  const appId = useAppId();
  const trpc = useTRPC();
  const { tag } = usePhaseTag(appId);
  const { data: assets } = useQuery(trpc.publish.assets.queryOptions({ appId }));
  const groups = [...new Set((assets ?? []).map((a) => a.label))];
  return (
    <div className="flex w-full flex-col gap-6">
      <AppHeader
        appId={appId}
        tab="assets"
        tag={tag}
        sub={assets ? `${assets.length} images in the app folder` : 'Loading…'}
      />
      {assets && !assets.length && (
        <Panel>
          <Empty
            title="No images yet"
            body="App icons (android/…/res, ios/…/AppIcon.appiconset), assets/, the design exports (docs/06-design/screens) and store graphics show here once they exist."
          />
        </Panel>
      )}
      {groups.map((g) => (
        <Panel key={g}>
          <PanelHeader title={g} count={assets?.filter((a) => a.label === g).length} divider />
          <div className="grid grid-cols-2 gap-3 p-[18px] sm:grid-cols-4 xl:grid-cols-6">
            {assets
              ?.filter((a) => a.label === g)
              .map((a) => (
                <figure key={a.path} className="m-0 flex flex-col gap-1.5" data-testid="asset">
                  <div className="flex aspect-square items-center justify-center overflow-hidden rounded-lg border border-border bg-bg">
                    {a.data ? (
                      <img src={a.data} alt={a.path} className="max-h-full max-w-full object-contain" />
                    ) : (
                      <span className="text-xs text-ink-3">{bytes(a.bytes)}</span>
                    )}
                  </div>
                  <figcaption className="truncate font-mono text-2xs text-ink-3" title={a.path}>
                    {a.path}
                  </figcaption>
                </figure>
              ))}
          </div>
        </Panel>
      ))}
    </div>
  );
}
