import type { inferRouterOutputs } from '@trpc/server';
import type { AppRouter } from '../../../lib/trpc';

type Out = inferRouterOutputs<AppRouter>['backend'];
export type DbSchema = Out['schema'];
export type DbTable = DbSchema['tables'][number];
export type DbRelation = DbSchema['relations'][number];
export type DbUsage = Out['usage'][number];
export type BackendOverview = Out['overview'];
export type Tools = Out['tools'];
export type SupabaseLocal = Out['supabaseLocal'];
export type Remote = Out['supabase']['remote'];
export type Diff = Out['supabase']['diff'];
export type Job = NonNullable<Out['job']>;

export type WorkspaceView = 'code' | 'system' | 'database' | 'services' | 'keys';

/** The Services tab is named after the backend it shows. */
export function servicesLabel(backend: string | null | undefined): string {
  if (backend === 'supabase') return 'Supabase';
  if (backend === 'firebase') return 'Firebase';
  if (backend === 'node' || backend === 'laravel' || backend === 'python') return 'Docker';
  return 'Services';
}

export const DB_BACKENDS = ['supabase', 'node', 'laravel', 'python', 'firebase'];

export const fmtBytes = (n: number) =>
  n >= 1e9
    ? `${(n / 1e9).toFixed(2)} GB`
    : n >= 1e6
      ? `${(n / 1e6).toFixed(1)} MB`
      : n >= 1e3
        ? `${Math.round(n / 1e3)} KB`
        : `${n} B`;
export const fmtNum = (n: number) =>
  n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e4 ? `${Math.round(n / 1e3)}k` : n.toLocaleString();
