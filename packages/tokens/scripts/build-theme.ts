/** Writes src/theme.css from src/palette.ts. Run: `bun packages/tokens/scripts/build-theme.ts`. */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildThemeCss } from '../src/css';

const out = join(import.meta.dirname, '..', 'src', 'theme.css');
writeFileSync(out, buildThemeCss());
console.log(`wrote ${out}`);
