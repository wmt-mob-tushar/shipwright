import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { type ElectronApplication, _electron as electron, expect, type Page, test } from '@playwright/test';

/** Design tab: P4's screens (docs/06-design) on a Figma-like canvas, the Inspect rail and the Present overlay. */
let app: ElectronApplication;
let page: Page;
const shots = join(import.meta.dirname, '__screenshots__', 'actual');
const appsDir = mkdtempSync(join(tmpdir(), 'sw-apps-'));

// ---------- a tiny PNG painter, so the fixture screens look like real mobile designs ----------

type RGB = [number, number, number];
const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
const crc32 = (b: Buffer) => {
  let c = 0xffffffff;
  for (const x of b) c = CRC[(c ^ x) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type: string, data: Buffer) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
};

class Paint {
  px: Buffer;
  constructor(
    readonly w: number,
    readonly h: number,
    bg: RGB,
  ) {
    this.px = Buffer.alloc(w * h * 3);
    this.rect(0, 0, w, h, bg);
  }
  rect(x: number, y: number, w: number, h: number, c: RGB, r = 0) {
    for (let yy = Math.max(0, y); yy < Math.min(this.h, y + h); yy++)
      for (let xx = Math.max(0, x); xx < Math.min(this.w, x + w); xx++) {
        if (r) {
          const dx = Math.max(x + r - xx, 0, xx - (x + w - 1 - r));
          const dy = Math.max(y + r - yy, 0, yy - (y + h - 1 - r));
          if (dx * dx + dy * dy > r * r) continue;
        }
        const i = (yy * this.w + xx) * 3;
        this.px[i] = c[0];
        this.px[i + 1] = c[1];
        this.px[i + 2] = c[2];
      }
  }
  circle(cx: number, cy: number, r: number, c: RGB) {
    this.rect(cx - r, cy - r, r * 2, r * 2, c, r);
  }
  png() {
    const raw = Buffer.alloc((this.w * 3 + 1) * this.h);
    for (let y = 0; y < this.h; y++) this.px.copy(raw, y * (this.w * 3 + 1) + 1, y * this.w * 3, (y + 1) * this.w * 3);
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(this.w, 0);
    ihdr.writeUInt32BE(this.h, 4);
    ihdr[8] = 8;
    ihdr[9] = 2;
    return Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk('IHDR', ihdr),
      chunk('IDAT', deflateSync(raw)),
      chunk('IEND', Buffer.alloc(0)),
    ]);
  }
}

const INK: RGB = [23, 23, 27];
const LINE: RGB = [227, 225, 217];
const SOFT: RGB = [238, 237, 231];
const WHITE: RGB = [255, 255, 255];

/** A plausible phone screen: status bar, app bar, content for the state, tab bar. */
function screen(accent: RGB, state: string, w = 390, h = 844): Buffer {
  const p = new Paint(w, h, [250, 249, 246]);
  p.rect(24, 18, 44, 10, INK, 5);
  p.rect(w - 84, 18, 60, 10, INK, 5);
  p.rect(24, 64, 160, 22, INK, 6);
  p.circle(w - 44, 75, 18, accent);
  const body = 112;
  if (state === 'loading') {
    for (let i = 0; i < 5; i++) {
      p.rect(24, body + i * 116, w - 48, 100, SOFT, 14);
      p.rect(40, body + i * 116 + 18, 64, 64, LINE, 12);
      p.rect(120, body + i * 116 + 26, w - 184, 12, LINE, 6);
      p.rect(120, body + i * 116 + 52, w - 230, 12, LINE, 6);
    }
  } else if (state === 'empty') {
    p.circle(w / 2, 330, 84, [accent[0], accent[1], accent[2]].map((v) => Math.round(v * 0.25 + 191)) as RGB);
    p.circle(w / 2, 330, 36, accent);
    p.rect(w / 2 - 110, 450, 220, 18, INK, 9);
    p.rect(w / 2 - 140, 484, 280, 12, LINE, 6);
    p.rect(w / 2 - 100, 506, 200, 12, LINE, 6);
    p.rect(w / 2 - 90, 556, 180, 48, accent, 24);
  } else {
    if (state === 'error') p.rect(16, body, w - 32, 64, [251, 231, 228], 12);
    if (state === 'error') p.rect(32, body + 24, 160, 14, [210, 59, 46], 7);
    if (state === 'offline') p.rect(0, body, w, 44, [251, 241, 220]);
    if (state === 'offline') p.rect(24, body + 15, 140, 14, [201, 130, 0], 7);
    const top = body + (state === 'error' ? 84 : state === 'offline' ? 64 : 8);
    p.rect(24, top, w - 48, 168, accent, 20);
    p.rect(44, top + 28, 140, 18, WHITE, 9);
    p.rect(44, top + 60, 200, 12, WHITE, 6);
    p.rect(44, top + 112, 110, 36, WHITE, 18);
    for (let i = 0; i < 3; i++) {
      const y = top + 196 + i * 96;
      p.rect(24, y, w - 48, 80, WHITE, 14);
      p.rect(40, y + 16, 48, 48, SOFT, 12);
      p.rect(104, y + 22, w - 180, 12, INK, 6);
      p.rect(104, y + 46, w - 220, 10, LINE, 5);
    }
  }
  p.rect(0, h - 84, w, 1, LINE);
  p.rect(0, h - 83, w, 83, WHITE);
  for (let i = 0; i < 4; i++) p.circle(Math.round(((i + 0.5) * w) / 4), h - 50, 11, i === 0 ? accent : LINE);
  return p.png();
}

