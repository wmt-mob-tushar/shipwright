// Field test: runs the real, built Shipwright (your accounts, your ~/.shipwright) with its window open, and lets a
// controller drive it through the same tRPC procedures the screens call.
//
//   node scripts/field-test.mjs <control-dir>
//
// Every 3 s it runs each <control-dir>/cmd-<id>.js (the body of `async (sw) => { ... }`, where sw.call is the API
// caller and sw.engine the engine) and writes the result to res-<id>.json. Every 60 s it appends one status line
// per app listed in watch.json to status.log. Closing the window ends it.
import { existsSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { _electron as electron } from '@playwright/test';

const dir = process.argv[2];
if (!dir || !existsSync(dir)) throw new Error('usage: field-test.mjs <existing control dir>');
const log = (s) => appendFileSync(join(dir, 'status.log'), `${new Date().toISOString().slice(11, 19)} ${s}\n`);

const app = await electron.launch({
  args: [join(import.meta.dirname, '..', 'out', 'main', 'index.js')],
  env: { ...process.env, SHIPWRIGHT_DRIVER: '1' },
});
let closed = false;
app.on('close', () => {
  closed = true;
  log('app closed');
  process.exit(0);
});
await app.firstWindow();
log('app up');

const run = (code) =>
  app.evaluate(async (_electron, src) => {
    const sw = globalThis.__shipwright;
    if (!sw) throw new Error('driver hook missing (SHIPWRIGHT_DRIVER)');
    const fn = (0, eval)(`(async (sw) => {\n${src}\n})`);
    return JSON.parse(JSON.stringify((await fn(sw)) ?? null));
  }, code);

const STATUS = `
const ids = SW_WATCH;
const out = [];
for (const id of ids) {
  const view = await sw.call.pipeline.view({ appId: id });
  const ph = view.phases.map((p) => p.id + ':' + p.status).join(' ');
  const live = view.phases.flatMap((p) => p.steps.filter((s) => s.session && ['running', 'queued'].includes(s.session.state)).map((s) => s.id));
  const needs = sw.engine.store.needs().filter((n) => n.appId === id && n.status === 'open').map((n) => n.title);
  out.push({ id, ph, live, tokens: view.totals.freshTokens, usd: Math.round(view.totals.usd * 100) / 100, needs });
}
return out;`;

let lastStatus = 0;
for (;;) {
  if (closed) break;
  for (const f of readdirSync(dir).filter((x) => /^cmd-.+\.js$/.test(x)).sort()) {
    const id = f.slice(4, -3);
    const path = join(dir, f);
    const code = readFileSync(path, 'utf8');
    renameSync(path, join(dir, `done-${id}.js`));
    let res;
    try {
      res = { ok: true, value: await run(code) };
    } catch (e) {
      res = { ok: false, error: String(e?.message ?? e) };
    }
    writeFileSync(join(dir, `res-${id}.tmp`), JSON.stringify(res, null, 2));
    renameSync(join(dir, `res-${id}.tmp`), join(dir, `res-${id}.json`));
  }
  if (Date.now() - lastStatus > 60_000) {
    lastStatus = Date.now();
    const watch = existsSync(join(dir, 'watch.json')) ? JSON.parse(readFileSync(join(dir, 'watch.json'), 'utf8')) : [];
    if (watch.length)
      try {
        for (const s of await run(STATUS.replace('SW_WATCH', JSON.stringify(watch))))
          log(`${s.id} ${s.ph} | live: ${s.live.join(',') || '-'} | ${s.tokens} fresh · $${s.usd}${s.needs.length ? ` | NEEDS: ${s.needs.join(' / ')}` : ''}`);
      } catch (e) {
        log(`status failed: ${e?.message ?? e}`);
      }
  }
  await new Promise((r) => setTimeout(r, 3000));
}
try {
  unlinkSync(join(dir, 'pid'));
} catch {}
