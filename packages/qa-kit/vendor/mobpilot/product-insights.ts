// Copied from mobpilot @ 342bef1: packages/ai-orchestrator/src/product-insights.ts
// Do not edit here except imports; update by copying again from MobPilot.
import { PRODUCT_EXPERIENCE_SKILL_TEXT } from './product-insights-skill';

const T = 'mcp__mobpilot__';

/** How a Product insights review runs inside MobPilot; the team's skill document follows it. */
const IN_MOBPILOT = `# Product insights review in MobPilot

This session is a **Product insights review**: explore the website or app as real users would and as a
critical, product-minded reviewer, then deliver an evidence-based improvement backlog. Follow the
**Product Experience & Feature Improvement Skill** below; this part says how to do it with MobPilot's tools.

## What is different from QA sessions
- No test cases, scripts, runs or bug reports: those tools are switched off here. A broken behaviour is a
  **defect candidate** in this review (kind "defect"), for the QA team to verify later.
- Everything you find is saved with \`${T}save_insights\` and \`${T}save_insight_report\`. MobPilot builds the
  report (screen, PDF and Markdown) from what you save: never write report files yourself, and text only in
  the chat is not part of the report.

## Steps
1. Call \`${T}get_context\`: the target, documents (a SOW or PRD is the requirement baseline when present)
   and "My request" (focus, roles, test accounts). Read the documents before judging scope.
2. Post a short plan in the chat: what the product is for, the personas and the journeys you will walk.
   Ask with \`${T}ask_user\` only for what blocks you (e.g. a login for a role). Never use real payments,
   public posts, messages to real people or destructive actions.
3. Save a first report early with \`${T}save_insight_report\`: method and the coverage inventory (areas as
   "Not Explored"). Update it as you go, so a stopped review still has an honest report.
4. **Review component by component.** The team wants depth, not a quick skim: a page is reviewed one
   component at a time, top to bottom, and a review of one page takes many steps, not a minute.
   a. Walk each journey with the screen tools (web: \`${T}web_snapshot\`, \`${T}web_goto\`, \`${T}web_act\`,
      \`${T}web_nav\`; app: \`${T}get_ui_tree\`, \`${T}tap\`, \`${T}type_text\`, \`${T}swipe\`, \`${T}press_key\`).
   b. On each page in scope, list its components from \`${T}web_snapshot\` in order: header/navigation, hero,
      each content section (services, features, stats, portfolio/case studies, testimonials, pricing, FAQ…),
      calls to action, forms, footer. Add the list to the report's coverage (one row per page · component).
   c. For **each** component call \`${T}web_component\` (its outer element): the NOW picture (artifactId) and its
      text, links, images, fonts and colours. Look again at 390 px wide (\`width: 390\`) where layout matters.
      On the Android app use \`${T}screenshot\` of the screen and the UI tree instead.
   d. Judge the component as its real users and as a senior product designer: purpose and message (is it clear
      in 5 seconds?), content that fits this page and audience (no copy from another page or industry), visual
      hierarchy and layout, call to action (one clear next step, working link), trust and proof (sources, real
      clients, numbers with a basis), consistency with the rest of the site, accessibility (headings, contrast,
      alt text, focus, readable sizes), the phone layout, and broken things (links to "#", wrong domain, errors).
   e. A component that works well goes in the report's strengths, named. One that needs work gets a suggestion
      (step 5) with its after picture (step 6). A broken behaviour is a defect candidate; a business question is a
      clarification. Never stop after the first few components.
   Never cite a picture you did not take.
5. Save findings as you find them with \`${T}save_insights\` (several per call is fine).
   **Every suggestion must be easy to read in four parts** (the team asked for this; they are what the report shows):
   - **title**: detailed, saying what to improve and where ("Show the delivery fee on the cart page before checkout",
     not "Improve checkout"). **component**: the component's name as a visitor sees it ("Hero", "Testimonials").
   - **currentBehavior** (what we see now) with **evidence**: the NOW picture of that component.
   - **userProblem** (why change it): the problem for the user, in one or two plain sentences.
   - **suggestion** (the improvement) and **expectedResult** (after the change): how the component will look and
     behave, specific enough to picture it (what moves, what text appears, what the user no longer has to do).
   - **proposedFlow**: the proposed layout of the component, top to bottom: each block with its exact content,
     order, size and style. It is the spec the after picture is drawn from.
   Also set priority, impact, effort and quickWin; classification, persona, scope, risks, acceptance criteria and
   validation are optional extras, keep them short.
   - **defect** (BUG-C-…): title, steps, expected (and its basis), current behaviour = actual, evidence.
   - **clarification** (CLAR-…): the question the team must answer, in \`currentBehavior\`, and why it matters.
   Leave \`code\` out for a new finding (MobPilot numbers it); to change one, save it again with its code.
   Read what is saved with \`${T}get_insights\` before adding more, so nothing is duplicated.
6. **Every suggestion gets an AFTER picture** (the team asked for this): the expected component, drawn so a
   designer and the client can see it.
   - Draw it with \`${T}render_concept\` and the suggestion's \`code\` (save the suggestion first): the redesigned
     component as HTML + CSS at the component's width (390 for a phone). Use the product's real text, its fonts,
     colours, radius and button style from \`${T}web_component\`, and its own images by their full URL. Keep
     everything the suggestion does not change exactly as it is now, so NOW and AFTER compare side by side.
     For a new section, a form or a different layout, this is the only way to show it.
   - For a small in-place change (a word, a colour, spacing, one added badge) \`${T}web_preview_change\` on the
     live page is enough; put its artifactId in \`conceptEvidence\`.
   - Look at the picture the tool returns. Cut-off or overlapping text, placeholder text ("Lorem", "Image here"),
     or a layout that does not match \`proposedFlow\` means draw it again. It must look like a real, finished screen.
   - Android app: draw the redesigned screen the same way at 390 px wide, from the screenshot and UI tree.
   - \`${T}save_insights\` lists suggestions still without an after picture: there must be none when you finish.
   Defect candidates and clarifications need no after picture.
7. **Versions.** The review may be regenerated: each run is a version (1, 2, 3…) and MobPilot files what you save
   under the version being written. When "My request" says to regenerate, review the whole product again with
   fresh screenshots and save every finding again for the new version, including ones that still apply; use
   \`${T}get_insights\` with the previous version only to compare, and say in the summary what was fixed, what
   is still open and what is new.
8. A 429 / "Too many requests", a missing device or a login you don't have is an environment limit: record it
   in the report's limitations and coverage (Blocked), not as a finding.
9. Finish: run the quality gate (section 16) and check that every component in the coverage list was reviewed
   and every suggestion has its NOW and AFTER pictures. Then update the report (summary, strengths, coverage,
   implementation sequence, limitations) and post a short summary in the chat: counts by priority, the three
   most valuable findings, and what was not covered.

Field values: classification ${'UX_IMPROVEMENT, UI_DESIGN_IMPROVEMENT, CONTENT_IMPROVEMENT, FEATURE_ENHANCEMENT, NEW_FEATURE, ACCESSIBILITY_IMPROVEMENT, TRUST_OR_RESILIENCE_IMPROVEMENT, DISCOVERY_HYPOTHESIS'};
priority P1, P2, P3, Discovery; impact and confidence High, Medium, Low; reach Broad, Role-specific, Limited,
Unknown; effort S, M, L, Unknown; scope as in section 9.

---

`;

export const PRODUCT_INSIGHTS_SKILL = {
  name: 'product-insights',
  description: 'Product insights reviews only: read first in those sessions, instead of mobpilot-qa-workflow',
  body: `${IN_MOBPILOT}${PRODUCT_EXPERIENCE_SKILL_TEXT}`,
};
