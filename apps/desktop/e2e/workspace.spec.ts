import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { type ElectronApplication, _electron as electron, expect, type Page, test } from '@playwright/test';

/** Workspace tab: the app's code and module worktrees, a lazy tree with git badges, tabs, diffs, history, live refresh. */
let app: ElectronApplication;
let page: Page;
const shots = join(import.meta.dirname, '__screenshots__', 'actual');
const appsDir = mkdtempSync(join(tmpdir(), 'sw-apps-'));

const git = (cwd: string, ...args: string[]) =>
  execFileSync(
    'git',
    ['-c', 'user.name=Shipwright', '-c', 'user.email=shipwright@localhost', '-c', 'commit.gpgsign=false', ...args],
    {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  ).trim();
const write = (root: string, rel: string, text: string | Buffer) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};

/** A 48×48 PNG (a leaf-green disc on white) so the viewer has an image to show. */
function png(): Buffer {
  const w = 48;
  const raw = Buffer.alloc((w * 3 + 1) * w);
  for (let y = 0; y < w; y++)
    for (let x = 0; x < w; x++) {
      const i = y * (w * 3 + 1) + 1 + x * 3;
      const inside = (x - 24) ** 2 + (y - 24) ** 2 < 18 ** 2;
      raw[i] = inside ? 23 : 255;
      raw[i + 1] = inside ? 138 : 255;
      raw[i + 2] = inside ? 76 : 255;
    }
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (b: Buffer) => {
    let c = 0xffffffff;
    for (const x of b) c = crcTable[(c ^ x) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(w, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const MAIN_DART = `import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'src/app.dart';

/// LeafCheck: snap a plant, spot disease, get a treatment plan.
void main() {
  WidgetsFlutterBinding.ensureInitialized();
  runApp(const ProviderScope(child: LeafCheckApp()));
}
`;
const APP_DART = `import 'package:flutter/material.dart';

class LeafCheckApp extends StatelessWidget {
  const LeafCheckApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'LeafCheck',
      theme: ThemeData(colorSchemeSeed: const Color(0xFF178A4C)),
      home: const Scaffold(body: Center(child: Text('Snap a plant'))),
    );
  }
}
`;

/** A small Flutter project committed on main, one module worktree with committed and uncommitted work. */
function writeProject(dir: string) {
  write(
    dir,
    'pubspec.yaml',
    'name: leafcheck\ndescription: Plant doctor\nversion: 1.0.0+1\n\nenvironment:\n  sdk: ">=3.5.0 <4.0.0"\n\ndependencies:\n  flutter:\n    sdk: flutter\n  flutter_riverpod: ^3.0.0\n',
  );
  write(dir, 'analysis_options.yaml', 'include: package:flutter_lints/flutter.yaml\n');
  write(dir, 'lib/main.dart', MAIN_DART);
  write(dir, 'lib/src/app.dart', APP_DART);
  write(
    dir,
    'lib/features/scan/scan_screen.dart',
    "import 'package:flutter/material.dart';\n\nclass ScanScreen extends StatelessWidget {\n  const ScanScreen({super.key});\n\n  @override\n  Widget build(BuildContext context) => const Placeholder();\n}\n",
  );
  write(
    dir,
    'test/widget_test.dart',
    "import 'package:flutter_test/flutter_test.dart';\n\nvoid main() {\n  testWidgets('boots', (tester) async {});\n}\n",
  );
  write(
    dir,
    'android/app/build.gradle',
    "plugins {\n    id 'com.android.application'\n}\n\nandroid {\n    namespace 'com.example.leafcheck'\n    compileSdk 35\n}\n",
  );
  write(dir, 'assets/logo.png', png());
  // Build output and tool caches never show.
  write(dir, 'build/app/outputs/app.apk', 'binary');
  write(dir, '.dart_tool/package_config.json', '{}');
  const ignore = join(dir, '.gitignore');
  writeFileSync(ignore, `${readFileSync(ignore, 'utf8')}build/\n.dart_tool/\n`);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'Foundation: Flutter app skeleton');
  // Uncommitted work in the app folder.
  write(
    dir,
    'lib/main.dart',
    MAIN_DART.replace(
      'WidgetsFlutterBinding.ensureInitialized();',
      'WidgetsFlutterBinding.ensureInitialized();\n  // Crash reporting goes here.',
    ),
  );

  // The auth module's worktree, the way the Build phase makes it.
  const wt = join(dir, '.shipwright', 'worktrees', 'auth');
  mkdirSync(dirname(wt), { recursive: true });
  // Scaffolded apps start on git's default branch (main or master).
  const base = git(dir, 'rev-parse', '--abbrev-ref', 'HEAD');
  git(dir, 'worktree', 'add', '-q', '-b', 'module/auth', wt, base);
  write(
    wt,
    'lib/features/auth/auth_service.dart',
    "class AuthService {\n  Future<bool> signIn(String email, String password) async {\n    return email.contains('@') && password.length >= 8;\n  }\n}\n",
  );
  write(
    wt,
    'lib/src/app.dart',
    APP_DART.replace("home: const Scaffold(body: Center(child: Text('Snap a plant'))),", 'home: const SignInScreen(),'),
  );
  git(wt, 'add', '-A');
  git(wt, 'commit', '-qm', 'auth: sign-in service and screen');
  write(
    wt,
    'lib/features/auth/sign_in_screen.dart',
    "import 'package:flutter/material.dart';\n\nclass SignInScreen extends StatelessWidget {\n  const SignInScreen({super.key});\n\n  @override\n  Widget build(BuildContext context) => const Scaffold();\n}\n",
  );
  return base;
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
  // First run may open on the welcome screen (older flow) or straight on Home.
  await page
    .getByRole('button', { name: 'Continue to accounts' })
    .click({ timeout: 8_000 })
    .catch(() => {});
});
test.afterAll(async () => app?.close());

const inDark = async (file: string) => {
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  await page.waitForTimeout(150);
  await page.screenshot({ path: join(shots, file) });
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
};

test('Workspace shows the code, worktrees, diffs and history, and refreshes live', async () => {
  test.setTimeout(120_000);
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
  const dir = join(appsDir, 'leafcheck');
  const go = (hash: string) =>
    page.evaluate((h) => {
      window.location.hash = h;
    }, `#/apps/${appId}${hash}`);

  // The tab sits right after Design; the parked Build tab is gone.
  await go('/docs');
  const tabs = page.locator('nav', { has: page.getByRole('link', { name: 'Pipeline', exact: true }) });
  await expect(tabs.getByRole('link', { name: 'Workspace' })).toBeVisible({ timeout: 15_000 });
  const labels = await tabs.locator('a, span').allInnerTexts();
  expect(labels.indexOf('Workspace')).toBe(labels.indexOf('Design') + 1);
  expect(labels).not.toContain('Build');

  // Before Build: the empty state, with the app folder browsable.
  await tabs.getByRole('link', { name: 'Workspace' }).click();
  // The "app created" toast would cover the rail in the screenshots.
  for (const b of await page.getByRole('button', { name: 'Close toast' }).all()) await b.click().catch(() => {});
  await expect(page.getByText('Code appears here when the Build phase starts')).toBeVisible({ timeout: 15_000 });
  const tree = page.getByTestId('ws-tree');
  await expect(tree.locator('[data-path="docs"]')).toBeVisible();
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(shots, 'workspace-empty.png') });

  // The Build phase writes a Flutter app and a module worktree.
  const base = writeProject(dir);
  await expect(tree.locator('[data-path="lib"]')).toBeVisible({ timeout: 15_000 });
  await expect(tree.locator('[data-path="build"]')).toHaveCount(0);
  await expect(tree.locator('[data-path=".dart_tool"]')).toHaveCount(0);
  await expect(tree.locator('[data-path=".shipwright"]')).toBeVisible();
  await expect(page.getByText('Open a file from the explorer')).toBeVisible();

  // Open lib/main.dart: a tab, highlighted code with line numbers, the M badge.
  await tree.locator('[data-path="lib"]').click();
  const mainDart = tree.locator('[data-path="lib/main.dart"]');
  await expect(mainDart).toContainText('M');
  await mainDart.click();
  await expect(page.getByTestId('ws-tab')).toHaveCount(1);
  const code = page.getByTestId('ws-code');
  await expect(code).toContainText('runApp(const ProviderScope(child: LeafCheckApp()));');
  await expect(code).toContainText('// Crash reporting goes here.');
  await expect.poll(() => code.locator('span.code-tok').count(), { timeout: 10_000 }).toBeGreaterThan(10);
  await expect(page.getByTestId('ws-pathbar')).toContainText('main.dart');
  await expect(page.getByTestId('ws-pathbar')).toContainText('modified');
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(shots, 'workspace-code.png') });
  await inDark('workspace-code-dark.png');

  // Diff vs HEAD for uncommitted work.
  await page.getByRole('tab', { name: /Diff/ }).click();
  const diff = page.getByTestId('ws-diff');
  await expect(diff).toContainText('Compared with the last commit (HEAD)');
  await expect(diff).toContainText('// Crash reporting goes here.');
  await expect(diff.locator('[data-kind="add"]')).toHaveCount(1);
  await page.waitForTimeout(200);
  await page.screenshot({ path: join(shots, 'workspace-diff.png') });
  await inDark('workspace-diff-dark.png');

  // An image renders inline.
  await tree.locator('[data-path="assets"]').click();
  await tree.locator('[data-path="assets/logo.png"]').click();
  await expect.poll(() => page.getByTestId('ws-image').evaluate((i) => (i as HTMLImageElement).naturalWidth)).toBe(48);
  await expect(page.getByTestId('ws-tab')).toHaveCount(2);

  // Commits on main.
  const commits = page.getByTestId('ws-commits');
  await expect(commits).toContainText('Foundation: Flutter app skeleton');
  await expect(page.getByTestId('ws-branch')).toHaveText(base);

  // Switch to the auth worktree: its branch, its files, its diff vs main.
  await page.getByTestId('ws-root-switcher').click();
  await page.getByRole('option', { name: /auth/ }).click();
  await expect(page.getByTestId('ws-branch')).toHaveText('module/auth');
  await expect(commits).toContainText('auth: sign-in service and screen');
  await expect(commits).toContainText(`1 commit ahead of ${base}`);
  await tree.locator('[data-path="lib"]').click();
  await tree.locator('[data-path="lib/features"]').click();
  await tree.locator('[data-path="lib/features/auth"]').click();
  await expect(tree.locator('[data-path="lib/features/auth/sign_in_screen.dart"]')).toContainText('?');
  await tree.locator('[data-path="lib/features/auth/auth_service.dart"]').click();
  await expect(code).toContainText('Future<bool> signIn(String email, String password) async {');
  await page.getByRole('tab', { name: /Diff/ }).click();
  await expect(diff).toContainText(`Compared with ${base}`);
  await expect(diff.locator('[data-kind="add"]')).toHaveCount(5);
  await page.waitForTimeout(200);
  await page.screenshot({ path: join(shots, 'workspace-worktree.png') });

  // Click a commit: its files and patch open as a tab.
  await commits.getByTestId('ws-commit-row').filter({ hasText: 'auth: sign-in service' }).click();
  const commit = page.getByTestId('ws-commit');
  await expect(commit).toContainText('lib/features/auth/auth_service.dart');
  await expect(commit).toContainText('lib/src/app.dart');
  await expect(commit).toContainText('home: const SignInScreen(),');
  await page.waitForTimeout(200);
  await page.screenshot({ path: join(shots, 'workspace-commit.png') });

  // Live: an agent writes a file in the worktree and it appears without a reload.
  write(
    join(dir, '.shipwright', 'worktrees', 'auth'),
    'lib/features/auth/auth_state.dart',
    'enum AuthState { signedOut, signedIn }\n',
  );
  await expect(tree.locator('[data-path="lib/features/auth/auth_state.dart"]')).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId('ws-live')).toContainText('Updated just now');

  // Changed only: the uncommitted files of this root.
  await page.getByRole('switch', { name: /Changed only/ }).click();
  await expect(tree.locator('[data-path]')).toHaveCount(2);
  await page.getByRole('switch', { name: /Changed only/ }).click();

  // Name filter.
  await page.getByLabel('Filter files by name').fill('service');
  await expect(tree.locator('[data-path]')).toHaveCount(1);
  await page.getByLabel('Filter files by name').fill('');

  // Deep link (the session view's Files tab): opens the file in the right root.
  await go('/workspace?file=pubspec.yaml&root=main');
  await expect(page.getByTestId('ws-pathbar')).toContainText('pubspec.yaml');
  await expect(code).toContainText('flutter_riverpod: ^3.0.0');
  await expect(page.getByTestId('ws-branch')).toHaveText(base);

  // Tabs survive a reload.
  const before = await page.getByTestId('ws-tab').count();
  await page.reload();
  await expect(page.getByTestId('ws-tab')).toHaveCount(before, { timeout: 15_000 });
  await page.getByRole('button', { name: 'Close main.dart' }).click();
  await expect(page.getByTestId('ws-tab')).toHaveCount(before - 1);
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(shots, 'workspace-deeplink.png') });
});
