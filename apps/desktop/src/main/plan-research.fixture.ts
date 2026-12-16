/** Test fixture: valid outputs of Plan's UX research and feature radar (their checks need links and scored features). */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { FEATURES_JSON, FEATURES_MD, UX_RESEARCH } from './pipeline';

export const PLAN_RESEARCH_IDS = ['ux-research', 'feature-radar', 'design-system', 'feature-scout'];

export function writePlanResearch(dir: string): void {
  const put = (rel: string, text: string) => {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  };
  const links = Array.from({ length: 8 }, (_, i) => `- https://example.com/ref-${i + 1}`).join('\n');
  put(UX_RESEARCH, `---\nstatus: done\nowner: design-system\n---\n# UX research\n${links}\n`);
  const features = Array.from({ length: 12 }, (_, i) => ({
    id: `F-${String(i + 1).padStart(2, '0')}`,
    name: `Feature ${i + 1}`,
    evidence: [{ quote: 'users ask for it', source: `https://example.com/review-${i + 1}`, kind: 'review' }],
    score: 80 - i * 4,
    tier: i < 3 ? 'must' : i < 6 ? 'should' : i < 9 ? 'next' : 'later',
  }));
  put(FEATURES_JSON, JSON.stringify({ updated: '2026-12-15', features }));
  put(FEATURES_MD, '---\nstatus: done\nowner: feature-scout\n---\n# Feature backlog\n');
}
