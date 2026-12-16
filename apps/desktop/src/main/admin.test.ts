import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_STACK } from '@shipwright/library';
import { describe, expect, it } from 'vitest';
import {
  ADMIN_MD,
  ANALYTICS_MD,
  adminContract,
  adminDecisionOf,
  aggregateAdmin,
  aggregateAnalytics,
  decideAdmin,
  intakeAdminAnswer,
  parseConfigItem,
  parseContractExtras,
  parseEventItem,
  writeAdminPlan,
} from './admin';
import { readModules } from './modules';

const LISTINGS = `---
id: listings
status: todo
owner: mobile-dev
depends: [auth]
admin:
  entities: [listings, listing_photos]
  moderation: [listings]
  config:
    - max_photos: int = 5 # Photos per listing
    - new_checkout: flag
    - fee_rate: number = 0.05 — Marketplace fee
analytics:
  events:
    - listing_created: listing_id, price
    - listing_viewed(listing_id)
  funnel: [app_open, listing_viewed, listing_created]
---
# Listings

Sellers post items.
`;
const ORDERS = `---
id: orders
depends: [listings]
---
# Orders

## Admin

- entities: orders
- actions: refunds, push notifications
- flags: express_shipping
- config: max_photos: string = five

## Analytics

- events: order_placed: order_id, total
`;

describe('admin decision rule', () => {
  it('lets an explicit intake answer win', () => {
    expect(decideAdmin({ answer: 'yes', text: 'a todo list' })).toMatchObject({ needed: true, source: 'intake' });
    expect(decideAdmin({ answer: 'no', text: 'a marketplace for bikes with payments' })).toMatchObject({
      needed: false,
      source: 'intake',
    });
  });

  it('says yes for marketplaces, user content, households and payments', () => {
    expect(decideAdmin({ answer: 'auto', text: 'A marketplace where neighbours sell bikes' }).reasons).toContain(
      'marketplace',
    );
    expect(decideAdmin({ answer: 'auto', text: 'Users share recipes and comment on them' }).reasons).toContain(
      'user content',
    );
    expect(decideAdmin({ answer: 'auto', text: 'Split chores across a household' }).reasons).toContain('multi-user');
    expect(decideAdmin({ answer: 'auto', text: 'Monthly subscriptions with a paywall' }).reasons).toContain('payments');
  });

  it('says no for a single-person utility, unless a module declares admin needs or the PM asks', () => {
    expect(decideAdmin({ answer: 'auto', text: 'A private step counter with daily goals' })).toEqual({
      needed: false,
      reasons: [],
      source: 'none',
    });
    expect(decideAdmin({ answer: 'auto', text: 'A private step counter', declaredBy: ['goals'] })).toMatchObject({
      needed: true,
      source: 'contracts',
    });
    expect(decideAdmin({ answer: 'auto', text: 'A step counter', pm: 'yes' }).needed).toBe(true);
    expect(decideAdmin({ answer: 'auto', text: 'Monthly subscriptions', pm: 'no' }).needed).toBe(false);
  });

  it('reads admin_panel from front matter, auto when absent', () => {
    expect(intakeAdminAnswer('---\nstatus: approved\nadmin_panel: yes\n---\n# x')).toBe('yes');
    expect(intakeAdminAnswer('---\nadmin_panel: no\n---')).toBe('no');
    expect(intakeAdminAnswer('# no front matter')).toBe('auto');
  });
});

describe('contract admin: and analytics: parsing', () => {
  it('reads the front matter block', () => {
    const x = parseContractExtras(LISTINGS, 'listings');
    expect(x.admin.entities).toEqual(['listings', 'listing_photos']);
    expect(x.admin.moderation).toEqual(['listings']);
    expect(x.admin.config.map((c) => [c.key, c.type, c.default, c.flag])).toEqual([
      ['max_photos', 'int', 5, false],
      ['new_checkout', 'bool', false, true],
      ['fee_rate', 'number', 0.05, false],
    ]);
    expect(x.admin.config[0]!.description).toBe('Photos per listing');
    expect(x.admin.config[2]!.description).toBe('Marketplace fee');
    expect(x.events).toEqual([
      { name: 'listing_created', properties: ['listing_id', 'price'], module: 'listings' },
      { name: 'listing_viewed', properties: ['listing_id'], module: 'listings' },
    ]);
    expect(x.funnels).toEqual([{ module: 'listings', steps: ['app_open', 'listing_viewed', 'listing_created'] }]);
  });

  it('reads ## Admin and ## Analytics sections in the body', () => {
    const x = parseContractExtras(ORDERS, 'orders');
    expect(x.admin.entities).toEqual(['orders']);
    expect(x.admin.actions).toEqual(['refunds', 'push_notifications']);
    expect(x.admin.config.map((c) => `${c.key}:${c.type}`)).toEqual(['max_photos:string', 'express_shipping:bool']);
    expect(x.events.map((e) => e.name)).toEqual(['order_placed']);
  });

  it('parses single items and drops junk', () => {
    expect(parseConfigItem('welcome_copy', 'm')).toMatchObject({ key: 'welcome_copy', type: 'string', default: null });
    expect(parseConfigItem('limit: int = lots', 'm')).toMatchObject({ type: 'int', default: null });
    expect(parseConfigItem('"; drop table x', 'm')).toBeNull();
    expect(parseEventItem('Order-Placed: total', 'm')).toMatchObject({ name: 'order_placed', properties: ['total'] });
    expect(parseContractExtras('# Plain module\n', 'plain').admin.entities).toEqual([]);
  });
});

