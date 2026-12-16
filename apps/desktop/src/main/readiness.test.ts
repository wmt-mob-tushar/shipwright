import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  appSecretName,
  choicesOf,
  encodeFile,
  inferModules,
  isAppSecretName,
  isReleaseKey,
  keysMissing,
  looksLikeFile,
  READINESS_JSON,
  readinessProblems,
  readinessState,
  readReadiness,
  syncSameAs,
  writeEnvFiles,
} from './readiness';
import { setIntakeBackend } from './readinessapi';

const app = () => {
  const dir = mkdtempSync(join(tmpdir(), 'ready-'));
  mkdirSync(join(dir, 'docs/11-technical/keys'), { recursive: true });
  writeFileSync(
    join(dir, READINESS_JSON),
    JSON.stringify({
      decisions: [
        {
          id: 'backend',
          question: 'Backend?',
          options: [
            { id: 'supabase', label: 'Supabase' },
            { id: 'node', label: 'Node' },
          ],
          recommended: 'supabase',
        },
      ],
      keys: [
        { name: 'SUPABASE_URL', target: 'client', secret: false },
        { name: 'GEMINI_API_KEY', target: 'server', envs: ['production'] },
        { name: 'bad name' },
      ],
      accounts: [{ name: 'Play Console' }],
    }),
  );
  return dir;
};