const GREEN: RGB = [23, 138, 76];
const BLUE: RGB = [42, 91, 215];
const FIXTURE = [
  { id: 'login', module: 'auth', name: 'Login', state: 'default', accent: BLUE, acs: ['AC-01', 'AC-02'] },
  { id: 'login-error', module: 'auth', name: 'Login', state: 'error', accent: BLUE, acs: ['AC-03'] },
  { id: 'login-offline', module: 'auth', name: 'Login', state: 'offline', accent: BLUE },
  { id: 'signup', module: 'auth', name: 'Sign up', state: 'default', accent: BLUE, w: 375, h: 812 },
  { id: 'scan', module: 'scan', name: 'Scan result', state: 'default', accent: GREEN, acs: ['AC-11'] },
  { id: 'scan-loading', module: 'scan', name: 'Scan result', state: 'loading', accent: GREEN },
  { id: 'scan-empty', module: 'scan', name: 'Scan result', state: 'empty', accent: GREEN },
  { id: 'history', module: 'scan', name: 'History', state: 'default', accent: GREEN, h: 900 },
];

function writeFixture(appDir: string) {
  const root = join(appDir, 'docs', '06-design');
  const screens = FIXTURE.map((f) => {
    const file = `screens/${f.module}/${f.id}.png`;
    mkdirSync(join(root, 'screens', f.module), { recursive: true });
    writeFileSync(join(root, file), screen(f.accent, f.state, f.w ?? 390, f.h ?? 844));
    return {
      id: f.id,
      module: f.module,
      name: f.name,
      state: f.state,
      file,
      width: f.w ?? 390,
      height: f.h ?? 844,
      pencilNode: `frame:${f.id}`,
      notes:
        f.state === 'error' ? 'Wrong password: inline banner, keep the email, focus the password field.' : undefined,
      acs: f.acs,
    };
  });
  writeFileSync(join(root, 'app.pen'), 'placeholder');
  writeFileSync(
    join(root, 'design-system.md'),
    '# LeafCheck design system\n\n## Colour\n\n| Token | Value |\n| --- | --- |\n| `primary` | #2A5BD7 |\n| `leaf` | #178A4C |\n| `ink` | #17171B |\n\n## Type\n\n- Display 28/34 semibold\n- Body 15/22 regular\n\n## Components\n\nButton, Card, Banner, Skeleton, Tab bar.\n',
  );
  writeFileSync(
    join(root, 'review.md'),
    '# G4 design review\n\n**Verdict:** approved with 2 notes.\n\n- Error banner contrast passes AA.\n- Empty state needs a secondary action.\n',
  );
  // Written last: the canvas refreshes when screens.json lands.
  writeFileSync(join(root, 'screens.json'), JSON.stringify({ pen: 'app.pen', screens }, null, 2));
}

