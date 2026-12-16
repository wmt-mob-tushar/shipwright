import { useQuery } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { Panel, PanelHeader, Pill } from '../../../components/ui';
import { useTRPC } from '../../../lib/trpc';
import { Mermaid } from '../../developer/Mermaid';
import { MarkdownView } from '../documents/markdown';

const SYSTEM_DOC = 'docs/04-architecture/system-design.md';

/** Outside services, recognised from the key names the app reads. */
const SERVICES: [RegExp, string][] = [
  [/^GEMINI|^GOOGLE_AI|^VERTEX/, 'Gemini API'],
  [/^OPENAI/, 'OpenAI API'],
  [/^ANTHROPIC|^CLAUDE/, 'Claude API'],
  [/^PLAY_|RTDN|ANDROID_PUBLISHER/, 'Google Play Billing'],
  [/^REVENUECAT/, 'RevenueCat'],
  [/^STRIPE/, 'Stripe'],
  [/^FIREBASE|^GOOGLE_SERVICES/, 'Firebase (Analytics, Crashlytics)'],
  [/^SENTRY/, 'Sentry'],
  [/^RESEND|^SENDGRID|^SMTP|^MAIL/, 'Email'],
  [/^TWILIO/, 'Twilio'],
  [/^MAPBOX|^GOOGLE_MAPS/, 'Maps'],
  [/^CLOUDINARY|^S3_|^R2_|^AWS_/, 'File storage'],
];

const BACKEND_PARTS: Record<string, { title: string; parts: string[] }> = {
  supabase: { title: 'Supabase', parts: ['Auth', 'Postgres + RLS', 'Edge Functions', 'Storage'] },
  firebase: { title: 'Firebase', parts: ['Auth', 'Firestore + rules', 'Cloud Functions', 'Storage'] },
  node: { title: 'Node.js API in Docker', parts: ['api container', 'Postgres container', 'migrations'] },
  laravel: { title: 'Laravel in Docker', parts: ['app container', 'MySQL/Postgres container', 'queue worker'] },
  python: { title: 'Python API in Docker', parts: ['api container', 'Postgres container', 'migrations'] },
};

const id = (s: string) => s.replace(/[^A-Za-z0-9]/g, '_');
const q = (s: string) => `"${s.replace(/"/g, "'")}"`;

/** A flowchart of the app as planned: the clients, the chosen backend's parts, and the outside services its keys name. */
export function systemDiagram(input: {
  mobile: string | null;
  backend: string | null;
  decided: boolean;
  admin: boolean;
  keys: string[];
}): string {
  const out = ['flowchart LR'];
  out.push(`  app[${q(`${input.mobile === 'react-native' ? 'React Native' : 'Flutter'} app`)}]`);
  if (input.admin) out.push(`  admin[${q('Admin panel (web)')}]`);
  const b = input.backend ? BACKEND_PARTS[input.backend] : null;
  if (!input.decided) {
    out.push(`  be{{${q('Backend: not chosen yet')}}}`);
    out.push('  app --> be');
    if (input.admin) out.push('  admin --> be');
  } else if (b) {
    out.push(`  subgraph be[${q(b.title)}]`);
    for (const p of b.parts) out.push(`    ${id(`be_${p}`)}[${q(p)}]`);
    out.push('  end');
    out.push('  app --> be');
    if (input.admin) out.push('  admin --> be');
  }
  const services = [...new Set(input.keys.flatMap((k) => SERVICES.filter(([re]) => re.test(k)).map(([, n]) => n)))];
  for (const s of services) {
    out.push(`  ${id(`svc_${s}`)}([${q(s)}])`);
    // With a backend the server calls the service (keys stay off the phone); without one the app calls it.
    out.push(`  ${input.decided && b ? 'be' : 'app'} --> ${id(`svc_${s}`)}`);
  }
  return out.join('\n');
}

/** Workspace › System: the architecture as chosen (generated) and the architect's system design document. */
export function System({ appId, admin }: { appId: string; admin: boolean }) {
  const trpc = useTRPC();
  const ready = useQuery(trpc.readiness.state.queryOptions({ appId }));
  const stack = useQuery(trpc.backend.overview.queryOptions({ appId }));
  const doc = useQuery(trpc.docs.read.queryOptions({ appId, path: SYSTEM_DOC }));
  if (!ready.data || !stack.data)
    return (
      <Panel>
        <div className="flex h-[300px] items-center justify-center gap-2 text-sm text-ink-3">
          <Loader2 size={14} className="animate-spin" /> Reading the architecture…
        </div>
      </Panel>
    );
  const backendQ = ready.data.decisions.find((d) => d.id === 'backend');
  const decided = !backendQ || !!backendQ.answer;
  const backend = stack.data.backend;
  const label = !decided
    ? 'Backend not chosen yet'
    : backend
      ? (BACKEND_PARTS[backend]?.title ?? backend)
      : 'No backend';
  return (
    <div className="flex flex-col gap-4" data-testid="ws-system">
      <Panel className="shrink-0">
        <PanelHeader
          divider
          title="System architecture"
          sub="Generated from the chosen stack and the keys the app reads"
          actions={
            <Pill tone={decided ? 'qa' : 'research'} dot>
              {label}
            </Pill>
          }
        />
        <div className="overflow-auto p-4">
          <Mermaid
            code={systemDiagram({
              mobile: null,
              backend,
              decided,
              admin,
              keys: ready.data.keys.map((k) => k.name),
            })}
          />
        </div>
        {!decided && (
          <div className="border-t border-border px-4 py-2.5 text-xs text-ink-2">
            Answer the backend question (Pipeline or Keys and secrets) and this diagram, the Database tab and the
            backend's own tab follow your choice.
          </div>
        )}
      </Panel>
      <Panel className="shrink-0">
        <PanelHeader divider title="System design" sub={SYSTEM_DOC} />
        <div className="p-5">
          {doc.data?.text ? (
            <MarkdownView
              body={doc.data.text.replace(/^---\n[\s\S]*?\n---\n/, '')}
              resolve={() => null}
              onOpen={() => {}}
              fence={(lang, text) => (lang === 'mermaid' ? <Mermaid code={text} /> : null)}
            />
          ) : (
            <span className="text-sm text-ink-3">The architect writes this in Plan (P3).</span>
          )}
        </div>
      </Panel>
    </div>
  );
}
