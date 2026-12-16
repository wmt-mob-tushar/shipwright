// Copied from mobpilot @ 342bef1: packages/ai-orchestrator/src/learnings.ts
// Do not edit here except imports; update by copying again from MobPilot.
// Local fix: added 'Forms' to QaLearning.area (MobPilot uses it in L0xx but the union lacked it).
/**
 * Testing lessons from the QA team. Each one came from a real review of the agent's work and applies
 * to every session: they go into the agent workspace's CLAUDE.md, which Claude Code always loads.
 *
 * Add new lessons at the end, and copy each one into docs/QA_LEARNINGS.md (the readable list the team
 * maintains): a test checks that both lists match.
 */
export interface QaLearning {
  id: string;
  /** Date the team gave it (YYYY-MM-DD). */
  added: string;
  area: 'Test cases' | 'UI' | 'Content' | 'Forms' | 'Android' | 'App + web' | 'Security' | 'Bugs' | 'Product insights';
  /** What to do, written as an instruction to the agent. */
  rule: string;
}

export const QA_LEARNINGS: QaLearning[] = [
  {
    id: 'L001', added: '2026-11-19', area: 'Test cases',
    rule: 'Split the scope of work into modules (features) first, then write the cases each requirement of each module needs: positive, negative, boundary values, edge cases, UI, content, usability, security and accessibility where they apply. Cover every requirement and never stop at a sample, but do not pad: no target count, and no cases for features the scope does not have.',
  },
  {
    id: 'L002', added: '2026-11-19', area: 'Content',
    rule: 'Write the small "silly" cases too: spelling, grammar, capitalisation, labels, placeholders, button text and exact error messages on every screen.',
  },
  {
    id: 'L003', added: '2026-11-19', area: 'Android',
    rule: 'Long press every button, card, row and icon: a shadow, outline or ripple left around the element, or a wrong pressed colour, is a UI bug.',
  },
  {
    id: 'L004', added: '2026-11-19', area: 'Android',
    rule: 'Test every runtime permission the app asks for (camera, location, photos, notifications…) both allowed and denied, including "deny" and "don\'t ask again".',
  },
  {
    id: 'L005', added: '2026-11-20', area: 'App + web',
    rule: 'When the product has an Android app and a web side, write the app cases and the web cases as separate modules with their own steps (tap in the app, click in the browser); only parity and cross-surface cases cover both.',
  },
  {
    id: 'L006', added: '2026-11-20', area: 'UI',
    rule: 'Read every word on every screenshot: a placeholder, label, dropdown value or button cut off with "…" or clipped (e.g. "Sel…" instead of "Select unit") is a UI bug. Check error states, long values, French and small screens too.',
  },
  {
    id: 'L007', added: '2026-11-20', area: 'Security',
    rule: 'Cover security in every module with the security-tester section and the Security section of the QA playbook: login and sessions, access between roles and users, data in screens and logs, input handling, the APK and HTTPS. File a security bug only with proof seen twice; list anything unproven as a candidate.',
  },
  {
    id: 'L008', added: '2026-11-23', area: 'Bugs',
    rule: 'A 429 or "Too many requests" during normal testing is an environment block, not an app bug: stop sending requests, do not retry in a loop or try to get around the limit, mark the case blocked with the request and the wait time, and tell the user. Log in once per role and avoid needless reloads so the limits are not hit. The app showing no message, a wrong message or a crash when it is blocked is still a bug.',
  },
  {
    id: 'L009', added: '2026-11-24', area: 'Bugs',
    rule: 'Before reporting a filter, search or sort bug, check the data first: note which values the records really have and how many (e.g. every produce item is Grade A), then compare the result with that data. An empty list for a value no record has (Grade B or C when all are Grade A) is correct, and so is "All" bringing every record back. Report a bug only when matching records are missing, non-matching records are shown, the count is wrong, or the filter cannot be changed or cleared; repeat the step once to rule out a missed tap, and write the data you checked in the bug.',
  },
  {
    id: 'L010', added: '2026-11-26', area: 'Test cases',
    rule: 'Trace every test case to the scope of work: sowRef with the exact section (e.g. "§4.2.1 Step 2"), role, submodule and basis. Basis is sow when the documents state the behaviour, recommendation for an extra QA check they do not state, and clarification when a value or behaviour is not settled: then put the question for the PM/BA in notes and never invent a pass/fail value (e.g. "within 10 seconds", "negatives are blocked"). Expected results are observable, never "works properly" or "record the behaviour". End with the list of clarifications.',
  },
  {
    id: 'L011', added: '2026-11-26', area: 'Test cases',
    rule: 'When the scope covers a mobile app and a website, write separate mobile (platform app) and web modules even in a web project, and set the platform from the steps: tap, install, permission and push cases are app. When the scope has phases, give each case the earliest phase in which everything it needs exists (release when phases ship together, e.g. "Phase 3+4") and split a case that mixes phases; menu and navigation cases list only what that phase and role have. A system actor such as an AI recommendation engine gets its own module.',
  },
  {
    id: 'L012', added: '2026-11-26', area: 'Product insights',
    rule: 'Product insights reviews go component by component, top to bottom on every page in scope (header, hero, each section, forms, footer): capture each with web_component, judge it as its users and as a senior product designer, and never finish after a quick skim. Every suggestion names its component and gets a NOW picture of that component and an AFTER picture of the expected design drawn with render_concept (the product\'s real text, fonts, colours and images), plus the proposed layout written top to bottom. Check the picture and redraw it when text is cut, overlaps or does not match the layout.',
  },
  {
    id: 'L013', added: '2026-12-01', area: 'Forms',
    rule: 'After a form is submitted successfully (sign-up, sign-in, checkout, contact), check the screenshot, not only the DOM: the form should close and a success state should replace it, telling the user what happens next (for example "open the email and click the link, then sign in") with a button to the next step. A success message shown under a form that is still on screen is a UI bug, even when the element has the hidden attribute or the success text exists.',
  },
];

/** The lessons as a CLAUDE.md section. */
export function learningsSection(list: QaLearning[] = QA_LEARNINGS): string {
  return `## Lessons from the QA team (always apply)
These came from the team's reviews of earlier testing. Apply them in every session, on top of the skills.
${list.map((l) => `- **${l.area}** (${l.id}): ${l.rule}`).join('\n')}
`;
}