describe('before Build: decisions and keys', () => {
  it('merges the keys developers declare per module, and drops malformed entries', () => {
    const dir = app();
    writeFileSync(
      join(dir, 'docs/11-technical/keys/credits.json'),
      JSON.stringify({ keys: [{ name: 'PLAY_SA_JSON', holds: 'Service account' }] }),
    );
    const r = readReadiness(dir);
    expect(r?.keys.map((k) => k.name)).toEqual(['SUPABASE_URL', 'GEMINI_API_KEY', 'PLAY_SA_JSON']);
    expect(r?.keys[2]).toMatchObject({ module: 'credits', target: 'server', secret: true });
    expect(readinessProblems(dir)).toEqual([]);
    expect(readinessProblems(mkdtempSync(join(tmpdir(), 'none-')))[0]).toMatch(/missing/);
  });

  it('Build waits for the questions only; a key is asked when needed, and only with the answers it belongs to', () => {
    const dir = app();
    const settings: Record<string, unknown> = {};
    const setting = <T>(k: string, f: T) => (k in settings ? (settings[k] as T) : f);
    const stored = new Set<string>();
    const st = () => readinessState('app_x1', dir, setting, { has: (n) => stored.has(n) });
    // SUPABASE_URL belongs to a Supabase backend: not asked while the backend is open.
    expect(st().missing).toEqual({ decisions: 1, keys: 0 });
    expect(st().keys[0]?.inactiveWhy).toMatch(/Asked once "Backend\?" is answered/);
    expect(st().ready).toBe(false);
    settings['app.app_x1.decisions'] = { backend: 'node' };
    expect(st().ready).toBe(true);
    expect(st().keys[0]).toMatchObject({ active: false, inactiveWhy: 'Not used: you chose Node for "Backend?"' });
    settings['app.app_x1.decisions'] = { backend: 'supabase' };
    expect(keysMissing(st(), '*').map((k) => k.name)).toEqual(['SUPABASE_URL']); // GEMINI is production-only
    stored.add(appSecretName('app_x1', 'development', 'SUPABASE_URL'));
    expect(keysMissing(st(), '*')).toEqual([]);
    stored.clear();
    settings['app.app_x1.keys.skip'] = { SUPABASE_URL: true };
    expect(keysMissing(st(), '*')).toEqual([]);
  });

  it('keeps each app key under its own name and writes env files that git ignores', () => {
    const dir = app();
    const name = appSecretName('app_x1', 'development', 'SUPABASE_URL');
    expect(name).toBe('APP_X1__DEV__SUPABASE_URL');
    expect(isAppSecretName(name)).toBe(true);
    expect(isAppSecretName('CONTEXT7_API_KEY')).toBe(false);
    const vals: Record<string, string> = {
      [name]: 'https://x.supabase.co',
      [appSecretName('app_x1', 'production', 'GEMINI_API_KEY')]: 'a b"c',
    };
    const keys = readReadiness(dir)?.keys ?? [];
    writeEnvFiles('app_x1', dir, keys, { has: (n) => n in vals, read: (n) => vals[n] ?? null });
    expect(readFileSync(join(dir, '.env.example'), 'utf8')).toContain('GEMINI_API_KEY=\n');
    expect(readFileSync(join(dir, '.env.example'), 'utf8')).not.toContain('supabase.co');
    expect(readFileSync(join(dir, '.env.development'), 'utf8')).toBe('SUPABASE_URL=https://x.supabase.co\n');
    expect(readFileSync(join(dir, '.env.production'), 'utf8')).toBe('SUPABASE_URL=\nGEMINI_API_KEY="a b\\"c"\n');
    expect(statSync(join(dir, '.env.production')).mode & 0o077).toBe(0);
    expect(readFileSync(join(dir, '.gitignore'), 'utf8')).toContain('.env.production');
  });

  it("writes the owner's backend choice into the intake", () => {
    const dir = app();
    writeFileSync(join(dir, 'docs/00-intake.md'), '---\nmobile: flutter\nbackend: none\n---\n# Intake\n');
    setIntakeBackend(dir, 'node');
    expect(readFileSync(join(dir, 'docs/00-intake.md'), 'utf8')).toBe(
      '---\nmobile: flutter\nbackend: node\n---\n# Intake\n',
    );
  });

  it('tags decisions and keys with the modules they affect; payment words go to the payment module', () => {
    const mods = [
      { id: 'app-shell', title: 'App shell' },
      { id: 'credits', title: 'Credits and purchases' },
      { id: 'redesign', title: 'Redesign' },
    ];
    expect(inferModules('How does play-rtdn verify the subscription?', mods)).toEqual(['credits']);
    expect(inferModules('Which image model does redesign call?', mods)).toEqual(['redesign']);
    expect(inferModules('Who gets alerts?', mods)).toEqual([]);
    const dir = app();
    mkdirSync(join(dir, 'docs/05-modules'), { recursive: true });
    writeFileSync(join(dir, 'docs/05-modules/credits.md'), '# Credits and purchases\n');
    writeFileSync(join(dir, 'docs/05-modules/app-shell.md'), '# App shell\n');
    writeFileSync(
      join(dir, READINESS_JSON),
      JSON.stringify({
        decisions: [
          {
            id: 'backend',
            question: 'Backend?',
            options: [
              { id: 'a', label: 'A' },
              { id: 'b', label: 'B' },
            ],
          },
          {
            id: 'pricing',
            question: 'Confirm the Play product prices',
            required: false,
            options: [
              { id: 'a', label: 'A' },
              { id: 'b', label: 'B' },
            ],
          },
          {
            id: 'shell',
            question: 'Theme?',
            modules: ['app-shell', 'ghost'],
            options: [
              { id: 'a', label: 'A' },
              { id: 'b', label: 'B' },
            ],
          },
        ],
        keys: [{ name: 'PLAY_SERVICE_ACCOUNT_JSON', holds: 'Service account for purchase checks' }],
      }),
    );
    const r = readReadiness(dir);
    expect(r?.decisions.map((d) => d.modules)).toEqual([[], ['credits'], ['app-shell']]);
    expect(r?.keys[0]).toMatchObject({ modules: ['credits'], file: { dest: null } });
    expect(looksLikeFile({ name: 'ANDROID_KEYSTORE_PASSWORD', holds: 'Password of the upload keystore' })).toBe(false);
    expect(looksLikeFile({ name: 'ANDROID_KEYSTORE_BASE64', holds: 'The keystore in base64' })).toBe(false);
    expect(looksLikeFile({ name: 'UPLOAD_KEYSTORE', holds: 'The upload keystore (.jks)' })).toBe(true);
    expect(looksLikeFile({ name: 'GOOGLE_SERVICES_JSON_DEVELOPMENT', holds: 'google-services.json for dev' })).toBe(
      true,
    );
    // An optional decision doesn't hold Build.
    const st = readinessState(
      'app_x1',
      dir,
      <T>(k: string, f: T) => (k === 'app.app_x1.decisions' ? ({ backend: 'a', shell: 'b' } as T) : f),
      {
        has: () => true,
      },
    );
    // The optional question still counts: every question is answered before any module is built.
    expect(st.missing.decisions).toBe(1);
    expect(st.modules.map((m) => m.id)).toEqual(['app-shell', 'credits']);
  });

  it('writes a picked file where the app expects it, gitignored, and puts its path in the env file', () => {
    const dir = app();
    const keys = [
      {
        name: 'GOOGLE_SERVICES_JSON',
        holds: '',
        target: 'client' as const,
        envs: ['development' as const, 'production' as const],
        secret: true,
        required: true,
        how: '',
        url: null,
        module: null,
        modules: [],
        when: null,
        stage: 'build' as const,
        file: { dest: 'android/app/src/{env}/google-services.json', accept: '.json' },
        options: [],
        recommended: null,
        sameAs: null,
      },
      {
        name: 'PLAY_SA_JSON',
        holds: '',
        target: 'server' as const,
        envs: ['development' as const],
        secret: true,
        required: true,
        how: '',
        url: null,
        module: null,
        modules: [],
        when: null,
        stage: 'build' as const,
        file: { dest: '../outside.json', accept: '' },
        options: [],
        recommended: null,
        sameAs: null,
      },
    ];
    const json = Buffer.from('{"project_info":{}}').toString('base64');
    const vals: Record<string, string> = {
      [appSecretName('app_x1', 'development', 'GOOGLE_SERVICES_JSON')]: encodeFile('google-services.json', json),
      [appSecretName('app_x1', 'production', 'GOOGLE_SERVICES_JSON')]: encodeFile('google-services.json', json),
      [appSecretName('app_x1', 'development', 'PLAY_SA_JSON')]: encodeFile('sa.json', json),
    };
    const written = writeEnvFiles('app_x1', dir, keys, { has: (n) => n in vals, read: (n) => vals[n] ?? null });
    expect(readFileSync(join(dir, 'android/app/src/development/google-services.json'), 'utf8')).toBe(
      '{"project_info":{}}',
    );
    expect(written).toContain('android/app/src/production/google-services.json');
    expect(readFileSync(join(dir, '.env.development'), 'utf8')).toContain(
      'GOOGLE_SERVICES_JSON=android/app/src/development/google-services.json',
    );
    // A destination outside the app folder is refused: the value goes in base64 instead.
    expect(readFileSync(join(dir, '.env.development'), 'utf8')).toContain(`PLAY_SA_JSON=${json}`);
    expect(readFileSync(join(dir, '.gitignore'), 'utf8')).toContain('android/app/src/production/google-services.json');
  });

  it("treats any Supabase key (the admin panel's NEXT_PUBLIC_ copy too) as Supabase-only", () => {
    const dir = app();
    writeFileSync(
      join(dir, READINESS_JSON),
      JSON.stringify({
        decisions: [
          {
            id: 'backend',
            question: 'Backend?',
            options: [
              { id: 'supabase', label: 'Supabase' },
              { id: 'node', label: 'Node' },
            ],
          },
        ],
        keys: [{ name: 'NEXT_PUBLIC_SUPABASE_URL' }, { name: 'GEMINI_API_KEY' }],
      }),
    );
    expect(readReadiness(dir)?.keys.map((k) => k.when)).toEqual([{ backend: ['supabase'] }, null]);
  });

  it('asks store and signing keys at Release, never for development', () => {
    expect(isReleaseKey({ name: 'GOOGLE_PLAY_SERVICE_ACCOUNT_JSON' })).toBe(true);
    expect(isReleaseKey({ name: 'PLAY_PACKAGE_NAME' })).toBe(true);
    expect(isReleaseKey({ name: 'ANDROID_KEYSTORE_PASSWORD' })).toBe(true);
    expect(isReleaseKey({ name: 'ASC_KEY_ID' })).toBe(true);
    expect(isReleaseKey({ name: 'SERVICE_JSON', holds: 'Key for the Google Play Developer API' })).toBe(true);
    expect(isReleaseKey({ name: 'GEMINI_API_KEY' })).toBe(false);
    expect(isReleaseKey({ name: 'SUPABASE_URL' })).toBe(false);
    const dir = app();
    writeFileSync(
      join(dir, READINESS_JSON),
      JSON.stringify({
        decisions: [
          {
            id: 'backend',
            question: 'Backend?',
            options: [
              { id: 'supabase', label: 'S' },
              { id: 'none', label: 'N' },
            ],
          },
        ],
        keys: [
          { name: 'GOOGLE_PLAY_SERVICE_ACCOUNT_JSON', modules: ['credits'] },
          { name: 'GEMINI_API_KEY', modules: ['credits'] },
        ],
      }),
    );
    const stored = new Set<string>();
    const st = () =>
      readinessState(
        'app_x1',
        dir,
        <T>(k: string, f: T) => (k === 'app.app_x1.decisions' ? ({ backend: 'none' } as T) : f),
        {
          has: (n) => stored.has(n),
        },
      );
    expect(keysMissing(st(), 'credits').map((k) => k.name)).toEqual(['GEMINI_API_KEY']);
    expect(keysMissing(st(), '*').map((k) => k.name)).toEqual(['GEMINI_API_KEY']);
    // At Release it wants the production value.
    expect(keysMissing(st(), 'release').map((k) => k.name)).toEqual(['GOOGLE_PLAY_SERVICE_ACCOUNT_JSON']);
    stored.add(appSecretName('app_x1', 'development', 'GOOGLE_PLAY_SERVICE_ACCOUNT_JSON'));
    expect(keysMissing(st(), 'release')).toHaveLength(1);
    stored.add(appSecretName('app_x1', 'production', 'GOOGLE_PLAY_SERVICE_ACCOUNT_JSON'));
    expect(keysMissing(st(), 'release')).toEqual([]);
  });
});

