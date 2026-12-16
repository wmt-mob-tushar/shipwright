// Copied from mobpilot @ 342bef1: packages/build-audit/src/report.ts
// Do not edit here except imports; update by copying again from MobPilot.
import type { AuditFinding, BuildAudit } from './types';

const SEV = { blocker: '⛔ Blocker', high: '🔴 High', medium: '🟠 Medium', low: '🟡 Low', info: 'ℹ️ Info' } as const;
const AREA = { 'google-play': 'Google Play', apple: 'Apple App Store', security: 'Security', privacy: 'Privacy', permissions: 'Permissions', quality: 'Quality' } as const;
const esc = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');

function finding(f: AuditFinding): string {
  const lines = [`### ${SEV[f.severity]} · ${AREA[f.area]} — ${f.title}`, '', f.detail, ''];
  if (f.affects?.length) lines.push(`**Affects:** ${f.affects.map((a) => `\`${a}\``).join(', ')}`, '');
  lines.push(`**Recommendation:** ${f.recommendation}`, '');
  if (f.clarify) lines.push(`**Needs clarification:** ${f.clarify}`, '');
  if (f.status && f.status !== 'open') lines.push(`**Decision:** ${f.status}${f.note ? ` — ${f.note}` : ''}`, '');
  if (f.policy?.length) lines.push(...f.policy.map((p) => `- ${p.source}: [${p.name}](${p.url})`), '');
  return lines.join('\n');
}

/** A shareable Markdown report of a build audit. */
export function auditMarkdown(a: BuildAudit): string {
  const app = a.app;
  const c = a.counts;
  const out = [
    `# Build audit — ${app.packageName} ${app.versionName ?? ''}${app.versionCode ? ` (${app.versionCode})` : ''}`,
    '',
    `Audited ${new Date(a.createdAt).toLocaleString('en')} from ${a.source.kind === 'device' ? `device ${a.source.deviceId}` : a.source.path ?? 'file'} · store rules as of ${a.rulesAsOf}`,
    '',
    `**${c.blocker} blockers · ${c.high} high · ${c.medium} medium · ${c.low} low · ${c.info} info · ${c.clarify} questions**`,
    '',
    '## Build',
    '',
    '| | |', '|---|---|',
    `| Framework | ${app.framework} |`,
    `| min / target / compile SDK | ${app.minSdk ?? '?'} / ${app.targetSdk ?? '?'} / ${app.compileSdk ?? '?'} |`,
    `| Debuggable / testOnly | ${app.debuggable ? 'yes' : 'no'} / ${app.testOnly ? 'yes' : 'no'} |`,
    `| Signing | ${[app.signing.v1 && 'v1', app.signing.v2plus && 'v2+'].filter(Boolean).join(', ') || 'unsigned'}${app.signing.debugCert ? ' (debug certificate)' : ''} |`,
    `| Native ABIs | ${app.abis.join(', ') || 'none'} · 16 KB pages: ${app.pageSize16k === null ? 'n/a' : app.pageSize16k ? 'ok' : 'NOT compatible'} |`,
    `| Size | ${(app.sizeBytes / 1048576).toFixed(1)} MB in ${a.source.files.length} APK${a.source.files.length === 1 ? '' : 's'} |`,
    '',
    '## Findings',
    '',
    ...a.findings.map(finding),
    '## Permissions',
    '',
    '| Permission | Type | Status | Note |', '|---|---|---|---|',
    ...a.permissions.map((p) => `| ${esc(p.label)} \`${p.name}\` | ${p.protection} | ${p.status}${p.granted !== undefined ? (p.granted ? ' · granted' : ' · not granted') : ''} | ${esc(p.note ?? p.purpose)} |`),
    '',
    '## SDKs & packages',
    '',
    '| SDK | Category | Data it typically collects |', '|---|---|---|',
    ...a.sdks.map((s) => `| ${esc(s.name)} | ${s.category} | ${esc(s.collects ?? s.note ?? '')} |`),
    '',
    '## APIs & endpoints',
    '',
    '| Host | Kind | Schemes | Example |', '|---|---|---|---|',
    ...a.endpoints.map((e) => `| ${e.host} | ${e.kind}${e.owner ? ` (${e.owner})` : ''} | ${e.schemes.join(', ')} | ${esc(e.urls[0] ?? '')} |`),
    '',
    ...(a.apiPaths.length ? ['### API routes in code', '', ...a.apiPaths.map((p) => `- \`${p}\``), ''] : []),
    '## Credentials found',
    '',
    ...(a.secrets.length ? ['| Kind | Value (masked) | File |', '|---|---|---|', ...a.secrets.map((s) => `| ${s.kind} | \`${s.value}\` | ${s.file} |`)] : ['None detected.']),
    '',
    '---',
    'Static analysis of the build. Store policies change: re-check the linked pages before submission.',
  ];
  return out.join('\n');
}

/** Compact plain-text brief for the agent (kept small for its context window). */
export function auditBrief(a: BuildAudit): string {
  const app = a.app;
  const c = a.counts;
  const lines = [
    `Build audit ${a.id} — ${app.packageName} ${app.versionName ?? ''} (${app.versionCode ?? '?'}) · ${app.framework} · min/target SDK ${app.minSdk ?? '?'}/${app.targetSdk ?? '?'}${app.debuggable ? ' · DEBUGGABLE' : ''}${app.signing.debugCert ? ' · debug-signed' : ''}`,
    `Audited ${a.createdAt} · rules as of ${a.rulesAsOf} · ${c.blocker} blocker, ${c.high} high, ${c.medium} medium, ${c.low} low, ${c.info} info · ${c.clarify} need clarification`,
    '',
    'FINDINGS (id · severity · title · affects · question):',
    ...a.findings.map((f) => `- [${f.id}] ${f.severity.toUpperCase()} ${f.title}${f.affects?.length ? ` — ${f.affects.slice(0, 6).join(', ')}${f.affects.length > 6 ? '…' : ''}` : ''}${f.clarify ? `\n    ASK: ${f.clarify}` : ''}${f.status && f.status !== 'open' ? `\n    DECIDED: ${f.status}${f.note ? ` (${f.note})` : ''}` : ''}`),
    '',
    `PERMISSIONS: ${a.permissions.filter((p) => p.status !== 'ok').map((p) => `${p.label} [${p.status}${p.granted === false ? ', not granted' : ''}]`).join('; ') || 'nothing notable'}`,
    `SDKS: ${a.sdks.map((s) => s.name).join(', ') || 'none detected'}`,
    `BACKEND HOSTS: ${a.endpoints.filter((e) => e.kind === 'first-party').map((e) => e.host).slice(0, 25).join(', ') || 'none recognised'}`,
    `NON-PRODUCTION HOSTS: ${a.endpoints.filter((e) => e.kind === 'non-production').map((e) => e.host).slice(0, 15).join(', ') || 'none'}`,
    `API ROUTES: ${a.apiPaths.slice(0, 30).join(' ') || 'none found'}`,
  ];
  return lines.join('\n');
}
