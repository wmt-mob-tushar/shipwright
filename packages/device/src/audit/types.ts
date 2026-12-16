// Copied from mobpilot @ 342bef1: packages/shared/src/index.ts (the build-audit types only).
// Do not edit here except imports; update by copying again from MobPilot.
export type AuditSeverity = 'blocker' | 'high' | 'medium' | 'low' | 'info';
export type AuditArea = 'google-play' | 'apple' | 'security' | 'privacy' | 'permissions' | 'quality';
export const AUDIT_SEVERITIES: AuditSeverity[] = ['blocker', 'high', 'medium', 'low', 'info'];
/** A link to the official policy / guideline / documentation page behind a finding. */
export interface PolicyRef { source: 'Google Play' | 'Android' | 'Apple'; name: string; url: string }

export interface AuditFinding {
  id: string;
  area: AuditArea;
  severity: AuditSeverity;
  title: string;
  detail: string;
  /** What in the build triggered it (permission, SDK, host, file…). */
  affects?: string[];
  recommendation: string;
  policy?: PolicyRef[];
  /** A question only the team can answer (asked before testing). */
  clarify?: string;
  /** Reviewer decision, kept across re-audits of the same finding id. */
  status?: 'open' | 'fix' | 'accepted' | 'not-applicable';
  note?: string;
}

export type PermissionStatus = 'ok' | 'review' | 'restricted' | 'unnecessary' | 'deprecated';
export interface AuditPermission {
  name: string;
  /** e.g. "Camera" */
  label: string;
  protection: 'normal' | 'dangerous' | 'signature' | 'special' | 'system' | 'unknown';
  purpose: string;
  status: PermissionStatus;
  note?: string;
  maxSdk?: number;
  /** From the connected device, when the build came from it. */
  granted?: boolean;
  policy?: PolicyRef;
}

export interface AuditEndpoint {
  host: string;
  schemes: string[];
  /** first-party (looks like the app's own backend), sdk (a known vendor), third-party, or local/dev. */
  kind: 'first-party' | 'sdk' | 'third-party' | 'non-production';
  owner?: string;
  urls: string[];
}

export interface AuditSecret {
  kind: string;
  /** Masked: first and last characters only. */
  value: string;
  file: string;
  severity: AuditSeverity;
  note: string;
}

export type SdkCategory = 'framework' | 'analytics' | 'attribution' | 'ads' | 'crash' | 'push' | 'payments' | 'auth' | 'session-replay'
  | 'networking' | 'database' | 'maps' | 'media' | 'chat' | 'security' | 'ml' | 'ota-updates' | 'other';
export interface AuditSdk { id: string; name: string; category: SdkCategory; collects?: string; note?: string }

export interface AuditComponent { type: 'activity' | 'service' | 'receiver' | 'provider'; name: string; permission?: string; launcher?: boolean }

export interface BuildAudit {
  id: string;
  projectId: string;
  createdAt: string;
  source: { kind: 'device' | 'file'; deviceId?: string; path?: string; files: string[] };
  app: {
    packageName: string;
    versionName?: string;
    versionCode?: number;
    minSdk?: number;
    targetSdk?: number;
    compileSdk?: number;
    framework: string;
    debuggable: boolean;
    testOnly: boolean;
    allowBackup: boolean;
    usesCleartextTraffic: boolean | null;
    networkSecurityConfig: { present: boolean; cleartextDomains: string[]; userCerts: boolean; pinning: boolean; baseCleartext: boolean | null };
    sizeBytes: number;
    abis: string[];
    nativeLibs: number;
    /** null when there is no 64-bit native code to check. */
    pageSize16k: boolean | null;
    signing: { v1: boolean; v2plus: boolean; debugCert: boolean };
  };
  permissions: AuditPermission[];
  endpoints: AuditEndpoint[];
  /** Relative API routes found in code (e.g. Retrofit paths). */
  apiPaths: string[];
  secrets: AuditSecret[];
  sdks: AuditSdk[];
  exported: AuditComponent[];
  findings: AuditFinding[];
  counts: Record<AuditSeverity, number> & { clarify: number };
  /** Rule-set date, so readers know how current the store rules are. */
  rulesAsOf: string;
}