describe('key choices', () => {
  const base = {
    target: 'server' as const,
    envs: ['development' as const, 'production' as const],
    secret: false,
    required: true,
    how: '',
    url: null,
    module: null,
    modules: [],
    when: null,
    stage: null,
    file: null,
    options: [],
    recommended: null,
    sameAs: null,
  };
  it('reads options and the recommended value per environment from the key text', () => {
    expect(
      choicesOf({
        ...base,
        name: 'AI_PROVIDER',
        holds:
          'Which image provider the redesign Edge Function uses: fake (no model call; development and staging only) or gemini. Production must be gemini.',
      }),
    ).toEqual({
      options: ['fake', 'gemini'],
      recommended: { development: 'fake', production: 'gemini' },
      sameAs: null,
    });
  });
  it('gives a flag true/false, copies a same-as key, and never offers options for a secret', () => {
    expect(choicesOf({ ...base, name: 'ANALYTICS_ENABLED', holds: 'Turns analytics on' }).options).toEqual([
      'true',
      'false',
    ]);
    expect(
      choicesOf({
        ...base,
        name: 'NEXT_PUBLIC_SUPABASE_URL',
        holds: 'URL',
        how: 'Same value as SUPABASE_URL for the project.',
      }).sameAs,
    ).toBe('SUPABASE_URL');
    expect(choicesOf({ ...base, secret: true, name: 'USE_TOKEN', holds: 'a or b: x or y' }).options).toEqual([]);
  });
});