describe('aggregation', () => {
  const contracts = [parseContractExtras(LISTINGS, 'listings'), parseContractExtras(ORDERS, 'orders')];

  it('unions every module’s admin needs and flags type conflicts', () => {
    const plan = aggregateAdmin(contracts);
    expect(plan.entities).toEqual([
      { name: 'listings', modules: ['listings'] },
      { name: 'listing_photos', modules: ['listings'] },
      { name: 'orders', modules: ['orders'] },
    ]);
    expect(plan.moderation).toEqual([{ name: 'listings', modules: ['listings'] }]);
    expect(plan.actions.map((a) => a.name)).toEqual(['refunds', 'push_notifications']);
    expect(plan.config.map((c) => c.key)).toEqual(['max_photos', 'new_checkout', 'fee_rate', 'express_shipping']);
    expect(plan.conflicts).toEqual(['max_photos: int in listings, string in orders']);
    expect(plan.modules).toEqual(['listings', 'orders']);
  });

  it('adds core events, keeps the first of duplicates, and keeps declared funnels', () => {
    const a = aggregateAnalytics([
      ...contracts,
      parseContractExtras(LISTINGS.replace('id: listings', 'id: again'), 'again'),
    ]);
    expect(a.events.slice(0, 2).map((e) => e.name)).toEqual(['app_open', 'signup_completed']);
    expect(a.events.map((e) => e.name)).toContain('order_placed');
    expect(a.duplicates).toEqual(['listing_created (again)', 'listing_viewed (again)']);
    expect(a.funnels[0]!.steps).toEqual(['app_open', 'listing_viewed', 'listing_created']);
  });

  it('builds a default funnel when none is declared', () => {
    const a = aggregateAnalytics([parseContractExtras(ORDERS, 'orders')]);
    expect(a.funnels).toEqual([{ module: 'core', steps: ['app_open', 'signup_completed', 'order_placed'] }]);
  });

  it('writes one acceptance criterion per entity, queue and action, and the Supabase migration', () => {
    const md = adminContract({
      name: 'Bikeshare',
      stack: DEFAULT_STACK,
      plan: aggregateAdmin(contracts),
      decision: { needed: true, reasons: ['marketplace'], source: 'rule' },
    });
    expect(md).toMatch(/^---\nid: admin\n/);
    expect(md).toContain('owner: web-dev');
    expect(md).toContain('depends: [listings, orders]');
    expect(md.match(/AC-admin-\d\d/g)).toHaveLength(2 + 3 + 1 + 2 + 2);
    expect(md).toContain('create table if not exists public.app_config');
    expect(md).toContain("('new_checkout', 'production', 'false'::jsonb");
    expect(md).toContain('service-role key is used only on the server');
    const node = adminContract({
      name: 'Bikeshare',
      stack: { ...DEFAULT_STACK, backend: 'node' },
      plan: aggregateAdmin(contracts),
      decision: { needed: true, reasons: ['payments'], source: 'rule' },
    });
    expect(node).toContain('RBAC middleware');
    expect(node).not.toContain('create table if not exists public.app_config');
  });
});

describe('writeAdminPlan (the P3 script step)', () => {
  const app = (idea: string, admin = 'auto') => {
    const dir = mkdtempSync(join(tmpdir(), 'sw-admin-'));
    mkdirSync(join(dir, 'docs', '05-modules'), { recursive: true });
    writeFileSync(
      join(dir, 'docs', '00-intake.md'),
      `---\nbackend: supabase\nadmin_panel: ${admin}\n---\n# X\n\n**Idea.** ${idea}\n`,
    );
    writeFileSync(join(dir, 'docs', '05-modules', 'listings.md'), LISTINGS);
    writeFileSync(join(dir, 'docs', '05-modules', 'orders.md'), ORDERS);
    writeFileSync(join(dir, 'docs', '05-modules', 'auth.md'), '---\nid: auth\n---\n# Auth\n');
    return dir;
  };

  it('writes the admin module (built after the modules it serves) and the analytics plan', () => {
    const dir = app('A marketplace for used bikes');
    const r = writeAdminPlan(dir, { name: 'Bikeshare', stack: DEFAULT_STACK });
    expect(r.summary).toMatch(/^admin panel: 3 entities, 4 config keys \(marketplace\)/);
    const mods = readModules(dir);
    expect(mods.at(-1)).toMatchObject({ id: 'admin', depends: ['listings', 'orders'] });
    const analytics = readFileSync(join(dir, ANALYTICS_MD), 'utf8');
    expect(analytics).toContain('`listing_created` | listing_id, price');
    expect(analytics).toContain('public.analytics_events');
    expect(adminDecisionOf(dir).needed).toBe(true);
  });

  it('keeps an admin contract the architect wrote by hand', () => {
    const dir = app('A marketplace');
    writeFileSync(join(dir, ADMIN_MD), '---\nid: admin\n---\n# Admin by hand\n');
    expect(writeAdminPlan(dir, { name: 'B', stack: DEFAULT_STACK }).summary).toMatch(/kept the architect/);
    expect(readFileSync(join(dir, ADMIN_MD), 'utf8')).toContain('by hand');
  });

  it('writes no admin module when the intake said no', () => {
    const dir = app('A marketplace', 'no');
    expect(writeAdminPlan(dir, { name: 'B', stack: DEFAULT_STACK }).summary).toMatch(/^no admin panel/);
    expect(readModules(dir).some((m) => m.id === 'admin')).toBe(false);
  });
});
