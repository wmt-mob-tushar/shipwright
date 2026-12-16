import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { chatgptPlan, identityKey, identityOf, identityText, parseChatgptWorkspaces, planName } from './identity';

describe('login identity', () => {
  it('reads the Claude account from <config>/.claude.json', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cl-'));
    writeFileSync(
      join(dir, '.claude.json'),
      JSON.stringify({
        oauthAccount: {
          emailAddress: 'a@example.com',
          displayName: 'A',
          userRateLimitTier: 'default_claude_max_20x',
          organizationName: 'Team',
          organizationUuid: 'org-1',
        },
      }),
    );
    expect(identityOf('claude_login', dir)).toEqual({
      email: 'a@example.com',
      name: 'A',
      plan: 'max 20x',
      org: 'Team',
      orgId: 'org-1',
    });
  });

  it('reads the ChatGPT account from the Codex id_token', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cx-'));
    mkdirSync(dir, { recursive: true });
    const claims = {
      email: 'b@example.com',
      name: 'B',
      'https://api.openai.com/auth': { chatgpt_plan_type: 'plus', organizations: [] },
    };
    const jwt = `x.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.y`;
    writeFileSync(join(dir, 'auth.json'), JSON.stringify({ tokens: { id_token: jwt } }));
    expect(identityOf('codex_login', dir)).toEqual({
      email: 'b@example.com',
      name: 'B',
      plan: 'Plus',
      org: null,
      orgId: null,
    });
  });

  it('tells two workspaces of one email apart (ChatGPT Pro and Business), so both can be added', () => {
    const login = (plan: string, workspace: string, email = 'b@example.com') => {
      const dir = mkdtempSync(join(tmpdir(), 'cx-'));
      const claims = {
        email,
        'https://api.openai.com/auth': { chatgpt_plan_type: plan, chatgpt_account_id: workspace, organizations: [] },
      };
      const jwt = `x.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.y`;
      writeFileSync(join(dir, 'auth.json'), JSON.stringify({ tokens: { id_token: jwt } }));
      return identityOf('codex_login', dir);
    };
    const pro = login('pro', 'ws-personal');
    const business = login('business', 'ws-team');
    expect(identityKey(pro)).not.toBe(identityKey(business));
    // The same workspace signed in twice (any letter case) is one account.
    expect(identityKey(login('pro', 'ws-personal', 'B@Example.com'))).toBe(identityKey(pro));
    // OpenAI still says "team" for ChatGPT Business: it shows, and names the login, as Business.
    expect(identityText(login('team', 'ws-team'))).toBe('b@example.com (Business)');
    expect(planName('codex_login', login('team', 'ws-team'))).toBe('ChatGPT Business');
    expect(planName('codex_login', pro)).toBe('ChatGPT Pro');
  });

  it('returns null when the CLI has no account file', () => {
    expect(identityOf('claude_login', mkdtempSync(join(tmpdir(), 'none-')))).toBeNull();
  });

  it('names ChatGPT plans the way people know them', () => {
    expect(['free', 'plus', 'pro', 'team', 'business', 'enterprise', 'edu'].map(chatgptPlan)).toEqual([
      'Free',
      'Plus',
      'Pro',
      'Business',
      'Business',
      'Enterprise',
      'Edu',
    ]);
    expect(chatgptPlan(null)).toBeNull();
  });

  it("lists an email's ChatGPT workspaces once each, Business first, Personal named as such", () => {
    const body = {
      accounts: {
        'ws-per': { account: { account_id: 'ws-per', plan_type: 'plus', structure: 'personal', name: null } },
        'ws-biz': { account: { account_id: 'ws-biz', plan_type: 'team', structure: 'workspace', name: 'Webmobtech' } },
        default: { account: { account_id: 'ws-per', plan_type: 'plus', structure: 'personal' } },
      },
    };
    expect(parseChatgptWorkspaces(body)).toEqual([
      { id: 'ws-biz', name: 'Webmobtech', plan: 'Business', personal: false },
      { id: 'ws-per', name: 'Personal', plan: 'Plus', personal: true },
    ]);
    expect(parseChatgptWorkspaces(null)).toEqual([]);
  });
});
