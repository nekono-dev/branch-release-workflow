<!-- cc-sdd-bootstrap:begin（この区画は cc-sdd の導入のたびに書き足される。編集しない） -->

This section is written by cc-sdd-bootstrap installs. Do not edit it directly.

Do not edit `.agent-hooks/cc-sdd-bootstrap/` directly either. Change it by running the install command again, and review the changes with git.

Before starting work, read the project rules in `.kiro/steering/` (`product.md`, `tech.md`, `structure.md`, and any project documents).

Skills that are not in the skill list: read `.claude/skills/<name>/SKILL.md` directly and follow its steps to the end. If the file cannot be found, check the install and retry. Do not proceed with development until the file is readable.

Request type to skill: new feature ideas and splitting: `/kiro-discovery`; progress check: `/kiro-spec-status`; gap with existing code: `/kiro-validate-gap`; design review: `/kiro-validate-design`; final check after implementation: `/kiro-validate-impl`; steering upkeep: `/kiro-steering`; before claiming completion: `/kiro-verify-completion`.

Subagents exist to save orchestrator tokens. Always launch them through a cc-sdd definition; never launch one without naming it.

- Launch (Claude): use the Agent tool with `subagent_type` `cc-sdd-implement-haiku` for implementation and fixes; if the other provider is unavailable, use `cc-sdd-investigate-haiku`, `cc-sdd-review-sonnet`, or `cc-sdd-debug-sonnet` for investigation, review, and debugging.

Investigation, review, and debugging: use the other provider first when it is available: `node .agent-hooks/cc-sdd-bootstrap/delegate.mjs --from claude --role <investigate|review|debug> --instructions <file>`.

Put instruction files in `~/.cache/cc-sdd-bootstrap-scratch/` (not in the repository or `/tmp`).

Run write-capable subagents one at a time.

Subagents do not reliably read CLAUDE.md or AGENTS.md: state the scope, the rules, the forbidden operations, and the output format in the instruction file.

<!-- cc-sdd-bootstrap:end -->
