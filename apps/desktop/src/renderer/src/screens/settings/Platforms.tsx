import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Apple, Smartphone } from 'lucide-react';
import { toast } from 'sonner';
import { Panel, PanelHeader, Switch, Tag } from '../../components/ui';
import { cx } from '../../lib/format';
import { useTRPC } from '../../lib/trpc';

/**
 * Settings › Source control › Platforms: what new apps target by default (New app, Ask Rivet's create_app). Without a
 * Mac, iOS is off and disabled: it builds later through CI/CD (Fastlane on a macOS runner, Releases › CI/CD).
 */
export function PlatformsCard() {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const { data } = useQuery(trpc.platforms.default.queryOptions());
  const save = useMutation(
    trpc.platforms.setDefault.mutationOptions({
      onSuccess: () => {
        toast.success('Saved');
        void qc.invalidateQueries({ queryKey: trpc.platforms.pathKey() });
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const v = data?.value ?? { android: true, ios: false };
  const rows = [
    {
      key: 'android' as const,
      label: 'Android',
      icon: Smartphone,
      hint: 'Built, run and tested on this machine; Fastlane and GitHub Actions build it in CI.',
      on: v.android,
      off: false,
    },
    {
      key: 'ios' as const,
      label: 'iOS',
      icon: Apple,
      hint: data?.mac
        ? 'Built on this Mac; the iOS workflow can also run in CI.'
        : (data?.note ?? 'iOS needs a Mac — builds later through CI/CD (Fastlane on a macOS runner)'),
      on: v.ios,
      off: !data?.mac,
    },
  ];
  return (
    <Panel>
      <PanelHeader
        title="Platforms"
        sub="What new apps target by default (New app and Ask Rivet). Existing apps keep theirs."
        actions={!data?.mac && <Tag tone="research">No Mac on this machine</Tag>}
        divider
      />
      <div className="flex flex-col gap-4 px-[18px] py-4" data-testid="platform-default">
        {rows.map((r) => (
          <div key={r.key} className={cx('flex items-start gap-3', r.off && 'opacity-60')}>
            <r.icon size={16} className="mt-0.5 shrink-0 text-ink-2" />
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="text-sm font-medium text-ink">{r.label}</span>
              <span className="text-xs text-ink-3" data-testid={`platform-default-${r.key}-hint`}>
                {r.hint}
              </span>
            </div>
            <Switch
              checked={r.on}
              label={`${r.label} by default`}
              onChange={(next) => !r.off && !save.isPending && save.mutate({ [r.key]: next })}
            />
          </div>
        ))}
      </div>
    </Panel>
  );
}