describe('same-as keys', () => {
  it('copies a key from the one it equals, per environment, and follows later changes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ready-'));
    mkdirSync(join(dir, 'docs/11-technical'), { recursive: true });
    const key = (name: string, how = '') => ({ name, holds: name, target: 'client', secret: false, how });
    writeFileSync(
      join(dir, 'docs/11-technical/readiness.json'),
      JSON.stringify({
        decisions: [],
        keys: [key('SUPABASE_URL'), key('NEXT_PUBLIC_SUPABASE_URL', 'Same value as SUPABASE_URL for the project.')],
      }),
    );
    const vals: Record<string, string> = { [appSecretName('app_s', 'development', 'SUPABASE_URL')]: 'https://a.co' };
    const access = {
      has: (n: string) => n in vals,
      read: (n: string) => vals[n] ?? null,
      set: (n: string, v: string) => (vals[n] = v),
    };
    expect(syncSameAs('app_s', dir, access)).toEqual(['NEXT_PUBLIC_SUPABASE_URL (development)']);
    expect(vals[appSecretName('app_s', 'development', 'NEXT_PUBLIC_SUPABASE_URL')]).toBe('https://a.co');
    expect(syncSameAs('app_s', dir, access)).toEqual([]);
    vals[appSecretName('app_s', 'development', 'SUPABASE_URL')] = 'https://b.co';
    syncSameAs('app_s', dir, access);
    expect(vals[appSecretName('app_s', 'development', 'NEXT_PUBLIC_SUPABASE_URL')]).toBe('https://b.co');
  });
});
