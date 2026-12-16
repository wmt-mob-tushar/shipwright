import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ElectronApplication, _electron as electron, expect, type Page, test } from '@playwright/test';

/**
 * Visual audit: every screen in dark and light at 1440×900 (plus 1280×800 in dark), screenshotted as
 * `audit-<screen>-<theme>[-1280].png`, and probed in the DOM for the breakage a screenshot review keeps finding:
 * text below WCAG AA on its own background, a light box in the dark theme, and content wider than the window.
 * The full findings go to `audit-report.json` next to the screenshots.
 */
let app: ElectronApplication;
let page: Page;
let appId = '';
const shots = join(import.meta.dirname, '__screenshots__', 'actual');

test.beforeAll(async () => {
  app = await electron.launch({
    args: [join(import.meta.dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      SHIPWRIGHT_HOME: mkdtempSync(join(tmpdir(), 'sw-e2e-')),
      SHIPWRIGHT_APPS_DIR: mkdtempSync(join(tmpdir(), 'sw-apps-')),
      SHIPWRIGHT_NO_OS_NOTIFY: '1',
    },
  });
  page = await app.firstWindow();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByTestId('setup-later').click({ timeout: 30_000 });
  await page.getByRole('button', { name: 'New app' }).first().click();
  await page.getByPlaceholder('SplitNest').fill('LeafCheck');
  await page.getByPlaceholder(/Flatmates split rent/).fill('Snap a plant to identify it and get a treatment plan.');
  await page.getByRole('button', { name: 'Continue to stack & backend' }).click();
  await page.getByRole('button', { name: 'Continue to login & money' }).click();
  await page.getByRole('button', { name: 'Continue to brand & testers' }).click();
  await page.getByRole('button', { name: 'Review & create', exact: true }).click();
  await page.getByRole('button', { name: 'Create app and configure agents' }).click();
  await expect(page).toHaveURL(/#\/apps\/app_[^/]+\/plan/, { timeout: 30_000 });
  appId = /apps\/(app_[^/]+)/.exec(page.url())?.[1] ?? '';
});
test.afterAll(async () => app?.close());

const ROUTES = [
  '/',
  '/agents',
  '/agents/sessions',
  '/agents/usage',
  '/settings/harnesses',
  '/settings/models',
  '/settings/routing',
  '/settings/crew',
  '/settings/providers',
  '/radar',
  '/devices',
  '/marketplace',
  '/marketplace/new-skill',
  '/marketplace/new-agent',
  '/dev',
  '/apps/new',
  '/chat',
  '/about/rivet',
  '/settings/accounts',
  '/settings/connections',
  '/settings/source-control',
  '/settings',
];
const APP_ROUTES = [
  '',
  '/docs',
  '/plan',
  '/gate/g2',
  '/graph',
  '/workspace',
  '/memory',
  '/store',
  '/releases',
  '/marketing',
  '/marketing/aso',
  '/bugs',
  '/assets',
  '/agents',
  '/agents/sessions',
  '/agents/usage',
  '/design',
];

type Finding = { kind: 'contrast' | 'light-box' | 'overflow'; what: string; detail: string };

/** Walks the visible DOM and reports low-contrast text, light boxes in the dark theme and horizontal overflow. */
const probe = () =>
  page.evaluate((): Finding[] => {
    const parse = (c: string): [number, number, number, number] | null => {
      const m = /rgba?\(([\d.]+)[, ]+([\d.]+)[, ]+([\d.]+)(?:[,/ ]+([\d.]+))?\)/.exec(c);
      if (!m) return null;
      return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
    };
    const lum = ([r, g, b]: number[]) => {
      const f = (v: number) => {
        const c = v / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * f(r ?? 0) + 0.7152 * f(g ?? 0) + 0.0722 * f(b ?? 0);
    };
    const ratio = (a: number[], b: number[]) => {
      const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m) as [number, number];
      return (x + 0.05) / (y + 0.05);
    };
    const blend = (top: number[], under: number[]) => {
      const a = top[3] ?? 1;
      return [0, 1, 2].map((i) => (top[i] ?? 0) * a + (under[i] ?? 0) * (1 - a));
    };
    /** The opaque colour behind an element: its own and its ancestors' backgrounds composited, or null over an image. */
    const backdrop = (el: Element): number[] | null => {
      const layers: number[][] = [];
      for (let n: Element | null = el; n; n = n.parentElement) {
        const s = getComputedStyle(n);
        if (s.backgroundImage !== 'none' && !s.backgroundImage.startsWith('linear-gradient')) return null;
        const c = parse(s.backgroundColor);
        if (c && c[3] > 0) {
          layers.push(c);
          if (c[3] >= 1) break;
        }
      }
      let out = [255, 255, 255];
      for (const l of layers.reverse()) out = blend(l, out);
      return out;
    };
    const label = (el: Element) => {
      const t = (el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 40);
      const cls = (el.getAttribute('class') ?? '').split(' ').slice(0, 6).join(' ');
      return `${el.tagName.toLowerCase()}${t ? ` "${t}"` : ''} [${cls}]`;
    };
    const visible = (el: Element) => {
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2 || r.bottom < 0 || r.top > innerHeight) return false;
      for (let n: Element | null = el; n; n = n.parentElement) {
        const s = getComputedStyle(n);
        if (s.visibility === 'hidden' || s.display === 'none' || Number(s.opacity) < 0.6) return false;
      }
      return true;
    };
    const dark = document.documentElement.dataset.theme === 'dark';
    // The inverted primary (bg-ink) is light in the dark theme on purpose.
    const probeEl = document.body.appendChild(document.createElement('i'));
    probeEl.style.color = 'var(--color-ink)';
    const ink = getComputedStyle(probeEl).color;
    probeEl.remove();
    const out: Finding[] = [];
    const seen = new Set<string>();
    const add = (f: Finding) => {
      const k = `${f.kind}|${f.what}`;
      if (!seen.has(k)) {
        seen.add(k);
        out.push(f);
      }
    };
    for (const el of document.querySelectorAll('body *')) {
      if (el.closest('svg') && el.tagName !== 'text') continue;
      if (!visible(el)) continue;
      const s = getComputedStyle(el);
      // Text with its own text node: contrast against what is behind it.
      const ownText = [...el.childNodes].some((n) => n.nodeType === 3 && (n.textContent ?? '').trim().length > 1);
      if (ownText && !(el as HTMLElement).closest('[aria-disabled="true"],:disabled')) {
        const fg = parse(s.color);
        const bg = backdrop(el);
        if (fg && bg) {
          const r = ratio(blend(fg, bg), bg);
          const size = Number.parseFloat(s.fontSize);
          const bold = Number(s.fontWeight) >= 700;
          const need = size >= 24 || (size >= 18.6 && bold) ? 3 : 4.5;
          if (r < need - 0.05)
            add({
              kind: 'contrast',
              what: label(el),
              detail: `${r.toFixed(2)}:1 ${s.color} on rgb(${bg.map(Math.round).join(',')})`,
            });
        }
      }
      // A light box in the dark theme (white panels, cream cards, native controls left light).
      if (dark && !el.closest('[data-always-light]')) {
        const c = parse(s.backgroundColor);
        const r = el.getBoundingClientRect();
        if (c && c[3] > 0.5 && lum(c) > 0.5 && s.backgroundColor !== ink && r.width * r.height > 600)
          add({
            kind: 'light-box',
            what: label(el),
            detail: `${s.backgroundColor} ${Math.round(r.width)}×${Math.round(r.height)}`,
          });
      }
      // Wider than the window.
      const r = el.getBoundingClientRect();
      if (r.right > innerWidth + 1 && s.position !== 'fixed' && !el.closest('[data-overflow-ok]')) {
        let clipped = false;
        for (let n = el.parentElement; n; n = n.parentElement) {
          const ps = getComputedStyle(n);
          if (/(auto|scroll|hidden|clip)/.test(ps.overflowX) && n.getBoundingClientRect().right <= innerWidth + 1) {
            clipped = true;
            break;
          }
        }
        if (!clipped)
          add({ kind: 'overflow', what: label(el), detail: `right ${Math.round(r.right)} > ${innerWidth}` });
      }
    }
    return out;
  });

const go = async (path: string) => {
  await page.evaluate((p) => {
    window.location.hash = `#${p}`;
  }, path);
  await page.waitForTimeout(900);
};

test('every screen, both themes: screenshots and a DOM audit', async () => {
  test.setTimeout(600_000);
  const report: Record<string, Finding[]> = {};
  const all = [...ROUTES, ...APP_ROUTES.map((p) => `/apps/${appId}${p}`)];
  const name = (p: string) => p.replace(`/apps/${appId}`, '/app').replace(/^\//, '').replace(/\//g, '-') || 'home';
  const run = async (suffix: string) => {
    const theme = await page.evaluate(() => document.documentElement.dataset.theme ?? 'dark');
    for (const p of all) {
      await go(p);
      const key = `${name(p)}-${theme}${suffix}`;
      await page.screenshot({ path: join(shots, `audit-${key}.png`) });
      const f = await probe();
      if (f.length) report[key] = f;
    }
  };
  await page.setViewportSize({ width: 1440, height: 900 });
  const first = await page.evaluate(() => document.documentElement.dataset.theme ?? 'dark');
  if (first !== 'dark') await page.getByRole('button', { name: /Switch to dark theme/ }).click();
  await run('');
  await page.setViewportSize({ width: 1280, height: 800 });
  await run('-1280');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole('button', { name: /Switch to light theme/ }).click();
  await page.waitForTimeout(300);
  await run('');
  writeFileSync(join(shots, 'audit-report.json'), JSON.stringify(report, null, 2));
  const count = (k: Finding['kind']) =>
    Object.values(report)
      .flat()
      .filter((f) => f.kind === k).length;
  console.log(`audit: ${count('contrast')} contrast, ${count('light-box')} light boxes, ${count('overflow')} overflow`);
  // Regressions that must never come back: a light box in the dark theme, or a screen wider than the window.
  const hard = Object.entries(report).flatMap(([k, fs]) =>
    fs.filter((f) => f.kind !== 'contrast').map((f) => `${k}: ${f.kind} ${f.what} ${f.detail}`),
  );
  expect(hard).toEqual([]);
});