test.beforeAll(async () => {
  app = await electron.launch({
    args: [join(import.meta.dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      SHIPWRIGHT_HOME: mkdtempSync(join(tmpdir(), 'sw-e2e-')),
      SHIPWRIGHT_APPS_DIR: appsDir,
      SHIPWRIGHT_NO_OS_NOTIFY: '1',
    },
  });
  page = await app.firstWindow();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByTestId('setup-later').click({ timeout: 30_000 });
});
test.afterAll(async () => app?.close());

test('Design tab shows P4 screens on a canvas, inspects and presents them', async () => {
  test.setTimeout(120_000);
  // Create an app through the normal flow.
  await page.getByRole('button', { name: 'New app' }).first().click();
  await page.getByPlaceholder('SplitNest').fill('LeafCheck');
  await page.getByPlaceholder(/Flatmates split rent/).fill('Snap a plant to identify it and get a treatment plan.');
  await page.getByRole('button', { name: 'Continue to stack & backend' }).click();
  await page.getByRole('button', { name: 'Continue to login & money' }).click();
  await page.getByRole('button', { name: 'Continue to brand & testers' }).click();
  await page.getByRole('button', { name: 'Review & create', exact: true }).click();
  await page.getByRole('button', { name: 'Create app and configure agents' }).click();
  await expect(page).toHaveURL(/#\/apps\/app_[^/]+\/plan/, { timeout: 30_000 });
  const appId = /apps\/(app_[^/]+)/.exec(page.url())?.[1];

  // The tab bar has Design after Documents, and the publishing tabs (Marketing, Store, Releases) are back.
  await page.evaluate((h) => {
    window.location.hash = h;
  }, `#/apps/${appId}/docs`);
  const tabs = page.locator('nav', { has: page.getByRole('link', { name: 'Pipeline', exact: true }) });
  await expect(tabs.getByRole('link', { name: 'Design' })).toBeVisible({ timeout: 15_000 });
  const labels = await tabs.locator('a, span').allInnerTexts();
  expect(labels.indexOf('Design')).toBe(labels.indexOf('Documents') + 1);
  for (const tab of ['Marketing', 'Store', 'Releases']) expect(labels).toContain(tab);

  // Before P4: the empty state.
  await tabs.getByRole('link', { name: 'Design' }).click();
  await expect(page.getByText('No designs to preview yet')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText('Designs are made in Pencil during P4 Design.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open the Pipeline' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Open in Pencil' })).toHaveCount(0);
  // P4 starts designing in Pencil: once the .pen file exists, the empty state offers to open it (live).
  mkdirSync(join(appsDir, 'leafcheck', 'docs', '06-design'), { recursive: true });
  writeFileSync(join(appsDir, 'leafcheck', 'docs', '06-design', 'app.pen'), 'placeholder');
  await expect(page.getByTestId('design-empty').getByRole('button', { name: 'Open in Pencil' })).toBeVisible({
    timeout: 15_000,
  });
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(shots, 'design-empty.png') });

  // P4 writes its screens: the canvas fills in live, without a reload.
  writeFixture(join(appsDir, 'leafcheck'));
  const canvas = page.getByTestId('design-canvas');
  await expect(canvas).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('design-updated')).toContainText('Updated just now');
  await expect(canvas.locator('[data-frame]')).toHaveCount(FIXTURE.length);
  // Images load through the shipwright-design:// protocol.
  await expect
    .poll(
      () =>
        canvas
          .locator('img')
          .evaluateAll((imgs) => imgs.filter((i) => (i as HTMLImageElement).naturalWidth > 0).length),
      { timeout: 15_000 },
    )
    .toBe(FIXTURE.length);
  await expect(page.getByText('8 screens · 2 modules')).toBeVisible();
  await expect(page.getByTestId('design-inspect')).toContainText('LeafCheck design system');
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(shots, 'design-canvas.png') });

  // Ctrl + wheel zooms at the cursor; Shift+1 fits everything again.
  const pct = page.getByTestId('zoom-pct');
  const before = (await pct.textContent()) ?? '';
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -300);
  await page.keyboard.up('Control');
  await expect(pct).not.toHaveText(before);
  await page.keyboard.press('Shift+Digit1');
  await expect(pct).toHaveText(before);

  // Select from the Layers rail: the frame gets the selection box and the Inspect rail fills in.
  await page.locator('[data-layer="login-error"]').click();
  await expect(canvas.locator('[data-frame="login-error"] [data-testid="frame-selected"]')).toBeVisible();
  const inspect = page.getByTestId('design-inspect');
  await expect(page.getByTestId('inspect-name')).toHaveText('Login');
  await expect(inspect).toContainText('screens/auth/login-error.png');
  await expect(inspect).toContainText('390 × 844');
  await expect(page.getByTestId('pencil-node')).toHaveText('frame:login-error');
  await expect(inspect).toContainText('AC-03');
  await expect(inspect.getByRole('button', { name: 'Open in Pencil' })).toBeVisible();
  // A preview, not an editor: a plain outline, no resize handles.
  await expect(canvas.locator('[data-testid="frame-selected"] *')).toHaveCount(0);
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(shots, 'design-selected.png') });

  // Arrow keys walk the frames; Esc clears the selection.
  await page.locator('body').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('inspect-name')).toHaveText('Login');
  await expect(inspect).toContainText('login-offline');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('inspect-name')).toHaveCount(0);

  // State filter: only error frames on the canvas.
  await page.getByRole('button', { name: /^Error/ }).click();
  await expect(canvas.locator('[data-frame]')).toHaveCount(1);
  await page.getByRole('button', { name: /^All/ }).click();
  await expect(canvas.locator('[data-frame]')).toHaveCount(FIXTURE.length);

  // Present: the selected screen at fit size, with a device frame; arrows move through the module.
  await page.locator('[data-layer="scan"]').click();
  await page.getByRole('button', { name: 'Present' }).first().click();
  const present = page.getByTestId('design-present');
  await expect(present).toBeVisible();
  await expect(present).toContainText('Scan result');
  await expect(present).toContainText('1 / 4');
  await expect
    .poll(() => present.getByTestId('present-image').evaluate((i) => (i as HTMLImageElement).naturalWidth))
    .toBe(390);
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(shots, 'design-present.png') });
  await page.keyboard.press('ArrowRight');
  await expect(present).toContainText('2 / 4');
  await expect(present).toContainText('Empty');
  await page.keyboard.press('Escape');
  await expect(present).toHaveCount(0);
  await expect(inspect).toContainText('scan-empty');
});
