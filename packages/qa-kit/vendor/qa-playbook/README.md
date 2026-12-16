# QA playbook

[qa-playbook/SKILL.md](qa-playbook/SKILL.md) is the single QA reference for this repo. It has one section per
topic and replaces the 51 separate skills that used to live here.

It is used in two places:

1. **Claude Code in this repo**, as the `qa-playbook` project skill.
2. **MobPilot's QA agent.** The desktop app ships this folder (`resources/qa-skills`) and copies the playbook to
   `guides/qa-playbook.md` in the agent workspace, next to `guides/mobpilot-guide.md` (generated from
   `packages/ai-orchestrator/src/skills.ts`). The workspace `CLAUDE.md` indexes both by line number, so the agent
   reads only the section a task needs.

To change it, edit the section in `qa-playbook/SKILL.md`. Each `## ` heading is one indexed section.

## Sources and licenses

The playbook is condensed from:

- [petrkindlmann/qa-skills](https://github.com/petrkindlmann/qa-skills) v3.6.1, commit `5087a34`, MIT license:
  [LICENSE-qa-skills.txt](LICENSE-qa-skills.txt)
- [cloudflare/security-audit-skill](https://github.com/cloudflare/security-audit-skill), MIT license:
  [LICENSE-security-audit.txt](LICENSE-security-audit.txt)

The full original skills, with their references and scripts, are in git history (commit `fbcb5b3`).
